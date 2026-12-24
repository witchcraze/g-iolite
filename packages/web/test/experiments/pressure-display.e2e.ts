// #362: isolated observation; neither the shipping UI nor its rules are edited.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  newSim,
  createViewBuffer,
  EV_ARRIVE,
  RUN_TICKS,
  type Setup,
  type View,
} from "@g-iolite/core";
import { createRunBot } from "@g-iolite/bots";
import { botSeed } from "@g-iolite/batch";
import {
  resolveTuning,
  type SessionEvent,
  type WorkerRequest,
  type WorkerResponse,
} from "@g-iolite/session";
import { expect, test, type Page } from "@playwright/test";
import { drawAt, startRender, shown, onScreen, type DrawnFrame } from "../e2e/renderProbe.js";

type Tick = Extract<WorkerResponse, { type: "tick" }>;
type Pair = { before: View; after: View; events: SessionEvent[] };
const recordRoot = resolve(import.meta.dirname, "../../../batch");
const pressure = JSON.parse(
  readFileSync(resolve(recordRoot, "records/measure-base-pressure.json"), "utf8"),
);
const scenarios = [
  {
    prep: "members-5",
    preset: "members_5",
    seed: 66,
    hash: "367ecbb431c9d85f",
    ticks: [4260, 4270, 4800],
  },
  {
    prep: "goddess-loot600",
    preset: "default",
    seed: 2,
    hash: "cfd1136fea4de907",
    ticks: [5070, 5080, 8460, 8464],
  },
] as const;
type Scenario = (typeof scenarios)[number];

// Public simulation/bot APIs, same setup and effective bot seed as #357.
function scenarioData(s: Scenario) {
  const setup = JSON.parse(readFileSync(resolve(recordRoot, "configs", s.prep + ".json"), "utf8"))
    .setup as Setup;
  const bot = "skilled_human";
  const old = pressure.cases.find((c: { name: string }) => c.name === s.prep + "--base--1").examples
    .median_skilled_human;
  expect(old).toMatchObject({ seed: s.seed, bot, hash: s.hash });
  let events: SessionEvent[] = [];
  const sim = newSim({ seed: s.seed, setup }, (tick, kind, v1, v2, v3) =>
    events.push({ tick, kind, v1, v2, v3 }),
  );
  const driver = createRunBot(bot, setup, botSeed(1, bot));
  driver.useTerrain?.(sim.terrainView());
  const buf = createViewBuffer();
  let view = sim.viewInto(buf);
  const initial = structuredClone(view);
  const pairs = new Map<number, Pair>();
  const intervalEvents: SessionEvent[] = [];
  const selected = new Set<number>(s.ticks);
  while (!sim.over()) {
    const before = selected.has(view.tick) ? structuredClone(view) : undefined;
    const collecting = s.prep === "goddess-loot600" && view.tick >= 8460 && view.tick <= 8464;
    events = [];
    sim.step(driver.act(view));
    view = sim.viewInto(buf);
    if (collecting) intervalEvents.push(...events);
    if (before) {
      expect(sim.over()).toBe(false);
      pairs.set(before.tick, { before, after: structuredClone(view), events: events.slice() });
    }
  }
  expect(sim.result()).toMatchObject({
    hash: old.hash,
    score: old.score,
    end_tick: old.end_tick,
    content_hash: old.content_hash,
  });
  expect(pairs.size).toBe(s.ticks.length);
  const t = resolveTuning(setup.tuning);
  expect(t.errors).toEqual([]);
  return { setup, initial, pairs, tuning: t.tuning, intervalEvents };
}
const standing = (view: View) => view.apexes.filter((a) => a.present).length;
const pending = (view: View) => view.apexes.length - standing(view);
const near = (view: View, radius: number) =>
  view.enemies.filter(
    (e) =>
      e.owner === undefined &&
      !view.apexes.some((a) => a.present && a.id === e.id) &&
      Math.hypot(e.pos.x - view.guild.x, e.pos.y - view.guild.y) < radius + 1,
  ).length;
const snapshot = (view: View, events: SessionEvent[] = [], catchup = true): Tick => ({
  type: "tick",
  tick: view.tick,
  ticksAdvanced: catchup ? view.tick : 1,
  remainingTicks: RUN_TICKS - view.tick,
  view,
  events,
  rejections: [],
});

