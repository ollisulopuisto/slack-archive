import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = fs.readFileSync(
  path.join(here, "../scripts/nas-archive.sh"),
  "utf8",
);

describe("nas-archive.sh in this repository", () => {
  it("does not name a host, a volume, or a workspace", () => {
    // The committed copy used to be one machine's deploy: a public IP, the
    // SMB path, the VPS user, the workspace. Anyone who can read the repo
    // could read that. Configuration belongs in a file that is not the script.
    expect(script).not.toContain("/volume2");
    expect(script).not.toContain("ubuntu@");
    expect(script).not.toContain("morttinen");
    expect(script).not.toContain("mörttinen");
    expect(script).not.toContain("79.76");
  });
});

// The whole script, start to finish, against stand-ins for docker, rsync and
// curl that record how they were called.
describe("a run of nas-archive.sh", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "slack-archive-run-"));
    const archive = path.join(dir, "work/slack-archive");

    for (const sub of ["bin", "tokens", "publish", "logs"]) {
      fs.mkdirSync(path.join(dir, sub));
    }
    fs.mkdirSync(path.join(archive, "data"), { recursive: true });
    fs.mkdirSync(path.join(archive, "html/files"), { recursive: true });
    for (const file of [
      "tokens/work",
      "key",
      "publish/publish-key",
      "publish/known_hosts",
      "work/slack-archive/data/search.db",
      "work/slack-archive/data/search.js",
      "work/slack-archive/data/channels.json",
    ]) {
      fs.writeFileSync(path.join(dir, file), "x");
    }
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  function standIn(name: string, body = "") {
    const file = path.join(dir, "bin", name);
    fs.writeFileSync(
      file,
      `#!/bin/sh\necho "${name} $*" >> '${dir}/calls'\n${body}\n`,
    );
    fs.chmodSync(file, 0o755);
  }

  function runScript(
    options: {
      archiveExit?: number;
      log?: string;
      ping?: string;
      /** A piece of the command that is to fail. */
      failing?: string;
    } = {},
  ) {
    const key = path.join(dir, "key");
    const conf = path.join(dir, "nas.conf");
    fs.writeFileSync(
      conf,
      `ROOT="${dir}"
IMAGE="example.invalid/slack-archive:1"
RUN_AS="1000:1000"
TIMEZONE="Europe/Helsinki"
TOKEN_DIR="${dir}/tokens"
HEARTBEAT_URL_FILE="${dir}/none"
PING_URL_FILE="${dir}/ping-url"
SYNC_KEY="${key}"
SYNC_HOST="bot@example.invalid"
MEDIA_KEY="${key}"
MEDIA_DEST="box@example.invalid:./"
PUBLISH_DIR="${dir}/publish"
SITE="web@example.invalid:/var/www"
OCR_HOST="ocr@example.invalid"
OCR_KEY="${key}"
`,
    );
    if (options.log)
      fs.writeFileSync(path.join(dir, "logs/work.log"), options.log);
    if (options.ping)
      fs.writeFileSync(path.join(dir, "ping-url"), `${options.ping}\n`);
    const fail = options.failing
      ? `case "$*" in *'${options.failing}'*) exit 9;; esac`
      : "";
    standIn("curl", fail);
    standIn("rsync", fail);
    standIn(
      "docker",
      `${fail}\ncase "$*" in *bin/slack-archive.js*) exit ${options.archiveExit ?? 0};; esac`,
    );

    const result = spawnSync(
      "sh",
      [path.join(here, "../scripts/nas-archive.sh"), "work"],
      {
        encoding: "utf8",
        env: {
          PATH: `${dir}/bin:/usr/bin:/bin`,
          NAS_ARCHIVE_CONF: conf,
          DOCKER: `${dir}/bin/docker`,
        },
      },
    );

    return {
      status: result.status,
      calls: fs
        .readFileSync(path.join(dir, "calls"), "utf8")
        .split("\n")
        .filter(Boolean),
      log: fs.readFileSync(path.join(dir, "logs/work.log"), "utf8"),
    };
  }

  const position = (calls: Array<string>, ...parts: Array<string>) =>
    calls.findIndex((call) => parts.every((part) => call.includes(part)));

  it("fetches readings, archives, syncs, and publishes, in that order", () => {
    const { status, calls, log } = runScript();
    const order = [
      position(calls, "docker pull"),
      position(calls, "rsync", "ocr@example.invalid", "ocr.jsonl"),
      position(calls, "docker run", "bin/slack-archive.js"),
      position(calls, "rsync", "search.db", "bot@example.invalid:"),
      position(calls, "rsync", "html/files/", "box@example.invalid:./"),
      position(calls, "rsync", "--files-from=", "ocr@example.invalid"),
      position(calls, "docker run", "scripts/publish.sh"),
    ];

    expect(status).toBe(0);
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(log).toContain("PUBLISH OK");
  });

  it("hands the token over as a read-only file from outside the archive", () => {
    // The archive tree is often on a share. The token used to live in it.
    const { calls } = runScript();
    const archive = calls[position(calls, "bin/slack-archive.js")];

    expect(archive).toContain(
      `-v ${dir}/tokens/work:/run/secrets/slack-token:ro`,
    );
    expect(archive).toContain("SLACK_TOKEN_FILE=/run/secrets/slack-token");
  });

  it("keeps direct messages out of both indexes, and private channels off the site", () => {
    const { calls } = runScript();

    expect(calls[position(calls, "bin/slack-archive.js")]).toContain(
      "--search-exclude-kinds im,mpim",
    );
    // publish.sh leaves out private channels unless told otherwise, and mounts
    // the archive where it cannot write to it.
    const publish = calls[position(calls, "scripts/publish.sh")];
    expect(publish).not.toContain("--exclude-kinds");
    expect(publish).toContain(`${dir}/work/slack-archive:/archive:ro`);
  });

  it("uploads pictures readable, whatever the umask it was started with", () => {
    // Started from cron the same rsync left every new file at 0000, which is a
    // 404 on the public proxy.
    const { calls } = runScript();

    expect(calls[position(calls, "box@example.invalid:./")]).toMatch(
      /--chmod=\S*F\S*a\+r/,
    );
  });

  it("publishes nothing when the archive run fails, and says so", () => {
    const { status, calls, log } = runScript({ archiveExit: 7 });

    expect(status).toBe(7);
    expect(log).toContain("FAIL: exit 7");
    expect(position(calls, "scripts/publish.sh")).toBe(-1);
    expect(position(calls, "bot@example.invalid")).toBe(-1);
  });

  describe("telling somebody how it went", () => {
    const ping = "https://ping.example.invalid/abc";
    // Nothing else in these runs calls curl.
    const pings = (calls: Array<string>) =>
      calls.filter((call) => call.startsWith("curl "));

    it("pings once, after everything, on a good night", () => {
      const { status, calls, log } = runScript({ ping });

      expect(status).toBe(0);
      expect(pings(calls)).toHaveLength(1);
      expect(pings(calls)[0]).toMatch(/abc$/);
      expect(position(calls, ping)).toBeGreaterThan(
        position(calls, "scripts/publish.sh"),
      );
      expect(log).toContain("PING OK");
    });

    it.each([
      ["bot@example.invalid:", "index sync"],
      ["box@example.invalid:./", "media sync"],
      ["--files-from=", "OCR inputs"],
      ["scripts/publish.sh", "publish"],
    ])("goes on when %s fails, and reports it", (failing, name) => {
      const { status, calls, log } = runScript({ ping, failing });

      expect(status).toBe(0);
      expect(position(calls, "scripts/publish.sh")).toBeGreaterThan(-1);
      expect(log).toContain(`PING WITHHELD: ${name}`);
      expect(pings(calls)).toHaveLength(1);
      expect(pings(calls)[0]).toContain(`failed: ${name} ${ping}/fail`);
    });

    it("reports an archive run that failed", () => {
      const { calls } = runScript({ ping, archiveExit: 7 });

      expect(pings(calls)).toHaveLength(1);
      expect(pings(calls)[0]).toContain(`exit 7 ${ping}/fail`);
    });

    it("counts a key that has gone missing as a failure", () => {
      fs.rmSync(path.join(dir, "publish/publish-key"));
      const { calls, log } = runScript({ ping });

      expect(log).toContain("PUBLISH SKIP");
      expect(pings(calls)[0]).toContain("failed: publish");
    });

    it("stays silent where the address has no place for /fail", () => {
      const { calls } = runScript({ ping: `${ping}?key=1`, archiveExit: 7 });

      expect(pings(calls)).toHaveLength(0);
    });

    it("says so when a good night could not be reported", () => {
      const { status, log } = runScript({ ping, failing: ping });

      expect(status).toBe(0);
      expect(log).toContain("PING FAIL");
    });

    it("runs without an address, and says that nobody is told", () => {
      const { status, calls, log } = runScript();

      expect(status).toBe(0);
      expect(log).toContain("PING SKIP");
      expect(position(calls, "curl")).toBe(-1);
    });
  });

  it("trims the log on a failed run too", () => {
    // It used to be trimmed only after a success, and grew without bound
    // through a week of failures.
    const old = "old line\n".repeat(9000);

    for (const archiveExit of [0, 7]) {
      const { log } = runScript({ archiveExit, log: old });
      expect(log.trimEnd().split("\n")).toHaveLength(5000);
    }
  });
});

