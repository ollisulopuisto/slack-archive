/**
 * Reading a finished archive: what the MCP server (mcp.ts) and the command
 * line search (search-cli.ts) both ask of `data/search.db`.
 *
 * Which channels a caller may see is decided here, once, and every query is
 * limited to them. The callers only turn the answers into text or JSON.
 */
import fs from "fs";
import path from "path";
import { createRequire } from "module";

import { ChannelKind } from "./interfaces.js";
import { messageLink } from "./search-query.js";
import { buildSearchSql } from "./search-sql.js";

// CommonJS, and its exports are not visible to node's ESM loader by name.
const { Database } = createRequire(import.meta.url)(
  "node-sqlite3-wasm",
) as typeof import("node-sqlite3-wasm");

type Db = InstanceType<typeof Database>;
type Row = Record<string, any>;

export const CHANNEL_KINDS: ChannelKind[] = ["public", "private", "mpim", "im"];

export const DEFAULT_DB = path.join("slack-archive", "data", "search.db");

/** Something the person asking can put right. Its message is shown as it is. */
export class ArchiveError extends Error {}

export interface ReaderOptions {
  db: string;
  /**
   * The kinds of channel that may be read. Unset means all of them, including
   * the ones whose kind the archive could not tell; a list never includes
   * those, since "unknown" may be a direct message.
   */
  kinds?: ChannelKind[];
  /** Where the archive is served, to make links absolute. */
  baseUrl?: string;
}

export interface ArchiveMessage {
  channel_id: string;
  channel: string;
  ts: string;
  /** Set on a reply: the message that started its thread. */
  thread_ts?: string;
  time: string;
  user_id: string;
  user: string;
  text: string;
  truncated?: true;
  replies?: number;
  reactions?: Array<{ name: string; count: number }>;
  files?: Array<{ name: string; type?: string; saved: boolean }>;
  link: string;
}

export interface SearchOptions {
  query?: string;
  channel?: string;
  user?: string;
  after?: string;
  before?: string;
  sort?: "relevance" | "newest" | "oldest";
  threads?: "all" | "roots" | "replies";
  media?: boolean;
  limit?: number;
}

/** Long enough for nearly every message; a thread is read in full. */
const TEXT_LIMIT = 2000;
const LOCK_ATTEMPTS = 20;
const LOCK_WAIT_MS = 50;

const sleep = (ms: number) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const list = (values: unknown[]) => values.map(() => "?").join(", ");

export function parseKinds(value: string): ChannelKind[] {
  const kinds = value
    .split(",")
    .map((kind) => kind.trim().toLowerCase())
    .filter(Boolean);
  const unknown = kinds.filter(
    (kind) => !CHANNEL_KINDS.includes(kind as ChannelKind),
  );

  if (unknown.length > 0 || kinds.length === 0) {
    throw new ArchiveError(
      `Unknown channel kind "${unknown[0] || value}". Use any of ${CHANNEL_KINDS.join(", ")}.`,
    );
  }

  return kinds as ChannelKind[];
}

/** Midnight at the start of a `YYYY-MM-DD` day, in this process's timezone. */
export function dayStart(value: string, addDays = 0): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const [year, month, day] = match ? match.slice(1).map(Number) : [0, 0, 0];
  const date = new Date(year, month - 1, day);

  if (!match || date.getMonth() !== month - 1 || date.getDate() !== day) {
    throw new ArchiveError(`"${value}" is not a date. Use YYYY-MM-DD.`);
  }

  return new Date(year, month - 1, day + addDays).getTime() / 1000;
}

export class ArchiveReader {
  constructor(private readonly options: ReaderOptions) {}

  /**
   * Opened for each question rather than kept open: a rebuild replaces the
   * file, and a database held open would go on answering from the old one.
   */
  private read<T>(ask: (db: Db) => T): T {
    const { db: file } = this.options;

    if (!fs.existsSync(file)) {
      throw new ArchiveError(
        `There is no search database at ${path.resolve(file)}. Point --db at an archive's data/search.db.`,
      );
    }

    for (let attempt = 1; ; attempt++) {
      let db: Db | undefined;
      try {
        db = new Database(file, { readOnly: true, fileMustExist: true });
        return ask(db);
      } catch (error) {
        if (!/database is locked/i.test(String(error))) throw error;
        // Another reader holds the lock for milliseconds, a rebuild for
        // minutes, and a process that was killed for ever.
        if (attempt === LOCK_ATTEMPTS) {
          throw new ArchiveError(
            `${file} is in use, probably being rebuilt. If nothing is using it, remove ${file}.lock.`,
          );
        }
      } finally {
        db?.close();
      }
      sleep(LOCK_WAIT_MS);
    }
  }

