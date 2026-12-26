import {
  defaultContent,
  EV_SPAWN,
  EV_ARRIVE,
  EV_KILL,
  EV_GUILD_HIT,
  EV_SITE_STRIKE,
  EV_NEST_DESTROY,
  EV_NEST_RENEWAL_NOTICE,
  EV_NEST_RETIRE,
  type Command,
} from "@g-iolite/core";
import { createRunBot } from "@g-iolite/bots";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  MS_PER_TICK,
  GODDESS_TRIAL_NAMES,
  SETUP_PRESET_NAMES,
  goddessRoster,
  debugGoddessTrialAdjutants,
  adjutantKindForPreset,
  Session,
  replaySession,
  resolveSetupPreset,
  runFromProfile,
  readProfile,
  normalRunStars,
  applyNormalRunResult,
  normalOriginFromProfile,
  type SavedProfile,
  type SessionConfig,
  type SessionEvent,
  type CommandInput,
  type WorkerRequest,
  type WorkerResponse,
} from "@g-iolite/session";
import { expect, test, type Page } from "@playwright/test";
import { installFixedWorkerClock } from "./fixedWorkerClock.js";

const PROFILE_KEY = "g-iolite.profile";
const SAVE: SavedProfile = {
  schema_version: 2,
  stars: 37,
  opened: ["squads_2"],
  formation: { squad_jobs: ["warrior", "warrior"], abilities: [], goddess_squads: [2] },
};
const TERMINATIONS = "__397-terminations";
type Started = Extract<WorkerResponse, { type: "started" }>;
type Ended = Extract<WorkerResponse, { type: "ended" }>;
type Ticked = Extract<WorkerResponse, { type: "tick" }>;

declare global {
  interface Window {
    e2eMode: {
      profileAccesses: string[];
      starts: SessionConfig[];
      started: Started[];
      ended: Ended[];
      firstForecast?: Ticked;
      rangedForecast?: Ticked;
      rangedSeen?: Ticked;
      rangedTrialBorn?: number;
      rangedTrialHits?: number;
      runCommandTape?: (commands: readonly Command[], untilTick: number, msPerTick: number) => void;
      maxPhase?: number;
      latestTick?: number;
      latestState?: Ticked;
      advanceClockMs?: (ms: number) => void;
      ultimateEvents?: SessionEvent[];
      guildTrialEvents?: SessionEvent[];
      nestRewardEvents?: SessionEvent[];
      ultimateCommands?: CommandInput[];
      adjutants?: readonly boolean[];
      saved: () => string | null;
      advance?: (speed?: number) => void;
    };
  }
}

/** Observe the real app/Worker/storage boundary across full page navigation. */
function hookMode({
  key,
  save,
  termKey,
  rangedKind,
}: {
  key: string;
  save: SavedProfile;
  termKey: string;
  rangedKind: number;
}): void {
  const get = Storage.prototype.getItem;
  const set = Storage.prototype.setItem;
  const remove = Storage.prototype.removeItem;
  if (get.call(localStorage, key) === null) set.call(localStorage, key, JSON.stringify(save));
  const trace: Window["e2eMode"] = (window.e2eMode = {
    profileAccesses: [],
    starts: [],
    started: [],
    ended: [],
    saved: () => get.call(localStorage, key),
  });
  const track = (storage: Storage, op: string, k: string) => {
    if (storage === localStorage && (k === key || k.startsWith(key + "."))) {
      trace.profileAccesses.push(op + ":" + k);
    }
  };
  Storage.prototype.getItem = function (this: Storage, k: string): string | null {
    track(this, "read", k);
    return get.call(this, k);
  };
  Storage.prototype.setItem = function (this: Storage, k: string, v: string): void {
    track(this, "write", k);
    set.call(this, k, v);
  };
  Storage.prototype.removeItem = function (this: Storage, k: string): void {
    track(this, "remove", k);
    remove.call(this, k);
  };
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
    if (message.type === "start") {
      trace.starts.push(structuredClone(message.config));
      const rangedIds = new Set<number>();
      const rangedTrial = message.config.setup?.ranged_standoff_trial !== undefined;
      this.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
        if (event.data.type === "started") trace.started.push(event.data);
        if (event.data.type === "adjutant_state") trace.adjutants = event.data.adjutantSquads;
        if (event.data.type === "tick" || event.data.type === "ended") {
          for (const ev of event.data.events) {
            if (ev.kind >= 22 && ev.kind <= 25) (trace.ultimateEvents ??= []).push(ev);
            if (rangedTrial) {
              if (ev.kind === 5 && ev.v2 >> 8 === rangedKind) {
                rangedIds.add(ev.v1);
                trace.rangedTrialBorn = rangedIds.size;
              }
              if (ev.kind === 20 && rangedIds.has(ev.v1))
                trace.rangedTrialHits = (trace.rangedTrialHits ?? 0) + 1;
            }
            if (
              message.config.setup?.guild_attack_trial === true &&
              [5, 11, 13, 26].includes(ev.kind)
            )
              (trace.guildTrialEvents ??= []).push(ev);
            if (
              (message.config.setup?.nest_reward_trial === true ||
                message.config.setup?.cancelled_wave_payout_trial === true) &&
              ev.kind === 12
            )
              (trace.nestRewardEvents ??= []).push(ev);
          }
        }
        if (event.data.type === "ended") trace.ended.push(event.data);
        if (
          event.data.type === "tick" &&
          trace.firstForecast === undefined &&
          event.data.view.markers.length > 0
        ) {
          trace.firstForecast = event.data;
        }
        if (event.data.type === "tick") {
          trace.latestTick = event.data.tick;
          trace.latestState = event.data;
          const v = event.data.view;
          trace.maxPhase = Math.max(
            trace.maxPhase ?? 0,
            ...v.nests.map((n) => n.composition?.phase ?? 0),
          );
          if (!trace.rangedForecast && v.markers.some((m) => (m.kind_counts?.ranged ?? 0) > 0))
            trace.rangedForecast = event.data;
          if (!trace.rangedSeen && v.enemies.some((e) => e.kind === "ranged"))
            trace.rangedSeen = event.data;
        }
      });
      trace.advance = (speed = 60) => post.call(this, { type: "set_speed", speed });
      // Only the explicitly routed test Worker below understands this fixture message.
      trace.advanceClockMs = (ms) => {
        post.call(this, { type: "e2e_clock_advance", ms } as unknown as WorkerRequest);
        // Same-speed input wakes the real WorkerHost at the fixed clock boundary.
        post.call(this, { type: "set_speed", speed: 1 });
      };
      // #547: play the actual deterministic guard command tape through the public
      // Worker protocol. Only the clock is routed by installFixedWorkerClock;
      // command receipt boundaries are handled by the real WorkerHost.
      if (rangedTrial || message.config.setup?.territory_rules === "normalized") {
        let atTick = 0;
        trace.runCommandTape = (commands, untilTick, msPerTick) => {
          const advance = (tick: number) => {
            if (tick < atTick) throw Error("test tape ran backwards");
            trace.advanceClockMs!((tick - atTick) * msPerTick);
            atTick = tick;
          };
          for (const command of commands) {
            if (command.tick !== atTick) advance(command.tick);
            const { tick: _tick, ...input } = command;
            void _tick;
            post.call(this, { type: "command", command: input, source: "agent" });
          }
          advance(untilTick);
        };
      }
      post.call(this, { ...message, config: { ...message.config, speed: 0.001 } });
    } else {
      if (message.type === "command" && message.command.type === "ultimate")
        (trace.ultimateCommands ??= []).push(structuredClone(message.command));
      post.call(this, message);
    }
  };
  const terminate = Worker.prototype.terminate;
  Worker.prototype.terminate = function (this: Worker): void {
    set.call(sessionStorage, termKey, String(Number(get.call(sessionStorage, termKey) ?? 0) + 1));
    terminate.call(this);
  };
}

const formation = (page: Page) => page.getByRole("dialog", { name: "編成画面" });
const chooser = (page: Page) => page.getByRole("dialog", { name: "デバッグモード" });
const result = (page: Page) => page.getByRole("dialog", { name: "ラン結果の内訳" });
const menu = (page: Page) => page.getByRole("button", { name: "メニュー" });
const terminations = (page: Page) =>
  page.evaluate((key) => Number(sessionStorage.getItem(key) ?? 0), TERMINATIONS);
const starts = (page: Page) => page.evaluate(() => window.e2eMode.starts);
async function assertIsolated(page: Page): Promise<void> {
  expect(await page.evaluate(() => window.e2eMode.profileAccesses)).toEqual([]);
  expect(await page.evaluate(() => window.e2eMode.saved())).toBe(JSON.stringify(SAVE));
  await expect(page.locator(".formation-screen")).toHaveCount(0);
  await expect(page.locator(".account-line")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "セーブデータ" })).toHaveCount(0);
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(hookMode, {
    key: PROFILE_KEY,
    save: SAVE,
    termKey: TERMINATIONS,
    rangedKind: defaultContent().enemies.findIndex((e) => e.name === "ranged"),
  });
});

for (const setup of ["default", "first_state"] as const) {
  test(`downloaded ${setup} replay matches the real Worker result through the CLI (#201)`, async ({
    page,
  }) => {
    // No optional detail panel is necessary: the explicit debug mode alone enables export.
    await page.goto(`/?mode=debug&seed=1&setup=${setup}`);
    await expect(page.locator(".debug-mode-badge")).toBeVisible();
    await expect(page.getByRole("button", { name: "リプレイ保存" })).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
    if (setup === "default") {
      // Real player command, then actual goddess commands. Do not start her before
      // the player command reaches the core, since ON deliberately blocks it.
      await page.locator(".buy-btn").nth(1).click();
      await page.evaluate(() => window.e2eMode.advance!(1));
      await expect
        .poll(() => page.evaluate(() => window.e2eMode.latestTick ?? 0))
        .toBeGreaterThan(0);
      await page.evaluate(() => window.e2eMode.advance!(0.001));
      await menu(page).click();
      await page.getByRole("button", { name: "全女神 ON", exact: true }).click();
      await menu(page).click();
    }
    await page.evaluate(() => window.e2eMode.advance!());
    await expect(result(page)).toBeVisible({ timeout: 30_000 });
    const [ended] = await page.evaluate(() => window.e2eMode.ended);
    if (setup === "default") {
      expect(ended!.replay.command_sources).toContain("player");
      expect(ended!.replay.command_sources).toContain("adjutant");
    }
    const downloaded = page.waitForEvent("download");
    await result(page).getByRole("button", { name: "リプレイ保存" }).click();
    const file = await downloaded;
    expect(file.suggestedFilename()).toBe("g-iolite-replay.json");
    const path = (await file.path())!;
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(ended!.replay);
    const cli = fileURLToPath(new URL("../../../batch/dist/cli.js", import.meta.url));
    const report = JSON.parse(
      execFileSync(process.execPath, [cli, "replay", "-input", path], { encoding: "utf8" }),
    );
    expect(report).toEqual({
      status: "match",
      expected_hash: ended!.result.hash,
      actual_hash: ended!.result.hash,
      differences: [],
      result: ended!.result,
    });
    expect(
      execFileSync(process.execPath, [cli, "replay", "-input", path, "-breakdown"], {
        encoding: "utf8",
      }),
    ).toContain("verification: match");
    await assertIsolated(page);
    await result(page).getByRole("button", { name: "もう一度遊ぶ" }).click();
    await expect(result(page)).toBeHidden();
    await expect(page.getByRole("button", { name: "リプレイ保存" })).toHaveCount(0);
  });
}

for (const preset of ["jobs_silver_ultimate", "jobs_gold_ultimate"] as const) {
  test(`${preset} starts only the explicit debug trial in the real Worker (#156)`, async ({
    page,
  }) => {
    const expected = resolveSetupPreset(preset);
    await page.goto("/?mode=debug");
    const launch = chooser(page);
    await launch.getByLabel("試遊する準備").selectOption(preset);
    await launch.getByLabel(/シード/).fill("1");
    await launch.getByRole("button", { name: "試遊を始める" }).click();
    await expect(page.locator(".debug-mode-badge")).toHaveText("デバッグ・MPなし");
    await expect
      .poll(() => starts(page))
      .toMatchObject([{ seed: 1, setup: expected, playMode: "debug" }]);
    await expect
      .poll(() => page.evaluate(() => window.e2eMode.started))
      .toMatchObject([
        {
          setup: expected,
          view: {
            squads: expected.squad_jobs.map((job, i) => ({
              job,
              ultimate: {
                job,
                remaining_ticks: 600,
                ready: false,
                reason: i === 0 ? "ultimate_cooldown" : "not_deployed",
              },
            })),
          },
        },
      ]);
    await assertIsolated(page);
    const skill = page.getByRole("button", { name: /必殺技 部隊1/ });
    await expect(skill).toBeVisible();
    await expect(skill).toBeDisabled();
    await expect(skill).toHaveAccessibleName(/残り60.0秒 準備中/);
    await page.getByRole("button", { name: /^部隊2・/ }).click();
    await expect(page.getByRole("button", { name: /必殺技 部隊2/ })).toHaveAccessibleName(/未出撃/);
    await expect(page.locator(".ultimate-btn")).toBeDisabled();

    // Merely knowing the opt-in preparation name cannot launch it in normal mode.
    await page.goto(`/?seed=1&setup=${preset}&debug`);
    await expect(formation(page)).toBeVisible();
    await expect(formation(page).getByRole("status")).toContainText("試遊URLの指定を使用しません");
    await expect(page.locator(".debug-mode-badge")).toHaveCount(0);
    await formation(page).getByRole("button", { name: "ランを始める" }).click();
    await expect
      .poll(() => starts(page))
      .toMatchObject([{ setup: runFromProfile(SAVE).setup, playMode: "normal" }]);
    expect((await starts(page))[0]!.setup?.ultimate_jobs).toBeUndefined();
    await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
    expect(
      await page.evaluate(() =>
        window.e2eMode.started[0]!.view.squads.some((q) => "ultimate" in q),
      ),
    ).toBe(false);
    await expect(page.locator(".ultimate-btn")).toBeHidden();
  });
}

