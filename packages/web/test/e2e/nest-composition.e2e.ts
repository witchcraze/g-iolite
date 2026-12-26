import { EV_SPAWN, type MarkerView, type NestView, type View } from "@g-iolite/core";
import {
  Session,
  MS_PER_TICK,
  firstProfile,
  normalOriginFromProfile,
  resolveSetupPreset,
  type CommandInput,
  type SessionStepReport,
  type WorkerRequest,
} from "@g-iolite/session";
import { expect, test, type Page } from "@playwright/test";
import {
  drawAt,
  installRenderProbe,
  onScreen,
  startRender,
  tickMessage,
  waitForRender,
  type DrawnFrame,
} from "./renderProbe.js";
import { installFixedWorkerClock } from "./fixedWorkerClock.js";

const PROFILE_MARK = 0xffefd1;
const PROFILE = { ...firstProfile(), stars: 37 };
const PROFILE_KEY = "g-iolite.profile";
const trialUrl = (seed: number) => `/?mode=debug&seed=${seed}&setup=nest_composition_trial`;
const profileName = { group: "群れ", strong: "強敵", fast: "速敵" } as const;
const cards = (page: Page) => page.locator(".nest-composition-card");

async function assertCardLayout(page: Page, width: number) {
  const news = (await page.locator(".info-lasting").boundingBox())!;
  const control = (await page.locator("#control-panel").boundingBox())!;
  const boxes = [];
  for (const card of await cards(page).all()) {
    await expect(card).toBeVisible();
    // Chromium's transformed intersection ratio can be just under 1 by
    // floating-point epsilon; the exact bounding boxes below still prove
    // the complete card is inside the screen and clear of the panels.
    await expect(card).toBeInViewport({ ratio: 0.99999 });
    const box = (await card.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width + 0.1);
    expect(box.y).toBeGreaterThanOrEqual(news.y + news.height);
    expect(box.y + box.height).toBeLessThanOrEqual(control.y + 0.1);
    expect(
      await card.evaluate((node) => parseFloat(getComputedStyle(node).fontSize)),
    ).toBeGreaterThanOrEqual(11);
    for (const previous of boxes) {
      expect(
        box.x + box.width <= previous.x ||
          previous.x + previous.width <= box.x ||
          box.y + box.height <= previous.y ||
          previous.y + previous.height <= box.y,
        `overlapping cards: ${JSON.stringify({ box, previous })}`,
      ).toBe(true);
    }
    boxes.push(box);
  }
  return boxes;
}

declare global {
  interface Window {
    nestCompositionCommands: CommandInput[];
  }
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(
    ({ key, profile }) => {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify(profile));
    },
    { key: PROFILE_KEY, profile: PROFILE },
  );
});

function nearest(view: View, nest: NestView): MarkerView[] {
  const known = view.markers.filter(
    (m) => m.nest === nest.id && m.tick >= view.tick && m.kind_counts !== undefined,
  );
  const tick = Math.min(...known.map((m) => m.tick));
  return known.filter((m) => m.tick === tick);
}

/** Compare the visible labels with the original View, not the web's formatting
 * or wave-aggregation helpers, and check the actual Pixi shapes. */