async function startExact(page: Page, s: Scenario, setup: Setup, initial: View) {
  // The browser normally offers named presets, not arbitrary comparative
  // setups. Only this study replaces the real Worker's start config.
  await page.addInitScript((exact: Setup) => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest) {
      post.call(
        this,
        message.type === "start"
          ? { ...message, config: { ...message.config, setup: exact, speed: 0.001 } }
          : message,
      );
    };
  }, setup);
  await startRender(page, "/?mode=debug&seed=" + s.seed + "&setup=" + s.preset);
  expect(await page.evaluate(() => window.e2eRender.started!.setup)).toEqual(setup);
  expect(await page.evaluate(() => window.e2eRender.started!.view)).toEqual(initial);
}
const alerts = (page: Page) => page.locator(".info-alerts").innerText();
const mask = (page: Page) => page.evaluate(() => window.e2eRender.ground([]).light.fill.style);
function guildEffect(frame: DrawnFrame, view: View, amount: number) {
  const flash = frame.layers[4]!.paint.find(
    (p) => p.action === "fill" && p.color === 0xfca5a5 && p.alpha === 0.5,
  );
  expect(
    flash?.paths.some(
      (p) => p.action === "circle" && p.data[0] === view.guild.x && p.data[1] === view.guild.y,
    ),
  ).toBe(true);
  const n = shown(frame.layers[12]!).find(
    (n) => n.text === String(amount) && n.tint === 0xff8080 && n.x === view.guild.x,
  );
  expect(n).toBeDefined();
  return {
    flash_color: flash!.color,
    flash_alpha: flash!.alpha,
    number: n!.text,
    number_tint: n!.tint,
  };
}
function geometry(frame: DrawnFrame, view: View, reach: number, guildMax: number) {
  const roof = frame.layers[4]!.paint.find((p) => p.action === "fill" && p.color === 0x38bdf8);
  expect(roof).toBeDefined();
  // The house polygon is the exact geometry uploaded to Pixi, not pixels.
  const points = roof!.paths.find((p) => p.action === "poly")?.data[0];
  expect(Array.isArray(points)).toBe(true);
  const xs = (points as number[]).filter((_, i) => i % 2 === 0);
  const houseHalf = (Math.max(...xs) - Math.min(...xs)) / 2;
  const hpPaint = frame.layers[11]!.paint.filter(
    (p) => p.action === "fill" && p.color === 0x4ade80,
  );
  const guildHp = hpPaint
    .flatMap((p) => p.paths)
    .find(
      (p) =>
        p.action === "rect" &&
        typeof p.data[0] === "number" &&
        typeof p.data[1] === "number" &&
        Math.abs(p.data[0] - (view.guild.x - houseHalf)) < 0.01 &&
        Math.abs(p.data[1] - (view.guild.y + houseHalf)) < 0.01,
    );
  expect(guildHp).toBeDefined();
  const fillWidth = guildHp!.data[2] as number;
  expect(fillWidth).toBeCloseTo((2 * houseHalf * Math.max(0, view.guild_durability)) / guildMax, 4);

  const figures = shown(frame.layers[8]!);
  expect(figures).toHaveLength(view.enemies.length);
  let displaced = 0,
    falseContact = 0,
    apparentTouch = 0;
  for (const [i, e] of view.enemies.entries()) {
    const rendered = figures[i]!;
    if (e.owner !== undefined || view.apexes.some((a) => a.present && a.id === e.id)) continue;
    const actualDistance = Math.hypot(e.pos.x - view.guild.x, e.pos.y - view.guild.y);
    const paintedDistance = Math.hypot(rendered.x - view.guild.x, rendered.y - view.guild.y);
    if (Math.hypot(rendered.x - e.pos.x, rendered.y - e.pos.y) > 1) displaced++;
    // Geometric proxy for apparent contact: house half-width + drawn enemy
    // radius, plus a single screen pixel. Not actual collision/eye judgment.
    const touching = paintedDistance <= houseHalf + rendered.scaleX * 100 + 1 / frame.world.scale;
    if (touching) apparentTouch++;
    if (touching && actualDistance >= reach + 1) falseContact++;
  }
  return {
    house_half_world: houseHalf,
    reach_world: reach,
    map_scale: frame.world.scale,
    house_width_px: 2 * houseHalf * frame.world.scale,
    guild_hp_fill_px: fillWidth * frame.world.scale,
    guild_hp_ratio: fillWidth / (2 * houseHalf),
    reach_diameter_px: 2 * reach * frame.world.scale,
    displaced_non_apex_unowned_figures: displaced,
    apparent_contact_proxy: apparentTouch,
    proxy_outside_reach: falseContact,
    non_apex_unowned_count: view.enemies.filter(
      (e) => e.owner === undefined && !view.apexes.some((a) => a.present && a.id === e.id),
    ).length,
    actual_inside_reach: near(view, reach),
    actual_within_600: near(view, 600),
  };
}

