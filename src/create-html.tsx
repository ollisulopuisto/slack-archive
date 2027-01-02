import "./production-mode.js";
import fs from "fs-extra";
import path from "path";
import React from "react";
import ReactDOMServer from "react-dom/server";
import ora from "ora";
import { dirname } from "path";
import { fileURLToPath } from "url";
import esMain from "es-main";

import {
  clearMessagesCache,
  closeChannelFiles,
  getChannels,
  getMessagesWithSpans,
  getMessageSlice,
  getUsers,
  getUserNames,
  getUserAvatars,
  getUserStatuses,
  getEmoji,
} from "./data-load.js";
import { ArchiveMessage, Channel, ChunkData, Message } from "./interfaces.js";
import {
  getHTMLFilePath,
  INDEX_PATH,
  NAMES_PATH,
  PAGES_INDEX_PATH,
  SIDEBAR_PATH,
  STATS_PATH,
  BOTS_PATH,
  FILES_BASE_URL,
  HTML_EXCLUDE_KINDS,
  EXCLUDE_USER_FILES,
  RENDER_WORKERS,
  getProfileFilePath,
  getChannelStatsFilePath,
  OUT_DIR,
  FORCE_HTML_GENERATION,
  HTML_DIR,
  getChannelEntryPath,
} from "./config.js";
import { recordPage } from "./search.js";
import { write } from "./data-write.js";
import { getSlackArchiveData } from "./archive-data.js";
import { withoutBroadcastCopies } from "./broadcasts.js";
import { reportTimings, timed } from "./timings.js";
import { defaultWorkerCount, renderPagesInWorkers } from "./render-workers.js";
import { ChannelPlan, planChannel, shareOutPages } from "./render-plan.js";
import { skipsFiles } from "./file-owners.js";
import { writeChunk } from "./chunk-writer.js";
import {
  emptyRenderContext,
  RenderContext,
  RenderContextProvider,
} from "./render-context.js";
import { archivedFileName } from "./archived-files.js";
import { channelPageMeta, indexMeta } from "./page-meta.js";
import { archiveLinkContext } from "./slack-links.js";
import { botUserIds, isChannelSearchable } from "./search-filter.js";
import { profilePageIds } from "./profiles.js";
import { dailyTotals, findGaps, Gap, gapBetween } from "./gaps.js";
import { estimateMissingByMonth, MonthEstimate } from "./estimate.js";
import { createStats, WorkspaceStats } from "./stats.js";
import { formatCount } from "./charts.js";
import { BotsPage } from "./bots-page.js";
import { Header } from "./channel-header.js";
import { ChannelPage } from "./channel-stats-page.js";
import { IndexPage } from "./front-page.js";
import {
  GapDivider,
  ParentMessage,
  dayOf,
  formatTimestamp,
} from "./message-view.js";
import { MessagesPage } from "./messages-page.js";
import { NamesPage } from "./names-page.js";
import { HtmlPage, Sidebar } from "./page-shell.js";
import { ProfilePage } from "./profile-page.js";
import { StatsPage } from "./stats-page.js";

const _dirname = dirname(fileURLToPath(import.meta.url));

const MESSAGE_CHUNK = 1000;

/**
 * What every page of THIS render knows. Built once, before anything renders,
 * by buildRenderContext(); components read it through useRender().
 */
let render: RenderContext = emptyRenderContext();

/** File id -> "<channelId>/<name on disk>", collected while counting. */
const fileIndex: Record<string, string> = {};

/** Which pages each channel has, and where their messages are in the file. */
let channelPlans: Array<ChannelPlan> = [];

/**
 * The channels this site publishes. Not rendering beats gating: a page that
 * was never written cannot leak through a wrong proxy rule.
 */
function publishable(channels: Array<Channel>): Array<Channel> {
  return channels.filter((channel) =>
    isChannelSearchable(channel, HTML_EXCLUDE_KINDS),
  );
}

/** Used by a render worker: the context was built in the parent process. */
export function setRenderContext(context: RenderContext) {
  render = context;
}

/**
 * One chunk's messages as finished HTML, oldest first, with the gap dividers
 * the static pages draw in the same places.
 *
 * The chunk carries markup rather than raw messages: the browser appends what
 * it fetches and does not re-render it. Rendering here, once, in the worker,
 * is what keeps emoji, link rewriting, avatars and "then known as" identical
 * between the static pages and the infinite scroll.
 *
 * `adjacentOlderTs` is the message just older than this chunk - it lives in
 * the chunk below, but the gap between the two belongs at the top of THIS
 * chunk, where a reader scrolling up meets it.
 */