async function assertPresentation(page: Page, frame: DrawnFrame, view: View): Promise<void> {
  const nests = view.nests.filter((n) => n.composition !== undefined);
  await expect(cards(page)).toHaveCount(nests.length);
  const layer = frame.layers[4]!;
  expect(layer.kind).toBe("graphics");
  expect(layer.visible && layer.renderable).toBe(true);
  const marks = layer.paint.filter((p) => p.action === "fill" && p.color === PROFILE_MARK);
  expect(marks).toHaveLength(nests.length);
  for (const [i, nest] of nests.entries()) {
    const c = nest.composition!;
    const card = cards(page).filter({
      has: page.locator(".nest-composition-profile", { hasText: `#${nest.id} ` }),
    });
    await expect(card).toHaveCount(1);
    await expect(card.locator(".nest-composition-profile")).toHaveText(
      `#${nest.id} ${profileName[c.profile]}・${nest.open ? "出現済" : "予告"}`,
    );
    await expect(card.locator(".nest-composition-tendency")).toHaveText(
      `傾向 普${c.kind_percent.normal} 強${c.kind_percent.strong} 速${c.kind_percent.fast}%`,
    );
    await expect(card.locator(".nest-composition-pressure")).toHaveText(
      `群れ率${c.swarm_percent}% 配分${c.allocation_weight}`,
    );
    const due = nearest(view, nest);
    if (due.length === 0) {
      await expect(card.locator(".nest-composition-planned")).toHaveText("次の予定なし");
      await expect(card.locator(".nest-composition-weight")).toBeHidden();
    } else {
      const sum = (key: "normal" | "strong" | "fast") =>
        due.reduce((total, m) => total + m.kind_counts![key], 0);
      const seconds = ((due[0]!.tick - view.tick) / 10).toFixed(1);
      await expect(card.locator(".nest-composition-planned")).toHaveText(
        `予定 ${seconds}秒後 普${sum("normal")} 強${sum("strong")} 速${sum("fast")}体`,
      );
      const weights = due.map((m) => m.weight!);
      const low = Math.min(...weights) / 1000;
      const high = Math.max(...weights) / 1000;
      await expect(card.locator(".nest-composition-weight")).toHaveText(
        low === high ? `1体重み×${low}` : `1体重み×${low}〜×${high}`,
      );
    }
    await expect(card).toHaveAttribute(
      "aria-label",
      new RegExp(
        `闇だまり#${nest.id} ${profileName[c.profile]}.*現在の傾向 普通${c.kind_percent.normal}%`,
      ),
    );
    // Exact shapes and positions on the real drawing layer, not just an
    // attribute naming the intended icon or a color in a screenshot.
    // Pixi may carry a path cursor from the preceding filled badge background.
    // Compare the actual shape primitives (the cursor alone draws nothing).
    const paths = marks[i]!.paths.filter((p) => p.action !== "moveTo");
    const u = 7 / frame.world.scale;
    const { x, y } = nest.pos;
    if (c.profile === "group") {
      expect(paths.map((p) => p.action)).toEqual(["circle", "circle", "circle"]);
      const expected = [
        [x, y - u * 0.53],
        [x - u * 0.53, y + u * 0.35],
        [x + u * 0.53, y + u * 0.35],
      ];
      for (const [j, pos] of expected.entries()) {
        expect(paths[j]!.data[0]).toBeCloseTo(pos[0]!, 5);
        expect(paths[j]!.data[1]).toBeCloseTo(pos[1]!, 5);
        expect(paths[j]!.data[2]).toBeCloseTo(u * 0.36, 5);
      }
    } else if (c.profile === "strong") {
      expect(paths.map((p) => p.action)).toEqual(["rect"]);
      expect(paths[0]!.data[0]).toBeCloseTo(x - u * 0.7, 5);
      expect(paths[0]!.data[1]).toBeCloseTo(y - u * 0.7, 5);
      expect(paths[0]!.data[2]).toBeCloseTo(u * 1.4, 5);
      expect(paths[0]!.data[3]).toBeCloseTo(u * 1.4, 5);
    } else {
      expect(paths.map((p) => p.action)).toEqual(["poly"]);
      const points = paths[0]!.data[0] as number[];
      const expected = [
        x - u * 0.78,
        y - u * 0.7,
        x + u,
        y,
        x - u * 0.78,
        y + u * 0.7,
        x - u * 0.2,
        y,
      ];
      expect(points).toHaveLength(expected.length);
      for (const [j, value] of expected.entries()) expect(points[j]).toBeCloseTo(value, 5);
    }
    if (await card.isVisible()) {
      const attached = await card.evaluate((node) => {
        const leader = node.previousElementSibling!;
        const transform = new DOMMatrix(getComputedStyle(leader).transform);
        return {
          x: transform.e,
          y: transform.f,
          pointerEvents: getComputedStyle(node).pointerEvents,
        };
      });
      const pos = onScreen(frame, nest.pos);
      expect(attached.x).toBeCloseTo(pos.x, 2);
      expect(attached.y).toBeCloseTo(pos.y, 2);
      expect(attached.pointerEvents).toBe("none");
    }
  }
}

/** Test-only Setup values, exercising genuine core/Session transitions through
 * public inputs; no manipulation of private simulator state or shipped defaults. */
