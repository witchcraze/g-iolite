import {
  MS_PER_TICK,
  Session,
  firstProfile,
  normalOriginFromProfile,
  resolveSetupPreset,
  type CommandInput,
  type WorkerRequest,
  type WorkerResponse,
} from "@g-iolite/session";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { View } from "@g-iolite/core";
import { installFixedWorkerClock } from "./fixedWorkerClock.js";

const SEED = 987654321;

declare global {
  interface Window {
    /** The commands the page sent to the session Worker, in order. */
    e2eCommands: CommandInput[];
    e2eGoddessInputs: WorkerRequest[];
    e2eGoddessStates: (readonly boolean[])[];
    e2eForecast129: { latest: View | null; advance?: (ms: number) => void };
  }
}

/** Records the commands, and starts runs with loot to buy with, whatever the setup's own is. */
function recordCommands(): void {
  window.e2eCommands = [];
  window.e2eGoddessInputs = [];
  window.e2eGoddessStates = [];
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
    if (message.type === "command") {
      window.e2eCommands.push(message.command);
    }
    if (message.type === "set_squad_adjutant" || message.type === "set_all_adjutants") {
      window.e2eGoddessInputs.push(message);
    }
    if (message.type === "start") {
      this.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
        if (event.data.type === "adjutant_state") {
          window.e2eGoddessStates.push(event.data.adjutantSquads);
        }
      });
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
  /^アイオライト: OFF/,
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
      await page.goto(`/?mode=debug&seed=${SEED}&setup=squads_4`);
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
        "ラン中の出撃・増員・強化・その場の復活に使う。持ち越さない。",
      );
      await expect(info.getByLabel("TP（灯火）").locator(".info-unit")).toHaveText("TP");
      await expect(button(page, /^強化/)).toHaveAccessibleName(/TP（灯火）/);

      // A later undeployed slot cannot leapfrog the next one or move.
      await button(page, /^部隊3・/).tap();
      await expect(button(page, /^出撃/)).toBeDisabled();
      await expect(button(page, /^出撃/)).toHaveAccessibleName(/先に部隊2を出撃/);
      await page.touchscreen.tap(viewport.width / 2, viewport.height / 2);
      await expect(info.getByText("部隊3は未出撃です（先に出撃してください）")).toBeVisible();
      expect(await page.evaluate(() => window.e2eCommands)).toEqual([]);

      // Select squad 2, deploy it, and send it to the middle of the free map.
      await button(page, /^部隊2・/).tap();
      await expect(button(page, /^出撃/).getByText("出撃", { exact: true })).toBeVisible();
      await expect(button(page, /^部隊2・/)).toHaveAccessibleName(/次に出撃可/);
      await button(page, /^出撃/).tap();
      await expect(button(page, /^部隊2・戦士 1人/)).toBeVisible();
      await expect(button(page, /^増員/)).toBeDisabled(); // members are capped at 1
      await expect(button(page, /^部隊3・/)).toHaveAccessibleName(/次に出撃可/);
      const news = (await page.locator(".info-lasting").boundingBox())!;
      // The map leaves 12 px free below the news.
      const middle = (news.y + news.height + 12 + top) / 2;
      await page.touchscreen.tap(viewport.width / 2, middle);
      const commands = await page.evaluate(() => window.e2eCommands);
      expect(commands).toHaveLength(2);
      expect(commands[0]).toMatchObject({ type: "buy", squad: 2, node: "deploy" });
      expect(commands[1]).toMatchObject({ type: "move", squad: 2 });
      // Its middle is the guild, within a pixel or so.
      const { guild } = new Session({ seed: SEED, setup: resolveSetupPreset("squads_4") }).view();
      const { x, y } = commands[1]!.point!;
      expect(Math.max(Math.abs(x - guild.x), Math.abs(y - guild.y))).toBeLessThan(200);

      // The name is visible as text, not only an accessible name or a tooltip.
      // The same real input still sends the old internal bot kind/ownership commands.
      const iolite = button(page, /^アイオライト: OFF/);
      const name = iolite.getByText("アイオライト", { exact: true });
      await expect(name).toBeVisible();
      const nameBox = (await name.boundingBox())!;
      const switchBox = (await iolite.boundingBox())!;
      expect(nameBox.x).toBeGreaterThanOrEqual(switchBox.x);
      expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(switchBox.x + switchBox.width);
      expect(nameBox.y).toBeGreaterThanOrEqual(switchBox.y);
      expect(nameBox.y + nameBox.height).toBeLessThanOrEqual(switchBox.y + switchBox.height);
      await iolite.tap();
      const on = button(page, /^アイオライト: ON/);
      await expect(on).toHaveAttribute("aria-pressed", "true");
      await expect(button(page, /^部隊2・/)).toHaveAccessibleName(/アイオライトが操作中/);
      await expect(button(page, /^強化/)).toBeDisabled();
      await expect(button(page, /^強化/)).toHaveAccessibleName(/アイオライトが操作中/);
      // With an assignment active, touching the same map position does not send a move.
      await page.touchscreen.tap(viewport.width / 2, middle);
      await expect(
        info.getByText("部隊2はアイオライトが操作中です（オフにしてください）"),
      ).toBeVisible();
      await on.tap();
      await expect(iolite).toHaveAttribute("aria-pressed", "false");
      await expect(button(page, /^強化/)).toBeEnabled();

      await button(page, /^メニュー/).tap();
      const all = button(page, /^アイオライト 全部隊 ON/);
      await expect(all).toBeInViewport({ ratio: 1 });
      const allBox = (await all.boundingBox())!;
      expect(Math.min(allBox.width, allBox.height)).toBeGreaterThanOrEqual(40);
      await all.tap();
      await expect(button(page, /^アイオライト 全部隊 OFF/)).toBeVisible();
      await expect(page.locator(".squad-btn.goddess-on")).toHaveCount(4);
      await button(page, /^アイオライト 全部隊 OFF/).tap();
      await expect(all).toBeVisible();
      await expect(page.locator(".squad-btn.goddess-on")).toHaveCount(0);
      await button(page, /^メニュー/).tap();
      expect(await page.evaluate(() => window.e2eGoddessInputs)).toEqual([
        { type: "set_squad_adjutant", squad: 2, adjutant: { kind: "apprentice_goddess" } },
        { type: "set_squad_adjutant", squad: 2, adjutant: null },
        { type: "set_all_adjutants", adjutant: { kind: "apprentice_goddess" } },
        { type: "set_all_adjutants", adjutant: null },
      ]);
      await expect
        .poll(() => page.evaluate(() => window.e2eGoddessStates))
        .toEqual([
          [false, true, false, false],
          [false, false, false, false],
          [true, true, true, true],
          [false, false, false, false],
        ]);
      expect(await page.evaluate(() => window.e2eCommands)).toEqual(commands);

      // What only testing needs is nowhere, and neither is the seed.
      await expect(page.locator("#debug-panel")).toBeHidden();
      await expect(page.getByText(/fps/)).toHaveCount(0);
      expect(await page.locator("body").innerText()).not.toContain(String(SEED));
    });

    test("a finger that rests on a picture is told what it is, and buys nothing (#130)", async ({
      page,
    }) => {
      await page.addInitScript(recordCommands);
      await page.goto(`/?mode=debug&seed=${SEED}&setup=squads_4`);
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
    await page.goto("/");
    await answered;
    await page.getByRole("button", { name: "ランを始める" }).tap();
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
  await page.goto("/?mode=debug&seed=1&setup=squads_4");
  await button(page, /^アイオライト: OFF/).click();
  await expect(button(page, /^アイオライト: ON/)).toBeVisible();
  await page.mouse.click(500, 200);
  const notice = page
    .getByLabel("状況")
    .getByText("部隊1はアイオライトが操作中です（オフにしてください）");
  await expect(notice).toBeInViewport({ ratio: 1 });
  await expect(notice).toBeHidden({ timeout: 10_000 });
});

