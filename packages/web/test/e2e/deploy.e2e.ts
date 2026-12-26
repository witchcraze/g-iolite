import { RUN_TICKS, runSim } from "@g-iolite/core";
import {
  MS_PER_TICK,
  defaultChart,
  firstProfile,
  Session,
  adjutantKindForPreset,
  normalOriginFromProfile,
  runFromProfile,
  replaySession,
  resolveSetupPreset,
  normalRunStars,
} from "@g-iolite/session";
import type {
  CommandInput,
  WorkerRequest,
  WorkerResponse,
  SessionRejection,
} from "@g-iolite/session";
import { expect, test } from "@playwright/test";
import { installFixedWorkerClock } from "./fixedWorkerClock.js";

type State = Extract<WorkerResponse, { type: "started" | "tick" }>;
type Ack = Extract<WorkerResponse, { type: "command_ack" }>;
type Ended = Extract<WorkerResponse, { type: "ended" }>;

/** Hooks real Worker messages to check the exact intention and resulting state. */
declare global {
  interface Window {
    e2eDeploy: {
      commands: CommandInput[];
      acks: Ack[];
      rejections: SessionRejection[];
      state: State | null;
      pauses: number[];
      ended: boolean;
      finished: Ended | null;
      adjutants?: readonly boolean[];
    };
    e2eScaleAdjutants?: readonly boolean[];
    e2eFinishDeployment: (() => void) | null;
    e2eAdvanceDeploymentClock?: (ms: number) => void;
    e2eAdvanceUntilDown: ((squad: number) => void) | null;
  }
}

/**
 * Let the real Worker run only while waiting for a purchase to take effect.
 * An unassisted members_2 run at 4x can end in about 13 seconds of wall time;
 * slow headless UI actions must not advance it to the end before the next buy.
 * This changes only the test clock (and an optional fixed normal-run seed),
 * not the production setup or commands.
 */
function traceDeployment(options?: number | { fixedClock: boolean; seed?: number }): void {
  const fixedClock = typeof options === "object" && options.fixedClock;
  const seed = typeof options === "number" ? options : options?.seed;
  const trace: Window["e2eDeploy"] = (window.e2eDeploy = {
    commands: [],
    acks: [],
    rejections: [],
    state: null,
    pauses: [],
    ended: false,
    finished: null,
  });
  window.e2eFinishDeployment = null;
  window.e2eAdvanceUntilDown = null;
  const send = Worker.prototype.postMessage;
  let goal: { squad: number; members: number } | { tick: number } | { downedSquad: number } | null =
    null;
  const speed = (worker: Worker, value: number) =>
    send.call(worker, { type: "set_speed", speed: value } satisfies WorkerRequest);
  Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
    if (message.type === "start") {
      window.e2eFinishDeployment = () => speed(this, 60);
      if (fixedClock) {
        // The 8-squad fixture explicitly advances the mounted Worker's clock.
        window.e2eAdvanceDeploymentClock = (ms) => {
          send.call(this, { type: "e2e_clock_advance", ms } as unknown as WorkerRequest);
          // Wake the real host's poll at the new clock boundary without
          // changing speed. Do not depend on native interval scheduling.
          speed(this, 1);
        };
      }
      window.e2eAdvanceUntilDown = (squad) => {
        goal = { downedSquad: squad };
        speed(this, 4);
      };
      this.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
        const data = event.data;
        if (data.type === "command_ack") trace.acks.push(data);
        if (data.type === "started" || data.type === "adjutant_state")
          trace.adjutants = data.adjutantSquads;
        if (data.type === "ended") {
          trace.ended = true;
          trace.finished = data;
        }
        if (data.type === "tick" || data.type === "ended") {
          trace.rejections.push(...(data.rejections ?? []));
        }
        if (data.type === "started" || data.type === "tick") {
          trace.state = data;
          const reached =
            goal !== null &&
            ("members" in goal
              ? data.view.squads[goal.squad - 1]!.members >= goal.members
              : "tick" in goal
                ? data.tick >= goal.tick
                : data.view.squads[goal.downedSquad - 1]!.downed > 0);
          if (reached) {
            goal = null;
            trace.pauses.push(data.tick);
            if (!fixedClock) speed(this, 0.001);
          }
        }
      });
      send.call(this, {
        ...message,
        config: {
          ...message.config,
          ...(seed === undefined ? {} : { seed }),
          speed: fixedClock ? 1 : 0.001,
        },
      });
      return;
    }
    // Forward the actual UI command before advancing the clock. The Worker
    // itself accepts, spends TP, deploys/recruits and emits the new View.
    send.call(this, message);
    if (message.type === "command") {
      const cmd = message.command;
      trace.commands.push(cmd);
      if (cmd.type === "buy" && (cmd.node === "deploy" || cmd.node === "recruit")) {
        goal = {
          squad: cmd.squad,
          members: (trace.state?.view.squads[cmd.squad - 1]?.members ?? 0) + 1,
        };
        if (!fixedClock) speed(this, 1);
      } else if (cmd.type === "buy" && (cmd.node === "upgrade" || cmd.node === "revive")) {
        goal = { tick: trace.state!.tick + 1 };
        if (!fixedClock) speed(this, 1);
      }
    }
    if (
      (message.type === "set_squad_adjutant" && message.adjutant !== null) ||
      (message.type === "set_assigned_goddesses" && message.enabled && message.squad !== undefined)
    ) {
      goal = { squad: message.squad!, members: 1 };
      if (!fixedClock) speed(this, 1);
    }
  };
}

test("one purchase button deploys then recruits; the assigned goddess can deploy next (#388)", async ({
  page,
}) => {
  await page.addInitScript(traceDeployment);
  await page.goto("/?mode=debug&seed=2&setup=members_2");
  const squad = (id: number) => page.getByRole("button", { name: new RegExp(`^部隊${id}・`) });
  const purchase = () => page.locator(".buy-btn").first();
  await expect(squad(2)).toHaveAccessibleName(/未出撃.*次に出撃可/);
  const initial = await page.evaluate(() => window.e2eDeploy.state!.view);
  expect(initial.loot).toBe(300);
  expect(initial.squads.map((s) => s.members)).toEqual([1, 0, 0, 0]);
  await squad(3).click();
  await expect(purchase()).toBeDisabled();
  await squad(2).click();
  await expect(purchase()).toHaveAccessibleName(/^出撃/);
  await expect(purchase().getByText("出撃", { exact: true })).toBeVisible();
  const initialBox = await purchase().boundingBox();
  await purchase().click();
  await expect
    .poll(() => page.evaluate(() => window.e2eDeploy.acks))
    .toMatchObject([{ queued: true }]);
  await expect(squad(2)).toHaveAccessibleName(/戦士 1人/);
  await expect.poll(() => page.evaluate(() => window.e2eDeploy.pauses.length)).toBe(1);
  const deployed = await page.evaluate(() => window.e2eDeploy.state!.view);
  expect(deployed.squads.map((s) => s.members)).toEqual([1, 1, 0, 0]);
  expect(deployed.loot).toBe(initial.loot - initial.deploy_cost);
  await expect(purchase()).toHaveAccessibleName(/^増員/);
  await expect(purchase()).toBeEnabled();
  expect(await purchase().boundingBox()).toEqual(initialBox);
  await purchase().click();
  await expect
    .poll(() => page.evaluate(() => window.e2eDeploy.acks))
    .toMatchObject([{ queued: true }, { queued: true }]);
  await expect(squad(2)).toHaveAccessibleName(/戦士 2人/);
  await expect.poll(() => page.evaluate(() => window.e2eDeploy.pauses.length)).toBe(2);
  const recruited = await page.evaluate(() => window.e2eDeploy.state!.view);
  expect(recruited.squads.map((s) => s.members)).toEqual([1, 2, 0, 0]);
  expect(recruited.loot).toBe(deployed.loot - deployed.recruit_cost);
  await expect(purchase()).toHaveAccessibleName(/^増員.*上限/);
  await expect(purchase()).toBeDisabled();
  expect(await page.evaluate(() => window.e2eDeploy.commands)).toEqual([
    { type: "buy", squad: 2, node: "deploy" },
    { type: "buy", squad: 2, node: "recruit" },
  ]);
  await squad(3).click();
  await expect(purchase()).toHaveAccessibleName(/^出撃/);
  await page
    .getByRole("button", { name: /^アイオライト: OFF/ })
    .first()
    .click();
  await expect(purchase()).toBeDisabled();
  await expect(purchase()).toHaveAccessibleName(/操作中/);
  // The actual Worker advances and the assigned goddess purchases its first member.
  await expect(squad(3)).toHaveAccessibleName(/戦士 1人/, { timeout: 10_000 });
  await expect(squad(4)).toHaveAccessibleName(/次に出撃可/);
  await expect(purchase()).toHaveAccessibleName(/^増員/);
  await expect(purchase()).toBeDisabled();
  const trace = await page.evaluate(() => window.e2eDeploy);
  expect(trace.state?.view.squads.map((s) => s.deployed)).toEqual([true, true, true, false]);
  expect(trace.state?.view.squads.map((s) => s.members)).toEqual([1, 2, 1, 0]);
  expect(trace.state?.view.loot).toBe(recruited.loot - recruited.deploy_cost);
  expect(trace.pauses).toHaveLength(3);
  expect(trace.commands).toHaveLength(2);
  expect(trace.rejections).toEqual([]);
  expect(trace.ended).toBe(false);
});

