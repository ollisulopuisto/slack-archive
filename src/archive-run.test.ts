import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import https from "https";
import http from "http";
import os from "os";
import path from "path";
import { inspect } from "util";

import { config } from "./config.js";
import { FakeSlack, TOKEN } from "./testing/fake-slack.js";
import { getWebClient } from "./web-client.js";

const DAY = 24 * 60 * 60;
const START = 1700000000;
const at = (day: number) => `${START + day * DAY}.000100`;

let dir: string;
let slack: FakeSlack;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "slack-archive-nights-"));
  slack = new FakeSlack([{ id: "C1", name: "general", is_channel: true }]);
  await slack.start();
});

afterEach(() => {
  slack.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

const archived = () => {
  const file = path.join(dir, "slack-archive/data/C1.json");
  const messages = JSON.parse(fs.readFileSync(file, "utf8")) as any[];
  return Object.fromEntries(messages.map((message) => [message.ts, message]));
};

const say = (day: number, text: string, more = {}): Record<string, any> => ({
  type: "message",
  user: "U1",
  ts: at(day),
  text,
  ...more,
});

describe("one night after another", () => {
  it("archives the replies, reactions and edits that come after a message was archived", async () => {
    const question = say(100, "kuka tulee", {
      replies: [say(100.1, "minä")] as any[],
    });
    // Nobody answers this one again, so nothing on it says it has changed.
    const settled = say(100.5, "kahvia", { replies: [say(100.6, "joo")] });
    const greeting = say(101, "huomenta");
    slack.messages.C1 = [say(0, "vanha"), question, settled, greeting];
    const first = await slack.run(dir);
    expect(first.status, first.output).toBe(0);
    expect(archived()[at(100)].replies).toHaveLength(1);

    // The day after, to messages older than the newest one archived.
    question.replies.push(say(101.5, "minäkin"));
    Object.assign(settled.replies[0], {
      reactions: [{ name: "tada", count: 1, users: ["U1"] }],
    });
    Object.assign(greeting, {
      text: "hyvää huomenta",
      reactions: [{ name: "wave", count: 2, users: ["U1"] }],
    });
    const second = await slack.run(dir);
    expect(second.status, second.output).toBe(0);

    const night = archived();
    const morning = night[at(101)];
    expect(night[at(100)].replies.map((reply: any) => reply.text)).toEqual([
      "minä",
      "minäkin",
    ]);
    expect(night[at(100.5)].replies[0].reactions).toMatchObject([
      { name: "tada" },
    ]);
    expect(morning.text).toBe("hyvää huomenta");
    expect(morning.reactions).toMatchObject([{ name: "wave", count: 2 }]);

    // A month back, and not the whole channel every night.
    const asked = slack.calls.filter(
      ({ method }) => method === "conversations.history",
    );
    expect(asked.map(({ args }) => Number(args.oldest))).toEqual([
      0,
      START + (101 - 30) * DAY,
    ]);
  }, 60_000);

  it("reaches back as far as Slack does the first time, in an archive from before it read again", async () => {
    const data = path.join(dir, "slack-archive/data");
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(
      path.join(data, "C1.json"),
      JSON.stringify([say(100, "uusin"), say(30, "kuka tulee")]),
    );
    fs.writeFileSync(
      path.join(data, "slack-archive.json"),
      JSON.stringify({ channels: { C1: { backfilledAt: "2026-08-01" } } }),
    );
    slack.messages.C1 = [
      say(30, "kuka tulee", { replies: [say(31, "minä")] }),
      say(100, "uusin"),
    ];

    const { status, output } = await slack.run(dir);

    expect(status, output).toBe(0);
    expect(archived()[at(30)].replies).toMatchObject([{ text: "minä" }]);
  }, 60_000);

  it("archives on when Slack does not know who wrote a message", async () => {
    slack.messages.C1 = [
      say(0, "terveisiä muualta", { user: "UGONE" }),
      say(1, "moi"),
    ];

    const { status, output } = await slack.run(dir);

    expect(status, output).toBe(0);
    expect(Object.keys(archived())).toHaveLength(2);
  }, 60_000);

  it("fails, without its token in the log, when Slack turns it away", async () => {
    slack.messages.C1 = [say(0, "moi")];
    slack.errors["conversations.history"] = "token_revoked";

    const { status, output } = await slack.run(dir);

    expect(status).toBe(1);
    expect(output).toContain("token_revoked");
    expect(output).not.toContain(TOKEN);
  }, 60_000);
});

describe("a request that never reaches Slack", () => {
  it("leaves the token out of the error", async () => {
    config.token = TOKEN;
    // A port nobody listens on, instead of slack.com.
    vi.spyOn(https, "request").mockImplementation(((options: any, cb: any) =>
      http.request(
        {
          ...options,
          protocol: "http:",
          host: "127.0.0.1",
          hostname: "127.0.0.1",
          port: 1,
          agent: undefined,
        },
        cb,
      )) as any);
    const client = getWebClient();
    Object.assign(client, { retryConfig: { retries: 0 } });

    const error = await client.auth.test().catch((error) => error);

    expect(error.code).toBe("slack_webapi_request_error");
    expect(inspect(error, { depth: null })).not.toContain("SECRET");
    vi.restoreAllMocks();
    config.token = process.env.SLACK_TOKEN;
  });
});
