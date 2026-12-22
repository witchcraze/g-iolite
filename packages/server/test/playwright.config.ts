import { defineConfig, devices } from "@playwright/test";

/**
 * client: the client's own browser test (packages/web/test/e2e) on this server
 * instead of Vite's preview (#208). One setup is enough here: the other setups
 * differ in the game, not in how the files are served.
 *
 * login: the ways in and out of login (#209). Each test starts its own server
 * and a stand-in for the login providers.
 */
export default defineConfig({
  testMatch: "**/*.e2e.ts",
  projects: [
    { name: "client", testDir: "../../web/test/e2e", grep: /first_state:/ },
    { name: "login", testDir: "login" },
  ],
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