test("one tap casts from the real Worker, shares ownership, saves and resets (#157)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await installFixedWorkerClock(page);
  // Real seed-1 session reaches a valid target at a fixed tick. Advance the
  // Worker's clock exactly there, rather than racing a brief ready interval.
  const trial = new Session({
    seed: 1,
    setup: resolveSetupPreset("jobs_silver_ultimate"),
    playMode: "debug",
  });
  while (trial.tick() < 1000 && !trial.view().squads[0]!.ultimate?.ready) trial.stepOnce();
  const readyTick = trial.tick();
  expect(trial.view().squads[0]!.ultimate?.ready).toBe(true);
  await page.goto("/?mode=debug&seed=1&setup=jobs_silver_ultimate");
  const skill = page.locator(".ultimate-btn");
  const goddess = page.locator(".goddess-btn");
  await expect(skill).toBeDisabled();
  await expect(skill).toHaveAccessibleName(/準備中/);
  const box = (await skill.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(40);
  expect(box.height).toBeGreaterThanOrEqual(40);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(360);
  await expect(page.locator(".buy-btn")).toHaveCount(3);
  for (const control of await page.locator(".control-buys .control-btn").all()) {
    const rect = (await control.boundingBox())!;
    expect(rect.width).toBeGreaterThanOrEqual(40);
    expect(rect.height).toBeGreaterThanOrEqual(40);
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.width).toBeLessThanOrEqual(360);
  }
  await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
  await page.evaluate((ms) => {
    window.e2eMode.advance!(1);
    window.e2eMode.advanceClockMs!(ms);
  }, readyTick * MS_PER_TICK);
  await expect.poll(() => page.evaluate(() => window.e2eMode.latestState?.tick)).toBe(readyTick);
  expect(await page.evaluate(() => window.e2eMode.latestState?.view.squads[0]!.ultimate)).toEqual(
    trial.view().squads[0]!.ultimate,
  );
  await expect(skill).toBeEnabled();
  await expect(skill).toHaveAccessibleName(/発動可/);
  await goddess.click();
  await expect(skill).toBeDisabled();
  await expect(skill).toHaveAccessibleName(/女神ON/);
  await expect.poll(() => page.evaluate(() => window.e2eMode.adjutants?.[0])).toBe(true);
  expect(await page.evaluate(() => window.e2eMode.ultimateCommands ?? [])).toEqual([]);
  await goddess.click();
  await expect.poll(() => page.evaluate(() => window.e2eMode.adjutants?.[0])).toBe(false);
  await expect(skill).toBeEnabled();
  await skill.click();
  expect(await page.evaluate(() => window.e2eMode.ultimateCommands)).toEqual([
    { type: "ultimate", squad: 1 },
  ]);
  await page.evaluate((ms) => window.e2eMode.advanceClockMs!(ms), MS_PER_TICK);
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.e2eMode.ultimateEvents?.some((ev) => ev.kind === 22 && ev.v1 === 1 && ev.v3 > 0),
      ),
    )
    .toBe(true);
  await expect(skill).toBeDisabled();
  await expect(skill).toHaveAccessibleName(/準備中/);
  await page.evaluate((ms) => window.e2eMode.advanceClockMs!(ms), 30_000 * MS_PER_TICK);
  await expect(result(page)).toBeVisible({ timeout: 30_000 });
  const [ended] = await page.evaluate(() => window.e2eMode.ended);
  expect(ended!.result.record.ultimates).toMatchObject([
    {
      squad: 1,
      job: "knight",
      target_count: expect.any(Number),
      effective_total: expect.any(Number),
    },
  ]);
  expect(ended!.result.record.ultimates![0]!.effective_total).toBeGreaterThan(0);
  expect(replaySession(ended!.replay).result).toEqual(ended!.result);
  await expect(result(page)).toContainText("必殺技の発動回数");
  const downloaded = page.waitForEvent("download");
  await result(page).getByRole("button", { name: "リプレイ保存" }).click();
  const file = await downloaded;
  expect(JSON.parse(readFileSync((await file.path())!, "utf8"))).toEqual(ended!.replay);
  await assertIsolated(page);
  await result(page).getByRole("button", { name: "もう一度遊ぶ" }).click();
  await expect(result(page)).toBeHidden();
  await expect(skill).toHaveAccessibleName(/残り60.0秒 準備中/);
  await expect(skill).toBeDisabled();
  await assertIsolated(page);
  await page.goto("/?mode=debug&seed=1&setup=jobs_silver");
  await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
  await expect(skill).toHaveCount(0);
});

test("multi-slot trial lists actual equipment and starts the isolated debug setup (#184)", async ({
  page,
}) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { status: "member", providers: ["google"] } }),
  );
  await page.goto("/?mode=debug");
  const launch = chooser(page);
  const setup = launch.getByLabel("試遊する準備");
  const listed = launch.getByRole("listitem");
  await setup.selectOption("ability_slots_trial");
  await expect(listed).toHaveCount(4);
  await expect(listed.nth(0)).toContainText("1枠");
  await expect(listed.nth(1)).toContainText("2枠");
  await expect(listed.nth(2)).toContainText("3枠");
  await expect(listed.nth(3)).toContainText("3枠");
  await expect(listed.nth(0)).toContainText("踏ん張り");
  await expect(listed.nth(1)).toContainText("狙い撃ち、牽制");
  await expect(listed.nth(2)).toContainText("火球、爆散、詠唱短縮");
  await expect(listed.nth(3)).toContainText("加護、高所、離脱");
  await setup.selectOption("jobs_bronze");
  await expect(listed).toHaveCount(0);
  await setup.selectOption("ability_slots_trial");
  await launch.getByLabel(/シード/).fill("101");
  await launch.getByRole("button", { name: "試遊を始める" }).click();
  await expect(page.locator(".debug-mode-badge")).toHaveText("デバッグ・MPなし");
  await expect
    .poll(() => starts(page))
    .toMatchObject([
      { seed: 101, setup: resolveSetupPreset("ability_slots_trial"), playMode: "debug" },
    ]);
  await expect
    .poll(() => page.evaluate(() => window.e2eMode.started))
    .toMatchObject([
      { setup: resolveSetupPreset("ability_slots_trial"), view: { squads: [{}, {}, {}, {}] } },
    ]);
  await assertIsolated(page);

  // Explicit debug opt-in is required even for the new valid preparation name.
  await page.goto("/?seed=101&setup=ability_slots_trial&debug");
  await expect(formation(page)).toBeVisible();
  await expect(formation(page).getByRole("status")).toContainText("試遊URLの指定を使用しません");
  await expect(formation(page).getByRole("group", { name: "MP（メガミックポイント）" })).toHaveText(
    "MP：37",
  );
  await expect(page.locator(".debug-mode-badge")).toHaveCount(0);
  await formation(page).getByRole("button", { name: "ランを始める" }).click();
  await expect
    .poll(() => starts(page))
    .toMatchObject([{ setup: runFromProfile(SAVE).setup, playMode: "normal" }]);
  expect((await starts(page))[0]!.setup?.ability_slots).toBeUndefined();
  expect(await page.evaluate(() => window.e2eMode.saved())).toBe(JSON.stringify(SAVE));
});

test("normal startup ignores test settings; explicit trial selection is isolated through result and back", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let accountReads = 0;
  await page.route("**/api/me", async (route) => {
    accountReads++;
    await route.fulfill({ json: { status: "member", providers: ["google"] } });
  });
  await page.goto("/?seed=123&setup=jobs_gold&debug");
  await expect(formation(page)).toBeVisible();
  await expect(formation(page)).toContainText("通常プレイ");
  await expect(formation(page).getByRole("status")).toContainText("試遊URLの指定を使用しません");
  await expect(formation(page).getByRole("group", { name: "MP（メガミックポイント）" })).toHaveText(
    "MP：37",
  );
  expect(await starts(page)).toEqual([]);
  await expect.poll(() => accountReads).toBe(1);

  // Explicit entry is a secondary action; no ordinary profile write or reconfiguration.
  const beforeChooser = await terminations(page);
  await formation(page).getByRole("button", { name: "デバッグモードへ" }).click();
  await expect(chooser(page)).toBeVisible();
  expect(await terminations(page)).toBe(beforeChooser + 1);
  expect(new URL(page.url()).search).toBe("?mode=debug");
  expect(await starts(page)).toEqual([]);
  await assertIsolated(page);
  expect(accountReads).toBe(1);

  await chooser(page).getByLabel("試遊する準備").selectOption("jobs_gold");
  await chooser(page)
    .getByLabel(/シード/)
    .fill("9007199254740992");
  await chooser(page).getByRole("button", { name: "試遊を始める" }).click();
  await expect(chooser(page).getByRole("status")).toContainText("整数");
  expect(await starts(page)).toEqual([]);
  await chooser(page)
    .getByLabel(/シード/)
    .fill("101");
  await chooser(page).getByRole("button", { name: "試遊を始める" }).click();
  await expect(page.locator(".debug-mode-badge")).toHaveText("デバッグ・MPなし");
  await expect
    .poll(() => starts(page))
    .toMatchObject([{ seed: 101, setup: resolveSetupPreset("jobs_gold"), playMode: "debug" }]);
  await expect
    .poll(() => page.evaluate(() => window.e2eMode.started))
    .toMatchObject([
      { setup: resolveSetupPreset("jobs_gold"), view: { squads: [{}, {}, {}, {}] } },
    ]);
  await expect(page.locator("#debug-panel")).toBeVisible();
  await assertIsolated(page);
  await menu(page).click();
  await expect(page.getByRole("button", { name: "試遊の設定へ" })).toBeVisible();
  await expect(page.getByRole("button", { name: "ログアウト" })).toHaveCount(0);
  await expect(page.locator(".control-menu .resource-help")).not.toContainText(
    "メガミックポイント",
  );
  expect(accountReads).toBe(1);
  await menu(page).click();

  await page.evaluate(() => window.e2eMode.advance!());
  await expect(result(page)).toBeVisible({ timeout: 30_000 });
  await expect(result(page)).toContainText("デバッグ（MP・保存なし）");
  await expect(result(page).getByRole("button", { name: "編成画面へ" })).toHaveCount(0);
  const [ended] = await page.evaluate(() => window.e2eMode.ended);
  expect(ended!.replay.play_mode).toBe("debug");
  expect(replaySession(ended!.replay).result).toEqual(ended!.result);
  await assertIsolated(page);
  expect(accountReads).toBe(1);

  const beforeNormal = await terminations(page);
  await result(page).getByRole("button", { name: "通常プレイへ" }).click();
  await expect(formation(page)).toBeVisible();
  expect(new URL(page.url()).search).toBe("");
  expect(await terminations(page)).toBe(beforeNormal + 1);
  expect(await page.evaluate(() => window.e2eMode.saved())).toBe(JSON.stringify(SAVE));
  await expect(formation(page).getByRole("group", { name: "MP（メガミックポイント）" })).toHaveText(
    "MP：37",
  );
  await expect.poll(() => accountReads).toBe(2);
  await formation(page).getByRole("button", { name: "ランを始める" }).click();
  await expect
    .poll(() => starts(page))
    .toMatchObject([
      {
        setup: runFromProfile(SAVE).setup,
        adjutants: runFromProfile(SAVE).adjutants,
        playMode: "normal",
      },
    ]);
  await expect(page.locator(".debug-mode-badge")).toHaveCount(0);
  await expect(page.locator("#debug-panel")).toBeHidden();
  expect(await page.evaluate(() => window.e2eMode.saved())).toBe(JSON.stringify(SAVE));
  expect(errors).toEqual([]);
});

test("direct debug URL and reload preserve mode; live switches dispose the old worker", async ({
  page,
}) => {
  let accountReads = 0;
  await page.route("**/api/me", async (route) => {
    accountReads++;
    await route.fulfill({ json: { status: "guest", providers: ["google"] } });
  });
  await page.goto("/?mode=debug&seed=2&setup=jobs_silver");
  await expect(page.locator(".debug-mode-badge")).toBeVisible();
  await expect
    .poll(() => starts(page))
    .toMatchObject([{ playMode: "debug", seed: 2, setup: resolveSetupPreset("jobs_silver") }]);
  await expect(page.locator("#debug-panel")).toBeHidden();
  await assertIsolated(page);
  expect(accountReads).toBe(0);

  await page.reload();
  await expect(page.locator(".debug-mode-badge")).toBeVisible();
  await expect
    .poll(() => starts(page))
    .toMatchObject([{ playMode: "debug", seed: 2, setup: resolveSetupPreset("jobs_silver") }]);
  await assertIsolated(page);
  const beforeSwitch = await terminations(page);
  await menu(page).click();
  await page.getByRole("button", { name: "試遊の設定へ" }).click();
  await expect(chooser(page)).toBeVisible();
  expect(await terminations(page)).toBe(beforeSwitch + 1);
  expect(await starts(page)).toEqual([]);
  await assertIsolated(page);
  expect(accountReads).toBe(0);

  await chooser(page).getByRole("button", { name: "通常プレイへ" }).click();
  await expect(formation(page)).toBeVisible();
  expect(await page.evaluate(() => window.e2eMode.saved())).toBe(JSON.stringify(SAVE));
  await expect.poll(() => accountReads).toBe(1);
});

