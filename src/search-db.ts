import fs from "fs-extra";
import path from "path";

import { UserNames } from "./user-names.js";
import { UserStatuses } from "./user-status.js";
// A default import, not `import { Database }`: the package is CommonJS, and
// Node's named-export detection cannot see through its bundled output. The
// named form typechecks and then throws "does not provide an export named
// 'Database'" the moment the compiled ESM in lib/ is actually run.
import sqliteWasm from "node-sqlite3-wasm";

const { Database } = sqliteWasm;

type SearchDatabase = InstanceType<typeof Database>;

import { filterResultsByPhrases, parseSearchQuery } from "./search-query.js";
import { ChannelKind } from "./interfaces.js";
import { isOcrAllowedKind } from "./ocr.js";

// The search database is SQLite compiled to WebAssembly, not a native addon.
// It used to be `sqlite3`, which is node-gyp built: every new Node release
// ships an ABI that has no prebuilt binary yet, so `npx github:...` died with
// "Could not locate the bindings file" on any machine ahead of the prebuilds,
// and the container image had to carry python3/make/g++ to compile it. A .wasm
// build has no ABI to match and nothing to compile. It also settles FTS5:
// Node's own `node:sqlite` is built without it on the official binaries, and
// this archive is nothing but full-text search.

interface SearchDbChannel {
  /** User ids in the conversation, when the archive has recorded them. */
  members?: Array<string>;
  id: string;
  name: string;
  /**
   * Omit only when the type genuinely could not be determined. It is stored as
   * NULL rather than defaulting, because `public` is the one value a reader is
   * entitled to hand to anybody, and a guess must never land on it.
   */
  kind?: ChannelKind;
  isArchived?: boolean;
}

interface SearchDbFile {
  id?: string;
  name?: string;
  title?: string;
  filetype?: string;
  mimetype?: string;
  /** The name it was saved under, e.g. `F01QV8YFY5P.jpeg`. See archivedFileName. */
  filename?: string;
  /**
   * What was legible in the picture, from the OCR step. Indexed, never stored:
   * like a filename it is a way to find the message, not something anyone said.
   */
  ocr?: string;
}

interface SearchDbReaction {
  name?: string;
  /** How many reacted, per Slack. Authoritative even when `users` is short. */
  count?: number;
  /** Who reacted, as far as Slack said. May be shorter than `count`. */
  users?: Array<string>;
}

export interface SearchDbMessage {
  t?: string;
  u?: string;
  m?: string;
  /** Parent timestamp, on thread replies. See SearchMessage.p. */
  p?: string;
  files?: Array<SearchDbFile>;
  reactions?: Array<SearchDbReaction>;
}

/**
 * Image types Slack can display and that are worth previewing.
 *
 * The type comes from Slack's `mimetype`/`filetype` fields, never from the
 * filename. The filename cannot be trusted here for two reasons, both present
 * in the real archive: some files have no extension at all, because
 * download-files.ts takes the extension from the download URL and some URLs
 * carry none; and a PDF appears twice under one file id, once as `.pdf` and
 * once as the `.png` that the same code saves from Slack's `thumb_pdf`.
 *
 * Counted across all 74 channels and 1 084 375 messages:
 *
 *     attachments        42 422   (41 228 unique ids)
 *     image by mimetype  40 588
 *     image by filetype       0
 *     neither field         676
 *
 * So the fallback below currently never fires - every real image is caught by
 * mimetype. It stays because Slack's payload shape is not ours to depend on,
 * but if it ever starts matching something, that is news rather than routine.
 *
 * The 676 with neither field are not files. They are `hidden_by_limit` (624,
 * withheld by the free-plan retention limit), `tombstone` (51, deleted) and
 * one `file_not_found`. None of them carries a name either, so none is
 * findable by name and none has anything to preview: is_image = 0 is the
 * right answer for every one, not a gap where a picture fell through.
 */
const IMAGE_FILETYPES = new Set(["jpg", "jpeg", "png", "gif", "webp", "heic"]);

export function isImageFile(file: SearchDbFile): boolean {
  if (file.mimetype && file.mimetype.startsWith("image/")) return true;
  return IMAGE_FILETYPES.has((file.filetype || "").toLowerCase());
}