function fixture(seed: number): { session: Session; reports: SessionStepReport[] } {
  const base = resolveSetupPreset("nest_composition_trial");
  const session = new Session({
    seed,
    setup: {
      ...base,
      no_boss: true,
      tuning: {
        ...base.tuning,
        nest_attack_range: 5000,
        nest_base_hp: 700,
        small_nest_hp: 500,
        depth_need: 100,
        depth_need_step_percent: 0,
        depth_nest_permille: 3000,
        depth_per_second: 5,
        nest_forecast_ticks: 40,
        spawn_per_window: 12_000,
        spawn_depth_step_percent: 0,
      },
    },
  });
  const reports = new Map<number, SessionStepReport>();
  let previous = session.stepOnce();
  let announcedId: number | undefined;
  let opened = false,
    cancelled = false,
    spawned = false;
  const phases = new Set<number>();
  const pair = (current: SessionStepReport) => {
    reports.set(previous.tick, previous);
    reports.set(current.tick, current);
  };
  while (previous.tick < 300 && !session.over()) {
    const current = session.stepOnce();
    const before = previous.view,
      after = current.view;
    if (
      !cancelled &&
      before.markers.some((m) => m.tick > after.tick && !after.nests.some((n) => n.id === m.nest))
    ) {
      cancelled = true;
      pair(current);
    }
    if (announcedId === undefined) {
      const announced = after.nests.find(
        (n) => !n.open && !before.nests.some((a) => a.id === n.id),
      );
      if (announced !== undefined) {
        announcedId = announced.id;
        pair(current);
      }
    } else if (!opened && after.nests.some((n) => n.id === announcedId && n.open)) {
      opened = true;
      pair(current);
    }
    const due = before.markers.filter((m) => m.tick === before.tick);
    if (!spawned && due.length > 0 && current.events.some((e) => e.kind === EV_SPAWN)) {
      expect(current.events.filter((e) => e.kind === EV_SPAWN)).toHaveLength(
        due.reduce((count, m) => count + m.count, 0),
      );
      expect(after.markers.every((m) => m.tick > before.tick)).toBe(true);
      spawned = true;
      pair(current);
    }
    const phase = after.nests[0]?.composition?.phase;
    if (phase !== undefined && phase >= 2 && phase !== before.nests[0]?.composition?.phase) {
      // A rate changes, but at least one scheduled marker remains frozen.
      const frozen = before.markers.find((m) =>
        after.markers.some(
          (a) =>
            a.tick === m.tick &&
            a.nest === m.nest &&
            a.count === m.count &&
            JSON.stringify(a.kind_counts) === JSON.stringify(m.kind_counts) &&
            a.weight === m.weight,
        ),
      );
      expect(frozen).toBeDefined();
      const oldNest = before.nests.find((n) => n.id === frozen!.nest);
      const newNest = after.nests.find((n) => n.id === frozen!.nest);
      expect(oldNest?.composition?.profile).toBe(newNest?.composition?.profile);
      expect(oldNest?.composition?.kind_percent).not.toEqual(newNest?.composition?.kind_percent);
      phases.add(phase);
      pair(current);
    }
    previous = current;
  }
  expect({ opened, cancelled, spawned, phases: [...phases] }).toEqual({
    opened: true,
    cancelled: true,
    spawned: true,
    phases: [2, 3],
  });
  return { session, reports: [...reports.values()].sort((a, b) => a.tick - b.tick) };
}

const viewports = [
  { seed: 1, width: 360, height: 640, touch: true, stages: true },
  { seed: 101, width: 412, height: 780, touch: true, stages: true },
  { seed: 101, width: 1280, height: 800, touch: false, stages: false },
] as const;