// A direct URL cannot smuggle a different seed, job setup or debug panel into
// the normal Worker configuration. Use a seed outside the random 31-bit
// range so this also tests seed isolation without a chance-based comparison.
test("normal mode launches the saved preparation even with test URL parameters", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("/?mode=normal&seed=9007199254740991&setup=jobs_gold&debug");
  await expect(formation(page)).toBeVisible();
  await expect(formation(page).getByRole("status")).toContainText("試遊URLの指定を使用しません");
  await formation(page).getByRole("button", { name: "ランを始める" }).click();
  const normalRun = runFromProfile(SAVE);
  await expect
    .poll(() => starts(page))
    .toMatchObject([
      { setup: normalRun.setup, adjutants: normalRun.adjutants, playMode: "normal" },
    ]);
  const configs = await starts(page);
  expect(configs).toHaveLength(1);
  expect(configs[0]!.seed).toBeGreaterThan(0);
  expect(configs[0]!.seed).toBeLessThanOrEqual(0x7fffffff);
  await expect(page.locator("#debug-panel")).toBeHidden();
  await expect(page.locator(".debug-mode-badge")).toHaveCount(0);
  expect(await page.evaluate(() => window.e2eMode.saved())).toBe(JSON.stringify(SAVE));
});

test("nest composition trial is opt-in, announces the real Worker plans and replays without MP or profile changes (#413)", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { status: "guest", providers: ["google"] } }),
  );
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("/?mode=normal&setup=nest_composition_trial&seed=101");
  await expect(formation(page)).toBeVisible();
  await expect(formation(page).getByRole("status")).toContainText("試遊URLの指定を使用しません");
  await formation(page).getByRole("button", { name: "ランを始める" }).click();
  await expect
    .poll(() => starts(page))
    .toMatchObject([{ setup: runFromProfile(SAVE).setup, playMode: "normal" }]);
  expect((await starts(page))[0]!.setup?.nest_composition).toBeUndefined();
  expect((await starts(page))[0]!.adjutants?.[2]?.kind).not.toBe("composition_goddess");
  expect(await page.evaluate(() => window.e2eMode.saved())).toBe(JSON.stringify(SAVE));

  // New explicit debug entry; ordinary game was not changed.
  await page.goto("/?mode=debug");
  await expect(chooser(page)).toBeVisible();
  const setup = chooser(page).getByLabel("試遊する準備");
  const details = chooser(page).getByRole("checkbox", { name: /詳細デバッグ表示/ });
  await expect(setup.locator('option[value="nest_composition_trial"]')).toContainText(
    "闇だまり別の敵構成",
  );
  await expect(details).toBeChecked();
  await setup.selectOption("nest_composition_trial");
  await expect(details).not.toBeChecked();
  // An explicit choice (either direction) wins over subsequent preset defaults.
  await details.check();
  await setup.selectOption("jobs_bronze");
  await expect(details).toBeChecked();
  await setup.selectOption("nest_composition_trial");
  await expect(details).toBeChecked();
  await details.uncheck();
  await setup.selectOption("jobs_bronze");
  await expect(details).not.toBeChecked();
  await details.check();
  await setup.selectOption("nest_composition_trial");
  await expect(details).toBeChecked();
  await chooser(page)
    .getByLabel(/シード/)
    .fill("101");
  await chooser(page).getByRole("button", { name: "試遊を始める" }).click();
  await expect(page.locator(".debug-mode-badge")).toHaveText("デバッグ・MPなし");
  expect(new URL(page.url()).searchParams.has("debug")).toBe(true);
  const panel = page.locator("#debug-panel");
  await expect(panel).toBeVisible();
  const overlapCount = () =>
    page.evaluate(() => {
      const panel = document.querySelector("#debug-panel")!.getBoundingClientRect();
      return [...document.querySelectorAll(".nest-composition-card")].filter((card) => {
        if (getComputedStyle(card).visibility === "hidden") return false;
        const box = card.getBoundingClientRect();
        return (
          box.left < panel.right &&
          panel.left < box.right &&
          box.top < panel.bottom &&
          panel.top < box.bottom
        );
      }).length;
    });
  const trial = resolveSetupPreset("nest_composition_trial");
  await expect
    .poll(() => starts(page))
    .toMatchObject([{ seed: 101, setup: trial, playMode: "debug" }]);
  await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
  const [started] = await page.evaluate(() => window.e2eMode.started);
  expect(started!.view.nests.map((n) => n.composition?.profile).sort()).toEqual([
    "fast",
    "group",
    "strong",
  ]);
  await expect(page.locator(".nest-composition-card")).toHaveCount(3);
  await expect.poll(overlapCount).toBe(0);
  await assertIsolated(page);
  await page.evaluate(() => window.e2eMode.advance!(1));
  await expect
    .poll(() => page.evaluate(() => window.e2eMode.firstForecast?.view.markers.length ?? 0), {
      timeout: 15_000,
    })
    .toBeGreaterThan(0);
  const forecast = (await page.evaluate(() => window.e2eMode.firstForecast))!;
  await page.evaluate(() => window.e2eMode.advance!(0.001));
  for (const marker of forecast.view.markers) {
    expect(marker.kind_counts?.normal).toBeDefined();
    expect(Object.values(marker.kind_counts!).reduce((sum, n) => sum + n, 0)).toBe(marker.count);
    expect(marker.weight).toBeGreaterThanOrEqual(1000);
  }
  const marker = forecast.view.markers[0]!;
  const kinds = marker.kind_counts!;
  await expect(
    panel
      .locator(".forecast-spawn")
      .filter({
        hasText: `#${marker.nest} 予定 普${kinds.normal} 強${kinds.strong} 速${kinds.fast}・1体重み×${marker.weight! / 1000}`,
      })
      .first(),
  ).toBeVisible();
  await expect.poll(overlapCount).toBe(0);
  // #415: the same ordinary toggle selects the explicit new trial kind.
  await menu(page).click();
  await page.getByRole("button", { name: "全女神 ON", exact: true }).click();
  await expect(page.getByRole("button", { name: "全女神 OFF", exact: true })).toBeVisible();
  await menu(page).click();
  await page.evaluate(() => window.e2eMode.advance!());
  await expect(result(page)).toBeVisible({ timeout: 30_000 });
  await expect(result(page)).toContainText("デバッグ（MP・保存なし）");
  const [ended] = await page.evaluate(() => window.e2eMode.ended);
  expect(ended!.replay.setup.nest_composition).toBe(true);
  expect(ended!.replay.adjutant_log.filter((e) => e.enabled).map((e) => e.kind)).toEqual(
    Array(4).fill("composition_goddess"),
  );
  expect(ended!.replay.command_sources).toContain("adjutant");
  expect(ended!.replay.play_mode).toBe("debug");
  expect(replaySession(ended!.replay).result).toEqual(ended!.result);
  await assertIsolated(page);
  await result(page).getByRole("button", { name: "通常プレイへ" }).click();
  await expect(formation(page)).toBeVisible();
  expect(await page.evaluate(() => window.e2eMode.saved())).toBe(JSON.stringify(SAVE));
  expect(errors).toEqual([]);
});

test("ranged candidate is shown and replayed only in the accelerated debug trial (#416)", async ({
  page,
}) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { status: "guest", providers: ["google"] } }),
  );
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("/?mode=normal&setup=ranged_enemy_trial&seed=101");
  await expect(formation(page)).toBeVisible();
  await formation(page).getByRole("button", { name: "ランを始める" }).click();
  await expect
    .poll(() => starts(page))
    .toMatchObject([{ setup: runFromProfile(SAVE).setup, playMode: "normal" }]);
  expect((await starts(page))[0]!.setup?.enemy_kinds ?? []).not.toContain("ranged");
  await page.goto("/?mode=debug");
  const launch = chooser(page);
  const setup = launch.getByLabel("試遊する準備");
  await expect(setup.locator('option[value="ranged_enemy_trial"]')).toContainText(
    "進行早送り・新種確認",
  );
  await setup.selectOption("ranged_enemy_trial");
  await launch.getByLabel(/シード/).fill("101");
  await launch.getByRole("button", { name: "試遊を始める" }).click();
  await expect
    .poll(() => starts(page))
    .toMatchObject([
      { seed: 101, setup: resolveSetupPreset("ranged_enemy_trial"), playMode: "debug" },
    ]);
  await expect(page.locator(".debug-mode-badge")).toHaveText("デバッグ・MPなし");
  await expect(page.locator(".nest-composition-card").first()).toContainText("遠0%");
  await assertIsolated(page);
  await menu(page).click();
  await page.getByRole("button", { name: "全女神 ON", exact: true }).click();
  await menu(page).click();
  await page.evaluate(() => window.e2eMode.advance!(10));
  await expect
    .poll(() => page.evaluate(() => window.e2eMode.maxPhase ?? 0), { timeout: 30_000 })
    .toBe(6);
  await page.evaluate(() => window.e2eMode.advance!(0.001));
  await expect(page.locator(".nest-composition-card").first()).toContainText("遠20%");
  await expect(page.locator(".nest-composition-card").first()).toHaveAttribute(
    "aria-label",
    /遠距離敵20%/,
  );
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.e2eMode.rangedForecast?.view.markers.some((m) => (m.kind_counts?.ranged ?? 0) > 0),
      ),
    )
    .toBe(true);
  await page.evaluate(() => window.e2eMode.advance!());
  await expect(result(page)).toBeVisible({ timeout: 30_000 });
  expect(
    await page.evaluate(() =>
      window.e2eMode.rangedSeen?.view.enemies.some((e) => e.kind === "ranged"),
    ),
  ).toBe(true);
  const [ended] = await page.evaluate(() => window.e2eMode.ended);
  expect(ended!.replay.play_mode).toBe("debug");
  expect(ended!.replay.setup.enemy_kinds).toContain("ranged");
  expect(replaySession(ended!.replay).result).toEqual(ended!.result);
  await assertIsolated(page);
  await result(page).getByRole("button", { name: "通常プレイへ" }).click();
  await expect(formation(page)).toBeVisible();
  expect(await page.evaluate(() => window.e2eMode.saved())).toBe(JSON.stringify(SAVE));
});

test("explicit ultimate goddess trial casts inside the real Worker and replays (#158)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await installFixedWorkerClock(page);
  const preset = "jobs_silver_ultimate_goddess";
  await page.goto("/?mode=debug");
  const launch = chooser(page);
  await launch.getByLabel("試遊する準備").selectOption(preset);
  await launch.getByLabel(/シード/).fill("1");
  await launch.getByRole("button", { name: "試遊を始める" }).click();
  await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
  expect((await starts(page))[0]).toMatchObject({
    seed: 1,
    setup: resolveSetupPreset(preset),
    playMode: "debug",
  });
  await menu(page).click();
  await page.getByRole("button", { name: "全女神 ON", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.e2eMode.adjutants))
    .toEqual([true, true, true, true]);
  await menu(page).click();
  await expect(page.locator(".ultimate-btn")).toBeDisabled();
  await expect(page.locator(".ultimate-btn")).toHaveAccessibleName(/女神ON/);
  await page.evaluate((ms) => {
    window.e2eMode.advance!(1);
    window.e2eMode.advanceClockMs!(ms);
  }, 30_000 * MS_PER_TICK);
  await expect(result(page)).toBeVisible({ timeout: 30_000 });
  const [ended] = await page.evaluate(() => window.e2eMode.ended);
  const casts = ended!.result.record.ultimates ?? [];
  expect(casts.length).toBeGreaterThan(0);
  expect(casts.every((c) => c.effective_total > 0 && c.target_count > 0)).toBe(true);
  expect(ended!.replay.adjutant_log.filter((e) => e.enabled).map((e) => e.kind)).toEqual(
    Array(4).fill("ultimate_goddess"),
  );
  expect(ended!.replay.commands.filter((c) => c.type === "ultimate")).toHaveLength(casts.length);
  expect(
    ended!.replay.commands.every(
      (c, i) => c.type !== "ultimate" || ended!.replay.command_sources[i] === "adjutant",
    ),
  ).toBe(true);
  expect(await page.evaluate(() => window.e2eMode.ultimateCommands ?? [])).toEqual([]);
  expect(
    await page.evaluate(() =>
      window.e2eMode.ultimateEvents?.some((e) => e.kind === 22 && e.v3 > 0),
    ),
  ).toBe(true);
  expect(replaySession(ended!.replay)).toEqual({ replay: ended!.replay, result: ended!.result });
  await expect(result(page)).toContainText("必殺技の発動回数");
  await assertIsolated(page);
  // Just naming the debug preparation cannot opt a normal profile into a new kind.
  await page.goto(`/?setup=${preset}&seed=1`);
  await expect(formation(page)).toBeVisible();
  await formation(page).getByRole("button", { name: "ランを始める" }).click();
  await expect
    .poll(() => starts(page))
    .toMatchObject([{ setup: runFromProfile(SAVE).setup, playMode: "normal" }]);
  expect((await starts(page))[0]!.setup?.ultimate_jobs).toBeUndefined();
  expect(
    Object.values((await starts(page))[0]!.adjutants ?? {}).every(
      (a) => a?.kind !== "ultimate_goddess",
    ),
  ).toBe(true);
});

