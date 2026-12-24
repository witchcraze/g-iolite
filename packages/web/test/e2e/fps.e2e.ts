import type { WorkerRequest } from "@g-iolite/session";
import { expect, test, type Page } from "@playwright/test";

declare global {
  interface Window {
    e2eReleaseStart: (() => void) | null;
    e2eFinishRun: () => void;
  }
}

/** Delay the real worker's start, without changing its View or replacing the renderer. */
function holdStart(): void {
  window.e2eReleaseStart = null;
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
    if (message.type !== "start") {
      post.call(this, message);
      return;
    }
    window.e2eReleaseStart = () => {
      window.e2eReleaseStart = null;
      post.call(this, message);
    };
    window.e2eFinishRun = () => post.call(this, { type: "set_speed", speed: 60 });
  };
}

/** Keep the start held for longer than the FPS sampling window, with real animation frames. */
async function waitWhileHeld(page: Page): Promise<void> {
  await page.waitForFunction(() => window.e2eReleaseStart !== null);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const start = performance.now();
        function frame(now: number): void {
          if (now - start >= 1000) resolve();
          else requestAnimationFrame(frame);
        }
        requestAnimationFrame(frame);
      }),
  );
}

test("FPS starts with a drawn View, and does not carry over to the next run (#338)", async ({
  page,
}) => {
  await page.addInitScript(holdStart);
  await page.goto("/?mode=debug&seed=1&setup=first_state&debug");
  const fps = page.locator("#debug-panel .hud-value").last();

  for (let run = 0; run < 2; run++) {
    await waitWhileHeld(page);
    await expect(fps).toHaveText("—");
    await page.evaluate(() => window.e2eReleaseStart!());
    await expect(fps).toHaveText(/^\d+ fps$/);
    if (run === 0) {
      await page.evaluate(() => window.e2eFinishRun());
      const result = page.getByRole("dialog", { name: "ラン結果の内訳" });
      await expect(result).toBeVisible({ timeout: 30_000 });
      await result.getByRole("button", { name: "もう一度遊ぶ" }).click();
      await expect(result).toBeHidden();
    }
  }
});
