import type { Vec } from "@g-iolite/core";
import type { CommandInput, WorkerRequest, WorkerResponse } from "@g-iolite/session";
import { expect, test, type Page } from "@playwright/test";

declare global {
  interface Window {
    /** Where the first 灯喰い is announced, once it is. */
    e2eApex: Vec | null;
    e2ePoints: Vec[];
  }
}

/** Runs fast up to the first announced 灯喰い, and notes where the page sends its orders. */
function runToApex(): void {
  window.e2eApex = null;
  window.e2ePoints = [];
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
    if (message.type === "command") {
      const { point } = message.command as CommandInput;
      if (point !== undefined) {
        window.e2ePoints.push(point);
      }
      return;
    }
    if (message.type !== "start") {
      post.call(this, message);
      return;
    }
    const goddess = { kind: "apprentice_goddess" } as const;
    const adjutants = { 1: goddess, 2: goddess, 3: goddess, 4: goddess };
    post.call(this, { type: "start", config: { ...message.config, speed: 20, adjutants } });
    this.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
      const { data } = event;
      const apex = data.type === "tick" ? data.view.apexes[0] : undefined;
      if (apex !== undefined && window.e2eApex === null) {
        window.e2eApex = { x: apex.pos.x, y: apex.pos.y };
        post.call(this, { type: "set_speed", speed: 1 });
      }
    });
  };
}

/** Where a place of the map is on the screen, from two clicks on it. */
async function onScreen(page: Page, place: Vec): Promise<Vec> {
  const { width, height } = page.viewportSize()!;
  const a = { x: width - 200, y: height * 0.3 };
  const b = { x: width - 60, y: height * 0.6 };
  // The squads take orders once their goddesses are off.
  await page.keyboard.press("Shift+A");
  await page.mouse.click(a.x, a.y);
  await page.mouse.click(b.x, b.y);
  await expect.poll(() => page.evaluate(() => window.e2ePoints.length)).toBe(2);
  const [worldA, worldB] = await page.evaluate(() => window.e2ePoints);
  const scale = (b.x - a.x) / (worldB!.x - worldA!.x);
  return { x: a.x + (place.x - worldA!.x) * scale, y: a.y + (place.y - worldA!.y) * scale };
}

test.use({ viewport: { width: 780, height: 360 } });

// This run announces its first 灯喰い in the upper left, where the news lies.
test("a phone held sideways shows a 灯喰い beside the news (#297)", async ({ page }) => {
  await page.addInitScript(runToApex);
  await page.goto("/?seed=4&setup=squads_4");
  await page.waitForFunction(() => window.e2eApex !== null);
  // The view has moved by then.
  await page.waitForTimeout(2000);
  const at = await onScreen(page, (await page.evaluate(() => window.e2eApex))!);
  const news = (await page.locator("#info-panel").boundingBox())!;
  expect(at.x > news.x + news.width || at.y > news.y + news.height).toBe(true);
  expect(at.x).toBeGreaterThan(0);
  expect(at.y).toBeGreaterThan(0);
  expect(at.y).toBeLessThan((await page.locator("#control-panel").boundingBox())!.y);
  await page.screenshot({ path: test.info().outputPath("news.png") });
});
