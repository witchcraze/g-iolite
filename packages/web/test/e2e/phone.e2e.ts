import {
  Session,
  resolveSetupPreset,
  type CommandInput,
  type WorkerRequest,
} from "@g-iolite/session";
import { expect, test, type Locator, type Page } from "@playwright/test";

const SEED = 987654321;

declare global {
  interface Window {
    /** The commands the page sent to the session Worker, in order. */
    e2eCommands: CommandInput[];
  }
}

/** Records the commands, and starts runs with loot to buy with, whatever the setup's own is. */
function recordCommands(): void {
  window.e2eCommands = [];
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
    if (message.type === "command") {
      window.e2eCommands.push(message.command);
    }
    if (message.type === "start") {
      const { setup } = message.config;
      const tuning = { ...setup!.tuning, start_loot: 1000 };
      message = { ...message, config: { ...message.config, setup: { ...setup!, tuning } } };
    }
    post.call(this, message);
  };
}

/** What a player presses during a run with 4 squads (#258). */
const PRESSED: readonly RegExp[] = [
  /^部隊1・/,
  /^部隊2・/,
  /^部隊3・/,
  /^部隊4・/,
  /^増員/,
  /^強化/,
  /^その場の復活/,
  /^女神: OFF/,
  /^速さ/,
  /^全体表示/,
  /^メニュー/,
];

const button = (page: Page, name: RegExp): Locator => page.getByRole("button", { name });

