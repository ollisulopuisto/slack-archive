import React from "react";

import { START_CHANNEL } from "./config.js";
import { pickStartChannel } from "./start-channel.js";
import { useRender } from "./render-context.js";
import { speculativeTotals } from "./speculative.js";
import { formatCount, SpeculateToggle, Tile } from "./charts.js";
import { GapNotice, formatDay } from "./page-parts.js";
import { HtmlPage } from "./page-shell.js";

/**
 * The front page: what this archive is, in numbers, and the way in.
 *
 * It used to be the whole application - a frameset holding every other page in
 * an iframe. Now every page stands on its own, and this one is simply the door.
 */
export const IndexPage: React.FunctionComponent = () => {
  const { stats, teamMeta, base, root, channels, gaps, estimates } =
    useRender();
  const speculative = stats
    ? speculativeTotals(
        { messages: stats.messages, reactions: stats.reactions },
        estimates,
      )
    : null;
  const range = Object.values(estimates).reduce(
    (r, month) => ({ low: r.low + month.low, high: r.high + month.high }),
    { low: 0, high: 0 },
  );
  const messages: Record<string, number> = {};

  for (const [id, channel] of Object.entries(stats?.byChannel || {})) {
    messages[id] = channel.messages;
  }

  const first = pickStartChannel(channels, messages, START_CHANNEL);

  return (
    <HtmlPage meta={teamMeta}>
      <div id="front">
        <h1>{teamMeta.title}</h1>
        {stats ? (
          <>
            <p className="topic">
              {formatDay(stats.first)} - {formatDay(stats.last)}
            </p>
            <GapNotice />
            <div className="viz-tiles">
              <Tile
                label="Messages"
                value={formatCount(stats.messages)}
                speculative={
                  speculative ? formatCount(speculative.messages) : undefined
                }
                speculativeHint={
                  speculative
                    ? `${formatCount(speculative.missingMessages)} estimated`
                    : undefined
                }
                low={stats.messages + range.low}
                high={stats.messages + range.high}
              />
              <Tile
                label="People"
                value={formatCount(
                  Object.values(stats.byUser).filter(
                    (person) => person.messages > 0 && !person.isBot,
                  ).length,
                )}
              />
              <Tile
                label="Channels"
                value={formatCount(
                  Object.values(stats.byChannel).filter(
                    (channel) => channel.messages > 0,
                  ).length,
                )}
              />
              <Tile
                label="Days missing"
                value={formatCount(gaps.reduce((n, gap) => n + gap.days, 0))}
                hint={gaps.length > 1 ? `in ${gaps.length} stretches` : ""}
              />
            </div>
          </>
        ) : null}

        {speculative && speculative.missingMessages > 0 ? (
          <SpeculateToggle base={base} />
        ) : null}

        <p className="front-links">
          {first ? (
            <a href={`${base}${first.id}.html`}>
              Start reading{first.name ? ` #${first.name}` : ""}
            </a>
          ) : null}{" "}
          · <a href={`${root}search.html?mode=media`}>Browse media</a> ·{" "}
          <a href={`${base}stats.html`}>Ten years in numbers</a> ·{" "}
          <a href={`${base}names.html`}>Names over the years</a>
        </p>

        {/* Old links, from before every page had its own URL: the archive's
            own messages carry them, they are pasted around Slack, and the bot
            generates them. They land here and get sent on. */}
        <script src={`${base}pages.js`} />
        <script src={`${base}self-heal.js`} />
      </div>
    </HtmlPage>
  );
};
