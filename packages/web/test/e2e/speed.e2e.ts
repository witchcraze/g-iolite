import type { CommandInput, WorkerRequest, WorkerResponse } from "@g-iolite/session";
import { expect, test, type Page } from "@playwright/test";

declare global {
  interface Window {
    e2eSpeeds: number[];
    e2eStartSpeed: number | null;
    e2eSpeedCommands: CommandInput[];
    e2eSpeedAck: boolean[];
    e2eSpeedStarted: boolean;
  }
}

/** Observe the real UI/worker boundary. The WorkerClock test verifies the exact
 * tick rate for these same 1→2→4→1 requests without CPU/GPU wall-clock jitter. */
function recordSpeed(): void {
  window.e2eSpeeds = [];
  window.e2eStartSpeed = null;
  window.e2eSpeedCommands = [];
  window.e2eSpeedAck = [];
  window.e2eSpeedStarted = false;
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
    if (message.type === "start") {
      window.e2eStartSpeed = message.config.speed ?? 1;
      this.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
        if (event.data.type === "started") window.e2eSpeedStarted = true;
        if (event.data.type === "command_ack") window.e2eSpeedAck.push(event.data.queued);
      });
    } else if (message.type === "set_speed") {
      window.e2eSpeeds.push(message.speed);
    } else if (message.type === "command") {
      window.e2eSpeedCommands.push(message.command);
    }
    post.call(this, message);
  };
}

const speedButton = (page: Page) => page.getByRole("button", { name: /^速さ \d倍/ });

for (const [name, viewport] of [
  ["desktop", { width: 1280, height: 720 }],
  ["phone", { width: 360, height: 640 }],
] as const) {
  test(`${name}: the speed button and key send each speed, and orders still reach the worker (#132)`, async ({
    page,
  }) => {
    await page.addInitScript(recordSpeed);
    await page.setViewportSize(viewport);
    // A run that lasts: the first steps' guild falls in under a minute if nobody guards it (#133).
    await page.goto("/?mode=debug&seed=1&setup=default&debug");
    await expect(page.locator("#stage-root canvas")).toBeVisible();
    await page.waitForFunction(() => window.e2eSpeedStarted);
    await expect(speedButton(page)).toHaveAccessibleName(/^速さ 1倍/);
    await expect(speedButton(page)).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => window.e2eStartSpeed)).toBe(1);
    expect(await page.evaluate(() => window.e2eSpeeds)).toEqual([]);

    await speedButton(page).click();
    await expect(speedButton(page)).toHaveAccessibleName(/^速さ 2倍/);
    await page.keyboard.press("f");
    await expect(speedButton(page)).toHaveAccessibleName(/^速さ 4倍/);
    expect(await page.evaluate(() => window.e2eSpeeds)).toEqual([2, 4]);

    // At the right edge, which the debug panel never covers, however many forecasts it lists.
    await page.locator("#stage-root").click({ position: { x: viewport.width - 20, y: 200 } });
    await expect(page.getByText("部隊1へ移動を指示")).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.e2eSpeedAck)).toEqual([true]);
    const commands = await page.evaluate(() => window.e2eSpeedCommands);
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({ type: "move", squad: 1 });
    // The old all-open test preset uses a different, unnamed bot; do not rename it.
    await expect(page.getByText("アイオライト", { exact: true })).toHaveCount(0);
    await page
      .getByRole("button", { name: /^女神: OFF/ })
      .first()
      .click();
    await expect(page.locator(".squad-btn.goddess-on")).toHaveCount(1);

    await speedButton(page).click();
    await expect(speedButton(page)).toHaveAccessibleName(/^速さ 1倍/);
    expect(await page.evaluate(() => window.e2eSpeeds)).toEqual([2, 4, 1]);
  });
}
