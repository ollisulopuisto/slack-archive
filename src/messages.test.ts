import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./data-load.js", () => ({
  getMessages: vi.fn(),
  messagesCache: {},
}));

vi.mock("./users.js", () => ({
  downloadUser: vi.fn(),
}));

vi.mock("./web-client.js", () => ({
  getWebClient: vi.fn(),
}));

import { getMessages } from "./data-load.js";
import { ArchiveMessage, Channel } from "./interfaces.js";
import {
  compareSlackTs,
  createMessageMerger,
  downloadExtras,
  downloadMessages,
  hasHiddenFiles,
  isInaccessibleChannelError,
  mergeFiles,
  mergeMessage,
  sortBySlackTs,
} from "./messages.js";
import { getWebClient } from "./web-client.js";

function slackPlatformError(errorCode: string): Error {
  const err = new Error(`An API error occurred: ${errorCode}`) as any;
  err.code = "slack_webapi_platform_error";
  err.data = { ok: false, error: errorCode };
  return err;
}

async function* pagesOf<T>(...pages: T[]) {
  for (const page of pages) {
    yield page;
  }
}

describe("compareSlackTs", () => {
  it("orders microsecond timestamps accurately without float rounding loss", () => {
    expect(compareSlackTs("1700000000.000001", "1700000000.000002")).toBeLessThan(0);
    expect(compareSlackTs("1700000000.999999", "1700000000.999998")).toBeGreaterThan(0);
    expect(compareSlackTs("1700000000.123450", "1700000000.12345")).toBe(0);
  });
});

describe("mergeFiles and mergeMessage", () => {
  it("upgrades hidden_by_limit file stubs when Slack unlocks url_private", () => {
    const oldMsg: ArchiveMessage = {
      ts: "1650000000.000100",
      text: "look at this",
      files: [{ id: "F1", mode: "hidden_by_limit" }],
      reply_count: 1,
      replies: [{ ts: "1650000010.000200", text: "existing reply" }],
    };
    const freshMsg: ArchiveMessage = {
      ts: "1650000000.000100",
      text: "look at this",
      files: [
        {
          id: "F1",
          name: "photo.jpg",
          mimetype: "image/jpeg",
          url_private: "https://files.slack.com/files-pri/T1-F1/photo.jpg",
        },
      ],
      reply_count: 1,
    };

    const { message, changed } = mergeMessage(oldMsg, freshMsg);
    expect(changed).toBe(true);
    expect(message.files?.[0].url_private).toBe(
      "https://files.slack.com/files-pri/T1-F1/photo.jpg",
    );
    // Preserves replies already stored on disk since conversations.history omits them
    expect(message.replies).toEqual([
      { ts: "1650000010.000200", text: "existing reply" },
    ]);
  });

  it("takes Slack's newer word for a file that was never hidden", () => {
    const { files, upgradedHidden } = mergeFiles(
      [{ id: "F1", title: "vanha", url_private: "https://files.slack.com/a" }],
      [{ id: "F1", title: "uusi", url_private: "https://files.slack.com/a" }],
    );

    expect(files![0].title).toBe("uusi");
    expect(upgradedHidden).toBe(false);
  });

  it("never downgrades an archived file URL back to hidden_by_limit after a trial expires", () => {
    const oldFiles = [
      {
        id: "F1",
        name: "photo.jpg",
        url_private: "https://files.slack.com/files-pri/T1-F1/photo.jpg",
      },
    ];
    const reHiddenFiles = [{ id: "F1", mode: "hidden_by_limit" }];

    const { files, upgradedHidden } = mergeFiles(oldFiles, reHiddenFiles);
    expect(upgradedHidden).toBe(false);
    expect(files).toEqual(oldFiles);
  });

  it("keeps what a deleted message said, and lets its thread go on", () => {
    const { message, changed } = mergeMessage(
      {
        ts: "1650000000.000100",
        user: "U1",
        text: "alkuperäinen",
        reactions: [{ name: "tada", count: 1 }],
        reply_count: 1,
        replies: [{ ts: "1650000010.000200", text: "eka" }],
      },
      {
        ts: "1650000000.000100",
        user: "USLACKBOT",
        subtype: "tombstone",
        text: "This message was deleted.",
        reply_count: 2,
        latest_reply: "1650000020.000200",
      },
    );

    expect(message).toMatchObject({
      user: "U1",
      text: "alkuperäinen",
      reactions: [{ name: "tada", count: 1 }],
      reply_count: 2,
      latest_reply: "1650000020.000200",
    });
    expect(message.subtype).toBeUndefined();
    expect(changed).toBe(true);
  });

  it("drops a reaction that was taken back", () => {
    const old = {
      ts: "1650000000.000100",
      text: "moi",
      reactions: [{ name: "tada", count: 1 }],
    };

    const { message, changed } = mergeMessage(old, { ts: old.ts, text: "moi" });

    expect(message).not.toHaveProperty("reactions");
    expect(changed).toBe(true);
  });

  it("does not call a message changed when nothing about it is", () => {
    const old = {
      ts: "1650000000.000100",
      text: "moi",
      reactions: [
        { name: "tada", count: 1 },
        { name: "wave", count: 2 },
      ],
    };

    expect(
      mergeMessage(old, { ...old, reactions: [...old.reactions].reverse() })
        .changed,
    ).toBe(false);
  });

  it("detects hidden files across message lists", () => {
    expect(
      hasHiddenFiles([{ ts: "1.0", files: [{ id: "F1", mode: "hidden_by_limit" }] }]),
    ).toBe(true);
    expect(
      hasHiddenFiles([
        { ts: "1.0", files: [{ id: "F1", url_private: "https://files.slack.com/x" }] },
      ]),
    ).toBe(false);
  });
});

