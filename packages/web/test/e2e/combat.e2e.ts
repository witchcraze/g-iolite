import { EV_ADV_HIT, EV_KILL } from "@g-iolite/core";
import type { SessionConfig, WorkerRequest, WorkerResponse } from "@g-iolite/session";
import { expect, test, type Page } from "@playwright/test";

/** The look of the fighting (#131), on a desktop and on a phone held upright. */
const FROM_TICK = 2400;
/** Long enough for the shots to land, and short enough for every effect to be on show. */
const HOLD_AFTER_MS = 170;

declare global {
  interface Window {
    /** Set once the picture stands still in the middle of a fight. */
    e2eHeld: boolean;
  }
}

/**
 * Runs fast, with the goddess in command, up to a tick from `fromTick` on that has all of
 * `kinds` among its events, and holds the picture a moment after it.
 */
function holdInFight(args: { fromTick: number; kinds: readonly number[]; holdMs: number }): void {
  window.e2eHeld = false;
  let holdAt = Infinity;
  const frame = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (callback) =>
    frame((nowMs) => {
      if (window.e2eHeld) {
        return;
      }
      callback(nowMs);
      window.e2eHeld = nowMs >= holdAt;
    });
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
    if (message.type !== "start") {
      post.call(this, message);
      return;
    }
    const goddess = { kind: "goddess" } as const;
    const config: SessionConfig = {
      ...message.config,
      speed: 40,
      adjutants: { 1: goddess, 2: goddess, 3: goddess, 4: goddess },
    };
    post.call(this, { type: "start", config });
    let slow = false;
    this.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
      const data = event.data;
      if (data.type !== "tick" || data.tick < args.fromTick) {
        return;
      }
      if (!slow) {
        slow = true;
        post.call(this, { type: "set_speed", speed: 1 });
      } else if (
        holdAt === Infinity &&
        data.ticksAdvanced === 1 &&
        args.kinds.every((kind) => data.events.some((e) => e.kind === kind))
      ) {
        holdAt = performance.now() + args.holdMs;
      }
    });
  };
}

/** How many pixels of the map, drawn without its panels, are close to each color. */
async function countPixels(page: Page, colors: readonly number[]): Promise<number[]> {
  const png = await page.locator("#stage-root canvas").screenshot({
    style: "#info-panel, #debug-panel, #control-panel { visibility: hidden; }",
  });
  return page.evaluate(
    async ({ base64, wanted }) => {
      const blob = await (await fetch(`data:image/png;base64,${base64}`)).blob();
      const image = await createImageBitmap(blob);
      const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
      ctx.drawImage(image, 0, 0);
      const { data } = ctx.getImageData(0, 0, image.width, image.height);
      return wanted.map((color) => {
        let count = 0;
        for (let i = 0; i < data.length; i += 4) {
          const far = Math.max(
            Math.abs(data[i]! - (color >> 16)),
            Math.abs(data[i + 1]! - ((color >> 8) & 0xff)),
            Math.abs(data[i + 2]! - (color & 0xff)),
          );
          count += far <= 8 ? 1 : 0;
        }
        return count;
      });
    },
    { base64: png.toString("base64"), wanted: colors },
  );
}

const WARRIOR = 0x60a5fa;
const ENEMY = 0xf87171;
const DAMAGE = 0xfef3c7;
/** The lit windows of the house have a few pixels of that color at their edges. */
const DAMAGE_PIXELS = 10;

// Twice the pixels, so that the small numbers of a phone have enough of their full color.
test.use({ deviceScaleFactor: 2 });

for (const [name, viewport, figurePixels] of [
  ["desktop", { width: 1280, height: 720 }, 60],
  ["phone", { width: 360, height: 640 }, 30],
] as const) {
  test(`${name}: figures are large enough to tell apart, and a fight shows its damage`, async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") {
        errors.push(message.text());
      }
    });
    await page.setViewportSize(viewport);

    // One warrior at the start of a run, and nobody to fight yet.
    await page.goto("/?seed=1&setup=first_state&debug");
    await expect(page.getByText(/^\d+ fps$/)).toBeVisible();
    const [warrior, noDamage] = await countPixels(page, [WARRIOR, DAMAGE]);
    expect(warrior).toBeGreaterThan(figurePixels);
    // A few edge pixels of the house happen to have the color.
    expect(noDamage).toBeLessThan(DAMAGE_PIXELS);

    await page.addInitScript(holdInFight, {
      fromTick: FROM_TICK,
      kinds: [EV_ADV_HIT, EV_KILL],
      holdMs: HOLD_AFTER_MS,
    });
    await page.goto("/?seed=1&setup=default");
    // Not by the frames, the default, for the page gets none once the picture is held.
    await page.waitForFunction(() => window.e2eHeld, null, { polling: 100 });
    const [enemies, damage] = await countPixels(page, [ENEMY, DAMAGE]);
    expect(enemies).toBeGreaterThan(figurePixels);
    expect(damage).toBeGreaterThan(DAMAGE_PIXELS);
    await page.screenshot({ path: testInfo.outputPath(`combat-${name}.png`) });
    expect(errors).toEqual([]);
  });
}
