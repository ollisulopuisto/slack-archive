/**
 * What the search page asks the database, shared with the browser.
 *
 * The page used to ship every message to the reader and index them there: a
 * hundred megabytes of JavaScript, a million objects, and a MiniSearch index
 * built on the main thread. Desktops survived it. An iPhone did not - Safari
 * killed the tab before the first query, on the same WiFi that served the
 * pages fine.
 *
 * So the index stays a database and the browser reads the parts of it that a
 * query touches, over HTTP range requests. These are the queries it sends, in
 * a module rather than in the page, because a query that decides which
 * messages a reader may see is worth testing.
 */

export interface SearchRequest {
  query: string;
  channel?: string;
  /**
   * Only these channels, for a caller that may not see all of them. An empty
   * list matches nothing: "may see no channel" must not read as "no limit".
   */
  channels?: string[];
  user?: string;
  /** Epoch seconds; messages at or after this moment. */
  after?: number;
  /** Epoch seconds; messages strictly before this moment. */
  before?: number;
  limit?: number;
  sort?: "score" | "relevance" | "newest" | "oldest" | string;
  threads?: "all" | "roots" | "replies";
  recent?: boolean;
  /**
   * Only messages that carry a saved file, each with its first file described
   * on the row so the page can show it.
   *
   * The text still matches what the full-text index holds for the message: its
   * caption, the names and titles of its files, and what the OCR step read out
   * of a picture. That is the point of the toggle - a screenshot with no
   * caption is found by what it says.
   */
  media?: boolean;
}

export interface SearchSql {
  sql: string;
  params: Array<string | number>;
}

/** Every quoted "phrase" in the query, and what is left once they are gone. */
function splitPhrases(query: string) {
  const phrases: string[] = [];
  const rest = query.replace(/"([^"]*)"/g, (_whole, phrase: string) => {
    if (phrase.trim()) phrases.push(phrase.trim());
    return " ";
  });

  return { phrases, rest };
}

/** An FTS5 string literal: the only escape it has is a doubled quote. */
function quoted(term: string) {
  return `"${term.replace(/"/g, '""')}"`;
}

/**
 * The query as FTS5 reads it.
 *
 * Every term is quoted, because a colon, a hyphen or a bracket is an operator
 * to FTS5 and an ordinary character to somebody typing a search - unquoted,
 * `foo:bar` is a column filter and `-baz` is a syntax error thrown in the
 * reader's face. Words match on prefix and are ANDed, which is what the old
 * client-side index did; a quoted phrase stays a phrase.
 */
export function toMatchExpression(query: string): string | undefined {
  const { phrases, rest } = splitPhrases(query);
  const words = rest.split(/\s+/).filter((word) => word.trim().length > 0);
  const terms = [
    ...phrases.map((phrase) => quoted(phrase)),
    ...words.map((word) => `${quoted(word)}*`),
  ];

  return terms.length > 0 ? terms.join(" AND ") : undefined;
}

/**
 * An epoch second as the archive writes it: ten digits, no fraction.
 *
 * Padded because the comparison is lexicographic - a nine-digit bound would
 * sort above every real timestamp and quietly match nothing.
 */
function bound(seconds: number) {
  return String(Math.floor(seconds)).padStart(10, "0");
}

const MESSAGE_COLUMNS = `m.id id, m.channel_id c, m.user_id u, m.timestamp t,
      m.parent_timestamp p, m.message m_text`;

const FTS_COLUMNS = `f.id id, f.channel_id c, f.user_id u, f.timestamp t,
      f.parent_timestamp p, f.message m_text`;

/**
 * A message that carries a file the archive saved.
 *
 * `filename` is NULL for exactly the files with nothing to show: hidden by the
 * free-plan limit, or a Google Doc that was never a file. Such a message is not
 * media, whatever its `files` rows say.
 */
function hasSavedFile(messageId: string) {
  return `exists (select 1 from files mf where mf.message_id = ${messageId} and mf.filename is not null)`;
}

/**
 * The first saved file of a message, as columns of the result row.
 *
 * Correlated subqueries rather than a join: a message with three pictures must
 * stay one result, and `files_message_id` makes each lookup an index probe on
 * the fifty rows the page asks for.
 */
function firstFileColumns(messageId: string) {
  const first = (column: string) =>
    `(select ${column} from files mf where mf.message_id = ${messageId} and mf.filename is not null order by mf.id limit 1)`;

  return `,
      ${first("mf.filename")} file_name,
      ${first("mf.is_image")} file_is_image,
      ${first("coalesce(nullif(mf.title, ''), mf.name)")} file_label,
      (select count(*) from files mf where mf.message_id = ${messageId} and mf.filename is not null) file_count`;
}

/**
 * What people reacted with and how many replied in the thread, as columns of
 * the result row.
 *
 * `reaction_list` is every emoji on the message with its count, which is
 * Slack's own (see search-db.ts), joined into one string so a message with
 * three reactions is still one result: `name`, character 31, `count`, and
 * character 30 between emoji. Control characters, because an emoji name can
 * hold a colon (`+1::skin-tone-3`) and a printable separator could turn up in
 * one. The page splits on the same two; see parseReactions in search-app.tsx.
 * It is not ordered here: group_concat promises no order, so the page sorts.
 *
 * Replies are the messages whose parent is this one. Both are correlated
 * subqueries, so each row shown costs an index probe.
 */
function signalColumns(
  messageId: string,
  channelId: string,
  timestamp: string,
) {
  return `,
      (select group_concat(sr.name || char(31) || sr.count, char(30)) from reactions sr where sr.message_id = ${messageId}) reaction_list,
      (select count(*) from messages tr where tr.channel_id = ${channelId} and tr.parent_timestamp is not null and tr.parent_timestamp = ${timestamp}) reply_count`;
}

