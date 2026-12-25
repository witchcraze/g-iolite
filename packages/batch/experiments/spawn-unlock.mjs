// #550. One-factor diagnostic, not a production tuning or new curve.
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { newProfile, defaultChart, openItem, planRun } from "@g-iolite/core/meta";
import {
  newSim,
  runSim,
  resolveTuning,
  createViewBuffer,
  defaultContent,
  RULES_VERSION,
  TICKS_PER_SECOND as TPS,
  EV_SPAWN,
  EV_ENEMY_HIT,
  EV_ADV_HIT_NEST,
  EV_NEST_DESTROY,
  EV_COMMAND,
} from "@g-iolite/core";
import { createRunBot } from "@g-iolite/bots";
import { botSeed, botSeedStr } from "../dist/index.js";
import { measurementSource, SIMULATION_INPUT_PATHS } from "./measurement-source.mjs";

const driver = "packages/batch/experiments/spawn-unlock.mjs";
const fixturePath = "testdata/conformance/core-runs.json";
const sha = (x) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const clone = (x) => JSON.parse(JSON.stringify(x));
const unwrap = (r) => {
  assert(r.ok, JSON.stringify(r));
  return r.value;
};
const chart = defaultChart();
const ids = ["squads_2", "squads_3", "squads_4"];
const countWindows = [1, 2, 3, 5].map((m) => m * 60 * TPS);
const seeds = [1, 101],
  roles = ["gather_mix", "skilled_human"];