export function chunkMessagesHtml(
  messages: Array<ArchiveMessage>,
  channelId: string,
  adjacentOlderTs?: string,
): string {
  const oldestFirst = [...withoutBroadcastCopies(messages)].reverse();
  const rows: Array<React.ReactNode> = [];

  for (const [i, message] of oldestFirst.entries()) {
    const gap = gapBetween(
      render.gaps,
      dayOf(i === 0 ? adjacentOlderTs : oldestFirst[i - 1]?.ts),
      dayOf(message.ts),
    );

    if (gap) {
      rows.push(<GapDivider key={`gap-${gap.from}`} gap={gap} />);
    }

    rows.push(
      <ParentMessage
        key={message.ts}
        message={message}
        channelId={channelId}
      />,
    );
  }

  if (rows.length === 0) {
    rows.push(<span key="empty">No messages were ever sent!</span>);
  }

  return ReactDOMServer.renderToStaticMarkup(
    <RenderContextProvider.Provider
      value={{ ...render, base: "", root: "../" }}
    >
      {rows}
    </RenderContextProvider.Provider>,
  );
}

/**
 * The pages this process was given, whichever process that is.
 *
 * A page reads only its own messages - the planner recorded the byte range
 * they occupy - so the biggest channel in the archive is no longer one
 * worker's problem.
 */
export async function renderPages(
  channels: Array<Channel>,
  plans: Array<ChannelPlan>,
  writeChunkFn: (
    channelId: string,
    chunkIndex: number,
    chunk: ChunkData,
  ) => Promise<void>,
) {
  const byId = new Map(channels.map((channel) => [channel.id!, channel]));
  const totalChunks = plans.reduce((n, plan) => n + plan.chunks.length, 0);
  const spinner = ora({
    text: `Rendering ${totalChunks} chunks`,
    // Several workers writing spinner frames to one terminal is illegible.
    isEnabled: !process.env.SLACK_ARCHIVE_QUIET,
  }).start();

  let done = 0;

  for (const plan of plans) {
    const channel = byId.get(plan.channelId);

    if (!channel) {
      console.warn(`Can't render chunks for unknown channel ${plan.channelId}`);
      continue;
    }

    for (const chunk of plan.chunks) {
      const messages = await getMessageSlice(plan.channelId, chunk.span);

      const chunkData: ChunkData = {
        html: chunkMessagesHtml(messages, channel.id!, chunk.adjacentOlderTs),
        oldestTs: chunk.oldestTs || "",
        newestTs: chunk.newestTs || "",
        index: chunk.index,
        total: plan.chunksInfo.length,
      };

      await writeChunkFn(plan.channelId, chunk.index, chunkData);

      done++;
      spinner.text = `Rendering chunks: ${done}/${totalChunks}`;
      spinner.render();
    }
  }

  closeChannelFiles();
  spinner.succeed(`Rendered ${done} chunks`);

  // Second pass: render static HTML pages for fallback/SEO/file://
  const totalPages = plans.reduce((n, plan) => n + plan.pages.length, 0);
  const pageSpinner = ora({
    text: `Rendering ${totalPages} static pages`,
    isEnabled: !process.env.SLACK_ARCHIVE_QUIET,
  }).start();

  let pageDone = 0;

  for (const plan of plans) {
    const channel = byId.get(plan.channelId);

    if (!channel) {
      console.warn(`Can't render pages for unknown channel ${plan.channelId}`);
      continue;
    }

    for (const page of plan.pages) {
      const messages = await getMessageSlice(plan.channelId, page.span);

      await renderAndWrite(
        <MessagesPage
          channel={channel}
          messages={messages}
          index={page.index}
          chunksInfo={plan.chunksInfo}
          months={plan.months}
        />,
        getHTMLFilePath(plan.channelId, page.index),
      );

      pageDone++;
      pageSpinner.text = `Rendering static pages: ${pageDone}/${totalPages}`;
      pageSpinner.render();
    }
  }

  pageSpinner.succeed(`Rendered ${pageDone} static pages`);
}

/**
 * The channel's entry page (channelId.html): the infinite-scroll home.
 *
 * The server renders everything that never changes - the header, the meta,
 * the channel's shape - and leaves an empty list. channel.js fills it, one
 * chunk of pre-rendered messages at a time, and turns `#timestamp` links into
 * a scroll rather than a page jump. The static channelId-N.html pages are
 * still written, for file://, for crawlers, and for the links already sent.
 */
