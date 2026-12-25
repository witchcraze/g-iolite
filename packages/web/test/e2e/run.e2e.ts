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
    /** Real Worker run boundaries and the result dialog state at each boundary. */
    e2eRunBoundaries: {
      type: "started" | "ended";
      tick: number;
      resultVisible: boolean;
    }[];
    /** The setup of each run, in order, as the page sent it to the Worker. */
    e2eSetups: (Setup | undefined)[];
    /** First actual Worker tick received while hidden at or past the restore boundary. */
    e2eRestoredAt: number | null;
    /** Accelerates a real run after the test observes its first drawn FPS sample. */
    e2eAccelerateRun: (() => void) | null;
  }
}

/**
 * Makes the page start its runs at `speed`, and keeps the results its Worker
 * posts. Both go through the messages the page and the Worker already exchange,
 * so the client needs no code for the tests. The speed changes only how fast
 * ticks follow each other, not what happens in them.
 */
function hookSessionWorker({
  speed,
  restoreAtTick,
  waitForDraw = false,
}: {
  speed: number;
  restoreAtTick?: number;
  waitForDraw?: boolean;
}): void {
  window.e2eResults = [];
  window.e2eRunBoundaries = [];
  window.e2eSetups = [];
  window.e2eRestoredAt = null;
  window.e2eAccelerateRun = null;
  if (restoreAtTick !== undefined) {
    // Fixed visibility signals, not host-window focus or the browser's
    // throttling policy. The Worker and all its messages remain real.
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
  }
  const hooked = new WeakSet<Worker>();
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
    if (!hooked.has(this)) {
      hooked.add(this);
      this.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
        if (
          event.data.type === "tick" &&
          document.hidden &&
          restoreAtTick !== undefined &&
          event.data.tick >= restoreAtTick
        ) {
          window.e2eRestoredAt = event.data.tick;
          Object.defineProperty(document, "hidden", { configurable: true, value: false });
          document.dispatchEvent(new Event("visibilitychange"));
        }
        if (event.data.type === "started" || event.data.type === "ended") {
          // RunClient registered its listener before the first postMessage.
          // Its synchronous UI update has already run at this boundary.
          const dialog = document.querySelector('[role="dialog"][aria-label="ラン結果の内訳"]');
          window.e2eRunBoundaries.push({
            type: event.data.type,
            tick: event.data.tick,
            resultVisible: dialog?.checkVisibility({ checkVisibilityCSS: true }) ?? false,
          });
        }
        if (event.data.type === "ended") {
          window.e2eResults.push(event.data.result);
        }
      });
    }
    if (message.type === "start") {
      const firstRun = window.e2eSetups.length === 0;
      window.e2eSetups.push(message.config.setup);
      // Very short runs (first_state at 60x) can end before the browser's
      // first FPS window closes. Keep the first run at ordinary speed until
      // the test observes its real drawn FPS; subsequent runs are unchanged.
      window.e2eAccelerateRun = () => post.call(this, { type: "set_speed", speed });
      post.call(this, {
        ...message,
        config: { ...message.config, speed: waitForDraw && firstRun ? 1 : speed },
      });
      return;
    }
    post.call(this, message);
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
    await page.addInitScript(hookSessionWorker, { speed: SPEED, waitForDraw: true });
    await page.goto(`/?mode=debug&seed=${SEED}&setup=${setup}&debug`);

    // The page is up with the squads of the chosen setup, and the draw loop runs.
    await expect(page.locator("#stage-root canvas")).toBeVisible();
    await expect(page.getByRole("button", { name: /^部隊\d+・/ })).toHaveCount(squads);
    // Squad 1 always has someone, so its strength shows (#227).
    await expect(
      page.getByRole("button", { name: /部隊1・.* Lv\d+ 攻撃\d+・体力\d+/ }),
    ).toBeVisible();
    const fps = page.getByText(/^\d+ fps$/);
    await expect(fps).toBeVisible();
    // For reference only: CI draws in software, so there is no threshold (#102).
    console.log(`${setup}: ${await fps.textContent()}`);
    await page.evaluate(() => window.e2eAccelerateRun!());

    const resultScreen = page.getByRole("dialog", { name: "ラン結果の内訳" });
    await expect(resultScreen).toBeVisible({ timeout: 30_000 });
    await resultScreen.getByRole("button", { name: "もう一度遊ぶ" }).click();
    // The second run can finish at 60x before Playwright next polls the dialog.
    // Wait for the real second result, and verify the transient hidden state at
    // the Worker's started message instead of polling after the click.
    await page.waitForFunction(() => window.e2eResults.length === 2, null, {
      polling: 50,
      timeout: 30_000,
    });
    await expect(resultScreen).toBeVisible();

    const expected = runInNode(setup);
    const { results, setups, boundaries } = await page.evaluate(() => ({
      results: window.e2eResults,
      setups: window.e2eSetups,
      boundaries: window.e2eRunBoundaries,
    }));
    const expectedSetup = resolveSetupPreset(setup);
    expect(setups).toEqual([expectedSetup, expectedSetup]);
    expect(boundaries).toEqual([
      { type: "started", tick: 0, resultVisible: false },
      { type: "ended", tick: expected.end_tick, resultVisible: true },
      { type: "started", tick: 0, resultVisible: false },
      { type: "ended", tick: expected.end_tick, resultVisible: true },
    ]);
    expect(results.map((r) => r.hash)).toEqual([expected.hash, expected.hash]);
    expect(results).toEqual([expected, expected]);
    expect(errors).toEqual([]);
  });
}

