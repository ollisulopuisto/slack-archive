import { createRequire } from "node:module";
import slackMarkdown from "slack-markdown";

import { Users } from "./interfaces.js";
import { ArchiveLinkContext, rewriteSlackLinks } from "./slack-links.js";
import { renderEmojiInHtml } from "./emoji-text.js";
import { getName } from "./users.js";

// The parser's own emoji list looks a name up in a plain object, so that
// :constructor: became the source code of a function. Its copy of the list, not
// whichever this project might install.
const fromParser = createRequire(
  createRequire(import.meta.url).resolve("slack-markdown"),
);
const parserEmoji = fromParser("node-emoji");
const findByName = parserEmoji.findByName;
parserEmoji.findByName = (name: string) =>
  Object.prototype.hasOwnProperty.call(parserEmoji.emoji, name)
    ? findByName(name)
    : undefined;

const ESCAPE: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string): string {
  return String(value).replace(/[&<>"']/g, (char) => ESCAPE[char] || char);
}

interface MessageHtmlOptions {
  users: Users;
  linkContext: ArchiveLinkContext;
  base: string;
}

/**
 * One block of Slack mrkdwn as HTML this archive will actually insert.
 *
 * slack-markdown's user/channel callbacks are inserted as HTML even when
 * escapeHTML is on, so a display name is escaped here, not left to the parser.
 */
export function renderMessageHtml(
  text: string,
  { users, linkContext, base }: MessageHtmlOptions,
): string {
  const slackCallbacks = {
    user: ({ id }: { id: string }) =>
      `@${escapeHtml(getName(id, users) || id)}`,
    channel: ({ id, name }: { id: string; name?: string }) =>
      `#${escapeHtml(name || id)}`,
    usergroup: ({ id, name }: { id: string; name?: string }) =>
      `^${escapeHtml(name || id)}`,
  };

  return renderEmojiInHtml(
    rewriteSlackLinks(toHtml(text, slackCallbacks), linkContext),
    base,
  );
}

/**
 * The parser calls itself for every nested mark, so a few thousand asterisks
 * in a row run it out of stack. One such message must not end the render, and
 * with it every render after it: it is shown as it was typed.
 */
function toHtml(text: string, slackCallbacks: object): string {
  try {
    return slackMarkdown.toHTML(text, { escapeHTML: true, slackCallbacks });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return escapeHtml(text);
  }
}
