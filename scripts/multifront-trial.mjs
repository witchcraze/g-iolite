// #522 predeclared fixed-total representative comparison, not a scale optimum.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import process from "node:process";
import console from "node:console";
import {
  CommandType,
  EV_ADV_HIT,
  EV_ADV_HIT_NEST,
  RULES_VERSION,
  runSim,
  validateSetup,
  within,
} from "@g-iolite/core";
import {
  Session,
  debugGoddessTrialAdjutants,
  replaySession,
  resolveSetupPreset,
} from "@g-iolite/session";
import {
  measurementSource,
  SIMULATION_INPUT_PATHS,
  SESSION_PRESET_INPUT_PATHS,
} from "../packages/batch/experiments/measurement-source.mjs";

const cache = ".cache/522";
mkdirSync(cache, { recursive: true });
const source = measurementSource({
  inputPaths: [
    ...SIMULATION_INPUT_PATHS,
    ...SESSION_PRESET_INPUT_PATHS,
    "packages/session/src",
    "packages/batch/experiments/measurement-source.mjs",
    "scripts/multifront-trial.mjs",
  ],
  manifest: cache + "/source-objects.txt",
}).sourceObjects();
const seeds = [
    [1, 2, 3],
    [101, 102, 103],
  ],
  arms = ["control", "multifront"],
  sizes = [4, 8];
