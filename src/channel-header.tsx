import { format } from "date-fns";
import React from "react";

import { Channel, ChunksInfo } from "./interfaces.js";
import { fillMonths, groupByYear, MonthPage } from "./calendar-nav.js";
import { useRender } from "./render-context.js";
import { getName } from "./users.js";
import { Gap } from "./gaps.js";

interface HeaderProps {
  months: Array<MonthPage>;
  index: number;
  chunksInfo: ChunksInfo;
  channel: Channel;
  /** The infinite-scroll entry page: months jump to anchors, there are no page buttons. */
  infinite?: boolean;
}

export const Header: React.FunctionComponent<HeaderProps> = (props) => {
  const { users, stats } = useRender();

  const { channel, index, chunksInfo, months, infinite } = props;
  let created;

  if (!channel.is_im && !channel.is_mpim) {
    const creator = getName(channel.creator, users);
    const time = channel.created
      ? format(channel.created * 1000, "PPPP")
      : "Unknown";

    created =
      creator && time ? (
        <span className="created channel-creator">
          Created by {creator} on {time}
        </span>
      ) : null;
  }

  return (
    <div className="header">
      <h1>{channel.name || channel.id}</h1>
      {created}
      {/* Only where there is one: a channel nobody ever posted in gets no
          numbers page, and this linked to it anyway. */}
      {(stats?.byChannel[channel.id!]?.messages || 0) > 0 ? (
        <span className="created channel-stats-link">
          <a href={`channel-${channel.id}.html`}>Ten years of this channel</a>
        </span>
      ) : null}
      {channel.topic?.value ? (
        <p className="topic" title={channel.topic.value}>
          {channel.topic.value}
        </p>
      ) : null}
      <Pagination
        channelId={channel.id!}
        index={index}
        chunksInfo={chunksInfo}
        months={months}
        infinite={infinite}
      />
    </div>
  );
};

interface PaginationProps {
  months: Array<MonthPage>;
  index: number;
  chunksInfo: ChunksInfo;
  channelId: string;
  /** The entry page: no page buttons - the list scrolls - and the month
      chips jump to anchors inside the one page rather than to a page. */
  infinite?: boolean;
}

const Pagination: React.FunctionComponent<PaginationProps> = (props) => {
  const { gaps } = useRender();
  const { index, channelId, chunksInfo, months, infinite } = props;
  const length = chunksInfo.length;

  if (length === 1 && !infinite) {
    return null;
  }

  const here = chunksInfo[index];
  const years = groupByYear(fillMonths(months));

  return (
    <div className="pagination">
      {!infinite ? (
        <span className="pages">
          {index > 0 ? (
            <a href={`${channelId}-${index - 1}.html`} rel="prev">
              ← Newer
            </a>
          ) : (
            <span className="spent">← Newer</span>
          )}
          <span className="where">
            {here
              ? `${here.newest} - ${here.oldest}`
              : `${index + 1}/${length}`}
          </span>
          {index + 1 < length ? (
            <a href={`${channelId}-${index + 1}.html`} rel="next">
              Older →
            </a>
          ) : (
            <span className="spent">Older →</span>
          )}
        </span>
      ) : null}

      {/* Every page of the channel used to be one <select>, each option
          labelled with the timestamps at its ends. At 714 pages that is a list
          nobody can scan, and the thing a reader knows is "spring 2017", not a
          page number. Months are what people remember. */}
      {years.length > 0 ? (
        <details className="calendar">
          <summary>Jump to a month</summary>
          <div className="calendar-years">
            {years.map((year) => (
              <div className="calendar-year" key={year.year}>
                <span className="calendar-label">{year.year}</span>
                <span className="calendar-months">
                  {year.months.map((month) =>
                    month.page === undefined ? (
                      // Drawn, not omitted: an absent chip cannot say whether
                      // the channel was quiet or the archiver was not running.
                      <span
                        key={month.month}
                        className="empty"
                        title={
                          inAGap(gaps, month.month)
                            ? `${month.month} - not archived`
                            : `${month.month} - nothing was posted here`
                        }
                      >
                        {month.label}
                      </span>
                    ) : (
                      <a
                        key={month.month}
                        href={
                          infinite
                            ? `${channelId}.html#${month.oldestTs}`
                            : `${channelId}-${month.page}.html`
                        }
                        className={month.page === index ? "current" : undefined}
                        title={month.month}
                      >
                        {month.label}
                      </a>
                    ),
                  )}
                </span>
              </div>
            ))}
          </div>
        </details>
      ) : null}
    </div>
  );
};

/** Whether a month falls inside a stretch the archive is missing. */
function inAGap(gaps: Array<Gap>, month: string): boolean {
  return gaps.some(
    (gap) => gap.from.slice(0, 7) <= month && month <= gap.to.slice(0, 7),
  );
}
