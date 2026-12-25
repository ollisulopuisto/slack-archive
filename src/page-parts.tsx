import { format } from "date-fns";
import path from "path";
import React from "react";

import { getEmojiRef, getEmojiUnicode, isEmojiUnicode } from "./emoji.js";
import { useRender } from "./render-context.js";
import { UserName } from "./user-names.js";
import { EmojiStats } from "./stats.js";
import { formatCount } from "./charts.js";

interface AvatarProps {
  userId?: string;
}

export const Avatar: React.FunctionComponent<AvatarProps> = ({ userId }) => {
  const { users, base } = useRender();

  if (!userId) return null;

  const user = users[userId];
  if (!user || !user.profile || !user.profile.image_512) return null;

  const ext = path.extname(user?.profile?.image_512!);
  const src = `${base}avatars/${userId}${ext}`;

  // Decorative: the sender's name renders immediately beside the avatar,
  // so an empty alt keeps screen readers from reading the image URL aloud.
  return <img className="avatar" src={src} alt="" />;
};

interface EmojiProps {
  name: string;
}

export const Emoji: React.FunctionComponent<EmojiProps> = ({ name }) => {
  const { base } = useRender();

  if (isEmojiUnicode(name)) {
    return <>{getEmojiUnicode(name)}</>;
  }

  const ref = getEmojiRef(name);

  // An emoji this workspace made but never downloaded: better the shortcode
  // than an empty box that says nothing about what was reacted with.
  if (!ref) {
    return <span className="emoji-missing">:{name}:</span>;
  }

  return <img src={`${base}${ref}`} alt={`:${name}:`} title={`:${name}:`} />;
};

const NAME_KIND_WORDS: Record<string, string> = {
  display: "display name",
  handle: "handle",
  real: "real name",
};

/**
 * What kind of name this was, told apart rather than piled together: the
 * @-handle Slack knows the account by, the display name everyone actually
 * sees, and the real-name field. Older entries predate the distinction and
 * say where they came from instead.
 */
export function nameKinds(name: UserName): string {
  const kinds = name.kinds || [];

  if (kinds.length === 0) {
    return name.sources.includes("attachment") ? "display name" : "";
  }

  return kinds.map((kind) => NAME_KIND_WORDS[kind] || kind).join(" + ");
}

/** "1.2.2022" from an ISO day. */
export function formatIsoDay(iso: string): string {
  const [year, month, day] = iso.split("-");
  return `${Number(day)}.${Number(month)}.${year}`;
}

/**
 * What is missing, on every page that shows a number.
 *
 * Every count, chart and league table on these pages counts what was
 * archived. Where the archiver did not run, that is not the same as what was
 * said, and a chart that does not say so is simply wrong about those months.
 */
export const GapNotice: React.FunctionComponent = () => {
  const { gaps } = useRender();

  if (gaps.length === 0) return null;

  const missing = gaps.reduce((n, gap) => n + gap.days, 0);

  return (
    <div className="gap-notice" role="note">
      <strong>
        The archive is missing {formatCount(missing)} days
        {gaps.length > 1 ? ` in ${gaps.length} stretches` : ""}.
      </strong>{" "}
      Nothing was archived{" "}
      {gaps.map((gap, i) => (
        <span key={gap.from}>
          {i > 0 ? (i === gaps.length - 1 ? " and " : ", ") : ""}
          <span className="gap-range">
            {formatIsoDay(gap.from)}&nbsp;-&nbsp;{formatIsoDay(gap.to)}
          </span>
        </span>
      ))}
      , because the archiver was not run. Slack does not have them either - the
      workspace keeps about 90 days of history, so what was not archived at the
      time is gone. Every number and chart on this page counts what was
      archived, not what was said.
    </div>
  );
};

/**
 * The link to somebody's profile page, or nothing when no page was written
 * for them - a channel member who never posted, or an account that only ever
 * reacted, has no page, and a link to it is a 404 with their name on it.
 */
export function profileHref(
  userId: string | undefined,
  profileIds: Set<string>,
): string | undefined {
  return userId && profileIds.has(userId) ? `user-${userId}.html` : undefined;
}

/** Slack timestamp -> "12.4.2019". */
export function formatDay(ts: string): string {
  const seconds = Number.parseFloat(ts || "");
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  return format(seconds * 1000, "d.M.yyyy");
}

/** A reaction, drawn as itself where the archive has the picture. */
export const EmojiRows: React.FunctionComponent<{
  emoji: Array<EmojiStats>;
}> = ({ emoji }) => {
  const max = Math.max(1, ...emoji.map((e) => e.count));

  return (
    <ul className="viz-bars emoji-bars">
      {emoji.map((entry) => (
        <li key={entry.name}>
          <span className="viz-bars-label">
            <span className="emoji-mark">
              <Emoji name={entry.name} />
            </span>
            :{entry.name}:
          </span>
          <span className="viz-bars-track">
            <span
              className="viz-bars-fill"
              style={{ width: `${Math.max(1, (entry.count / max) * 100)}%` }}
            />
          </span>
          <span className="viz-bars-value">{formatCount(entry.count)}</span>
        </li>
      ))}
    </ul>
  );
};
