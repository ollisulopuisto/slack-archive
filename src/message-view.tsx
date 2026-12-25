import { format } from "date-fns";
import React from "react";

import { ArchiveMessage, Message, Reaction } from "./interfaces.js";
import { FILES_BASE_URL } from "./config.js";
import { slackTimestampToJavaScriptTimestamp } from "./timestamp.js";
import { splitQuotes } from "./blockquotes.js";
import { renderMessageHtml } from "./message-html.js";
import { useRender } from "./render-context.js";
import {
  archivedFileName,
  canRunScript,
  archivedThumbName,
  externalFileUrl,
} from "./archived-files.js";
import { getName } from "./users.js";
import { nameAt, slackTimestampToIso } from "./user-names.js";
import { Gap } from "./gaps.js";
import { formatCount } from "./charts.js";
import { Avatar, Emoji, formatIsoDay, profileHref } from "./page-parts.js";

export function formatTimestamp(message: Message, dateFormat = "PPPPpppp") {
  const jsTs = slackTimestampToJavaScriptTimestamp(message.ts);
  const ts = format(jsTs, dateFormat);

  return ts;
}

interface FilesProps {
  message: Message;
  channelId: string;
}

const Files: React.FunctionComponent<FilesProps> = (props) => {
  const { message, channelId } = props;
  const { files } = message;
  const { skippedFileOwners } = useRender();

  if (!files || files.length === 0) return null;

  // A file this archive deliberately did not fetch - a bot re-posting a
  // picture the archive already holds. Linking it would be a broken image;
  // saying nothing would be a message that looks like it had no attachment.
  if (message.user && skippedFileOwners.has(message.user)) {
    return (
      <div className="files">
        {files.map((file: any) => (
          <span key={file.id} className="file-gone">
            {file.name || "A file"} - not archived, it is already here
          </span>
        ))}
      </div>
    );
  }

  const fileElements = files.map((file: any) => {
    const { thumb_1024, thumb_720, thumb_480, thumb_pdf } = file;
    const thumb = thumb_1024 || thumb_720 || thumb_480 || thumb_pdf;
    const name = archivedFileName(file);

    if (!name) {
      // A Google Doc shared into Slack is listed as a file and never was one.
      // The document is what somebody wanted, so link that.
      const elsewhere = externalFileUrl(file);

      if (elsewhere) {
        return (
          <a
            key={file.id}
            href={elsewhere}
            target="_blank"
            rel="noopener noreferrer"
          >
            {file.name || file.title || elsewhere}
          </a>
        );
      }

      // Nothing was downloaded and nothing can be: Slack hid it behind the
      // free plan's storage limit and kept only the id. Saying so is the whole
      // of what the archive knows; linking `F123.undefined` said it 551 times
      // in a way that looks like a broken archive rather than a deleted file.
      return (
        <span key={file.id} className="file-gone">
          {file.name || "A file"} - Slack no longer has this one
        </span>
      );
    }

    // Relative when the attachments sit beside the HTML; absolute when they
    // live somewhere the pages do not, e.g. a storage box behind a proxy. The
    // NAME comes from the same rule the downloader used, not from `filetype`,
    // which disagrees with it for 988 files here.
    let src = `${FILES_BASE_URL}files/${channelId}/${name}`;
    let href = src;
    const download = canRunScript(file) || undefined;

    if (file.mimetype?.startsWith("image")) {
      return (
        <a
          key={file.id}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          download={download}
        >
          <img className="file" src={src} alt={name} />
        </a>
      );
    }

    if (file.mimetype?.startsWith("video")) {
      return <video key={file.id} controls src={src} />;
    }

    if (file.mimetype?.startsWith("audio")) {
      return <audio key={file.id} controls src={src} />;
    }

    if (!file.mimetype?.startsWith("image") && thumb) {
      src = `${FILES_BASE_URL}files/${channelId}/${archivedThumbName(file)}`;

      return (
        <a
          key={file.id}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          download={download}
        >
          <img className="file" src={src} alt={name} />
        </a>
      );
    }

    return (
      <a
        key={file.id}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        download={download}
      >
        {file.name}
      </a>
    );
  });

  return <div className="files">{fileElements}</div>;
};

interface ParentMessageProps {
  message: ArchiveMessage;
  channelId: string;
}