// Candidate A: append one concise, noninteractive status to the existing HUD.
// Exact damage attribution is provided only as an explicitly study-only
// ground-truth example, never inferred by applying this UI to a live View.
async function hudMock(page: Page, view: View, multiplier: number, example: string) {
  const text = `灯喰い ${standing(view)}体＋予告${pending(view)}｜${view.depth_stopped ? "過密・継続圧×" + multiplier + "・深さ停止" : "通常"}`;
  const lasting = page.locator(".info-lasting");
  const before = await lasting.boundingBox();
  await page.evaluate((text) => {
    document.querySelector("#pressure-study")?.remove();
    const el = document.createElement("div");
    el.id = "pressure-study";
    el.setAttribute("role", "status");
    el.style.cssText =
      "pointer-events:none;font:12px/1.4 sans-serif;max-width:100%;box-sizing:border-box;padding:4px 8px;background:#172033;color:#fff;border:1px solid #94a3b8;border-radius:5px;";
    el.textContent = text;
    document.querySelector(".info-lasting")!.append(el);
  }, text);
  const el = page.locator("#pressure-study");
  await expect(el).toHaveText(text);
  const status = await el.boundingBox();
  const statusLasting = await lasting.boundingBox();
  // Additional source amount is known in this curated one-step example, but
  // not available as a generally authoritative field in the current View.
  await el.evaluate(
    (e, value) => {
      e.textContent = value;
    },
    text + "｜" + example,
  );
  await expect(el).toHaveText(text + "｜" + example);
  const bounds = await el.boundingBox();
  const after = await lasting.boundingBox();
  const control = await page.locator("#control-panel").boundingBox();
  expect(before && status && statusLasting && bounds && after && control).not.toBeNull();
  for (const box of [status!, bounds!]) {
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
    expect(box.y + box.height).toBeLessThan(control!.y);
  }
  expect(
    await el.evaluate((e) => {
      const r = e.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return getComputedStyle(e).pointerEvents === "none" && !e.contains(hit);
    }),
  ).toBe(true);
  await el.evaluate((e) => e.remove());
  return {
    status_text: text,
    text: text + "｜" + example,
    status_bounds: status,
    bounds,
    status_extra_height: statusLasting!.height - before!.height,
    full_extra_height: after!.height - before!.height,
  };
}
// Candidate B: display the exact core reach radius as a non-interactive
// dashed ring. Never inflate the ring to a convenient minimum hitbox.
async function ringMock(page: Page, frame: DrawnFrame, view: View, reach: number) {
  const center = onScreen(frame, view.guild),
    diameter = 2 * reach * frame.world.scale;
  await page.evaluate(
    ({ center, diameter }) => {
      const e = document.createElement("div");
      e.id = "pressure-ring-study";
      e.setAttribute("aria-label", "出張所の到達判定範囲（調査用）");
      e.style.cssText = `position:fixed;pointer-events:none;z-index:3;box-sizing:border-box;border:1px dashed white;border-radius:50%;left:${center.x - diameter / 2}px;top:${center.y - diameter / 2}px;width:${diameter}px;height:${diameter}px`;
      document.body.append(e);
    },
    { center, diameter },
  );
  const box = await page.locator("#pressure-ring-study").boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeCloseTo(diameter, 1);
  expect(
    await page.locator("#pressure-ring-study").evaluate((e) => getComputedStyle(e).pointerEvents),
  ).toBe("none");
  await page.locator("#pressure-ring-study").evaluate((e) => e.remove());
  return { diameter: box!.width, center };
}

