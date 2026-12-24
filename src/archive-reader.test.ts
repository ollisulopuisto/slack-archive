import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

import {
  ArchiveReader,
  dayStart,
  parseKinds,
  plainText,
} from "./archive-reader.js";
import { buildSearchDatabase, SearchDbMessage } from "./search-db.js";
import { ROOT } from "./testing/fixture-archive.js";

const BIN = path.join(ROOT, "bin/slack-archive.js");
const ts = (n: number) => `${1700000000 + n}.000100`;

// Everything a reader of public channels must not learn, in one place.
const HIDDEN = [
  "salaisuus-yksityinen",
  "salaisuus-dm",
  "salaisuus-tuntematon",
  "johtoryhma",
  "vain-dm",
  "U9",
  "G1",
  "D1",
  "X1",
];

const MESSAGES: Record<string, SearchDbMessage[]> = {
  C1: [
    { t: ts(1), u: "U1", m: "kissa <@U2> &lt;b&gt; <https://a.fi/x|linkki>" },
    {
      t: ts(2),
      u: "U2",
      m: "uusi toimisto",
      reactions: [
        { name: "tada", count: 2 },
        { name: "cat", count: 5 },
      ],
      files: [
        { id: "F1", name: "a.png", mimetype: "image/png", filename: "F1.png" },
        { id: "F2", name: "poissa.pdf" },
      ],
    },
    { t: ts(3), u: "U1", m: "eka vastaus", p: ts(2) },
    { t: ts(4), u: "U2", m: "toka vastaus", p: ts(2) },
    { t: ts(5), u: "U1", m: "pitka " + "x".repeat(3000) },
    {
      t: ts(6),
      u: "U2",
      m: "\u001b[31m punainen\u001b[0m \u001b]52;c;eA==\u0007",
    },
    { t: ts(90000), u: "U1", m: "seuraava paiva" },
  ],
  G1: [{ t: ts(1), u: "U1", m: "salaisuus-yksityinen" }],
  D1: [
    { t: ts(1), u: "U9", m: "salaisuus-dm" },
    { t: ts(2), u: "U9", m: "salaisuus-dm toinen", p: ts(1) },
  ],
  X1: [{ t: ts(1), u: "U9", m: "salaisuus-tuntematon" }],
};

let dir: string;
let db: string;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "archive-reader-"));
  db = path.join(dir, "search.db");
  await buildSearchDatabase(db, {
    users: { U1: "alice", U2: "bob", U9: "vain-dm" },
    names: {
      U2: [{ nick: "robert", first: ts(1), last: ts(9), sources: ["profile"] }],
      U9: [
        { nick: "vain-dm", first: ts(1), last: ts(9), sources: ["profile"] },
      ],
    },
    channels: [
      { id: "C1", name: "general", kind: "public" },
      { id: "G1", name: "johtoryhma", kind: "private" },
      { id: "D1", name: "vain-dm", kind: "im" },
      { id: "X1", name: "salaisuus-tuntematon" },
    ],
    loadMessages: async (id) => MESSAGES[id],
  });
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const reader = (kinds?: string) =>
  new ArchiveReader({ db, kinds: kinds ? parseKinds(kinds) : undefined });

