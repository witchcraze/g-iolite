import { defineConfig } from "@playwright/test";
import base from "./playwright.config.js";

// #362: opt-in visual-information study, not part of regular browser CI.
export default defineConfig({
  ...base,
  testDir: "test/experiments",
  testMatch: "**/pressure-display.e2e.ts",
  outputDir: "../../.cache/362-playwright",
  use: { ...base.use, screenshot: "off" },
});
