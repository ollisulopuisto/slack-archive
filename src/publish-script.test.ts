import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";

import { openSearchDatabase } from "./search-db.js";
import {
  FIXTURE,
  ROOT,
  writeFixtureArchive,
} from "./testing/fixture-archive.js";

// publish.sh end to end: it stages, renders, checks and uploads for real, with
// the real rsync. Only ssh is a stand-in, which runs its command on this
// machine, so what is asserted is what would be served.
const GATE = path.join(ROOT, "scripts/publish-gate.sh");

let dir: string;
let webRoot: string;

/** The far side: a host that runs what it is told, or one with the gate. */
type Host = "open" | "gated" | "drops the database";

function publish(
  archive: string,
  extra: Array<string> = [],
  host: Host = "open",
) {
  return spawnSync(
    "bash",
    [
      path.join(ROOT, "scripts/publish.sh"),
      ...["--archive", archive, "--work", path.join(dir, "work")],
      ...["--site", `web@example.invalid:${webRoot}`, "--timezone", "UTC"],
      ...["--node", process.execPath, "--repo", path.join(dir, "repo")],
      ...extra,
    ],
    {
      encoding: "utf8",
      timeout: 50_000,
      env: {
        ...process.env,
        PATH: `${path.join(dir, "bin")}:${process.env.PATH}`,
        HOST_KIND: host,
      },
    },
  );
}

function standIn(name: string, body: string) {
  const file = path.join(dir, "bin", name);
  fs.writeFileSync(file, `#!/bin/bash\n${body}\n`);
  fs.chmodSync(file, 0o755);
}

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "slack-archive-publish-"));
  webRoot = path.join(dir, "www");
  fs.mkdirSync(path.join(webRoot, "data"), { recursive: true });
  fs.mkdirSync(path.join(dir, "bin"));
  // As in the image: compiled code and no compiler. With one, publish.sh would
  // rewrite lib/ while other test files are reading it.
  fs.mkdirSync(path.join(dir, "repo"));
  for (const part of ["bin", "lib", "scripts"]) {
    fs.symlinkSync(path.join(ROOT, part), path.join(dir, "repo", part));
  }

  // ssh [options] host COMMAND, as sshd would run it: the words joined and
  // given to a shell, or to the key's forced command.
  standIn(
    "ssh",
    `while [[ "$1" == -* ]]; do case "$1" in -[oipl]) shift 2;; *) shift;; esac; done
shift
echo "$*" >> '${dir}/calls'
case "$HOST_KIND $*" in
  gated*) SSH_ORIGINAL_COMMAND="$*" exec sh '${GATE}' '${webRoot}' ;;
  drops*/data/) head -c 3000 | sh -c "$*" ;;
  *) exec sh -c "$*" ;;
esac`,
  );
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

// A developer's machine may have no rsync. CI does, and must not skip this.
const hasRsync = spawnSync("rsync", ["--version"]).status === 0;

describe.skipIf(!hasRsync && !process.env.CI)("publish.sh", () => {
  it.each<Host>(["open", "gated"])(
    "puts the public channel on the web, with the text of its pictures, and nothing private (%s host)",
    (host) => {
      fs.rmSync(webRoot, { recursive: true });
      fs.mkdirSync(path.join(webRoot, "data"), { recursive: true });
      const archive = path.join(dir, "archive");
      writeFixtureArchive(archive);
      fs.writeFileSync(
        path.join(archive, "data/ocr.jsonl"),
        '{"id":"F1","text":"kuitti ruokakaupasta"}\n',
      );
      // What an older version of this script left behind.
      fs.writeFileSync(path.join(webRoot, "data/search.js"), "old index");

      // And what is no longer in the archive.
      fs.mkdirSync(path.join(webRoot, "html"));
      fs.writeFileSync(path.join(webRoot, "html/C9.html"), "deleted channel");

      const result = publish(archive, [], host);
      expect(result.status, result.stdout + result.stderr).toBe(0);

      expect(fs.existsSync(path.join(webRoot, "html/C1.html"))).toBe(true);
      expect(fs.existsSync(path.join(webRoot, "html/C9.html"))).toBe(false);
      expect(fs.readdirSync(path.join(webRoot, "data"))).toEqual(["search.db"]);

      // The index is built from the staged copy, so a reading that is not staged
      // is one the website never has.
      const db = openSearchDatabase(path.join(webRoot, "data/search.db"));
      const found = db.all(
        "select timestamp from messages_fts where messages_fts match 'kuitti'",
      );
      db.close();
      expect(found).toEqual([{ timestamp: FIXTURE.popular }]);

      for (const entry of fs.readdirSync(webRoot, { recursive: true })) {
        const file = path.join(webRoot, String(entry));
        if (!fs.statSync(file).isFile()) continue;
        const contents = fs.readFileSync(file);

        expect(contents.includes(FIXTURE.privateChannelText), file).toBe(false);
        expect(contents.includes(FIXTURE.directMessageText), file).toBe(false);

        // Nor that somebody exists whom only a direct message knows about: not
        // their name in the search page's directory, not their picture.
        const { id, name } = FIXTURE.onlyInDirectMessages;
        expect(contents.includes(name), file).toBe(false);
        expect(file).not.toContain(id);
      }
      expect(fs.existsSync(path.join(webRoot, "html/avatars/U1.png"))).toBe(
        true,
      );
    },
    60_000,
  );

  it("leaves yesterday's search database in place when the upload drops halfway", () => {
    // --partial kept the half that arrived under the file's own name, and the
    // site served it: a search page that opens and fails on every query.
    const archive = path.join(dir, "dropped");
    writeFixtureArchive(archive);
    const served = path.join(webRoot, "data/search.db");
    fs.writeFileSync(served, "yesterday's");

    const result = publish(archive, [], "drops the database");

    expect(result.status).not.toBe(0);
    expect(fs.readFileSync(served, "utf8")).toBe("yesterday's");
  }, 60_000);

  it("publishes an archive whose pictures have not been read", () => {
    const archive = path.join(dir, "unread");
    writeFixtureArchive(archive);

    const result = publish(archive, ["--dry-run"]);

    expect(result.status, result.stdout + result.stderr).toBe(0);
  }, 60_000);

  it("uploads nothing when the render fails", () => {
    const archive = path.join(dir, "damaged");
    writeFixtureArchive(archive);
    fs.writeFileSync(path.join(archive, "data/C1.json"), "[{ not json");
    fs.writeFileSync(path.join(dir, "calls"), "");

    const result = publish(archive);

    expect(result.status).not.toBe(0);
    expect(fs.readFileSync(path.join(dir, "calls"), "utf8")).toBe("");
  }, 60_000);
});

