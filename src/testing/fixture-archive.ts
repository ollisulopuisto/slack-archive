import { spawnSync } from "child_process";
import fs from "fs";
import http from "http";
import type { AddressInfo } from "net";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

export const ROOT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

const HOUR = 3600;
const START = 1700000000;
const ts = (hours: number) => `${START + hours * HOUR}.000100`;

/** The messages the tests go looking for. */
export const FIXTURE = {
  /** Two reactions, two replies, a picture, and markup in its text. */
  popular: ts(10),
  reply: ts(10.5),
  /** Nobody reacted to it and nobody answered. */
  quiet: ts(12),
  privateFileToken: "xoxe-PRIVATE-FILE-TOKEN",
  privateChannelText: "yksityiskanavan-salaisuus",
  directMessageText: "yksityisviestin-salaisuus",
  /** Somebody who is only ever in the direct message. */
  onlyInDirectMessages: { id: "U0ONLYDM", name: "vain-yksityisviesteissa" },
};

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/**
 * A small archive as a run against Slack leaves it on disk: one public
 * channel, one private, one direct message, and a silence of two months in the
 * middle so the pages have something to estimate.
 */
export function writeFixtureArchive(archive: string) {
  const write = (file: string, contents: unknown) => {
    const target = path.join(archive, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(
      target,
      Buffer.isBuffer(contents) ? contents : JSON.stringify(contents),
    );
  };
  const message = (hours: number, text: string, more = {}) => ({
    type: "message",
    ts: ts(hours),
    user: hours % 2 ? "U1" : "U2",
    text,
    ...more,
  });

  // Three years, a post every other day, and two months missing in the second.
  // An estimate's range is how much the years disagree about a month, so one
  // year would have none; and over a thousand messages is more than one chunk.
  const days = Array.from({ length: 548 }, (_, i) => i * 2).filter(
    (day) => day < 500 || day > 560,
  );
  const messages = days.flatMap((day) =>
    Array.from(
      { length: day === 0 ? 24 : 1 + ((day * 7) % 11) / 2 },
      (_, hour) => message(day * 24 + hour, `viesti ${day}.${hour}`),
    ),
  );

  Object.assign(messages[10], {
    text: "kissa katolla </script><script>window.pwned = 1</script>",
    reactions: [
      { name: "party", count: 2, users: ["U1", "U2"] },
      { name: "cat", count: 5, users: ["U1"] },
    ],
    replies: [
      message(10.5, "eka vastaus", { thread_ts: ts(10) }),
      message(10.6, "toka vastaus", { thread_ts: ts(10) }),
    ],
    files: [
      {
        id: "F1",
        name: "kuva.png",
        title: "kuva",
        filetype: "png",
        mimetype: "image/png",
        url_private: `https://files.slack.com/files-pri/T/kuva.png?t=${FIXTURE.privateFileToken}`,
      },
      {
        id: "F2",
        name: "sivu.html",
        filetype: "html",
        mimetype: "text/html",
        url_private: "https://files.slack.com/files-pri/T/sivu.html",
      },
      {
        id: "F3",
        name: "piirros.svg",
        filetype: "svg",
        mimetype: "image/svg+xml",
        url_private: "https://files.slack.com/files-pri/T/piirros.svg",
      },
    ],
  });
  Object.assign(messages[12], {
    text: "kissa hiljaa <https://example.com/juttu|linkki>",
  });

  write("data/channels.json", [
    {
      id: "C1",
      name: "general",
      is_channel: true,
      created: START,
      creator: "U1",
      topic: { value: "aihe" },
      purpose: { value: "tarkoitus" },
    },
    { id: "G1", name: "salainen", is_private: true },
    { id: "D1", is_im: true, user: "U2" },
  ]);
  write("data/users.json", {
    U1: {
      id: "U1",
      name: "alice",
      profile: {
        display_name: "alice",
        image_512: "https://avatars.slack-edge.com/2021-10-04/1_512.png",
      },
    },
    [FIXTURE.onlyInDirectMessages.id]: {
      id: FIXTURE.onlyInDirectMessages.id,
      name: FIXTURE.onlyInDirectMessages.name,
      profile: {
        display_name: FIXTURE.onlyInDirectMessages.name,
        image_512: "https://avatars.slack-edge.com/2021-10-04/3_512.png",
      },
    },
    U2: { id: "U2", name: "bob", profile: { display_name: "bob" } },
  });
  write("data/emojis.json", { party: "https://example.com/party.png" });
  write("data/slack-archive.json", {
    channels: {},
    auth: { team: "Testi", url: "https://testi.slack.com/" },
  });
  // Newest first, which is the order an archive keeps.
  write("data/C1.json", messages.reverse());
  write("data/G1.json", [message(1, FIXTURE.privateChannelText)]);
  write("data/D1.json", [
    message(1, FIXTURE.directMessageText, {
      user: FIXTURE.onlyInDirectMessages.id,
    }),
  ]);
  write("html/emojis/party.png", PNG);
  write("html/files/C1/F1.png", PNG);
  write(
    "html/files/C1/F3.svg",
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>',
    ),
  );
  write("html/avatars/U1.png", PNG);
  write(`html/avatars/${FIXTURE.onlyInDirectMessages.id}.png`, PNG);
  write(
    `html/avatars/history/${FIXTURE.onlyInDirectMessages.id}/2021-10-04.png`,
    PNG,
  );
}

