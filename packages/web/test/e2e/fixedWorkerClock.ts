import type { Page } from "@playwright/test";

/**
 * Replace only the real Worker's wall clock for this test. Native timer callbacks
 * remain intact. The fixture message advances the built SessionWorkerHost
 * clock by an exact amount and is never forwarded to the production host.
 * Callers send a real same-speed request afterward to wake the host immediately.
 * No command, setup, simulation step, View or result is synthesized.
 */
export async function installFixedWorkerClock(page: Page): Promise<void> {
  await page.context().route("**/assets/worker-*.js", async (route) => {
    const response = await route.fetch();
    const prefix = `
      let e2eWorkerClockMs = 0;
      Object.defineProperty(performance, "now", { value: () => e2eWorkerClockMs });
      self.addEventListener("message", (event) => {
        if (event.data?.type === "e2e_clock_advance") {
          event.stopImmediatePropagation();
          e2eWorkerClockMs += event.data.ms;
        }
      });
    `;
    await route.fulfill({ response, body: prefix + "\n" + (await response.text()) });
  });
}
