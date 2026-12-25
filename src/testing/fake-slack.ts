import { spawn } from "child_process";
import http from "http";
import type { AddressInfo } from "net";
import path from "path";

import { ROOT } from "./fixture-archive.js";

export const TOKEN = "xoxp-1234567890-SECRET-TOKEN";

type Message = Record<string, any>;

/**
 * Enough of Slack for a whole archive run: the real command line, the real
 * client and real HTTP, with somebody else answering.
 *
 * What a run asks is what matters, so this answers the way Slack does where it
 * matters: `oldest` leaves out what is older, a channel's history never holds
 * replies, and a thread's parent is told their number and the last one's time.
 */
export class FakeSlack {
  /** Channel id -> its messages with their `replies` in them. */
  messages: Record<string, Message[]> = {};
  /** Method -> the error to answer it with. */
  errors: Record<string, string> = {};
  calls: Array<{ method: string; args: Record<string, string> }> = [];
  private server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (part) => (body += part));
    request.on("end", () => {
      const method = request.url!.split("?")[0].replace("/api/", "");
      const args = Object.fromEntries(new URLSearchParams(body));
      this.calls.push({ method, args });
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify(this.answer(method, args)));
    });
  });

  constructor(private channels: Message[]) {}

  async start() {
    await new Promise<void>((done) => this.server.listen(0, "127.0.0.1", done));
  }

  stop() {
    this.server.close();
  }

  private answer(method: string, args: Record<string, string>) {
    const error = this.errors[method];
    if (error) return { ok: false, error };

    const after = (list: Message[]) =>
      list.filter(({ ts }) => Number(ts) > Number(args.oldest || 0));
    const inChannel = this.messages[args.channel] || [];

    switch (method) {
      case "auth.test":
        return { ok: true, user: "me", user_id: "U1", team: "Testi" };
      case "users.list":
        return { ok: true, members: [{ id: "U1", name: "alice" }] };
      case "conversations.list":
        return { ok: true, channels: this.channels };
      case "conversations.members":
        return { ok: true, members: ["U1"] };
      case "emoji.list":
        return { ok: true, emoji: {} };
      case "conversations.history":
        return {
          ok: true,
          messages: after(inChannel)
            .map(({ replies = [], ...message }) => ({
              ...message,
              ...(replies.length > 0
                ? {
                    reply_count: replies.length,
                    latest_reply: replies[replies.length - 1].ts,
                  }
                : {}),
            }))
            .reverse(),
        };
      case "conversations.replies": {
        const { replies = [], ...parent } =
          inChannel.find(({ ts }) => ts === args.ts) || {};
        return { ok: true, messages: [parent, ...after(replies)] };
      }
      default:
        return { ok: false, error: "user_not_found" };
    }
  }

  /** One nightly run in `dir`, against this instead of slack.com. */
  run(dir: string, args: string[] = []) {
    const { port } = this.server.address() as AddressInfo;
    const redirect = `
      import http from "node:http"; import https from "node:https";
      https.request = (options, answered) => http.request(
        { ...options, protocol: "http:", host: "127.0.0.1", hostname: "127.0.0.1", port: ${port}, agent: undefined },
        answered);`;
    const child = spawn(
      process.execPath,
      [
        "--import",
        `data:text/javascript,${encodeURIComponent(redirect)}`,
        path.join(ROOT, "bin/slack-archive.js"),
        ...["--automatic", "--no-backup", "--search-index", "db", ...args],
      ],
      { cwd: dir, env: { ...process.env, SLACK_TOKEN: TOKEN } },
    );
    let output = "";
    child.stdout.on("data", (part) => (output += part));
    child.stderr.on("data", (part) => (output += part));

    return new Promise<{ status: number | null; output: string }>((done) =>
      child.on("close", (status) => done({ status, output })),
    );
  }
}