test("guild attack trial isolates the real Worker and distinguishes surviving contact, strike and later kill (#463)", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { status: "guest", providers: ["google"] } }),
  );
  await installFixedWorkerClock(page);
  await page.goto("/?mode=normal&setup=guild_attack_trial&seed=101");
  await expect(formation(page)).toBeVisible();
  await expect(formation(page).getByRole("status")).toContainText("試遊URLの指定を使用しません");
  await formation(page).getByRole("button", { name: "ランを始める" }).click();
  await expect
    .poll(() => starts(page))
    .toMatchObject([{ setup: runFromProfile(SAVE).setup, playMode: "normal" }]);
  expect((await starts(page))[0]!.setup?.guild_attack_trial).toBeUndefined();
  expect((await starts(page))[0]!.setup?.guild_attack_rules).toBe("persistent");
  await page.goto("/?mode=debug");
  const setup = chooser(page).getByLabel("試遊する準備");
  await expect(setup.locator('option[value="guild_attack_trial"]')).toContainText("速敵の拠点優先");
  await setup.selectOption("guild_attack_trial");
  await chooser(page)
    .getByLabel(/シード/)
    .fill("1");
  await chooser(page).getByRole("button", { name: "試遊を始める" }).click();
  const trial = resolveSetupPreset("guild_attack_trial");
  // Choose the first real surviving fast strike using the same public inputs.
  // Stop on its tick, not at a wall-clock delay or a synthesized View.
  const reference = new Session({ seed: 1, setup: trial, playMode: "debug" });
  reference.setAllSquadAdjutants({ kind: "composition_goddess" });
  let striking: SessionEvent | undefined;
  while (!reference.over() && striking === undefined) {
    const step = reference.stepOnce();
    striking = step.events.find(
      (e) =>
        e.kind === EV_GUILD_HIT &&
        e.v3 > 0 &&
        step.view.enemies.some((enemy) => enemy.id === e.v1 && enemy.kind === "fast"),
    );
  }
  expect(striking).toBeDefined();
  await expect
    .poll(() => starts(page))
    .toMatchObject([{ seed: 1, setup: trial, playMode: "debug" }]);
  await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
  await expect(page.locator(".debug-mode-badge")).toHaveText("デバッグ・MPなし");
  await assertIsolated(page);
  await menu(page).click();
  await page.getByRole("button", { name: "全女神 ON", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.e2eMode.adjutants))
    .toEqual([true, true, true, true]);
  await menu(page).click();
  await page.evaluate((ms) => {
    window.e2eMode.advance!(1);
    window.e2eMode.advanceClockMs!(ms);
  }, striking!.tick * MS_PER_TICK);
  await expect.poll(() => page.evaluate(() => window.e2eMode.latestTick)).toBe(striking!.tick);
  await page.evaluate((ms) => window.e2eMode.advanceClockMs!(ms), MS_PER_TICK);
  await expect.poll(() => page.evaluate(() => window.e2eMode.latestTick)).toBe(striking!.tick + 1);
  const strikeView = await page.evaluate(() => window.e2eMode.latestState);
  expect(strikeView!.events).toContainEqual(striking);
  expect(strikeView!.view.enemies.some((e) => e.id === striking!.v1 && e.kind === "fast")).toBe(
    true,
  );
  expect(strikeView!.view).toEqual(reference.view());
  await page.evaluate((ms) => window.e2eMode.advanceClockMs!(ms), 30_000 * MS_PER_TICK);
  await expect(result(page)).toBeVisible({ timeout: 30_000 });
  const { ended, guildTrialEvents } = await page.evaluate(() => ({
    ended: window.e2eMode.ended,
    guildTrialEvents: window.e2eMode.guildTrialEvents ?? [],
  }));
  const [run] = ended;
  expect(run!.replay.setup).toEqual(trial);
  expect(run!.replay.play_mode).toBe("debug");
  const contact = new Set<number>();
  const hits = new Map<number, number[]>();
  const fast = new Set<number>();
  const fastKind = defaultContent().enemies.findIndex((e) => e.name === "fast");
  let postContactKill = false;
  for (const ev of guildTrialEvents) {
    if (ev.kind === EV_SPAWN && ev.v2 >> 8 === fastKind) fast.add(ev.v1);
    if (ev.kind === EV_ARRIVE) {
      expect(contact.has(ev.v1)).toBe(false);
      contact.add(ev.v1);
    }
    if (ev.kind === EV_GUILD_HIT) {
      expect(contact.has(ev.v1)).toBe(true);
      const ticks = hits.get(ev.v1) ?? [];
      ticks.push(ev.tick);
      hits.set(ev.v1, ticks);
      expect(ev.v3).toBeGreaterThanOrEqual(0);
      expect(ev.v3).toBeLessThanOrEqual(ev.v2);
    }
    if (ev.kind === EV_KILL && contact.has(ev.v1)) postContactKill = true;
  }
  expect([...hits.keys()].some((id) => fast.has(id))).toBe(true);
  expect(postContactKill).toBe(true);
  expect(contact.size).toBe(run!.result.record.arrivals);
  expect(replaySession(run!.replay).result).toEqual(run!.result);
  await expect(result(page)).toContainText("デバッグ（MP・保存なし）");
  await assertIsolated(page);
  expect(errors).toEqual([]);
});

test("nest reward trial grants real Worker TP and keeps debug replay/save isolated (#495)", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { status: "guest", providers: ["google"] } }),
  );
  await installFixedWorkerClock(page);
  await page.goto("/?mode=normal&setup=nest_reward_trial&seed=101");
  await expect(formation(page)).toBeVisible();
  await expect(formation(page).getByRole("status")).toContainText("試遊URLの指定を使用しません");
  await formation(page).getByRole("button", { name: "ランを始める" }).click();
  await expect
    .poll(() => starts(page))
    .toMatchObject([{ setup: runFromProfile(SAVE).setup, playMode: "normal" }]);
  expect((await starts(page))[0]!.setup?.nest_reward_trial).toBeUndefined();
  await page.goto("/?mode=debug");
  const chooserSetup = chooser(page).getByLabel("試遊する準備");
  await expect(chooserSetup.locator('option[value="nest_reward_trial"]')).toContainText(
    "闇だまり攻略TP前倒し",
  );
  await chooserSetup.selectOption("nest_reward_trial");
  await chooser(page)
    .getByLabel(/シード/)
    .fill("1");
  await chooser(page).getByRole("button", { name: "試遊を始める" }).click();
  const trial = resolveSetupPreset("nest_reward_trial");
  await expect
    .poll(() => starts(page))
    .toMatchObject([{ seed: 1, setup: trial, playMode: "debug" }]);
  await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
  await expect(page.locator(".debug-mode-badge")).toHaveText("デバッグ・MPなし");
  await assertIsolated(page);
  // Same public debug formation/derived bot seeds. Stop at the actual first
  // credited destruction and compare both real Worker Views at its boundary.
  const reference = new Session({ seed: 1, setup: trial, playMode: "debug" });
  const kind = adjutantKindForPreset("nest_reward_trial");
  reference.setAllSquadAdjutants({ kind });
  let reward: SessionEvent | undefined;
  let pre = structuredClone(reference.view());
  while (!reference.over() && reward === undefined) {
    pre = structuredClone(reference.view());
    const report = reference.stepOnce();
    reward = report.events.find((e) => e.kind === EV_NEST_DESTROY);
  }
  expect(reward?.v3).toBe(8000);
  await menu(page).click();
  await page.getByRole("button", { name: "全女神 ON", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.e2eMode.adjutants))
    .toEqual([true, true, true, true]);
  await menu(page).click();
  await page.evaluate((ms) => {
    window.e2eMode.advance!(1);
    window.e2eMode.advanceClockMs!(ms);
  }, reward!.tick * MS_PER_TICK);
  await expect.poll(() => page.evaluate(() => window.e2eMode.latestTick)).toBe(reward!.tick);
  expect((await page.evaluate(() => window.e2eMode.latestState))!.view).toEqual(pre);
  await page.evaluate((ms) => window.e2eMode.advanceClockMs!(ms), MS_PER_TICK);
  await expect.poll(() => page.evaluate(() => window.e2eMode.latestTick)).toBe(reward!.tick + 1);
  const after = await page.evaluate(() => window.e2eMode.latestState);
  expect(after!.events).toContainEqual(reward);
  expect(after!.view).toEqual(reference.view());
  await expect(page.getByText("闇だまり攻略 +80 TP", { exact: true }).first()).toBeVisible();
  await page.evaluate((ms) => window.e2eMode.advanceClockMs!(ms), 30_000 * MS_PER_TICK);
  await expect(result(page)).toBeVisible({ timeout: 30_000 });
  const { ended, rewards } = await page.evaluate(() => ({
    ended: window.e2eMode.ended,
    rewards: window.e2eMode.nestRewardEvents ?? [],
  }));
  const [run] = ended;
  expect(run!.replay.setup).toEqual(trial);
  expect(run!.replay.play_mode).toBe("debug");
  expect(rewards.length).toBe(run!.result.nests_destroyed);
  expect(rewards.every((e) => e.v3 === 8000)).toBe(true);
  expect(run!.result.record.loot_nests_centi).toBe(rewards.length * 8000);
  expect(replaySession(run!.replay).result).toEqual(run!.result);
  await expect(result(page)).toContainText("闇だまり攻略獲得");
  await expect(result(page)).toContainText("デバッグ（MP・保存なし）");
  await assertIsolated(page);
  expect(errors).toEqual([]);
});

test("cancelled booked-wave payout is a real debug Worker receipt and isolated replay (#561)", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { status: "guest", providers: ["google"] } }),
  );
  await installFixedWorkerClock(page);
  await page.goto("/?mode=normal&setup=stage4_bronze_cancelled_wave_payout&seed=101");
  await expect(formation(page)).toBeVisible();
  await expect(formation(page).getByRole("status")).toContainText("試遊URLの指定を使用しません");
  await formation(page).getByRole("button", { name: "ランを始める" }).click();
  await expect
    .poll(() => starts(page))
    .toMatchObject([{ setup: runFromProfile(SAVE).setup, playMode: "normal" }]);
  expect((await starts(page))[0]!.setup?.cancelled_wave_payout_trial).toBeUndefined();
  await page.goto("/?mode=debug");
  const chooserSetup = chooser(page).getByLabel("試遊する準備");
  await expect(
    chooserSetup.locator('option[value="stage4_bronze_cancelled_wave_payout"]'),
  ).toContainText("確定取消波TP");
  await chooserSetup.selectOption("stage4_bronze_cancelled_wave_payout");
  await chooser(page)
    .getByLabel(/シード/)
    .fill("1");
  await chooser(page).getByRole("button", { name: "試遊を始める" }).click();
  const trial = resolveSetupPreset("stage4_bronze_cancelled_wave_payout");
  await expect
    .poll(() => starts(page))
    .toMatchObject([{ seed: 1, setup: trial, playMode: "debug" }]);
  await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
  await expect(page.locator(".debug-mode-badge")).toHaveText("デバッグ・MPなし");
  await assertIsolated(page);
  // Same public debug formation/derived bot seeds. Stop at the actual first
  // credited destruction and compare both real Worker Views at its boundary.
  const reference = new Session({ seed: 1, setup: trial, playMode: "debug" });
  const kind = adjutantKindForPreset("stage4_bronze_cancelled_wave_payout");
  reference.setAllSquadAdjutants({ kind });
  let reward: SessionEvent | undefined;
  let pre = structuredClone(reference.view());
  while (!reference.over() && reward === undefined) {
    pre = structuredClone(reference.view());
    const report = reference.stepOnce();
    reward = report.events.find((e) => e.kind === EV_NEST_DESTROY && e.v3 > 0);
  }
  expect(reward?.v3).toBe(4000);
  await menu(page).click();
  // The named stage4 preparation uses the apprentice Iolite, unlike the
  // older anonymous +80 reward trial.
  const enableIolite = page.getByRole("button", { name: "アイオライト 全部隊 ON", exact: true });
  await expect(enableIolite).toBeEnabled();
  await enableIolite.click();
  await expect(
    page.getByRole("button", { name: "アイオライト 全部隊 OFF", exact: true }),
  ).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => window.e2eMode.adjutants))
    .toEqual([true, true, true, true]);
  await menu(page).click();
  await page.evaluate((ms) => {
    window.e2eMode.advance!(1);
    window.e2eMode.advanceClockMs!(ms);
  }, reward!.tick * MS_PER_TICK);
  await expect.poll(() => page.evaluate(() => window.e2eMode.latestTick)).toBe(reward!.tick);
  expect((await page.evaluate(() => window.e2eMode.latestState))!.view).toEqual(pre);
  await page.evaluate((ms) => window.e2eMode.advanceClockMs!(ms), MS_PER_TICK);
  await expect.poll(() => page.evaluate(() => window.e2eMode.latestTick)).toBe(reward!.tick + 1);
  const after = await page.evaluate(() => window.e2eMode.latestState);
  expect(after!.events).toContainEqual(reward);
  expect(after!.view).toEqual(reference.view());
  await expect(page.getByText("闇だまり攻略 +40 TP", { exact: true }).first()).toBeVisible();
  await page.evaluate((ms) => window.e2eMode.advanceClockMs!(ms), 30_000 * MS_PER_TICK);
  await expect(result(page)).toBeVisible({ timeout: 30_000 });
  const { ended, rewards } = await page.evaluate(() => ({
    ended: window.e2eMode.ended,
    rewards: window.e2eMode.nestRewardEvents ?? [],
  }));
  const [run] = ended;
  expect(run!.replay.setup).toEqual(trial);
  expect(run!.replay.play_mode).toBe("debug");
  expect(rewards.length).toBe(run!.result.nests_destroyed);
  expect(rewards.some((e) => e.v3 > 0)).toBe(true);
  expect(run!.result.record.loot_nests_centi).toBe(rewards.reduce((n, e) => n + e.v3, 0));
  while (!reference.over()) reference.stepOnce();
  expect(run!.result).toEqual(reference.result());
  expect(replaySession(run!.replay).result).toEqual(run!.result);
  await expect(result(page)).toContainText("闇だまり攻略獲得");
  await expect(result(page)).toContainText("デバッグ（MP・保存なし）");
  await assertIsolated(page);
  expect(errors).toEqual([]);
});

