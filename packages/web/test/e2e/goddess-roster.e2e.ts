import {
  replaySession,
  normalOriginFromProfile,
  runFromProfile,
  normalRunStars,
  type SessionConfig,
  type WorkerRequest,
  type WorkerResponse,
  type SavedProfile,
} from "@g-iolite/session";
import { runSim } from "@g-iolite/core";
import { expect, test, type Page } from "@playwright/test";
import { installFixedWorkerClock } from "./fixedWorkerClock.js";
type Ended = Extract<WorkerResponse, { type: "ended" }>;
declare global {
  interface Window {
    roster154: {
      starts: SessionConfig[];
      requests: WorkerRequest[];
      states: readonly boolean[][];
      tick: number;
      ended: Ended[];
      errors: string[];
      advance?: (ms: number) => void;
    };
  }
}
function hook(): void {
  const x: Window["roster154"] = (window.roster154 = {
    starts: [],
    requests: [],
    states: [],
    tick: 0,
    ended: [],
    errors: [],
  });
  const observed = new WeakSet<Worker>();
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (this: Worker, msg: WorkerRequest): void {
    if (!observed.has(this)) {
      observed.add(this);
      this.addEventListener("message", (ev: MessageEvent<WorkerResponse>) => {
        const m = ev.data;
        if (m.type === "started" || m.type === "adjutant_state")
          x.states = [...x.states, [...m.adjutantSquads]];
        if (m.type === "tick" || m.type === "ended") x.tick = m.tick;
        if (m.type === "ended") x.ended.push(m);
        if (m.type === "error") x.errors.push(m.message);
      });
    }
    x.requests.push(structuredClone(msg));
    if (msg.type === "start") {
      x.starts.push(structuredClone(msg.config));
      x.advance = (ms) => {
        post.call(this, { type: "e2e_clock_advance", ms } as unknown as WorkerRequest);
        post.call(this, { type: "set_speed", speed: 1 });
      };
    }
    post.call(this, msg);
  };
}
async function ready(page: Page, n: number): Promise<SessionConfig> {
  await expect
    .poll(() => page.evaluate(() => window.roster154.states.at(-1)))
    .toEqual(Array(n).fill(true));
  return page.evaluate(() => window.roster154.starts[0]!);
}
async function finish(page: Page): Promise<Ended> {
  await page.evaluate(() => window.roster154.advance!(1_000_000));
  await expect(page.getByRole("dialog", { name: "ラン結果の内訳" })).toBeVisible({
    timeout: 30_000,
  });
  expect(await page.evaluate(() => window.roster154.errors)).toEqual([]);
  return page.evaluate(() => window.roster154.ended[0]!);
}
test("stage-7 selector chooses nine trial names and fixed growth; restore one ID and replay", async ({
  page,
}) => {
  await installFixedWorkerClock(page);
  await page.addInitScript(hook);
  await page.goto("/?mode=debug");
  await page.locator("#debug-setup").selectOption("stage7_goddess_trial");
  const select = page.locator("#debug-goddess");
  for (const id of [
    "iolite",
    "pyrite",
    "turquoise",
    "selenite",
    "citrine",
    "fluorite",
    "mica",
    "garnet",
    "aquamarine",
  ])
    await expect(select.locator(`option[value=${id}]`)).toHaveCount(1);
  await select.selectOption("mica");
  await page.locator("#debug-goddess-capacity").selectOption("2");
  await page.locator("#debug-goddess-reaction").selectOption("1");
  await expect(page.getByText(/手数 18\/分（Lv2）、反応 1〜3秒（Lv1）/)).toBeVisible();
  await page.locator("#debug-seed").fill("1");
  await page.getByRole("button", { name: "試遊を始める" }).click();
  const cfg = await ready(page, 4);
  expect(cfg.playMode).toBe("debug");
  expect(cfg.normalOrigin).toBeUndefined();
  expect(
    Object.values(cfg.adjutants!).every(
      (c) =>
        c?.goddess_id === "mica" &&
        c.profile_version === 1 &&
        c.capacity_level === 2 &&
        c.reaction_level === 1,
    ),
  ).toBe(true);
  await expect(page.getByText(/マイカ（超上位・複数方面）・仮性能：手数 18\/分/)).toBeVisible();
  await page.evaluate(() => window.roster154.advance!(40_000));
  await expect.poll(() => page.evaluate(() => window.roster154.tick)).toBeGreaterThanOrEqual(400);
  const menu = page.getByRole("button", { name: "メニュー" });
  await menu.click();
  await page.getByRole("button", { name: "マイカ 全部隊 OFF", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.roster154.states.at(-1)))
    .toEqual(Array(4).fill(false));
  await page.getByRole("button", { name: "マイカ 全部隊 ON", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.roster154.states.at(-1)))
    .toEqual(Array(4).fill(true));
  await menu.click();
  const end = await finish(page);
  const toggles = end.replay.adjutant_log.filter((e) => e.enabled);
  expect(toggles).toHaveLength(8);
  expect(
    toggles.every(
      (e) => e.goddess_id === "mica" && e.capacity_level === 2 && e.reaction_level === 1,
    ),
  ).toBe(true);
  expect(end.replay.normal_origin).toBeUndefined();
  expect(end.replay.commands.length).toBeGreaterThan(0);
  await expect(page.locator('[aria-label="女神の判断ログ"]')).toContainText("マイカ");
});
test("20 debug prepared slots share grown Aquamarine identity and levels; no normal save origin", async ({
  page,
}) => {
  await installFixedWorkerClock(page);
  await page.addInitScript(hook);
  await page.goto(
    "/?mode=debug&setup=squads_20_trial&goddess=aquamarine&capacity=3&reaction=3&seed=1",
  );
  const cfg = await ready(page, 20);
  expect(cfg.traceGoddessDecisions).toBeUndefined();
  expect(
    Object.values(cfg.adjutants!).every(
      (c) => c?.goddess_id === "aquamarine" && c.capacity_level === 3 && c.reaction_level === 3,
    ),
  ).toBe(true);
  const end = await finish(page);
  expect(end.replay.normal_origin).toBeUndefined();
  expect(end.replay.adjutant_log.filter((e) => e.enabled)).toHaveLength(20);
  expect(end.replay.commands.length).toBeGreaterThan(0);
});
test("normal mode ignores roster and levels, retains schema3 ability and schema1 goddess origin and ordinary Iolite", async ({
  page,
}) => {
  await installFixedWorkerClock(page);
  await page.addInitScript(hook);
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { status: "guest", providers: ["google"] } }),
  );
  await page.goto("/?mode=normal&goddess=garnet&capacity=3&reaction=3&debug");
  const formation = page.getByRole("dialog", { name: "編成画面" });
  const iolite = formation.getByRole("button", { name: "部隊1の女神 アイオライト" });
  await iolite.click();
  await expect(iolite).toHaveAttribute("aria-pressed", "true");
  await formation.getByRole("button", { name: "ランを始める" }).click();
  await expect.poll(() => page.evaluate(() => window.roster154.starts.length)).toBe(1);
  const cfg = await page.evaluate(() => window.roster154.starts[0]!);
  expect(cfg.playMode).toBe("normal");
  expect(cfg.normalOrigin?.ability_schema_version).toBe(3);
  expect(cfg.normalOrigin?.economy_schema_version).toBe(1);
  expect(cfg.setup).toMatchObject({ economy_rules: "none", ability_rules: "lineage_passive" });
  expect(cfg.traceGoddessDecisions).toBeUndefined();
  expect(cfg.normalOrigin?.goddess_schema_version).toBe(1);
  expect(cfg.normalOrigin?.formation.goddess_ids).toEqual(["iolite"]);
  expect(cfg.adjutants).toEqual({
    1: {
      kind: "profiled_goddess",
      goddess_id: "iolite",
      profile_version: 1,
      capacity_level: 0,
      reaction_level: 0,
    },
  });
  await expect.poll(() => page.evaluate(() => window.roster154.states.at(-1))).toEqual([true]);
  await expect(page.locator('[aria-label="女神の判断ログ"]')).toHaveCount(0);
});