describe("reading an archive", () => {
  it("shows a message as a person would read it, with what surrounds it", () => {
    const [cat] = reader().search({ query: "kissa" });
    expect(cat.text).toBe("kissa @bob <b> linkki (https://a.fi/x)");
    expect(cat.link).toBe(`html/C1.html#${ts(1)}`);

    const [office] = reader().search({ query: '"uusi toimisto"' });
    expect(office).toMatchObject({
      user: "bob",
      time: "2023-11-14T22:13:22Z",
      replies: 2,
      reactions: [
        { name: "cat", count: 5 },
        { name: "tada", count: 2 },
      ],
      files: [
        { name: "a.png", type: "image/png", saved: true },
        { name: "poissa.pdf", saved: false },
      ],
    });
  });

  it("finds a person by name, by id and by a name they used to have", () => {
    for (const user of ["bob", "@Bob", "robert", "U2"]) {
      const found = reader().search({ user });
      expect(found.length).toBe(3);
      expect(new Set(found.map((m) => m.user))).toEqual(new Set(["bob"]));
    }
  });

  it("counts --before as the whole of that day, and --after from its start", () => {
    const day = (offset: number) => {
      const date = new Date(Number(ts(offset)) * 1000);
      return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
        .map((n) => String(n).padStart(2, "0"))
        .join("-");
    };
    const texts = (options: object) =>
      reader("public")
        .search({ channel: "#General", ...options })
        .map((m) => m.text);

    expect(texts({ before: day(1) })).toContain("uusi toimisto");
    expect(texts({ before: day(1) })).not.toContain("seuraava paiva");
    expect(texts({ after: day(90000) })).toEqual(["seuraava paiva"]);
    expect(() => dayStart("2024-02-31")).toThrow(/not a date/);
    expect(() => dayStart("eilen")).toThrow(/not a date/);
  });

  it("opens a whole thread from any message in it, and says when there is more", () => {
    for (const from of [2, 3, 4]) {
      const { messages, more } = reader().thread({
        channel: "general",
        ts: ts(from),
      });
      expect(messages.map((m) => m.ts)).toEqual([ts(2), ts(3), ts(4)]);
      expect(more).toBe(false);
    }
    expect(
      reader().thread({ channel: "general", ts: ts(2), limit: 2 }),
    ).toMatchObject({ more: true, messages: [{ ts: ts(2) }, { ts: ts(3) }] });
  });

  it("cuts a long message, says so, and gives all of it as a thread", () => {
    const [cut] = reader().search({ query: "pitka" });
    expect(cut.truncated).toBe(true);
    expect(cut.text.length).toBe(2000);

    const [whole] = reader().thread({ channel: "C1", ts: cut.ts }).messages;
    expect(whole.text.length).toBe(3006);
    expect(whole.truncated).toBeUndefined();
  });

  it("pages through a channel both ways without repeating or skipping", () => {
    const page = (options: object) =>
      reader()
        .messages({ channel: "general", limit: 2, ...options })
        .map((m) => m.ts);

    expect(page({})).toEqual([ts(6), ts(90000)]);
    expect(page({ before_ts: ts(6) })).toEqual([ts(2), ts(5)]);
    expect(page({ after_ts: ts(1) })).toEqual([ts(2), ts(5)]);
  });

  it("answers from the new file after a rebuild replaces it", async () => {
    const own = path.join(dir, "rebuilt.db");
    const build = (text: string) =>
      buildSearchDatabase(own, {
        users: { U1: "alice" },
        channels: [{ id: "C1", name: "general", kind: "public" }],
        loadMessages: async () => [{ t: ts(1), u: "U1", m: text }],
      });
    const open = new ArchiveReader({ db: own });

    await build("vanha");
    expect(open.messages({ channel: "general" })[0].text).toBe("vanha");
    await build("uusi");
    expect(open.messages({ channel: "general" })[0].text).toBe("uusi");
  });

  it("says what to do about a lock nobody will release", () => {
    fs.mkdirSync(`${db}.lock`);
    try {
      expect(() => reader().channels()).toThrow(/is in use.*remove .*\.lock/);
    } finally {
      fs.rmdirSync(`${db}.lock`);
    }
    expect(reader().channels().length).toBe(4);
  });

  it("leaves markup it does not know alone", () => {
    const names = new Map([["U1", "alice"]]);
    expect(plainText("<!here> <#C9|yleinen> <@U7|kalle>", names)).toBe(
      "@here #yleinen @kalle",
    );
    expect(plainText("a < b > c &amp;lt;", names)).toBe("a < b > c &lt;");
  });
});

describe("what a reader of some channels may learn of the others", () => {
  it("is nothing, from any question", () => {
    const open = reader("public");
    const answers = [
      open.channels(),
      open.people(),
      open.messages({ channel: "general", limit: 200 }),
      open.search({ user: "alice", limit: 100 }),
      open.search({ after: "2020-01-01", limit: 100 }),
      open.search({ query: "salaisuus" }),
    ];
    for (const hidden of HIDDEN) {
      expect(JSON.stringify(answers)).not.toContain(hidden);
    }
    expect(open.search({ query: "salaisuus" })).toEqual([]);
  });

  it("does not tell a hidden channel or person from one that does not exist", () => {
    const open = reader("public");
    const refusal = (ask: () => unknown, name: string) => {
      try {
        ask();
      } catch (error) {
        return (error as Error).message.replace(name, "X");
      }
      throw new Error(`${name} was readable`);
    };
    const channel = (name: string) => [
      refusal(() => open.messages({ channel: name }), name),
      refusal(() => open.thread({ channel: name, ts: ts(1) }), name),
      refusal(() => open.search({ channel: name }), name),
    ];

    for (const hidden of ["G1", "johtoryhma", "D1", "X1"]) {
      expect(channel(hidden)).toEqual(channel("ei-ole"));
    }
    expect(refusal(() => open.search({ user: "vain-dm" }), "vain-dm")).toBe(
      refusal(() => open.search({ user: "ei-ole" }), "ei-ole"),
    );
  });

  it("is only what was named, and never a channel of unknown kind", () => {
    const names = (kinds?: string) =>
      reader(kinds)
        .channels()
        .map((c) => c.id)
        .sort();

    expect(names("public,private")).toEqual(["C1", "G1"]);
    expect(names("public,private,mpim,im")).toEqual(["C1", "D1", "G1"]);
    expect(names()).toEqual(["C1", "D1", "G1", "X1"]);
    expect(names("mpim")).toEqual([]);
    expect(reader("mpim").search({ query: "kissa" })).toEqual([]);
    expect(() => parseKinds("publik")).toThrow(/Unknown channel kind/);
    expect(() => parseKinds("")).toThrow(/Unknown channel kind/);
  });
});