for (const { seed, width, height, touch, stages } of viewports) {
  test.describe(`composition at ${width}×${height}`, () => {
    test.use({ viewport: { width, height }, isMobile: touch, hasTouch: touch });
    test("the real Worker forecast, map marks, labels, and input stay in agreement", async ({
      page,
    }) => {
      if (touch) {
        // The usual entry from the chooser must not default to a full-size
        // diagnostic overlay on a small screen. Do not touch its checkbox.
        await page.addInitScript(installRenderProbe, { forecast: true } as const);
        await page.goto("/?mode=debug");
        const chooser = page.getByRole("dialog", { name: "デバッグモード" });
        const setup = chooser.getByLabel("試遊する準備");
        const details = chooser.getByRole("checkbox", { name: /詳細デバッグ表示/ });
        await expect(details).toBeChecked();
        await setup.selectOption("nest_composition_trial");
        await expect(details).not.toBeChecked();
        await setup.selectOption("jobs_bronze");
        await expect(details).toBeChecked();
        await setup.selectOption("nest_composition_trial");
        await expect(details).not.toBeChecked();
        await chooser.getByLabel(/シード/).fill(String(seed));
        await chooser.getByRole("button", { name: "試遊を始める" }).click();
        await waitForRender(page);
        expect(new URL(page.url()).searchParams.has("debug")).toBe(false);
      } else {
        await startRender(page, trialUrl(seed), { forecast: true });
      }
      await expect(page.locator("#debug-panel")).toBeHidden();
      await expect(page.locator(".debug-mode-badge")).toHaveText("デバッグ・MPなし");
      // The test probe pauses page RAF; poll the Worker message without RAF.
      await page.waitForFunction(() => window.e2eRender.liveHit !== null, null, { polling: 50 });
      const { started, liveHit } = await page.evaluate(() => ({
        started: window.e2eRender.started!,
        liveHit: window.e2eRender.liveHit!,
      }));
      const session = new Session({ seed, setup: resolveSetupPreset("nest_composition_trial") });
      expect(started.view).toEqual(session.view());
      expect(started.view.nests.map((n) => n.composition!.profile).sort()).toEqual([
        "fast",
        "group",
        "strong",
      ]);
      expect(started.view.markers).toEqual([]);
      while (session.view().tick < liveHit.tick) session.stepOnce();
      expect(liveHit.view).toEqual(session.view());
      expect(liveHit.view.markers.length).toBeGreaterThan(0);
      const frame = await drawAt(page, 1300);
      await assertPresentation(page, frame, liveHit.view);
      // At the home camera every card fits and is readable.
      const boxes = await assertCardLayout(page, width);
      if (!touch) {
        // A stationary, unchanged View needs no annotation layout writes, even
        // though the real renderer continues drawing frames. This is a cheap
        // regression check, not a device FPS/thermal benchmark.
        const writes = await page.evaluate(async () => {
          const root = document.querySelector(".nest-composition-labels")!;
          let count = 0;
          const observer = new MutationObserver((records) => {
            count += records.length;
          });
          observer.observe(root, { subtree: true, attributes: true, attributeFilter: ["style"] });
          for (let i = 0; i < 5; i++) await window.e2eRender.step();
          count += observer.takeRecords().length;
          observer.disconnect();
          return count;
        });
        expect(writes).toBe(0);
      }
      await page.evaluate(() => {
        window.nestCompositionCommands = [];
        const worker = window.e2eRender.worker!;
        const post = worker.postMessage.bind(worker);
        worker.postMessage = (message: WorkerRequest) => {
          if (message.type === "command") {
            // The real Worker was stopped at the observed forecast. Record the
            // actual client command, without sending it to that stopped session.
            window.nestCompositionCommands.push(message.command);
            return;
          }
          post(message);
        };
      });
      const tap = boxes[0]!;
      const x = tap.x + tap.width / 2,
        y = tap.y + tap.height / 2;
      // The label/leader overlay must not intercept the player's map gesture.
      expect(
        await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, { x, y }),
      ).toBe("CANVAS");
      if (touch) await page.touchscreen.tap(x, y);
      else await page.mouse.click(x, y);
      await expect.poll(() => page.evaluate(() => window.nestCompositionCommands)).toHaveLength(1);
      const [command] = await page.evaluate(() => window.nestCompositionCommands);
      expect(command).toMatchObject({ type: "move", squad: 1 });
      expect(
        Math.abs(command!.point!.x - (x - frame.world.x) / frame.world.scale),
      ).toBeLessThanOrEqual(1 / frame.world.scale);
      expect(
        Math.abs(command!.point!.y - (y - frame.world.y) / frame.world.scale),
      ).toBeLessThanOrEqual(1 / frame.world.scale);
      if (!touch) {
        await page.keyboard.press("g");
        await expect
          .poll(() => page.evaluate(() => window.nestCompositionCommands))
          .toHaveLength(2);
        expect((await page.evaluate(() => window.nestCompositionCommands))[1]).toMatchObject({
          type: "move",
          squad: 1,
          point: liveHit.view.guild,
        });
        await page.mouse.move(x, y);
        await page.mouse.wheel(0, -200);
        const zoomed = await drawAt(page, 1400);
        expect(zoomed.world.scale).toBeGreaterThan(frame.world.scale);
        await assertPresentation(page, zoomed, liveHit.view);
      }
      if (stages) {
        const actual = fixture(seed);
        expect(actual.session.terrainView()).toEqual(started.terrain);
        let now = 3000;
        for (const report of actual.reports) {
          await drawAt(page, now, tickMessage(report, true));
          const settled = await drawAt(page, now + 1200);
          await assertPresentation(page, settled, report.view);
          await assertCardLayout(page, width);
          now += 1500;
        }
      }
      expect(await page.evaluate((key) => localStorage.getItem(key), PROFILE_KEY)).toBe(
        JSON.stringify(PROFILE),
      );
      await expect(page.locator(".formation-screen")).toHaveCount(0);
    });
  });
}

