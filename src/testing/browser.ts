import fs from "fs";
import path from "path";
import { chromium, type Browser } from "playwright-core";

/**
 * A real Chromium for the tests that need one.
 *
 * In CI it is the one playwright-core pins, and nothing else: that is the
 * browser the workflow installs, and a silent substitute would hide a broken
 * install. Elsewhere a machine often has a Chromium of another version, and a
 * test that cannot start is a test nobody runs, so that one will do.
 *
 * It never skips. A browser test without a browser is a failure that says what
 * to install.
 */
export async function launchBrowser(): Promise<Browser> {
  const executablePath = process.env.CHROMIUM_PATH || findChromium();

  return chromium.launch({ executablePath });
}

function findChromium(): string | undefined {
  const pinned = chromium.executablePath();
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH;

  // The headless shell is what launch() uses, and executablePath() names the
  // full browser, so ask the directory rather than that path.
  if (process.env.CI || !root || !fs.existsSync(root)) return undefined;
  if (fs.existsSync(pinned)) return undefined;

  return ["chromium_headless_shell", "chromium"]
    .map((name) => path.join(root, name))
    .find((file) => fs.existsSync(file) && fs.statSync(file).isFile());
}
