import React from "react";

import { ArchiveMessage, Channel, ChunksInfo } from "./interfaces.js";
import { withoutBroadcastCopies } from "./broadcasts.js";
import { MonthPage } from "./calendar-nav.js";
import { useRender } from "./render-context.js";
import { channelPageMeta } from "./page-meta.js";
import { gapBetween } from "./gaps.js";
import { Header } from "./channel-header.js";
import { GapDivider, ParentMessage, dayOf } from "./message-view.js";
import { HtmlPage } from "./page-shell.js";

interface MessagesPageProps {
  messages: Array<ArchiveMessage>;
  channel: Channel;
  index: number;
  chunksInfo: ChunksInfo;
  months: Array<MonthPage>;
}

export const MessagesPage: React.FunctionComponent<MessagesPageProps> = (
  props,
) => {
  const { gaps, slackArchiveData, base } = useRender();

  const { channel, index, chunksInfo, months } = props;

  // Newest message is first; the page reads oldest first. A reply sent with
  // "also send to channel" arrives twice - once here, once inside its parent -
  // and is shown in the thread.
  const oldestFirst = [...withoutBroadcastCopies(props.messages)].reverse();
  const messages: Array<React.ReactNode> = [];

  for (const [i, message] of oldestFirst.entries()) {
    // Where the archive stops and starts again, say so in place, rather than
    // letting September follow February as if nothing was in between.
    const gap = gapBetween(
      gaps,
      dayOf(oldestFirst[i - 1]?.ts),
      dayOf(message.ts),
    );

    if (gap) {
      messages.push(<GapDivider key={`gap-${gap.from}`} gap={gap} />);
    }

    messages.push(
      <ParentMessage
        key={message.ts}
        message={message}
        channelId={channel.id!}
      />,
    );
  }

  if (messages.length === 0) {
    messages.push(<span key="empty">No messages were ever sent!</span>);
  }

  const meta = channelPageMeta({
    name: channel.name || channel.id || "",
    first: oldestFirst[0]?.ts,
    last: oldestFirst[oldestFirst.length - 1]?.ts,
    index,
    total: chunksInfo.length,
    messages: props.messages.length,
    team: slackArchiveData.auth?.team,
  });

  return (
    <HtmlPage meta={meta}>
      <div className="page">
        <Header
          index={index}
          chunksInfo={chunksInfo}
          channel={channel}
          months={months}
        />
        <div className="messages-list">{messages}</div>
        <script src={`${base}scroll.js`} />
      </div>
    </HtmlPage>
  );
};