// Every name in the table, so a new setup is checked in the browser without a change here (#206).
for (const setup of SETUP_PRESET_NAMES) {
  test(`?setup=${setup} starts a run with that setup`, async ({ page }) => {
    const errors = collectErrors(page);
    await page.addInitScript(hookSessionWorker, { speed: SPEED });
    await page.goto(`/?mode=debug&setup=${setup}`);
    const expected = resolveSetupPreset(setup);
    await expect(page.getByRole("button", { name: /^部隊\d+・/ })).toHaveCount(
      expected.squad_jobs.length,
    );
    expect(await page.evaluate(() => window.e2eSetups)).toEqual([expected]);
    expect(errors).toEqual([]);
  });
}

test("an unknown ?seed= or ?setup= starts a run with the default setup, and the log says so", async ({
  page,
}) => {
  await page.addInitScript(hookSessionWorker, { speed: SPEED });
  await page.goto("/?mode=debug&seed=abc&setup=unknown&debug");
  const expected = resolveSetupPreset("default");
  await expect(page.getByRole("button", { name: /^部隊\d+・/ })).toHaveCount(
    expected.squad_jobs.length,
  );
  expect(await page.evaluate(() => window.e2eSetups)).toEqual([expected]);
  const log = page.locator("#debug-panel");
  await expect(log.getByText(/seed 指定が不正/)).toBeVisible();
  await expect(log.getByText(/setup 指定が不正/)).toBeVisible();
});

test("the real Worker progresses while hidden and produces the same result after restoring (#351)", async ({
  page,
}) => {
  const errors = collectErrors(page);
  await page.addInitScript(hookSessionWorker, { speed: SPEED, restoreAtTick: 100 });
  await page.goto(`/?mode=debug&seed=${SEED}&setup=default&debug`);
  const result = page.getByRole("dialog", { name: "ラン結果の内訳" });
  await expect(result).toBeVisible({ timeout: 30_000 });
  const expected = runInNode("default");
  const restoredAt = await page.evaluate(() => window.e2eRestoredAt);
  expect(restoredAt).not.toBeNull();
  expect(restoredAt!).toBeGreaterThanOrEqual(100);
  expect(restoredAt!).toBeLessThan(expected.end_tick);
  expect(await page.evaluate(() => window.e2eResults)).toEqual([expected]);
  expect(errors).toEqual([]);
});

test("a run ending while hidden retains its result on restoration (#351)", async ({ page }) => {
  const errors = collectErrors(page);
  const expected = runInNode("first_state");
  await page.addInitScript(hookSessionWorker, {
    speed: SPEED,
    restoreAtTick: expected.end_tick + 1,
  });
  await page.goto(`/?mode=debug&seed=${SEED}&setup=first_state`);
  await page.waitForFunction(() => window.e2eResults.length === 1, null, { polling: 50 });
  expect(await page.evaluate(() => document.hidden)).toBe(true);
  expect(await page.evaluate(() => window.e2eRestoredAt)).toBeNull();
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByRole("dialog", { name: "ラン結果の内訳" })).toBeVisible();
  expect(await page.evaluate(() => window.e2eResults)).toEqual([expected]);
  expect(errors).toEqual([]);
});
