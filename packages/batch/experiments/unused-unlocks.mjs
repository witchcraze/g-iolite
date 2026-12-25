// #544: normal profile unlock-only diagnosis. No production change or overlays.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import console from "node:console";
import process from "node:process";
import { newProfile, defaultChart, openItem, openRange, planRun } from "@g-iolite/core/meta";
import {
  newSim,
  runSim,
  resolveTuning,
  createViewBuffer,
  TICKS_PER_SECOND as TPS,
  EV_SPAWN,
  EV_ENEMY_HIT,
  EV_ADV_HIT,
  EV_ARRIVE,
  EV_DOWN,
} from "@g-iolite/core";
import { createRunBot } from "@g-iolite/bots";
import { botSeed } from "../dist/index.js";
import { measurementSource, SIMULATION_INPUT_PATHS } from "./measurement-source.mjs";

const driver = "packages/batch/experiments/unused-unlocks.mjs";
const sha = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const unwrap = (r) => {
  assert(r.ok, JSON.stringify(r));
  return r.value;
};
const copy = (value) => JSON.parse(JSON.stringify(value));
const chart = defaultChart();
const purchases = ["squads_2", "squads_3", "squads_4", "squad_limit_up_1"];
const formation = {
  squad_jobs: ["warrior"],
  abilities: [],
  goddess_squads: [],
  goddess_ids: [null],
};
const diff = (before, after, prefix = "") => {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  if (
    before != null &&
    after != null &&
    typeof before === "object" &&
    typeof after === "object" &&
    !Array.isArray(before) &&
    !Array.isArray(after)
  ) {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .sort((a, b) => a.localeCompare(b))
      .flatMap((key) => diff(before[key], after[key], prefix ? prefix + "." + key : key));
  }
  return [{ path: prefix, before: before ?? null, after: after ?? null }];
};
function preparations() {
  let p = {
    ...newProfile(),
    stars: purchases.reduce((sum, id) => sum + chart.find((x) => x.id === id).price, 0),
  };
  const states = [];
  for (const id of [null, ...purchases]) {
    if (id !== null) p = unwrap(openItem(p, id, chart));
    const range = unwrap(openRange(p, chart));
    const plan = unwrap(planRun(p, formation, chart));
    assert.deepEqual(plan.setup.start, [{ squad: 1, job: "warrior" }]);
    assert.deepEqual(plan.setup.squad_jobs, ["warrior"]);
    assert.deepEqual(plan.goddess.assignments, [null]);
    assert.deepEqual(plan.goddess.squads, []);
    states.push({
      purchase: id,
      profile: copy(p),
      range,
      plan,
      tuning: resolveTuning(plan.setup.tuning).tuning,
    });
  }
  const changes = states.slice(1).map((s, i) => ({
    purchase: s.purchase,
    price: chart.find((x) => x.id === s.purchase).price,
    range: diff(states[i].range, s.range),
    plan: diff(states[i].plan, s.plan),
    resolvedTuning: diff(states[i].tuning, s.tuning),
  }));
  assert.deepEqual(
    changes[0].resolvedTuning.map((x) => x.path),
    ["spawn_per_window", "start_loot"],
  );
  assert.equal(states[0].tuning.spawn_per_window, 10000);
  assert.equal(states[1].tuning.spawn_per_window, 12000);
  assert.equal(states[0].tuning.start_loot, 10);
  assert.equal(states[1].tuning.start_loot, 300);
  assert.deepEqual(states[3].plan.setup.apex_kinds, ["fortress"]);
  assert.deepEqual(states[4].plan.setup.apex_kinds, ["fortress", "heavy", "boss"]);
  assert.deepEqual(changes[3].resolvedTuning, []);
  const squadCandidate = states[1].plan.setup,
    memberCandidate = states[4].plan.setup;
  const arms = [
    {
      name: "unused-squad-spawn",
      control: { ...squadCandidate, tuning: { ...squadCandidate.tuning, spawn_per_window: 10000 } },
      candidate: squadCandidate,
    },
    {
      name: "unused-member-apex",
      control: { ...memberCandidate, apex_kinds: ["fortress"] },
      candidate: memberCandidate,
    },
  ];
  assert.deepEqual(
    diff(arms[0].control, arms[0].candidate).map((x) => x.path),
    ["tuning.spawn_per_window"],
  );
  assert.deepEqual(
    diff(arms[1].control, arms[1].candidate).map((x) => x.path),
    ["apex_kinds"],
  );
  return { states, changes, arms };
}
const countTemplate = () => ({
  spawnEvents: 0,
  spawnByKindStage: {},
  enemyHits: 0,
  rawEnemyHit: 0,
  allyHits: 0,
  rawAllyHit: 0,
  arrivals: 0,
  downs: 0,
});
const snapshotsAt = [1, 2, 3].map((m) => m * 60 * TPS);
function run(setup, seed, tape = null) {
  const config = { setup, seed };
  const counts = countTemplate();
  const sim = newSim(config, (_tick, kind, a, b, c) => {
    if (kind === EV_SPAWN) {
      counts.spawnEvents++;
      counts.spawnByKindStage[b] = (counts.spawnByKindStage[b] ?? 0) + 1;
    }
    if (kind === EV_ENEMY_HIT) {
      counts.enemyHits++;
      counts.rawEnemyHit += c;
    }
    if (kind === EV_ADV_HIT) {
      counts.allyHits++;
      counts.rawAllyHit += c;
    }
    if (kind === EV_ARRIVE) counts.arrivals++;
    if (kind === EV_DOWN) counts.downs++;
  });
  const policy =
    tape === null ? createRunBot("skilled_human", setup, botSeed(1, "skilled_human")) : null;
  policy?.useTerrain?.(sim.terrainView());
  const buffer = createViewBuffer();
  let v = sim.viewInto(buffer);
  const input = [];
  let cursor = 0;
  const windows = {};
  function snapshot() {
    assert.equal(v.adventurers.length, 1, "must never recruit or deploy");
    return {
      tick: v.tick,
      depth: v.depth,
      loot: v.loot,
      guildHP: v.guild_durability,
      guildDamage: copy(v.guild_damage),
      ally: copy(
        v.adventurers.map((a) => ({
          hp: a.hp,
          maxHP: a.max_hp,
          stage: a.stage,
          downed: a.downed,
          attack: a.attack,
        })),
      ),
      enemyBodies: v.enemies.length,
      enemyHP: v.enemies.reduce((n, e) => n + e.hp, 0),
      kills: v.kills,
      nests: v.nests_destroyed,
      apexes: copy(
        v.apexes.map((a) => ({ kind: a.kind, tier: a.tier, present: a.present, hp: a.hp })),
      ),
      events: copy(counts),
    };
  }
  const initial = snapshot();
  while (!sim.over()) {
    let commands;
    if (policy)
      commands = policy
        .act(v)
        .filter((c) => !(c.type === "buy" && ["recruit", "deploy"].includes(c.node)));
    else {
      const first = cursor;
      while (cursor < tape.length && tape[cursor].tick === v.tick) cursor++;
      commands = tape.slice(first, cursor);
    }
    input.push(...commands.map((c) => ({ ...copy(c), tick: v.tick })));
    sim.step(commands);
    v = sim.viewInto(buffer);
    assert.equal(v.adventurers.length, 1, "unused-member isolation violated");
    if (snapshotsAt.includes(v.tick)) windows[v.tick] = snapshot();
  }
  const result = sim.result();
  assert.deepEqual(sim.inputs(), input);
  assert.deepEqual(runSim(config, sim.inputs()), result, "replay mismatch");
  return {
    initial,
    windows,
    endpoint: snapshot(),
    input,
    inputSHA: sha(input),
    result: {
      hash: result.hash,
      won: result.won,
      end_tick: result.end_tick,
      score: result.score,
      depth: result.depth,
      kills: result.kills,
      nests: result.nests_destroyed,
      apexKills: result.apex_kills,
      loot: result.loot,
      record: result.record,
    },
  };
}
const p = preparations();
if (process.argv.includes("fixed")) {
  console.log(
    JSON.stringify({
      changes: p.changes,
      arms: p.arms.map((a) => ({ name: a.name, diff: diff(a.control, a.candidate) })),
    }),
  );
} else {
  const provenance = measurementSource({
    inputPaths: [
      ...SIMULATION_INPUT_PATHS,
      driver,
      "packages/batch/experiments/measurement-source.mjs",
    ],
    manifest: ".cache/544/source.txt",
  });
  const source = provenance.sourceObjects();
  const rows = [];
  for (const a of p.arms)
    for (const seed of [1, 101]) {
      const control = run(a.control, seed);
      const candidate = run(a.candidate, seed, control.input);
      const end = Math.min(control.result.end_tick, candidate.result.end_tick);
      assert.deepEqual(
        control.input.filter((c) => c.tick < end),
        candidate.input.filter((c) => c.tick < end),
      );
      const commonTicks = snapshotsAt.filter((t) => t < end);
      assert.deepEqual(control.initial.ally, candidate.initial.ally);
      assert.equal(control.initial.loot, candidate.initial.loot);
      const { input: controlTape, ...c } = control,
        { input: candidateTape, ...d } = candidate;
      rows.push({
        arm: a.name,
        seed,
        commonTicks,
        end,
        commonInputSHA: sha(controlTape.filter((c) => c.tick < end)),
        submitted: [controlTape.length, candidateTape.length],
        control: c,
        candidate: d,
      });
    }
  console.log(
    JSON.stringify({
      source: { ...source, node: process.version },
      seeds: [1, 101],
      preparations: p,
      rows,
      rowsSHA: sha(rows),
      replays: 8,
    }),
  );
}