test("legacy preparations do not create any composition graphics or HTML", async ({ page }) => {
  await startRender(page, "/?mode=debug&setup=jobs_bronze&seed=101");
  const frame = await drawAt(page, 1300);
  await expect(page.locator(".nest-composition-labels")).toHaveCount(0);
  expect(frame.layers[4]!.paint.some((p) => p.color === PROFILE_MARK)).toBe(false);
  expect(
    await page.evaluate(() =>
      window.e2eRender.started!.view.nests.every((n) => n.composition === undefined),
    ),
  ).toBe(true);
});

test("real ordinary Worker shows canonical profiles, first ordinary forecast, then the scheduled enemies", async ({
  page,
}) => {
  // The old raw trial query stays ignored. The normal plan alone authorizes
  // the new canonical composition and never turns on the trial boolean.
  await page.route("**/api/me", (route) =>
    route.fulfill({ json: { status: "guest", providers: ["google"] } }),
  );
  // The ordinary seed source is controlled independently of the ignored URL.
  await page.addInitScript(() => {
    const random = crypto.getRandomValues.bind(crypto);
    crypto.getRandomValues = (array) => {
      const value = random(array);
      if (value instanceof Uint32Array && value.length === 1) value[0] = 101;
      return value;
    };
  });
  await installFixedWorkerClock(page);
  await page.addInitScript(installRenderProbe, { forecastThenSpawn: EV_SPAWN });
  await page.goto("/?mode=normal&setup=nest_composition_trial&seed=1");
  const formation = page.getByRole("dialog", { name: "編成画面" });
  await expect(formation).toContainText("試遊URLの指定を使用しません");
  await formation.getByRole("button", { name: "ランを始める" }).click();
  await waitForRender(page);
  const initial = await page.evaluate(() => window.e2eRender.started!);
  const reference = new Session({
    seed: 101,
    playMode: "normal",
    normalOrigin: normalOriginFromProfile(PROFILE),
  });
  expect(initial.view).toEqual(reference.view());
  expect(initial.setup).toEqual(reference.getSetup());
  expect(initial.setup.nest_composition).toBeUndefined();
  expect(initial.setup.nest_composition_rules).toBe("profiled");
  expect(initial.view.nests.map((n) => n.composition!.profile).sort()).toEqual([
    "fast",
    "group",
    "strong",
  ]);
  expect(initial.view.nests.every((n) => n.composition!.kind_percent.normal === 100)).toBe(true);
  const advance = async (ticks: number) =>
    page.evaluate((ms) => {
      const worker = window.e2eRender.worker!;
      worker.postMessage({ type: "e2e_clock_advance", ms } as unknown as WorkerRequest);
      worker.postMessage({ type: "set_speed", speed: 1 } satisfies WorkerRequest);
    }, ticks * MS_PER_TICK);
  while (!reference.over() && reference.tick() < 100 && reference.view().markers.length === 0)
    reference.stepOnce();
  const expected = reference.view();
  expect(expected.markers.length).toBeGreaterThan(0);
  await advance(expected.tick);
  await page.waitForFunction(() => window.e2eRender.firstForecast !== null, null, { polling: 50 });
  const forecast = await page.evaluate(() => window.e2eRender.firstForecast!);
  expect(forecast.view).toEqual(expected);
  expect(forecast.view.markers.length).toBeGreaterThan(0);
  expect(
    forecast.view.markers.every(
      (m) =>
        m.kind_counts?.normal === m.count &&
        m.kind_counts?.strong === 0 &&
        m.kind_counts?.fast === 0,
    ),
  ).toBe(true);
  await assertPresentation(page, await drawAt(page, 1300), forecast.view);
  const dueTick = Math.min(...forecast.view.markers.map((m) => m.tick));
  const count = forecast.view.markers
    .filter((m) => m.tick === dueTick)
    .reduce((sum, m) => sum + m.count, 0);
  await advance(dueTick + 1 - forecast.tick);
  await page.waitForFunction(() => window.e2eRender.liveHit !== null, null, { polling: 50 });
  const emitted = await page.evaluate(() => window.e2eRender.liveHit!);
  const events = emitted.events.filter((e) => e.kind === EV_SPAWN);
  const expectedSpawns = [];
  while (reference.tick() <= dueTick) {
    const step = reference.stepOnce();
    expectedSpawns.push(...step.events.filter((e) => e.kind === EV_SPAWN));
  }
  expect(emitted.view).toEqual(reference.view());
  expect(events).toEqual(expectedSpawns);
  expect(events).toHaveLength(count);
  expect(events.every((e) => e.tick === dueTick && e.v2 >> 8 === 0)).toBe(true);
  expect(emitted.view.enemies.length).toBe(count);
  expect(await page.evaluate((key) => localStorage.getItem(key), PROFILE_KEY)).toBe(
    JSON.stringify(PROFILE),
  );
});