/**
 * What goes into the full-text index: the message text, plus the names and
 * titles of anything attached to it.
 *
 * The archive holds 40 124 images and a great many were posted with no
 * caption. Such a message has an empty `message`, so no search term reaches
 * it - the filename is the only thing anybody could remember about it.
 *
 * Text read out of a picture goes in the same way, but only when the caller
 * says the channel may have its pictures read (`allowOcr`). The OCR step
 * already declines to read pictures in direct messages; refusing again here
 * means a stale cache, or a file id that moved between channels, cannot put a
 * private screenshot's text into the index.
 *
 * This text goes into the INDEX only, and into a column of its own. `message`
 * in the index is what was actually written, so a search result can show it as
 * the message without echoing a filename, or a page of text read from a
 * screenshot, as though someone had typed it. A query without a column name
 * matches both columns, which is what makes the picture findable.
 */
function indexableText(
  message: SearchDbMessage,
  allowOcr: boolean,
): { message: string; attached: string } {
  const attached: Array<string> = [];

  for (const file of message.files || []) {
    if (file.name) attached.push(file.name);
    if (file.title) attached.push(file.title);
    if (allowOcr && file.ocr) attached.push(file.ocr);
  }

  return { message: message.m || "", attached: attached.join(" ") };
}

interface SearchDbInput {
  /**
   * Channel id -> each page's OLDEST timestamp, newest page first.
   *
   * The shape create-html records and search.js has always carried. It is here
   * so a reader can turn a message into a link without parsing a 110 MB
   * JavaScript file to answer one question.
   */
  pages?: Record<string, Array<string>>;
  /** User id -> display name */
  users: Record<string, string>;
  /** User id -> every name they have gone by, oldest first */
  names?: UserNames;
  /** User id -> statuses they have had, oldest first */
  statuses?: UserStatuses;
  channels: Array<SearchDbChannel>;
  loadMessages: (channelId: string) => Promise<Array<SearchDbMessage>>;
  /** Called before a channel is indexed, for progress reporting */
  onChannel?: (channel: SearchDbChannel) => void;
  /** Cutoff timestamp for messages_recent_fts (defaults to 1 year ago) */
  recentCutoff?: number;
}

interface SearchDbResult {
  /** Timestamp */
  t: string;
  /** Parent timestamp on a thread reply, so a caller can link it. */
  p: string | null;
  /** User id */
  u: string;
  /** Message text */
  m: string;
  /** Channel id */
  c: string;
  channelName: string | null;
  userName: string | null;
}

const SEARCH_SQL = `SELECT
  m.timestamp AS t,
  m.parent_timestamp AS p,
  m.user_id AS u,
  m.message AS m,
  m.channel_id AS c,
  c_tbl.name AS channelName,
  u_tbl.name AS userName
FROM messages m
JOIN messages_fts fts ON m.id = fts.id
LEFT JOIN channels c_tbl ON m.channel_id = c_tbl.id
LEFT JOIN users u_tbl ON m.user_id = u_tbl.id
WHERE messages_fts MATCH ?
ORDER BY rank
LIMIT ?`;

export function openSearchDatabase(dbPath: string): SearchDatabase {
  return new Database(dbPath);
}

export function countMessages(db: SearchDatabase): number {
  const row = db.get("SELECT COUNT(*) AS count FROM messages") as {
    count: number;
  } | null;

  return row ? Number(row.count) : 0;
}

