import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { pathToFileURL } from "url";
import type { Browser, Page } from "playwright-core";

import { launchBrowser } from "./testing/browser.js";
import {
  channelPage,
  chunkOf,
  gutter,
  hashOf,
  messages,
  openChannel,
  settle,
  topOf,
  tsAt,
} from "./testing/channel-page.js";

// channel.js in a real browser. What it does is geometry and timing - where a
// jump lands, what a scroll writes in the address bar, whether the reader is
// moved when messages arrive above them - and none of that is in its text.
// They wait for a throttle to pass, side by side, on whatever CI has free.
vi.setConfig({ testTimeout: 30_000 });

let browser: Browser;

beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);

afterAll(() => browser?.close());

/** Newest first, as the archive numbers them. 400 messages in four chunks. */
const FOUR = [
  chunkOf(300, 400),
  chunkOf(200, 300),
  chunkOf(100, 200),
  chunkOf(0, 100),
];

// Rows are taller in Lato than in what stands in for it, so everything below
// the first row moves when the font arrives after the messages.
describe("when the font arrives after the messages", () => {
  const open = async (hash?: string) => {
    let send = () => {};
    const fonts = new Promise<void>((resolve) => (send = resolve));
    const { tab } = await openChannel(browser, FOUR, { hash, fonts });
    await tab.waitForSelector(".message-gutter");
    await settle(tab);
    const height = () =>
      tab.evaluate(() => document.documentElement.scrollHeight);
    const before = await height();

    return {
      tab,
      fontArrives: async () => {
        send();
        await tab.waitForFunction(() =>
          [...document.fonts].every((font) => font.status === "loaded"),
        );
        await settle(tab);
        // Or the test would pass without anything having moved.
        expect(await height()).toBeGreaterThan(before + 20);
      },
    };
  };
  const fromBottom = (tab: Page) =>
    tab.evaluate(
      () => document.documentElement.scrollHeight - innerHeight - scrollY,
    );

  it.concurrent("still starts at the newest message", async () => {
    const { tab, fontArrives } = await open();
    await fontArrives();
    expect(Math.abs(await fromBottom(tab))).toBeLessThan(5);
    await tab.close();
  });

  it.concurrent("still shows the linked message in its place", async () => {
    const { tab, fontArrives } = await open(tsAt(350));
    const top = await topOf(tab, tsAt(350));
    await fontArrives();
    expect(Math.abs((await topOf(tab, tsAt(350)))! - top!)).toBeLessThan(5);
    expect(await hashOf(tab)).toBe(tsAt(350));
    await tab.close();
  });

  it.concurrent("does not pull back a reader who has moved on", async () => {
    const { tab, fontArrives } = await open();
    await tab.mouse.move(600, 400);
    await tab.mouse.wheel(0, -1000);
    await expect.poll(() => fromBottom(tab)).toBeGreaterThan(900);
    await fontArrives();
    expect(await fromBottom(tab)).toBeGreaterThan(900);
    await tab.close();
  });
});

describe("opening the channel without a link", () => {
  it.concurrent("starts at the newest message, at the bottom", async () => {
    const { tab, requested } = await openChannel(browser, FOUR);
    await tab.waitForSelector(".message-gutter");
    await settle(tab);

    expect(requested[0]).toBe(0);
    const { fromBottom, last } = await tab.evaluate(() => ({
      fromBottom: document.documentElement.scrollHeight - innerHeight - scrollY,
      last: [...document.querySelectorAll(".message-gutter")].pop()!.id,
    }));
    expect(Math.abs(fromBottom)).toBeLessThan(5);
    expect(last).toBe(tsAt(399));
    await tab.close();
  });

  it.concurrent(
    "starts there too when the link is to a message nobody has",
    async () => {
      const { tab, requested } = await openChannel(browser, FOUR, {
        hash: "1234567890.000100",
      });
      await tab.waitForSelector(".message-gutter");
      await settle(tab);

      expect(requested[0]).toBe(0);
      expect(
        await tab.evaluate(
          () => document.documentElement.scrollHeight - innerHeight - scrollY,
        ),
      ).toBeLessThan(5);
      await tab.close();
    },
  );
});

