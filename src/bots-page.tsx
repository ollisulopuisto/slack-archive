import React from "react";

import { useRender } from "./render-context.js";
import { getName } from "./users.js";
import { WorkspaceStats } from "./stats.js";
import {
  Bars,
  Columns,
  Figure,
  formatCount,
  SpeculateToggle,
  Tile,
} from "./charts.js";
import { GapNotice } from "./page-parts.js";
import { HtmlPage } from "./page-shell.js";
import { yearData } from "./time-charts.js";

/**
 * What the bots did, kept apart from what people did.
 *
 * Not deleted, and not folded into the totals either. Slackbot alone posted
 * more than most members here, and a "who talks" list it tops is a list about
 * nothing - but 68 000 messages are still 68 000 messages, and an archive that
 * silently reports a smaller corpus than it holds is lying about what it has.
 */
export const BotsPage: React.FunctionComponent<{ data: WorkspaceStats }> = ({
  data,
}) => {
  const { users, estimates, base } = useRender();
  // Bots posted during the missing days too, at whatever share of the traffic
  // they usually have.
  const missing = Object.values(estimates).reduce(
    (total, month) => total + month.estimate,
    0,
  );
  const spread = Object.values(estimates).reduce(
    (range, month) => ({
      low: range.low + month.low,
      high: range.high + month.high,
    }),
    { low: 0, high: 0 },
  );
  const botShare = data.messages > 0 ? data.botMessages / data.messages : 0;
  const botsMissing = Math.round(missing * botShare);
  const botRate = (n: number) =>
    data.botMessages > 0 ? (n * botShare) / data.botMessages : 0;
  const inflateBot = (value: number) =>
    data.botMessages > 0 && botsMissing > 0
      ? formatCount(Math.round(value * (1 + botsMissing / data.botMessages)))
      : undefined;
  /** The bots' share of the interval, so their tiles move like the rest. */
  const inflateBotRange = (value: number) =>
    data.botMessages > 0 && botsMissing > 0
      ? {
          low: Math.round(value * (1 + botRate(spread.low))),
          high: Math.round(value * (1 + botRate(spread.high))),
        }
      : {};
  const bots = Object.values(data.byUser)
    .filter((account) => account.isBot && account.messages > 0)
    .sort((a, b) => b.messages - a.messages);

  const byYear: Record<string, number> = {};
  for (const bot of bots) {
    for (const [year, n] of Object.entries(bot.byYear)) {
      byYear[year] = (byYear[year] || 0) + n;
    }
  }

  const years = yearData(byYear);
  const share = Math.round(
    (data.botMessages / Math.max(1, data.messages)) * 100,
  );

  return (
    <HtmlPage
      meta={{
        title: "What the bots did",
        description: `${formatCount(data.botMessages)} messages from bots and apps, ${share}% of everything in the archive.`,
      }}
    >
      <div id="stats">
        <h1>What the bots did</h1>
        <p className="topic">
          Kept off the other pages so a leaderboard of people is a leaderboard
          of people · <a href="stats.html">back to the archive</a>
        </p>

        <GapNotice />

        {botsMissing > 0 ? <SpeculateToggle base={base} /> : null}

        <div className="viz-tiles">
          <Tile
            label="Messages"
            value={formatCount(data.botMessages)}
            speculative={inflateBot(data.botMessages)}
            {...inflateBotRange(data.botMessages)}
            speculativeHint={`${formatCount(botsMissing)} estimated for the missing days`}
          />
          <Tile label="Share of everything" value={`${share}%`} />
          <Tile label="Bots and apps" value={formatCount(bots.length)} />
        </div>

        <Figure title="Bot messages per year" data={years}>
          <Columns data={years} />
        </Figure>

        <details className="drill" open>
          <summary>
            Who beeps <span className="count">{bots.length}</span>
          </summary>
          <Bars
            data={bots.map((bot) => ({
              label: getName(bot.userId, users) || bot.userId,
              value: bot.messages,
              estimate:
                botsMissing > 0 && data.botMessages > 0
                  ? {
                      estimate: Math.round(
                        bot.messages * (botsMissing / data.botMessages),
                      ),
                      low: Math.round(bot.messages * botRate(spread.low)),
                      high: Math.round(bot.messages * botRate(spread.high)),
                    }
                  : undefined,
            }))}
          />
        </details>

        <details className="drill">
          <summary>Where they beep</summary>
          <table className="timeline">
            <tbody>
              {bots.slice(0, 20).map((bot) => (
                <tr key={bot.userId}>
                  <td className="sender">
                    {getName(bot.userId, users) || bot.userId}
                  </td>
                  <td>
                    {bot.channels
                      .slice(0, 6)
                      .map(
                        (channel) => `#${channel.name} (${channel.messages})`,
                      )
                      .join(", ")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </div>
    </HtmlPage>
  );
};