test("ordinary mixed goddess assignments survive real Worker toggles, result and reload (#319)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 412, height: 780 });
  await installFixedWorkerClock(page);
  await page.addInitScript(hook);
  await page.addInitScript(() => {
    if (sessionStorage.getItem("roster319-seeded")) return;
    sessionStorage.setItem("roster319-seeded", "1");
    localStorage.setItem(
      "g-iolite.profile",
      JSON.stringify({
        schema_version: 4,
        stars: 123,
        opened: [
          "squads_2",
          "squads_3",
          "squads_4",
          "squad_limit_up_1",
          "squad_limit_up_2",
          "squad_limit_up_3",
          "start_loot_up_1",
          "income_up_1",
          "goddess_rank_2",
          "goddess_selenite",
          "goddess_level_selenite_capacity_1",
        ],
        formation: null,
      }),
    );
  });
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { status: "guest", providers: ["google"] } }),
  );
  await page.goto("/?mode=normal&goddess=mica&capacity=3&reaction=3&debug");
  const formation = page.getByRole("dialog", { name: "編成画面" });
  await formation.locator("#formation-goddess-1").selectOption("selenite");
  await formation.locator("#formation-goddess-2").selectOption("selenite");
  await formation.locator("#formation-goddess-3").selectOption("");
  await formation.locator("#formation-goddess-toggle-1").click();
  const saved = await page.evaluate(
    () => JSON.parse(localStorage.getItem("g-iolite.profile")!) as SavedProfile,
  );
  expect(saved.formation?.goddess_ids).toEqual(["selenite", "selenite", null, "iolite"]);
  expect(saved.formation?.goddess_squads).toEqual([1]);
  await formation.getByRole("button", { name: "ランを始める" }).press("Enter");
  await expect
    .poll(() => page.evaluate(() => window.roster154.states.at(-1)))
    .toEqual([true, false, false, false]);
  const cfg = await page.evaluate(() => window.roster154.starts[0]!);
  expect(cfg.playMode).toBe("normal");
  expect(cfg.normalOrigin?.formation.goddess_ids).toEqual(saved.formation?.goddess_ids);
  const direct = runFromProfile(saved);
  expect(cfg.setup).toEqual(direct.setup);
  expect(cfg.normalOrigin).toEqual(normalOriginFromProfile(saved));
  expect(cfg.adjutants).toEqual(direct.adjutants);
  expect(cfg.adjutants).toEqual({
    1: {
      kind: "profiled_goddess",
      goddess_id: "selenite",
      profile_version: 1,
      capacity_level: 1,
      reaction_level: 0,
    },
  });
  expect(cfg.traceGoddessDecisions).toBeUndefined();
  await expect(page.locator('[aria-label="女神の判断ログ"]')).toHaveCount(0);
  const toggle = page.locator(".goddess-btn");
  await expect(toggle).toHaveAccessibleName("セレナイト: ON");
  await page.getByRole("button", { name: /^部隊2・/ }).click();
  await expect(toggle).toHaveAccessibleName("セレナイト: OFF");
  await toggle.click();
  await expect
    .poll(() => page.evaluate(() => window.roster154.states.at(-1)))
    .toEqual([true, true, false, false]);
  await page.getByRole("button", { name: /^部隊3・/ }).click();
  await expect(toggle).toHaveAccessibleName("担当なし");
  await expect(toggle).toBeDisabled();
  await page.getByRole("button", { name: "メニュー" }).click();
  await page.getByRole("button", { name: "担当女神 ON" }).click();
  await expect
    .poll(() => page.evaluate(() => window.roster154.states.at(-1)))
    .toEqual([true, true, false, true]);
  await page.evaluate(() => window.roster154.advance!(30_000));
  await expect.poll(() => page.evaluate(() => window.roster154.tick)).toBeGreaterThanOrEqual(300);
  await page.getByRole("button", { name: "担当女神 OFF" }).click();
  await expect
    .poll(() => page.evaluate(() => window.roster154.states.at(-1)))
    .toEqual([false, false, false, false]);
  await page.getByRole("button", { name: "担当女神 ON" }).click();
  await expect
    .poll(() => page.evaluate(() => window.roster154.states.at(-1)))
    .toEqual([true, true, false, true]);
  const requests = await page.evaluate(() =>
    window.roster154.requests.filter((req) => req.type === "set_assigned_goddesses"),
  );
  expect(requests).toEqual([
    { type: "set_assigned_goddesses", squad: 2, enabled: true },
    { type: "set_assigned_goddesses", enabled: true },
    { type: "set_assigned_goddesses", enabled: false },
    { type: "set_assigned_goddesses", enabled: true },
  ]);
  const ended = await finish(page);
  expect(ended.replay.normal_goddess_schema_version).toBe(1);
  expect(
    ended.replay.adjutant_log
      .filter((row) => row.enabled)
      .every((row) =>
        row.squad === 4
          ? row.goddess_id === "iolite" && row.capacity_level === 0
          : row.squad < 3 && row.goddess_id === "selenite" && row.capacity_level === 1,
      ),
  ).toBe(true);
  expect(replaySession(ended.replay)).toEqual({ replay: ended.replay, result: ended.result });
  expect(
    runSim({ seed: ended.replay.seed, setup: ended.replay.setup }, ended.replay.commands),
  ).toEqual(ended.result);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("g-iolite.profile")!))).toEqual({
    ...saved,
    stars: saved.stars + normalRunStars(ended.result, ended.replay)!.total,
  });
  await page.getByRole("button", { name: "編成画面へ" }).click();
  await page.reload();
  await expect(formation.locator("#formation-goddess-1")).toHaveValue("selenite");
  await expect(formation.locator("#formation-goddess-2")).toHaveValue("selenite");
  await expect(formation.locator("#formation-goddess-toggle-2")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(formation.locator("#formation-goddess-toggle-3")).toBeDisabled();
});