// channel.js scrolls to the message and then writes whatever sits at its
// reading line back into the URL. If the jump lands a message past that line
// the link silently becomes a link to the message before it.
describe("opening a link to a message", () => {
  for (const viewport of [
    { name: "desktop", width: 1280, height: 800 },
    { name: "mobile", width: 390, height: 844 },
  ]) {
    it.concurrent(
      `shows it below the header and keeps the link (${viewport.name})`,
      async () => {
        const target = tsAt(150);
        const { tab, requested } = await openChannel(browser, FOUR, {
          hash: target,
          viewport,
        });
        await tab.waitForSelector(`[id="${target}"]`);
        await settle(tab);

        // It goes straight to the chunk that holds it.
        expect(requested[0]).toBe(2);
        expect(await hashOf(tab)).toBe(target);

        const header = await tab.evaluate(
          () =>
            document.querySelector(".header")!.getBoundingClientRect().bottom,
        );
        const top = (await topOf(tab, target))!;
        expect(top).toBeGreaterThanOrEqual(header);
        expect(top).toBeLessThan(viewport.height / 2);
        await tab.close();
      },
    );
  }

  it.concurrent(
    "finds a reply drawn in an older chunk than its own time falls in",
    async () => {
      // A reply is drawn inside its parent. The walk to it loads chunks above
      // the reader, and each insertion scrolls - which must not cost the link.
      const reply = `${tsAt(350)}1`;
      const older = chunkOf(200, 300);
      older.html =
        messages(200, 250) +
        gutter(tsAt(250), "parent", gutter(reply, "the reply")) +
        messages(251, 300);
      const { tab } = await openChannel(
        browser,
        [chunkOf(300, 400), older, chunkOf(100, 200)],
        { hash: reply },
      );
      await tab.waitForSelector(`[id="${reply}"]`);
      await settle(tab);

      expect(await hashOf(tab)).toBe(reply);
      expect(await topOf(tab, reply)).toBeGreaterThan(0);
      expect(await topOf(tab, reply)).toBeLessThan(800);
      await tab.close();
    },
  );
});

describe("while older messages are on their way", () => {
  /** Chunks too short to fill the distance the page reads ahead. */
  const SHORT = [
    chunkOf(60, 80),
    chunkOf(40, 60),
    chunkOf(20, 40),
    chunkOf(0, 20),
  ];

  it.concurrent(
    "keeps asking until there is enough, without being scrolled",
    async () => {
      // The edge of a short chunk is in range from the start and stays there,
      // so nothing "comes into view" to ask for the next one.
      const { tab } = await openChannel(browser, SHORT);

      await tab.waitForFunction(
        () => document.querySelectorAll(".message-gutter").length === 80,
        undefined,
        { timeout: 5000 },
      );
      await tab.close();
    },
  );

  it.concurrent(
    "does not move what is being read, not even by a loading note",
    async () => {
      const { tab } = await openChannel(browser, SHORT, { delay: 200 });
      await tab.waitForSelector(`[id="${tsAt(79)}"]`);

      // Every frame, from the first chunk until the last one is in.
      const seen = await tab.evaluate(async (newest) => {
        const at = () =>
          Math.round(
            document.getElementById(newest)!.getBoundingClientRect().bottom,
          );
        const frame = () => new Promise(requestAnimationFrame);
        const positions = new Set<number>();
        const started = performance.now();
        await frame();

        while (
          document.querySelectorAll(".message-gutter").length < 80 &&
          performance.now() - started < 5000
        ) {
          positions.add(at());
          await frame();
        }
        await frame();
        positions.add(at());

        return {
          count: document.querySelectorAll(".message-gutter").length,
          spread: Math.max(...positions) - Math.min(...positions),
        };
      }, tsAt(79));

      expect(seen.count).toBe(80);
      expect(seen.spread).toBeLessThan(3);
      await tab.close();
    },
  );

  it.concurrent("says it is loading at the end that is", async () => {
    const { tab } = await openChannel(browser, SHORT, { delay: 1500 });
    await tab.waitForSelector(".chunk-sentinel.chunk-loading");

    expect(
      await tab.evaluate(() =>
        [...document.querySelectorAll(".chunk-sentinel")].map((el) =>
          el.classList.contains("chunk-loading"),
        ),
      ),
    ).toEqual([true, false]);
    await tab.close();
  });
});