  private visibleChannels(db: Db): Row[] {
    const { kinds } = this.options;

    return db.all(
      `select id, name, kind, is_archived from channels
       ${kinds ? `where kind in (${list(kinds)})` : ""} order by name`,
      kinds || [],
    ) as Row[];
  }

  private findChannel(channels: Row[], value: string): Row {
    const name = value.replace(/^#/, "").toLowerCase();
    const found =
      channels.find((channel) => channel.id === value) ||
      channels.find((channel) => (channel.name || "").toLowerCase() === name);

    // The same words whether it is missing or not allowed: saying which would
    // tell that a private channel by that name exists.
    if (!found) {
      throw new ArchiveError(
        `No channel "${value}" among those readable here.`,
      );
    }
    return found;
  }

  /** People who wrote something in a channel that may be read. */
  private visiblePeople(db: Db, channelIds: string[]): Row[] {
    return db.all(
      `select u.id, u.name from users u
        where exists (select 1 from messages m
                       where m.user_id = u.id and m.channel_id in (${list(channelIds)}))
        order by u.name`,
      channelIds,
    ) as Row[];
  }

  private findUser(db: Db, channelIds: string[], value: string): Row {
    const people = this.visiblePeople(db, channelIds);
    const wanted = value.replace(/^@/, "").toLowerCase();
    const byId = people.find((person) => person.id === value);
    if (byId) return byId;

    let found = people.filter(
      (person) => (person.name || "").toLowerCase() === wanted,
    );
    if (found.length === 0) {
      const former = new Set(
        (db.all("select user_id, nick from user_names") as Row[])
          .filter((row) => (row.nick || "").toLowerCase() === wanted)
          .map((row) => row.user_id),
      );
      found = people.filter((person) => former.has(person.id));
    }

    if (found.length === 0) {
      throw new ArchiveError(`Nobody called "${value}" wrote anything here.`);
    }
    if (found.length > 1) {
      throw new ArchiveError(
        `"${value}" is ${found.length} people. Use an id: ${found
          .map((person) => `${person.id} (${person.name})`)
          .join(", ")}.`,
      );
    }
    return found[0];
  }

  channels() {
    return this.read((db) =>
      this.visibleChannels(db).map((channel) => {
        const stats = db.get(
          `select count(*) messages, min(timestamp) first, max(timestamp) last
             from messages where channel_id = ?`,
          [channel.id],
        ) as Row;

        return {
          id: channel.id as string,
          name: channel.name as string,
          kind: (channel.kind || "unknown") as string,
          ...(channel.is_archived ? { archived: true } : {}),
          messages: Number(stats.messages),
          ...(stats.first
            ? { first: isoTime(stats.first), last: isoTime(stats.last) }
            : {}),
        };
      }),
    );
  }

  people() {
    return this.read((db) => {
      const ids = this.visibleChannels(db).map((channel) => channel.id);
      const former = new Map<string, Set<string>>();

      for (const row of db.all(
        "select user_id, nick from user_names",
      ) as Row[]) {
        if (!row.nick) continue;
        if (!former.has(row.user_id)) former.set(row.user_id, new Set());
        former.get(row.user_id)!.add(row.nick);
      }

      return this.visiblePeople(db, ids).map((person) => {
        const names = [...(former.get(person.id) || [])].filter(
          (name) => name !== person.name,
        );
        return {
          id: person.id as string,
          name: person.name as string,
          ...(names.length > 0 ? { other_names: names } : {}),
        };
      });
    });
  }

  search(options: SearchOptions): ArchiveMessage[] {
    return this.read((db) => {
      const channels = this.visibleChannels(db);
      const ids = channels.map((channel) => channel.id as string);
      const request = buildSearchSql({
        query: options.query || "",
        channels: ids,
        channel:
          options.channel && this.findChannel(channels, options.channel).id,
        user: options.user && this.findUser(db, ids, options.user).id,
        after: options.after ? dayStart(options.after) : undefined,
        // The page and the command line both mean the whole of that day.
        before: options.before ? dayStart(options.before, 1) : undefined,
        sort: options.sort,
        threads: options.threads,
        media: options.media,
        limit: options.limit ?? 20,
      });

      if (!request) {
        throw new ArchiveError(
          "Give something to look for: words, a channel, a user or a date.",
        );
      }

      return this.present(db, channels, db.all(request.sql, request.params));
    });
  }

  /** A stretch of one channel, oldest first, as it would be read. */
  messages(options: {
    channel: string;
    after_ts?: string;
    before_ts?: string;
    limit?: number;
  }): ArchiveMessage[] {
    return this.read((db) => {
      const channels = this.visibleChannels(db);
      const channel = this.findChannel(channels, options.channel);
      const where = ["channel_id = ?", "parent_timestamp is null"];
      const params: Array<string | number> = [channel.id];

      if (options.after_ts) {
        where.push("timestamp > ?");
        params.push(options.after_ts);
      }
      if (options.before_ts) {
        where.push("timestamp < ?");
        params.push(options.before_ts);
      }

      const rows = db.all(
        `${ROWS} where ${where.join(" and ")}
          order by timestamp ${options.after_ts ? "asc" : "desc"} limit ?`,
        [...params, options.limit ?? 50],
      ) as Row[];

      if (!options.after_ts) rows.reverse();
      return this.present(db, channels, rows);
    });
  }

  /** A whole thread, in full, from any message in it. */
  thread(options: { channel: string; ts: string; limit?: number }) {
    return this.read((db) => {
      const channels = this.visibleChannels(db);
      const channel = this.findChannel(channels, options.channel);
      const start = db.get(
        "select parent_timestamp p from messages where channel_id = ? and timestamp = ?",
        [channel.id, options.ts],
      ) as Row | null;

      if (!start) {
        throw new ArchiveError(`No message ${options.ts} in #${channel.name}.`);
      }

      const root = start.p || options.ts;
      const limit = options.limit ?? 200;
      const rows = db.all(
        `${ROWS} where channel_id = ? and (timestamp = ? or parent_timestamp = ?)
          order by timestamp limit ?`,
        [channel.id, root, root, limit + 1],
      ) as Row[];

      return {
        messages: this.present(db, channels, rows.slice(0, limit), Infinity),
        more: rows.length > limit,
      };
    });
  }

  private present(
    db: Db,
    channels: Row[],
    rows: Row[],
    textLimit = TEXT_LIMIT,
  ): ArchiveMessage[] {
    if (rows.length === 0) return [];

    const ids = rows.map((row) => row.id);
    const group = (sql: string) => {
      const groups = new Map<string, Row[]>();
      for (const row of db.all(sql, ids) as Row[]) {
        groups.set(row.message_id, [
          ...(groups.get(row.message_id) || []),
          row,
        ]);
      }
      return groups;
    };
    const reactions = group(
      `select message_id, name, count from reactions
        where message_id in (${list(ids)}) order by count desc, name`,
    );
    const files = group(
      `select message_id, coalesce(nullif(title, ''), name) name, mimetype, filename
         from files where message_id in (${list(ids)}) order by id`,
    );
    const names = new Map(
      (db.all("select id, name from users") as Row[]).map((user) => [
        user.id as string,
        user.name as string,
      ]),
    );
    const channelNames = new Map(
      channels.map((channel) => [channel.id, channel.name]),
    );
    const base = (this.options.baseUrl || "").replace(/\/*$/, "/");

    return rows.map((row) => {
      const text = plainText(row.m_text || "", names);
      const link = messageLink(row.c, row.t);
      const replies = row.p
        ? 0
        : Number(
            (
              db.get(
                "select count(*) n from messages where channel_id = ? and parent_timestamp = ?",
                [row.c, row.t],
              ) as Row
            ).n,
          );

      return {
        channel_id: row.c,
        channel: channelNames.get(row.c) || row.c,
        ts: row.t,
        ...(row.p ? { thread_ts: row.p } : {}),
        time: isoTime(row.t),
        user_id: row.u,
        user: names.get(row.u) || row.u,
        text: text.length > textLimit ? text.slice(0, textLimit) : text,
        ...(text.length > textLimit ? { truncated: true as const } : {}),
        ...(replies > 0 ? { replies } : {}),
        ...(reactions.has(row.id)
          ? {
              reactions: reactions.get(row.id)!.map((reaction) => ({
                name: reaction.name,
                count: Number(reaction.count),
              })),
            }
          : {}),
        ...(files.has(row.id)
          ? {
              files: files.get(row.id)!.map((file) => ({
                name: file.name || "(no name)",
                ...(file.mimetype ? { type: file.mimetype } : {}),
                saved: Boolean(file.filename),
              })),
            }
          : {}),
        link: this.options.baseUrl ? base + link : link,
      };
    });
  }
}

const ROWS = `select id, channel_id c, user_id u, timestamp t,
         parent_timestamp p, message m_text from messages`;

function isoTime(ts: string) {
  return new Date(Number(ts) * 1000).toISOString().replace(/\.\d+Z$/, "Z");
}

/** Slack's markup as a person would read it: names, labels and characters. */
export function plainText(text: string, names: Map<string, string>): string {
  return text
    .replace(/<([^<>]+)>/g, (whole, inner: string) => {
      const [target, label] = inner.split("|", 2);

      if (target.startsWith("@")) {
        return `@${names.get(target.slice(1)) || label || target.slice(1)}`;
      }
      if (target.startsWith("#")) return `#${label || target.slice(1)}`;
      if (target.startsWith("!")) {
        return label || `@${target.slice(1).split("^")[0]}`;
      }
      if (/^(https?|mailto|tel|ftp):/i.test(target)) {
        return label && label !== target ? `${label} (${target})` : target;
      }
      return whole;
    })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}
