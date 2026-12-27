import { ConversationsHistoryResponse } from "@slack/web-api";
import ora from "ora";

import { isHiddenFile } from "./archived-files.js";
import { Channel, ArchiveMessage, Message, Users } from "./interfaces.js";
import { getMessages, messagesCache } from "./data-load.js";
import { slackErrorCode } from "./slack-errors.js";
import { isThread } from "./threads.js";
import { downloadUser } from "./users.js";
import { getWebClient } from "./web-client.js";

function isConversation(input: any): input is ConversationsHistoryResponse {
  return !!input.messages;
}

const INACCESSIBLE_CHANNEL_ERRORS = new Set([
  "channel_not_found",
  "not_in_channel",
  "method_not_supported_for_channel_type",
  "missing_scope",
  "access_denied",
  "ekm_access_denied",
  "restricted_action",
]);

const INACCESSIBLE_THREAD_ERRORS = new Set([
  ...INACCESSIBLE_CHANNEL_ERRORS,
  "thread_not_found",
]);

export function isInaccessibleChannelError(error: unknown): boolean {
  const code = slackErrorCode(error);
  return !!code && INACCESSIBLE_CHANNEL_ERRORS.has(code);
}

function isInaccessibleThreadError(error: unknown): boolean {
  const code = slackErrorCode(error);
  return !!code && INACCESSIBLE_THREAD_ERRORS.has(code);
}

/**
 * Compare two Slack timestamps (`"<seconds>.<microseconds>"`) ascending without
 * losing microsecond precision to IEEE-754 double rounding.
 */
export function compareSlackTs(a: string = "0", b: string = "0"): number {
  const [aSecStr = "0", aSubStr = "0"] = a.split(".");
  const [bSecStr = "0", bSubStr = "0"] = b.split(".");
  const aSec = Number.parseInt(aSecStr, 10) || 0;
  const bSec = Number.parseInt(bSecStr, 10) || 0;
  if (aSec !== bSec) return aSec - bSec;

  const width = Math.max(aSubStr.length, bSubStr.length);
  if (width === 0) return 0;

  const aSub = Number.parseInt(aSubStr.padEnd(width, "0"), 10) || 0;
  const bSub = Number.parseInt(bSubStr.padEnd(width, "0"), 10) || 0;
  return aSub - bSub;
}

/**
 * Integer sort key for a Slack timestamp: `seconds * 1e6 + microseconds`.
 * Slack sub-second fields have at most 6 digits; padding to that fixed width
 * makes this exactly equivalent to compareSlackTs while parsing each ts once
 * instead of once per comparison. Returns undefined when the sub-second field
 * has more than 6 digits (never produced by Slack), so callers can fall back.
 */
function slackTsKey(ts: string = "0"): number | undefined {
  const dot = ts.indexOf(".");
  const secStr = dot === -1 ? ts : ts.slice(0, dot);
  const subStr = dot === -1 ? "" : ts.slice(dot + 1);
  if (subStr.length > 6) return undefined;
  const sec = Number.parseInt(secStr, 10) || 0;
  const sub = Number.parseInt(subStr.padEnd(6, "0"), 10) || 0;
  return sec * 1e6 + sub;
}

/**
 * Sort messages by Slack ts, parsing each timestamp once (O(n) parses total)
 * instead of once per comparison (O(n log n) parses). Stable and exactly
 * matches compareSlackTs ordering; timestamps with >6 sub-second digits fall
 * back to the comparator.
 */
export function sortBySlackTs(
  messages: Array<ArchiveMessage>,
  order: "asc" | "desc" = "desc",
): Array<ArchiveMessage> {
  const keys = new Array<number>(messages.length);
  for (let i = 0; i < messages.length; i++) {
    const key = slackTsKey(messages[i]?.ts);
    if (key === undefined) {
      const sign = order === "desc" ? -1 : 1;
      return [...messages].sort((a, b) => sign * compareSlackTs(a.ts, b.ts));
    }
    keys[i] = key;
  }
  const decorated = messages.map((message, index) => ({
    key: keys[index],
    index,
    message,
  }));
  decorated.sort((a, b) => {
    const diff = order === "desc" ? b.key - a.key : a.key - b.key;
    return diff !== 0 ? diff : a.index - b.index;
  });
  return decorated.map((d) => d.message);
}