export async function buildSearchDatabase(
  dbPath: string,
  {
    users,
    names,
    statuses,
    channels,
    loadMessages,
    onChannel,
    pages,
    recentCutoff,
  }: SearchDbInput,
): Promise<void> {
  // Start fresh rather than update in place: the archive is rebuilt wholesale,
  // and a fresh file cannot inherit rows for messages that have since gone.
  await fs.ensureDir(path.dirname(dbPath));
  await fs.remove(dbPath);
  // SQLite's lock here is a directory beside the file, and a run that crashes
  // leaves it, and its journal, behind: every later run then ended at
  // "database is locked". They belong to the file just removed.
  await fs.remove(`${dbPath}.lock`);
  await fs.remove(`${dbPath}-journal`);

  const db = openSearchDatabase(dbPath);

  try {
    // Before any table exists, because after one does this is ignored.
    //
    // The browser reads this file over HTTP range requests, a few pages at a
    // time, so the page size decides how much of the corpus a phone downloads
    // to answer one query. At the 4096-byte default every read drags in four
    // times what it needs; 1024 is what sql.js-httpvfs asks for.
    db.exec("PRAGMA page_size = 1024");

    // kind and is_archived exist so a reader can withhold what it should not
    // show. The archive holds private channels and direct messages next to
    // public ones, and without the type in the row there is no way to tell
    // them apart at query time. Both are nullable: an unknown channel is a
    // reader's problem to refuse, not the writer's to guess at.
    db.exec(`CREATE TABLE channels (
      id TEXT PRIMARY KEY,
      name TEXT,
      kind TEXT,
      is_archived INTEGER
    )`);
    db.exec("CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT)");

    // Every name a person has gone by, one row each. Not a column on `users`:
    // somebody here has had 33, and the question "who was John Stuart Bill in
    // 2021" is a lookup, not a string somebody has to split.
    db.exec(`CREATE TABLE user_names (
      user_id TEXT,
      nick    TEXT,
      first   TEXT,
      last    TEXT,
      sources TEXT,
      -- display, handle or real: an account's @-handle, the display name
      -- everybody sees, and the real-name field are three different things,
      -- and answering "who was this" with the wrong one is a wrong answer.
      kinds   TEXT
    )`);
    db.exec("CREATE INDEX user_names_user_id ON user_names (user_id)");
    db.exec("CREATE INDEX user_names_nick ON user_names (nick)");

    // What people's statuses said, and when they were seen saying it. Slack
    // keeps no history, so this exists only from the run that first recorded
    // it - and a reader searching for "kaljalla" should find the person as
    // well as the messages.
    db.exec(`CREATE TABLE user_statuses (
      user_id TEXT,
      text    TEXT,
      emoji   TEXT,
      first   TEXT,
      last    TEXT,
      -- status or title. This workspace uses the title field for jokes the
      -- same way it uses the status line, but they are still two fields.
      kind    TEXT
    )`);
    db.exec("CREATE INDEX user_statuses_user_id ON user_statuses (user_id)");

    // Who was in each conversation. This is what per-conversation access needs
    // - showing a private channel or a DM only to the people who were in it -
    // and it is the one question an archive cannot answer retroactively.
    db.exec(`CREATE TABLE channel_members (
      channel_id TEXT,
      user_id    TEXT
    )`);
    db.exec(
      "CREATE INDEX channel_members_channel_id ON channel_members (channel_id)",
    );
    db.exec(
      "CREATE INDEX channel_members_user_id ON channel_members (user_id)",
    );
    db.exec(`CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      channel_id TEXT,
      user_id TEXT,
      timestamp TEXT,
      -- Set on thread replies: the message this one answers. A reply's own
      -- timestamp cannot find its page, because the page index is built from
      -- top-level timestamps only.
      parent_timestamp TEXT,
      message TEXT
    )`);
    db.exec(
      "CREATE VIRTUAL TABLE messages_fts USING fts5(id UNINDEXED, channel_id UNINDEXED, user_id UNINDEXED, timestamp UNINDEXED, parent_timestamp UNINDEXED, message, attached, prefix='2 3')",
    );
    db.exec(
      "CREATE VIRTUAL TABLE messages_recent_fts USING fts5(id UNINDEXED, channel_id UNINDEXED, user_id UNINDEXED, timestamp UNINDEXED, parent_timestamp UNINDEXED, message, attached, prefix='2 3')",
    );

    // The two questions the search page asks without any text to match on:
    // everything in this channel, everything this person said. Unindexed they
    // are full scans - a second on this machine, and over range requests a
    // download of the whole corpus, which is what the range requests exist to
    // avoid. The timestamp is in the index because those searches are ordered
    // newest first and an index that ends at the filter still leaves a sort.
    db.exec(
      "CREATE INDEX messages_channel_ts ON messages (channel_id, timestamp DESC)",
    );
    db.exec(
      "CREATE INDEX messages_user_ts ON messages (user_id, timestamp DESC)",
    );

    // And the third question, which has neither a channel nor a person in it:
    // what was said between these two dates. The other two indexes cannot
    // answer it - they are keyed on the column that is not being filtered.
    db.exec("CREATE INDEX messages_ts ON messages (timestamp DESC)");

    // The replies to a message, found by the message they answer. The search
    // page counts them for every result it shows, and without this each count
    // is a walk of the whole table. Partial, because most messages are not
    // replies and the index ships in the file the browser downloads.
    db.exec(
      "CREATE INDEX messages_thread ON messages (channel_id, parent_timestamp) WHERE parent_timestamp IS NOT NULL",
    );

    // Attachments in their own table, tied to the message that carried them.
    // Channel kind reaches a file through its message, so the one gate that
    // withholds direct messages withholds their attachments too. A second
    // rule for files could drift from the first; there isn't one.
    db.exec(`CREATE TABLE files (
      id         TEXT PRIMARY KEY,
      message_id TEXT,
      channel_id TEXT,
      user_id    TEXT,
      timestamp  TEXT,
      name       TEXT,
      title      TEXT,
      filetype   TEXT,
      mimetype   TEXT,
      -- What it was saved as, e.g. F01QV8YFY5P.jpeg - null for a file the
      -- archive never downloaded (hidden by the free-plan limit, or a Google
      -- Doc that was never a file), which the media browser has nothing to
      -- show or link for.
      filename   TEXT,
      is_image   INTEGER
    )`);
    db.exec("CREATE INDEX files_message_id ON files (message_id)");
    // The media browser's three questions, the same shape as the messages
    // table's: everything in this channel, everything from this person, and
    // plain newest-first when neither is asked - all ordered by timestamp,
    // which is also the order "Random" would rather not scan without an index
    // for the filtered case being reasonably small to begin with.
    db.exec(
      "CREATE INDEX files_channel_ts ON files (channel_id, timestamp DESC)",
    );
    db.exec("CREATE INDEX files_user_ts ON files (user_id, timestamp DESC)");
    db.exec("CREATE INDEX files_ts ON files (timestamp DESC)");

    // Reactions are two different facts, so they are two tables.
    //
    // `count` is how many people reacted. `users` is who. They are not the
    // same claim: Slack truncates the user list on heavily-reacted messages
    // while keeping the count honest, so they disagree in a known direction -
    // attribution undercounts, the total does not. Deriving a total by
    // counting rows would therefore understate exactly the messages people
    // most want to ask about.
    //
    // I measured 22 350 reaction entries in this archive and found no
    // disagreement, which was weaker evidence than it looked: the largest
    // reaction in that sample was 8, far below where Slack starts truncating.
    // Absence of the case in a sample that could not contain it is not
    // evidence of its absence.
    //
    // Reactions live or die with their message, so anything excluded from the
    // index takes its reactions with it - no separate rule that could drift
    // from the one guarding messages.
    db.exec(`CREATE TABLE reactions (
      message_id TEXT,
      channel_id TEXT,
      name       TEXT,
      count      INTEGER,
      PRIMARY KEY (message_id, name)
    )`);
    db.exec("CREATE INDEX reactions_message_id ON reactions (message_id)");
    db.exec("CREATE INDEX reactions_name ON reactions (name)");

    // Attribution, separately, because it is separately incomplete.
    db.exec(`CREATE TABLE reaction_users (
      message_id TEXT,
      name       TEXT,
      user_id    TEXT,
      PRIMARY KEY (message_id, name, user_id)
    )`);
    db.exec("CREATE INDEX reaction_users_user_id ON reaction_users (user_id)");

    // Which rendered page holds a message.
    //
    // A search result that cannot be opened in context is half an answer, and
    // the page number has only ever existed in search.js - which is 110 MB of
    // JavaScript, and no reasonable reader parses that to place one message.
    //
    // Pages run newest first and each row records that page's OLDEST
    // timestamp, so the page holding a message is the first whose oldest entry
    // is at or below it. A timestamp older than every row resolves to nothing
    // rather than to page 0: the index cannot say, and a caller handed a
    // confident wrong page would link people to the wrong conversation.
    db.exec(`CREATE TABLE pages (
      channel_id TEXT,
      page       INTEGER,
      oldest_ts  TEXT,
      PRIMARY KEY (channel_id, page)
    )`);
    db.exec("CREATE INDEX pages_channel_ts ON pages (channel_id, oldest_ts)");

    db.exec("BEGIN TRANSACTION");

    const pageStmt = db.prepare(
      "INSERT OR REPLACE INTO pages (channel_id, page, oldest_ts) VALUES (?, ?, ?)",
    );
    for (const [channelId, boundaries] of Object.entries(pages || {})) {
      (boundaries || []).forEach((oldest, index) => {
        if (oldest) pageStmt.run([channelId, index, String(oldest)]);
      });
    }
    pageStmt.finalize();

    const memberStmt = db.prepare(
      "INSERT INTO channel_members (channel_id, user_id) VALUES (?, ?)",
    );
    for (const channel of channels) {
      for (const userId of channel.members || []) {
        memberStmt.run([channel.id, userId]);
      }
    }
    memberStmt.finalize();

    const channelStmt = db.prepare(
      "INSERT OR REPLACE INTO channels (id, name, kind, is_archived) VALUES (?, ?, ?, ?)",
    );
    const msgStmt = db.prepare(
      `INSERT OR REPLACE INTO messages
       (id, channel_id, user_id, timestamp, parent_timestamp, message)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    // Channels arrive one after another, but the full-text index must be
    // filled oldest first: its rowid is then the message's age, and "oldest
    // first" or "newest first" is a walk along the match list that stops
    // after one page. Sorting by the unindexed timestamp column instead reads
    // every match, which on a common word is more than the page may fetch.
    // So rows wait here and move across in order once all channels are in.
    db.exec(
      "CREATE TEMP TABLE fts_stage (id TEXT, channel_id TEXT, user_id TEXT, timestamp TEXT, parent_timestamp TEXT, message TEXT, attached TEXT)",
    );
    const ftsStmt = db.prepare(
      `INSERT INTO fts_stage
       (id, channel_id, user_id, timestamp, parent_timestamp, message, attached)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    // INSERT OR REPLACE because one file id can appear more than once: Slack
    // reuses it when a file is re-shared into another message. Last write
    // wins, which is right for the file's own metadata - it is one file - but
    // note the consequence: `message_id` then names the most recent share
    // rather than the original. Anything that needs "where did this first
    // appear" wants a join table, not this column.
    // INSERT OR REPLACE rather than INSERT: the same reactor cannot react
    // twice with the same emoji, so a repeat is the same fact arriving again.
    const reactionStmt = db.prepare(
      `INSERT OR REPLACE INTO reactions (message_id, channel_id, name, count)
       VALUES (?, ?, ?, ?)`,
    );
    const reactionUserStmt = db.prepare(
      `INSERT OR REPLACE INTO reaction_users (message_id, name, user_id)
       VALUES (?, ?, ?)`,
    );
    const fileStmt = db.prepare(
      `INSERT OR REPLACE INTO files
       (id, message_id, channel_id, user_id, timestamp, name, title, filetype, mimetype, filename, is_image)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const visibleUsers = new Set<string>();

    for (const channel of channels) {
      if (!channel.id) continue;

      onChannel?.(channel);
      channelStmt.run([
        channel.id,
        channel.name,
        channel.kind ?? null,
        channel.isArchived === undefined ? null : channel.isArchived ? 1 : 0,
      ]);

      const messages = await loadMessages(channel.id);

      for (const userId of channel.members || []) {
        if (userId) visibleUsers.add(userId);
      }

      for (const message of messages) {
        if (!message.t) continue;

        const id = `${channel.id}-${message.t}`;
        const text = message.m || "";

        if (message.u) visibleUsers.add(message.u);

        msgStmt.run([
          id,
          channel.id,
          message.u ?? null,
          message.t,
          message.p ?? null,
          text,
        ]);
        const indexed = indexableText(message, isOcrAllowedKind(channel.kind));
        ftsStmt.run([
          id,
          channel.id,
          message.u ?? null,
          message.t,
          message.p ?? null,
          indexed.message,
          indexed.attached,
        ]);

        for (const reaction of message.reactions || []) {
          if (!reaction.name) continue;

          const named = (reaction.users || []).filter(Boolean);
          // Fall back to the number of names only when Slack sent no count -
          // never the other way round, since the count is the reliable half.
          const total =
            typeof reaction.count === "number" ? reaction.count : named.length;

          reactionStmt.run([id, channel.id, reaction.name, total]);

          for (const reactor of named) {
            visibleUsers.add(reactor);
            reactionUserStmt.run([id, reaction.name, reactor]);
          }
        }

        for (const file of message.files || []) {
          if (!file.id) continue;
          fileStmt.run([
            file.id,
            id,
            channel.id,
            message.u ?? null,
            message.t,
            file.name ?? null,
            file.title ?? null,
            file.filetype ?? null,
            file.mimetype ?? null,
            file.filename ?? null,
            isImageFile(file) ? 1 : 0,
          ]);
        }
      }
    }

    channelStmt.finalize();
    msgStmt.finalize();
    ftsStmt.finalize();
    fileStmt.finalize();
    reactionStmt.finalize();
    reactionUserStmt.finalize();

    db.exec(
      `INSERT INTO messages_fts
       (id, channel_id, user_id, timestamp, parent_timestamp, message, attached)
       SELECT id, channel_id, user_id, timestamp, parent_timestamp, message, attached
       FROM fts_stage ORDER BY CAST(timestamp AS REAL), id`,
    );
    db.exec("DROP TABLE fts_stage");

    const maxRow = db.get("SELECT MAX(timestamp) AS max_t FROM messages") as {
      max_t: string | null;
    } | null;
    const maxTs = maxRow?.max_t ? Number(maxRow.max_t) : Date.now() / 1000;
    const defaultCutoff = Math.max(0, Math.floor(maxTs - 365 * 24 * 3600));
    const cutoff = recentCutoff !== undefined ? recentCutoff : defaultCutoff;
    db.run(
      `INSERT INTO messages_recent_fts
       (id, channel_id, user_id, timestamp, parent_timestamp, message, attached)
       SELECT id, channel_id, user_id, timestamp, parent_timestamp, message, attached
       FROM messages_fts
       WHERE timestamp >= ?
       ORDER BY rowid`,
      [String(cutoff)],
    );

    // Only people who appear in this index. The workspace directory names
    // everyone, including those who only ever DMed, and that list used to
    // ship in the published search.db.
    const userStmt = db.prepare(
      "INSERT OR REPLACE INTO users (id, name) VALUES (?, ?)",
    );
    for (const [userId, name] of Object.entries(users)) {
      if (!visibleUsers.has(userId)) continue;
      userStmt.run([userId, name]);
    }
    userStmt.finalize();

    const nameStmt = db.prepare(
      `INSERT INTO user_names (user_id, nick, first, last, sources, kinds)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const [userId, userNames] of Object.entries(names || {})) {
      if (!visibleUsers.has(userId)) continue;
      for (const name of userNames) {
        nameStmt.run([
          userId,
          name.nick,
          name.first,
          name.last,
          name.sources.join(","),
          (name.kinds || []).join(","),
        ]);
      }
    }
    nameStmt.finalize();

    const statusStmt = db.prepare(
      `INSERT INTO user_statuses (user_id, text, emoji, first, last, kind)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const [userId, userStatuses] of Object.entries(statuses || {})) {
      if (!visibleUsers.has(userId)) continue;
      for (const status of userStatuses) {
        statusStmt.run([
          userId,
          status.text,
          status.emoji,
          status.first,
          status.last,
          status.kind || "status",
        ]);
      }
    }
    statusStmt.finalize();

    db.exec("INSERT INTO messages_fts(messages_fts) VALUES ('optimize')");
    db.exec(
      "INSERT INTO messages_recent_fts(messages_recent_fts) VALUES ('optimize')",
    );

    db.exec("COMMIT");
    db.exec("VACUUM");
  } finally {
    db.close();
  }
}

export function searchDatabase(
  db: SearchDatabase,
  query: string,
  limit: number = 100,
): Array<SearchDbResult> {
  const { cleanQuery, phrases } = parseSearchQuery(query);

  // Punctuation separates words rather than vanishing from between them.
  //
  // This used to strip non-word characters inside each word, which turned
  // "kissa-katolla" into "kissakatolla" and matched nothing - while FTS5's own
  // tokenizer had indexed "kissa-katolla.png" as kissa / katolla / png. A
  // query tokenizer that disagrees with the index tokenizer is the one thing
  // it must not do, and it failed silently rather than erroring. Filenames are
  // mostly hyphens, underscores and dots, so this is the common case now.
  //
  // Splitting still neutralises FTS5's operators (*, ^, parentheses and so
  // on) by turning them into separators, which is what the stripping was for.
  const ftsQuery = cleanQuery
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((word) => word.length > 0)
    .map((word) => `"${word}"*`)
    .join(" AND ");

  if (!ftsQuery) return [];

  let rows: Array<SearchDbResult> = [];

  try {
    rows = db.all(SEARCH_SQL, [
      ftsQuery,
      limit,
    ]) as unknown as Array<SearchDbResult>;
  } catch (error) {
    console.error("Database search error:", error);
    return [];
  }

  // Quoted phrases are checked on the stored text, not by FTS: the index is
  // tokenized, so it cannot tell "new processor" from "processor new".
  return filterResultsByPhrases(rows, phrases);
}