describe("scrolling", () => {
  it.concurrent(
    "loads older and newer messages until the channel is whole, in order",
    async () => {
      const { tab, requested } = await openChannel(browser, FOUR, {
        hash: tsAt(150),
      });
      await tab.waitForSelector(".message-gutter");

      for (const edge of ["top", "bottom", "top", "bottom"]) {
        await tab.evaluate(
          (to) => scrollTo(0, to === "top" ? 0 : document.body.scrollHeight),
          edge,
        );
        await settle(tab);
      }

      const ids = await tab.evaluate(() =>
        [...document.querySelectorAll(".message-gutter")].map(({ id }) => id),
      );
      expect(ids).toEqual(Array.from({ length: 400 }, (_, i) => tsAt(i)));
      // Each once: a second copy would put a message on the page twice.
      expect([...requested].sort()).toEqual([0, 1, 2, 3]);
      await tab.close();
    },
  );

  it.concurrent(
    "leaves the reader where they were when older messages arrive above",
    async () => {
      const { tab } = await openChannel(browser, FOUR);
      await tab.waitForSelector(".message-gutter");
      await settle(tab);

      // Near enough to the top that the next older chunk is fetched, then still.
      const { moved, before, after } = await tab.evaluate(async () => {
        const all = () => [...document.querySelectorAll(".message-gutter")];
        const count = all().length;
        scrollTo(0, 1000);
        const seen = all().find((el) => el.getBoundingClientRect().top > 200)!;
        const top = seen.getBoundingClientRect().top;
        await new Promise((resolve) => setTimeout(resolve, 1000));

        return {
          moved: Math.abs(seen.getBoundingClientRect().top - top),
          before: count,
          after: all().length,
        };
      });

      expect(before).toBe(100);
      expect(after).toBeGreaterThan(before);
      expect(moved).toBeLessThan(3);
      await tab.close();
    },
  );

  it.concurrent(
    "writes the message being read into the address bar, both ways",
    async () => {
      const { tab } = await openChannel(browser, [chunkOf(0, 200)], {
        hash: tsAt(100),
      });
      await tab.waitForSelector(`[id="${tsAt(100)}"]`);
      await settle(tab);

      for (const by of [600, -900]) {
        await tab.evaluate((dy) => scrollBy(0, dy), by);
        await settle(tab);
        // The throttle can swallow the last scroll of a burst; one more settles.
        await tab.evaluate(() => scrollBy(0, 1));
        await settle(tab);

        // The one across the line just below the header, worked out here from
        // the page rather than from what the script believes.
        const reading = await tab.evaluate(() => {
          const header = document
            .querySelector(".header")!
            .getBoundingClientRect().bottom;
          const all = [...document.querySelectorAll(".message-gutter")];

          return all
            .filter((el) => {
              const { top, bottom } = el.getBoundingClientRect();
              return bottom > header && top < header + 80;
            })
            .map(({ id }) => id);
        });

        const hash = await hashOf(tab);
        expect(hash).not.toBe(tsAt(100));
        expect(reading).toContain(hash);
      }
      await tab.close();
    },
  );

  it.concurrent("goes back to the message the back button names", async () => {
    const { tab } = await openChannel(browser, FOUR, { hash: tsAt(150) });
    await tab.waitForSelector(`[id="${tsAt(150)}"]`);
    await settle(tab);

    await tab.evaluate((ts) => {
      location.hash = ts;
    }, tsAt(180));
    await settle(tab);
    expect(await hashOf(tab)).toBe(tsAt(180));

    await tab.evaluate(() => history.back());
    await settle(tab);

    expect(await hashOf(tab)).toBe(tsAt(150));
    const top = (await topOf(tab, tsAt(150)))!;
    expect(top).toBeGreaterThan(0);
    expect(top).toBeLessThan(400);
    await tab.close();
  });
});

describe("when messages cannot be loaded", () => {
  it.concurrent(
    "keeps the conversation and says so when one chunk is broken",
    async () => {
      const { tab, requested } = await openChannel(browser, FOUR, {
        broken: [1],
      });
      await tab.waitForSelector(".message-gutter");
      // All the way down and back: the edge has to leave and come into view
      // again for the page to be tempted.
      for (const y of [0, 1e6, 0, 1e6, 0]) {
        await tab.evaluate((to) => scrollTo(0, to), y);
        await settle(tab);
      }

      expect(await tab.locator(".message-gutter").count()).toBe(100);
      expect(await tab.locator(".chunk-broken").count()).toBe(1);
      expect(await tab.locator(".chunk-fallback").count()).toBe(0);
      // Asked once, not on every scroll past it.
      expect(requested.filter((i) => i === 1)).toHaveLength(1);
      await tab.close();
    },
  );

  it.concurrent("hands over the static pages when nothing loads", async () => {
    const { tab } = await openChannel(browser, FOUR, { broken: [0] });
    const link = tab.locator(".chunk-fallback a");
    await link.waitFor();

    expect(await link.getAttribute("href")).toBe("C1-0.html");
    await tab.close();
  });

  it.concurrent(
    "hands over the static pages when opened off a disk",
    async () => {
      // file:// has no fetch for the chunks.
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "slack-archive-file-"));
      const file = path.join(dir, "C1.html");
      fs.writeFileSync(file, channelPage(FOUR));

      const tab = await browser.newPage();
      await tab.goto(pathToFileURL(file).href);

      expect(await tab.locator(".chunk-fallback a").getAttribute("href")).toBe(
        "C1-0.html",
      );
      await tab.close();
      fs.rmSync(dir, { recursive: true });
    },
  );
});