test("ordinary territory battle through migrated profile, Worker, replay and MP (#593)", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { status: "guest", providers: ["google"] } }),
  );
  // Control the ordinary seed source, never the normal URL or Worker mode.
  await page.addInitScript(() => {
    const random = crypto.getRandomValues.bind(crypto);
    crypto.getRandomValues = (array) => {
      const value = random(array);
      if (value instanceof Uint32Array && value.length === 1) value[0] = 101;
      return value;
    };
  });
  const old = {
    schema_version: 2,
    stars: 37,
    opened: [
      "squads_2",
      "squads_3",
      "squads_4",
      "squad_limit_up_1",
      "start_loot_up_1",
      "squad_limit_up_2",
      "income_up_1",
      "job_archer",
      "job_mage",
      "job_priest",
    ],
    formation: {
      squad_jobs: ["warrior", "archer", "mage", "priest"],
      abilities: [],
      goddess_squads: [],
    },
  };
  await installFixedWorkerClock(page);
  await page.goto("/");
  await page.evaluate(({ key, old }) => localStorage.setItem(key, JSON.stringify(old)), {
    key: PROFILE_KEY,
    old,
  });
  await page.reload();
  const parsed = readProfile(JSON.stringify(old));
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  const profile = parsed.value,
    setup = runFromProfile(profile).setup;
  expect(setup.territory_rules).toBe("normalized");
  await expect(formation(page)).toBeVisible();
  await expect(formation(page).locator(".resource-help")).toContainText(
    "闇だまりを攻略すると灯火圏で味方が強くなり",
  );
  await formation(page).getByRole("button", { name: "ランを始める" }).click();
  await expect.poll(() => starts(page)).toMatchObject([{ seed: 101, playMode: "normal", setup }]);
  await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
  await expect(page.locator(".debug-mode-badge")).toHaveCount(0);

  const reference = new Session({
    seed: 101,
    setup,
    playMode: "normal",
    normalOrigin: normalOriginFromProfile(profile),
  });
  const bot = createRunBot("skilled_human", setup, "11008297452310979733");
  bot.useTerrain?.(reference.terrainView());
  let lampHit: SessionEvent | undefined, guildHit: SessionEvent | undefined;
  while (!reference.over() && (!lampHit || !guildHit)) {
    for (const c of bot.act(reference.view()))
      expect(reference.enqueue(c, "agent").queued).toBe(true);
    const step = reference.stepOnce();
    lampHit ??= step.events.find((e) => e.kind === EV_SITE_STRIKE && e.v2 > 0);
    guildHit ??= step.events.find((e) => e.kind === EV_SITE_STRIKE && e.v2 === 0);
  }
  // Fixed migrated Bronze seed101: both actual strike targets are exposed
  // before the first lamp extinguishes, with the documented 4:1 damage ratio.
  expect(lampHit).toMatchObject({ tick: 690, v3: 16 });
  expect(guildHit).toMatchObject({ tick: 800, v3: 4 });
  const tick = reference.tick(),
    commands = reference.replay().commands;
  await page.evaluate(
    ({ commands, tick, ms }) => {
      window.e2eMode.advance!(1);
      window.e2eMode.runCommandTape!(commands, tick, ms);
    },
    { commands, tick, ms: MS_PER_TICK },
  );
  await expect
    .poll(() => page.evaluate(() => window.e2eMode.latestTick), { timeout: 15_000 })
    .toBe(tick);
  expect((await page.evaluate(() => window.e2eMode.latestState))!.view).toEqual(reference.view());
  expect(reference.view().territory_lamps!.find((l) => l.id === lampHit!.v2)).toMatchObject({
    hp: 224,
    max_hp: 400,
    radius: 896,
  });
  await expect(page.locator(".info-alerts")).toContainText("灯喰い拠点攻撃");
  await expect(page.locator(".info-alerts")).not.toContainText("灯喰い圧 0/秒");

  while (!reference.over()) reference.stepOnce();
  await page.evaluate((ms) => window.e2eMode.advanceClockMs!(ms), 30_000 * MS_PER_TICK);
  await expect(result(page)).toBeVisible({ timeout: 30_000 });
  const [run] = await page.evaluate(() => window.e2eMode.ended);
  expect(run!.result).toEqual(reference.result());
  expect(run!.replay).toEqual(reference.replay());
  expect(replaySession(run!.replay)).toEqual({ replay: run!.replay, result: run!.result });
  const earned = normalRunStars(run!.result, run!.replay)!;
  expect(earned.total).toBeGreaterThan(0);
  await expect(result(page)).not.toContainText("デバッグ（MP・保存なし）");
  await result(page).getByRole("button", { name: "編成画面へ" }).click();
  await expect(formation(page)).toBeVisible();
  const expected = applyNormalRunResult(profile, run!.result, run!.replay);
  expect(JSON.parse((await page.evaluate(() => window.e2eMode.saved()))!)).toEqual(expected);
  expect((await page.evaluate(() => window.e2eMode.ended)).length).toBe(1);
  expect(errors).toEqual([]);
});

test("territory lamp trial presents the actual conquered light in Worker views and isolates save (#582)", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { status: "guest", providers: ["google"] } }),
  );
  await installFixedWorkerClock(page);
  await page.goto("/?mode=normal&setup=territory_lamp_trial&seed=1");
  await expect(formation(page)).toBeVisible();
  await expect(formation(page).getByRole("status")).toContainText("試遊URLの指定を使用しません");
  await formation(page).getByRole("button", { name: "ランを始める" }).click();
  await expect
    .poll(() => starts(page))
    .toMatchObject([{ setup: runFromProfile(SAVE).setup, playMode: "normal" }]);
  expect((await starts(page))[0]!.setup?.territory_lamp_trial).toBeUndefined();

  await page.goto("/?mode=debug");
  const chooserSetup = chooser(page).getByLabel("試遊する準備");
  await expect(chooserSetup.locator('option[value="territory_lamp_trial"]')).toContainText(
    "領域強化",
  );
  await chooserSetup.selectOption("territory_lamp_trial");
  await chooser(page)
    .getByLabel(/シード/)
    .fill("1");
  await chooser(page).getByRole("button", { name: "試遊を始める" }).click();
  const trial = resolveSetupPreset("territory_lamp_trial");
  await expect
    .poll(() => starts(page))
    .toMatchObject([{ seed: 1, setup: trial, playMode: "debug" }]);
  await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
  await expect(page.locator(".debug-mode-badge")).toHaveText("デバッグ・MPなし");
  await assertIsolated(page);
  const reference = new Session({ seed: 1, setup: trial, playMode: "debug" });
  reference.setAllSquadAdjutants({ kind: adjutantKindForPreset("territory_lamp_trial") });
  let destruction: SessionEvent | undefined;
  let pre = structuredClone(reference.view());
  while (!reference.over() && !destruction) {
    pre = structuredClone(reference.view());
    destruction = reference.stepOnce().events.find((e) => e.kind === EV_NEST_DESTROY);
  }
  expect(destruction).toBeDefined();
  expect(pre.territory_lamps).toEqual([]);
  const lamp = reference.view().territory_lamps?.find((l) => l.id === destruction!.v1);
  expect(lamp).toMatchObject({ radius: 1600, hp: 400, max_hp: 400 });
  await menu(page).click();
  await page.getByRole("button", { name: "アイオライト 全部隊 ON", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.e2eMode.adjutants))
    .toEqual([true, true, true, true]);
  await menu(page).click();
  await page.evaluate((ms) => {
    window.e2eMode.advance!(1);
    window.e2eMode.advanceClockMs!(ms);
  }, destruction!.tick * MS_PER_TICK);
  await expect.poll(() => page.evaluate(() => window.e2eMode.latestTick)).toBe(destruction!.tick);
  expect((await page.evaluate(() => window.e2eMode.latestState))!.view).toEqual(pre);
  await page.evaluate((ms) => window.e2eMode.advanceClockMs!(ms), MS_PER_TICK);
  await expect
    .poll(() => page.evaluate(() => window.e2eMode.latestTick))
    .toBe(destruction!.tick + 1);
  expect((await page.evaluate(() => window.e2eMode.latestState))!.view).toEqual(reference.view());
  await page.evaluate((ms) => window.e2eMode.advanceClockMs!(ms), 30_000 * MS_PER_TICK);
  await expect(result(page)).toBeVisible({ timeout: 30_000 });
  const run = (await page.evaluate(() => window.e2eMode.ended))[0]!;
  while (!reference.over()) reference.stepOnce();
  expect(run.result).toEqual(reference.result());
  expect(run.replay.setup).toEqual(trial);
  expect(replaySession(run.replay).result).toEqual(run.result);
  await expect(result(page)).toContainText("デバッグ（MP・保存なし）");
  await assertIsolated(page);
  expect(errors).toEqual([]);
});

test("direct Hikui site strikes show actual shrunken lights in Worker and isolate save (#583)", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { status: "guest", providers: ["google"] } }),
  );
  await installFixedWorkerClock(page);
  await page.goto("/?mode=normal&setup=territory_site_strike_trial&seed=1");
  await expect(formation(page)).toBeVisible();
  await expect(formation(page).getByRole("status")).toContainText("試遊URLの指定を使用しません");
  await formation(page).getByRole("button", { name: "ランを始める" }).click();
  await expect
    .poll(() => starts(page))
    .toMatchObject([{ setup: runFromProfile(SAVE).setup, playMode: "normal" }]);
  expect((await starts(page))[0]!.setup?.territory_site_strike_trial).toBeUndefined();

  await page.goto("/?mode=debug");
  const chooserSetup = chooser(page).getByLabel("試遊する準備");
  await expect(chooserSetup.locator('option[value="territory_site_strike_trial"]')).toContainText(
    "拠点攻撃",
  );
  await chooserSetup.selectOption("territory_site_strike_trial");
  await chooser(page)
    .getByLabel(/シード/)
    .fill("1");
  await chooser(page).getByRole("button", { name: "試遊を始める" }).click();
  const trial = resolveSetupPreset("territory_site_strike_trial");
  await expect
    .poll(() => starts(page))
    .toMatchObject([{ seed: 1, setup: trial, playMode: "debug" }]);
  await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
  await expect(page.locator(".debug-mode-badge")).toHaveText("デバッグ・MPなし");
  await assertIsolated(page);
  const reference = new Session({ seed: 1, setup: trial, playMode: "debug" });
  reference.setAllSquadAdjutants({ kind: adjutantKindForPreset("territory_site_strike_trial") });
  let strike: SessionEvent | undefined;
  let pre = structuredClone(reference.view());
  while (!reference.over() && !strike) {
    pre = structuredClone(reference.view());
    strike = reference.stepOnce().events.find((e) => e.kind === EV_SITE_STRIKE && e.v2 > 0);
  }
  expect(strike).toBeDefined();
  const oldLamp = pre.territory_lamps!.find((l) => l.id === strike!.v2)!;
  const lamp = reference.view().territory_lamps!.find((l) => l.id === strike!.v2)!;
  expect(lamp.hp).toBeLessThan(oldLamp.hp);
  expect(lamp.radius).toBe(lamp.hp * 4);
  expect(reference.view().guild_damage?.apex_pressure_per_second).toBe(0);
  await menu(page).click();
  await page.getByRole("button", { name: "アイオライト 全部隊 ON", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.e2eMode.adjutants))
    .toEqual([true, true, true, true]);
  await menu(page).click();
  await page.evaluate((ms) => {
    window.e2eMode.advance!(1);
    window.e2eMode.advanceClockMs!(ms);
  }, strike!.tick * MS_PER_TICK);
  await expect.poll(() => page.evaluate(() => window.e2eMode.latestTick)).toBe(strike!.tick);
  expect((await page.evaluate(() => window.e2eMode.latestState))!.view).toEqual(pre);
  await page.evaluate((ms) => window.e2eMode.advanceClockMs!(ms), MS_PER_TICK);
  await expect.poll(() => page.evaluate(() => window.e2eMode.latestTick)).toBe(strike!.tick + 1);
  expect((await page.evaluate(() => window.e2eMode.latestState))!.view).toEqual(reference.view());
  await expect(page.locator(".info-alerts")).toContainText("灯喰い拠点攻撃");
  await expect(page.locator(".info-alerts")).not.toContainText("灯喰い圧 0/秒");
  await page.evaluate((ms) => window.e2eMode.advanceClockMs!(ms), 30_000 * MS_PER_TICK);
  await expect(result(page)).toBeVisible({ timeout: 30_000 });
  const run = (await page.evaluate(() => window.e2eMode.ended))[0]!;
  while (!reference.over()) reference.stepOnce();
  expect(run.result).toEqual(reference.result());
  expect(run.replay.setup).toEqual(trial);
  expect(replaySession(run.replay).result).toEqual(run.result);
  await expect(result(page)).toContainText("デバッグ（MP・保存なし）");
  await assertIsolated(page);
  expect(errors).toEqual([]);
});