export interface RenderedSite {
  /** The slack-archive directory: index.html, search.html, html/, data/. */
  dir: string;
  remove: () => void;
}

/** Render the fixture with the real command line, as publish.sh does. */
export function renderFixtureSite(): RenderedSite {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "slack-archive-site-"));
  const dir = path.join(work, "slack-archive");

  writeFixtureArchive(dir);

  const result = spawnSync(
    process.execPath,
    [
      path.join(ROOT, "bin/slack-archive.js"),
      "--no-slack-connect",
      "--no-backup",
      "--automatic",
      "--force-html-generation",
      "--html-exclude-kinds",
      "im,mpim,private",
      "--search-exclude-kinds",
      "im,mpim,private",
      "--search-index",
      "db",
      "--timezone",
      "UTC",
    ],
    { cwd: work, encoding: "utf8" },
  );

  if (result.status !== 0) {
    throw new Error(
      `the fixture did not render:\n${result.stdout}\n${result.stderr}`,
    );
  }

  return {
    dir,
    remove: () => fs.rmSync(work, { recursive: true, force: true }),
  };
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".json": "application/json",
  ".css": "text/css",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
};

/** Serve a directory with byte ranges, which the search page cannot do without. */
export async function serve(
  dir: string,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((request, response) => {
    const { pathname } = new URL(request.url || "/", "http://localhost");
    const file = path.join(dir, decodeURIComponent(pathname));

    if (
      !file.startsWith(dir) ||
      !fs.existsSync(file) ||
      fs.statSync(file).isDirectory()
    ) {
      response.writeHead(404).end();
      return;
    }

    const body = fs.readFileSync(file);
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range || "");

    response.setHeader("Accept-Ranges", "bytes");
    response.setHeader(
      "Content-Type",
      TYPES[path.extname(file)] || "application/octet-stream",
    );

    if (range) {
      const from = Number(range[1]);
      const to = Math.min(Number(range[2] || body.length), body.length - 1);
      const part = body.subarray(from, to + 1);

      response.writeHead(206, {
        "Content-Range": `bytes ${from}-${to}/${body.length}`,
        "Content-Length": part.length,
      });
      response.end(request.method === "HEAD" ? undefined : part);
      return;
    }

    response.writeHead(200, { "Content-Length": body.length });
    response.end(request.method === "HEAD" ? undefined : body);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