test("squads_4: the real one-member stage deploys in order by person and goddess (#134)", async ({
  page,
}) => {
  const saved = JSON.stringify({ schema_version: 2, stars: 777, opened: [], formation: null });
  await page.addInitScript((text) => localStorage.setItem("g-iolite.profile", text), saved);
  await page.addInitScript(traceDeployment);
  await page.goto("/?mode=debug&seed=2&setup=squads_4");
  const squad = (id: number) => page.getByRole("button", { name: new RegExp(`^部隊${id}・`) });
  const purchase = () => page.locator(".buy-btn").first();
  const view = () => page.evaluate(() => window.e2eDeploy.state!.view);
  await expect(squad(2)).toHaveAccessibleName(/未出撃.*次に出撃可/);
  const initial = await view();
  expect(initial.squad_limit).toBe(1);
  expect(initial.loot).toBe(300);
  expect(initial.squads.map((q) => q.members)).toEqual([1, 0, 0, 0]);

  await squad(3).click();
  await expect(purchase()).toBeDisabled();
  await expect(purchase()).toHaveAccessibleName(/先に部隊2を出撃/);
  await expect(page.locator(".buy-btn").nth(1)).toBeDisabled();
  expect(await page.evaluate(() => window.e2eDeploy.commands)).toEqual([]);
  await squad(2).click();
  await expect(purchase()).toHaveAccessibleName(/^出撃/);
  await purchase().click();
  await expect(squad(2)).toHaveAccessibleName(/戦士 1人/);
  await expect.poll(() => page.evaluate(() => window.e2eDeploy.pauses.length)).toBe(1);
  const two = await view();
  expect(two.loot).toBe(initial.loot - initial.deploy_cost);
  await expect(purchase()).toHaveAccessibleName(/^増員.*上限/);
  await expect(purchase()).toBeDisabled();

  await squad(3).click();
  await expect(purchase()).toHaveAccessibleName(/^出撃/);
  await page
    .getByRole("button", { name: /^アイオライト: OFF/ })
    .first()
    .click();
  await expect(purchase()).toBeDisabled();
  await expect(squad(3)).toHaveAccessibleName(/戦士 1人/, { timeout: 10_000 });
  await expect.poll(() => page.evaluate(() => window.e2eDeploy.pauses.length)).toBe(2);
  const three = await view();
  expect(three.loot).toBe(two.loot - two.deploy_cost);
  await expect(purchase()).toBeDisabled();
  await page
    .getByRole("button", { name: /^アイオライト: ON/ })
    .first()
    .click();
  await expect(purchase()).toHaveAccessibleName(/^増員.*上限/);
  await expect(purchase()).toBeDisabled();

  await squad(4).click();
  await expect(purchase()).toHaveAccessibleName(/^出撃/);
  await purchase().click();
  await expect(squad(4)).toHaveAccessibleName(/戦士 1人/);
  await expect.poll(() => page.evaluate(() => window.e2eDeploy.pauses.length)).toBe(3);
  const trace = await page.evaluate(() => window.e2eDeploy);
  expect(trace.state?.view.squads.map((q) => q.members)).toEqual([1, 1, 1, 1]);
  expect(trace.state?.view.squads.map((q) => q.deployed)).toEqual([true, true, true, true]);
  expect(trace.state?.view.loot).toBe(three.loot - three.deploy_cost);
  expect(trace.commands).toEqual([
    { type: "buy", squad: 2, node: "deploy" },
    { type: "buy", squad: 4, node: "deploy" },
  ]);
  expect(trace.rejections).toEqual([]);
  await expect(purchase()).toHaveAccessibleName(/^増員.*上限/);
  await expect(purchase()).toBeDisabled();
  expect(trace.ended).toBe(false);

  await page.evaluate(() => window.e2eFinishDeployment!());
  await expect(page.getByRole("dialog", { name: "ラン結果の内訳" })).toBeVisible({
    timeout: 40_000,
  });
  const result = page.getByRole("dialog", { name: "ラン結果の内訳" });
  await expect(result.getByRole("heading", { name: "MP", exact: true })).toHaveCount(0);
  await expect(result.getByRole("button", { name: "編成画面へ" })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("g-iolite.profile"))).toBe(saved);
  const finished = await page.evaluate(() => window.e2eDeploy.finished!);
  expect(finished.replay.play_mode).toBe("debug");
  expect(finished.replay.setup).toEqual(resolveSetupPreset("squads_4"));
  expect(
    runSim({ seed: finished.replay.seed, setup: finished.replay.setup }, finished.replay.commands),
  ).toEqual(finished.result);
  expect(replaySession(finished.replay).result).toEqual(finished.result);
});

test("normal stage-three chart opens member growth and starts all squads at full size (#596)", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "g-iolite.profile",
      JSON.stringify({
        schema_version: 2,
        stars: 3000,
        opened: ["squads_2", "squads_3", "squads_4"],
        formation: null,
      }),
    );
  });
  await installFixedWorkerClock(page);
  await page.addInitScript(traceDeployment, { fixedClock: true, seed: 2 });
  await page.goto("/");
  const formation = page.getByRole("dialog", { name: "編成画面" });
  for (const id of ["squad_limit_up_1", "squad_limit_up_2"]) {
    const item = formation.locator(`[data-item="${id}"]`);
    await item.getByRole("button", { name: /開ける/ }).click();
    await expect(item).toHaveAttribute("data-status", "open");
  }
  await expect(formation.locator('[data-item="start_loot_up_1"]')).toHaveCount(0);
  await expect(formation.locator('[data-item="income_up_1"]')).toHaveCount(0);
  await expect(formation.getByRole("group", { name: "MP（メガミックポイント）" })).toHaveText(
    "MP：2985",
  );
  await expect(formation.locator("#formation-party-summary")).toHaveText(
    "開始編成：4部隊 × 3人・合計12人",
  );
  await formation.getByRole("button", { name: "ランを始める" }).press("Enter");
  await expect.poll(() => page.evaluate(() => window.e2eDeploy.state?.type)).toBe("started");
  const initial = await page.evaluate(() => window.e2eDeploy.state!.view);
  expect(initial.economy_rules).toBe("none");
  expect(initial.ability_rules).toBe("lineage_passive");
  expect(initial.loot).toBe(0);
  expect(initial.squad_limit).toBe(3);
  expect(initial.squads.map((q) => q.members)).toEqual([3, 3, 3, 3]);
  await expect(page.getByRole("button", { name: /^部隊2・.*3人/ })).toBeVisible();
  await page.getByRole("button", { name: /^部隊2・/ }).click();
  await expect(page.locator(".buy-btn:visible")).toHaveCount(0);
  await expect(page.locator(".ability-tp-btn:visible")).toHaveCount(0);
  expect(await page.evaluate(() => window.e2eDeploy.commands)).toEqual([]);
});

test("income_up_1: real stage-three TP income, member limit, upgrade and revival (#135)", async ({
  page,
}) => {
  const saved = JSON.stringify({ schema_version: 2, stars: 777, opened: [], formation: null });
  await page.addInitScript((text) => localStorage.setItem("g-iolite.profile", text), saved);
  await page.addInitScript(traceDeployment);
  await page.goto("/?mode=debug&seed=2&setup=income_up_1");
  const squad = (id: number) => page.getByRole("button", { name: new RegExp(`^部隊${id}・`) });
  const purchase = () => page.locator(".buy-btn").first();
  const upgrade = page.getByRole("button", { name: /^強化/ });
  const revive = page.getByRole("button", { name: /^その場の復活/ });
  const view = () => page.evaluate(() => window.e2eDeploy.state!.view);
  const paused = (n: number) =>
    expect.poll(() => page.evaluate(() => window.e2eDeploy.pauses.length)).toBe(n);
  await expect(squad(2)).toHaveAccessibleName(/未出撃.*次に出撃可/);
  const initial = await view();
  expect(initial.tick).toBe(0);
  expect(initial.loot).toBe(600);
  expect(initial.squad_limit).toBe(3);
  expect(initial.squads.map((q) => q.members)).toEqual([1, 0, 0, 0]);

  await squad(2).click();
  await expect(upgrade).toBeDisabled();
  await expect(revive).toBeDisabled();
  await expect(purchase()).toHaveAccessibleName(/^出撃/);
  await purchase().click();
  await paused(1);
  const two = await view();
  let spent = initial.deploy_cost;
  expect(two.squads[1]!.members).toBe(1);
  expect(two.loot).toBe(Math.trunc(600 + two.tick / 2 - spent));
  for (const n of [2, 3]) {
    await expect(purchase()).toHaveAccessibleName(/^増員/);
    const before = await view();
    await purchase().click();
    await paused(n);
    const after = await view();
    spent += before.recruit_cost;
    expect(after.squads[1]!.members).toBe(n);
    expect(after.loot).toBe(Math.trunc(600 + after.tick / 2 - spent));
  }
  await expect(purchase()).toHaveAccessibleName(/^増員.*上限/);
  await expect(purchase()).toBeDisabled();
  const beforeUpgrade = await view();
  const levels = beforeUpgrade.adventurers.filter((a) => a.squad === 2).map((a) => a.stage);
  await upgrade.click();
  await paused(4);
  const upgraded = await view();
  spent += beforeUpgrade.squads[1]!.upgrade_cost;
  expect(upgraded.adventurers.filter((a) => a.squad === 2).map((a) => a.stage)).toEqual(
    levels.map((lv) => lv + 1),
  );
  expect(upgraded.loot).toBe(Math.trunc(600 + upgraded.tick / 2 - spent));

  // Now let the actual combat produce a downed adventurer. Pause only on
  // the real View, before recovery time elapses, then exercise the UI revive.
  await squad(1).click();
  await expect(revive).toBeDisabled();
  await page.evaluate(() => window.e2eAdvanceUntilDown!(1));
  await expect
    .poll(() => page.evaluate(() => window.e2eDeploy.pauses.length), { timeout: 25_000 })
    .toBe(5);
  const downed = await view();
  expect(downed.squads[0]!.downed).toBe(1);
  expect(downed.squads[0]!.deployed).toBe(true);
  expect(downed.loot).toBeGreaterThanOrEqual(downed.revive_cost);
  await expect(revive).toBeEnabled();
  await revive.click();
  await paused(6);
  const trace = await page.evaluate(() => window.e2eDeploy);
  expect(trace.state?.view.squads[0]!.downed).toBe(0);
  expect(trace.commands).toEqual([
    { type: "buy", squad: 2, node: "deploy" },
    { type: "buy", squad: 2, node: "recruit" },
    { type: "buy", squad: 2, node: "recruit" },
    { type: "buy", squad: 2, node: "upgrade" },
    { type: "buy", squad: 1, node: "revive" },
  ]);
  expect(trace.rejections).toEqual([]);
  expect(trace.ended).toBe(false);
  await page.evaluate(() => window.e2eFinishDeployment!());
  const dialog = page.getByRole("dialog", { name: "ラン結果の内訳" });
  await expect(dialog).toBeVisible({ timeout: 40_000 });
  await expect(dialog.getByRole("heading", { name: "MP", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("g-iolite.profile"))).toBe(saved);
  const finished = await page.evaluate(() => window.e2eDeploy.finished!);
  expect(finished.replay.play_mode).toBe("debug");
  expect(finished.replay.setup).toEqual(resolveSetupPreset("income_up_1"));
  expect(finished.result.record.loot_time_centi).toBe(finished.result.end_tick * 50);
  expect(finished.result.record.loot_spent.find((x) => x.node === "revive")).toMatchObject({
    count: 1,
    loot_centi: downed.revive_cost * 100,
  });
  expect(
    runSim({ seed: finished.replay.seed, setup: finished.replay.setup }, finished.replay.commands),
  ).toEqual(finished.result);
  expect(replaySession(finished.replay).result).toEqual(finished.result);
});

const trialRows = [
  {
    name: "jobs_bronze",
    labels: ["戦士", "弓使い", "魔法使い", "僧侶"],
    jobs: ["warrior", "archer", "mage", "priest"],
  },
  {
    name: "jobs_silver",
    labels: ["重騎士", "狩人", "魔導士", "司祭"],
    jobs: ["knight", "ranger", "sorcerer", "bishop"],
  },
  {
    name: "jobs_gold",
    labels: ["聖騎士", "弓聖", "大魔導士", "大司祭"],
    jobs: ["paladin", "bowmaster", "archmage", "saint"],
  },
] as const;

for (const { name, labels, jobs } of trialRows) {
  test(`${name}: all four trial jobs run via real UI/Worker, replay without saving (#52)`, async ({
    page,
  }) => {
    const saved = JSON.stringify({
      schema_version: 2,
      stars: 777,
      opened: [],
      formation: null,
    });
    await page.addInitScript((text) => localStorage.setItem("g-iolite.profile", text), saved);
    await page.addInitScript(traceDeployment);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`/?mode=debug&seed=1&setup=${name}`);

    const squad = (id: number) => page.getByRole("button", { name: new RegExp(`^部隊${id}・`) });
    const purchase = () => page.locator(".buy-btn").first();
    await expect(squad(1)).toHaveAccessibleName(new RegExp(labels[0]));
    await expect(squad(2)).toHaveAccessibleName(/未出撃.*次に出撃可/);
    const initial = await page.evaluate(() => window.e2eDeploy.state!.view);
    expect(initial.loot).toBe(600);
    expect(initial.squads.map((q) => q.members)).toEqual([2, 0, 0, 0]);
    expect(initial.adventurers.map((a) => a.job)).toEqual(jobs.slice(0, 2));
    for (let id = 1; id <= 4; id++) {
      await expect(squad(id)).toHaveAccessibleName(new RegExp(labels[id - 1]!));
      await expect(
        squad(id).locator(`.icon-${["warrior", "archer", "mage", "priest"][id - 1]}`),
      ).toHaveCount(1);
    }
    for (let id = 2; id <= 4; id++) {
      await squad(id).click();
      await expect(purchase()).toHaveAccessibleName(/^出撃/);
      await purchase().click();
      await expect(squad(id)).toHaveAccessibleName(new RegExp(`${labels[id - 1]} 1人`));
      await expect.poll(() => page.evaluate(() => window.e2eDeploy.pauses.length)).toBe(id - 1);
      const view = await page.evaluate(() => window.e2eDeploy.state!.view);
      expect(view.adventurers.filter((a) => a.squad === id).map((a) => a.job)).toEqual([
        jobs[id - 1],
      ]);
    }

    const trace = await page.evaluate(() => window.e2eDeploy);
    expect(trace.state?.view.squads.map((q) => q.deployed)).toEqual([true, true, true, true]);
    expect(trace.commands).toEqual(
      [2, 3, 4].map((id) => ({ type: "buy", squad: id, node: "deploy" })),
    );
    expect(trace.rejections).toEqual([]);
    await page.evaluate(() => window.e2eFinishDeployment!());
    const result = page.getByRole("dialog", { name: "ラン結果の内訳" });
    await expect(result).toBeVisible({ timeout: 40_000 });
    await expect(result.getByRole("heading", { name: "MP", exact: true })).toHaveCount(0);
    await expect(result.getByRole("button", { name: "編成画面へ" })).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("g-iolite.profile"))).toBe(saved);
    const finished = await page.evaluate(() => window.e2eDeploy.finished!);
    expect(finished.replay.setup).toEqual(resolveSetupPreset(name));
    expect(
      runSim(
        { seed: finished.replay.seed, setup: finished.replay.setup },
        finished.replay.commands,
      ),
    ).toEqual(finished.result);
    expect(replaySession(finished.replay).result).toEqual(finished.result);
    expect(errors).toEqual([]);
  });
}

