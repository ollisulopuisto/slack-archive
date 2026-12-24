import fs from "fs";
import path from "path";
import type { Browser, Page } from "playwright-core";

import { ROOT } from "./fixture-archive.js";

// The channel entry page around the shipped channel.js and style.css, with
// messages a test can count. The files are the real ones; only the messages
// and the server are made up, so a test can break one chunk and see.
const css = fs.readFileSync(path.join(ROOT, "static/style.css"), "utf8");
const script = fs.readFileSync(path.join(ROOT, "static/channel.js"), "utf8");

export const tsAt = (i: number) => `${1691040000 + i * 60}.000100`;

/** One message, as the renderer draws it. */
export function gutter(ts: string, label: string, inner = "") {
  return (
    `<div class="message-gutter" id="${ts}"><div></div><div>` +
    `<span class="sender">${label}</span> ` +
    `<a class="timestamp" href="#${ts}">t</a><br>` +
    `<div class="text"><div>${label}</div></div>${inner}</div></div>`
  );
}

/** Messages `from` up to, not including, `to`, oldest first. */
export function messages(from: number, to: number) {
  return Array.from({ length: to - from }, (_, i) =>
    gutter(tsAt(from + i), `message ${from + i}`),
  ).join("");
}

export interface Chunk {
  html: string;
  oldestTs: string;
  newestTs: string;
}

export function chunkOf(from: number, to: number): Chunk {
  return {
    html: messages(from, to),
    oldestTs: tsAt(from),
    newestTs: tsAt(to - 1),
  };
}

/** The page's shape as renderChannelEntry draws it. */
export function channelPage(chunks: Array<Chunk>) {
  const boundaries = {
    C1: chunks.map(({ oldestTs, newestTs }) => ({ oldestTs, newestTs })),
  };

  return `<!doctype html><html><head>
<meta name="viewport" content="width=device-width">
<style>${css}</style></head><body><div class="page">
<div class="header"><h1>general</h1>
<span class="created">Created by someone on a day</span>
<span class="created"><a href="#">Ten years of this channel</a></span>
<p class="topic">topic</p>
<div class="pagination"><details class="calendar"><summary>Jump to a month</summary></details></div>
</div>
<div class="messages-list" id="channel-messages" data-channel-id="C1" data-chunks="${chunks.length}"></div>
<script>window.ARCHIVE_CHUNKS = ${JSON.stringify(boundaries)};</script>
<script>${script}</script>
</div></body></html>`;
}

export interface OpenChannel {
  tab: Page;
  /** The chunks asked for, in order. */
  requested: Array<number>;
}

/** Open the page over HTTP. Chunk 0 is the newest; `broken` ones answer 500. */
export async function openChannel(
  browser: Browser,
  chunks: Array<Chunk>,
  options: {
    hash?: string;
    broken?: Array<number>;
    /** Milliseconds before each chunk after the first is answered. */
    delay?: number;
    viewport?: { width: number; height: number };
    /** Milliseconds before the page's fonts arrive. Without it there are none. */
    fontDelay?: number;
  } = {},
): Promise<OpenChannel> {
  const tab = await browser.newPage({
    viewport: options.viewport ?? { width: 1280, height: 800 },
  });
  const requested: Array<number> = [];

  await tab.route("http://archive.test/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const chunk = /^\/C1\/chunk-(\d+)\.json$/.exec(pathname);

    if (chunk) {
      const i = Number(chunk[1]);
      requested.push(i);
      if (options.delay && requested.length > 1) {
        await new Promise((resolve) => setTimeout(resolve, options.delay));
      }

      return options.broken?.includes(i) || !chunks[i]
        ? route.fulfill({ status: 500, body: "broken" })
        : route.fulfill({
            contentType: "application/json",
            body: JSON.stringify({ html: chunks[i].html }),
          });
    }

    if (options.fontDelay && /^\/fonts\/[\w-]+\.ttf$/.test(pathname)) {
      await new Promise((resolve) => setTimeout(resolve, options.fontDelay));
      return route.fulfill({
        contentType: "font/ttf",
        body: fs.readFileSync(path.join(ROOT, "static", pathname)),
      });
    }

    return pathname === "/C1.html"
      ? route.fulfill({ contentType: "text/html", body: channelPage(chunks) })
      : route.fulfill({ status: 404, body: "" });
  });

  await tab.goto(
    `http://archive.test/C1.html${options.hash ? `#${options.hash}` : ""}`,
    // The load event waits for the fonts, and the page does not.
    { waitUntil: options.fontDelay ? "commit" : "load" },
  );

  return { tab, requested };
}

/** Past the scroll handler's 300 ms throttle, so a rewrite would be seen. */
export const settle = (tab: Page) => tab.waitForTimeout(700);

export const hashOf = (tab: Page) => tab.evaluate(() => location.hash.slice(1));

/** Where a message is on screen, or null when it is not in the page. */
export const topOf = (tab: Page, ts: string) =>
  tab.evaluate(
    (id) => document.getElementById(id)?.getBoundingClientRect().top ?? null,
    ts,
  );
