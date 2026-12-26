import { EV_GUILD_HIT, EV_ARRIVE, EV_KILL, EV_REVIVE, type View } from "@g-iolite/core";
import {
  replaySession,
  Session,
  MS_PER_TICK,
  firstProfile,
  normalOriginFromProfile,
  normalRunStars,
  applyNormalRunResult,
  type WorkerRequest,
  type WorkerResponse,
} from "@g-iolite/session";
import { expect, test, type Page } from "@playwright/test";
import { installFixedWorkerClock } from "./fixedWorkerClock.js";

type Ended = Extract<WorkerResponse, { type: "ended" }>;

declare global {
  interface Window {
    pressure528: {
      latest: View | null;
      started: number;
      ended: Ended[];
      advance?: (ms: number) => void;
      setSpeed?: (speed: number) => void;
    };
  }
}

/** Real Worker, with only wall-clock advancement and seed pinned. */
function observe(): void {
  const state: Window["pressure528"] = (window.pressure528 = {
    latest: null,
    started: 0,
    ended: [],
  });
  const post = Worker.prototype.postMessage;
  const seen = new WeakSet<Worker>();
  Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
    if (!seen.has(this)) {
      seen.add(this);
      this.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
        const m = event.data;
        if (m.type === "started" || m.type === "tick" || m.type === "ended") state.latest = m.view;
        if (m.type === "started") state.started++;
        if (m.type === "ended") state.ended.push(m);
      });
    }
    if (message.type === "start") {
      let speed = message.config.speed ?? 1;
      state.setSpeed = (next) => {
        speed = next;
        post.call(this, { type: "set_speed", speed });
      };
      state.advance = (ms) => {
        post.call(this, { type: "e2e_clock_advance", ms } as unknown as WorkerRequest);
        post.call(this, { type: "set_speed", speed });
      };
      post.call(this, { ...message, config: { ...message.config, seed: 1 } });
      return;
    }
    post.call(this, message);
  };
}

async function setupClock(page: Page): Promise<void> {
  await installFixedWorkerClock(page);
  await page.addInitScript(observe);
}

async function ready(page: Page, count = 1): Promise<void> {
  await expect.poll(() => page.evaluate(() => window.pressure528.started)).toBe(count);
}

async function advance(page: Page, ms: number, tick: number): Promise<void> {
  await page.evaluate((delta) => window.pressure528.advance!(delta), ms);
  await expect
    .poll(() => page.evaluate(() => window.pressure528.latest!.tick), { timeout: 25_000 })
    .toBe(tick);
}

const result = (page: Page) => page.getByRole("dialog", { name: "ラン結果の内訳" });
const alerts = (page: Page) => page.locator(".info-alerts");

async function assertLossBreakdown(page: Page): Promise<Ended> {
  await expect(result(page)).toBeVisible();
  const ended = await page.evaluate(() => window.pressure528.ended.at(-1)!);
  const damage = ended.view.guild_damage!;
  expect(damage).toBeDefined();
  for (const [label, value] of [
    [
      ended.replay.setup.territory_rules === "normalized"
        ? "灯喰い拠点攻撃による耐久損失"
        : "灯喰い圧による耐久損失",
      damage.apex_loss,
    ],
    ["侵入による耐久損失", damage.intrusion_loss],
  ] as const) {
    await expect(
      result(page).getByText(label, { exact: true }).locator("xpath=following-sibling::*[1]"),
    ).toHaveText(String(value));
  }
  expect(replaySession(ended.replay)).toEqual({ result: ended.result, replay: ended.replay });
  return ended;
}