export function hasHiddenFiles(messages?: Array<Message>): boolean {
  if (!messages) return false;
  return messages.some(
    (msg) =>
      Array.isArray(msg.files) && msg.files.some((file) => isHiddenFile(file)),
  );
}

export function mergeFiles(
  oldFiles?: Array<any>,
  freshFiles?: Array<any>,
): { files: Array<any> | undefined; upgradedHidden: boolean } {
  if (!freshFiles) {
    return { files: oldFiles, upgradedHidden: false };
  }

  if (!oldFiles || oldFiles.length === 0) {
    return { files: freshFiles, upgradedHidden: false };
  }

  const oldById = new Map<string, any>();
  for (const file of oldFiles) {
    if (file?.id) {
      oldById.set(file.id, file);
    }
  }

  let upgradedHidden = false;
  const merged = freshFiles.map((freshFile) => {
    const oldFile = freshFile?.id ? oldById.get(freshFile.id) : undefined;
    if (!oldFile) return freshFile;

    // Never downgrade an already-archived file URL back to a free-plan stub.
    if (isHiddenFile(freshFile) && !isHiddenFile(oldFile)) {
      return oldFile;
    }

    if (isHiddenFile(oldFile) && !isHiddenFile(freshFile)) {
      upgradedHidden = true;
    }

    return freshFile;
  });

  return { files: merged, upgradedHidden };
}

/** What Slack leaves where the message that started a thread was deleted. */
const isTombstone = (message: ArchiveMessage) =>
  message.subtype === "tombstone";

/** Everybody's reactions as one comparable value, whatever order they are in. */
function reactionKey(message: ArchiveMessage): string {
  return (message.reactions || [])
    .map(({ name, count }) => `${name} ${count}`)
    .sort()
    .join("\n");
}

export function mergeMessage(
  oldMsg: ArchiveMessage,
  freshMsg: ArchiveMessage,
): { message: ArchiveMessage; changed: boolean } {
  const { files, upgradedHidden } = mergeFiles(oldMsg.files, freshMsg.files);
  const replyCountGrew =
    (freshMsg.reply_count || 0) >
    Math.max(oldMsg.reply_count || 0, oldMsg.replies?.length || 0);

  // What is archived stays archived. A deleted message without a thread simply
  // stops being listed; one with a thread comes back as "This message was
  // deleted", which must not be taken for its new text. Its thread goes on.
  if (isTombstone(freshMsg) && !isTombstone(oldMsg)) {
    const { reply_count, latest_reply } = freshMsg;
    return {
      message: { ...oldMsg, reply_count, latest_reply },
      changed: replyCountGrew,
    };
  }

  const merged: ArchiveMessage = {
    ...oldMsg,
    ...freshMsg,
  };

  if (files !== undefined) {
    merged.files = files;
  }

  // Slack leaves the field out when the last reaction is taken back.
  if (freshMsg.reactions === undefined) {
    delete merged.reactions;
  }

  // `conversations.history` omits thread replies; preserve what is already on disk.
  if (oldMsg.replies !== undefined && freshMsg.replies === undefined) {
    merged.replies = oldMsg.replies;
  }

  return {
    message: merged,
    changed:
      upgradedHidden ||
      replyCountGrew ||
      (oldMsg.text || "") !== (freshMsg.text || "") ||
      reactionKey(oldMsg) !== reactionKey(freshMsg),
  };
}

/**
 * Deduplicate and merge incoming Slack message pages into existing archived
 * messages in O(1) per message without retaining duplicate arrays in memory.
 */
