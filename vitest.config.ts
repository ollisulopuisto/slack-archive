import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // src only. lib/ is tsc output, so without this every test file runs
    // twice - once as source, once as a stale compiled copy of itself.
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    // Some tests run the compiled code; this keeps it the code in src/.
    globalSetup: ["src/testing/compile-lib.ts"],
    // A forgotten .only would turn the rest of a file off and stay green.
    allowOnly: false,
  },
});
