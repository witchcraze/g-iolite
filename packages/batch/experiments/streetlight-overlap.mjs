// #314 follow-up: observe geometry of already conquered sites only. No
// simulation edits, overlay, light effect, changed enemy policy or bot input.
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  createViewBuffer,
  EV_ENEMY_HIT,
  EV_NEST_DESTROY,
  EV_NEST_RETIRE,
  newSim,
  RULES_VERSION,
} from "@g-iolite/core";
import { stage4JobSetup, stage5AbilitySetup } from "@g-iolite/core/meta";
import { JobTier } from "@g-iolite/core/content";
import { createRunBot } from "@g-iolite/bots";
import { botSeed, botSeedStr } from "../dist/index.js";
import { measurementSource, SIMULATION_INPUT_PATHS } from "./measurement-source.mjs";

const driver = "packages/batch/experiments/streetlight-overlap.mjs";
const prepPath = "packages/batch/records/measure-combat-flow.json";
const earlyPath = "packages/batch/records/measure-enemy-locations.json";
const oldPath = "packages/batch/records/measure-streetlight-exposure.json";
const preparations = JSON.parse(readFileSync(prepPath, "utf8")).setups;
const historical = JSON.parse(readFileSync(earlyPath, "utf8"));
assert.deepEqual(
  preparations.map((p) => p.setup),
  [stage4JobSetup(JobTier.Bronze), stage5AbilitySetup(1)],
);
const radius = 800,
  pressure = 0.85,
  seeds = [1, 101],
  roles = ["road", "early"];
const sha = (x) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const dist2 = (p, q) => (p.x - q.x) ** 2 + (p.y - q.y) ** 2;
const active = (lamps, tick) => lamps.filter((l) => l.on <= tick);
const band = (lamps, p, r) =>
  Math.min(
    2,
    lamps.reduce((n, l) => n + Number(dist2(p, l) <= r * r), 0),
  );
const pairCount = (lamps, r) =>
  lamps.reduce((n, l, i) => n + lamps.slice(0, i).filter((k) => dist2(l, k) < 4 * r * r).length, 0);
