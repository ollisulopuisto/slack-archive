import fs from "fs-extra";
import React from "react";

import { getAvatarHistoryFilePath } from "./config.js";
import { useRender } from "./render-context.js";
import { profileMeta } from "./page-meta.js";
import { getName } from "./users.js";
import { profileEvents, ProfileEvent, UserStats } from "./stats.js";
import {
  Bars,
  Columns,
  Figure,
  formatCount,
  SpeculateToggle,
  Tile,
} from "./charts.js";
import {
  Avatar,
  Emoji,
  EmojiRows,
  GapNotice,
  formatDay,
  nameKinds,
} from "./page-parts.js";
import { HtmlPage } from "./page-shell.js";
import { Drilldown, hourData, weekdayData, yearData } from "./time-charts.js";

const EVENT_WORDS: Record<ProfileEvent["kind"], string> = {
  name: "renamed",
  avatar: "new picture",
  joined: "joined",
  "first-message": "arrived",
  "last-message": "latest",
};

interface ProfilePageProps {
  userId: string;
  person: UserStats;
}

/**
 * One page per person: the shape of ten years above the fold, the detail below
 * it.
 *
 * Everything that would need scrolling past is a <details>. The complaint that
 * makes a page like this useless is having to scroll through somebody's forty
 * channels to reach the next thing, so the summary line answers the question
 * and opening it shows the working.
 */