async function renderChannelEntry(channel: Channel, plan: ChannelPlan) {
  const totalMessages = plan.chunksInfo.reduce(
    (sum, info) => sum + info.count,
    0,
  );

  const meta = channelPageMeta({
    name: channel.name || channel.id || "",
    first: plan.chunks[plan.chunks.length - 1]?.oldestTs,
    last: plan.chunks[0]?.newestTs,
    index: 0,
    total: 1,
    messages: totalMessages,
    team: render.slackArchiveData.auth?.team,
  });

  await renderAndWrite(
    <HtmlPage meta={meta}>
      <div className="page">
        <Header
          index={0}
          chunksInfo={plan.chunksInfo}
          channel={channel}
          months={plan.months}
          infinite
        />
        <div
          className="messages-list"
          id="channel-messages"
          data-channel-id={channel.id!}
          data-chunks={plan.chunks.length}
        >
          <noscript>
            <p>
              The scrolling view needs JavaScript.{" "}
              <a href={`${channel.id!}-0.html`}>
                Read the channel as static pages instead.
              </a>
            </p>
          </noscript>
        </div>
        <script src={`${render.base}pages.js`} />
        <script src={`${render.base}channel.js`} />
      </div>
    </HtmlPage>,
    getChannelEntryPath(channel.id!),
  );
}

/**
 * The sidebar, as a fragment, for the search page.
 *
 * search.html is not rendered here - it is a template with a browser-side app
 * in it - so it had no channel list and no way back to the archive, which made
 * it the one page in the site that felt like a different site. It sits at the
 * root, so its links into html/ carry that prefix.
 */
async function writeSidebarFragment() {
  const html = ReactDOMServer.renderToStaticMarkup(
    <RenderContextProvider.Provider
      value={{ ...render, base: "html/", root: "" }}
    >
      <Sidebar />
    </RenderContextProvider.Provider>,
  );

  await write(SIDEBAR_PATH, html);
}

/**
 * Which of a channel's pages a timestamp is on.
 *
 * Every permalink into this archive - the ones in the messages, the ones
 * people paste into Slack - names a channel and a moment, and something has to
 * turn that into one of the channel's numbered pages. It is a few hundred
 * timestamps; search.js knows the same thing but is 124 MB.
 */
async function writePageIndex() {
  const chunks: Record<
    string,
    Array<{ oldestTs: string; newestTs: string }>
  > = {};

  for (const plan of channelPlans) {
    if (!render.publishedChannels.has(plan.channelId)) continue;

    // Raw Slack timestamps, not the display strings in chunksInfo: the
    // reader's browser compares them numerically against a `#timestamp`.
    const channelChunks = plan.chunks
      .filter((chunk) => chunk.oldestTs)
      .map((chunk) => ({
        oldestTs: chunk.oldestTs!,
        newestTs: chunk.newestTs || "",
      }));

    if (channelChunks.length > 0) chunks[plan.channelId] = channelChunks;
  }

  await write(
    PAGES_INDEX_PATH,
    `window.ARCHIVE_CHUNKS = ${JSON.stringify(chunks)};\n`,
  );
}

async function renderNamesPage() {
  return renderAndWrite(<NamesPage />, NAMES_PATH);
}

/**
 * Every attachment this archive holds, by Slack's file id.
 *
 * A message that links a file by its Slack URL can then be pointed at the copy
 * on this site instead - which is the only copy, for anything Slack has since
 * hidden behind the storage limit.
 */
function indexFiles(channelId: string, messages: Array<ArchiveMessage>) {
  for (const message of messages) {
    for (const file of (message.files || []) as Array<any>) {
      const name = archivedFileName(file);

      if (file?.id && name) fileIndex[file.id] = `${channelId}/${name}`;
    }

    indexFiles(channelId, (message.replies || []) as Array<ArchiveMessage>);
  }
}

/**
 * Count everything, and answer the two questions the pages cannot render
 * without: which days the archive is missing, and who has a profile page.
 *
 * Nothing is written here. It used to write the stats pages too, and set the
 * globals the channel pages needed as a side effect - so a page rendered
 * before this ran quietly linked to profiles that did not exist.
 */
