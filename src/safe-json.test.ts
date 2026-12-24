import { describe, expect, it } from "vitest";

import { safeJsonForScript } from "./create-html.js";

describe("safeJsonForScript", () => {
  it("cannot end the script element it is written into", () => {
    const malicious = {
      malicious: "</script><script>alert(1)</script>",
      comment: "<!-- test -->",
    };
    const serialized = safeJsonForScript(malicious);

    expect(serialized).not.toContain("<");
    expect(JSON.parse(serialized)).toEqual(malicious);
  });
});
