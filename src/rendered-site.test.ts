import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";

import {
  FIXTURE,
  renderFixtureSite,
  type RenderedSite,
} from "./testing/fixture-archive.js";

// What the archive actually writes, from an archive on disk through the real
// command line. These used to be searches through create-html.tsx for the line
// that was supposed to do it, which pass when that line is never reached.
let site: RenderedSite;
/** Every page and every chunk of messages, by path, as markup. */
let pages: Record<string, string>;

beforeAll(() => {
  site = renderFixtureSite();
  pages = {};

  for (const entry of fs.readdirSync(site.dir, { recursive: true })) {
    const file = String(entry);
    const full = path.join(site.dir, file);

    if (file.startsWith("data")) continue;
    if (file.endsWith(".html")) pages[file] = fs.readFileSync(full, "utf8");
    if (/chunk-\d+\.json$/.test(file)) {
      pages[file] = JSON.parse(fs.readFileSync(full, "utf8")).html;
    }
  }
}, 60_000);

afterAll(() => site?.remove());

/** Every tag of a kind on every page, with the page it is on. */
function tags(pattern: RegExp): Array<{ page: string; tag: string }> {
  return Object.entries(pages).flatMap(([page, html]) =>
    [...html.matchAll(pattern)].map((match) => ({ page, tag: match[0] })),
  );
}

describe("the rendered site", () => {
  it("has the pages a reader is sent to", () => {
    expect(Object.keys(pages)).toEqual(
      expect.arrayContaining([
        "index.html",
        "search.html",
        "html/C1.html",
        "html/C1-0.html",
        "html/C1/chunk-0.json",
        "html/stats.html",
        "html/user-U1.html",
      ]),
    );
    // The oldest messages: on the last static page and in the last chunk.
    expect(pages["html/C1-1.html"]).toContain("kissa katolla");
    expect(pages["html/C1/chunk-1.json"]).toContain("kissa katolla");
  });

  it("holds nothing from a channel it was told to leave out", () => {
    const written = fs
      .readdirSync(site.dir, { recursive: true })
      .map(String)
      .filter((file) => !/^data\/(G1|D1|channels)\.json$/.test(file))
      .filter((file) => fs.statSync(path.join(site.dir, file)).isFile());

    expect(written).toContain("data/search.db");

    for (const file of written) {
      const contents = fs.readFileSync(path.join(site.dir, file));

      expect(contents.includes(FIXTURE.privateChannelText), file).toBe(false);
      expect(contents.includes(FIXTURE.directMessageText), file).toBe(false);
    }
  });

  it("links the archived copy of a file, never Slack's private address", () => {
    // url_private carries a token and works only while Slack has the file.
    for (const [page, html] of Object.entries(pages)) {
      expect(html, page).not.toContain(FIXTURE.privateFileToken);
    }
    expect(pages["html/C1-1.html"]).toContain('href="files/C1/F1.png"');
  });

  it("has the browser save an attachment that could run script, not open it", () => {
    // Attachments are served from the archive's own address. A web page or an
    // SVG opened there runs as the archive.
    const link = (file: string) =>
      new RegExp(`<a[^>]*href="files/C1/${file}"[^>]*>`).exec(
        pages["html/C1-1.html"],
      )?.[0];

    expect(link("F2.html")).toMatch(/\sdownload\b/);
    expect(link("F3.svg")).toMatch(/\sdownload\b/);
    expect(link("F1.png")).not.toMatch(/\sdownload\b/);
  });

  it("does not let a message's text become markup", () => {
    const withMessage = Object.entries(pages).filter(([, html]) =>
      html.includes("kissa katolla"),
    );

    expect(withMessage.length).toBeGreaterThan(1);
    for (const [page, html] of withMessage) {
      expect(html, page).not.toContain("<script>window.pwned");
    }
  });

  it("runs no script that is written into a page, so the CSP can forbid it", () => {
    const inline = tags(/<script(?![^>]*\bsrc=)[^>]*>/g).filter(
      // Data, which is not executed.
      ({ tag }) => !tag.includes('type="application/json"'),
    );

    expect(inline).toEqual([]);

    for (const [page, html] of Object.entries(pages)) {
      if (!page.endsWith(".html")) continue;
      const policy = /script-src([^;"]*)/.exec(html);

      expect(policy, page).not.toBeNull();
      expect(policy![1], page).not.toContain("unsafe-inline");
    }
  });

  it("loads scripts and styles from itself only", () => {
    const assets = [
      ...tags(/<script[^>]*\bsrc="([^"]*)"/g),
      ...tags(/<link[^>]*\bhref="([^"]*)"/g),
    ];

    expect(assets.length).toBeGreaterThan(0);

    for (const { page, tag } of assets) {
      const url = /(?:src|href)="([^"]*)"/.exec(tag)![1];

      expect(url, `${page}: ${tag}`).not.toMatch(/^(https?:)?\/\//);
      // And it is there: a missing script fails silently in the browser.
      expect(
        fs.existsSync(path.resolve(site.dir, path.dirname(page), url)),
        `${page}: ${url} exists`,
      ).toBe(true);
    }
  });

  it("opens new tabs without handing them the archive's window", () => {
    const blank = tags(/<a\b[^>]*target="_blank"[^>]*>/g);

    expect(blank.length).toBeGreaterThan(0);
    for (const { page, tag } of blank) {
      expect(tag, page).toMatch(/rel="[^"]*\bnoreferrer\b/);
    }
  });

  it("gives every picture an alt text, and avatars an empty one", () => {
    const images = tags(/<img\b[^>]*>/g);
    const files = images.filter(({ tag }) => tag.includes('class="file"'));
    const avatars = images.filter(({ tag }) => tag.includes('class="avatar"'));

    for (const { page, tag } of images) {
      expect(tag, page).toMatch(/\balt="/);
    }

    expect(files.length).toBeGreaterThan(0);
    for (const { page, tag } of files) expect(tag, page).toMatch(/alt="[^"]+"/);

    // The name is beside the picture; an alt would have it read out twice.
    expect(avatars.length).toBeGreaterThan(0);
    for (const { page, tag } of avatars) expect(tag, page).toContain('alt=""');
  });

  it("links to the media browser from the front page and the sidebar", () => {
    expect(pages["index.html"]).toContain('href="search.html?mode=media"');
    expect(pages["html/C1.html"]).toContain('href="../search.html?mode=media"');
  });

  it("puts something in every placeholder of the search page it needs", () => {
    // Every comment left, not only the ones that look like a placeholder.
    const left = pages["search.html"]
      .split("<!--")
      .slice(1)
      .map((rest) => rest.slice(0, rest.indexOf("-->")).trim());

    // Only what the JavaScript index would fill: this site was built without.
    expect(left.sort()).toEqual(["minisearch", "search-data"]);
  });
});