for (const viewport of [
  { width: 360, height: 640 },
  { width: 1280, height: 800 },
]) {
  test.describe(`8 squad trial ${viewport.width}px (#433)`, () => {
    test.use({ viewport, hasTouch: viewport.width === 360, isMobile: viewport.width === 360 });
    test("all eight named/numbered controls are reachable, deploy sequentially, and use the real Worker", async ({
      page,
    }) => {
      const saved = JSON.stringify({ schema_version: 2, stars: 777, opened: [], formation: null });
      await page.addInitScript((text) => localStorage.setItem("g-iolite.profile", text), saved);
      await installFixedWorkerClock(page);
      await page.addInitScript(traceDeployment, { fixedClock: true });
      await page.goto("/?mode=debug&seed=2&setup=squads_8_trial");
      const squad = (id: number) => page.getByRole("button", { name: new RegExp(`^部隊${id}・`) });
      const purchase = () => page.locator(".buy-btn").first();
      const view = () => page.evaluate(() => window.e2eDeploy.state!.view);
      const advanceTicks = async (ticks = 1) => {
        const prior = (await view()).tick;
        await page.evaluate((ms) => window.e2eAdvanceDeploymentClock!(ms), ticks * MS_PER_TICK);
        await expect.poll(async () => (await view()).tick).toBe(prior + ticks);
      };
      const oracle = new Session({
        seed: 2,
        setup: resolveSetupPreset("squads_8_trial"),
        playMode: "debug",
      });
      await expect(squad(1)).toHaveAccessibleName(/戦士 2人/);
      await expect(page.locator(".squad-btn:visible")).toHaveCount(8);
      const first = await view();
      expect(first.squads.map((q) => q.members)).toEqual([2, 0, 0, 0, 0, 0, 0, 0]);
      expect(first.loot).toBe(600);
      expect(first.tick).toBe(0);
      // A distant slot can scroll into view and still cannot skip earlier slots.
      await squad(8).click();
      await expect(squad(8)).toHaveAttribute("aria-pressed", "true");
      await expect(purchase()).toBeDisabled();
      const box = await squad(8).boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
      expect(box!.width).toBeGreaterThanOrEqual(40);
      expect(box!.height).toBeGreaterThanOrEqual(40);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        viewport.width,
      );
      for (let q = 2; q <= 7; q++) {
        await squad(q).click();
        await expect(purchase()).toBeEnabled();
        await expect(purchase()).toHaveAccessibleName(/^出撃/);
        const before = await view();
        await purchase().click();
        await expect.poll(() => page.evaluate(() => window.e2eDeploy.acks.length)).toBe(q - 1);
        expect(await page.evaluate(() => window.e2eDeploy.acks.at(-1))).toMatchObject({
          queued: true,
          scheduledTick: before.tick,
        });
        await advanceTicks();
        expect(oracle.enqueue({ type: "buy", squad: q, node: "deploy" }).queued).toBe(true);
        oracle.stepOnce();
        await expect.poll(async () => (await view()).squads[q - 1]!.members).toBe(1);
        await expect.poll(() => page.evaluate(() => window.e2eDeploy.pauses.length)).toBe(q - 1);
        const after = await view();
        expect(after.next_deploy_squad).toBe(q + 1);
        expect(after.loot).toBe(before.loot - before.deploy_cost);
      }
      expect(await view()).toEqual(oracle.view());
      await squad(8).click();
      // The actual goddess assigned to squad 8 can deploy its slot and locks manual purchases.
      await page.getByRole("button", { name: /^女神: OFF/ }).click();
      await expect(purchase()).toBeDisabled();
      await expect.poll(() => page.evaluate(() => window.e2eDeploy.adjutants?.[7])).toBe(true);
      // Determine the first actual deployment boundary from the same Node
      // Session. The browser Worker progresses independently to that exact
      // tick; neither its commands nor its View is replaced. Preserve the
      // previous 15-second (1x) logical decision limit.
      oracle.setSquadAdjutant(8, { kind: adjutantKindForPreset("squads_8_trial") });
      const goddessStart = oracle.tick();
      while (oracle.tick() < goddessStart + 150 && oracle.view().squads[7]!.members === 0)
        oracle.stepOnce();
      expect(oracle.view().squads[7]!.members).toBe(1);
      await advanceTicks(oracle.tick() - goddessStart);
      expect(await view()).toEqual(oracle.view());
      expect((await view()).squads[7]!.members).toBe(1);
      expect(await page.evaluate(() => window.e2eDeploy.pauses.length)).toBe(7);
      expect((await view()).next_deploy_squad).toBe(0);
      await page.getByRole("button", { name: /^女神: ON/ }).click();
      await expect.poll(() => page.evaluate(() => window.e2eDeploy.adjutants?.[7])).toBe(false);
      oracle.setSquadAdjutant(8, null);
      await expect(purchase()).toBeEnabled();
      // High squad individual purchase and result replay via production Worker.
      const beforeRecruit = await view();
      await purchase().click();
      await expect.poll(() => page.evaluate(() => window.e2eDeploy.acks.length)).toBe(7);
      expect(await page.evaluate(() => window.e2eDeploy.acks.at(-1))).toMatchObject({
        queued: true,
        scheduledTick: beforeRecruit.tick,
      });
      await advanceTicks();
      expect(oracle.enqueue({ type: "buy", squad: 8, node: "recruit" }).queued).toBe(true);
      oracle.stepOnce();
      expect(await view()).toEqual(oracle.view());
      await expect.poll(async () => (await view()).squads[7]!.members).toBe(2);
      expect(await page.evaluate(() => window.e2eDeploy.pauses.length)).toBe(8);
      expect(
        await page.evaluate(() => window.e2eDeploy.commands.map((c) => [c.squad, c.node])),
      ).toEqual([...Array.from({ length: 6 }, (_, i) => [2 + i, "deploy"]), [8, "recruit"]]);
      // Request enough logical time for the actual run to reach any terminal
      // outcome. Existing Worker catch-up chunk limits remain in force.
      await page.evaluate(
        (ms) => window.e2eAdvanceDeploymentClock!(ms),
        (RUN_TICKS - (await view()).tick) * MS_PER_TICK,
      );
      await expect
        .poll(() => page.evaluate(() => window.e2eDeploy.ended), { timeout: 30000 })
        .toBe(true);
      await expect(page.getByRole("dialog", { name: "ラン結果の内訳" })).toBeVisible();
      const trace = await page.evaluate(() => window.e2eDeploy.finished!);
      expect(
        trace.replay.commands.some(
          (cmd, i) =>
            cmd.type === "buy" &&
            cmd.node === "deploy" &&
            cmd.squad === 8 &&
            trace.replay.command_sources[i] === "adjutant",
        ),
      ).toBe(true);
      expect(trace.replay.play_mode).toBe("debug");
      expect(trace.replay.setup).toEqual(resolveSetupPreset("squads_8_trial"));
      while (!oracle.over()) oracle.stepOnce();
      expect(trace.result).toEqual(oracle.result());
      expect(replaySession(trace.replay).result).toEqual(trace.result);
      expect(await page.evaluate(() => localStorage.getItem("g-iolite.profile"))).toBe(saved);
    });
  });
}

test("12 and 20 slots render and toggle their actual high-numbered Worker assignment in technical-only fixtures (#433)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  for (const count of [12, 20]) {
    // Unlike the eight-slot public debug preset, these are internal technical
    // fixtures. Only the launch setup and wall-clock speed are changed.
    const trial = await page.context().newPage();
    await trial.setViewportSize({ width: 360, height: 640 });
    await trial.addInitScript((n) => {
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
        if (message.type === "start") {
          this.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
            if (event.data.type === "started" || event.data.type === "adjutant_state")
              window.e2eScaleAdjutants = event.data.adjutantSquads;
          });
          const setup = message.config.setup!;
          post.call(this, {
            ...message,
            config: {
              ...message.config,
              speed: 0.001,
              setup: {
                ...setup,
                squad_jobs: Array.from({ length: n }, (_, i) => setup.squad_jobs[i % 8]!),
              },
            },
          });
        } else {
          post.call(this, message);
        }
      };
    }, count);
    await trial.goto("/?mode=debug&setup=squads_8_trial&seed=1");
    await expect(trial.getByRole("button", { name: /^部隊1・戦士 2人/ })).toBeVisible();
    await expect(trial.locator(".squad-btn:visible")).toHaveCount(count);
    const high = trial.getByRole("button", { name: new RegExp(`^部隊${count}・`) });
    await high.click();
    await expect(high).toHaveAttribute("aria-pressed", "true");
    await trial.getByRole("button", { name: /^女神: OFF/ }).click();
    await expect(high).toHaveAccessibleName(/女神が操作中/);
    await expect
      .poll(() => trial.evaluate(() => window.e2eScaleAdjutants))
      .toEqual(Array.from({ length: count }, (_, i) => i === count - 1));
    await trial.getByRole("button", { name: /^女神: ON/ }).click();
    await expect(high).not.toHaveAccessibleName(/女神が操作中/);
    await expect
      .poll(() => trial.evaluate(() => window.e2eScaleAdjutants))
      .toEqual(Array(count).fill(false));
    expect(await trial.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );
    await trial.close();
  }
});