describe("publish-gate.sh", () => {
  const RECEIVE = "rsync --server -tre.iLsfxCIvu";
  let site: string;

  beforeEach(() => {
    site = path.join(dir, "gated-site");
    fs.rmSync(site, { recursive: true, force: true });
    for (const file of ["index.html", "html/C1.html", "data/search.db"]) {
      fs.mkdirSync(path.dirname(path.join(site, file)), { recursive: true });
      fs.writeFileSync(path.join(site, file), "x");
    }
  });

  function gate(request: string | undefined, root = site) {
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (request !== undefined) env.SSH_ORIGINAL_COMMAND = request;

    return spawnSync("sh", [GATE, root], { encoding: "utf8", env, input: "" });
  }

  it.each([
    ["a login", () => undefined],
    ["a command", () => `touch ${dir}/escaped`],
    ["a shell", () => "sh -s"],
    ["more after a request", () => `sh -s -- '${site}' finish; id`],
    ["more on another line", () => `sh -s -- '${site}' finish\nid`],
    ["a request for another directory", () => `sh -s -- '${dir}' finish`],
    ["an operation it has not got", () => `sh -s -- '${site}' remove`],
    ["reading files", () => `rsync --server --sender -tre.iLs . ${site}/`],
    ["reading, said later", () => `${RECEIVE} --sender . ${site}/`],
    [
      "links, which may lead anywhere",
      () => `rsync --server -ltre.iLs . ${site}/`,
    ],
    ["arguments over the wire", () => `rsync --server -tsre.iLs . ${site}/`],
    ["another directory", () => `${RECEIVE} . ${dir}/`],
    ["the way out", () => `${RECEIVE} . ${site}/../`],
    ["a second directory", () => `${RECEIVE} . ${site}/ ${dir}/`],
    ["a log file", () => `${RECEIVE} --log-file=${dir}/escaped . ${site}/`],
    [
      "a log file, spaced",
      () => `${RECEIVE} --log-file ${dir}/escaped . ${site}/`,
    ],
    ["a temporary directory", () => `${RECEIVE} --temp-dir ${dir} . ${site}/`],
    [
      "a partial directory elsewhere",
      () => `${RECEIVE} --partial-dir ${dir} . ${site}/`,
    ],
    ["options with something else in them", () => `${RECEIVE};id . ${site}/`],
    ["a daemon", () => "rsync --daemon"],
    [
      "a command inside an upload",
      () => `${RECEIVE} . ${site}/$(touch\t${dir}/escaped)`,
    ],
  ])("refuses %s", (_what, request) => {
    const result = gate(request());

    expect(result.status, result.stdout + result.stderr).toBe(126);
    expect(result.stdout).toBe("");
    expect(fs.existsSync(path.join(dir, "escaped"))).toBe(false);
  });

  it.each([
    "/",
    "relative/path",
    "/var/www/../../etc",
    "/var/www/a b",
    "/no/such",
  ])("refuses to guard %s", (root) => {
    expect(gate(`sh -s -- '${root}' check`, root).status).toBe(126);
  });

  it("does not follow a link out of the web root", () => {
    fs.rmSync(path.join(site, "data"), { recursive: true });
    fs.symlinkSync(dir, path.join(site, "data"));

    expect(gate(`${RECEIVE} . ${site}/data/`).status).toBe(126);
  });

  it("says the web root is right when it is", () => {
    const result = gate(`sh -s -- '${site}' check`);

    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toContain("data/: search.db only");
  });

  it.each([
    ["a message file", "data/C1.json"],
    ["a hidden file", "data/.env"],
    ["a direct message's page", "html/D1.html"],
    ["a private channel's older pages", "html/G1-0.html"],
    ["a private channel's chunks", "html/G1/chunk-0.json"],
    ["a private channel's numbers", "html/channel-G1.html"],
  ])("finds %s in the web root", (_what, file) => {
    fs.mkdirSync(path.dirname(path.join(site, file)), { recursive: true });
    fs.writeFileSync(path.join(site, file), "x");

    const result = gate(`sh -s -- '${site}' check`);

    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/WEB ROOT HOLDS/);
  });

  it.each(["index.html", "html", "data/search.db"])(
    "does not call a web root without %s right",
    (missing) => {
      // An ls that fails finds nothing wrong either.
      fs.rmSync(path.join(site, missing), { recursive: true });

      const result = gate(`sh -s -- '${site}' check`);

      expect(result.status).toBe(1);
      expect(result.stdout).toContain(`HAS NO ${missing}`);
    },
  );
});
