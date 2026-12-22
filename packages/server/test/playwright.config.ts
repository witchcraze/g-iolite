import { defineConfig, devices } from "@playwright/test";

/**
 * Plays the client's own browser test (packages/web/test/e2e) on this server
 * instead of Vite's preview (#208). One setup is enough here: the other setups
 * differ in the game, not in how the files are served.
 */
export default defineConfig({
  testDir: "../../web/test/e2e",
  testMatch: "**/*.e2e.ts",
  grep: /first_state:/,
  outputDir: "../../../.cache/playwright-server",
  forbidOnly: true,
  retries: 0,
  workers: 1,
  timeout: 60_000,
  reporter: "list",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://127.0.0.1:8080",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "npm run start",
    cwd: "..",
    env: { HOST: "127.0.0.1", PORT: "8080" },
    url: "http://127.0.0.1:8080/api/health",
    reuseExistingServer: false,
  },
});