// Zero area tangent is not a positive-area overlap. A point on a nominal
// radius boundary counts as illuminated. Repeated actual defeat sites remain
// distinct lamps, not presumed distinct physical area.
function fixed() {
  const lamps = [
    { x: 0, y: 0, on: 2 },
    { x: 1200, y: 0, on: 3 },
    { x: 0, y: 0, on: 4 },
  ];
  assert.equal(band(active(lamps, 1), { x: 0, y: 0 }, radius), 0);
  assert.equal(band(active(lamps, 2), { x: 800, y: 0 }, radius), 1);
  assert.equal(band(active(lamps, 3), { x: 600, y: 0 }, radius), 2);
  assert.equal(band(active(lamps, 3), { x: 600, y: 0 }, radius * pressure ** 2), 0);
  assert.equal(pairCount(active(lamps, 3), radius), 1);
  assert.equal(pairCount(active(lamps, 3), radius * pressure ** 2), 0);
  assert.equal(pairCount(active(lamps, 4), radius), 3);
  assert.equal(pairCount(active(lamps, 4), radius * pressure ** 2), 1);
  assert.equal(
    pairCount(
      [
        { x: 0, y: 0 },
        { x: 1600, y: 0 },
      ],
      radius,
    ),
    0,
  );
  const acc = bins(),
    window = project(acc),
    expected = JSON.stringify(window);
  for (const key of [
    "allyTicks",
    "ordinaryTicks",
    "ordinaryWeightTicks",
    "apexTicks",
    "hitCount",
    "rawDamage",
    "effectiveDamage",
    "ordinaryEntries",
    "apexEntries",
  ])
    acc[key][0]++;
  acc.ordinaryEver[0].add(1);
  acc.apexEver[0].add(2);
  acc.pairTicks++;
  acc.overlapTicks++;
  assert.equal(JSON.stringify(window), expected, "past snapshot changed");
  assert.notEqual(JSON.stringify(project(acc)), expected);
  return {
    snapshotImmutable: true,
    nextTickOnset: true,
    singleBoundary: true,
    tangentNoArea: true,
    overlap: true,
    reusedCenter: true,
    pressureSeparates: true,
  };
}
function digest() {
  const h = createHash("sha256");
  let count = 0;
  return {
    event: (...args) => {
      h.update(JSON.stringify(args) + "\n");
      count++;
    },
    end: () => ({ count, sha256: h.digest("hex") }),
  };
}
function bins() {
  return {
    allyTicks: [0, 0, 0],
    ordinaryTicks: [0, 0, 0],
    ordinaryWeightTicks: [0, 0, 0],
    apexTicks: [0, 0, 0],
    hitCount: [0, 0, 0],
    rawDamage: [0, 0, 0],
    effectiveDamage: [0, 0, 0],
    ordinaryEver: [new Set(), new Set(), new Set()],
    apexEver: [new Set(), new Set(), new Set()],
    ordinaryEntries: [0, 0, 0],
    apexEntries: [0, 0, 0],
    priorOrd: new Map(),
    priorApex: new Map(),
    pairTicks: 0,
    overlapTicks: 0,
  };
}
function sample(b, sim, lamps, r) {
  const pairs = pairCount(lamps, r);
  b.pairTicks += pairs;
  b.overlapTicks += Number(pairs > 0);
  for (const a of sim.advs) if (!a.downed) b.allyTicks[band(lamps, a.pos, r)]++;
  const ordinary = new Map(),
    apex = new Map();
  for (const e of sim.enemies) {
    if (e.hp <= 0) continue;
    const k = band(lamps, e.pos, r);
    if (e.tier > 0) {
      b.apexTicks[k]++;
      b.apexEver[k].add(e.id);
      apex.set(e.id, k);
      if (k > 0 && b.priorApex.get(e.id) !== k) b.apexEntries[k]++;
    } else {
      b.ordinaryTicks[k]++;
      b.ordinaryWeightTicks[k] += e.weight;
      b.ordinaryEver[k].add(e.id);
      ordinary.set(e.id, k);
      if (k > 0 && b.priorOrd.get(e.id) !== k) b.ordinaryEntries[k]++;
    }
  }
  b.priorOrd = ordinary;
  b.priorApex = apex;
}
function project(b) {
  return {
    allyTicks: b.allyTicks.slice(),
    ordinaryTicks: b.ordinaryTicks.slice(),
    ordinaryWeightTicks: b.ordinaryWeightTicks.slice(),
    apexTicks: b.apexTicks.slice(),
    hitCount: b.hitCount.slice(),
    rawDamage: b.rawDamage.slice(),
    effectiveDamage: b.effectiveDamage.slice(),
    ordinaryEver: b.ordinaryEver.map((x) => x.size),
    apexEver: b.apexEver.map((x) => x.size),
    ordinaryEntries: b.ordinaryEntries.slice(),
    apexEntries: b.apexEntries.slice(),
    pairTicks: b.pairTicks,
    overlapTicks: b.overlapTicks,
  };
}
function play(p, role, seed) {
  const setup = p.setup,
    cfg = { seed, setup };
  assert(
    !setup.nest_composition &&
      !setup.nest_reward_trial &&
      !setup.cancelled_wave_payout_trial &&
      !setup.front_renewal_trial &&
      !setup.guild_attack_trial,
  );
  const botName =
    role === "road"
      ? "hold_roads"
      : setup.ultimate_jobs?.length
        ? "ultimate_skilled_human"
        : "skilled_human";
  const bot = createRunBot(botName, setup, botSeed(1, botName)),
    events = digest();
  const lamps = [],
    nominal = bins(),
    target = bins();
  const lampAtPressure = {},
    windows = [];
  let sim,
    samples = 0;
  const sink = (...args) => {
    events.event(...args);
    const [tick, kind, a, b, c] = args;
    assert.notEqual(kind, EV_NEST_RETIRE, "regular setup cannot naturally retire");
    if (kind === EV_NEST_DESTROY) {
      const nest = sim.nests.find((n) => n.id === a);
      assert(nest?.destroyed);
      assert(!lamps.some((l) => l.id === nest.id));
      const pos = nest.pos,
        previous = lamps.map((l) => dist2(l, pos));
      lamps.push({
        id: nest.id,
        destroyTick: tick,
        on: tick + 1,
        x: pos.x,
        y: pos.y,
        ring: nest.ring,
        guildD2: dist2(pos, sim.guild),
        nearestPreviousD2: previous.length ? Math.min(...previous) : null,
        reused: previous.some((d) => d === 0),
      });
    } else if (kind === EV_ENEMY_HIT) {
      const i = sim.advs.findIndex((x) => x.id === b);
      assert(i >= 0);
      const adv = sim.advs[i];
      assert(!adv.downed);
      // Event is after adding this hit to the simultaneous damage accumulator.
      // Cap against remaining pre-hit HP, excluding the current strike.
      const effective = Math.min(c, Math.max(0, adv.hp - (sim.advDmg[i] - c)));
      assert(effective >= 0 && effective <= c);
      const lit = active(lamps, tick);
      for (const [bins, r] of [
        [nominal, radius],
        [target, radius * pressure ** sim.apexStanding],
      ]) {
        const k = band(lit, adv.pos, r);
        bins.hitCount[k]++;
        bins.rawDamage[k] += c;
        bins.effectiveDamage[k] += effective;
      }
    }
  };
  sim = newSim(cfg, sink);
  bot.useTerrain?.(sim.terrainView());
  const viewBuffer = createViewBuffer();
  while (!sim.over()) {
    const tick = sim.tick(),
      lit = active(lamps, tick),
      count = sim.apexStanding;
    sample(nominal, sim, lit, radius);
    sample(target, sim, lit, radius * pressure ** count);
    samples++;
    const at = (lampAtPressure[count] ??= { ticks: 0, lamps: 0, nominalPairs: 0, targetPairs: 0 });
    at.ticks++;
    at.lamps += lit.length;
    at.nominalPairs += pairCount(lit, radius);
    at.targetPairs += pairCount(lit, radius * pressure ** count);
    sim.step(bot.act(sim.viewInto(viewBuffer)));
    if (!sim.over() && [600, 1800, 3000].includes(sim.tick()))
      windows.push({
        tick: sim.tick(),
        lamps: lamps.length,
        nominal: project(nominal),
        target: project(target),
      });
  }
  const result = sim.result(),
    inputs = sim.inputs(),
    eventDigest = events.end(),
    r = result.record;
  const cleanEvents = digest(),
    clean = newSim(cfg, cleanEvents.event);
  let i = 0;
  while (!clean.over()) {
    const start = i;
    while (i < inputs.length && inputs[i].tick === clean.tick()) i++;
    clean.step(inputs.slice(start, i));
  }
  assert.equal(i, inputs.length);
  assert.deepEqual(clean.result(), result);
  assert.deepEqual(clean.inputs(), inputs);
  assert.deepEqual(cleanEvents.end(), eventDigest);
  // Full random-state projections, not just outcome hash.
  const rng = (s) =>
    Object.fromEntries(
      Object.entries(s).filter(([k, v]) => k.startsWith("rng") && v !== undefined),
    );
  assert.deepEqual(rng(clean), rng(sim));
  assert.equal(lamps.length, result.nests_destroyed);
  assert.deepEqual(
    lamps.map((l) => [l.id, l.destroyTick]),
    r.nests_destroyed.map((n) => [n.nest, n.tick]),
  );
  assert.equal(samples, result.end_tick + (result.won ? 0 : 1));
  assert.equal(r.loot_nests_centi, undefined);
  for (const k of [
    "allyTicks",
    "ordinaryTicks",
    "ordinaryWeightTicks",
    "apexTicks",
    "hitCount",
    "rawDamage",
    "effectiveDamage",
  ])
    assert.equal(sum(nominal[k]), sum(target[k]));
  assert(target.pairTicks <= nominal.pairTicks && target.overlapTicks <= nominal.overlapTicks);
  for (const k of [
    "allyTicks",
    "ordinaryTicks",
    "ordinaryWeightTicks",
    "apexTicks",
    "hitCount",
    "rawDamage",
    "effectiveDamage",
  ]) {
    assert(target[k][2] <= nominal[k][2] && target[k][0] >= nominal[k][0]);
  }
  const outcome = {
    hash: result.hash,
    won: result.won,
    end_tick: result.end_tick,
    depth: result.depth,
    score: result.score,
    nests: result.nests_destroyed,
    kills: result.kills,
    accepted: r.commands_accepted,
    rejected: r.rejected.length,
    tpSpent: sum(r.loot_spent.map((s) => s.loot_centi)),
    tpPurchases: sum(r.loot_spent.map((s) => s.count)),
  };
  if (role === "early") {
    const old = historical.rows.find(
      (x) => x.prep === p.id && x.role === "early" && x.seed === seed,
    );
    assert(old);
    assert.deepEqual(outcome, old.result, "#530 ordinary outcome changed");
    assert.equal(sum(nominal.rawDamage), old.combatTotals.allyRawDamage, "#530 raw damage");
    assert.equal(
      sum(nominal.effectiveDamage),
      old.combatTotals.allyDamage,
      "#530 effective damage",
    );
  }
  const unique = new Set(lamps.map((l) => l.x + "," + l.y));
  return {
    prep: p.id,
    role,
    seed,
    botName,
    botSeed: botSeedStr(1, botName),
    outcome,
    inputsSHA: sha(inputs),
    eventDigest,
    samples,
    lamps,
    uniqueCenters: unique.size,
    reusedCenters: lamps.length - unique.size,
    nominal: project(nominal),
    target: project(target),
    lampAtPressure,
    windows,
  };
}