for (const viewport of [
  { width: 360, height: 640 },
  { width: 412, height: 780 },
]) {
  test.describe(`a phone of ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport, isMobile: true, hasTouch: true });

    test("squads_4: the squads, the purchases, and the tools fit and work together (#258)", async ({
      page,
    }) => {
      await page.addInitScript(recordCommands);
      await page.goto(`/?seed=${SEED}&setup=squads_4`);
      const stage = page.locator("#stage-root");
      await expect(stage.locator("canvas")).toBeVisible();

      // Each is inside the screen, large enough for a finger, and nothing lies on it.
      const boxes: { x: number; y: number; width: number; height: number }[] = [];
      for (const name of PRESSED) {
        await expect(button(page, name)).toBeInViewport({ ratio: 1 });
        const box = (await button(page, name).boundingBox())!;
        expect(Math.min(box.width, box.height), String(name)).toBeGreaterThanOrEqual(40);
        boxes.push(box);
      }
      for (const [i, a] of boxes.entries()) {
        for (const b of boxes.slice(i + 1)) {
          const apart =
            a.x + a.width <= b.x ||
            b.x + b.width <= a.x ||
            a.y + a.height <= b.y ||
            b.y + b.height <= a.y;
          expect(apart).toBe(true);
        }
      }
      // The map has all of the screen, and most of it is free to touch.
      expect(await stage.boundingBox()).toEqual({ x: 0, y: 0, ...viewport });
      const top = Math.min(...boxes.map((b) => b.y));
      expect(top).toBeGreaterThan(viewport.height * 0.75);
      const info = page.getByLabel("状況");
      for (const label of ["TP（灯火）", "夜の深さ", "経過時間"]) {
        await expect(info.getByLabel(label)).toBeInViewport({ ratio: 1 });
      }

      await expect(info.getByLabel("TP（灯火）")).toHaveAccessibleDescription(
        "ラン中の増員・強化・その場の復活に使う。持ち越さない。",
      );
      await expect(info.getByLabel("TP（灯火）").locator(".info-unit")).toHaveText("TP");
      await expect(button(page, /^強化/)).toHaveAccessibleName(/TP（灯火）/);

      // Select squad 2, recruit into it, and send it to the middle of the free map.
      await button(page, /^部隊2・/).tap();
      await button(page, /^増員/).tap();
      await expect(button(page, /^部隊2・戦士 1人/)).toBeVisible();
      const news = (await page.locator(".info-lasting").boundingBox())!;
      // The map leaves 12 px free below the news.
      const middle = (news.y + news.height + 12 + top) / 2;
      await page.touchscreen.tap(viewport.width / 2, middle);
      const commands = await page.evaluate(() => window.e2eCommands);
      expect(commands).toHaveLength(2);
      expect(commands[0]).toMatchObject({ type: "buy", squad: 2, node: "recruit" });
      expect(commands[1]).toMatchObject({ type: "move", squad: 2 });
      // Its middle is the guild, within a pixel or so.
      const { guild } = new Session({ seed: SEED, setup: resolveSetupPreset("squads_4") }).view();
      const { x, y } = commands[1]!.point!;
      expect(Math.max(Math.abs(x - guild.x), Math.abs(y - guild.y))).toBeLessThan(200);

      // What only testing needs is nowhere, and neither is the seed.
      await expect(page.locator("#debug-panel")).toBeHidden();
      await expect(page.getByText(/fps/)).toHaveCount(0);
      expect(await page.locator("body").innerText()).not.toContain(String(SEED));
    });

    test("a finger that rests on a picture is told what it is, and buys nothing (#130)", async ({
      page,
    }) => {
      await page.addInitScript(recordCommands);
      await page.goto(`/?seed=${SEED}&setup=squads_4`);
      const box = (await button(page, /^強化/).boundingBox())!;
      const touchPoints = [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }];
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints });
      const hint = page.getByRole("tooltip");
      await expect(hint).toHaveText(/^強化：部隊1の全員を1Lv強化.*費用 \d+ TP（灯火）$/);
      await expect(hint).toBeInViewport({ ratio: 1 });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await expect(hint).toBeHidden();
      expect(await page.evaluate(() => window.e2eCommands)).toEqual([]);
      await button(page, /^強化/).tap();
      expect(await page.evaluate(() => window.e2eCommands)).toHaveLength(1);
    });
  });
}

test.describe("a phone with a server that has a login", () => {
  test.use({ viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true });

  test("the login waits in the menu, and its dialog is in the middle of the screen (#258)", async ({
    page,
  }) => {
    await page.route("**/api/me", (route) =>
      route.fulfill({ json: { status: "guest", providers: ["google", "microsoft"] } }),
    );
    const answered = page.waitForResponse("**/api/me");
    await page.goto("/?setup=squads_4");
    await answered;
    const login = page.getByRole("button", { name: "ログイン" });
    await expect(login).toBeHidden();
    await button(page, /^メニュー/).tap();
    await expect(login).toBeInViewport({ ratio: 1 });
    await login.tap();
    const dialog = page.getByRole("dialog", { name: "ログイン" });
    await expect(dialog).toBeInViewport({ ratio: 1 });
    const { x, y, width, height } = (await dialog.boundingBox())!;
    expect(x + width / 2).toBeCloseTo(180, 0);
    expect(y + height / 2).toBeCloseTo(320, 0);
    await dialog.getByRole("button", { name: "やめる" }).tap();
    await button(page, /^メニュー/).tap();
    await expect(login).toBeHidden();
  });
});

test("says for a while why an order did nothing, where the other news is (#258)", async ({
  page,
}) => {
  await page.goto("/?seed=1&setup=squads_4");
  await button(page, /^女神: OFF/).click();
  await expect(button(page, /^女神: ON/)).toBeVisible();
  await page.mouse.click(500, 200);
  const notice = page.getByLabel("状況").getByText("部隊1は女神が操作中です（オフにしてください）");
  await expect(notice).toBeInViewport({ ratio: 1 });
  await expect(notice).toBeHidden({ timeout: 10_000 });
});

test("a slow press on 全女神 works while the numbers change (#258)", async ({ page }) => {
  await page.goto("/?setup=squads_4&debug");
  await expect(page.getByText(/^\d+ fps$/)).toBeVisible();
  await button(page, /^メニュー/).click();
  await button(page, /^全女神 ON/).click({ delay: 500 });
  await expect(button(page, /^全女神 OFF/)).toBeVisible();
});

test("?debug shows the exact numbers and the log, and a normal page does not (#129)", async ({
  page,
}) => {
  const kills = page.getByText("撃破数");
  await page.goto("/?setup=squads_4&debug");
  await expect(kills).toBeVisible();
  await expect(page.getByText(/^\d+ fps$/)).toBeVisible();
  await expect(page.getByText(/^敵の出現予告/).first()).toBeVisible();
  await page.goto("/?setup=squads_4");
  await expect(button(page, /^部隊1・/)).toBeVisible();
  await expect(kills).toBeHidden();
  await expect(page.getByText(/^敵の出現予告/)).toHaveCount(0);
});