const base = resolveSetupPreset("nest_composition_trial");
const same = (a, b) => a?.x === b?.x && a?.y === b?.y;
const sha = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const sum = (vs) => vs.reduce((n, x) => n + x, 0);
const med = (vs) => [...vs].sort((a, b) => a - b)[Math.floor(vs.length / 2)];
const setups = sizes.map((size) => {
  const jobs = size === 4 ? base.squad_jobs : [...base.squad_jobs, ...base.squad_jobs];
  const count = 8 / size;
  const setup = {
    ...base,
    squad_jobs: jobs,
    squad_limit: count,
    start: jobs.flatMap((job, i) => Array.from({ length: count }, () => ({ job, squad: i + 1 }))),
  };
  assert.equal(setup.start.length, 8);
  assert.deepEqual(validateSetup(setup), []);
  assert.equal(setup.abilities.length, 0);
  assert.equal(setup.ultimate_jobs, undefined);
  assert.equal(setup.tuning.start_loot, 600);
  return setup;
});
assert.deepEqual(
  setups[0].start.map((a) => a.job).sort(),
  setups[1].start.map((a) => a.job).sort(),
);
const rows = [];
function observe(size, setup, seed, arm) {
  const name = arm === "control" ? "shared_multifront_control" : "shared_multifront";
  const adjutants = Object.fromEntries(
    Object.entries(debugGoddessTrialAdjutants(name, size)).map(([q, c]) => [
      q,
      { ...c, bot_seed: 742 + Number(q) },
    ]),
  );
  const cfg = { seed, setup, adjutants, playMode: "debug", traceGoddessDecisions: true };
  const s = new Session(cfg);
  assert.deepEqual(s.getSetup(), setup);
  let v = s.view(),
    accepted = 0,
    rejected = 0,
    spreadActual = 0,
    spreadRejected = 0,
    spreadUnconfirmed = 0,
    raidActual = 0,
    coveredDispatch = 0,
    guardHole = 0,
    orderedTwoFront = 0,
    maxOrdered = 0,
    activeTwoFront = 0,
    maxActive = 0,
    samples = 0,
    combatSquadSeconds = 0,
    aliveSquadSeconds = 0,
    guardSquadSeconds = 0,
    travelProxySeconds = 0,
    neitherCombatNorGuard = 0;
  const hits = new Set(),
    hitNests = new Set();
  const windows = [];
  while (!s.over()) {
    const report = s.stepOnce();
    for (const e of report.events) {
      if (e.kind !== EV_ADV_HIT && e.kind !== EV_ADV_HIT_NEST) continue;
      const a =
        v.adventurers.find((x) => x.id === e.v1) ??
        report.view.adventurers.find((x) => x.id === e.v1);
      assert(a, "hit requires observed adventurer");
      hits.add(a.squad);
      if (e.kind === EV_ADV_HIT_NEST) hitNests.add(e.v2);
    }
    for (const d of report.goddessDecisions ?? []) {
      if (d.outcome === "accepted" && d.index !== undefined) {
        accepted++;
        if (d.command?.type === CommandType.Run && d.target?.nest) {
          const oldNest = v.nests.find((n) => n.id === d.target.nest);
          const q = report.view.squads[d.seat - 1];
          const actual = q.order === "run" && same(q.point, d.command.point);
          if (d.purpose === "raid_disperse") {
            if (actual) spreadActual++;
            else spreadUnconfirmed++;
          }
          if (actual && oldNest) {
            raidActual++;
            // Only actual orders at the pre-command View; same-tick unknown
            // reservations are not called committed or sufficient.
            const peerAttack = sum(
              v.adventurers
                .filter(
                  (a) =>
                    a.squad !== d.seat &&
                    !a.downed &&
                    same(v.squads[a.squad - 1].point, oldNest.pos),
                )
                .map((a) => a.attack),
            );
            if (peerAttack * 45 >= oldNest.hp) coveredDispatch++;
          }
        }
      } else if (d.outcome === "rejected" || d.outcome === "scope_rejected") {
        rejected++;
        if (d.purpose === "raid_disperse") spreadRejected++;
      }
    }
    v = report.view;
    if (v.tick % 10 === 0 || report.over) {
      samples++;
      const liveSeats = v.squads.flatMap((q, i) =>
        q.deployed && q.members > q.downed ? [i + 1] : [],
      );
      const holders = new Set(
        liveSeats.filter(
          (q) =>
            within(v.squads[q - 1].point, v.guild, 300) &&
            v.adventurers.some((a) => a.squad === q && !a.downed && within(a.pos, v.guild, 300)),
        ),
      );
      const ordered = new Set(
        liveSeats.flatMap((q) =>
          v.nests.filter((n) => n.open && same(n.pos, v.squads[q - 1].point)).map((n) => n.id),
        ),
      );
      maxOrdered = Math.max(maxOrdered, ordered.size);
      maxActive = Math.max(maxActive, hitNests.size);
      if (ordered.size >= 2) orderedTwoFront++;
      if (hitNests.size >= 2) activeTwoFront++;
      if (!holders.size) guardHole++;
      aliveSquadSeconds += liveSeats.length;
      guardSquadSeconds += holders.size;
      combatSquadSeconds += liveSeats.filter((q) => hits.has(q)).length;
      for (const q of liveSeats) {
        if (!holders.has(q) && !hits.has(q)) {
          neitherCombatNorGuard++;
          if (
            v.adventurers.some(
              (a) => a.squad === q && !a.downed && !within(a.pos, v.squads[q - 1].point, 30),
            )
          )
            travelProxySeconds++;
        }
      }
      hits.clear();
      hitNests.clear();
    }
    if ([600, 1800, 3000].includes(v.tick))
      windows.push({
        tick: v.tick,
        hp: Math.max(0, v.guild_durability),
        depth: v.depth,
        enemyHp: sum(v.enemies.map((e) => e.hp)),
        living: v.adventurers.filter((a) => !a.downed).length,
      });
  }
  const result = s.result(),
    replay = s.replay();
  assert.deepEqual(replaySession(replay), { replay, result });
  assert.deepEqual(runSim({ seed, setup }, replay.commands), result);
  const counts = new Map();
  for (const command of replay.commands) {
    const m = Math.floor(command.tick / 600);
    counts.set(m, (counts.get(m) ?? 0) + 1);
  }
  const maxHands = Math.max(0, ...counts.values());
  const submitted = replay.commands.length;
  assert(maxHands <= 14);
  assert.equal(accepted, result.record.commands_accepted);
  assert.equal(accepted + rejected, submitted);
  if (arm === "control") assert.equal(spreadActual + spreadRejected + spreadUnconfirmed, 0);
  return {
    size,
    seed,
    arm,
    submitted,
    accepted,
    rejected,
    maxHands,
    spreadActual,
    spreadRejected,
    spreadUnconfirmed,
    raidActual,
    coveredDispatch,
    samples,
    guardHole,
    orderedTwoFront,
    maxOrdered,
    activeTwoFront,
    maxActive,
    combatSquadSeconds,
    aliveSquadSeconds,
    guardSquadSeconds,
    neitherCombatNorGuard,
    travelProxySeconds,
    score: result.score,
    end: result.end_tick,
    won: result.won,
    nests: result.nests_destroyed,
    downs: result.record.downs,
    arrivals: result.record.arrivals,
    spend: sum(result.record.loot_spent.map((p) => p.loot_centi)),
    windows,
    hash: result.hash,
  };
}
for (let i = 0; i < sizes.length; i++)
  for (const group of seeds)
    for (const seed of group)
      for (const arm of arms) {
        const row = observe(sizes[i], setups[i], seed, arm);
        rows.push(row);
        console.log(JSON.stringify(row));
      }
