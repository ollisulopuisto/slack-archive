import React from "react";
import { sortBy } from "lodash-es";

import { Channel } from "./interfaces.js";
import { contentSecurityPolicy } from "./csp.js";
import { useRender } from "./render-context.js";
import { PageMeta } from "./page-meta.js";
import {
  isBotChannel,
  isDmChannel,
  isPrivateChannel,
  isPublicChannel,
} from "./channels.js";
import { Avatar, formatIsoDay } from "./page-parts.js";

interface ChannelLinkProps {
  channel: Channel;
}

const ChannelLink: React.FunctionComponent<ChannelLinkProps> = ({
  channel,
}) => {
  const { slackArchiveData, me, base } = useRender();

  let name = channel.name || channel.id;
  let leadSymbol = <span className="lead">#</span>;

  const channelData = slackArchiveData.channels[channel.id!];
  if (channelData && channelData.messages === 0) {
    return null;
  }

  // Remove the user's name from the group mpdm channel name
  if (me && channel.is_mpim) {
    name = name?.replace(`@${me.name}`, "").replace("  ", " ");
  }

  if (channel.is_im && (channel as any).user) {
    leadSymbol = <Avatar userId={(channel as any).user} />;
  }

  if (channel.is_mpim) {
    leadSymbol = <></>;
    name = name?.replace("Group messaging with: ", "");
  }

  return (
    <li key={name}>
      <a title={name} href={`${base}${channel.id!}.html`}>
        {leadSymbol}
        <span>{name}</span>
      </a>
    </li>
  );
};

/**
 * The channel list, on every page.
 *
 * It used to exist once, in a frameset, with the conversation in an iframe
 * beside it - which meant no page had a URL of its own: sharing a message
 * meant sharing index.html plus a query string, the back button moved the
 * frame rather than the page, and the sidebar could not be part of a page that
 * somebody opened directly. Rendering it into all 1 143 pages costs about five
 * kilobytes each, on pages that are already the better part of a megabyte.
 */
export const Sidebar: React.FunctionComponent = () => {
  const { users, channels, base, root, me } = useRender();
  const sortedChannels = sortBy(channels, "name");
  const links = (
    filter: (channel: Channel) => boolean,
    sort?: (a: Channel, b: Channel) => number,
  ) => {
    const list = sortedChannels.filter(filter);
    return (sort ? list.sort(sort) : list).map((channel) => (
      <ChannelLink key={channel.id} channel={channel} />
    ));
  };

  return (
    <>
      {/* The sidebar is a drawer on a narrow screen. A checkbox rather than a
          script, so it still works in a copy of this archive opened from a
          disk in ten years with no network and no expectations. */}
      <input
        type="checkbox"
        id="nav-toggle"
        className="nav-toggle"
        aria-label="Show the channel list"
      />
      <label htmlFor="nav-toggle" className="nav-open">
        <span aria-hidden="true">☰</span> Channels
      </label>
      <label htmlFor="nav-toggle" className="nav-backdrop" aria-hidden="true" />
      <div id="channels">
        {/* Search, from wherever you are. The index itself is 124 MB and
            cannot be in every page - but the box can be, and the search page
            picks the query up out of the URL. */}
        <form
          className="channel-search"
          action={`${root}search.html`}
          method="get"
          role="search"
        >
          <input
            type="search"
            name="q"
            placeholder="Search every message"
            aria-label="Search every message"
          />
          <button type="submit" aria-label="Search">
            <span aria-hidden="true">⌕</span>
          </button>
        </form>
        <p className="section">Public Channels</p>
        <ul>{links((c) => !!isPublicChannel(c) && !c.is_archived)}</ul>
        <p className="section">Private Channels</p>
        <ul>{links((c) => !!isPrivateChannel(c) && !c.is_archived)}</ul>
        <p className="section">DMs</p>
        <ul>
          {links(
            (c) => !!isDmChannel(c, users) && !users[c.user!].deleted,
            (a, b) => {
              // Self first, then alphabetically.
              if (me && a.user && a.user === me.id) return -1;
              return (a.name || "Unknown").localeCompare(b.name || "Unknown");
            },
          )}
        </ul>
        <p className="section">Group DMs</p>
        <ul>{links((c) => !!c.is_mpim)}</ul>
        <p className="section">Bots</p>
        <ul>
          {links(
            (c) => !!isBotChannel(c, users),
            (a, b) => (a.name && b.name ? a.name.localeCompare(b.name) : 1),
          )}
        </ul>
        <p className="section">Archived Public Channels</p>
        <ul>{links((c) => !!isPublicChannel(c) && !!c.is_archived)}</ul>
        <p className="section">Archived Private Channels</p>
        <ul>{links((c) => !!isPrivateChannel(c) && !!c.is_archived)}</ul>
        <p className="section">DMs (Deleted Users)</p>
        <ul>
          {links(
            (c) => !!isDmChannel(c, users) && !!users[c.user!].deleted,
            (a, b) => (a.name || "Unknown").localeCompare(b.name || "Unknown"),
          )}
        </ul>
        <p className="section">The archive itself</p>
        <ul>
          <li>
            <a href={`${root}search.html`}>Search every message</a>
          </li>
          <li>
            <a href={`${root}search.html?mode=media`}>Browse media</a>
          </li>
          <li>
            <a href={`${base}stats.html`}>Ten years in numbers</a>
          </li>
          <li>
            <a href={`${base}names.html`}>Names over the years</a>
          </li>
          <li>
            <a href={`${base}bots.html`}>What the bots did</a>
          </li>
          <li>
            <a href={`${root}index.html`}>The front page</a>
          </li>
        </ul>
        <Generated />
      </div>
    </>
  );
};