export const ProfilePage: React.FunctionComponent<ProfilePageProps> = ({
  userId,
  person,
}) => {
  const {
    users,
    userNames,
    userAvatars,
    userStatuses,
    stats,
    estimates,
    base,
  } = useRender();

  // One rate for the whole page: what this archive is missing, as a share of
  // what it has. Assuming somebody was as busy in the missing months as in the
  // ones either side is a weaker claim than the seasonal estimate behind the
  // totals - so it rides the same toggle and is never shown on its own.
  const missingMessages = Object.values(estimates).reduce(
    (total, month) => total + month.estimate,
    0,
  );
  const archived = stats?.messages || 0;
  const rate = archived > 0 ? missingMessages / archived : 0;
  // The interval the model gave the workspace, expressed as the same rate. The
  // person's share of the missing days is treated as fixed; what moves is how
  // much was missing at all, which is the part that was measured.
  const spread = Object.values(estimates).reduce(
    (range, month) => ({
      low: range.low + month.low,
      high: range.high + month.high,
    }),
    { low: 0, high: 0 },
  );
  const lowRate = archived > 0 ? spread.low / archived : 0;
  const highRate = archived > 0 ? spread.high / archived : 0;
  const inflate = (value: number) =>
    rate > 0 ? formatCount(Math.round(value * (1 + rate))) : undefined;
  /** The low and high ends of that same inflation, for a tile that wobbles. */
  const inflateRange = (value: number) =>
    rate > 0
      ? {
          low: Math.round(value * (1 + lowRate)),
          high: Math.round(value * (1 + highRate)),
        }
      : {};
  /** The same thing as a chart estimate, for the bars. */
  const inflateBy = (value: number) => {
    const estimate = Math.round(value * rate);

    return estimate > 0
      ? {
          estimate,
          low: Math.round(value * lowRate),
          high: Math.round(value * highRate),
        }
      : undefined;
  };
  const names = userNames[userId] || [];
  const current = getName(userId, users);
  const events = stats
    ? profileEvents(userId, stats, userNames, userAvatars)
    : [];
  // Only the ones that are actually here. Slack refuses a good number of the
  // older avatar URLs now, and a row of broken images is worse than a shorter
  // row of real ones.
  const faces = (userAvatars[userId] || [])
    .map((avatar) => ({
      date: avatar.date,
      extension: (avatar.url.match(/\.[a-z0-9]+$/i) || [".jpg"])[0],
    }))
    .filter((face) =>
      fs.existsSync(
        getAvatarHistoryFilePath(userId, face.date, face.extension),
      ),
    );
  const years = yearData(person.byYear);
  const activeYears = Object.keys(person.byYear).length;

  return (
    <HtmlPage
      meta={profileMeta({
        name: current || userId,
        messages: person.messages,
        names: names.length,
        channels: person.channels.length,
        first: person.first,
        last: person.last,
      })}
    >
      <div id="profile">
        <div className="profile-head">
          <Avatar userId={userId} />
          <div>
            <h1>{current}</h1>
            <p className="topic">
              {names.length > 1
                ? `${names.length} names over the years`
                : "One name, as far as the archive knows"}
              {person.first
                ? ` · ${formatDay(person.first)} - ${formatDay(person.last)}`
                : ""}
            </p>
          </div>
        </div>

        <GapNotice />

        {missingMessages > 0 ? <SpeculateToggle base={base} /> : null}

        <div className="viz-tiles">
          <Tile
            label="Messages"
            value={formatCount(person.messages)}
            speculative={inflate(person.messages)}
            {...inflateRange(person.messages)}
            speculativeHint="if the missing days were like the rest"
          />
          <Tile label="Names" value={formatCount(names.length)} />
          <Tile label="Channels" value={formatCount(person.channels.length)} />
          <Tile
            label="Files"
            value={formatCount(person.files)}
            speculative={inflate(person.files)}
            {...inflateRange(person.files)}
            speculativeHint="if the missing days were like the rest"
          />
          <Tile
            label="Reactions received"
            value={formatCount(person.reactionsReceived)}
            speculative={inflate(person.reactionsReceived)}
            {...inflateRange(person.reactionsReceived)}
            speculativeHint="if the missing days were like the rest"
          />
          <Tile
            label="Reactions given"
            value={formatCount(person.reactionsGiven)}
            speculative={inflate(person.reactionsGiven)}
            {...inflateRange(person.reactionsGiven)}
            speculativeHint="if the missing days were like the rest"
          />
          <Tile label="Active years" value={formatCount(activeYears)} />
        </div>

        <Figure title="Messages per year" data={years}>
          <Columns data={years} />
        </Figure>

        <Drilldown id={`dd-${userId}`} cube={person.byDayHour} />

        <Figure
          title="When they post"
          note="hour of day, archive time"
          data={hourData(person.byHour)}
        >
          <Columns data={hourData(person.byHour)} labelEvery={3} />
        </Figure>

        {faces.length > 0 ? (
          <div className="viz-figure">
            <div className="viz-figure-caption">
              Faces over the years
              <span className="viz-note">
                {" "}
                dated by when Slack stored the picture
              </span>
            </div>
            <ul className="faces">
              {faces.map((face) => (
                <li key={face.date}>
                  <img
                    src={`avatars/history/${userId}/${face.date}${face.extension}`}
                    alt={`${current} in ${face.date.slice(0, 4)}`}
                    loading="lazy"
                  />
                  <span className="timestamp">{face.date}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <details className="drill" open>
          <summary>
            Timeline <span className="count">{events.length}</span>
          </summary>
          <table className="timeline">
            <tbody>
              {events.map((event, i) => (
                <tr key={`${event.ts}-${i}`}>
                  <td className="timestamp">{formatDay(event.ts)}</td>
                  <td className="kind">{EVENT_WORDS[event.kind]}</td>
                  <td>{event.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>

        <details className="drill">
          <summary>
            Channels <span className="count">{person.channels.length}</span>
          </summary>
          <Bars
            data={person.channels.slice(0, 30).map((channel) => ({
              label: `#${channel.name}`,
              value: channel.messages,
              href: `${channel.id}.html`,
              estimate: inflateBy(channel.messages),
            }))}
          />
        </details>

        {(userStatuses[userId] || []).length > 0 ? (
          <details className="drill">
            <summary>
              Statuses{" "}
              <span className="count">
                {(userStatuses[userId] || []).length}
              </span>
            </summary>
            <table className="timeline">
              <tbody>
                {(userStatuses[userId] || []).map((status) => (
                  <tr
                    key={`${status.kind || "status"}-${status.emoji}-${status.text}`}
                  >
                    <td className="timestamp">
                      {status.first.slice(0, 10)}
                      {status.last.slice(0, 10) !== status.first.slice(0, 10)
                        ? ` - ${status.last.slice(0, 10)}`
                        : ""}
                    </td>
                    <td className="kind">
                      {status.kind === "title" ? "title" : "status"}
                    </td>
                    <td>
                      {status.emoji ? (
                        <span className="emoji-mark">
                          <Emoji name={status.emoji.replace(/:/g, "")} />
                        </span>
                      ) : null}{" "}
                      {status.text}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        ) : null}

        <details className="drill">
          <summary>
            Emoji they reach for{" "}
            <span className="count">
              {Object.keys(person.emojiGiven).length}
            </span>
          </summary>
          <EmojiRows
            emoji={Object.entries(person.emojiGiven)
              .sort((a, b) => b[1] - a[1])
              .slice(0, 25)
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
              }))}
          />
        </details>

        <details className="drill">
          <summary>
            Every name <span className="count">{names.length}</span>
          </summary>
          <table className="timeline">
            <tbody>
              {names.map((name) => (
                <tr key={name.nick}>
                  <td className="timestamp">
                    {name.first.slice(0, 10)}
                    {name.last.slice(0, 10) !== name.first.slice(0, 10)
                      ? ` - ${name.last.slice(0, 10)}`
                      : ""}
                  </td>
                  <td className="sender">{name.nick}</td>
                  <td className="kind">{nameKinds(name)}</td>
                  <td className="kind">{name.sources.join(", ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>

        <p className="viz-note">
          Weekdays:{" "}
          {weekdayData(person.byWeekday)
            .map((d) => `${d.label} ${formatCount(d.value)}`)
            .join(" · ")}
        </p>
      </div>
    </HtmlPage>
  );
};