for (const viewport of [
  { width: 1280, height: 720 },
  { width: 360, height: 640 },
  { width: 412, height: 780 },
]) {
  for (const s of scenarios)
    test(`pressure study ${s.prep} ${viewport.width}px`, async ({ page }, info) => {
      await page.setViewportSize(viewport);
      const data = scenarioData(s);
      await startExact(page, s, data.setup, data.initial);
      const records = [];
      let ms = 3000;
      for (const tick of s.ticks) {
        const pair = data.pairs.get(tick)!;
        await drawAt(page, ms, snapshot(pair.before));
        const beforeFrame = await drawAt(page, ms + 800);
        const beforeLight = await mask(page);
        const beforeAlerts = await alerts(page);
        const frame = await drawAt(page, ms + 1000, snapshot(pair.after, pair.events, false));
        const settled = await drawAt(page, ms + 1110);
        const afterLight = await mask(page);
        const afterAlerts = await alerts(page);
        const loss = pair.before.guild_durability - pair.after.guild_durability;
        const arrivals = pair.events.filter((e) => e.kind === EV_ARRIVE).length;
        const expectedLoss: Record<number, number> = {
          4260: 8,
          4270: 24,
          4800: 36,
          5070: 4,
          5080: 12,
          8460: 18,
          8464: 1776,
        };
        expect(loss).toBe(expectedLoss[tick]);
        expect(arrivals).toBe(tick === 8464 ? 4 : 0);
        // For these selected one-step examples no arrival means drain; the
        // arrival-only example is on a non-drain tick. Never generalise to
        // arbitrary batched snapshots, or simultaneous drain and arrival.
        if (arrivals === 0) expect(tick % 10).toBe(0);
        else expect(tick % 10).not.toBe(0);
        const source = arrivals === 0 ? "灯喰い" : "敵の到達";
        const effect = guildEffect(settled, pair.after, loss);
        expect(afterAlerts).not.toMatch(/過密|深さ停止|継続被害|到達被害/);
        if (!pair.before.depth_stopped && pair.after.depth_stopped) {
          expect(standing(pair.before)).toBe(standing(pair.after));
          expect(pending(pair.after)).toBe(pending(pair.before) + 1);
          expect(beforeLight).toBe(afterLight);
          expect(afterAlerts).toContain("灯喰いの出現予告");
        }
        const g = geometry(
          settled,
          pair.after,
          data.tuning.guild_reach_range,
          data.initial.guild_durability,
        );
        const card = await hudMock(
          page,
          pair.after,
          data.tuning.apex_overflow_drain_mult,
          `${source} −${loss}（調査例）`,
        );
        const ring = await ringMock(page, settled, pair.after, data.tuning.guild_reach_range);
        records.push({
          prep: s.prep,
          seed: s.seed,
          viewport,
          pre_tick: tick,
          after_tick: pair.after.tick,
          pre_hp: pair.before.guild_durability,
          after_hp: pair.after.guild_durability,
          pre_standing: standing(pair.before),
          pre_pending: pending(pair.before),
          pre_overflow: pair.before.depth_stopped,
          after_standing: standing(pair.after),
          after_pending: pending(pair.after),
          after_overflow: pair.after.depth_stopped,
          arrivals,
          arrivals_hp_after: pair.events.filter((e) => e.kind === EV_ARRIVE).map((e) => e.v2),
          pre_actual_inside_reach: near(pair.before, data.tuning.guild_reach_range),
          loss,
          source_example: source,
          beforeLight,
          afterLight,
          beforeAlerts,
          afterAlerts,
          effect,
          geometry: g,
          card,
          ring,
          before_world_scale: beforeFrame.world.scale,
          after_world_scale: frame.world.scale,
        });
        ms += 3000;
      }
      console.log("PRESSURE_STUDY " + JSON.stringify(records));
      await info.attach("pressure-study.json", {
        body: JSON.stringify(records, null, 2),
        contentType: "application/json",
      });
    });
}

// A real five-step window (not a fabricated mixed-source tick). The exact
// drain and arrival events above are independently replayed in single steps;
// the shipped multi-tick presentation intentionally skips transient numbers.
test("pressure study TP600 batched drain and arrivals", async ({ page }, info) => {
  const s = scenarios[1],
    data = scenarioData(s);
  await page.setViewportSize({ width: 1280, height: 720 });
  await startExact(page, s, data.setup, data.initial);
  const before = data.pairs.get(8460)!.before,
    after = data.pairs.get(8464)!.after;
  await drawAt(page, 3000, snapshot(before));
  await drawAt(page, 3800);
  const frame = await drawAt(page, 4000, {
    ...snapshot(after, data.intervalEvents, true),
    ticksAdvanced: 5,
  });
  expect(before.guild_durability - after.guild_durability).toBe(1794);
  const arrivals = data.intervalEvents.filter((e) => e.kind === EV_ARRIVE);
  expect(arrivals).toHaveLength(4);
  expect(shown(frame.layers[12]!)).toHaveLength(0);
  expect(
    frame.layers[4]!.paint.some(
      (p) => p.action === "fill" && p.color === 0xfca5a5 && p.alpha === 0.5,
    ),
  ).toBe(false);
  const row = {
    prep: s.prep,
    seed: s.seed,
    pre_tick: before.tick,
    after_tick: after.tick,
    pre_hp: before.guild_durability,
    after_hp: after.guild_durability,
    actual_drain_from_single_step: 18,
    actual_arrival_from_single_step: 1776,
    arrivals_hp_after: arrivals.map((e) => e.v2),
    alerts: await alerts(page),
    drawn_damage_numbers: shown(frame.layers[12]!).length,
    geometry: geometry(frame, after, data.tuning.guild_reach_range, data.initial.guild_durability),
  };
  console.log("PRESSURE_BATCH " + JSON.stringify(row));
  await info.attach("pressure-batch.json", {
    body: JSON.stringify(row, null, 2),
    contentType: "application/json",
  });
});