describe("createMessageMerger", () => {
  it("fills gaps in the middle and before earliest archived messages while preserving existing ones", () => {
    const existing: ArchiveMessage[] = [
      { ts: "1700000300.000000", text: "after gap" },
      { ts: "1700000100.000000", text: "before gap" },
    ];
    const merger = createMessageMerger(existing);

    // Page 1 overlaps 300 and fills middle gap 200; Page 2 adds pre-archive 050
    merger.addBatch([
      { ts: "1700000300.000000", text: "after gap" },
      { ts: "1700000200.000000", text: "inside gap" },
    ]);
    merger.addBatch([
      { ts: "1700000200.000000", text: "inside gap" },
      { ts: "1700000050.000000", text: "older than earliest" },
    ]);

    expect(merger.changedCount()).toBe(2);
    expect(merger.messagesDesc().map((m) => m.ts)).toEqual([
      "1700000300.000000",
      "1700000200.000000",
      "1700000100.000000",
      "1700000050.000000",
    ]);
  });
});

describe("downloadMessages", () => {
  const channel: Channel = { id: "C123", name: "offtopic" } as Channel;

  beforeEach(() => {
    vi.mocked(getMessages).mockReset();
    vi.mocked(getWebClient).mockReset();
  });

  it("sweeps from oldest: 0 when backfill is enabled and uses newest ts otherwise", async () => {
    vi.mocked(getMessages).mockResolvedValue([
      { ts: "1700000500.123456", text: "newest" },
    ]);

    const paginate = vi.fn().mockImplementation(() =>
      pagesOf({
        messages: [
          { ts: "1700000500.123456", text: "newest" },
          { ts: "1650000000.000000", text: "gap message" },
        ],
      }),
    );
    vi.mocked(getWebClient).mockReturnValue({ paginate } as any);

    const backfilled = await downloadMessages(channel, 0, 1, { backfill: true });
    expect(paginate).toHaveBeenCalledWith("conversations.history", {
      channel: "C123",
      oldest: 0,
      limit: 200,
    });
    expect(backfilled.completed).toBe(true);
    expect(backfilled.new).toBe(1);
    expect(backfilled.messages.map((m) => m.ts)).toEqual([
      "1700000500.123456",
      "1650000000.000000",
    ]);

    paginate.mockClear();
    paginate.mockImplementation(() => pagesOf({ messages: [] }));
    await downloadMessages(channel, 0, 1, { backfill: false });
    expect(paginate).toHaveBeenCalledWith("conversations.history", {
      channel: "C123",
      oldest: 1700000500,
      limit: 200,
    });
  });

  it("skips inaccessible dormant channels like channel_not_found without crashing or losing messages", async () => {
    const existing = [{ ts: "1600000000.000000", text: "old slackbot dm" }];
    vi.mocked(getMessages).mockResolvedValue(existing);

    const paginate = vi.fn().mockImplementation(async function* () {
      throw slackPlatformError("channel_not_found");
    });
    vi.mocked(getWebClient).mockReturnValue({ paginate } as any);

    expect(isInaccessibleChannelError(slackPlatformError("channel_not_found"))).toBe(
      true,
    );

    const result = await downloadMessages(
      { id: "D2GVABZB2", name: "Slackbot (slackbot)" } as Channel,
      74,
      75,
      { backfill: true },
    );

    expect(result.completed).toBe(false);
    expect(result.skippedError).toBe("channel_not_found");
    expect(result.messages).toEqual(existing);
    expect(result.new).toBe(0);
  });

  it("warns about a channel Slack will not open, but not about Slackbot's", async () => {
    vi.mocked(getMessages).mockResolvedValue([]);
    vi.mocked(getWebClient).mockReturnValue({
      paginate: async function* () {
        throw slackPlatformError("channel_not_found");
      },
    } as any);
    const printed = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    const output = async (channel: Channel) => {
      printed.mockClear();
      await downloadMessages(channel, 0, 1);
      return printed.mock.calls.map(([text]) => String(text)).join("");
    };

    try {
      expect(await output({ id: "D1", user: "U1" })).toContain("Skipping");
      expect(await output({ id: "D2", user: "USLACKBOT" })).not.toContain(
        "Skipping",
      );
    } finally {
      printed.mockRestore();
    }
  });

  it("rethrows fatal authentication errors instead of treating them as skipped channels", async () => {
    vi.mocked(getMessages).mockResolvedValue([]);
    const paginate = vi.fn().mockImplementation(async function* () {
      throw slackPlatformError("invalid_auth");
    });
    vi.mocked(getWebClient).mockReturnValue({ paginate } as any);

    await expect(
      downloadMessages(channel, 0, 1, { backfill: true }),
    ).rejects.toThrow("invalid_auth");
  });
});

