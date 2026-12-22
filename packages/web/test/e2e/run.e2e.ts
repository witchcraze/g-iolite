import type { Result, Setup } from "@g-iolite/core";
import {
  SETUP_PRESET_NAMES,
  Session,
  resolveSetupPreset,
  type SetupPresetName,
  type WorkerRequest,
  type WorkerResponse,
} from "@g-iolite/session";
import { expect, test, type Page } from "@playwright/test";

const SEED = 1;
/** Game speed in the tests: a full 15-minute run takes about 15 seconds. */
const SPEED = 60;

declare global {
  interface Window {
    /** The result of each finished run, in order, as the session Worker posted it. */
    e2eResults: Result[];
    /** The setup of each run, in order, as the page sent it to the Worker. */
    e2eSetups: (Setup | undefined)[];
  }
}

/**
 * Makes the page start its runs at `speed`, and keeps the results its Worker
 * posts. Both go through the messages the page and the Worker already exchange,
 * so the client needs no code for the tests. The speed changes only how fast
 * ticks follow each other, not what happens in them.
 */
function hookSessionWorker(speed: number): void {
  window.e2eResults = [];
  window.e2eSetups = [];
  const hooked = new WeakSet<Worker>();
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
    if (!hooked.has(this)) {
      hooked.add(this);
      this.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
        if (event.data.type === "ended") {
          window.e2eResults.push(event.data.result);
        }
      });
    }
    if (message.type === "start") {
      window.e2eSetups.push(message.config.setup);
    }
    post.call(
      this,
      message.type === "start" ? { ...message, config: { ...message.config, speed } } : message,
    );
  };
}

/** Collects what must not happen while a page runs: console errors and uncaught exceptions. */
function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(`console: ${message.text()} (${message.location().url})`);
    }
  });
  page.on("pageerror", (error) => {
    errors.push(`uncaught: ${error.stack ?? error.message}`);
  });
  return errors;
}

/** The same run in Node.js, without commands, as in the browser tests below. */
function runInNode(setup: SetupPresetName): Result {
  const session = new Session({ seed: SEED, setup: resolveSetupPreset(setup) });
  for (;;) {
    const report = session.advanceBy(60_000);
    if (report.over) {
      return report.result!;
    }
  }
}

const PRESETS: readonly { readonly setup: SetupPresetName; readonly squads: number }[] = [
  { setup: "default", squads: 4 },
  { setup: "first_state", squads: 1 },
  { setup: "squads_2", squads: 2 },
];

for (const { setup, squads } of PRESETS) {
  test(`${setup}: a run reaches the result screen, and the same seed gives the Node.js result twice`, async ({
    page,
  }) => {
    const errors = collectErrors(page);
    await page.addInitScript(hookSessionWorker, SPEED);
    await page.goto(`/?seed=${SEED}&setup=${setup}&debug`);

    // The page is up with the squads of the chosen setup, and the draw loop runs.
    await expect(page.locator("#stage-root canvas")).toBeVisible();
    await expect(page.getByRole("button", { name: /部隊\d・/ })).toHaveCount(squads);
    // Squad 1 always has someone, so its strength shows (#227).
    await expect(
      page.getByRole("button", { name: /部隊1・.* Lv\d+ 攻撃\d+・体力\d+/ }),
    ).toBeVisible();
    const fps = page.getByText(/^\d+ fps$/);
    await expect(fps).toBeVisible();
    // For reference only: CI draws in software, so there is no threshold (#102).
    console.log(`${setup}: ${await fps.textContent()}`);

    const resultScreen = page.getByRole("dialog", { name: "ラン結果の内訳" });
    await expect(resultScreen).toBeVisible({ timeout: 30_000 });
    await resultScreen.getByRole("button", { name: "もう一度遊ぶ" }).click();
    await expect(resultScreen).toBeHidden();
    await expect(resultScreen).toBeVisible({ timeout: 30_000 });

    const expected = runInNode(setup);
    const results = await page.evaluate(() => window.e2eResults);
    expect(results.map((r) => r.hash)).toEqual([expected.hash, expected.hash]);
    expect(results).toEqual([expected, expected]);
    expect(errors).toEqual([]);
  });
}

// Every name in the table, so a new setup is checked in the browser without a change here (#206).
for (const setup of SETUP_PRESET_NAMES) {
  test(`?setup=${setup} starts a run with that setup`, async ({ page }) => {
    const errors = collectErrors(page);
    await page.addInitScript(hookSessionWorker, SPEED);
    await page.goto(`/?setup=${setup}`);
    const expected = resolveSetupPreset(setup);
    await expect(page.getByRole("button", { name: /部隊\d・/ })).toHaveCount(
      expected.squad_jobs.length,
    );
    expect(await page.evaluate(() => window.e2eSetups)).toEqual([expected]);
    expect(errors).toEqual([]);
  });
}

test("an unknown ?seed= or ?setup= starts a run with the default setup, and the log says so", async ({
  page,
}) => {
  await page.addInitScript(hookSessionWorker, SPEED);
  await page.goto("/?seed=abc&setup=unknown&debug");
  const expected = resolveSetupPreset("default");
  await expect(page.getByRole("button", { name: /部隊\d・/ })).toHaveCount(
    expected.squad_jobs.length,
  );
  expect(await page.evaluate(() => window.e2eSetups)).toEqual([expected]);
  const log = page.locator("#debug-panel");
  await expect(log.getByText(/seed 指定が不正/)).toBeVisible();
  await expect(log.getByText(/setup 指定が不正/)).toBeVisible();
});
