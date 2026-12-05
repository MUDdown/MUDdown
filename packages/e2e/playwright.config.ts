import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "browser",
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  fullyParallel: false,
  retries: 0,
  forbidOnly: !!process.env.CI,
  use: { trace: "retain-on-failure" },
  globalSetup: "./browser/global-setup.ts",
});