// The OCR steps are shell, and what matters about them is what they DO to the
// files on this machine, so these run the real functions. rsync and docker are
// replaced by stand-ins that copy a fixture or record how they were called.
describe("the OCR steps of nas-archive.sh", () => {
  /** One function's text out of the script, from its name to its closing brace. */
  function fn(name: string) {
    const start = script.indexOf(`${name}() {`);
    const end = script.indexOf("\n}\n", start) + 3;

    expect(start, `${name} is in the script`).toBeGreaterThan(-1);

    return script.slice(start, end);
  }

  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "slack-archive-nas-"));
    fs.mkdirSync(path.join(dir, "archive", "data"), { recursive: true });
    fs.mkdirSync(path.join(dir, "logs"));
    fs.writeFileSync(path.join(dir, "key"), "not a key");
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Run steps under stand-ins; returns the log and what rsync was called with. */
  function run(steps: string, env: Record<string, string> = {}, standIns = "") {
    const config = {
      OCR_HOST: "ocr@example.invalid",
      OCR_KEY: path.join(dir, "key"),
      OCR_DIR: "ocr-dir",
      OCR_PORT: "22",
      OCR_KNOWN_HOSTS: "",
      ...env,
    };
    const assignments = Object.entries(config)
      .map(([name, value]) => `${name}='${value}'`)
      .join("\n");

    const harness = `
set -eu
ARCHIVE='${path.join(dir, "archive")}'
ROOT='${dir}'
WORKSPACE=w
LOG='${path.join(dir, "log")}'
RUN_AS=1000:1000
GROUP_ADD_ARGS=""
IMAGE=image
: > "$LOG"
log() { echo "$*" >> "$LOG"; }
${assignments}
${standIns}
${fn("ocr_configured")}
${fn("fetch_ocr")}
${fn("push_ocr_inputs")}
${steps}
`;

    execFileSync("sh", ["-c", harness], { encoding: "utf8" });

    const read = (file: string) =>
      fs.existsSync(path.join(dir, file))
        ? fs.readFileSync(path.join(dir, file), "utf8")
        : "";

    return { log: read("log"), calls: read("rsync-calls") };
  }

  // rsync that "downloads" REMOTE (a file in the temp directory) to its last
  // argument, or fails the way rsync does when the source is missing.
  const downloading = `
rsync() {
  echo "$*" >> '${"${dir}"}/rsync-calls'
  for last; do :; done
  [ -f "$REMOTE" ] || return 23
  cp "$REMOTE" "$last"
}`;

  function fetchWith(remote: string | null, local: string | null) {
    const ocr = path.join(dir, "archive", "data", "ocr.jsonl");
    const remotePath = path.join(dir, "remote.jsonl");

    if (remote !== null) fs.writeFileSync(remotePath, remote);
    if (local !== null) fs.writeFileSync(ocr, local);

    const result = run(
      "fetch_ocr",
      {},
      `REMOTE='${remotePath}'\n${downloading.replace("${dir}", dir)}`,
    );

    return {
      ...result,
      ocr: fs.existsSync(ocr) ? fs.readFileSync(ocr, "utf8") : null,
      leftover: fs.existsSync(`${ocr}.fetched`),
    };
  }

  const lines = (n: number) =>
    Array.from({ length: n }, (_, i) => `{"id":"F${i}","text":"t"}\n`).join("");

  it("fetches the readings when this machine has none", () => {
    const result = fetchWith(lines(3), null);

    expect(result.ocr).toBe(lines(3));
    expect(result.log).toContain("OCR FETCH OK: 3 readings");
    expect(result.leftover).toBe(false);
  });

  it("replaces the readings with a longer set from the OCR machine", () => {
    const result = fetchWith(lines(5), lines(2));

    expect(result.ocr).toBe(lines(5));
  });

  it("keeps its own readings when the OCR machine has fewer", () => {
    // Hours of work are in that file. A restored backup or an empty disk on
    // the other machine must not be allowed to replace it.
    const result = fetchWith(lines(2), lines(5));

    expect(result.ocr).toBe(lines(5));
    expect(result.log).toContain("OCR FETCH KEPT");
    expect(result.leftover).toBe(false);
  });

  it("carries on when nothing has been read yet", () => {
    // rsync exits 23 for a source that is not there. The archive run goes on
    // with whatever it has - the step must not stop it.
    const result = fetchWith(null, lines(4));

    expect(result.ocr).toBe(lines(4));
    expect(result.log).toContain("OCR FETCH SKIP: exit 23");
  });

  it("does nothing, and says nothing, when no OCR machine is configured", () => {
    const result = run("fetch_ocr\npush_ocr_inputs", { OCR_HOST: "" });

    expect(result.log).toBe("");
    expect(result.calls).toBe("");
  });

  it("says so when the key is missing, and does not call rsync", () => {
    const result = run(
      "fetch_ocr\npush_ocr_inputs",
      { OCR_KEY: path.join(dir, "no-such-key") },
      downloading.replace("${dir}", dir),
    );

    expect(result.log).toContain("OCR FETCH SKIP: no key");
    expect(result.log).toContain("OCR PUSH SKIP: no key");
    expect(result.calls).toBe("");
  });

  describe("sending the files reading needs", () => {
    // docker stand-in: prints the list the image would print.
    const listing = (names: Array<string>) => `
DOCKER='${"${dir}"}/fake-docker'
cat > "$DOCKER" <<'LIST'
#!/bin/sh
printf '%s\\n' ${names.map((name) => `'${name}'`).join(" ")}
LIST
chmod +x "$DOCKER"
rsync() { echo "$*" >> '${"${dir}"}/rsync-calls'; }`;

    function push(names: Array<string>) {
      fs.writeFileSync(
        path.join(dir, "archive", "data", "channels.json"),
        "[]",
      );

      return run(
        "push_ocr_inputs",
        {},
        listing(names).replace(/\$\{dir\}/g, dir),
      );
    }

    it("sends exactly the files the image listed, and nothing it did not", () => {
      const result = push(["channels.json", "C1.json"]);
      const [call] = result.calls.trim().split("\n");

      expect(call).toContain("--files-from=");
      expect(call).toContain("ocr@example.invalid:ocr-dir/data/");
      expect(call).not.toContain("--delete");
      expect(result.log).toContain("OCR PUSH START 2 files");
      expect(result.log).toContain("OCR PUSH OK");

      const listFile = /--files-from=(\S+)/.exec(call)![1];
      expect(fs.readFileSync(listFile, "utf8")).toBe(
        "channels.json\nC1.json\n",
      );
    });

    it("sends nothing when there is no channels.json to read from", () => {
      const result = run(
        "push_ocr_inputs",
        {},
        listing(["channels.json"]).replace(/\$\{dir\}/g, dir),
      );

      expect(result.log).toContain("OCR PUSH SKIP: no channels.json");
      expect(result.calls).toBe("");
    });
  });
});