async function countEverything(channels: Array<Channel>): Promise<{
  stats: WorkspaceStats;
  gaps: Array<Gap>;
  estimates: Record<string, MonthEstimate>;
  profileIds: Set<string>;
  plans: Array<ChannelPlan>;
}> {
  const plans: Array<ChannelPlan> = [];
  const spinner = ora("Counting ten years of messages...").start();
  // Everything in emojis.json is one the workspace made itself; everything else
  // in a reaction is Slack's.
  const accumulator = createStats({
    customEmoji: new Set(Object.keys(await getEmoji())),
    bots: render.botIds,
  });

  for (const channel of channels) {
    if (!channel.id) continue;
    spinner.text = `Counting ${channel.name || channel.id}`;
    spinner.render();

    const { messages, spans } = await getMessagesWithSpans(channel.id);
    accumulator.addChannel(channel, messages);
    indexFiles(channel.id, messages);

    plans.push(
      planChannel(channel.id, messages, spans, {
        chunkSize: MESSAGE_CHUNK,
        formatTimestamp: (message) => formatTimestamp(message as Message, "Pp"),
      }),
    );
  }

  const stats = accumulator.result();

  spinner.succeed(
    `Counted ${formatCount(stats.messages)} messages in ${
      Object.values(stats.byChannel).filter((c) => c.messages > 0).length
    } channels.`,
  );

  const daily = dailyTotals(stats.byDayHour);
  const gaps = findGaps(daily);

  return {
    stats,
    // Every page that shows a number says which days are absent from it.
    gaps,
    // And every chart of time draws what was probably there, without adding a
    // message of it to any total.
    estimates: estimateMissingByMonth(stats.byMonth, gaps),
    profileIds: profilePageIds(stats.byUser),
    plans,
  };
}

/** The pages that are about the numbers rather than about the messages. */
async function renderStatsAndProfiles() {
  const stats = render.stats!;
  const spinner = ora("Writing the numbers...").start();

  await renderAndWrite(<StatsPage data={stats} />, STATS_PATH);
  await renderAndWrite(<BotsPage data={stats} />, BOTS_PATH);

  for (const channel of Object.values(stats.byChannel)) {
    if (channel.messages === 0) continue;
    await renderAndWrite(
      <ChannelPage channel={channel} />,
      getChannelStatsFilePath(channel.id),
    );
  }

  let written = 0;
  for (const person of Object.values(stats.byUser)) {
    // Bots are on their own page; a profile page for Slackbot is a page about
    // a canned string.
    if (person.messages === 0 || person.isBot) continue;
    await renderAndWrite(
      <ProfilePage userId={person.userId} person={person} />,
      getProfileFilePath(person.userId),
    );
    written++;
  }

  spinner.succeed(
    `Wrote the numbers: ${
      Object.values(stats.byChannel).filter((c) => c.messages > 0).length
    } channels and ${written} profiles.`,
  );
}

async function renderIndexPage() {
  // The only page that does not live in html/, so the only one whose links
  // have to reach into it.
  return renderAndWrite(<IndexPage />, INDEX_PATH, "html/");
}

/*
 * createHtmlForChannel and renderMessagesPage lived here: the channel-at-a-time
 * render, replaced by renderPages, which works a page at a time so the biggest
 * channel is not one worker's problem. Left as dead code they were a second
 * path that nothing called and nothing tested - and the compiler only noticed
 * them at all because a new prop was added to the page they rendered.
 */

async function renderAndWrite(
  page: JSX.Element,
  filePath: string,
  base: string = "",
) {
  // A page in html/ reaches the site root through "..", the front page is
  // already there. One of the two is always right and neither is a guess.
  const root = base === "" ? "../" : "";

  const html = ReactDOMServer.renderToStaticMarkup(
    <RenderContextProvider.Provider value={{ ...render, base, root }}>
      {page}
    </RenderContextProvider.Provider>,
  );
  const htmlWDoc = "<!DOCTYPE html>" + html;

  await write(filePath, htmlWDoc);
}

export async function getChannelsToCreateFilesFor(
  channels: Array<Channel>,
  newMessages: Record<string, number>,
) {
  const result: Array<Channel> = [];

  // If HTML regeneration is forced, ignore everything
  // and just return all channels
  if (FORCE_HTML_GENERATION) {
    return await getChannels();
  }

  for (const channel of channels) {
    if (channel.id) {
      // Do we have new messages?
      if (newMessages[channel.id] > 0) {
        result.push(channel);
      }

      // Did we never create a file?
      if (!fs.existsSync(getHTMLFilePath(channel.id!, 0))) {
        result.push(channel);
      }
    }
  }

  return result;
}