test("normalized Hikui guild strikes preserve actual Worker isolation (#590)", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { status: "guest", providers: ["google"] } }),
  );
  await installFixedWorkerClock(page);
  await page.goto(
    "/?mode=normal&setup=territory_site_strike_guild_normalized&seed=1&territory_site_strike_guild_normalized=true",
  );
  await expect(formation(page)).toBeVisible();
  await expect(formation(page).getByRole("status")).toContainText("試遊URLの指定を使用しません");
  await formation(page).getByRole("button", { name: "ランを始める" }).click();
  await expect
    .poll(() => starts(page))
    .toMatchObject([{ setup: runFromProfile(SAVE).setup, playMode: "normal" }]);
  expect((await starts(page))[0]!.setup?.territory_site_strike_guild_normalized).toBeUndefined();

  await page.goto("/?mode=debug");
  const chooserSetup = chooser(page).getByLabel("試遊する準備");
  await expect(
    chooserSetup.locator('option[value="territory_site_strike_guild_normalized"]'),
  ).toContainText("本拠点射撃1/4");
  await chooserSetup.selectOption("territory_site_strike_guild_normalized");
  await chooser(page)
    .getByLabel(/シード/)
    .fill("1");
  await chooser(page).getByRole("button", { name: "試遊を始める" }).click();
  const trial = resolveSetupPreset("territory_site_strike_guild_normalized");
  await expect
    .poll(() => starts(page))
    .toMatchObject([{ seed: 1, setup: trial, playMode: "debug" }]);
  await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
  await expect(page.locator(".debug-mode-badge")).toHaveText("デバッグ・MPなし");
  await assertIsolated(page);
  const reference = new Session({ seed: 1, setup: trial, playMode: "debug" });
  reference.setAllSquadAdjutants({
    kind: adjutantKindForPreset("territory_site_strike_guild_normalized"),
  });
  let strike: SessionEvent | undefined;
  let pre = structuredClone(reference.view());
  while (!reference.over() && !strike) {
    pre = structuredClone(reference.view());
    strike = reference.stepOnce().events.find((e) => e.kind === EV_SITE_STRIKE && e.v2 === 0);
  }
  expect(strike).toBeDefined();
  expect(strike!.v3).toBe(4);
  expect(reference.view().guild_damage!.apex_loss - pre.guild_damage!.apex_loss).toBe(4);
  expect(reference.view().site_strikes!.guild_hits).toBeGreaterThan(pre.site_strikes!.guild_hits);
  expect(reference.view().guild_damage?.apex_pressure_per_second).toBe(0);
  await menu(page).click();
  await page.getByRole("button", { name: "アイオライト 全部隊 ON", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.e2eMode.adjutants))
    .toEqual([true, true, true, true]);
  await menu(page).click();
  await page.evaluate((ms) => {
    window.e2eMode.advance!(1);
    window.e2eMode.advanceClockMs!(ms);
  }, strike!.tick * MS_PER_TICK);
  await expect.poll(() => page.evaluate(() => window.e2eMode.latestTick)).toBe(strike!.tick);
  expect((await page.evaluate(() => window.e2eMode.latestState))!.view).toEqual(pre);
  await page.evaluate((ms) => window.e2eMode.advanceClockMs!(ms), MS_PER_TICK);
  await expect.poll(() => page.evaluate(() => window.e2eMode.latestTick)).toBe(strike!.tick + 1);
  expect((await page.evaluate(() => window.e2eMode.latestState))!.view).toEqual(reference.view());
  await expect(page.locator(".info-alerts")).toContainText("灯喰い拠点攻撃");
  await expect(page.locator(".info-alerts")).not.toContainText("灯喰い圧 0/秒");
  await page.evaluate((ms) => window.e2eMode.advanceClockMs!(ms), 30_000 * MS_PER_TICK);
  await expect(result(page)).toBeVisible({ timeout: 30_000 });
  const run = (await page.evaluate(() => window.e2eMode.ended))[0]!;
  while (!reference.over()) reference.stepOnce();
  expect(run.result).toEqual(reference.result());
  expect(run.replay.setup).toEqual(trial);
  expect(replaySession(run.replay).result).toEqual(run.result);
  await expect(result(page)).toContainText("デバッグ（MP・保存なし）");
  await assertIsolated(page);
  expect(errors).toEqual([]);
});

test("front renewal trial real Worker announces, drains, replenishes, and isolates save (#500)", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { status: "guest", providers: ["google"] } }),
  );
  await installFixedWorkerClock(page);
  await page.goto("/?mode=normal&setup=front_renewal_trial&seed=1");
  await expect(formation(page)).toBeVisible();
  await expect(formation(page).getByRole("status")).toContainText("試遊URLの指定を使用しません");
  await formation(page).getByRole("button", { name: "ランを始める" }).click();
  await expect
    .poll(() => starts(page))
    .toMatchObject([{ setup: runFromProfile(SAVE).setup, playMode: "normal" }]);
  expect((await starts(page))[0]!.setup?.front_renewal_trial).toBeUndefined();
  await page.goto("/?mode=debug");
  const chooserSetup = chooser(page).getByLabel("試遊する準備");
  await expect(chooserSetup.locator('option[value="front_renewal_trial"]')).toContainText(
    "旧内側の闇だまり更新",
  );
  await chooserSetup.selectOption("front_renewal_trial");
  await chooser(page)
    .getByLabel(/シード/)
    .fill("1");
  await chooser(page).getByRole("button", { name: "試遊を始める" }).click();
  const trial = resolveSetupPreset("front_renewal_trial");
  await expect
    .poll(() => starts(page))
    .toMatchObject([{ seed: 1, setup: trial, playMode: "debug" }]);
  await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
  await assertIsolated(page);
  const reference = new Session({ seed: 1, setup: trial, playMode: "debug" });
  reference.setAllSquadAdjutants({ kind: adjutantKindForPreset("front_renewal_trial") });
  let notice: SessionEvent | undefined, retire: SessionEvent | undefined;
  let noticeView: ReturnType<Session["view"]> | undefined,
    cutoffView: ReturnType<Session["view"]> | undefined;
  while (!reference.over() && retire === undefined) {
    const report = reference.stepOnce();
    const found = report.events.find((e) => e.kind === EV_NEST_RENEWAL_NOTICE);
    if (notice === undefined && found !== undefined) {
      notice = found;
      noticeView = structuredClone(reference.view());
    }
    if (notice !== undefined && reference.view().tick === notice.v2 + 1)
      cutoffView = structuredClone(reference.view());
    retire = report.events.find((e) => e.kind === EV_NEST_RETIRE && e.v1 === notice?.v1);
  }
  expect(notice).toBeDefined();
  expect(retire).toBeDefined();
  expect(retire!.tick).toBeGreaterThan(notice!.v2);
  expect(cutoffView!.nests.find((n) => n.id === notice!.v1)?.stop_reservations_at).toBe(notice!.v2);
  await menu(page).click();
  await page.getByRole("button", { name: "全女神 ON", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.e2eMode.adjutants))
    .toEqual([true, true, true, true]);
  await menu(page).click();
  await page.evaluate(
    (ms) => {
      window.e2eMode.advance!(1);
      window.e2eMode.advanceClockMs!(ms);
    },
    (notice!.tick + 1) * MS_PER_TICK,
  );
  await expect.poll(() => page.evaluate(() => window.e2eMode.latestTick)).toBe(notice!.tick + 1);
  expect((await page.evaluate(() => window.e2eMode.latestState))!.view).toEqual(noticeView);
  const card = page.locator(`.nest-composition-card[data-nest-id="${notice!.v1}"]`);
  await expect(card).toContainText("更新予告・予約停止まで");
  await expect(card).toHaveAttribute("aria-label", /更新予告/);
  await page.evaluate(
    (ms) => window.e2eMode.advanceClockMs!(ms),
    (notice!.v2 - notice!.tick) * MS_PER_TICK,
  );
  await expect.poll(() => page.evaluate(() => window.e2eMode.latestTick)).toBe(notice!.v2 + 1);
  expect((await page.evaluate(() => window.e2eMode.latestState))!.view).toEqual(cutoffView);
  await expect(card).toContainText("更新待ち・残りの予約を排出");
  await page.evaluate(
    (ms) => window.e2eMode.advanceClockMs!(ms),
    (retire!.tick - notice!.v2) * MS_PER_TICK,
  );
  await expect.poll(() => page.evaluate(() => window.e2eMode.latestTick)).toBe(retire!.tick + 1);
  const after = await page.evaluate(() => window.e2eMode.latestState);
  expect(after!.events).toContainEqual(retire);
  expect(after!.view).toEqual(reference.view());
  expect(after!.view.nests.some((n) => n.id === notice!.v1)).toBe(false);
  expect(after!.view.nests.some((n) => !n.open && n.id > notice!.v1)).toBe(true);
  await expect(card).toHaveCount(0);
  await page.evaluate((ms) => window.e2eMode.advanceClockMs!(ms), 30_000 * MS_PER_TICK);
  await expect(result(page)).toBeVisible({ timeout: 30_000 });
  const [run] = await page.evaluate(() => window.e2eMode.ended);
  expect(run!.replay.setup).toEqual(trial);
  expect(run!.replay.play_mode).toBe("debug");
  expect(
    run!.result.record.nest_renewals?.some(
      (n) => n.nest === notice!.v1 && n.end_kind === "natural",
    ),
  ).toBe(true);
  expect(run!.result.record.nests_destroyed.some((n) => n.nest === notice!.v1)).toBe(false);
  expect(replaySession(run!.replay).result).toEqual(run!.result);
  await expect(result(page)).toContainText("デバッグ（MP・保存なし）");
  await assertIsolated(page);
  expect(errors).toEqual([]);
});

test("job growth trial uses real Worker stats and never enters normal progression (#175)", async ({
  page,
}) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { status: "guest", providers: ["google"] } }),
  );
  await page.goto("/?mode=normal&setup=job_growth_trial&seed=1");
  await expect(formation(page)).toBeVisible();
  await expect(formation(page).getByRole("status")).toContainText("試遊URLの指定を使用しません");
  await formation(page).getByRole("button", { name: "ランを始める" }).click();
  await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
  expect((await starts(page))[0]!.setup?.job_levels).toBeUndefined();

  await page.goto("/?mode=debug");
  await chooser(page).getByLabel("試遊する準備").selectOption("job_growth_trial");
  await chooser(page)
    .getByLabel(/シード/)
    .fill("1");
  await chooser(page).getByRole("button", { name: "試遊を始める" }).click();
  await expect(page.locator(".debug-mode-badge")).toHaveText("デバッグ・MPなし");
  await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
  const [started] = await page.evaluate(() => window.e2eMode.started);
  expect(started!.setup).toEqual(resolveSetupPreset("job_growth_trial"));
  expect(
    started!.view.adventurers.map(({ job, max_hp, attack }) => ({ job, max_hp, attack })),
  ).toEqual([
    { job: "paladin", max_hp: 2015, attack: 175 },
    { job: "bowmaster", max_hp: 892, attack: 131 },
  ]);
  await assertIsolated(page);
  await page.evaluate(() => window.e2eMode.advance!());
  await expect(result(page)).toBeVisible({ timeout: 30_000 });
  const [ended] = await page.evaluate(() => window.e2eMode.ended);
  expect(ended!.replay.play_mode).toBe("debug");
  expect(ended!.replay.setup.job_levels).toEqual(started!.setup.job_levels);
  expect(replaySession(ended!.replay).result).toEqual(ended!.result);
  await assertIsolated(page);
});

