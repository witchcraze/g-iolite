// #478: same initial TP/operation opportunities, controlled purchases and actual shared goddess policies.
import assert from "node:assert/strict";
import console from "node:console";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import process from "node:process";
import {
  RULES_VERSION,
  CommandType,
  NodeName,
  TICKS_PER_SECOND,
  EV_ADV_HIT,
  EV_ADV_HIT_NEST,
  EV_REVIVE,
  EV_DOWN,
  abilityUpgradeNode,
  newSim,
  runSim,
} from "@g-iolite/core";
import {
  Session,
  debugGoddessTrialAdjutants,
  replaySession,
  resolveSetupPreset,
} from "@g-iolite/session";
import {
  SIMULATION_INPUT_PATHS,
  measurementSource,
} from "../packages/batch/experiments/measurement-source.mjs";

const path = "scripts/ability-tp-investment.mjs";
const recordPath = "packages/batch/records/measure-ability-tp-investment.json";
const provenance = measurementSource({
  inputPaths: [
    ...SIMULATION_INPUT_PATHS,
    "packages/session/src",
    "packages/session/package.json",
    "packages/session/tsconfig.json",
    path,
    "packages/batch/experiments/measurement-source.mjs",
  ],
  manifest: ".cache/478/source-objects.txt",
});
const source = provenance.sourceObjects();
const seedGroups = [
  [1, 2, 3],
  [101, 102, 103],
];
const checkpoints = [600, 1200, 1800];
const preparations = [
  { id: "single", job: "ranger", ability: "snipe", spawnPerWindowMilli: 1000 },
  { id: "crowd", job: "archmage", ability: "fireball", spawnPerWindowMilli: 4000 },
];
const fixedArms = ["basic", "ability", "deploy"];
const profiles = ["shared_basic", "shared_ability_tp"];
const sha = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const inputBudget = 120;

function setupFor(p) {
  const base = resolveSetupPreset("ability_tp_trial");
  // spawn_per_window is in thousandths of a head (default 3000), not heads.
  // Explicitly guard against the fractional-head configuration of our initial,
  // discarded operating-point attempt.
  assert(Number.isSafeInteger(p.spawnPerWindowMilli) && p.spawnPerWindowMilli >= 1000);
  return {
    ...base,
    squad_jobs: [p.job, p.job],
    start: [
      { squad: 1, job: p.job },
      { squad: 1, job: p.job },
    ],
    abilities: [{ job: p.job, ability: p.ability }],
    ability_levels: { [p.ability]: 3 },
    tuning: {
      ...base.tuning,
      start_loot: inputBudget,
      spawn_per_window: p.spawnPerWindowMilli,
      loot_per_tick: 0,
    },
  };
}

const emptyEvents = () => ({
  enemyHitCount: 0,
  enemyHitRaw: 0,
  nestHitCount: 0,
  nestHitRaw: 0,
  downs: 0,
  revives: 0,
  paidRevives: 0,
});
function tally(e, kind, v2, v3) {
  if (kind === EV_ADV_HIT) {
    e.enemyHitCount++;
    e.enemyHitRaw += v3;
  }
  if (kind === EV_ADV_HIT_NEST) {
    e.nestHitCount++;
    e.nestHitRaw += v3;
  }
  if (kind === EV_DOWN) e.downs++;
  if (kind === EV_REVIVE) {
    e.revives++;
    if (v2 === 1) e.paidRevives++;
  }
}
function snapshot(v, events) {
  return {
    tick: v.tick,
    loot: v.loot,
    guild: v.guild_durability,
    kills: v.kills,
    nests: v.nests_destroyed,
    enemies: v.enemies.length,
    alive: v.adventurers.filter((a) => !a.downed).length,
    hp: v.adventurers.reduce((sum, a) => sum + a.hp, 0),
    maxHP: v.adventurers.reduce((sum, a) => sum + a.max_hp, 0),
    aliveAttackProxy: v.adventurers.reduce(
      (sum, a) => sum + (a.downed ? 0 : Math.trunc((a.attack * TICKS_PER_SECOND) / a.interval)),
      0,
    ),
    ...events,
  };
}
function compactResult(result, inputs) {
  const byMinute = new Map();
  for (const c of inputs) {
    const m = Math.trunc(c.tick / 600);
    byMinute.set(m, (byMinute.get(m) ?? 0) + 1);
  }
  const spent = result.record.loot_spent;
  return {
    end: result.end_tick,
    score: result.score,
    kills: result.kills,
    nests: result.nests_destroyed,
    depth: result.depth,
    loot: result.loot,
    downs: result.record.downs,
    arrivals: result.record.arrivals,
    spawned: result.record.spawned,
    spawnDecided: result.record.spawn_decided,
    spawnCapped: result.record.spawn_capped ?? 0,
    accepted: result.record.commands_accepted,
    submitted: inputs.length,
    maxSubmittedPerMinute: Math.max(0, ...byMinute.values()),
    rejected: result.record.rejected.length,
    spentCenti: spent.reduce((sum, r) => sum + r.loot_centi, 0),
    purchases: spent.filter((r) => r.count > 0),
    abilityPurchases: spent
      .filter((r) => r.node.startsWith("ability_upgrade:"))
      .reduce((sum, r) => sum + r.count, 0),
    hash: result.hash,
    inputsSha256: sha(inputs),
  };
}

