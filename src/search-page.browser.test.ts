import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser, Page } from "playwright-core";

import { launchBrowser } from "./testing/browser.js";
import {
  FIXTURE,
  renderFixtureSite,
  serve,
  type RenderedSite,
} from "./testing/fixture-archive.js";

// The search page as a reader has it: the rendered site, over HTTP, with its
// own Content-Security-Policy, its worker, and the database read in ranges.
// Every part of this had tests of its own while the whole could be broken -
// a script nobody loaded, a column the page asked for and the query did not
// return, a policy that forbade the form.
let site: RenderedSite;
let server: Awaited<ReturnType<typeof serve>>;
let browser: Browser;

beforeAll(async () => {
  site = renderFixtureSite();
  server = await serve(site.dir);
  browser = await launchBrowser();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
  site?.remove();
});

/** A tab that remembers everything that went wrong in it. */
async function open(address: string): Promise<{ tab: Page; errors: string[] }> {
  const tab = await browser.newPage();
  const errors: string[] = [];

  tab.on("pageerror", (error) => errors.push(String(error)));
  tab.on("requestfailed", (r) => errors.push(`failed: ${r.url()}`));
  tab.on("response", (r) => {
    if (r.status() >= 400) errors.push(`${r.status()}: ${r.url()}`);
  });
  await tab.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) =>
      console.log(`CSP ${event.violatedDirective} ${event.blockedURI}`),
    );
  });
  tab.on("console", (message) => {
    if (message.text().startsWith("CSP ")) errors.push(message.text());
  });
  await tab.goto(`${server.url}/${address}`);

  return { tab, errors };
}

const result = (tab: Page, text: string) =>
  tab.locator("#search li.Message", { hasText: text });

describe("searching", () => {
  it.concurrent(
    "finds a message and shows its reactions and replies",
    async () => {
      const { tab, errors } = await open("search.html?q=kissa&range=all");
      const popular = result(tab, "kissa katolla");
      await popular.waitFor();

      // Most reacted first; the standard emoji as itself, the custom one drawn.
      const pills = popular.locator(".MessageReaction");
      expect(await pills.allInnerTexts()).toEqual([
        expect.stringMatching(/^🐱\s*5$/u),
        expect.stringMatching(/^\s*2$/),
      ]);
      const drawn = await pills
        .nth(1)
        .locator("img")
        .evaluate((img: HTMLImageElement) =>
          img.decode().then(() => img.naturalWidth),
        );
      expect(drawn).toBeGreaterThan(0);
      expect(await popular.locator(".MessageMeta").innerText()).toContain(
        "2 replies",
      );

      expect(await popular.locator("mark").allInnerTexts()).toEqual(["kissa"]);

      // And nothing on one that got nothing.
      const quiet = result(tab, "kissa hiljaa");
      expect(await quiet.locator(".MessageReaction").count()).toBe(0);
      expect(await quiet.innerText()).not.toContain("repl");

      expect(errors).toEqual([]);
      expect(await tab.evaluate(() => "pwned" in window)).toBe(false);
      await tab.close();
    },
    30_000,
  );

  it.concurrent(
    "opens the message it found, in its channel",
    async () => {
      const { tab } = await open("search.html?q=kissa&range=all");
      await result(tab, "kissa hiljaa").waitFor();
      const href = await tab
        .locator("#search a", { hasText: "kissa hiljaa" })
        .getAttribute("href");

      await tab.goto(new URL(href!, tab.url()).href);
      const message = tab.locator(`[id="${FIXTURE.quiet}"]`);
      await message.waitFor();
      await tab.waitForTimeout(700);

      expect(await message.innerText()).toContain("kissa hiljaa");
      expect(new URL(tab.url()).hash).toBe(`#${FIXTURE.quiet}`);
      const top = (await message.boundingBox())!.y;
      expect(top).toBeGreaterThan(0);
      expect(top).toBeLessThan(400);
      await tab.close();
    },
    30_000,
  );

  it.concurrent(
    "finds a thread reply and opens it inside its thread",
    async () => {
      const { tab } = await open("search.html?q=eka%20vastaus&range=all");
      const reply = result(tab, "eka vastaus");
      await reply.waitFor();
      expect(await reply.locator(".ReplyBadge").count()).toBe(1);

      const href = await tab
        .locator("#search a", { hasText: "eka vastaus" })
        .getAttribute("href");
      await tab.goto(new URL(href!, tab.url()).href);
      await tab.locator(`[id="${FIXTURE.reply}"]`).waitFor();

      expect(
        await tab
          .locator(`[id="${FIXTURE.popular}"] [id="${FIXTURE.reply}"]`)
          .count(),
      ).toBe(1);
      await tab.close();
    },
    30_000,
  );

  it.concurrent(
    "looks at the last year first, and at all of it when asked",
    async () => {
      const { tab } = await open("search.html?q=kissa");
      await tab.getByText("Search all time").first().waitFor();
      expect(await result(tab, "kissa katolla").count()).toBe(0);

      await tab.getByText("Search all time").first().click();
      await result(tab, "kissa katolla").waitFor();
      await tab.close();
    },
    30_000,
  );

  it.concurrent(
    "shows the picture when searching media",
    async () => {
      const { tab, errors } = await open(
        "search.html?q=kuva&range=all&withmedia=1",
      );
      const picture = result(tab, "kissa katolla").locator(".MessageFile img");
      await picture.waitFor();

      expect(
        await picture.evaluate((img: HTMLImageElement) =>
          img.decode().then(() => img.naturalWidth),
        ),
      ).toBeGreaterThan(0);
      expect(errors).toEqual([]);
      await tab.close();
    },
    30_000,
  );
});

// The box at the top of the sidebar is a plain form, and the page's policy
// decides whether the browser may submit it. It once forbade every form, and
// pressing Enter did nothing on any page.
describe("the search box in the sidebar", () => {
  for (const page of ["index.html", "html/C1.html", "html/stats.html"]) {
    it.concurrent(
      `takes the query to the search page from ${page}`,
      async () => {
        const { tab, errors } = await open(page);
        const box = tab.locator('form[role="search"] input[name="q"]').first();
        await box.fill("kissa");
        await box.press("Enter");
        await tab.waitForURL(/\/search\.html\?q=kissa/, { timeout: 5000 });

        expect(errors).toEqual([]);
        await tab.close();
      },
      30_000,
    );
  }
});