test("opens and saves upper jobs through normal MP, starts full squads and casts by person and goddess (#173, #450)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.addInitScript(() => {
    if (localStorage.getItem("g-iolite.profile") === null) {
      localStorage.setItem(
        "g-iolite.profile",
        JSON.stringify({
          schema_version: 2,
          stars: 11810,
          opened: ["squads_2", "squads_3", "squads_4", "squad_limit_up_1", "squad_limit_up_2"],
          formation: null,
        }),
      );
    }
  });
  await installFixedWorkerClock(page);
  await page.addInitScript(traceDeployment, { fixedClock: true, seed: 1 });
  await page.goto("/");
  const dialog = page.getByRole("dialog", { name: "編成画面" });
  const row = (id: string) => dialog.locator(`[data-item="${id}"]`);
  const purchase = async (id: string) => {
    await expect(row(id)).toHaveAttribute("data-status", "available");
    await row(id)
      .getByRole("button", { name: /開ける/ })
      .click();
    await expect(row(id)).toHaveAttribute("data-status", "open");
    // A second tap near the previous purchase can intentionally be rejected
    // for 500ms (#289). This is the real input guard, not Worker time.
    await page.waitForTimeout(500);
  };
  await expect(row("job_knight")).toContainText("MP 2400");
  await expect(row("job_knight")).toContainText("必殺技も開放（追加購入なし）");
  await expect(row("job_paladin")).toHaveAttribute("data-status", "locked");
  await expect(row("job_ranger")).toHaveAttribute("data-status", "locked");
  await expect(dialog.getByRole("combobox", { name: "部隊1の職" })).toHaveCount(0);
  await purchase("job_knight");
  const first = dialog.getByRole("combobox", { name: "部隊1の職" });
  const second = dialog.getByRole("combobox", { name: "部隊2の職" });
  const lowerToggle = dialog.getByRole("button", { name: "下位職も表示" });
  await expect(first).toHaveValue("warrior"); // purchase must not replace the selection
  await expect(first.locator("option")).toHaveText(["重騎士", "戦士"]);
  await expect(lowerToggle).toHaveAttribute("aria-pressed", "false");
  await lowerToggle.click();
  await expect(first.locator("option")).toHaveText(["戦士", "重騎士"]);
  await lowerToggle.click();
  await first.selectOption("knight");
  await expect(row("job_paladin")).toContainText("MP 4800");
  await purchase("job_paladin");
  await first.selectOption("paladin");
  await purchase("job_archer");
  await purchase("job_ranger");
  await second.selectOption("ranger");
  await expect(first.locator("option")).toHaveText(["狩人", "聖騎士"]);
  await lowerToggle.click();
  await expect(first.locator("option")).toHaveText(["戦士", "弓使い", "重騎士", "狩人", "聖騎士"]);
  await lowerToggle.click();
  await expect(row("job_bowmaster")).toHaveAttribute("data-status", "short");
  await expect(row("job_sorcerer")).toHaveAttribute("data-status", "locked");
  await purchase("ability_brace");
  const paladinAbility = dialog.locator("#formation-active-ability-paladin");
  await expect(paladinAbility).toContainText("踏ん張り");
  await expect(dialog.locator("#formation-active-ability-ranger")).not.toContainText("踏ん張り");
  await expect(dialog.getByRole("combobox", { name: /アビリティ/ })).toHaveCount(0);
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("g-iolite.profile")!));
  expect(saved).toMatchObject({
    stars: 2200,
    opened: expect.arrayContaining([
      "job_knight",
      "job_paladin",
      "job_archer",
      "job_ranger",
      "ability_brace",
    ]),
    formation: {
      squad_jobs: ["paladin", "ranger", "warrior", "warrior"],
      abilities: [],
      goddess_squads: [],
    },
  });
  // The page initially had only bronze jobs. The same page must already
  // show techniques after purchase, without relying on a navigation.
  await dialog.getByRole("button", { name: "ランを始める" }).click();
  await expect(page.locator(".ultimate-btn")).toHaveAccessibleName(/聖騎士.*準備中/);
  // No fixed worker time has passed; reload the saved profile for the real run.
  await page.reload();
  await expect(first).toHaveValue("paladin");
  await expect(second).toHaveValue("ranger");
  await expect(paladinAbility).toContainText("踏ん張り");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("g-iolite.profile")!))).toEqual(
    saved,
  );

  await dialog.getByRole("button", { name: "ランを始める" }).click();
  const squad = (id: number) => page.getByRole("button", { name: new RegExp(`^部隊${id}・`) });
  await expect(squad(1)).toHaveAccessibleName(/聖騎士 3人/);
  const initial = await page.evaluate(() => window.e2eDeploy.state!);
  expect(initial.type).toBe("started");
  if (initial.type !== "started") throw new Error("normal Worker initial view missing");
  expect(initial.setup).toMatchObject({
    unlocked: { jobs: ["warrior", "archer", "knight", "ranger", "paladin"], abilities: ["brace"] },
    squad_jobs: ["paladin", "ranger", "warrior", "warrior"],
    economy_rules: "none",
    ability_rules: "lineage_passive",
    start: ["paladin", "ranger", "warrior", "warrior"].flatMap((job, i) =>
      Array.from({ length: 3 }, () => ({ squad: i + 1, job })),
    ),
    abilities: ["warrior", "knight", "paladin"].map((job) => ({ job, ability: "brace" })),
  });
  expect(initial.setup.ultimate_jobs).toEqual(["ranger", "paladin"]);
  expect(initial.setup.ability_slots).toBeUndefined();
  expect(initial.setup.nest_composition).toBeUndefined();
  expect(initial.setup.nest_composition_rules).toBe("profiled");
  expect(initial.view.squads.map((q) => q.ultimate?.job)).toEqual([
    "paladin",
    "ranger",
    undefined,
    undefined,
  ]);
  await expect(page.locator(".ultimate-btn")).toHaveAccessibleName(/聖騎士.*準備中/);
  await expect(page.locator(".debug-mode-badge")).toHaveCount(0);
  await page.waitForTimeout(500);
  await squad(2).click();
  await expect(squad(2)).toHaveAccessibleName(/狩人 3人/);
  await expect(page.locator(".buy-btn:visible")).toHaveCount(0);
  expect(initial.view.adventurers.map((a) => a.job)).toEqual(
    ["paladin", "ranger", "warrior", "warrior"].flatMap((job) => Array(3).fill(job)),
  );
  expect(await page.evaluate(() => window.e2eDeploy.commands)).toEqual([]);
  const run = runFromProfile(saved);
  const origin = normalOriginFromProfile(saved);
  const oracle = new Session({
    seed: 1,
    playMode: "normal",
    setup: run.setup,
    normalOrigin: origin,
    adjutants: run.adjutants,
  });
  // Stop the real Worker at the first ready offer found by the deterministic
  // Session, rather than racing a transient window at wall-clock speed.
  while (oracle.tick() < 1200 && !oracle.over() && !oracle.view().squads[0]!.ultimate?.ready) {
    oracle.stepOnce();
  }
  expect(oracle.view().squads[0]!.ultimate?.ready).toBe(true);
  const readyTick = oracle.tick();
  await squad(3).click();
  await expect(page.locator(".ultimate-btn")).toBeHidden();
  await squad(1).click();
  await page.evaluate((ms) => window.e2eAdvanceDeploymentClock!(ms), readyTick * MS_PER_TICK);
  await expect.poll(() => page.evaluate(() => window.e2eDeploy.state?.tick)).toBe(readyTick);
  expect(await page.evaluate(() => window.e2eDeploy.state!.view.squads[0]!.ultimate)).toEqual(
    oracle.view().squads[0]!.ultimate,
  );
  const skill = page.locator(".ultimate-btn");
  await expect(skill).toBeEnabled();
  await expect(skill).toHaveAccessibleName(/聖騎士.*発動可/);
  await skill.click();
  await expect
    .poll(() => page.evaluate(() => window.e2eDeploy.acks))
    .toMatchObject([{ queued: true, scheduledTick: readyTick }]);
  oracle.enqueue({ type: "ultimate", squad: 1 });
  oracle.stepOnce();
  await page.evaluate((ms) => window.e2eAdvanceDeploymentClock!(ms), MS_PER_TICK);
  await expect.poll(() => page.evaluate(() => window.e2eDeploy.state?.tick)).toBe(readyTick + 1);
  await expect(skill).toBeDisabled();
  await squad(2).click();
  await page.locator(".goddess-btn").click();
  await expect.poll(() => page.evaluate(() => window.e2eDeploy.adjutants?.[1])).toBe(true);
  await expect(skill).toBeDisabled();
  await expect(skill).toHaveAccessibleName(/狩人.*女神ON/);
  oracle.setAssignedGoddesses(true, 2);
  while (!oracle.over()) oracle.advanceBy(60_000);
  await page.evaluate((ms) => window.e2eAdvanceDeploymentClock!(ms), RUN_TICKS * MS_PER_TICK);
  const result = page.getByRole("dialog", { name: "ラン結果の内訳" });
  await expect(result).toBeVisible({ timeout: 40_000 });
  await expect(result.getByRole("button", { name: "リプレイ保存" })).toHaveCount(0);
  const finished = await page.evaluate(() => window.e2eDeploy.finished!);
  expect(finished.replay.play_mode).toBe("normal");
  expect(finished.replay.setup).toEqual(initial.setup);
  expect(finished.replay.normal_origin).toEqual(origin);
  expect(finished.replay.normal_origin).not.toHaveProperty("stars");
  expect(finished.result).toEqual(oracle.result());
  expect(finished.replay).toEqual(oracle.replay());
  expect(finished.result.record.ultimates).toMatchObject([
    { tick: readyTick, squad: 1, job: "paladin", effective_total: expect.any(Number) },
    { squad: 2, job: "ranger", effective_total: expect.any(Number) },
  ]);
  expect(
    finished.replay.commands.flatMap((c, i) =>
      c.type === "ultimate" ? [finished.replay.command_sources[i]] : [],
    ),
  ).toEqual(["player", "adjutant"]);
  await expect(result.getByText("必殺技の発動回数", { exact: true }).locator("+ *")).toHaveText(
    "2",
  );
  expect(
    runSim({ seed: finished.replay.seed, setup: finished.replay.setup }, finished.replay.commands),
  ).toEqual(finished.result);
  expect(replaySession(finished.replay).result).toEqual(finished.result);
  await result.getByRole("button", { name: "編成画面へ" }).click();
  await expect(first).toHaveValue("paladin");
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem("g-iolite.profile")!).stars),
  ).toBe(2200 + normalRunStars(finished.result, finished.replay)!.total);
});