function fixed(setup, p, seed, arm) {
  const events = emptyEvents();
  const sim = newSim({ seed, setup }, (_tick, kind, _v1, v2, v3) => tally(events, kind, v2, v3));
  const initial = sim.view();
  const quote = initial.squads[0].ability_upgrades[0];
  const cost =
    arm === "basic"
      ? initial.squads[0].upgrade_cost
      : arm === "ability"
        ? quote.next_cost
        : initial.deploy_cost;
  assert(quote.ready && cost > 0 && cost <= inputBudget);
  const buy = {
    tick: 0,
    type: CommandType.Buy,
    squad: arm === "deploy" ? 2 : 1,
    node:
      arm === "basic"
        ? NodeName.Upgrade
        : arm === "ability"
          ? abilityUpgradeNode(p.ability)
          : NodeName.Deploy,
  };
  const samples = [];
  let moved = false;
  while (!sim.over()) {
    const tick = sim.tick();
    const commands = tick === 0 ? [buy] : [];
    if (checkpoints.includes(tick)) samples.push(snapshot(sim.view(), events));
    if (!moved) {
      const v = sim.view();
      // Single preparation: one visible opening raid. Crowd: hold the guild
      // so the fixed squad actually intercepts groups, rather than sitting
      // indefinitely on the first destroyed nest. Every arm within a
      // preparation has the same one movement command and exact target.
      const target = p.id === "crowd" ? v.guild : v.nests.find((n) => n.open && n.small)?.pos;
      if (target !== undefined) {
        commands.push({ tick, type: CommandType.Run, squad: 1, point: target });
        moved = true;
      }
    }
    sim.step(commands);
  }
  const inputs = sim.inputs();
  const result = sim.result();
  assert(moved);
  assert.equal(inputs.length, 2);
  assert.equal(result.record.commands_accepted, 2);
  assert.equal(result.record.rejected.length, 0);
  assert.equal(
    result.record.loot_spent.reduce((sum, r) => sum + r.loot_centi, 0),
    cost * 100,
  );
  assert.deepEqual(runSim({ seed, setup }, inputs), result);
  return {
    quoteCenti: cost * 100,
    issued: inputs.map((c) => ({
      tick: c.tick,
      node: c.node ?? "",
      type: c.type,
      squad: c.squad,
      ...(c.point ? { point: c.point } : {}),
    })),
    samples,
    result: compactResult(result, inputs),
  };
}

function policy(setup, seed, name) {
  const s = new Session({
    seed,
    setup,
    playMode: "debug",
    adjutants: debugGoddessTrialAdjutants(name, 2),
  });
  const events = emptyEvents();
  const samples = [];
  while (!s.over()) {
    const r = s.advanceBy(60_000);
    for (const e of r.events) tally(events, e.kind, e.v2, e.v3);
    if (checkpoints.includes(r.tick)) samples.push(snapshot(r.view, events));
  }
  const result = s.result(),
    replay = s.replay();
  assert.deepEqual(replaySession(replay).result, result);
  const compact = compactResult(result, replay.commands);
  assert(compact.maxSubmittedPerMinute <= 6, "same identity submission cap");
  if (name === "shared_basic") assert.equal(compact.abilityPurchases, 0);
  return { samples, result: compact };
}