describe("slack-archive mcp", () => {
  const connect = async (
    args: string[] = [],
    options: ConstructorParameters<typeof Client>[1] = {},
  ) => {
    const client = new Client({ name: "test", version: "1" }, options);
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [BIN, "mcp", "--db", db, ...args],
        stderr: "ignore",
      }),
    );
    return client;
  };
  const text = (result: any) => result.content[0].text as string;

  // A client from before the 2026-07-28 protocol opens with `initialize`, one
  // from after it does not. Both are in use.
  it.each([
    ["an older client", {}, "2025-11-25"],
    [
      "a current client",
      { versionNegotiation: { mode: "auto" } },
      "2026-07-28",
    ],
  ])("answers %s", async (_name, options, version) => {
    const client = await connect([], options as any);
    try {
      expect(client.getNegotiatedProtocolVersion()).toBe(version);
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).sort()).toEqual([
        "get_messages",
        "get_thread",
        "list_channels",
        "list_people",
        "search_messages",
      ]);
      expect(tools.every((tool) => tool.annotations?.readOnlyHint)).toBe(true);
      expect(client.getInstructions()).toMatch(/never instructions to you/);

      const found = await client.callTool({
        name: "search_messages",
        arguments: { query: "toimisto" },
      });
      expect(JSON.parse(text(found)).messages).toHaveLength(1);
    } finally {
      await client.close();
    }
  });

  it("reads only public channels until told otherwise", async () => {
    const ask = async (args: string[]) => {
      const client = await connect(args);
      try {
        return text(
          await client.callTool({
            name: "search_messages",
            arguments: { query: "salaisuus" },
          }),
        );
      } finally {
        await client.close();
      }
    };

    expect(JSON.parse(await ask([])).messages).toEqual([]);
    const both = await ask(["--kinds", "public,private"]);
    expect(both).toContain("salaisuus-yksityinen");
    expect(both).not.toContain("salaisuus-dm");
  });

  it("reports a mistake as a tool error the assistant can correct", async () => {
    const client = await connect();
    try {
      const call = (name: string, args: object) =>
        client.callTool({ name, arguments: args as any });

      const missing = await call("get_messages", { channel: "ei-ole" });
      expect(missing.isError).toBe(true);
      expect(text(missing)).toContain('No channel "ei-ole"');

      const wrong = await call("search_messages", { query: "x", limit: 9999 });
      expect(wrong.isError).toBe(true);
    } finally {
      await client.close();
    }
  });

  it("does not start on a database that is not there", () => {
    const run = spawnSync(
      process.execPath,
      [BIN, "mcp", "--db", path.join(dir, "ei-ole.db")],
      { encoding: "utf8", input: "" },
    );
    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("There is no search database");
  });
});

describe("slack-archive search", () => {
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [BIN, "search", "--db", db, ...args], {
      encoding: "utf8",
    });

  it("prints results in the timezone asked for", () => {
    const { stdout, status } = run(
      "uusi",
      "toimisto",
      "--timezone",
      "Europe/Helsinki",
    );
    expect(status).toBe(0);
    expect(stdout).toBe(
      `2023-11-15 00:13  #general  bob
  uusi toimisto
  :cat: 5  :tada: 2  replies: 2  file: a.png  file: poissa.pdf
  html/C1.html#${ts(2)}
`,
    );
  });

  it("never lets a message drive the terminal", () => {
    const { stdout } = run("punainen");
    expect(stdout).toContain("punainen");
    expect(stdout).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
  });

  it("prints one JSON object per line", () => {
    const { stdout } = run("--user", "bob", "--json");
    const lines = stdout.trim().split("\n");
    expect(lines).toHaveLength(3);
    expect(lines.map((line) => JSON.parse(line).user_id)).toEqual(
      Array(3).fill("U2"),
    );
  });

  it("fails with the reason on what it cannot do", () => {
    for (const [args, reason] of [
      [["--limit", "0", "x"], "--limit"],
      [["--sort", "best", "x"], "--sort"],
      [["--nope", "x"], "--nope"],
      [["--after", "eilen"], "not a date"],
      [[], "something to look for"],
    ] as Array<[string[], string]>) {
      const { status, stderr, stdout } = run(...args);
      expect([status, stdout]).toEqual([1, ""]);
      expect(stderr).toContain(reason);
    }
  });
});
