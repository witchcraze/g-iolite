import {
  replaySession,
  type GoddessTraceEntry,
  type SessionConfig,
  type WorkerRequest,
  type WorkerResponse,
} from "@g-iolite/session";
import { expect, test, type Page } from "@playwright/test";
import { installFixedWorkerClock } from "./fixedWorkerClock.js";

type Ended = Extract<WorkerResponse, { type: "ended" }>;
declare global {
  interface Window {
    shared318: {
      starts: SessionConfig[];
      requests: WorkerRequest[];
      states: readonly boolean[][];
      rows: GoddessTraceEntry[];
      tick: number;
      ended: Ended[];
      advance?: (ms: number) => void;
      errors: string[];
    };
  }
}
function hook(): void {
  const observed: Window["shared318"] = (window.shared318 = {
    starts: [],
    requests: [],
    states: [],
    rows: [],
    tick: 0,
    ended: [],
    errors: [],
  });
  const wired = new WeakSet<Worker>();
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (this: Worker, msg: WorkerRequest): void {
    if (!wired.has(this)) {
      wired.add(this);
      this.addEventListener("message", (ev: MessageEvent<WorkerResponse>) => {
        const m = ev.data;
        if (m.type === "started" || m.type === "adjutant_state")
          observed.states = [...observed.states, [...m.adjutantSquads]];
        if (m.type === "tick" || m.type === "ended") {
          observed.tick = m.tick;
          observed.rows.push(...(m.goddessDecisions ?? []));
        }
        if (m.type === "ended") observed.ended.push(m);
        if (m.type === "error") observed.errors.push(m.message);
      });
    }
    observed.requests.push(structuredClone(msg));
    if (msg.type === "start") {
      observed.starts.push(structuredClone(msg.config));
      observed.advance = (ms) => {
        post.call(this, { type: "e2e_clock_advance", ms } as unknown as WorkerRequest);
        post.call(this, { type: "set_speed", speed: 1 });
      };
    }
    post.call(this, msg);
  };
}
async function ready(page: Page, n: number): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => window.shared318.states.at(-1)))
    .toEqual(Array(n).fill(true));
  await expect.poll(() => page.evaluate(() => window.shared318.starts.length)).toBe(1);
}
async function advance(page: Page, ms: number, target: number): Promise<void> {
  await page.evaluate((ms) => window.shared318.advance!(ms), ms);
  await expect
    .poll(() => page.evaluate(() => window.shared318.tick), { timeout: 25_000 })
    .toBeGreaterThanOrEqual(target);
}
function capacity(replay: Ended["replay"], limit = 6): void {
  const ids = new Map<number, string>();
  let i = 0;
  const counts = new Map<string, number>();
  for (const c of replay.commands) {
    while (i < replay.adjutant_log.length && replay.adjutant_log[i]!.tick <= c.tick) {
      const t = replay.adjutant_log[i++]!;
      if (t.enabled) ids.set(t.squad, t.goddess_id!);
      else ids.delete(t.squad);
    }
    const id = ids.get(c.squad);
    expect(id).toBeDefined();
    const key = `${id}:${Math.trunc(c.tick / 600)}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  expect(Math.max(0, ...counts.values())).toBeLessThanOrEqual(limit);
}

test("4 squads, explicit tactical profile: real Worker diagnostics, replay and shared limit", async ({
  page,
}) => {
  await installFixedWorkerClock(page);
  await page.addInitScript(hook);
  await page.goto(
    "/?mode=debug&setup=jobs_silver_ultimate_goddess&seed=1&goddess=shared_tactical&debug",
  );
  await ready(page, 4);
  const cfg = await page.evaluate(() => window.shared318.starts[0]!);
  expect(
    Object.values(cfg.adjutants!).every(
      (c) => c?.goddess_id === "trial_tactical" && c.profile_version === 1,
    ),
  ).toBe(true);
  await page.evaluate(() => window.shared318.advance!(1_000_000));
  await expect(page.getByRole("dialog", { name: "ラン結果の内訳" })).toBeVisible({
    timeout: 30_000,
  });
  const observed = await page.evaluate(() => ({
    errors: window.shared318.errors,
    rows: window.shared318.rows,
    ended: window.shared318.ended,
  }));
  expect(observed.errors).toEqual([]);
  expect(observed.ended).toHaveLength(1);
  capacity(observed.ended[0]!.replay);
  expect(
    observed.rows.some(
      (r) => r.kind === "trial_tactical" && r.outcome === "accepted" && r.index !== undefined,
    ),
  ).toBe(true);
  expect(observed.rows.some((r) => r.purpose === "shared_capacity")).toBe(true);
  await expect(page.locator('[aria-label="女神の判断ログ"]')).toContainText("trial_tactical");
});

test("8 squads: chooser and one all-off/on restore both same-judgment trial IDs", async ({
  page,
}) => {
  await installFixedWorkerClock(page);
  await page.addInitScript(hook);
  await page.goto("/?mode=debug");
  await page.locator("#debug-setup").selectOption("squads_8_trial");
  await page.locator("#debug-goddess").selectOption("split_basic");
  await page.locator("#debug-seed").fill("1");
  await page.getByRole("checkbox", { name: /詳細デバッグ表示/ }).check();
  await page.getByRole("button", { name: "試遊を始める" }).click();
  await ready(page, 8);
  await advance(page, 40_000, 400);
  const menu = page.getByRole("button", { name: "メニュー" });
  await menu.click();
  await page.getByRole("button", { name: "全女神 OFF", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.shared318.states.at(-1)))
    .toEqual(Array(8).fill(false));
  await page.getByRole("button", { name: "全女神 ON", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.shared318.states.at(-1)))
    .toEqual(Array(8).fill(true));
  await menu.click();
  const restore = await page.evaluate(() =>
    window.shared318.requests.find((r) => r.type === "set_profiled_adjutants"),
  );
  expect(restore?.type).toBe("set_profiled_adjutants");
  if (restore?.type === "set_profiled_adjutants")
    expect(Object.values(restore.adjutants).map((c) => c.goddess_id)).toEqual(
      Array.from({ length: 8 }, (_, i) => (i % 2 === 0 ? "trial_basic_a" : "trial_basic_b")),
    );
  await page.evaluate(() => window.shared318.advance!(1_000_000));
  await expect(page.getByRole("dialog", { name: "ラン結果の内訳" })).toBeVisible({
    timeout: 30_000,
  });
  const ended = await page.evaluate(() => window.shared318.ended[0]!);
  capacity(ended.replay);
  expect(ended.replay.adjutant_log.filter((e) => e.enabled)).toHaveLength(16);
});

test("20 technical seats: all assignments share one ID; detail-off has no diagnostic payload", async ({
  page,
}) => {
  await installFixedWorkerClock(page);
  await page.addInitScript(hook);
  await page.goto("/?mode=debug&setup=squads_20_trial&seed=1&goddess=shared_basic");
  await ready(page, 20);
  expect(
    await page.evaluate(() =>
      Object.values(window.shared318.starts[0]!.adjutants!).every(
        (c) => c?.goddess_id === "trial_basic_a",
      ),
    ),
  ).toBe(true);
  await page.evaluate(() => window.shared318.advance!(1_000_000));
  await expect(page.getByRole("dialog", { name: "ラン結果の内訳" })).toBeVisible({
    timeout: 30_000,
  });
  const observed = await page.evaluate(() => ({
    errors: window.shared318.errors,
    rows: window.shared318.rows,
    ended: window.shared318.ended,
  }));
  expect(observed.errors).toEqual([]);
  expect(observed.rows).toEqual([]);
  capacity(observed.ended[0]!.replay);
});

test("normal page ignores profile trial URL, keeps ordinary apprentice and no debug trace", async ({
  page,
}) => {
  await installFixedWorkerClock(page);
  await page.addInitScript(hook);
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { status: "guest", providers: ["google"] } }),
  );
  await page.goto("/?mode=normal&goddess=shared_tactical&debug");
  const formation = page.getByRole("dialog", { name: "編成画面" });
  await formation.getByRole("button", { name: "部隊1の女神 アイオライト" }).click();
  await formation.getByRole("button", { name: "ランを始める" }).click();
  await expect.poll(() => page.evaluate(() => window.shared318.starts.length)).toBe(1);
  const cfg = await page.evaluate(() => window.shared318.starts[0]!);
  expect(cfg.playMode).toBe("normal");
  expect(cfg.traceGoddessDecisions).toBeUndefined();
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
  await expect(page.locator('[aria-label="女神の判断ログ"]')).toHaveCount(0);
});

test("ability TP profile is an isolated explicit debug chooser option, with real Worker purchase diagnostics (#478)", async ({
  page,
}) => {
  await installFixedWorkerClock(page);
  await page.addInitScript(hook);
  await page.goto("/?mode=debug");
  const chooser = page.getByRole("dialog", { name: "デバッグモード" });
  const option = chooser.locator('#debug-goddess option[value="shared_ability_tp"]');
  await expect(option).toBeDisabled();
  await chooser.getByLabel("試遊する準備").selectOption("ability_tp_trial");
  await expect(option).toBeEnabled();
  await chooser.locator("#debug-goddess").selectOption("shared_ability_tp");
  await chooser.getByLabel(/シード/).fill("1");
  await chooser.getByRole("button", { name: "試遊を始める" }).click();
  await ready(page, 4);
  const cfg = await page.evaluate(() => window.shared318.starts[0]!);
  expect(cfg.playMode).toBe("debug");
  expect(cfg.setup?.ability_tp_trial).toBe(true);
  expect(
    Object.values(cfg.adjutants!).every(
      (c) => c?.goddess_id === "trial_ability_tp" && c.profile_version === 1,
    ),
  ).toBe(true);
  await advance(page, 60_000, 600);
  const observed = await page.evaluate(() => ({
    errors: window.shared318.errors,
    rows: window.shared318.rows,
  }));
  expect(observed.errors).toEqual([]);
  expect(
    observed.rows.some(
      (r) =>
        r.kind === "trial_ability_tp" && r.purpose === "buy_utility" && r.outcome === "accepted",
    ),
  ).toBe(true);
});

for (const [trial, id] of [
  ["shared_escort_control", "trial_escort_control"],
  ["shared_escort", "trial_escort"],
] as const) {
  test(`explicit ${trial}: Worker identity and shared capacity survive replay`, async ({
    page,
  }) => {
    await installFixedWorkerClock(page);
    await page.addInitScript(hook);
    await page.goto(
      `/?mode=debug&setup=jobs_silver_ultimate_goddess&seed=1&goddess=${trial}&debug`,
    );
    await ready(page, 4);
    expect(
      await page.evaluate(() =>
        Object.values(window.shared318.starts[0]!.adjutants!).map((c) => c?.goddess_id),
      ),
    ).toEqual(Array(4).fill(id));
    await page.evaluate(() => window.shared318.advance!(1_000_000));
    await expect(page.getByRole("dialog", { name: "ラン結果の内訳" })).toBeVisible({
      timeout: 30_000,
    });
    const observed = await page.evaluate(() => ({
      errors: window.shared318.errors,
      ended: window.shared318.ended,
      rows: window.shared318.rows,
    }));
    expect(observed.errors).toEqual([]);
    expect(observed.ended).toHaveLength(1);
    const { replay, result } = observed.ended[0]!;
    expect(replay.adjutant_log.every((e) => e.goddess_id === id && e.profile_version === 1)).toBe(
      true,
    );
    capacity(replay, 10);
    expect(replaySession(replay)).toEqual({ replay, result });
    expect(observed.rows.some((r) => r.kind === id && r.outcome === "accepted")).toBe(true);
  });
}

for (const [trial, id] of [
  ["shared_multifront_control", "trial_multifront_control"],
  ["shared_multifront", "trial_multifront"],
] as const) {
  test(`explicit ${trial}: real Worker eight-seat shared identity and replay`, async ({ page }) => {
    await installFixedWorkerClock(page);
    await page.addInitScript(hook);
    await page.goto(`/?mode=debug&setup=squads_8_trial&seed=1&goddess=${trial}&debug`);
    await ready(page, 8);
    const cfg = await page.evaluate(() => window.shared318.starts[0]!);
    expect(cfg.playMode).toBe("debug");
    expect(Object.values(cfg.adjutants!).map((c) => c?.goddess_id)).toEqual(Array(8).fill(id));
    await page.evaluate(() => window.shared318.advance!(1_000_000));
    await expect(page.getByRole("dialog", { name: "ラン結果の内訳" })).toBeVisible({
      timeout: 30_000,
    });
    const observed = await page.evaluate(() => ({
      errors: window.shared318.errors,
      ended: window.shared318.ended,
      rows: window.shared318.rows,
    }));
    expect(observed.errors).toEqual([]);
    expect(observed.ended).toHaveLength(1);
    const { replay, result } = observed.ended[0]!;
    expect(replay.adjutant_log.every((e) => e.goddess_id === id && e.profile_version === 1)).toBe(
      true,
    );
    capacity(replay, 14);
    expect(replaySession(replay)).toEqual({ replay, result });
    expect(observed.rows.some((r) => r.kind === id && r.outcome === "accepted")).toBe(true);
  });
}