// The weeks nobody archived are estimated, and a reader can turn that on.
describe("the numbers that include an estimate", () => {
  const estimates = () => tags(/<[^>]*\bdata-speculative="[^"]+"[^>]*>/g);

  it("are on a page only together with the switch that shows them", () => {
    const withNumbers = new Set(estimates().map(({ page }) => page));
    const withSwitch = new Set(
      tags(/<[^>]*\bid="speculate"[^>]*>/g).map(({ page }) => page),
    );

    expect([...withNumbers]).toEqual(
      expect.arrayContaining(["html/stats.html", "html/user-U1.html"]),
    );
    expect([...withNumbers].sort()).toEqual([...withSwitch].sort());
  });

  it("never claim a range of exactly nothing", () => {
    // speculative.js only moves a number whose high is above its low. Equal
    // ends are a guess that sits there looking measured. A small number can
    // round to equal ends honestly, so this looks at the ones that cannot.
    const ranges = estimates()
      .map(({ page, tag }) => ({
        page,
        tag,
        low: Number(/data-low="([^"]*)"/.exec(tag)?.[1]),
        high: Number(/data-high="([^"]*)"/.exec(tag)?.[1]),
      }))
      .filter(({ low, high }) => low >= 100 || high >= 100);

    // The tiles, and the per-person bars that once froze.
    expect(ranges.some(({ tag }) => tag.includes("viz-tile"))).toBe(true);
    expect(ranges.some(({ tag }) => tag.includes("viz-bars-value"))).toBe(true);
    expect(ranges.filter(({ low, high }) => !(high > low))).toEqual([]);
  });
});