const fixture = fixed();
if (process.argv[2] === "fixed") console.log(JSON.stringify(fixture));
else {
  assert.equal(process.argv[2], "observe");
  const prov = measurementSource({
    inputPaths: [
      ...SIMULATION_INPUT_PATHS,
      driver,
      prepPath,
      earlyPath,
      oldPath,
      "packages/batch/experiments/measurement-source.mjs",
    ],
    manifest: ".cache/314-overlap/source.txt",
  });
  const source = prov.sourceObjects();
  const rows = [];
  for (const p of preparations)
    for (const role of roles) for (const seed of seeds) rows.push(play(p, role, seed));
  console.log(
    JSON.stringify({
      source: { ...source, node: process.version, rules: RULES_VERSION },
      fixture,
      preparations,
      roles,
      seeds,
      rows,
      rowsSHA: sha(rows),
      cleanReplays: 8,
      definitions: {
        bands: ["outside", "one", "two_or_more"],
        radius,
        pressure,
        occupancy:
          "Each pre-step surviving simulated entity: actual point vs active site circles. Falling tick included as a pre-step sample; not continuous crossing; entries are transitions to a positive band, including first observation; unique IDs can appear in multiple bands, not additive. Ordinary heads and weighted entity-ticks separated, apex separate. No inferred area or actual renderer frames.",
        hit: "Actual EV_ENEMY_HIT after movement, before simultaneous deaths; raw post-mitigation damage, effective capped by remaining pre-hit HP using damage accumulator. No guild pressure counted as personal hit.",
        geometry:
          "Active only next tick after EV_NEST_DESTROY. Distinct actual destroyed IDs even if center repeats; circle overlap positive area d < 2r. Exact Euclidean disc membership d² <= r² (historical #508 core within used integer radius rounding). Nominal R800 versus instantaneous target R800*0.85^standing apex count. No renderer's half-second interpolation or nonstreet lamps. Windows cumulative only at common surviving 60/180/300s boundaries, no padded terminal sample.",
        limits:
          "Historical #508 simpler any-lit occupancy, different preparations and no overlap rows; #530 matching early results/total actual damage only, no hold-road baseline. This run is normal preparation, no gameplay trial, effect, parameter, new policy, or human play.",
      },
    }),
  );
}