function prepare() {
  let profile = {
    ...newProfile(),
    stars: ids.reduce((n, id) => n + chart.find((x) => x.id === id).price, 0),
  };
  const result = [];
  for (const id of [null, ...ids]) {
    if (id !== null) profile = unwrap(openItem(profile, id));
    const count = id === null ? 1 : Number(id.slice(-1));
    if (count === 3) continue;
    const formation = {
      squad_jobs: Array(count).fill("warrior"),
      abilities: [],
      goddess_squads: [],
      goddess_ids: Array(count).fill(null),
    };
    const control = unwrap(planRun(profile, formation)).setup;
    assert.deepEqual(control.start, [{ squad: 1, job: "warrior" }]);
    assert.equal(control.squad_limit, 1);
    const candidate =
      count === 1
        ? control
        : { ...control, tuning: { ...control.tuning, spawn_per_window: 10_000 } };
    const a = resolveTuning(control.tuning).tuning,
      b = resolveTuning(candidate.tuning).tuning;
    const diff = Object.keys(a)
      .filter((k) => a[k] !== b[k])
      .map((k) => ({ key: k, control: a[k], candidate: b[k] }));
    if (count === 1) assert.deepEqual(diff, []);
    else {
      assert.deepEqual(diff, [{ key: "spawn_per_window", control: 12_000, candidate: 10_000 }]);
      assert.equal(a.start_loot, 300);
      assert.equal(a.upgrade_cost_growth_percent, count === 2 ? 20 : 17);
      assert.deepEqual(candidate, {
        ...control,
        tuning: { ...control.tuning, spawn_per_window: 10_000 },
      });
    }
    result.push({ count, profile: clone(profile), formation, control, candidate, diff });
  }
  return result;
}
function fixed(preps) {
  const cases = JSON.parse(readFileSync(fixturePath, "utf8"));
  assert.equal(cases.rules_version, RULES_VERSION);
  const fixture = cases.cases.find((c) => c.name === "reachable_first_state");
  assert(fixture);
  const prep = preps[0];
  assert.deepEqual(prep.control, fixture.config.setup);
  assert.deepEqual(prep.candidate, prep.control);
  assert.deepEqual(
    runSim({ ...fixture.config, setup: prep.candidate }, fixture.inputs),
    fixture.expected,
  );
  return {
    name: fixture.name,
    seed: fixture.seed,
    rules: RULES_VERSION,
    resultHash: fixture.expected.hash,
  };
}
const names = defaultContent().enemies.map((e) => e.name);
function run(setup, seed, role) {
  const cfg = { seed, setup };
  const events = {
    born: 0,
    bornByKind: {},
    enemyHits: 0,
    rawEnemyHit: 0,
    nestHits: 0,
    rawNestHit: 0,
    buyCount: 0,
  };
  let commands = [],
    firstNest = null,
    firstBuy = null,
    nextBuy = null;
  const sim = newSim(cfg, (tick, k, a, b, c) => {
    if (k === EV_SPAWN) {
      events.born++;
      const name = names[b >> 8];
      assert(name);
      events.bornByKind[name] = (events.bornByKind[name] ?? 0) + 1;
    }
    if (k === EV_ENEMY_HIT) {
      events.enemyHits++;
      events.rawEnemyHit += c;
    }
    if (k === EV_ADV_HIT_NEST) {
      events.nestHits++;
      events.rawNestHit += c;
    }
    if (k === EV_NEST_DESTROY) firstNest ??= tick;
    if (k === EV_COMMAND && commands[a]?.type === "buy") {
      events.buyCount++;
      const buy = { tick, node: commands[a].node, squad: commands[a].squad };
      firstBuy ??= buy;
      if (firstNest !== null && tick > firstNest) nextBuy ??= buy;
    }
  });
  const bot = createRunBot(role, setup, botSeed(1, role));
  bot.useTerrain?.(sim.terrainView());
  const buffer = createViewBuffer();
  let view = sim.viewInto(buffer);
  const seats = view.squads.map((s) => ({
    deployedAt: s.deployed ? 0 : null,
    aliveTicks: 0,
    awayTicks: 0,
  }));
  const stock = () => {
    const rec = sim.result().record;
    return {
      tick: view.tick,
      depth: view.depth,
      loot: view.loot,
      guildHP: view.guild_durability,
      guildDamage: clone(view.guild_damage),
      squads: view.squads.map((s, i) => ({
        members: s.members,
        deployed: s.deployed,
        downed: s.downed,
        upgradeCost: s.upgrade_cost,
        alive: view.adventurers.filter((a) => a.squad === i + 1 && !a.downed).length,
      })),
      allyHP: view.adventurers.reduce((n, a) => n + a.hp, 0),
      allyMaxHP: view.adventurers.reduce((n, a) => n + a.max_hp, 0),
      enemyBodies: view.enemies.length,
      enemyHP: view.enemies.reduce((n, e) => n + e.hp, 0),
      kills: view.kills,
      nests: view.nests_destroyed,
      events: clone(events),
      tp: {
        start: rec.loot_start_centi,
        time: rec.loot_time_centi,
        kills: rec.loot_kills_centi,
        spent: clone(rec.loot_spent),
      },
      seats: clone(seats),
      firstNest,
      firstBuy,
      nextBuy,
    };
  };
  const initial = stock(),
    windows = {};
  while (!sim.over()) {
    commands = bot.act(view);
    sim.step(commands);
    view = sim.viewInto(buffer);
    for (let q = 0; q < seats.length; q++) {
      const seat = seats[q],
        s = view.squads[q];
      if (s.deployed) seat.deployedAt ??= view.tick;
      const living = view.adventurers.filter((a) => a.squad === q + 1 && !a.downed);
      if (living.length > 0) seat.aliveTicks++;
      if (living.some((a) => a.pos.x !== view.guild.x || a.pos.y !== view.guild.y))
        seat.awayTicks++;
    }
    if (countWindows.includes(view.tick)) windows[view.tick] = stock();
  }
  const result = sim.result(),
    inputs = sim.inputs(),
    endpoint = stock();
  assert.equal(events.born, result.record.spawned);
  assert.equal(
    events.buyCount,
    result.record.loot_spent.reduce((n, s) => n + s.count, 0),
  );
  assert.deepEqual(runSim(cfg, inputs), result, "replay mismatch");
  return {
    seed,
    role,
    botSeed: botSeedStr(1, role),
    initial,
    windows,
    endpoint,
    inputsSHA: sha(inputs),
    accepted: result.record.commands_accepted,
    rejected: result.record.rejected.length,
    result: {
      hash: result.hash,
      won: result.won,
      endTick: result.end_tick,
      depth: result.depth,
      score: result.score,
      kills: result.kills,
      nests: result.nests_destroyed,
      apexKills: result.apex_kills,
      record: result.record,
    },
  };
}
const preps = prepare(),
  one = fixed(preps);
if (process.argv[2] === "fixed") {
  console.log(
    JSON.stringify({
      one,
      pairs: preps.map((p) => ({ count: p.count, profile: p.profile, changes: p.diff })),
    }),
  );
} else {
  const prov = measurementSource({
    inputPaths: [
      ...SIMULATION_INPUT_PATHS,
      driver,
      fixturePath,
      "packages/batch/experiments/measurement-source.mjs",
    ],
    manifest: ".cache/550/source.txt",
  });
  const source = prov.sourceObjects(),
    rows = [];
  assert.equal(RULES_VERSION, 31);
  for (const p of preps.slice(1))
    for (const role of roles)
      for (const seed of seeds) {
        const control = run(p.control, seed, role),
          candidate = run(p.candidate, seed, role);
        assert.deepEqual(control.initial, candidate.initial);
        const commonTicks = countWindows.filter(
          (t) => t < Math.min(control.result.endTick, candidate.result.endTick),
        );
        rows.push({ count: p.count, role, seed, commonTicks, control, candidate });
      }
  console.log(
    JSON.stringify({
      source: { ...source, node: process.version, rules: RULES_VERSION },
      one,
      preps,
      roles,
      seeds,
      rows,
      rowsSHA: sha(rows),
      replays: 16,
    }),
  );
}
