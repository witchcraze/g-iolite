import { defineConfig, devices } from "@playwright/test";

/**
 * Browser tests (#102). Run them with `docker compose run --rm e2e`, which
 * builds the client first; the image in compose.yaml and the version of
 * @playwright/test must be the same Playwright release.
 */
export default defineConfig({
  testDir: "test/e2e",
  // Not *.test.ts or *.spec.ts, which `npm test` (Vitest) would pick up.
  testMatch: "**/*.e2e.ts",
  // Under .cache/, which git, ESLint, and Prettier already ignore.
  outputDir: "../../.cache/playwright",
  forbidOnly: true,
  // Same seed, same result: a test that passes only on a retry is a failure.
  retries: 0,
  // One page at a time, so the logged frame rate is not shared between runs.
  workers: 1,
  timeout: 60_000,
  reporter: "list",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://127.0.0.1:4173",
    // Diagnostics only. Scene and input assertions must not read a screenshot (#347).
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "npm run preview -- --host 127.0.0.1",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: false,
  },
});
