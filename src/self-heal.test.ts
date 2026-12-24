import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

// The shipped file, run against a stand-in for the page it is on.
const script = fs.readFileSync(
  path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "../static/self-heal.js",
  ),
  "utf8",
);

/** Where the script sends a reader who opened the front page with `search`. */
function redirect(search: string, base: string | null = "") {
  const visited: Array<string> = [];
  const window = {
    location: { search, replace: (url: string) => visited.push(url) },
  };
  const document = {
    documentElement: {
      getAttribute: (name: string) =>
        name === "data-archive-base" ? base : null,
    },
  };

  new Function("window", "document", script)(window, document);

  return visited;
}

describe("the old-link redirect on the front page", () => {
  it("sends the reader to the channel's entry page, at the message", () => {
    expect(redirect("?c=C1&ts=1700000000.000100")).toEqual([
      "html/C1.html#1700000000.000100",
    ]);
  });

  it("takes the way to the html directory from the page", () => {
    expect(redirect("?c=C1&ts=1.2", "../")).toEqual(["../html/C1.html#1.2"]);
    expect(redirect("?c=C1&ts=1.2", null)).toEqual(["html/C1.html#1.2"]);
  });

  it("leaves a reader alone who came with no old link", () => {
    expect(redirect("")).toEqual([]);
    expect(redirect("?q=kissa")).toEqual([]);
  });

  it("cannot be talked into leaving the archive", () => {
    expect(redirect("?c=//evil.example/x&ts=1")).toEqual([
      "html/%2F%2Fevil.example%2Fx.html#1",
    ]);
    expect(redirect("?c=C1&ts=1", "javascript:alert(1)//")[0]).not.toContain(
      ":",
    );
  });
});