test("ability growth trial exposes candidate caps and isolates actual Worker preparation (#467)", async ({
  page,
}) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { status: "guest", providers: ["google"] } }),
  );
  await page.goto("/?mode=normal&setup=ability_growth_trial&seed=1");
  await expect(formation(page)).toBeVisible();
  await expect(formation(page).getByRole("status")).toContainText("試遊URLの指定を使用しません");
  await formation(page).getByRole("button", { name: "ランを始める" }).click();
  await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
  expect((await starts(page))[0]!.setup?.ability_levels).toBeUndefined();
  await page.goto("/?mode=debug");
  await chooser(page).getByLabel("試遊する準備").selectOption("ability_growth_trial");
  await expect(chooser(page)).toContainText("TP上限候補 4");
  await expect(chooser(page)).toContainText("この比較準備ではTP強化なし");
  await chooser(page)
    .getByLabel(/シード/)
    .fill("1");
  await chooser(page).getByRole("button", { name: "試遊を始める" }).click();
  await expect(page.locator(".debug-mode-badge")).toHaveText("デバッグ・MPなし");
  await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
  const [started] = await page.evaluate(() => window.e2eMode.started);
  expect(started!.setup).toEqual(resolveSetupPreset("ability_growth_trial"));
  await assertIsolated(page);
  await page.evaluate(() => window.e2eMode.advance!());
  await expect(result(page)).toBeVisible({ timeout: 30_000 });
  const [ended] = await page.evaluate(() => window.e2eMode.ended);
  expect(ended!.replay.play_mode).toBe("debug");
  expect(ended!.replay.setup.ability_levels).toEqual(started!.setup.ability_levels);
  expect(replaySession(ended!.replay).result).toEqual(ended!.result);
  await assertIsolated(page);
});

test("individual ultimate growth stays in debug and casts through the real Worker (#466)", async ({
  page,
}) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { status: "guest", providers: ["google"] } }),
  );
  await installFixedWorkerClock(page);
  await page.goto("/?mode=normal&setup=ultimate_growth_trial&seed=1");
  await expect(formation(page)).toBeVisible();
  await expect(formation(page).getByRole("status")).toContainText("試遊URLの指定を使用しません");
  await formation(page).getByRole("button", { name: "ランを始める" }).click();
  await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
  expect((await starts(page))[0]!.setup?.ultimate_levels).toBeUndefined();

  const setup = resolveSetupPreset("ultimate_growth_trial");
  const reference = new Session({ seed: 1, setup, playMode: "debug" });
  while (reference.tick() < 1000 && !reference.view().squads[0]!.ultimate?.ready) {
    reference.stepOnce();
  }
  const ready = reference.view().squads[0]!.ultimate!;
  expect(ready.ready).toBe(true);
  expect(ready.effective_total).toBeGreaterThan(0);

  await page.goto("/?mode=debug");
  await chooser(page).getByLabel("試遊する準備").selectOption("ultimate_growth_trial");
  await chooser(page)
    .getByLabel(/シード/)
    .fill("1");
  await chooser(page).getByRole("button", { name: "試遊を始める" }).click();
  await expect(page.locator(".debug-mode-badge")).toHaveText("デバッグ・MPなし");
  await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
  const [started] = await page.evaluate(() => window.e2eMode.started);
  expect(started!.setup).toEqual(setup);
  await assertIsolated(page);
  const skill = page.locator(".ultimate-btn");
  await expect(skill).toBeDisabled();
  await page.evaluate((ms) => {
    window.e2eMode.advance!(1);
    window.e2eMode.advanceClockMs!(ms);
  }, reference.tick() * MS_PER_TICK);
  await expect
    .poll(() => page.evaluate(() => window.e2eMode.latestState?.tick))
    .toBe(reference.tick());
  expect(await page.evaluate(() => window.e2eMode.latestState?.view.squads[0]!.ultimate)).toEqual(
    ready,
  );
  await expect(skill).toBeEnabled();
  await skill.click();
  await page.evaluate((ms) => window.e2eMode.advanceClockMs!(ms), MS_PER_TICK);
  await expect
    .poll(() => page.evaluate(() => window.e2eMode.ultimateEvents?.some((ev) => ev.kind === 22)))
    .toBe(true);
  await expect(skill).toBeDisabled();
  await page.evaluate((ms) => window.e2eMode.advanceClockMs!(ms), 30_000 * MS_PER_TICK);
  await expect(result(page)).toBeVisible({ timeout: 30_000 });
  const [ended] = await page.evaluate(() => window.e2eMode.ended);
  expect(ended!.replay.play_mode).toBe("debug");
  expect(ended!.replay.setup.ultimate_levels).toEqual(setup.ultimate_levels);
  expect(ended!.result.record.ultimates?.[0]).toMatchObject({
    job: "paladin",
    effective_total: ready.effective_total,
  });
  expect(replaySession(ended!.replay).result).toEqual(ended!.result);
  await assertIsolated(page);
});

function abilityTpControls(page: Page, reference: Session) {
  const squad = (n: number) => page.getByRole("button", { name: new RegExp(`^部隊${n}・`) });
  const ability = (label: string) =>
    page.getByRole("button", { name: new RegExp(`^${label} TP強化`) });
  const advance = async (ticks: number) => {
    await page.evaluate((ms) => {
      window.e2eMode.advance!(1);
      window.e2eMode.advanceClockMs!(ms);
    }, ticks * MS_PER_TICK);
    await expect
      .poll(() => page.evaluate(() => window.e2eMode.latestState?.tick))
      .toBe(reference.tick());
    expect(await page.evaluate(() => window.e2eMode.latestState!.view)).toEqual(reference.view());
  };
  const buy = async (button: ReturnType<typeof ability>, q: number, node: string) => {
    await button.click();
    reference.enqueue({ type: "buy", squad: q, node }, "player");
    expect(reference.stepOnce().rejections).toEqual([]);
    await advance(1);
  };
  return { squad, ability, advance, buy };
}

test("ability TP trial separates real purchases and deployment at phone and PC widths (#479)", async ({
  page,
}) => {
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { status: "guest", providers: ["google"] } }),
  );
  await installFixedWorkerClock(page);
  await page.goto("/?mode=normal&setup=ability_tp_trial&seed=1");
  await expect(formation(page)).toBeVisible();
  await expect(formation(page).getByRole("status")).toContainText("試遊URLの指定を使用しません");
  await formation(page).getByRole("button", { name: "ランを始める" }).click();
  await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
  expect((await starts(page))[0]!.setup?.ability_tp_trial).toBeUndefined();
  await expect(page.locator(".control-abilities")).toBeHidden();
  await expect(page.locator(".deploy-btn")).toBeHidden();
  await page.goto("/?mode=debug");
  await chooser(page).getByLabel("試遊する準備").selectOption("ability_tp_trial");
  await expect(chooser(page)).toContainText("購入は部隊パネルから");
  await chooser(page)
    .getByLabel(/シード/)
    .fill("1");
  await chooser(page).getByRole("button", { name: "試遊を始める" }).click();
  await expect(page.locator(".debug-mode-badge")).toHaveText("デバッグ・MPなし");
  await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
  const [started] = await page.evaluate(() => window.e2eMode.started);
  const setup = resolveSetupPreset("ability_tp_trial");
  expect(started!.setup).toEqual(setup);
  expect(started!.view.squads[0]!.ability_upgrades![0]).toMatchObject({
    ability: "snipe",
    level: 0,
    cap: 4,
    next_cost: 4,
    ready: true,
  });
  const reference = new Session({ seed: 1, setup, playMode: "debug" });
  const { squad, ability, buy } = abilityTpControls(page, reference);
  await expect(ability("狙い撃ち")).toHaveAccessibleName(/Lv0\/4・4 TP.*購入可/);
  await expect(ability("狙い撃ち")).toContainText("特効加算 115→135%");
  const goddess = page.locator(".goddess-btn");
  await goddess.click();
  await expect(ability("狙い撃ち")).toBeDisabled();
  await expect(ability("狙い撃ち")).toContainText("女神ON");
  await goddess.click();
  await expect.poll(() => page.evaluate(() => window.e2eMode.adjutants?.[0])).toBe(false);
  await buy(ability("狙い撃ち"), 1, "ability_upgrade:snipe");
  await expect(ability("狙い撃ち")).toHaveAccessibleName(/Lv1\/4・16 TP/);
  await squad(3).click();
  await expect(page.locator(".deploy-btn")).toBeDisabled();
  await expect(ability("火球")).toBeDisabled();
  await expect(ability("火球")).toContainText("未出撃");
  // All three offers fit with existing purchases and tools at phone and PC widths.
  for (const width of [360, 412, 1280]) {
    await page.setViewportSize({ width, height: 768 });
    for (const control of await page.locator("#control-panel .control-btn:visible").all()) {
      const rect = (await control.boundingBox())!;
      expect(rect.width).toBeGreaterThanOrEqual(40);
      expect(rect.height).toBeGreaterThanOrEqual(40);
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width).toBeLessThanOrEqual(width);
    }
  }
  await squad(2).click();
  await expect(ability("狙い撃ち")).toHaveAccessibleName(/Lv0\/4.*未出撃/);
  const recruit = page.locator(".buy-btn").first();
  await expect(recruit).toHaveAccessibleName(/^増員/);
  await expect(recruit).toBeDisabled();
  await buy(page.locator(".deploy-btn"), 2, "deploy");
  await expect(page.locator(".deploy-btn")).toBeHidden();
  await buy(ability("狙い撃ち"), 2, "ability_upgrade:snipe");
  await buy(recruit, 2, "recruit");
  await buy(page.getByRole("button", { name: /^強化/ }), 2, "upgrade");
  await expect(ability("狙い撃ち")).toHaveAccessibleName(/Lv1\/4/);
  expect(reference.view().squads[1]!.members).toBe(2);

  await assertIsolated(page);
});

test("ability TP trial inherits growth on recruitment and revival and replays the real Worker (#479)", async ({
  page,
}) => {
  await installFixedWorkerClock(page);
  const setup = resolveSetupPreset("ability_tp_trial");
  const reference = new Session({ seed: 1, setup, playMode: "debug" });
  await page.goto("/?mode=debug&setup=ability_tp_trial&seed=1");
  await expect(page.locator(".debug-mode-badge")).toHaveText("デバッグ・MPなし");
  await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
  const { ability, buy, advance } = abilityTpControls(page, reference);
  await buy(ability("狙い撃ち"), 1, "ability_upgrade:snipe");
  await buy(page.locator(".buy-btn").first(), 1, "recruit");
  await expect(ability("狙い撃ち")).toHaveAccessibleName(/Lv1\/4/);
  expect(reference.view().squads[0]!.members).toBe(3);

  // Find a real loss in deterministic 50-tick checkpoints instead of producing
  // and comparing thousands of unused intermediate View snapshots on a CI CPU.
  const beforeDown = reference.tick();
  while (!reference.over() && reference.view().squads[0]!.downed === 0) {
    reference.advanceBy(50 * MS_PER_TICK);
  }
  expect(reference.over()).toBe(false);
  const downed = reference.view().squads[0]!.downed;
  expect(downed).toBeGreaterThan(0);
  await advance(reference.tick() - beforeDown);
  await buy(page.getByRole("button", { name: /^その場の復活/ }), 1, "revive");
  expect(reference.view().squads[0]!.downed).toBeLessThan(downed);
  await expect(ability("狙い撃ち")).toHaveAccessibleName(/Lv1\/4/);
  while (!reference.over()) reference.advanceBy(60_000);
  // Oversupply elapsed time to permit the terminal tick despite any fractional
  // clock remainder. The full reference result and replay must still be exact.
  await page.evaluate((ms) => window.e2eMode.advanceClockMs!(ms), 30_000 * MS_PER_TICK);
  await expect(result(page)).toBeVisible({ timeout: 30_000 });
  const [ended] = await page.evaluate(() => window.e2eMode.ended);
  expect(ended!.replay.setup.ability_tp_trial).toBe(true);
  expect(ended!.replay.commands).toEqual(reference.replay().commands);
  expect(ended!.replay.commands).toHaveLength(3);
  expect(ended!.result.record.loot_spent).toContainEqual({
    node: "ability_upgrade:snipe",
    count: 1,
    loot_centi: 400,
  });
  expect(ended!.result).toEqual(reference.result());
  expect(replaySession(ended!.replay).result).toEqual(ended!.result);
  await assertIsolated(page);
});