async function buildRenderContext(
  channels: Array<Channel>,
): Promise<RenderContext> {
  const users = await getUsers();
  const slackArchiveData = await getSlackArchiveData();
  const publishedChannels = new Set(
    channels.map((channel) => channel.id!).filter(Boolean),
  );

  render = {
    ...emptyRenderContext(),
    users,
    userNames: await getUserNames(),
    userAvatars: await getUserAvatars(),
    userStatuses: await getUserStatuses(),
    botIds: botUserIds(users),
    skippedFileOwners: skipsFiles(EXCLUDE_USER_FILES, users),
    publishedChannels,
    channels,
    slackArchiveData,
    teamMeta: indexMeta(slackArchiveData.auth?.team),
    renderedAt: new Date().toISOString(),
    me: slackArchiveData.auth?.user_id
      ? users[slackArchiveData.auth.user_id]
      : null,
  };

  // Reads every message, so it also collects the files that the links in those
  // messages need, and plans the pages.
  const { plans, ...counted } = await countEverything(channels);
  channelPlans = plans;

  return {
    ...render,
    ...counted,
    linkContext: archiveLinkContext({
      teamUrl: slackArchiveData.auth?.url,
      teamId: slackArchiveData.auth?.team_id,
      files: fileIndex,
      filesBaseUrl: FILES_BASE_URL,
      channels: publishedChannels,
    }),
  };
}

export async function createHtmlForChannels(allChannels: Array<Channel> = []) {
  const channels = publishable(allChannels);

  if (channels.length < allChannels.length) {
    console.log(
      `\n Not rendering ${allChannels.length - channels.length} channels (${[
        ...HTML_EXCLUDE_KINDS,
      ].join(", ")})`,
    );
  }

  console.log(`\n Creating HTML files for ${channels.length} channels...`);

  render = await timed("reading and counting", () =>
    buildRenderContext(channels),
  );

  await timed("numbers pages", () => renderStatsAndProfiles());
  await timed("names page", () => renderNamesPage());

  await timed("channel pages", async () => {
    // The permalink index, recorded here rather than by whoever renders the
    // page. It is derived from the plan, so it is in page order and complete
    // whether one process renders or nine do - and a worker reporting it back
    // was one more thing that could arrive out of order.
    for (const plan of channelPlans) {
      for (const chunk of plan.chunks) {
        if (chunk.oldestTs) recordPage(plan.channelId, chunk.oldestTs);
      }
    }

    const workers = defaultWorkerCount(RENDER_WORKERS);

    if (workers < 2) {
      await renderPages(
        channels,
        channelPlans,
        async (channelId, chunkIndex, chunkData) => {
          await writeChunk(HTML_DIR, channelId, chunkIndex, chunkData);
        },
      );
      return;
    }

    // The parent has just parsed every message to count them, and is about to
    // hand the rendering to processes that read only the pages they were
    // given. Holding 1.5 GB of messages nobody will look at again, while eight
    // workers allocate their own, is how this runs out of memory.
    clearMessagesCache();

    const buckets = shareOutPages(channelPlans, workers);
    const pages = channelPlans.reduce((n, plan) => n + plan.chunks.length, 0);
    console.log(`\n Rendering ${pages} chunks on ${buckets.length} cores`);

    await renderPagesInWorkers(
      render,
      channels,
      buckets,
      async (channelId, chunkIndex, chunkData) => {
        await writeChunk(HTML_DIR, channelId, chunkIndex, chunkData);
      },
    );
  });

  // The entry pages render here rather than in the workers: a worker only
  // holds its own share of a channel's chunks, and these pages need the whole
  // plan - and exactly one write, not one per worker.
  await timed("channel entry pages", async () => {
    const byId = new Map(channels.map((channel) => [channel.id!, channel]));

    for (const plan of channelPlans) {
      const channel = byId.get(plan.channelId);

      if (!channel) continue;

      await renderChannelEntry(channel, plan);
    }
  });

  await timed("front page", async () => {
    await writePageIndex();
    await writeSidebarFragment();
    await renderIndexPage();
  });

  // Copy in fonts & css
  // static/search.html is the TEMPLATE for the search page, with placeholder
  // comments where the scripts go. createSearchHTML fills it in and writes the
  // result to the archive root. Copying it here as well shipped the unfilled
  // template into html/, where it looks like a second, broken search page -
  // and it is what somebody assembling a site would reasonably pick up.
  fs.copySync(path.join(_dirname, "../static"), path.join(OUT_DIR, "html/"), {
    filter: (src) => path.basename(src) !== "search.html",
  });

  console.log(`\n ${reportTimings("Rendered")}`);
}

if (esMain(import.meta)) {
  createHtmlForChannels();
}