test("old TP and lineage slot purchases refund once, while acquired lineage abilities persist (#596)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const old = {
    schema_version: 5,
    stars: 37,
    opened: [
      "squads_2",
      "squads_3",
      "squads_4",
      "squad_limit_up_1",
      "squad_limit_up_2",
      "start_loot_up_1",
      "start_loot_up_2",
      "income_up_1",
      "income_up_2",
      "job_knight",
      "job_paladin",
      "job_archer",
      "ability_brace",
      "ability_charge",
      "ability_taunt",
      "ability_snipe",
      "ability_slots_warrior_2",
      "ability_slots_warrior_3",
    ],
    formation: {
      squad_jobs: ["paladin", "knight", "archer", "warrior"],
      abilities: [
        { job: "paladin", ability: "brace" },
        { job: "paladin", ability: "charge" },
        { job: "paladin", ability: "snipe" },
        { job: "archer", ability: "brace" },
      ],
      goddess_ids: ["iolite", "iolite", "iolite", "iolite"],
      goddess_squads: [1],
    },
  };
  await page.addInitScript((profile) => {
    if (localStorage.getItem("g-iolite.profile") === null)
      localStorage.setItem("g-iolite.profile", JSON.stringify(profile));
  }, old);
  await installFixedWorkerClock(page);
  await page.addInitScript(traceDeployment, { fixedClock: true, seed: 2 });
  await page.goto("/");
  const dialog = page.getByRole("dialog", { name: "編成画面" });
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("g-iolite.profile")!));
  await expect(dialog.getByRole("group", { name: "MP（メガミックポイント）" })).toHaveText(
    "MP：19137",
  );
  const active = (job: string) => dialog.locator(`#formation-active-ability-${job}`);
  await expect(active("paladin")).toContainText("踏ん張り");
  await expect(active("knight")).toContainText("踏ん張り");
  await expect(active("archer")).toContainText("狙い撃ち");
  await expect(active("archer")).not.toContainText("踏ん張り");
  await expect(dialog.getByRole("combobox", { name: /アビリティ/ })).toHaveCount(0);
  await expect(dialog.locator('[data-item^="ability_slots_"]')).toHaveCount(0);
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  for (const select of await dialog.getByRole("combobox").all()) {
    const bounds = (await select.boundingBox())!;
    expect(bounds.height).toBeGreaterThanOrEqual(40);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(360);
  }
  // Cause the migrated profile to persist without changing its ownership.
  const toggle = dialog.getByRole("button", { name: "部隊1の女神 アイオライト" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  const migrated = await saved();
  expect(migrated).toEqual({
    schema_version: 6,
    stars: 19137,
    opened: old.opened.filter((id) => !/^(start_loot_up|income_up|ability_slots)/.test(id)),
    formation: { ...old.formation, abilities: [] },
  });
  await page.reload();
  await expect(dialog.getByRole("group", { name: "MP（メガミックポイント）" })).toHaveText(
    "MP：19137",
  );
  expect(await saved()).toEqual(migrated);
  await dialog.getByRole("button", { name: "ランを始める" }).press("Enter");
  await expect.poll(() => page.evaluate(() => window.e2eDeploy.state?.type)).toBe("started");
  const initial = await page.evaluate(() => window.e2eDeploy.state!);
  if (initial.type !== "started") throw new Error("normal Worker initial view missing");
  expect(initial.setup).toEqual(runFromProfile(migrated).setup);
  expect(initial.setup.ability_slots).toBeUndefined();
  expect(initial.setup.abilities).toEqual([
    { job: "warrior", ability: "brace" },
    { job: "archer", ability: "snipe" },
    { job: "knight", ability: "taunt" },
    { job: "knight", ability: "brace" },
    { job: "paladin", ability: "taunt" },
    { job: "paladin", ability: "brace" },
    { job: "paladin", ability: "charge" },
  ]);
  await page.evaluate((ms) => window.e2eAdvanceDeploymentClock!(ms), RUN_TICKS * MS_PER_TICK);
  const result = page.getByRole("dialog", { name: "ラン結果の内訳" });
  await expect(result).toBeVisible({ timeout: 40_000 });
  const finished = await page.evaluate(() => window.e2eDeploy.finished!);
  expect(finished.replay.play_mode).toBe("normal");
  expect(finished.replay.normal_origin).toEqual(normalOriginFromProfile(migrated));
  expect(replaySession(finished.replay).result).toEqual(finished.result);
  expect(await saved()).toEqual({
    ...migrated,
    stars: migrated.stars + normalRunStars(finished.result, finished.replay)!.total,
  });
  await result.getByRole("button", { name: "編成画面へ" }).click();
  await expect(active("paladin")).toContainText("踏ん張り");
  const savedAfter = await saved();
  await page.goto("/?mode=debug&setup=stage5_slots_3&seed=2");
  await expect(page.locator(".debug-mode-badge")).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.e2eDeploy.state?.type)).toBe("started");
  const comparison = await page.evaluate(() => window.e2eDeploy.state!);
  if (comparison.type !== "started") throw new Error("debug Worker initial view missing");
  expect(comparison.setup).toEqual(resolveSetupPreset("stage5_slots_3"));
  expect(await saved()).toEqual(savedAfter);
});

test("rank-conditioned purchase and legacy ability survive normal Worker and reload (#453)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.addInitScript(() => {
    if (localStorage.getItem("g-iolite.profile") === null) {
      localStorage.setItem(
        "g-iolite.profile",
        JSON.stringify({
          schema_version: 2,
          stars: 10000,
          opened: [
            "squads_2",
            "squads_3",
            "squads_4",
            "squad_limit_up_1",
            "squad_limit_up_2",
            "job_archer",
            "ability_brace",
            "ability_charge",
          ],
          formation: {
            squad_jobs: ["warrior", "archer"],
            abilities: [{ job: "archer", ability: "charge" }],
            goddess_squads: [],
          },
        }),
      );
    }
  });
  await installFixedWorkerClock(page);
  await page.addInitScript(traceDeployment, { fixedClock: true, seed: 2 });
  await page.goto("/");
  const dialog = page.getByRole("dialog", { name: "編成画面" });
  const row = (id: string) => dialog.locator(`[data-item="${id}"]`);
  const purchase = async (id: string) => {
    await expect(row(id)).toHaveAttribute("data-status", "available");
    await row(id)
      .getByRole("button", { name: /開ける/ })
      .click();
    await expect(row(id)).toHaveAttribute("data-status", "open");
    // Opening an item remounts the chart; respect the existing 500ms press guard.
    await page.waitForTimeout(500);
  };
  await expect(row("ability_charge")).toHaveAttribute("data-status", "open");
  await expect(row("ability_charge")).toContainText("旧購入済み（取得条件の経過措置）");
  await expect(row("ability_taunt")).toHaveAttribute("data-status", "locked");
  await expect(row("ability_taunt")).toContainText("職：重騎士");
  const archer = dialog.locator("#formation-active-ability-archer");
  const warrior = dialog.locator("#formation-active-ability-warrior");
  await expect(archer).not.toContainText("突撃");
  await expect(warrior).toContainText("踏ん張り");
  await purchase("job_knight");
  await purchase("ability_taunt");
  await expect(warrior).not.toContainText("挑発");
  await expect(row("job_paladin")).not.toHaveAttribute("data-status", "open");
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("g-iolite.profile")!));
  expect(saved).toMatchObject({
    schema_version: 6,
    stars: 5000,
    legacy_abilities: ["ability_charge"],
  });
  await page.reload();
  await expect(archer).not.toContainText("突撃");
  await expect(warrior).toContainText("踏ん張り");
  await dialog.getByRole("button", { name: "ランを始める" }).click();
  await expect.poll(() => page.evaluate(() => window.e2eDeploy.state?.type)).toBe("started");
  const initial = await page.evaluate(() => window.e2eDeploy.state!);
  if (initial.type !== "started") throw new Error("normal Worker initial view missing");
  expect(initial.setup).toEqual(runFromProfile(saved).setup);
  expect(initial.setup.ultimate_jobs).toBeUndefined();
  expect(initial.setup.abilities).toEqual([
    { job: "warrior", ability: "brace" },
    { job: "knight", ability: "taunt" },
    { job: "knight", ability: "brace" },
  ]);
  await page.evaluate((ms) => window.e2eAdvanceDeploymentClock!(ms), RUN_TICKS * MS_PER_TICK);
  const result = page.getByRole("dialog", { name: "ラン結果の内訳" });
  await expect(result).toBeVisible({ timeout: 30_000 });
  const finished = await page.evaluate(() => window.e2eDeploy.finished!);
  expect(finished.replay.normal_origin).toEqual(normalOriginFromProfile(saved));
  expect(replaySession(finished.replay)).toEqual({
    replay: finished.replay,
    result: finished.result,
  });
  expect(
    runSim({ seed: finished.replay.seed, setup: finished.replay.setup }, finished.replay.commands),
  ).toEqual(finished.result);
  const after = await page.evaluate(() => JSON.parse(localStorage.getItem("g-iolite.profile")!));
  expect(after).toEqual({
    ...saved,
    stars: saved.stars + normalRunStars(finished.result, finished.replay)!.total,
  });
  await page.goto("/?mode=debug&setup=stage5_slots_3&seed=2");
  await expect.poll(() => page.evaluate(() => window.e2eDeploy.state?.type)).toBe("started");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("g-iolite.profile")!))).toEqual(
    after,
  );
});

/** Legal old profile and current purchased ownership both use real profile
 * reading; test-only startup does not alter growth or Worker behavior. */
function growthFixture(...items: string[]) {
  const chart = defaultChart();
  const ids = new Set([...items, "squads_4", "squad_limit_up_3"]);
  for (const id of ids)
    chart.find((row) => row.id === id)!.requires.forEach((need) => ids.add(need));
  return {
    ...firstProfile(),
    stars: 50000,
    opened: chart.filter((row) => ids.has(row.id)).map((row) => row.id),
    formation: {
      squad_jobs: ["knight", "warrior", "warrior", "warrior"],
      abilities: [],
      goddess_ids: ["iolite", "iolite", "iolite", "iolite"] as const,
      goddess_squads: [],
    },
  };
}

test("growth picker reveals other available targets before selecting them (#570)", async ({
  page,
}) => {
  const prior = {
    ...growthFixture("job_level_warrior_3", "job_knight", "ability_brace"),
    stars: 12,
  };
  await page.addInitScript((profile) => {
    if (localStorage.getItem("g-iolite.profile") === null)
      localStorage.setItem("g-iolite.profile", JSON.stringify(profile));
  }, prior);
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("/");
  const dialog = page.getByRole("dialog", { name: "編成画面" });
  const disclosure = dialog.locator("#formation-growth-disclosure");
  const picker = dialog.locator("#formation-growth-chart");
  await expect(disclosure).toContainText("購入可 1件");
  await expect(picker).toHaveCount(0);
  await disclosure.click();
  await expect(picker).toHaveValue("job_level:warrior");
  const option = (value: string) => picker.locator(`option[value="${value}"]`);
  await expect(option("job_level:warrior")).toContainText("Lv3/8・あとMP 12");
  await expect(option("job_level:knight")).toContainText("あとMP 5488");
  await expect(option("ultimate_level:knight")).toContainText("あとMP 5488");
  await expect(option("ability_level:brace")).toContainText("次 MP 12・購入可");
  await picker.selectOption("ability_level:brace");
  await dialog.locator('[data-item="ability_level_brace_1"]').getByRole("button").click();
  await expect(disclosure).toContainText("購入可 0件");
  await expect(picker).toHaveValue("ability_level:brace");
  await expect(option("ability_level:brace")).toContainText("Lv1/3・あとMP 24");
  await expect(dialog.locator('[data-item="ability_level_brace_2"]')).toHaveAttribute(
    "data-status",
    "short",
  );
  for (const width of [360, 412, 1280]) {
    await page.setViewportSize({ width, height: 640 });
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    for (const control of [disclosure, picker]) {
      await control.scrollIntoViewIfNeeded();
      const box = (await control.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(40);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
  }
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("g-iolite.profile")!));
  expect(saved.stars).toBe(0);
  expect(saved.opened).toContain("ability_level_brace_1");
  expect(saved.formation).toEqual(prior.formation);
});