const rows = [];
for (const p of preparations) {
  const setup = setupFor(p);
  for (const [group, seeds] of seedGroups.entries()) {
    for (const seed of seeds) {
      for (const arm of fixedArms)
        rows.push({ prep: p.id, group, seed, arm, ...fixed(setup, p, seed, arm) });
      for (const name of profiles)
        rows.push({ prep: p.id, group, seed, arm: name, ...policy(setup, seed, name) });
    }
    console.log(p.id, "group", group, "done");
  }
}
assert.equal(
  rows.length,
  preparations.length * seedGroups.flat().length * (fixedArms.length + profiles.length),
);
const median = (xs) => {
  const a = [...xs].sort((x, y) => x - y);
  return a.length === 0
    ? null
    : (a[Math.trunc((a.length - 1) / 2)] + a[Math.trunc(a.length / 2)]) / 2;
};
const resultMetrics = [
  "end",
  "score",
  "kills",
  "nests",
  "depth",
  "spentCenti",
  "loot",
  "accepted",
  "submitted",
  "abilityPurchases",
  "downs",
  "arrivals",
  "spawned",
  "spawnDecided",
  "spawnCapped",
];
const sampleMetrics = [
  "enemies",
  "kills",
  "nests",
  "guild",
  "alive",
  "hp",
  "maxHP",
  "aliveAttackProxy",
  "enemyHitCount",
  "enemyHitRaw",
  "nestHitRaw",
  "downs",
  "revives",
  "paidRevives",
];
const summaries = [];
for (const p of preparations) {
  for (const [group] of seedGroups.entries()) {
    for (const arm of [...fixedArms, ...profiles]) {
      const selected = rows.filter((r) => r.prep === p.id && r.group === group && r.arm === arm);
      summaries.push({
        prep: p.id,
        group,
        arm,
        count: selected.length,
        end: Object.fromEntries(
          resultMetrics.map((k) => [k, median(selected.map((r) => r.result[k]))]),
        ),
        samples: checkpoints.map((tick) => {
          const hits = selected.flatMap((r) => r.samples.filter((s) => s.tick === tick));
          return {
            tick,
            survivors: hits.length,
            ...Object.fromEntries(sampleMetrics.map((k) => [k, median(hits.map((h) => h[k]))])),
          };
        }),
      });
    }
  }
}
// Pair only equal seeds and common alive checkpoints; do not silently replace
// missing terminal samples with zero or treat survivors as a common cohort.
const pairs = [];
for (const p of preparations) {
  for (const [group, seeds] of seedGroups.entries()) {
    for (const [before, after] of [
      ["basic", "ability"],
      ["basic", "deploy"],
      ["shared_basic", "shared_ability_tp"],
    ]) {
      const matched = seeds.map((seed) => {
        const find = (arm) =>
          rows.find(
            (r) => r.prep === p.id && r.group === group && r.seed === seed && r.arm === arm,
          );
        return [find(before), find(after)];
      });
      if (before === "basic")
        for (const [a, b] of matched) assert.deepEqual(a.issued[1], b.issued[1]);
      pairs.push({
        prep: p.id,
        group,
        before,
        after,
        count: matched.length,
        endDelta: Object.fromEntries(
          resultMetrics.map((k) => [k, median(matched.map(([a, b]) => b.result[k] - a.result[k]))]),
        ),
        samples: checkpoints.map((tick) => {
          const both = matched
            .map(([a, b]) => [
              a.samples.find((s) => s.tick === tick),
              b.samples.find((s) => s.tick === tick),
            ])
            .filter(([a, b]) => a !== undefined && b !== undefined);
          return {
            tick,
            pairs: both.length,
            ...Object.fromEntries(
              sampleMetrics.map((k) => [k, median(both.map(([a, b]) => b[k] - a[k]))]),
            ),
          };
        }),
      });
    }
  }
}
const output = {
  issue: 478,
  rules: RULES_VERSION,
  source,
  reproduce: "npm run typecheck && node scripts/ability-tp-investment.mjs --write",
  preparations: preparations.map((p) => ({ ...p, setup: setupFor(p) })),
  seedGroups,
  initialTp: inputBudget,
  fixedBuySlots: 1,
  fixedMoveSlots: 1,
  policySharedSlotsPerMinute: 6,
  note: [
    "Fixed arms: same TP allowance and number of paid choices, not equal actual spent TP in deploy vs other arms. Single raids one visible opening nest; crowd holds the guild to observe group interception. No forced abilities in actual profile policy.",
    "Both profiles share the same per-minute submission cap, reaction, and initial budget. Earned/spent TP and actual submissions differ; not equal realized purchases.",
    "Enemy/nest hit totals are raw presentation hit notifications, not effective damage or DPS; HP and revival are defense proxies, no direct heal amount is claimed. Enemy counts at sampled ticks and total spawned/decided/capped quantify exposure. Individual enemy weight is not exposed in this non-composition setup, so no weight-adjusted throughput is inferred.",
    "Only survivors at each common tick contribute to summaries; end distribution is shown separately. Deterministic replay verified per run. No human playtest or formal price/balance adoption.",
    "Initial attempts used the wrong spawn_per_window units (1/4 milli-heads), and the fixed crowd raid lacked interceptions. Discard those measurements. This record uses 1000/4000 milli-heads and the crowd guild-hold placement.",
  ],
  summaries,
  pairs,
  rows,
};
if (process.argv.includes("--write")) writeFileSync(recordPath, JSON.stringify(output) + "\n");
for (const s of summaries) console.log(s.prep, s.group, s.arm, JSON.stringify(s.end));
console.log("record bytes", JSON.stringify(output).length, "runs", rows.length);
