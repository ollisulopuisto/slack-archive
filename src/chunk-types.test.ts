import { describe, it, expect } from "vitest";

import { ChunkData, serializeChunk } from "./chunk-types.js";

describe("ChunkData", () => {
  it("serializeChunk carries the pre-rendered markup, not the raw messages", () => {
    const chunk: ChunkData = {
      html: '<div class="message-gutter" id="123.456">hi</div>',
      oldestTs: "123.456",
      newestTs: "124.456",
      index: 0,
      total: 1,
    };
    const parsed = JSON.parse(serializeChunk(chunk));

    expect(parsed.html).toContain('id="123.456"');
    expect(parsed.oldestTs).toBe("123.456");
    expect(parsed.newestTs).toBe("124.456");
    expect(parsed.messages).toBeUndefined();
  });
});