export const ParentMessage: React.FunctionComponent<ParentMessageProps> = (
  props,
) => {
  const { message, channelId } = props;
  const hasFiles = !!message.files;

  return (
    <Message message={message}>
      {hasFiles ? <Files message={message} channelId={channelId} /> : null}
      {message.reactions?.map((reaction: any) => (
        <Reaction key={reaction.name} reaction={reaction} />
      ))}
      {message.replies?.map((reply) => (
        <ParentMessage
          message={reply as ArchiveMessage}
          channelId={channelId}
          key={reply.ts}
        />
      ))}
    </Message>
  );
};

interface ReactionProps {
  reaction: Reaction;
}

const Reaction: React.FunctionComponent<ReactionProps> = ({ reaction }) => {
  const { users } = useRender();

  const reactors = [];

  if (reaction.users) {
    for (const userId of reaction.users) {
      reactors.push(getName(userId, users));
    }
  }

  return (
    <div className="reaction" title={reactors.join(", ")}>
      <Emoji name={reaction.name!} />
      <span>{reaction.count}</span>
    </div>
  );
};

interface MessageProps {
  message: ArchiveMessage;
  children?: React.ReactNode;
}

const Message: React.FunctionComponent<MessageProps> = (props) => {
  const { users, userNames, linkContext, profileIds, base } = useRender();

  const { message } = props;
  const username = getName(message.user, users);

  // What they were called WHEN THEY WROTE IT, not every name they have ever
  // had. People here rename themselves constantly, so a ten-year-old message
  // signed with today's name is unreadable - but the answer to that is one
  // name, not a catalogue. Listing all of them put up to 1 338 bytes on every
  // message and made 62% of a rendered page tooltips; the full list lives on
  // the profile page, one click away.
  const iso = slackTimestampToIso(message.ts);
  const thenKnownAs = iso ? nameAt(userNames, message.user, iso) : null;
  const wasCalled =
    thenKnownAs && thenKnownAs.toLowerCase() !== (username || "").toLowerCase()
      ? thenKnownAs
      : null;
  // A profile page exists for everyone who wrote a message, except bots - they
  // get one page between them rather than one each. So the link is offered
  // when there is somewhere for it to go, and never when it would 404.
  const profile = profileHref(message.user, profileIds);

  const sender = (
    <span
      className="sender"
      title={wasCalled ? `Then known as ${wasCalled}` : undefined}
    >
      {username}
    </span>
  );

  return (
    <div className="message-gutter" id={message.ts}>
      <div className="" data-stringify-ignore="true">
        {profile ? (
          <a
            href={profile}
            className="author-link"
            title={`${username} - ten years of them`}
          >
            <Avatar userId={message.user} />
          </a>
        ) : (
          <Avatar userId={message.user} />
        )}
      </div>
      <div className="">
        {profile ? (
          <a href={profile} className="author-link">
            {sender}
          </a>
        ) : (
          sender
        )}
        {/* This page has its own URL, so the link somebody pastes into Slack
            is the address bar plus this anchor. */}
        <a
          className="timestamp"
          href={`#${message.ts}`}
          title="Link to this message"
        >
          <span className="c-timestamp__label">{formatTimestamp(message)}</span>
        </a>
        <br />
        <div className="text">
          {splitQuotes(message.text).map((block, i) => {
            const html = renderMessageHtml(block.text, {
              users,
              linkContext,
              base,
            });

            return block.quote ? (
              <blockquote key={i} dangerouslySetInnerHTML={{ __html: html }} />
            ) : (
              <div key={i} dangerouslySetInnerHTML={{ __html: html }} />
            );
          })}
        </div>
        {props.children}
      </div>
    </div>
  );
};

/** The ISO day a message was posted, for gap comparisons. */
export function dayOf(ts: string | undefined): string {
  return (slackTimestampToIso(ts || "") || "").slice(0, 10);
}

/** GapNotice in one line, where a whole paragraph would be in the way. */
export const GapDivider: React.FunctionComponent<{ gap: Gap }> = ({ gap }) => (
  <div className="gap-divider" role="note">
    {formatCount(gap.days)} days missing from the archive here -{" "}
    {formatIsoDay(gap.from)} to {formatIsoDay(gap.to)}. Not silence: nothing was
    archived then, and Slack no longer has it.
  </div>
);
