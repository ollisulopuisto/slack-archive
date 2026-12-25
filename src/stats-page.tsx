import React from "react";

import { useRender } from "./render-context.js";
import { getName } from "./users.js";
import {
  estimatesByYear,
  shareOfRange,
  speculativeTotals,
} from "./speculative.js";
import { WorkspaceStats } from "./stats.js";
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
import {
  Drilldown,
  hourData,
  monthData,
  weekdayData,
  yearData,
} from "./time-charts.js";

/** The whole workspace, ten years of it. */
export const StatsPage: React.FunctionComponent<{ data: WorkspaceStats }> = ({
  data,
}) => {
  const { users, teamMeta, profileIds, estimates, base } = useRender();
  const people = Object.values(data.byUser)
    .filter((person) => person.messages > 0 && !person.isBot)
    .sort((a, b) => b.messages - a.messages);
  const humanMessages = data.messages - data.botMessages;

  const channels = Object.entries(data.channelNames)
    .map(([id, name]) => ({
      id,
      name,
      messages: people.reduce(
        (total, person) =>
          total + (person.channels.find((c) => c.id === id)?.messages || 0),
        0,
      ),
    }))
    .filter((channel) => channel.messages > 0)
    .sort((a, b) => b.messages - a.messages);

  const years = yearData(data.byYear, estimatesByYear(estimates));
  const months = monthData(data.byMonth, estimates);
  const speculative = speculativeTotals(
    { messages: data.messages, reactions: data.reactions },
    estimates,
  );
  // The interval the seasonal model produced, kept so the page can show the
  // estimate as a range rather than as a number that happens to move.
  const reactionRate = data.messages > 0 ? data.reactions / data.messages : 0;
  const speculativeRange = Object.values(estimates).reduce(
    (range, month) => ({
      low: range.low + month.low,
      high: range.high + month.high,
    }),
    { low: 0, high: 0 },
  );

  /** Somebody's share of the missing days, with the measured interval carried
   * through so the number can be shown as the range it came from. */
  const missingFor = (
    theirs: number,
    everyone: number,
    of: "messages" | "reactions" = "messages",
  ) => {
    const scale =
      of === "messages"
        ? 1
        : speculative.missingMessages > 0
          ? speculative.missingReactions / speculative.missingMessages
          : 0;

    return shareOfRange(theirs, everyone, {
      estimate: Math.round(speculative.missingMessages * (scale || 1)),
      low: Math.round(speculativeRange.low * (scale || 1)),
      high: Math.round(speculativeRange.high * (scale || 1)),
    });
  };
  const allEmoji = Object.values(data.emojiStats).sort(
    (a, b) => b.count - a.count,
  );
  const customEmoji = allEmoji.filter((entry) => entry.custom);
  const givers = Object.values(data.byUser)
    .filter((person) => person.reactionsGiven > 0)
    .sort((a, b) => b.reactionsGiven - a.reactionsGiven);

  return (
    <HtmlPage
      meta={{
        title: `${teamMeta.title} · in numbers`,
        description: `${formatCount(data.messages)} messages, ${formatCount(
          Object.keys(data.byUser).length,
        )} people, ${formatCount(Object.keys(data.byChannel).length)} channels.`,
      }}
    >
      <div id="stats">
        <h1>Ten years of it</h1>
        <p className="topic">
          {formatDay(data.first)} - {formatDay(data.last)} ·{" "}
          <a href="bots.html">what the bots did</a>
        </p>

        <GapNotice />

        <div className="viz-tiles">
          <Tile
            label="Messages"
            value={formatCount(humanMessages)}
            hint={`people only · ${formatCount(data.botMessages)} more from bots`}
            speculative={formatCount(
              humanMessages + speculative.missingMessages,
            )}
            speculativeHint={`${formatCount(speculative.missingMessages)} estimated for the missing days`}
            low={humanMessages + speculativeRange.low}
            high={humanMessages + speculativeRange.high}
          />
          <Tile label="People who posted" value={formatCount(people.length)} />
          <Tile label="Channels" value={formatCount(channels.length)} />
          <Tile label="Files" value={formatCount(data.files)} />
          <Tile
            label="Reactions"
            value={formatCount(data.reactions)}
            speculative={formatCount(speculative.reactions)}
            speculativeHint={`${formatCount(speculative.missingReactions)} estimated at the archive's own rate`}
            low={
              data.reactions + Math.round(speculativeRange.low * reactionRate)
            }
            high={
              data.reactions + Math.round(speculativeRange.high * reactionRate)
            }
          />
          <Tile
            label="Thread replies"
            value={formatCount(data.replies)}
            hint={`${Math.round((data.replies / Math.max(1, data.messages)) * 100)}% of everything`}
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

        <Drilldown id="dd-workspace" cube={data.byDayHour} />

        <Figure
          title="Hour of day"
          note="when this workspace is awake"
          data={hourData(data.byHour)}
        >
          <Columns data={hourData(data.byHour)} labelEvery={2} />
        </Figure>

        <Figure title="Day of week" data={weekdayData(data.byWeekday)}>
          <Columns data={weekdayData(data.byWeekday)} />
        </Figure>

        <details className="drill" open>
          <summary>
            Who talks <span className="count">{people.length}</span>
          </summary>
          <Bars
            data={people.slice(0, 25).map((person) => ({
              label: getName(person.userId, users) || person.userId,
              value: person.messages,
              href: profileHref(person.userId, profileIds),
              estimate: missingFor(person.messages, humanMessages),
            }))}
          />
        </details>

        <details className="drill">
          <summary>
            Busiest channels <span className="count">{channels.length}</span>
          </summary>
          <Bars
            data={channels.slice(0, 25).map((channel) => ({
              label: `#${channel.name}`,
              value: channel.messages,
              href: `channel-${channel.id}.html`,
              estimate: missingFor(channel.messages, humanMessages),
            }))}
          />
        </details>

        <details className="drill" open>
          <summary>
            Reactions{" "}
            <span className="count">{formatCount(data.reactions)}</span>
          </summary>

          <div className="viz-tiles">
            <Tile
              label="Reactions"
              value={formatCount(data.reactions)}
              speculative={formatCount(speculative.reactions)}
              speculativeHint={`${formatCount(speculative.missingReactions)} estimated`}
              low={
                data.reactions + Math.round(speculativeRange.low * reactionRate)
              }
              high={
                data.reactions +
                Math.round(speculativeRange.high * reactionRate)
              }
            />
            <Tile
              label="Custom emoji used"
              value={formatCount(customEmoji.length)}
              hint={`of ${formatCount(allEmoji.length)} distinct`}
            />
            <Tile
              label="Reactions with our own emoji"
              value={`${Math.round(
                (data.customReactions / Math.max(1, data.reactions)) * 100,
              )}%`}
              hint={formatCount(data.customReactions)}
            />
          </div>

          <div className="viz-figure-caption">
            Our own emoji
            <span className="viz-note"> the workspace made these</span>
          </div>
          <EmojiRows emoji={customEmoji.slice(0, 30)} />

          <div className="viz-figure-caption">Every reaction</div>
          <EmojiRows emoji={allEmoji.slice(0, 20)} />

          <div className="viz-figure-caption">
            Who reacts
            <span className="viz-note">
              {" "}
              Slack truncates the list on a heavily-reacted message, so these
              are floors
            </span>
          </div>
          <Bars
            data={givers.slice(0, 20).map((person) => ({
              label: getName(person.userId, users) || person.userId,
              value: person.reactionsGiven,
              href: profileHref(person.userId, profileIds),
              estimate: missingFor(
                person.reactionsGiven,
                data.reactions,
                "reactions",
              ),
            }))}
          />
        </details>
      </div>
    </HtmlPage>
  );
};
