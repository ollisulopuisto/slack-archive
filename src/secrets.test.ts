import { describe, expect, it } from "vitest";

import { redactToken, withoutTokens } from "./secrets.js";

describe("redactToken", () => {
  it("keeps enough to recognise the token and nothing that is the token", () => {
    expect(redactToken("xoxp-1234567890-abcdefgh")).toBe("xoxp-…efgh");
  });

  it("does not print a missing token as undefined", () => {
    expect(redactToken(undefined)).toBe("(none)");
    expect(redactToken("")).toBe("(none)");
  });
});

describe("withoutTokens", () => {
  it("makes every token in a text unusable, and leaves the rest", () => {
    const text = withoutTokens(
      "Authorization: 'Bearer xoxp-1234567890-abcdefgh', cookie xoxe.xoxp-1-longer.secret_part;",
    );

    expect(text).toBe("Authorization: 'Bearer xoxp-…efgh', cookie xoxe.…part;");
  });
});