/**
 * The query for one search, or nothing when there is nothing to ask.
 *
 * With text and default sort, the full-text index answers and orders by relevance.
 * With only filters set - everything this person said, everything in this channel -
 * there is no relevance to order by, so it is newest first.
 * If explicitly requested, results can be sorted newest first or oldest first.
 */
export function buildSearchSql(request: SearchRequest): SearchSql | undefined {
  const {
    channel,
    channels,
    user,
    after,
    before,
    sort,
    threads = "all",
    limit = 50,
    recent = false,
    media = false,
  } = request;
  const match = toMatchExpression(request.query || "");
  const hasFilter = Boolean(
    channel ||
    user ||
    after ||
    before ||
    media ||
    (threads && threads !== "all"),
  );

  if (!match && !hasFilter) {
    return undefined;
  }

  const params: Array<string | number> = [];
  const where: string[] = [];

  if (match) {
    const ftsTable = recent ? "messages_recent_fts" : "messages_fts";
    const from = `from ${ftsTable} f`;
    where.push(`f.${ftsTable} match ?`);
    params.push(match);

    if (channel) {
      where.push("f.channel_id = ?");
      params.push(channel);
    }

    if (channels) {
      where.push(`f.channel_id in (${channels.map(() => "?").join(", ")})`);
      params.push(...channels);
    }

    if (user) {
      where.push("f.user_id = ?");
      params.push(user);
    }

    if (threads === "roots") {
      where.push("f.parent_timestamp is null");
    } else if (threads === "replies") {
      where.push("f.parent_timestamp is not null");
    }

    if (after) {
      where.push("f.timestamp >= ?");
      params.push(bound(after));
    }

    if (before) {
      where.push("f.timestamp < ?");
      params.push(bound(before));
    }

    if (media) {
      where.push(hasSavedFile("f.id"));
    }

    let orderBy = "rank";
    if (sort === "newest") {
      orderBy = "f.rowid desc";
    } else if (sort === "oldest") {
      orderBy = "f.rowid asc";
    } else if (sort === "score" || sort === "relevance") {
      orderBy = "rank";
    }

    params.push(limit);

    return {
      sql: `select ${FTS_COLUMNS}${signalColumns("f.id", "f.channel_id", "f.timestamp")}${media ? firstFileColumns("f.id") : ""}
    ${from}
   where ${where.join(" and ")}
   order by ${orderBy}
   limit ?`,
      params,
    };
  }

  // Without text query, filter messages table directly using B-tree indexes
  const from = "from messages m";

  if (channel) {
    where.push("m.channel_id = ?");
    params.push(channel);
  }

  if (channels) {
    where.push(`m.channel_id in (${channels.map(() => "?").join(", ")})`);
    params.push(...channels);
  }

  if (user) {
    where.push("m.user_id = ?");
    params.push(user);
  }

  if (threads === "roots") {
    where.push("m.parent_timestamp is null");
  } else if (threads === "replies") {
    where.push("m.parent_timestamp is not null");
  }

  if (after) {
    where.push("m.timestamp >= ?");
    params.push(bound(after));
  }

  if (before) {
    where.push("m.timestamp < ?");
    params.push(bound(before));
  }

  if (media) {
    where.push(hasSavedFile("m.id"));
  }

  let orderBy = "m.timestamp desc";
  if (sort === "oldest") {
    orderBy = "m.timestamp asc";
  }

  params.push(limit);

  return {
    sql: `select ${MESSAGE_COLUMNS}${signalColumns("m.id", "m.channel_id", "m.timestamp")}${media ? firstFileColumns("m.id") : ""}
    ${from}
   where ${where.join(" and ")}
   order by ${orderBy}
   limit ?`,
    params,
  };
}

const FILE_COLUMNS = `f.id id, f.channel_id c, f.user_id u, f.timestamp t,
      f.message_id message_id, f.name name, f.title title,
      f.filetype filetype, f.mimetype mimetype, f.filename filename,
      f.is_image is_image, m.message m_text`;

export interface MediaRequest {
  channel?: string;
  user?: string;
  /** Epoch seconds; files posted at or after this moment. */
  after?: number;
  /** Epoch seconds; files posted strictly before this moment. */
  before?: number;
  limit?: number;
  /** One file, in no particular order, rather than a page of them. */
  random?: boolean;
}

/**
 * The media browser's query: channel, sender and date are all optional, and
 * "Random" is the same query with a different order rather than a different
 * table scan - the filters it was already asked for still apply to the one
 * row it returns.
 *
 * Only files the archive actually saved: a file Slack hid behind the
 * free-plan limit, or a Google Doc that was never a file, has nothing to
 * show or to link, and `filename` is NULL for exactly those.
 *
 * Left-joins messages on message_id so any text message accompanying the
 * media is returned without requiring a separate query.
 */
export function buildMediaSql(request: MediaRequest = {}): SearchSql {
  const { channel, user, after, before, limit = 60, random = false } = request;
  const params: Array<string | number> = [];
  const where: string[] = ["f.filename is not null"];

  if (channel) {
    where.push("f.channel_id = ?");
    params.push(channel);
  }

  if (user) {
    where.push("f.user_id = ?");
    params.push(user);
  }

  if (after) {
    where.push("f.timestamp >= ?");
    params.push(bound(after));
  }

  if (before) {
    where.push("f.timestamp < ?");
    params.push(bound(before));
  }

  params.push(random ? 1 : limit);

  return {
    sql: `select ${FILE_COLUMNS}
    from files f
    left join messages m on f.message_id = m.id
   where ${where.join(" and ")}
   order by ${random ? "random()" : "f.timestamp desc"}
   limit ?`,
    params,
  };
}