interface HtmlPageProps {
  children?: React.ReactNode;
  meta?: PageMeta;
}

export const HtmlPage: React.FunctionComponent<HtmlPageProps> = (props) => {
  const { teamMeta, base, linkContext } = useRender();

  return (
    <html lang="en" data-archive-base={base}>
      <head>
        <meta httpEquiv="X-UA-Compatible" content="IE=edge" />
        <meta charSet="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <meta
          httpEquiv="Content-Security-Policy"
          content={contentSecurityPolicy({
            filesBaseUrl: linkContext.filesBaseUrl,
          })}
        />
        <title>{props.meta?.title || teamMeta.title}</title>
        {/* What a preview of a shared link reads. Slack's own crawler cannot
            see these - the site answers it with a 401, which is the point of
            the gate - but the bot unfurling on the workspace's behalf can, and
            so can a browser tab, a bookmark and a history entry. */}
        <meta
          property="og:title"
          content={props.meta?.title || teamMeta.title}
        />
        <meta
          property="og:description"
          content={props.meta?.description || teamMeta.description}
        />
        <meta property="og:type" content="website" />
        <meta property="og:site_name" content={teamMeta.title} />
        <meta
          name="description"
          content={props.meta?.description || teamMeta.description}
        />
        <link rel="stylesheet" href={`${base}style.css`} />
      </head>
      <body>
        <div id="index">
          <Sidebar />
          <main id="messages">{props.children}</main>
        </div>
        <script src={`${base}sidebar.js`} defer />
      </body>
    </html>
  );
};

/**
 * When these pages were made.
 *
 * A static archive gives a reader no way to tell yesterday's copy from one
 * that stopped updating in March, and this one is nightly - "last updated 3
 * days ago" is the difference between a working archive and a broken one. The
 * exact moment is in the markup and the phrase is worked out in the reader's
 * browser, so a page read a year from now does not still claim to be fresh.
 */
const Generated: React.FunctionComponent = () => {
  const { renderedAt, base } = useRender();

  return (
    <div className="generated">
      Archive generated{" "}
      <time dateTime={renderedAt} data-relative="">
        {formatIsoDay(renderedAt.slice(0, 10))}
      </time>
      <script src={`${base}relative-time.js`} defer />
    </div>
  );
};