test("ordinary growth disclosure shows only acquired selected next level and persists purchases (#486)", async ({
  page,
}) => {
  const prior = growthFixture("job_knight", "ability_brace", "squad_limit_up_3");
  await page.addInitScript(
    (profile) => {
      if (localStorage.getItem("g-iolite.profile") === null)
        localStorage.setItem("g-iolite.profile", JSON.stringify(profile));
    },
    { ...prior, schema_version: 6 },
  );
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("/");
  const dialog = page.getByRole("dialog", { name: "編成画面" });
  const items = dialog.locator(".growth-chart [data-item]");
  const picker = dialog.locator("#formation-growth-chart");
  await expect(items).toHaveCount(0);
  await dialog.locator("#formation-growth-disclosure").click();
  await expect(picker).toBeVisible();
  await expect(picker.locator("option")).toHaveCount(4); // warrior, knight, brace, knight technique
  await expect(picker.locator('option[value="ability_level:snipe"]')).toHaveCount(0);
  await expect(picker.locator('option[value="ultimate_level:warrior"]')).toHaveCount(0);
  const row = (id: string) => dialog.locator(`[data-item="${id}"]`);
  for (const [target, id, next, effect] of [
    ["job_level:knight", "job_level_knight_1", "job_level_knight_2", "同系統の全階級に共有"],
    [
      "ability_level:brace",
      "ability_level_brace_1",
      "ability_level_brace_2",
      "次のランから常時有効",
    ],
    [
      "ultimate_level:knight",
      "ultimate_level_knight_1",
      "ultimate_level_knight_2",
      "必殺技係数 300→330%",
    ],
  ] as const) {
    await picker.selectOption(target);
    await expect(items).toHaveCount(1);
    await expect(row(id)).toContainText(effect);
    await expect(row(id)).toHaveAttribute("data-status", "available");
    await row(id).getByRole("button").click();
    await expect(row(id)).toHaveCount(0);
    await expect(row(next)).toHaveAttribute("data-status", "available");
    await expect(picker).toBeFocused();
    await page.waitForTimeout(500); // existing double-press guard after a purchase
  }
  for (const width of [360, 412, 1280]) {
    await page.setViewportSize({ width, height: 640 });
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    for (const locator of [picker, items.getByRole("button")]) {
      await locator.scrollIntoViewIfNeeded();
      const box = (await locator.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(40);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
  }
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("g-iolite.profile")!));
  expect(saved.schema_version).toBe(6);
  expect(saved.stars).toBe(38988);
  expect(saved.opened).toEqual(
    expect.arrayContaining([
      "job_level_knight_1",
      "ability_level_brace_1",
      "ultimate_level_knight_1",
    ]),
  );
  expect(saved.formation).toEqual(prior.formation);
  await page.reload();
  await dialog.locator("#formation-growth-disclosure").click();
  await picker.selectOption("ability_level:brace");
  await expect(row("ability_level_brace_2")).toContainText("次のランから常時有効");
});

test("normal purchased MP ability improves a passive ability in the real Worker, replay and reward (#486)", async ({
  page,
}) => {
  const prior = growthFixture("job_level_knight_1", "ultimate_level_knight_1", "ability_brace");
  await page.addInitScript((profile) => {
    if (localStorage.getItem("g-iolite.profile") === null)
      localStorage.setItem("g-iolite.profile", JSON.stringify(profile));
  }, prior);
  await installFixedWorkerClock(page);
  await page.addInitScript(traceDeployment, { fixedClock: true, seed: 9 });
  await page.goto("/");
  const dialog = page.getByRole("dialog", { name: "編成画面" });
  await dialog.locator("#formation-growth-disclosure").click();
  await dialog.locator("#formation-growth-chart").selectOption("ability_level:brace");
  await dialog.locator('[data-item="ability_level_brace_1"]').getByRole("button").click();
  await expect(dialog.locator('[data-item="ability_level_brace_2"]')).toBeVisible();
  await page.reload();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("g-iolite.profile")!));
  expect(saved.stars).toBe(49988);
  await dialog.getByRole("button", { name: "ランを始める" }).click();
  await expect.poll(() => page.evaluate(() => window.e2eDeploy.state?.type)).toBe("started");
  const initial = await page.evaluate(() => window.e2eDeploy.state!);
  if (initial.type !== "started") throw new Error("missing normal Worker setup");
  expect(initial.setup).toEqual(runFromProfile(saved).setup);
  expect(initial.setup).toMatchObject({
    job_levels: { knight: 1 },
    ability_levels: { brace: 1 },
    economy_rules: "none",
    ability_rules: "lineage_passive",
    ultimate_levels: { knight: 1 },
  });
  expect(initial.setup.ability_tp_trial).toBeUndefined();
  expect(initial.setup.abilities).toEqual([
    { job: "warrior", ability: "brace" },
    { job: "knight", ability: "brace" },
  ]);
  await expect(page.locator(".ability-tp-btn:visible")).toHaveCount(0);
  await expect(page.locator(".buy-btn:visible")).toHaveCount(0);
  const oracle = new Session({
    seed: 9,
    playMode: "normal",
    normalOrigin: normalOriginFromProfile(saved),
  });
  expect(initial.view).toEqual(oracle.view());
  await page.locator(".goddess-btn").click();
  await expect.poll(() => page.evaluate(() => window.e2eDeploy.adjutants?.[0])).toBe(true);
  await expect(page.locator(".ability-tp-btn:visible")).toHaveCount(0);
  await page.locator(".goddess-btn").click();
  await expect.poll(() => page.evaluate(() => window.e2eDeploy.adjutants?.[0])).toBe(false);
  expect(await page.evaluate(() => window.e2eDeploy.commands)).toEqual([]);
  oracle.setAssignedGoddesses(true, 1);
  oracle.setAssignedGoddesses(false, 1);
  const noGrowth = new Session({
    seed: 9,
    playMode: "normal",
    normalOrigin: normalOriginFromProfile(prior),
  });
  // At the fixed early contact window the trained knight has taken five
  // fewer HP of damage than the same party with untrained Brace (seed 9, tick 133).
  while (oracle.tick() < 133) {
    oracle.stepOnce();
    noGrowth.stepOnce();
  }
  expect(oracle.view().adventurers[0]!.hp).toBe(409);
  expect(noGrowth.view().adventurers[0]!.hp).toBe(404);
  await page.evaluate((ms) => window.e2eAdvanceDeploymentClock!(ms), 133 * MS_PER_TICK);
  await expect.poll(() => page.evaluate(() => window.e2eDeploy.state?.tick)).toBe(133);
  expect(await page.evaluate(() => window.e2eDeploy.state!.view)).toEqual(oracle.view());
  while (!oracle.over()) oracle.advanceBy(60_000);
  await page.evaluate((ms) => window.e2eAdvanceDeploymentClock!(ms), RUN_TICKS * MS_PER_TICK);
  const result = page.getByRole("dialog", { name: "ラン結果の内訳" });
  await expect(result).toBeVisible({ timeout: 30000 });
  const finished = await page.evaluate(() => window.e2eDeploy.finished!);
  expect(finished.replay.normal_growth_schema_version).toBe(1);
  expect(finished.replay).toEqual(oracle.replay());
  expect(finished.result).toEqual(oracle.result());
  expect(replaySession(finished.replay)).toEqual({
    replay: finished.replay,
    result: finished.result,
  });
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("g-iolite.profile")!))).toEqual({
    ...saved,
    stars: saved.stars + normalRunStars(finished.result, finished.replay)!.total,
  });
});

/** Owned jobs span Bronze/Silver/Gold; equipped lower jobs must stay legal. */
function lowerJobProfile() {
  return {
    ...firstProfile(),
    stars: 1234,
    opened: [
      "squads_2",
      "squads_3",
      "squads_4",
      "squad_limit_up_1",
      "squad_limit_up_2",
      "job_knight",
      "job_paladin",
      "job_archer",
      "job_ranger",
      "job_mage",
      "ability_brace",
      "ability_snipe",
      "ability_charge",
    ],
    formation: {
      squad_jobs: ["warrior", "knight", "ranger", "warrior"],
      goddess_ids: ["iolite", "iolite", "iolite", "iolite"] as const,
      goddess_squads: [],
      abilities: [],
    },
  };
}

