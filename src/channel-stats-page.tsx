import React from "react";

import { useRender } from "./render-context.js";
import { channelStatsMeta } from "./page-meta.js";
import { getName } from "./users.js";
import { estimateMissingByMonth } from "./estimate.js";
import {
  estimatesByYear,
  shareOfRange,
  speculativeTotals,
} from "./speculative.js";
import { ChannelStats } from "./stats.js";
import {
  Area,
  Bars,
  Columns,
  Figure,
  formatCount,
  SpeculateToggle,
  Tile,
} from "./charts.js";
import { EmojiRows, GapNotice, formatDay, profileHref } from "./page-parts.js";
import { HtmlPage } from "./page-shell.js";
import { Drilldown, hourData, monthData, yearData } from "./time-charts.js";

/** The same three questions asked of one channel. */
export const ChannelPage: React.FunctionComponent<{
  channel: ChannelStats;
}> = ({ channel }) => {
  const { users, stats, profileIds, gaps, base } = useRender();
  const posters = Object.entries(channel.byUser)
    .map(([userId, messages]) => ({ userId, messages }))
    .filter(({ userId }) => !stats?.byUser[userId]?.isBot)
    .sort((a, b) => b.messages - a.messages);

  const byYear: Record<string, number> = {};
  const byMonth: Record<string, number> = {};
  const byHour = new Array(24).fill(0);
  for (const [day, hours] of Object.entries(channel.byDayHour)) {
    for (const [hour, n] of Object.entries(hours)) {
      byYear[day.slice(0, 4)] = (byYear[day.slice(0, 4)] || 0) + n;
      byMonth[day.slice(0, 7)] = (byMonth[day.slice(0, 7)] || 0) + n;
      byHour[Number(hour)] += n;
    }
  }

  // This channel's own seasons, not the workspace's: #offtopic in July is not
  // #rekry in July, and estimating one from the other would be a guess about
  // the wrong room. The gaps are the archive's, because that is when nobody
  // was archiving anything.
  const channelEstimates = estimateMissingByMonth(byMonth, gaps);
  const yearEstimates = estimatesByYear(channelEstimates);
  const years = yearData(byYear, yearEstimates);
  const months = monthData(byMonth, channelEstimates);
  const speculative = speculativeTotals(
    { messages: channel.messages, reactions: channel.reactions || 0 },
    channelEstimates,
  );
  const channelRange = Object.values(channelEstimates).reduce(
    (range, month) => ({
      low: range.low + month.low,
      high: range.high + month.high,
    }),
    { low: 0, high: 0 },
  );
  const reactionRate =
    channel.messages > 0 ? (channel.reactions || 0) / channel.messages : 0;

  // What this channel reacts with, in the shape the emoji rows want: the
  // count is this channel's, the rest of what is known about the emoji comes
  // from the archive as a whole.
  const emojiHere = Object.entries(channel.emoji || {})
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => ({
      ...(stats?.emojiStats[name] || {
        name,
        custom: false,
        first: "",
        last: "",
        byYear: {},
        givers: {},
      }),
      name,
      count,
    }));
  const customHere = emojiHere.filter((emoji) => emoji.custom);
  const giversHere = Object.entries(channel.reactionsGiven || {})
    .map(([userId, count]) => ({ userId, count }))
    .filter(({ userId }) => !stats?.byUser[userId]?.isBot)
    .sort((a, b) => b.count - a.count);

  /** Somebody's share of what this channel is missing, carrying the channel's
   * own interval so the number reads as the range it came from. */
  const missingHere = (
    theirs: number,
    of: "messages" | "reactions" = "messages",
  ) => {
    const scale = of === "messages" ? 1 : reactionRate;

    return shareOfRange(theirs, channel.messages, {
      estimate: Math.round(speculative.missingMessages * scale),
      low: Math.round(channelRange.low * scale),
      high: Math.round(channelRange.high * scale),
    });
  };

  return (
    <HtmlPage meta={channelStatsMeta(channel.name, channel.messages)}>
      <div id="stats">
        <h1>#{channel.name}</h1>
        <p className="topic">
          {formatDay(channel.first)} - {formatDay(channel.last)} ·{" "}
          <a href={`${channel.id}.html`}>read the messages</a>
        </p>

        <GapNotice />

        <div className="viz-tiles">
          <Tile
            label="Messages"
            value={formatCount(channel.messages)}
            speculative={formatCount(speculative.messages)}
            speculativeHint={`${formatCount(speculative.missingMessages)} estimated`}
            low={channel.messages + channelRange.low}
            high={channel.messages + channelRange.high}
          />
          <Tile label="People who posted" value={formatCount(posters.length)} />
          <Tile
            label="Reactions"
            value={formatCount(channel.reactions || 0)}
            speculative={formatCount(speculative.reactions)}
            speculativeHint={`${formatCount(speculative.missingReactions)} estimated`}
            low={
              (channel.reactions || 0) +
              Math.round(channelRange.low * reactionRate)
            }
            high={
              (channel.reactions || 0) +
              Math.round(channelRange.high * reactionRate)
            }
          />
          {channel.members.length > 0 ? (
            <Tile
              label="Members"
              value={formatCount(channel.members.length)}
              hint="as of the last run that could ask"
            />
          ) : null}
          <Tile
            label="Thread replies"
            value={formatCount(channel.replies || 0)}
            hint={`${Math.round(((channel.replies || 0) / Math.max(1, channel.messages)) * 100)}% of everything here`}
          />
          <Tile
            label="Active years"
            value={formatCount(Object.keys(byYear).length)}
          />
        </div>

        {speculative.missingMessages > 0 ? (
          <SpeculateToggle base={base} />
        ) : null}

        <Figure title="Messages per month" data={months}>
          <Area data={months} />
        </Figure>

        <Figure title="Messages per year" data={years}>
          <Columns data={years} />
        </Figure>

        <Drilldown id={`dd-${channel.id}`} cube={channel.byDayHour} />

        <Figure title="Hour of day" data={hourData(byHour)}>
          <Columns data={hourData(byHour)} labelEvery={2} />
        </Figure>

        <details className="drill">
          <summary>
            Reactions{" "}
            <span className="count">{formatCount(channel.reactions || 0)}</span>
          </summary>

          <div className="viz-tiles">
            <Tile
              label="Reactions"
              value={formatCount(channel.reactions || 0)}
              speculative={formatCount(speculative.reactions)}
              speculativeHint={`${formatCount(speculative.missingReactions)} estimated`}
            />
            <Tile
              label="Custom emoji used"
              value={formatCount(customHere.length)}
              hint={`of ${formatCount(emojiHere.length)} distinct`}
            />
            <Tile
              label="With our own emoji"
              value={`${Math.round(((channel.customReactions || 0) / Math.max(1, channel.reactions || 1)) * 100)}%`}
              hint={formatCount(channel.customReactions || 0)}
            />
            <Tile
              label="Files"
              value={formatCount(channel.files || 0)}
              speculative={
                missingHere(channel.files || 0)
                  ? formatCount(
                      (channel.files || 0) +
                        (missingHere(channel.files || 0)?.estimate || 0),
                    )
                  : undefined
              }
              speculativeHint="if the missing days were like the rest"
            />
          </div>

          {emojiHere.length > 0 ? (
            <>
              <p className="topic">Most used here</p>
              <EmojiRows emoji={emojiHere.slice(0, 20)} />
            </>
          ) : null}

          {giversHere.length > 0 ? (
            <>
              <p className="topic">Who reacts here</p>
              <Bars
                data={giversHere.slice(0, 15).map((giver) => ({
                  label: getName(giver.userId, users) || giver.userId,
                  value: giver.count,
                  href: profileHref(giver.userId, profileIds),
                }))}
              />
            </>
          ) : null}
        </details>

        {channel.members.length > 0 ? (
          <details className="drill">
            <summary>
              Members <span className="count">{channel.members.length}</span>
            </summary>
            <p className="viz-note">
              Membership as it stands now. Slack cannot be asked who was in a
              channel last year, so this begins with the first run that recorded
              it.
            </p>
            <ul className="viz-bars">
              {channel.members.map((userId) => (
                <li key={userId}>
                  <span className="viz-bars-label">
                    {profileHref(userId, profileIds) ? (
                      <a href={profileHref(userId, profileIds)}>
                        {getName(userId, users) || userId}
                      </a>
                    ) : (
                      getName(userId, users) || userId
                    )}
                  </span>
                  <span />
                  <span
                    className="viz-bars-value"
                    data-speculative={
                      missingHere(channel.byUser[userId] || 0)
                        ? formatCount(
                            (channel.byUser[userId] || 0) +
                              (missingHere(channel.byUser[userId] || 0)
                                ?.estimate || 0),
                          )
                        : undefined
                    }
                  >
                    {formatCount(channel.byUser[userId] || 0)}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        ) : null}

        <details className="drill" open>
          <summary>
            Who talks here <span className="count">{posters.length}</span>
          </summary>
          <Bars
            data={posters.slice(0, 25).map((poster) => ({
              label: getName(poster.userId, users) || poster.userId,
              value: poster.messages,
              href: profileHref(poster.userId, profileIds),
              estimate: missingHere(poster.messages),
            }))}
          />
        </details>
      </div>
    </HtmlPage>
  );
};
