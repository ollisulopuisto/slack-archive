import { afterEach, describe, expect, it, vi } from "vitest";

describe("production mode", () => {
  const before = process.env.NODE_ENV;

  afterEach(() => {
    process.env.NODE_ENV = before;
    vi.resetModules();
  });

  it("renders with React's production build when nothing says otherwise", async () => {
    delete process.env.NODE_ENV;
    vi.resetModules();

    await import("./create-html.js");

    expect(process.env.NODE_ENV).toBe("production");
  });

  it("leaves a mode somebody else chose alone", async () => {
    process.env.NODE_ENV = "test";
    vi.resetModules();

    await import("./production-mode.js");

    expect(process.env.NODE_ENV).toBe("test");
  });
});