export function createMessageMerger(existing: Array<ArchiveMessage>) {
  const byTs = new Map<string, ArchiveMessage>();
  const existingTs = new Set<string>();
  const changedTs = new Set<string>();

  for (const msg of existing) {
    if (!msg?.ts) continue;
    if (!byTs.has(msg.ts)) {
      byTs.set(msg.ts, msg);
      existingTs.add(msg.ts);
    }
  }

  return {
    addBatch(incoming: Array<ArchiveMessage>) {
      for (const fresh of incoming) {
        if (!fresh?.ts) continue;
        const current = byTs.get(fresh.ts);
        if (!current) {
          byTs.set(fresh.ts, fresh);
          changedTs.add(fresh.ts);
        } else {
          const { message, changed } = mergeMessage(current, fresh);
          byTs.set(fresh.ts, message);
          if (!existingTs.has(fresh.ts) || changed) {
            changedTs.add(fresh.ts);
          }
        }
      }
    },
    size(): number {
      return byTs.size;
    },
    changedCount(): number {
      return changedTs.size;
    },
    messagesDesc(): Array<ArchiveMessage> {
      return sortBySlackTs(Array.from(byTs.values()), "desc");
    },
    messagesAsc(): Array<ArchiveMessage> {
      return sortBySlackTs(Array.from(byTs.values()), "asc");
    },
  };
}

interface DownloadMessagesOptions {
  backfill?: boolean;
  /**
   * How many days before the newest archived message to read again.
   *
   * A message is not finished when it is posted. People react to it and answer
   * it for days, and Slack only says so on the message itself - a run that
   * asks for what is newer than the newest message never hears of it.
   */
  refreshDays?: number;
  /** Read every thread again that has had a reply since this moment. */
  threadsSince?: number;
}

export const DAY = 24 * 60 * 60;

interface DownloadMessagesResult {
  messages: Array<ArchiveMessage>;
  new: number;
  /** The newest message there was before this, in epoch seconds, or 0. */
  newestBefore: number;
  completed: boolean;
  skippedError?: string;
}

/** The newest message archived so far, in epoch seconds, or 0. */
function newestArchived(messages: Array<ArchiveMessage>): number {
  return Number.parseInt(messages[0]?.ts || "0", 10) || 0;
}

export async function downloadMessages(
  channel: Channel,
  i: number,
  channelCount: number,
  options: DownloadMessagesOptions = {},
): Promise<DownloadMessagesResult> {
  if (!channel.id) {
    console.warn(`Channel without id`, channel);
    return { messages: [], new: 0, newestBefore: 0, completed: true };
  }

  const existing = await getMessages(channel.id);
  const backfill = !!options.backfill;
  const newestBefore = newestArchived(existing);
  const oldest = backfill
    ? 0
    : Math.max(0, newestBefore - (options.refreshDays ?? 0) * DAY);
  const name =
    channel.name ||
    channel.id ||
    (channel as any).purpose?.value ||
    "Unknown channel";
  const modeTag = backfill ? " [backfill]" : "";

  const merger = createMessageMerger(existing);
  // Release the cached reference while streaming so replaced message objects
  // can be collected during large channel backfills.
  delete messagesCache[channel.id];

  const spinner = ora(
    `Downloading messages for channel ${i + 1}/${channelCount} (${name})${modeTag}...`,
  ).start();

  try {
    for await (const page of getWebClient().paginate("conversations.history", {
      channel: channel.id,
      oldest,
      limit: 200,
    })) {
      if (isConversation(page)) {
        const pageMessages = (page.messages as ArchiveMessage[]) || [];
        merger.addBatch(pageMessages);

        spinner.text = `Downloading ${
          i + 1
        }/${channelCount} ${name}${modeTag}: Fetched ${pageMessages.length} messages (total: ${merger.size()}, new/updated: ${merger.changedCount()})`;
      }
    }
  } catch (error) {
    if (isInaccessibleChannelError(error)) {
      const code = slackErrorCode(error) || "inaccessible";
      // Slack lists everybody's conversation with Slackbot and then says there
      // is no such channel. That is how it is, every night, not a problem.
      if (channel.user === "USLACKBOT") {
        spinner.stop();
      } else {
        spinner.warn(
          `Skipping channel ${i + 1}/${channelCount} (${name}): ${code} (keeping ${existing.length} archived messages)`,
        );
      }
      return {
        messages: existing,
        new: 0,
        newestBefore,
        completed: false,
        skippedError: code,
      };
    }

    spinner.fail(
      `Failed downloading messages for channel ${i + 1}/${channelCount} (${name})`,
    );
    throw error;
  }

  const messages = merger.messagesDesc();
  const changed = merger.changedCount();

  spinner.succeed(
    `Downloaded messages for channel ${i + 1}/${channelCount} (${name})${
      backfill ? ` [backfill: +${changed}, total ${messages.length}]` : ""
    }`,
  );

  return {
    messages,
    new: changed,
    newestBefore,
    completed: true,
  };
}

