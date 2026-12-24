import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

// publish.sh end to end: it stages, renders and checks for real. Only the
// network is a stand-in - rsync copies to a directory that plays the web root,
// ssh runs its command there - so what is asserted is what would be served.
let dir: string;
let webRoot: string;

function publish(archive: string, extra: Array<string> = []) {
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
      env: {
        ...process.env,
        PATH: `${path.join(dir, "bin")}:${process.env.PATH}`,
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

  // rsync SOURCE host:DEST, as far as this script uses it.
  standIn(
    "rsync",
    `src="\${@: -2:1}"; dest="\${@: -1}"; dest="\${dest#*:}"
echo "rsync $*" >> '${dir}/calls'
if [ -d "$src" ]; then
  (cd "$src" && tar cf - --exclude=./data/* --exclude=./html/files .) | tar xf - -C "$dest"
else
  cp "$src" "$dest"
fi`,
  );
  // ssh [options] host COMMAND
  standIn("ssh", `echo "ssh $*" >> '${dir}/calls'\nbash -c "\${@: -1}"`);
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("publish.sh", () => {
  it("puts the public channel on the web, with the text of its pictures, and nothing private", () => {
    const archive = path.join(dir, "archive");
    writeFixtureArchive(archive);
    fs.writeFileSync(
      path.join(archive, "data/ocr.jsonl"),
      '{"id":"F1","text":"kuitti ruokakaupasta"}\n',
    );
    // What an older version of this script left behind.
    fs.writeFileSync(path.join(webRoot, "data/search.js"), "old index");

    const result = publish(archive);
    expect(result.status, result.stdout + result.stderr).toBe(0);

    expect(fs.existsSync(path.join(webRoot, "html/C1.html"))).toBe(true);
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
    expect(fs.existsSync(path.join(webRoot, "html/avatars/U1.png"))).toBe(true);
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