test.describe("lower job picker on keyboard and touch (#507)", () => {
  test.use({ hasTouch: true });
  test("highest open job choices retain current lower picks and expose all on demand (#507)", async ({
    page,
  }) => {
    const fixture = lowerJobProfile();
    await page.setViewportSize({ width: 360, height: 640 });
    await page.addInitScript((profile) => {
      if (localStorage.getItem("g-iolite.profile") === null)
        localStorage.setItem("g-iolite.profile", JSON.stringify(profile));
    }, fixture);
    await page.goto("/");
    const dialog = page.getByRole("dialog", { name: "編成画面" });
    const picker = (q: number) =>
      dialog.getByRole("combobox", { name: `部隊${q}の職`, exact: true });
    const toggle = dialog.getByRole("button", { name: "下位職も表示" });
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("g-iolite.profile")!));
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(picker(1)).toHaveValue("warrior");
    await expect(picker(1).locator("option")).toHaveText(["魔法使い", "狩人", "聖騎士", "戦士"]);
    await expect(picker(2)).toHaveValue("knight");
    await expect(picker(2).locator("option")).toHaveText(["魔法使い", "狩人", "聖騎士", "重騎士"]);
    await expect(picker(3).locator("option")).toHaveText(["魔法使い", "狩人", "聖騎士"]);
    expect(await saved()).toEqual(fixture);

    for (const width of [360, 412, 1280]) {
      await page.setViewportSize({ width, height: 640 });
      await toggle.scrollIntoViewIfNeeded();
      const b = (await toggle.boundingBox())!;
      expect(b.height).toBeGreaterThanOrEqual(40);
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width).toBeLessThanOrEqual(width);
      expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
      for (const select of await dialog.locator(".formation-squad select").all()) {
        const rect = (await select.boundingBox())!;
        expect(rect.height).toBeGreaterThanOrEqual(40);
        expect(rect.x + rect.width).toBeLessThanOrEqual(width);
      }
    }
    await toggle.focus();
    await toggle.press("Space");
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(picker(1).locator("option")).toHaveText([
      "戦士",
      "弓使い",
      "魔法使い",
      "重騎士",
      "狩人",
      "聖騎士",
    ]);
    await expect(picker(1).locator('option[value="bowmaster"]')).toHaveCount(0);
    await expect(picker(2)).toHaveValue("knight");
    expect(await saved()).toEqual(fixture); // display toggle is not a profile operation
    await picker(3).selectOption("archer");
    await expect(picker(3)).toHaveValue("archer");
    await toggle.tap();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(picker(3).locator("option")).toHaveText(["魔法使い", "狩人", "聖騎士", "弓使い"]);
    const chosen = {
      ...fixture,
      formation: { ...fixture.formation, squad_jobs: ["warrior", "knight", "archer", "warrior"] },
    };
    expect(await saved()).toEqual(chosen);
    await expect(dialog.locator("#formation-active-ability-knight")).toContainText("踏ん張り");
    await expect(dialog.locator("#formation-active-ability-archer")).toContainText("狙い撃ち");
    await expect(dialog.getByRole("combobox", { name: /アビリティ/ })).toHaveCount(0);
    await toggle.tap();
    await page.reload();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(picker(3)).toHaveValue("archer");
    expect(await saved()).toEqual(chosen);
  });

  test("lower job choices start ordinary Worker and retain acquired lineage capabilities and replay (#507)", async ({
    page,
  }) => {
    const fixture = lowerJobProfile();
    await page.setViewportSize({ width: 360, height: 640 });
    await page.addInitScript((profile) => {
      if (localStorage.getItem("g-iolite.profile") === null)
        localStorage.setItem("g-iolite.profile", JSON.stringify(profile));
    }, fixture);
    await installFixedWorkerClock(page);
    await page.addInitScript(traceDeployment, { fixedClock: true, seed: 1 });
    await page.goto("/");
    const dialog = page.getByRole("dialog", { name: "編成画面" });
    const first = dialog.getByRole("combobox", { name: "部隊1の職" });
    await expect(first).toHaveValue("warrior");
    await dialog.getByRole("button", { name: "下位職も表示" }).tap();
    await first.selectOption("knight");
    await dialog.getByRole("button", { name: "下位職も表示" }).tap();
    await expect(first).toHaveValue("knight");
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("g-iolite.profile")!));
    expect(saved).toEqual({
      ...fixture,
      formation: { ...fixture.formation, squad_jobs: ["knight", "knight", "ranger", "warrior"] },
    });
    await dialog.getByRole("button", { name: "ランを始める" }).click();
    await expect(page.getByRole("button", { name: /^部隊1・重騎士/ })).toBeVisible();
    const initial = await page.evaluate(() => window.e2eDeploy.state!);
    if (initial.type !== "started") throw new Error("ordinary Worker start missing");
    expect(initial.setup).toEqual(runFromProfile(saved).setup);
    expect(initial.setup.ultimate_jobs).toEqual(["knight", "ranger"]);
    expect(initial.setup.abilities).toContainEqual({ job: "paladin", ability: "charge" });
    await page.evaluate((ms) => window.e2eAdvanceDeploymentClock!(ms), RUN_TICKS * MS_PER_TICK);
    await expect(page.getByRole("dialog", { name: "ラン結果の内訳" })).toBeVisible({
      timeout: 40_000,
    });
    const finished = await page.evaluate(() => window.e2eDeploy.finished!);
    expect(finished.replay.normal_origin).toEqual(normalOriginFromProfile(saved));
    expect(replaySession(finished.replay).result).toEqual(finished.result);
    expect(
      await page.evaluate(() => JSON.parse(localStorage.getItem("g-iolite.profile")!).stars),
    ).toBe(saved.stars + normalRunStars(finished.result, finished.replay)!.total);
  });
});

// #532 uses the very same public setup and real Worker as the 8-seat trial.
for (const width of [360, 412, 1280]) {
  test.describe(`group Move ${width}px`, () => {
    test.use({ viewport: { width, height: 800 }, hasTouch: width < 1000, isMobile: width < 1000 });
    test(`eight-seat single/group selection dispatches only eligible Move commands (${width}px)`, async ({
      page,
    }) => {
      await installFixedWorkerClock(page);
      await page.addInitScript(traceDeployment, { fixedClock: true });
      const saved = JSON.stringify({ schema_version: 2, stars: 777, opened: [], formation: null });
      await page.addInitScript((value) => localStorage.setItem("g-iolite.profile", value), saved);
      await page.goto("/?mode=debug&seed=2&setup=squads_8_trial");
      const squad = (q: number) => page.getByRole("button", { name: new RegExp(`^部隊${q}・`) });
      const view = () => page.evaluate(() => window.e2eDeploy.state!.view);
      const oracle = new Session({
        seed: 2,
        setup: resolveSetupPreset("squads_8_trial"),
        playMode: "debug",
      });
      const advance = async () => {
        const tick = (await view()).tick;
        await page.evaluate((ms) => window.e2eAdvanceDeploymentClock!(ms), MS_PER_TICK);
        await expect.poll(async () => (await view()).tick).toBe(tick + 1);
      };
      await expect(squad(1)).toHaveAccessibleName(/戦士 2人/);
      for (const q of [2, 3]) {
        await squad(q).click();
        await page.locator(".buy-btn").first().click();
        await expect.poll(() => page.evaluate(() => window.e2eDeploy.acks.length)).toBe(q - 1);
        await advance();
        oracle.enqueue({ type: "buy", squad: q, node: "deploy" });
        oracle.stepOnce();
        await expect.poll(async () => (await view()).squads[q - 1]!.members).toBe(1);
      }
      await page.getByRole("button", { name: /^女神: OFF/ }).click();
      await expect.poll(() => page.evaluate(() => window.e2eDeploy.adjutants?.[2])).toBe(true);
      oracle.setSquadAdjutant(3, { kind: adjutantKindForPreset("squads_8_trial") });
      await squad(2).click();
      const group = page.getByRole("button", { name: "複数選択", exact: true });
      const box = await group.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(40);
      expect(box!.width).toBeGreaterThanOrEqual(40);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      await group.click();
      await expect(squad(2)).toHaveAttribute("aria-pressed", "true");
      await squad(8).click();
      await squad(3).click();
      await squad(1).click();
      await expect(page.locator(".group-move-detail")).toContainText("部隊3 女神ON");
      await expect(page.locator(".group-move-detail")).toContainText("部隊8 未出撃");
      await expect(page.locator(".buy-btn").first()).toBeDisabled();
      const before = await view();
      const canvas = page.locator("#stage-root canvas");
      const map = await canvas.boundingBox();
      const position = { x: map!.width * 0.65, y: map!.height * 0.45 };
      if (width < 1000) await canvas.tap({ position });
      else await canvas.click({ position });
      await expect.poll(() => page.evaluate(() => window.e2eDeploy.acks.length)).toBe(4);
      const moves = await page.evaluate(() =>
        window.e2eDeploy.commands.filter((c) => c.type === "move"),
      );
      expect(moves.map((c) => c.squad)).toEqual([1, 2]);
      expect(moves[0]!.point).toEqual(moves[1]!.point);
      const acks = await page.evaluate(() => window.e2eDeploy.acks.slice(-2));
      expect(acks.map((a) => [a.queued, a.scheduledTick])).toEqual([
        [true, before.tick],
        [true, before.tick],
      ]);
      for (const move of moves) expect(oracle.enqueue(move).queued).toBe(true);
      oracle.stepOnce();
      await advance();
      const after = await view();
      expect(after).toEqual(oracle.view());
      expect(after.squads[0]!.point).toEqual(after.squads[1]!.point);
      expect(
        oracle
          .replay()
          .commands.filter(
            (c) => c.type === "move" && c.tick === before.tick && (c.squad === 1 || c.squad === 2),
          ),
      ).toHaveLength(2);
      await expect(page.locator(".group-move-detail")).toContainText("2隊へ送信（受付は別）");
      await expect(group).toHaveAttribute("aria-pressed", "false");
      await expect(squad(2)).toHaveAttribute("aria-pressed", "true");
      // Single mode has no selection carryover. G uses the same old Move path.
      await page.keyboard.press("g");
      await expect.poll(() => page.evaluate(() => window.e2eDeploy.acks.length)).toBe(5);
      expect(await page.evaluate(() => window.e2eDeploy.commands.at(-1)?.squad)).toBe(2);
      expect(await page.evaluate(() => localStorage.getItem("g-iolite.profile"))).toBe(saved);
      // An explicit cancel leaves individual control; new run also clears unissued selection.
      await group.click();
      await page.keyboard.press("Escape");
      await expect(group).toHaveAttribute("aria-pressed", "false");
      if (width === 360) {
        await group.click();
        await page.getByRole("button", { name: "メニュー", exact: true }).click();
        await page.getByRole("button", { name: "新しいラン", exact: true }).click();
        await expect.poll(async () => (await view()).tick).toBe(0);
        await expect(group).toHaveAttribute("aria-pressed", "false");
      }
    });
  });
}

