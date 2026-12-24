/**
 * Searching an archive from the command line.
 *
 * Inspired by `slacrawl search` (https://github.com/openclaw/slacrawl, MIT):
 * the idea is from its README, the code is this project's own.
 */
import { parseArgs } from "util";

import {
  ArchiveError,
  ArchiveMessage,
  ArchiveReader,
  DEFAULT_DB,
  parseKinds,
} from "./archive-reader.js";

export const SEARCH_HELP = `Usage: slack-archive search [words] [options]

  --channel <name>    Only this channel, by name or id.
  --user <name>       Only this person, by name, former name or id.
  --after <day>       On or after this day, YYYY-MM-DD.
  --before <day>      On or before this day, YYYY-MM-DD.
  --sort <order>      relevance, newest or oldest.
  --media             Only messages with a saved file.
  --limit <n>         How many, 1-1000. Default 20.
  --kinds <list>      Only these channel kinds: public, private, mpim, im.
  --json              One JSON object per line.
  --db <file>         The search database. Default ${DEFAULT_DB}
  --base-url <url>    Where the archive is served, to make links absolute.
  --timezone <zone>   The zone days and times are in, e.g. Europe/Helsinki.

"Quotes" inside the words make a phrase: slack-archive search '"new office"'
`;

const SORTS = ["relevance", "newest", "oldest"] as const;

/**
 * Control characters out of what other people wrote. A terminal obeys them:
 * a message could otherwise recolour the screen, rewrite the lines above it or
 * set the clipboard.
 */
export function printable(text: string) {
  return text.replace(
    /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,
    "",
  );
}

export function formatMessage(message: ArchiveMessage): string {
  const time = new Date(Number(message.ts) * 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  const when = `${time.getFullYear()}-${two(time.getMonth() + 1)}-${two(time.getDate())} ${two(time.getHours())}:${two(time.getMinutes())}`;
  const signals = [
    ...(message.reactions || []).map(({ name, count }) => `:${name}: ${count}`),
    ...(message.replies ? [`replies: ${message.replies}`] : []),
    ...(message.files || []).map(({ name }) => `file: ${name}`),
  ];
  const lines = [
    `${when}  #${message.channel}  ${message.user}${message.thread_ts ? "  (in a thread)" : ""}`,
    ...message.text.split("\n"),
    ...(message.truncated ? ["[...]"] : []),
    ...(signals.length > 0 ? [signals.join("  ")] : []),
    message.link,
  ];

  return lines
    .map((line, i) => printable(i === 0 ? line : `  ${line}`))
    .join("\n");
}

export async function main(args: string[]) {
  // `| head` closes the pipe early, which is not an error.
  process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EPIPE") process.exit(0);
    throw error;
  });

  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        channel: { type: "string" },
        user: { type: "string" },
        after: { type: "string" },
        before: { type: "string" },
        sort: { type: "string" },
        media: { type: "boolean" },
        limit: { type: "string", default: "20" },
        kinds: { type: "string" },
        json: { type: "boolean" },
        db: { type: "string", default: DEFAULT_DB },
        "base-url": { type: "string" },
        timezone: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    });

    if (values.help) {
      console.log(SEARCH_HELP);
      return;
    }

    const limit = Number(values.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      throw new ArchiveError("--limit is a whole number from 1 to 1000.");
    }
    const sort = SORTS.find((known) => known === values.sort);
    if (values.sort && !sort) {
      throw new ArchiveError(`--sort is one of ${SORTS.join(", ")}.`);
    }

    const messages = new ArchiveReader({
      db: values.db!,
      kinds: values.kinds ? parseKinds(values.kinds) : undefined,
      baseUrl: values["base-url"],
    }).search({
      query: positionals.join(" "),
      channel: values.channel,
      user: values.user,
      after: values.after,
      before: values.before,
      media: values.media,
      sort,
      limit,
    });

    if (values.json) {
      for (const message of messages) console.log(JSON.stringify(message));
    } else if (messages.length > 0) {
      console.log(messages.map(formatMessage).join("\n\n"));
    } else {
      console.error("Nothing found.");
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