describe("downloadExtras", () => {
  const channel: Channel = { id: "C123", name: "offtopic" } as Channel;

  beforeEach(() => {
    vi.mocked(getWebClient).mockReset();
  });

  it("merges newly fetched paginated replies with existing replies in ascending order without duplicating parent", async () => {
    const paginate = vi.fn().mockImplementation(() =>
      pagesOf(
        {
          messages: [
            { ts: "100.0", text: "parent" },
            { ts: "101.0", text: "reply 1" },
          ],
        },
        {
          messages: [{ ts: "102.0", text: "reply 2" }],
        },
      ),
    );
    vi.mocked(getWebClient).mockReturnValue({ paginate } as any);

    const parent: ArchiveMessage = {
      ts: "100.0",
      reply_count: 2,
      replies: [{ ts: "101.0", text: "reply 1" }],
    };

    await downloadExtras(channel, [parent], {}, { backfill: false });
    expect(parent.replies!.map((r) => r.ts)).toEqual(["101.0", "102.0"]);
  });

  it("re-fetches complete threads during backfill when a reply still carries a hidden_by_limit file", async () => {
    const paginate = vi.fn().mockImplementation(() =>
      pagesOf({
        messages: [
          { ts: "100.0", text: "parent" },
          {
            ts: "101.0",
            text: "reply with picture",
            files: [
              {
                id: "F9",
                name: "unlocked.png",
                url_private: "https://files.slack.com/files-pri/T1-F9/unlocked.png",
              },
            ],
          },
        ],
      }),
    );
    vi.mocked(getWebClient).mockReturnValue({ paginate } as any);

    const messages: ArchiveMessage[] = [
      {
        ts: "100.0",
        reply_count: 1,
        replies: [
          {
            ts: "101.0",
            text: "reply with picture",
            files: [{ id: "F9", mode: "hidden_by_limit" }],
          },
        ],
      },
    ];

    // Normal incremental mode skips complete threads
    const incremental = await downloadExtras(channel, messages, {}, { backfill: false });
    expect(paginate).not.toHaveBeenCalled();
    expect(incremental.changedThreads).toBe(0);

    // Backfill mode refreshes the hidden file stub
    const backfilled = await downloadExtras(channel, messages, {}, { backfill: true });
    expect(paginate).toHaveBeenCalledWith("conversations.replies", {
      channel: "C123",
      ts: "100.0",
      oldest: "0",
      limit: 200,
    });
    expect(backfilled.changedThreads).toBe(1);
    expect(backfilled.allThreadsCompleted).toBe(true);
    expect(messages[0].replies?.[0].files?.[0].url_private).toBe(
      "https://files.slack.com/files-pri/T1-F9/unlocked.png",
    );
  });
});

describe("sortBySlackTs", () => {
  it("matches compareSlackTs ordering exactly, with stability for equal ts", () => {
    const rand = (() => {
      let seed = 12345;
      return () => {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        return seed / 0x7fffffff;
      };
    })();
    const msgs: ArchiveMessage[] = [];
    for (let i = 0; i < 2000; i++) {
      const sec = 1500000000 + Math.floor(rand() * 240000000);
      const subLen = rand() < 0.1 ? 1 + Math.floor(rand() * 5) : 6;
      const sub = String(Math.floor(rand() * 1000000)).slice(0, subLen);
      const ts =
        rand() < 0.15 && msgs.length > 0
          ? msgs[Math.floor(rand() * msgs.length)].ts!
          : `${sec}.${sub}`;
      msgs.push({ ts, text: `m${i}` } as ArchiveMessage);
    }
    msgs.push({ text: "no ts" } as ArchiveMessage);
    msgs.push({ ts: "0" } as ArchiveMessage);

    for (const order of ["asc", "desc"] as const) {
      const expected = [...msgs].sort((a, b) =>
        order === "desc" ? compareSlackTs(b.ts, a.ts) : compareSlackTs(a.ts, b.ts),
      );
      const got = sortBySlackTs(msgs, order);
      expect(got.length).toBe(expected.length);
      for (let i = 0; i < expected.length; i++) {
        expect(got[i]).toBe(expected[i]);
      }
    }
  });

  it("falls back to the comparator for >6-digit sub-second fields", () => {
    const msgs = [
      { ts: "1700000000.1234567" },
      { ts: "1700000000.123456" },
      { ts: "1699999999.9999999" },
    ] as ArchiveMessage[];
    const expected = [...msgs].sort((a, b) => compareSlackTs(b.ts, a.ts));
    expect(sortBySlackTs(msgs, "desc").map((m) => m.ts)).toEqual(
      expected.map((m) => m.ts),
    );
  });
});