test("a slow press on the all-squad goddess control works while the numbers change (#258)", async ({
  page,
}) => {
  await page.goto("/?mode=debug&setup=squads_4&debug");
  await expect(page.getByText(/^\d+ fps$/)).toBeVisible();
  await button(page, /^メニュー/).click();
  await button(page, /^アイオライト 全部隊 ON/).click({ delay: 500 });
  await expect(button(page, /^アイオライト 全部隊 OFF/)).toBeVisible();
});

test("?debug shows the exact numbers and the log, and a normal page does not (#129)", async ({
  page,
}) => {
  await installFixedWorkerClock(page);
  // The forecast is a live row, not a persistent log entry. Pin the seed and
  // inspect the actual Worker snapshot at the first ordinary spawn forecast,
  // rather than relying on a transient row appearing within wall-clock time.
  await page.addInitScript(() => {
    const trace: Window["e2eForecast129"] = (window.e2eForecast129 = { latest: null });
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
      if (message.type === "start") {
        this.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
          if (event.data.type === "started" || event.data.type === "tick") {
            trace.latest = event.data.view;
          }
        });
        trace.advance = (ms) => {
          post.call(this, { type: "e2e_clock_advance", ms } as unknown as WorkerRequest);
          post.call(this, { type: "set_speed", speed: 1 });
        };
        post.call(this, { ...message, config: { ...message.config, seed: 1 } });
        return;
      }
      post.call(this, message);
    };
  });
  const firstForecast = async (reference: Session, legacyTick?: number) => {
    while (
      !reference.over() &&
      reference.tick() < 100 &&
      !reference.view().markers.some((marker) => !marker.swarm)
    )
      reference.stepOnce();
    const expected = reference.view();
    // Fixed historical debug fixture stays at tick 8. The current normal
    // battlefield can reserve a different first wave; use its real oracle.
    if (legacyTick !== undefined) expect(expected.tick).toBe(legacyTick);
    expect(expected.tick).toBeGreaterThan(0);
    const marker = expected.markers.find((marker) => !marker.swarm);
    expect(marker).toBeDefined();
    await expect.poll(() => page.evaluate(() => window.e2eForecast129.latest?.tick)).toBe(0);
    await page.evaluate((ms) => window.e2eForecast129.advance!(ms), expected.tick * MS_PER_TICK);
    await expect
      .poll(() => page.evaluate(() => window.e2eForecast129.latest?.tick))
      .toBe(expected.tick);
    expect(await page.evaluate(() => window.e2eForecast129.latest!.markers)).toEqual(
      expected.markers,
    );
    return { marker: marker!, tick: expected.tick };
  };
  const kills = page.getByText("撃破数");
  await page.goto("/?mode=debug&seed=1&setup=squads_4&debug");
  await expect(kills).toBeVisible();
  await expect(page.getByText(/^\d+ fps$/)).toBeVisible();
  const debug = await firstForecast(
    new Session({ seed: 1, setup: resolveSetupPreset("squads_4"), playMode: "debug" }),
    8,
  );
  const forecast = page.getByText(/^敵の出現予告/).first();
  await expect(forecast).toBeVisible();
  await expect(forecast).toContainText(`${debug.marker.count}体`);
  await expect(forecast).toContainText(
    `あと ${(((debug.marker.tick - debug.tick) * MS_PER_TICK) / 1000).toFixed(1)}秒`,
  );
  // Test parameters cannot activate debug details in normal mode, even with
  // the same actual ordinary forecast present in the normal Worker snapshot.
  await page.goto("/?mode=normal&setup=squads_4&debug");
  await page.getByRole("button", { name: "ランを始める" }).click();
  await expect(button(page, /^部隊1・/)).toBeVisible();
  await firstForecast(
    new Session({
      seed: 1,
      playMode: "normal",
      normalOrigin: normalOriginFromProfile(firstProfile()),
    }),
  );
  await expect(kills).toBeHidden();
  await expect(page.getByText(/^敵の出現予告/)).toHaveCount(0);
});