test("ordinary surviving contact, recurrent strikes, natural revival and later defeat (#606)", async ({
  page,
}) => {
  await setupClock(page);
  await page.goto("/");
  await page.getByRole("button", { name: "ランを始める" }).click();
  await ready(page);
  const profile = firstProfile();
  const oracle = new Session({
    seed: 1,
    playMode: "normal",
    normalOrigin: normalOriginFromProfile(profile),
  });
  let id = 0,
    arrivals = 0,
    repeated = 0,
    revived = false,
    killed = false,
    firstTick = 0,
    tick = 0;
  while (!oracle.over() && !killed) {
    const step = oracle.stepOnce();
    if (!id) {
      const hit = step.events.find((e) => e.kind === EV_GUILD_HIT && e.v3 > 0);
      if (!hit) continue;
      id = hit.v1;
      firstTick = hit.tick;
      expect(hit.v2).toBe(40);
      expect(hit.v3).toBe(40);
      expect(step.view.adventurers[0]!.downed).toBe(true);
    }
    arrivals += step.events.filter((e) => e.kind === EV_ARRIVE && e.v1 === id).length;
    const hit = step.events.find(
      (e) => e.kind === EV_GUILD_HIT && e.v1 === id && e.tick > firstTick,
    );
    const first = step.view.tick === firstTick + 1;
    const repeat = !!hit && !repeated;
    if (repeat) {
      repeated = hit!.tick;
      expect(repeated - firstTick).toBe(10);
    }
    const revival = !revived && step.events.some((e) => e.kind === EV_REVIVE);
    if (revival) revived = true;
    killed = step.events.some((e) => e.kind === EV_KILL && e.v1 === id);
    if (first || repeat || revival || killed) {
      await advance(page, (step.view.tick - tick) * MS_PER_TICK, step.view.tick);
      tick = step.view.tick;
      expect(await page.evaluate(() => window.pressure528.latest)).toEqual(step.view);
      if (first || repeat) expect(step.view.enemies.some((e) => e.id === id)).toBe(true);
      if (first) {
        await expect(alerts(page)).toContainText("侵入被害あり");
        await expect(alerts(page)).not.toContainText("灯喰い圧");
      }
      if (revival) expect(step.view.adventurers[0]!.downed).toBe(false);
      if (killed) expect(step.view.enemies.some((e) => e.id === id)).toBe(false);
      await expect(page.locator(".buy-btn:visible")).toHaveCount(0);
    }
  }
  expect(firstTick).toBe(144);
  expect(arrivals).toBe(1);
  expect(repeated).toBe(154);
  expect(revived).toBe(true);
  expect(killed).toBe(true);
  while (!oracle.over()) oracle.stepOnce();
  await page.evaluate(() => window.pressure528.advance!(1000000));
  const ended = await assertLossBreakdown(page);
  expect(ended.result).toEqual(oracle.result());
  expect(ended.replay).toEqual(oracle.replay());
  expect(ended.replay.setup.guild_attack_rules).toBe("persistent");
  expect(ended.view.guild_durability).toBe(0);
  expect(ended.view.guild_damage?.apex_loss).toBe(0);
  expect(ended.view.guild_damage?.intrusion_loss).toBe(4000);
  expect(normalRunStars(ended.result, ended.replay)?.total).toBe(3);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("g-iolite.profile")!))).toEqual(
    applyNormalRunResult(profile, ended.result, ended.replay),
  );
  await expect(result(page).getByRole("button", { name: "リプレイ保存" })).toHaveCount(0);
  await result(page).getByRole("button", { name: "地図を見る" }).click();
  await page.getByRole("button", { name: "結果内訳" }).click();
  await assertLossBreakdown(page);
});

test("debug mixed pressure remains legible across widths, hidden catch-up and restart (#528)", async ({
  page,
}) => {
  await setupClock(page);
  await page.addInitScript(() =>
    localStorage.setItem("g-iolite.profile", "preserve debug isolation"),
  );
  await page.goto("/?mode=debug&setup=default&seed=1");
  await ready(page);
  // Actual Session seed 1: a standing Hikui and a recent positive intrusion hit.
  await advance(page, 217200, 2172);
  await expect(alerts(page)).toContainText("灯喰い圧 2/秒");
  await expect(alerts(page)).toContainText("侵入被害あり");
  await expect(alerts(page)).toHaveAttribute("role", "status");
  for (const [width, height] of [
    [360, 800],
    [412, 800],
    [780, 360],
    [1280, 720],
  ] as const) {
    await page.setViewportSize({ width, height });
    const boxes = await page.evaluate(() => {
      const alert = document.querySelector(".info-alert")!;
      const control = document.querySelector("#control-panel")!;
      const rect = alert.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        bottom: rect.bottom,
        controlTop: control.getBoundingClientRect().top,
        scroll: alert.scrollWidth,
        client: alert.clientWidth,
      };
    });
    expect(boxes.left).toBeGreaterThanOrEqual(0);
    expect(boxes.right).toBeLessThanOrEqual(width);
    expect(boxes.bottom).toBeLessThan(boxes.controlTop);
    expect(boxes.scroll).toBeLessThanOrEqual(boxes.client + 1);
  }
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
    window.pressure528.setSpeed!(4);
  });
  await advance(page, 1000, 2212);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const view = await page.evaluate(() => window.pressure528.latest!);
  expect(view.guild_damage?.apex_loss).toBeGreaterThan(0);
  await expect(alerts(page)).toContainText(
    `灯喰い圧 ${view.guild_damage!.apex_pressure_per_second}/秒`,
  );
  if (view.tick - view.guild_damage!.last_intrusion_tick < 40)
    await expect(alerts(page)).toContainText("侵入被害あり");
  else await expect(alerts(page)).not.toContainText("侵入被害あり");

  await page.evaluate(() => window.pressure528.advance!(1000000));
  const ended = await assertLossBreakdown(page);
  const damage = ended.view.guild_damage!;
  expect(damage.apex_loss).toBeGreaterThan(0);
  expect(damage.intrusion_loss).toBeGreaterThan(0);
  expect(damage.apex_loss + damage.intrusion_loss).toBe(10000);
  await expect(result(page).getByRole("button", { name: "リプレイ保存" })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("g-iolite.profile"))).toBe(
    "preserve debug isolation",
  );
  await result(page).getByRole("button", { name: "もう一度遊ぶ" }).click();
  await ready(page, 2);
  expect(await page.evaluate(() => window.pressure528.latest!.guild_damage)).toEqual({
    apex_pressure_per_second: 0,
    apex_loss: 0,
    intrusion_loss: 0,
    last_intrusion_tick: -1,
  });
  await expect(alerts(page)).not.toContainText("侵入被害あり");
  await expect(alerts(page)).not.toContainText("灯喰い圧");
});