assert.equal(rows.length, 24);
const summary = [];
const keys = [
  "score",
  "end",
  "submitted",
  "maxHands",
  "spreadActual",
  "raidActual",
  "coveredDispatch",
  "guardHole",
  "orderedTwoFront",
  "activeTwoFront",
  "maxOrdered",
  "maxActive",
  "combatSquadSeconds",
  "aliveSquadSeconds",
  "guardSquadSeconds",
  "neitherCombatNorGuard",
  "travelProxySeconds",
  "nests",
  "downs",
  "arrivals",
  "spend",
];
for (const size of sizes)
  for (const group of seeds) {
    const compare = (arm) =>
      rows.filter((r) => r.size === size && r.arm === arm && group.includes(r.seed));
    const control = compare("control"),
      candidate = compare("multifront");
    const vals = (rs) => Object.fromEntries(keys.map((k) => [k, med(rs.map((r) => r[k]))]));
    summary.push({
      size,
      group,
      control: vals(control),
      candidate: vals(candidate),
      pairedDeltaMedian: Object.fromEntries(
        keys.map((k) => [
          k,
          med(candidate.map((r) => r[k] - control.find((c) => c.seed === r.seed)[k])),
        ]),
      ),
      spreadRuns: candidate.filter((r) => r.spreadActual > 0).length,
      spreadActual: sum(candidate.map((r) => r.spreadActual)),
      spreadRejected: sum(candidate.map((r) => r.spreadRejected)),
      spreadUnconfirmed: sum(candidate.map((r) => r.spreadUnconfirmed)),
    });
  }
writeFileSync(
  cache + "/record.json",
  JSON.stringify(
    {
      source,
      rules: RULES_VERSION,
      node: process.version,
      setups,
      sizes,
      seeds,
      botSeed: "742+seat",
      summary,
      rowsSha: sha(rows),
      rows,
      notes: [
        "Same 8 starting adventurers, jobs and TP; four squads x2 or eight squads x1; squad limits, guard and purchase economics differ across sizes. Compare twins within each size. No ordinary adoption.",
        "Actual accepted Run to a visible nest, verified post-command order; coveredDispatch only estimates nominal attack x45 by actual peers before submission, not realized coverage/overkill.",
        "One-second windows (partial final counted): live squads, holders within 300 and ordered within 300, actual enemy/nest hit events, distinct actually hit nests, distinct ordered live open nests. Categories overlap; a squad neither hitting nor holding may still heal, travel or wait usefully. Travel proxy is geometric 30 from order, not actual movement. Counts depend on survival duration.",
        "All 24 replayed via Session and core. No additional seeds or tuning to manufacture exposure. Human and actual browser playtest not part of measurements.",
      ],
    },
    null,
    2,
  ) + "\n",
);