// #573: exact named 20-slot setup, no artificial starting TP or prepared count.
for (const width of [360, 412]) {
  test.describe(`twenty-seat group Move ${width}px`, () => {
    test.use({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true });
    test(`named 20-slot trial scrolls to 20, excludes an undeployed seat, and replays one Move per deployed seat (${width}px)`, async ({
      page,
    }) => {
      await installFixedWorkerClock(page);
      await page.addInitScript(traceDeployment, { fixedClock: true });
      const saved = JSON.stringify({ schema_version: 2, stars: 777, opened: [], formation: null });
      await page.addInitScript((value) => localStorage.setItem("g-iolite.profile", value), saved);
      await page.goto("/?mode=debug&seed=2&setup=squads_20_trial");
      const squad = (q: number) => page.getByRole("button", { name: new RegExp(`^部隊${q}・`) });
      const view = () => page.evaluate(() => window.e2eDeploy.state!.view);
      const oracle = new Session({
        seed: 2,
        setup: resolveSetupPreset("squads_20_trial"),
        playMode: "debug",
      });
      const advance = async () => {
        const tick = (await view()).tick;
        await page.evaluate((ms) => window.e2eAdvanceDeploymentClock!(ms), MS_PER_TICK);
        await expect.poll(async () => (await view()).tick).toBe(tick + 1);
      };
      await expect(squad(1)).toHaveAccessibleName(/戦士 2人/);
      await expect(page.locator(".squad-btn:visible")).toHaveCount(20);
      expect((await view()).loot).toBe(600);
      expect((await view()).command_cap).toBe(30);
      expect((await view()).squads.map((s) => s.members)).toEqual([2, ...Array(19).fill(0)]);
      await squad(2).tap();
      await page.locator(".buy-btn").first().tap();
      await expect.poll(() => page.evaluate(() => window.e2eDeploy.acks.length)).toBe(1);
      await advance();
      expect(oracle.enqueue({ type: "buy", squad: 2, node: "deploy" }).queued).toBe(true);
      oracle.stepOnce();
      expect(await view()).toEqual(oracle.view());
      const group = page.getByRole("button", { name: "複数選択", exact: true });
      const groupBox = (await group.boundingBox())!;
      expect(groupBox.width).toBeGreaterThanOrEqual(40);
      expect(groupBox.height).toBeGreaterThanOrEqual(40);
      await group.tap();
      await expect(squad(2)).toHaveAttribute("aria-pressed", "true");
      const high = squad(20);
      await high.tap();
      await expect(high).toHaveAttribute("aria-pressed", "true");
      const box = (await high.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.width).toBeGreaterThanOrEqual(40);
      expect(box.height).toBeGreaterThanOrEqual(40);
      expect(await page.locator(".control-squads").evaluate((el) => el.scrollLeft)).toBeGreaterThan(
        0,
      );
      await expect(page.locator(".group-move-detail")).toContainText("部隊20 未出撃");
      await squad(1).tap();
      await expect(squad(1)).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator(".group-move-detail")).toContainText("選択 3・送信候補 2");
      await expect(page.locator(".buy-btn").first()).toBeDisabled();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      const before = await view();
      const canvas = page.locator("#stage-root canvas"),
        map = (await canvas.boundingBox())!;
      await canvas.tap({ position: { x: map.width * 0.65, y: map.height * 0.45 } });
      await expect.poll(() => page.evaluate(() => window.e2eDeploy.acks.length)).toBe(3);
      const moves = await page.evaluate(() =>
        window.e2eDeploy.commands.filter((c) => c.type === "move"),
      );
      expect(moves.map((c) => c.squad)).toEqual([1, 2]);
      expect(moves[0]!.point).toEqual(moves[1]!.point);
      const acks = await page.evaluate(() => window.e2eDeploy.acks.slice(-2));
      expect(acks.map((a) => [a.queued, a.scheduledTick])).toEqual([
        [true, before.tick],
        [true, before.tick],
      ]);
      for (const move of moves) expect(oracle.enqueue(move).queued).toBe(true);
      oracle.stepOnce();
      await advance();
      expect(await view()).toEqual(oracle.view());
      expect((await view()).commands_used).toBe(3);
      expect((await view()).command_cap).toBe(30);
      await expect(page.locator(".group-move-detail")).toContainText("2隊へ送信（受付は別）");
      await expect(group).toHaveAttribute("aria-pressed", "false");
      await expect(squad(2)).toHaveAttribute("aria-pressed", "true");
      await expect(high).toHaveAttribute("aria-pressed", "false");
      await page.evaluate(
        (ms) => window.e2eAdvanceDeploymentClock!(ms),
        (RUN_TICKS - (await view()).tick) * MS_PER_TICK,
      );
      await expect
        .poll(() => page.evaluate(() => window.e2eDeploy.ended), { timeout: 30000 })
        .toBe(true);
      const finished = await page.evaluate(() => window.e2eDeploy.finished!);
      while (!oracle.over()) oracle.stepOnce();
      expect(finished.replay.setup).toEqual(resolveSetupPreset("squads_20_trial"));
      expect(finished.replay.play_mode).toBe("debug");
      expect(finished.replay.commands.map((c) => [c.type, c.squad])).toEqual([
        ["buy", 2],
        ["move", 1],
        ["move", 2],
      ]);
      expect(finished.replay.command_sources).toEqual(["player", "player", "player"]);
      expect(finished.result).toEqual(oracle.result());
      expect(replaySession(finished.replay)).toEqual({
        replay: finished.replay,
        result: finished.result,
      });
      expect(await page.evaluate(() => localStorage.getItem("g-iolite.profile"))).toBe(saved);
    });
  });
}

test("group Move does not bypass the shared 30-command cap; actual Worker replay preserves partial acceptance", async ({
  page,
}) => {
  await installFixedWorkerClock(page);
  await page.addInitScript(traceDeployment, { fixedClock: true });
  await page.goto("/?mode=debug&seed=2&setup=squads_8_trial");
  const squad = (q: number) => page.getByRole("button", { name: new RegExp(`^部隊${q}・`) });
  const view = () => page.evaluate(() => window.e2eDeploy.state!.view);
  const advance = async () => {
    const tick = (await view()).tick;
    await page.evaluate((ms) => window.e2eAdvanceDeploymentClock!(ms), MS_PER_TICK);
    await expect.poll(async () => (await view()).tick).toBe(tick + 1);
  };
  await expect(squad(1)).toHaveAccessibleName(/戦士 2人/);
  await squad(2).click();
  await page.locator(".buy-btn").first().click();
  await expect.poll(() => page.evaluate(() => window.e2eDeploy.acks.length)).toBe(1);
  await advance();
  await expect.poll(async () => (await view()).squads[1]!.members).toBe(1);
  // Existing individual UI path fills the minute with 28 actual Move inputs.
  await page.evaluate(() => {
    for (let i = 0; i < 28; i++) window.dispatchEvent(new KeyboardEvent("keydown", { key: "g" }));
  });
  await expect.poll(() => page.evaluate(() => window.e2eDeploy.acks.length)).toBe(29);
  await advance();
  expect((await view()).commands_used).toBe(29);
  const group = page.getByRole("button", { name: "複数選択", exact: true });
  await group.click();
  await squad(2).click(); // empty selection: never falls back to ordinary squad 2
  await page.keyboard.press("g");
  expect(await page.evaluate(() => window.e2eDeploy.commands.length)).toBe(29);
  await squad(2).click();
  await squad(1).click();
  await expect(page.locator(".group-move-detail")).toContainText("残り枠目安 1");
  const tick = (await view()).tick;
  await page.keyboard.press("g");
  await expect.poll(() => page.evaluate(() => window.e2eDeploy.acks.length)).toBe(31);
  await advance();
  expect((await view()).commands_used).toBe(30);
  expect(await page.evaluate(() => window.e2eDeploy.rejections)).toContainEqual(
    expect.objectContaining({ reason: "command_cap", tick }),
  );
  await expect(page.getByText("手数の上限に達しました", { exact: false }).first()).toBeVisible();
  await page.evaluate(
    (ms) => window.e2eAdvanceDeploymentClock!(ms),
    (RUN_TICKS - (await view()).tick) * MS_PER_TICK,
  );
  await expect
    .poll(() => page.evaluate(() => window.e2eDeploy.ended), { timeout: 30000 })
    .toBe(true);
  const finished = await page.evaluate(() => window.e2eDeploy.finished!);
  expect(finished.replay.commands.slice(-2).map((c) => [c.type, c.squad, c.tick])).toEqual([
    ["move", 1, tick],
    ["move", 2, tick],
  ]);
  expect(finished.replay.command_sources.slice(-2)).toEqual(["player", "player"]);
  expect(finished.result.record.commands_accepted).toBe(30);
  expect(finished.result.record.rejected).toHaveLength(1);
  expect(replaySession(finished.replay)).toEqual({
    replay: finished.replay,
    result: finished.result,
  });
});

test("group Move control stays absent outside explicit eight-seat debug", async ({ page }) => {
  await page.goto("/?setup=squads_8_trial");
  await expect(page.locator(".group-move-toggle")).toHaveCount(0);
  await page.goto("/?mode=normal&setup=squads_20_trial");
  const normal = page.getByRole("dialog", { name: "編成画面" });
  await expect(normal).toBeVisible();
  await expect(normal.getByRole("status")).toContainText("試遊URLの指定を使用しません");
  await normal.getByRole("button", { name: "ランを始める" }).click();
  await expect(page.locator(".squad-btn").first()).toBeVisible();
  await expect(page.locator(".group-move-toggle")).toHaveCount(0);
  await page.goto("/?mode=debug&seed=2&setup=first_state");
  await expect(page.locator(".squad-btn").first()).toBeVisible();
  await expect(page.locator(".group-move-toggle")).toHaveCount(0);
});

test("normal level four job and technique purchases survive real Worker and reward (#604)", async ({
  page,
}) => {
  const prior = {
    ...growthFixture("job_level_warrior_3", "ultimate_level_knight_3"),
    stars: 11524,
  };
  await page.addInitScript((profile) => {
    if (localStorage.getItem("g-iolite.profile") === null)
      localStorage.setItem("g-iolite.profile", JSON.stringify(profile));
  }, prior);
  await page.setViewportSize({ width: 360, height: 640 });
  await installFixedWorkerClock(page);
  await page.addInitScript(traceDeployment, { fixedClock: true, seed: 1 });
  await page.goto("/");
  const dialog = page.getByRole("dialog", { name: "編成画面" });
  await dialog.locator("#formation-growth-disclosure").click();
  const picker = dialog.locator("#formation-growth-chart");
  await picker.selectOption("job_level:warrior");
  await expect(picker.locator('option[value="job_level:warrior"]')).toContainText(
    "Lv3/8・次 MP 24",
  );
  await dialog.locator('[data-item="job_level_warrior_4"]').getByRole("button").click();
  await expect(picker.locator('option[value="job_level:warrior"]')).toContainText("Lv4/8");
  await page.waitForTimeout(500); // existing purchase double-press guard
  await picker.selectOption("ultimate_level:knight");
  await expect(picker.locator('option[value="ultimate_level:knight"]')).toContainText(
    "Lv3/6・次 MP 11500",
  );
  await dialog.locator('[data-item="ultimate_level_knight_4"]').getByRole("button").click();
  await expect(picker.locator('option[value="ultimate_level:knight"]')).toContainText("Lv4/6");
  await page.reload();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("g-iolite.profile")!));
  expect(saved.stars).toBe(0);
  expect(saved.opened).toEqual(
    expect.arrayContaining(["job_level_warrior_4", "ultimate_level_knight_4"]),
  );
  await dialog.getByRole("button", { name: "ランを始める" }).click();
  await expect.poll(() => page.evaluate(() => window.e2eDeploy.state?.type)).toBe("started");
  const initial = await page.evaluate(() => window.e2eDeploy.state!);
  if (initial.type !== "started") throw new Error("normal Worker initial view missing");
  expect(initial.setup).toMatchObject({
    job_levels: { warrior: 4 },
    ultimate_levels: { knight: 4 },
    economy_rules: "none",
    ability_rules: "lineage_passive",
  });
  const oracle = new Session({
    seed: 1,
    playMode: "normal",
    normalOrigin: normalOriginFromProfile(saved),
  });
  expect(initial.view).toEqual(oracle.view());
  await page.evaluate((ms) => window.e2eAdvanceDeploymentClock!(ms), RUN_TICKS * MS_PER_TICK);
  const result = page.getByRole("dialog", { name: "ラン結果の内訳" });
  await expect(result).toBeVisible({ timeout: 30000 });
  const finished = await page.evaluate(() => window.e2eDeploy.finished!);
  while (!oracle.over()) oracle.advanceBy(60_000);
  expect(finished.result).toEqual(oracle.result());
  expect(finished.replay).toEqual(oracle.replay());
  expect(replaySession(finished.replay)).toEqual({
    replay: finished.replay,
    result: finished.result,
  });
  expect(
    await page.evaluate(() => JSON.parse(localStorage.getItem("g-iolite.profile")!).stars),
  ).toBe(normalRunStars(finished.result, finished.replay)!.total);
  // Historical debug preparations cannot import these purchased levels.
  await page.goto("/?mode=debug&setup=jobs_silver&seed=1");
  await expect.poll(() => page.evaluate(() => window.e2eDeploy.state?.type)).toBe("started");
  const debug = await page.evaluate(() => window.e2eDeploy.state!);
  if (debug.type !== "started") throw new Error("debug Worker initial view missing");
  expect(debug.setup).toEqual(resolveSetupPreset("jobs_silver"));
  expect(debug.setup.job_levels).toBeUndefined();
});
