import {
  Session,
  resolveSetupPreset,
  type CommandInput,
  type WorkerRequest,
} from "@g-iolite/session";
import { expect, test, type Page } from "@playwright/test";
import { VIEW_ROOM, mapScale } from "../../src/mapScale.js";

const SEED = 1;

declare global {
  interface Window {
    /** The commands the page sent to the session Worker, in order. */
    e2eCommands: CommandInput[];
    e2eMapScale: () => number;
  }
}

function recordCommands(): void {
  window.e2eCommands = [];
  // Observe the actual world transform through Pixi's application init hook.
  // The wheel test can wait for its real scale to change instead of sleeping.
  window.e2eMapScale = () => 0;
  globalThis.__PIXI_APP_INIT__ = (candidate) => {
    if ("stage" in candidate) {
      window.e2eMapScale = () => candidate.stage.children[0]?.scale.x ?? 0;
    }
  };
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
    if (message.type === "command") {
      window.e2eCommands.push(message.command);
    }
    // The test uses the initial map and observes outbound commands, so keep
    // that View over the test's real scheduling delays.
    post.call(
      this,
      message.type === "start"
        ? { ...message, config: { ...message.config, speed: 0.001 } }
        : message,
    );
  };
}

async function start(page: Page): Promise<void> {
  await page.addInitScript(recordCommands);
  await page.goto(`/?mode=debug&seed=${SEED}&setup=first_state&debug`);
  await expect(page.getByText(/^\d+ fps$/)).toBeVisible();
}

const commands = (page: Page): Promise<CommandInput[]> => page.evaluate(() => window.e2eCommands);

test("a drag moves the map without an order, and a click orders to the place shown there", async ({
  page,
}) => {
  await start(page);
  const setup = resolveSetupPreset("first_state");
  const { guild } = new Session({ seed: SEED, setup }).view();
  const { width } = page.viewportSize()!;
  const bottom = (await page.locator("#control-panel").boundingBox())!.y;
  const news = (await page.locator(".info-lasting").boundingBox())!;
  // The map leaves 12 px free below the news.
  const top = news.y + news.height + 12;
  const home = page.getByRole("button", { name: "全体表示" });
  await expect(home).toBeDisabled();

  // The guild is in the middle of the room between the news and the control panel.
  const at = { x: width / 2, y: (top + bottom) / 2 };
  const scale = (bottom - top) / ((mapScale(setup.tuning).firstRing + VIEW_ROOM) * 2);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 40, at.y + 20, { steps: 4 });
  await page.mouse.move(at.x + 90, at.y - 60, { steps: 4 });
  await page.mouse.up();
  await expect(home).toBeEnabled();
  expect(await commands(page)).toEqual([]);

  // The guild went along. Zooming in there keeps it under the cursor.
  const beforeZoom = await page.evaluate(() => window.e2eMapScale());
  await page.mouse.wheel(0, -200);
  await expect.poll(() => page.evaluate(() => window.e2eMapScale())).toBeGreaterThan(beforeZoom);
  await page.mouse.down();
  expect(await commands(page)).toEqual([]);
  await page.mouse.up();
  await page.mouse.click(at.x + 90 + 100, at.y - 60);
  await expect.poll(() => commands(page)).toHaveLength(2);
  const [onGuild, beside] = await commands(page);
  expect(onGuild).toMatchObject({ type: "move", squad: 1 });
  const px = 1 / scale;
  expect(Math.abs(onGuild!.point!.x - guild.x)).toBeLessThan(2 * px);
  expect(Math.abs(onGuild!.point!.y - guild.y)).toBeLessThan(2 * px);
  // 100 px are less of the world now than they were.
  const distance = beside!.point!.x - onGuild!.point!.x;
  expect(distance).toBeGreaterThan(60 * px);
  expect(distance).toBeLessThan(80 * px);

  await home.click();
  await expect(home).toBeDisabled();
  await page.mouse.click(at.x, at.y);
  await expect.poll(() => commands(page)).toHaveLength(3);
  const back = (await commands(page))[2]!.point!;
  expect(Math.abs(back.x - guild.x)).toBeLessThan(2 * px);
  expect(Math.abs(back.y - guild.y)).toBeLessThan(2 * px);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true });

  test("two fingers zoom the map without an order", async ({ page }) => {
    await start(page);
    const { x, y, width, height } = (await page.locator("#stage-root").boundingBox())!;
    const cx = x + width / 2;
    const cy = y + height / 2;
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", half: number): Promise<unknown> =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints:
          type === "touchEnd"
            ? []
            : [
                { x: cx - half, y: cy, id: 0 },
                { x: cx + half, y: cy, id: 1 },
              ],
      });
    await touch("touchStart", 40);
    for (const half of [55, 70, 85, 100]) {
      await touch("touchMove", half);
    }
    await touch("touchEnd", 0);
    await expect(page.getByRole("button", { name: "全体表示" })).toBeEnabled();
    expect(await commands(page)).toEqual([]);
    // The browser itself did not zoom the page.
    expect(await page.evaluate(() => window.visualViewport!.scale)).toBe(1);
  });
});