interface DownloadRepliesResult {
  replies: Array<Message>;
  changed: number;
  completed: boolean;
}

async function downloadRepliesWithStats(
  channel: Channel,
  message: ArchiveMessage,
  options: DownloadMessagesOptions = {},
): Promise<DownloadRepliesResult> {
  const existingReplies = (message.replies || []) as ArchiveMessage[];

  if (!channel.id || !message.ts) {
    console.warn("Could not find channel or message id", channel, message);
    return { replies: existingReplies, changed: 0, completed: true };
  }

  if (!message.reply_count) {
    console.warn("Message has no reply count", message);
    return { replies: existingReplies, changed: 0, completed: true };
  }

  const needsHiddenRefresh =
    !!options.backfill && hasHiddenFiles(existingReplies);
  const latest = message.latest_reply as string | undefined;
  const lastArchived = existingReplies[existingReplies.length - 1]?.ts;

  // Both, because neither is enough. The count goes down when somebody deletes
  // a reply, which hides a new one from it; and the parent says nothing at all
  // about reactions to a reply, so a thread that is still going is read again.
  const hasGrown =
    message.reply_count > existingReplies.length ||
    (!!latest && compareSlackTs(latest, lastArchived) > 0);
  const isRecent =
    options.threadsSince !== undefined &&
    Number(latest ?? lastArchived ?? 0) >= options.threadsSince;

  if (!hasGrown && !isRecent && !needsHiddenRefresh) {
    return { replies: existingReplies, changed: 0, completed: true };
  }

  const merger = createMessageMerger(existingReplies);

  try {
    for await (const page of getWebClient().paginate("conversations.replies", {
      channel: channel.id,
      ts: message.ts,
      oldest: "0",
      limit: 200,
    })) {
      const pageMessages = (((page as any).messages || []) as ArchiveMessage[])
        // First message in conversations.replies is the thread parent itself.
        .filter((reply) => reply.ts && reply.ts !== message.ts);
      merger.addBatch(pageMessages);
    }
  } catch (error) {
    if (isInaccessibleThreadError(error)) {
      console.warn(
        `Skipping thread ${message.ts} in ${channel.name || channel.id}: ${slackErrorCode(error)}`,
      );
      return { replies: existingReplies, changed: 0, completed: false };
    }
    throw error;
  }

  return {
    replies: merger.messagesAsc(),
    changed: merger.changedCount(),
    completed: true,
  };
}

interface DownloadExtrasResult {
  changedThreads: number;
  allThreadsCompleted: boolean;
}

export async function downloadExtras(
  channel: Channel,
  messages: Array<ArchiveMessage>,
  users: Users,
  options: DownloadMessagesOptions = {},
): Promise<DownloadExtrasResult> {
  const spinner = ora(
    `Downloading threads and users for ${channel.name || channel.id}...`,
  ).start();

  let processedThreads = 0;
  let changedThreads = 0;
  let allThreadsCompleted = true;
  const totalThreads = messages.filter(isThread).length;

  for (const message of messages) {
    if (isThread(message)) {
      processedThreads++;
      spinner.text = `Downloading threads (${processedThreads}/${totalThreads}) for ${
        channel.name || channel.id
      }...`;
      const replyResult = await downloadRepliesWithStats(
        channel,
        message,
        options,
      );
      message.replies = replyResult.replies;
      if (replyResult.changed > 0) {
        changedThreads++;
      }
      if (!replyResult.completed) {
        allThreadsCompleted = false;
      }

      for (const reply of message.replies) {
        if (reply.user) {
          await downloadUser(reply, users);
        }
      }
    }

    if (message.user) {
      await downloadUser(message, users);
    }
  }

  spinner.succeed(
    `Downloaded ${totalThreads} threads and users for ${
      channel.name || channel.id
    }.`,
  );

  return { changedThreads, allThreadsCompleted };
}