test("grouped native debug chooser keeps all IDs, comparison hints and existing launch rules (#533)", async ({
  page,
}) => {
  await installFixedWorkerClock(page);
  await page.goto("/?mode=debug");
  const launch = chooser(page);
  const setup = launch.getByLabel("試遊する準備");
  const goddess = launch.getByLabel("女神の試遊設定（仮性能）");
  await expect(launch).toBeVisible();
  expect(await starts(page)).toEqual([]);
  await assertIsolated(page);
  await expect(setup).toHaveValue("default");
  await expect(goddess).toHaveValue("");
  const optionValues = (selector: string) =>
    launch
      .locator(selector)
      .evaluateAll((options) =>
        options.map((option) => (option as HTMLOptionElement).value).sort(),
      );
  expect(await optionValues("#debug-setup optgroup option")).toEqual(
    [...SETUP_PRESET_NAMES].sort(),
  );
  expect(await optionValues("#debug-goddess optgroup option")).toEqual(
    ["", ...GODDESS_TRIAL_NAMES, ...goddessRoster().map((r) => r.id)].sort(),
  );
  await expect(setup.locator("option")).toHaveCount(SETUP_PRESET_NAMES.length);
  await expect(goddess.locator("option")).toHaveCount(
    1 + GODDESS_TRIAL_NAMES.length + goddessRoster().length,
  );
  await expect(launch.locator("#debug-goddess-summary")).toContainText("開始時はOFF");
  await setup.selectOption("front_renewal_trial");
  await expect(launch.locator("#debug-setup-summary")).toContainText("対照：速敵");
  await setup.selectOption("ranged_enemy_trial");
  await expect(launch.locator("#debug-setup-summary")).toContainText("進行早送り");
  await setup.selectOption("ability_tp_trial");
  await expect(launch.locator("#debug-setup-summary")).toContainText("対照：能力MP改修");
  await expect(launch).not.toContainText("通常販売なし");
  await goddess.selectOption("shared_ability_tp");
  await expect(goddess).toHaveValue("shared_ability_tp");
  await setup.selectOption("squads_8_trial");
  await expect(goddess).toHaveValue("");
  await expect(goddess.locator('option[value="shared_ability_tp"]')).toBeDisabled();
  await goddess.selectOption("shared_multifront");
  await expect(launch.locator("#debug-goddess-summary")).toContainText("対照：多方面配備の対照");
  const details = launch.getByRole("checkbox", { name: /詳細デバッグ表示/ });
  await expect(details).not.toBeChecked();
  await details.check();
  // User override must persist when setup changes.
  await setup.selectOption("squads_20_trial");
  await expect(details).toBeChecked();
  await expect(launch.locator("#debug-setup-summary")).toContainText(
    "実端末の動作保証ではありません",
  );
  await setup.selectOption("squads_8_trial");
  for (const width of [360, 412, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    for (const control of [setup, goddess, launch.getByRole("button", { name: "試遊を始める" })]) {
      const box = await control.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(40);
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
  }
  await launch.getByLabel(/シード/).fill("1");
  await launch.getByRole("button", { name: "試遊を始める" }).click();
  const expected = resolveSetupPreset("squads_8_trial");
  await expect
    .poll(() => starts(page))
    .toMatchObject([
      {
        seed: 1,
        playMode: "debug",
        setup: expected,
        adjutants: debugGoddessTrialAdjutants("shared_multifront", expected.squad_jobs.length),
      },
    ]);
  await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
  await expect(page.locator(".debug-mode-badge")).toHaveText("デバッグ・MPなし");
  await assertIsolated(page);
});

// #547: both named preparations are real debug Worker paths, with the exact
// measured guard input derived independently in a reference Session. No faster
// enemy settings or forced fixture enemy is used.
for (const preset of ["ranged_early_trial", "ranged_standoff_trial"] as const)
  test(`${preset} reproduces the measured ranged encounter in the real Worker (#547)`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/api/me", (route) =>
      route.fulfill({ json: { status: "guest", providers: ["google"] } }),
    );
    await installFixedWorkerClock(page);
    await page.goto(`/?mode=normal&setup=${preset}&seed=1`);
    await expect(formation(page)).toBeVisible();
    await expect(formation(page).getByRole("status")).toContainText("試遊URLの指定を使用しません");
    await formation(page).getByRole("button", { name: "ランを始める" }).click();
    await expect
      .poll(() => starts(page))
      .toMatchObject([{ setup: runFromProfile(SAVE).setup, playMode: "normal" }]);
    expect((await starts(page))[0]!.setup?.ranged_standoff_trial).toBeUndefined();
    await page.goto("/?mode=debug");
    const setupSelect = chooser(page).getByLabel("試遊する準備");
    await expect(
      setupSelect.locator(`optgroup[label="敵・闇だまり・攻略報酬"] option[value="${preset}"]`),
    ).toContainText("遠撃ち5%早期露出");
    await setupSelect.selectOption(preset);
    await expect(chooser(page)).toContainText(
      preset === "ranged_early_trial" ? "索敵は従来" : "遠撃ちだけ実射程",
    );
    await chooser(page)
      .getByLabel(/シード/)
      .fill("1");
    await chooser(page).getByRole("button", { name: "試遊を始める" }).click();
    const setup = resolveSetupPreset(preset);
    await expect.poll(() => starts(page)).toMatchObject([{ seed: 1, setup, playMode: "debug" }]);
    await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
    await expect(page.locator(".debug-mode-badge")).toHaveText("デバッグ・MPなし");
    await expect(page.locator(".nest-composition-card").first()).toContainText("遠0%");
    await assertIsolated(page);
    const reference = new Session({ seed: 1, setup, playMode: "debug" });
    const bot = createRunBot("gather_mix", setup, "5130554675137377117");
    bot.useTerrain?.(reference.terrainView());
    let forecast: ReturnType<Session["view"]> | undefined;
    while (!reference.over()) {
      for (const cmd of bot.act(reference.view()))
        expect(reference.enqueue(cmd, "agent").queued).toBe(true);
      const step = reference.stepOnce();
      if (forecast === undefined && step.view.markers.some((m) => (m.kind_counts?.ranged ?? 0) > 0))
        forecast = structuredClone(step.view);
    }
    expect(forecast).toBeDefined();
    const tape = reference.replay().commands;
    const boundary = forecast!.tick;
    await page.evaluate(
      ({ commands, tick, ms }) => {
        window.e2eMode.advance!(1);
        window.e2eMode.runCommandTape!(commands, tick, ms);
      },
      { commands: tape.filter((c) => c.tick < boundary), tick: boundary, ms: MS_PER_TICK },
    );
    await expect
      .poll(() => page.evaluate(() => window.e2eMode.latestTick), { timeout: 15_000 })
      .toBe(boundary);
    expect((await page.evaluate(() => window.e2eMode.latestState))!.view).toEqual(forecast);
    await expect(page.locator(".nest-composition-card").first()).toContainText("遠5%");
    await page.evaluate(
      ({ commands, tick, ms }) => window.e2eMode.runCommandTape!(commands, tick, ms),
      {
        commands: tape.filter((c) => c.tick >= boundary),
        // Allow the host to observe the final fall boundary; no more commands.
        tick: reference.view().tick + 60_000 / MS_PER_TICK,
        ms: MS_PER_TICK,
      },
    );
    await expect(result(page)).toBeVisible({ timeout: 30_000 });
    const observed = await page.evaluate(() => ({
      ended: window.e2eMode.ended,
      spawned: window.e2eMode.rangedTrialBorn,
      hits: window.e2eMode.rangedTrialHits,
    }));
    expect(observed.ended).toHaveLength(1);
    const run = observed.ended[0]!;
    expect(run.result).toEqual(reference.result());
    expect(run.replay.commands).toEqual(tape);
    expect(run.replay.setup).toEqual(setup);
    expect(run.replay.play_mode).toBe("debug");
    expect(run.replay.command_sources.every((s) => s === "agent")).toBe(true);
    expect(observed.spawned).toBe(37);
    expect(observed.hits).toBe(preset === "ranged_early_trial" ? 99 : 2609);
    expect(replaySession(run.replay).result).toEqual(run.result);
    await expect(result(page)).toContainText("デバッグ（MP・保存なし）");
    await assertIsolated(page);
    expect(errors).toEqual([]);
  });

// #579: send the exact #577 early control policy through the real Worker
// protocol with its newly legal paired cancellation preparation. This is
// deterministic input, not a faster test-only enemy/payout configuration.
test("standoff plus booked-wave payout reproduces actual measured credit and ranged combat (#579)", async ({
  page,
}) => {
  const preset = "ranged_standoff_cancelled_wave_payout";
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { status: "guest", providers: ["google"] } }),
  );
  await installFixedWorkerClock(page);
  await page.goto(`/?mode=normal&setup=${preset}&seed=1`);
  await expect(formation(page)).toBeVisible();
  await expect(formation(page).getByRole("status")).toContainText("試遊URLの指定を使用しません");
  await formation(page).getByRole("button", { name: "ランを始める" }).click();
  await expect
    .poll(() => starts(page))
    .toMatchObject([{ setup: runFromProfile(SAVE).setup, playMode: "normal" }]);
  const normal = (await starts(page))[0]!.setup!;
  expect(normal.ranged_standoff_trial).toBeUndefined();
  expect(normal.cancelled_wave_payout_trial).toBeUndefined();
  await page.goto("/?mode=debug");
  const select = chooser(page).getByLabel("試遊する準備");
  await expect(
    select.locator(`optgroup[label="敵・闇だまり・攻略報酬"] option[value="${preset}"]`),
  ).toContainText("確定取消波TP");
  await select.selectOption(preset);
  await expect(chooser(page)).toContainText("確定済み取消波の名目TPだけ追加");
  await chooser(page)
    .getByLabel(/シード/)
    .fill("1");
  const details = chooser(page).getByLabel(/詳細デバッグ表示/);
  await expect(details).not.toBeChecked();
  await details.check();
  await chooser(page).getByRole("button", { name: "試遊を始める" }).click();
  const setup = resolveSetupPreset(preset);
  expect(setup).toEqual({
    ...resolveSetupPreset("ranged_standoff_trial"),
    cancelled_wave_payout_trial: true,
  });
  await expect.poll(() => starts(page)).toMatchObject([{ seed: 1, setup, playMode: "debug" }]);
  await expect.poll(() => page.evaluate(() => window.e2eMode.started.length)).toBe(1);
  await expect(page.locator(".debug-mode-badge")).toHaveText("デバッグ・MPなし");
  await assertIsolated(page);
  const reference = new Session({ seed: 1, setup, playMode: "debug" });
  const bot = createRunBot("skilled_human", setup, "11008297452310979733");
  bot.useTerrain?.(reference.terrainView());
  let reward: SessionEvent | undefined;
  let pre: ReturnType<Session["view"]> | undefined, post: ReturnType<Session["view"]> | undefined;
  while (!reference.over()) {
    const before = reference.view();
    for (const c of bot.act(before)) expect(reference.enqueue(c, "agent").queued).toBe(true);
    const step = reference.stepOnce();
    const first = step.events.find((e) => e.kind === EV_NEST_DESTROY && e.v3 > 0);
    if (!reward && first) {
      reward = first;
      pre = structuredClone(before);
      post = structuredClone(step.view);
    }
  }
  expect(reward).toMatchObject({ tick: 264, v1: 1, v3: 10400 });
  expect(pre!.tick).toBe(264);
  expect(post!.tick).toBe(265);
  const tape = reference.replay().commands;
  await page.evaluate(
    ({ commands, tick, ms }) => {
      window.e2eMode.advance!(1);
      window.e2eMode.runCommandTape!(commands, tick, ms);
    },
    { commands: tape.filter((c) => c.tick < reward!.tick), tick: reward!.tick, ms: MS_PER_TICK },
  );
  await expect
    .poll(() => page.evaluate(() => window.e2eMode.latestTick), { timeout: 15_000 })
    .toBe(reward!.tick);
  expect((await page.evaluate(() => window.e2eMode.latestState))!.view).toEqual(pre);
  await page.evaluate(
    ({ commands, tick, ms }) => window.e2eMode.runCommandTape!(commands, tick, ms),
    {
      commands: tape.filter((c) => c.tick === reward!.tick),
      tick: reward!.tick + 1,
      ms: MS_PER_TICK,
    },
  );
  await expect.poll(() => page.evaluate(() => window.e2eMode.latestTick)).toBe(reward!.tick + 1);
  const observed = await page.evaluate(() => window.e2eMode.latestState);
  expect(observed!.events).toContainEqual(reward);
  expect(observed!.view).toEqual(post);
  await expect(page.getByText("闇だまり攻略 +104 TP", { exact: true }).first()).toBeVisible();
  await page.evaluate(
    ({ commands, tick, ms }) => window.e2eMode.runCommandTape!(commands, tick, ms),
    {
      commands: tape.filter((c) => c.tick > reward!.tick),
      tick: reference.view().tick + 60_000 / MS_PER_TICK,
      ms: MS_PER_TICK,
    },
  );
  await expect(result(page)).toBeVisible({ timeout: 30_000 });
  const trace = await page.evaluate(() => ({
    ended: window.e2eMode.ended,
    rewards: window.e2eMode.nestRewardEvents ?? [],
    born: window.e2eMode.rangedTrialBorn,
    hits: window.e2eMode.rangedTrialHits,
  }));
  expect(trace.ended).toHaveLength(1);
  const run = trace.ended[0]!;
  expect(run.result).toEqual(reference.result());
  expect(run.result.score).toBe(8288);
  expect(run.result.end_tick).toBe(4128);
  expect(trace.born).toBe(388);
  expect(trace.hits).toBe(14991);
  expect(trace.rewards).toHaveLength(run.result.nests_destroyed);
  expect(trace.rewards[0]!.v3).toBe(0);
  expect(trace.rewards.reduce((n, e) => n + e.v3, 0)).toBe(108800);
  expect(run.result.record.loot_nests_centi).toBe(108800);
  expect(run.replay.commands).toEqual(tape);
  expect(run.replay.setup).toEqual(setup);
  expect(run.replay.play_mode).toBe("debug");
  expect(run.replay.command_sources.every((s) => s === "agent")).toBe(true);
  expect(replaySession(run.replay).result).toEqual(run.result);
  await expect(result(page)).toContainText("闇だまり攻略獲得");
  await expect(result(page)).toContainText("デバッグ（MP・保存なし）");
  await assertIsolated(page);
  expect(errors).toEqual([]);
});
