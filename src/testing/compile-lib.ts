import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * Compile src/ into lib/ before the tests, when lib/ is older.
 *
 * Several tests run the compiled code, because that is what ships: the search
 * page's scripts and the command line itself. Against a stale lib/ they pass
 * or fail for code nobody is looking at any more.
 */
export default function setup() {
  const stamp = path.join(root, "lib", ".compiled-for-tests");
  const compiled = fs.existsSync(stamp) ? fs.statSync(stamp).mtimeMs : 0;

  if (newest(path.join(root, "src")) <= compiled) return;

  execFileSync(
    process.execPath,
    [path.join(root, "node_modules/typescript/bin/tsc"), "-p", root],
    { stdio: "inherit" },
  );
  fs.writeFileSync(stamp, "");
}

function newest(dir: string): number {
  return Math.max(
    ...fs
      .readdirSync(dir, { withFileTypes: true })
      .map((entry) =>
        entry.isDirectory()
          ? newest(path.join(dir, entry.name))
          : fs.statSync(path.join(dir, entry.name)).mtimeMs,
      ),
  );
}
