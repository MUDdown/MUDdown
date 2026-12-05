import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["protocol/**/*.test.ts"],
    testTimeout: 10_000,
  },
});
