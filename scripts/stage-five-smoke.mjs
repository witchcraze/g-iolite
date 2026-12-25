// #137: minimum health check, not a formal balance decision.
// Reproduce after npm run typecheck: node scripts/stage-five-smoke.mjs
// See ability-rank-check.mjs (#453) for rank and legacy profiles, and
// normal-ultimate-check.mjs (#450) for ordinary techniques. This adds only
// matched Gold preparations missing from those comparisons.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import process from "node:process";
import { botSeedStr, commandsPerMinute, play } from "@g-iolite/batch";
import { RULES_VERSION, RUN_TICKS, runSim, validateSetup } from "@g-iolite/core";
import { abilityRankJob } from "@g-iolite/core/meta";
import {
  Session,
  firstProfile,
  normalOriginFromProfile,
  openForNextRun,
  readProfile,
  replaySession,
  runFromProfile,
  withGoddess,
  withJobAbilityAt,
  withSquadJob,
  writeProfile,
} from "@g-iolite/session";

const families = [
  ["warrior", "knight", "paladin", "brace", "taunt", "charge"],
  ["archer", "ranger", "bowmaster", "snipe", "pin", "high_ground"],
  ["mage", "sorcerer", "archmage", "fireball", "quick_cast", "burst"],
  ["priest", "bishop", "saint", "blessing", "heal", "retreat"],
];
const roots = [
  "squads_2",
  "squads_3",
  "squads_4",
  "squad_limit_up_1",
  "squad_limit_up_2",
  "start_loot_up_1",
  "income_up_1",
  "job_archer",
  "job_mage",
  "job_priest",
];
const groups = [
  [1, 2, 3],
  [101, 102, 103],
];
const roles = ["ultimate_reactive", "ultimate_skilled_human", "apprentice_session"];
const sha = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const median = (v) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];
const sum = (rows, get) => rows.reduce((n, r) => n + get(r), 0);
const buy = (p, id) => {
  const next = openForNextRun(p, id);
  assert.notEqual(next, p, id);
  assert(next.opened.includes(id));
  assert(next.stars < p.stars, id);
  return next;
};

function prepare(count) {
  const mp = 200000; // Synthetic wallet only. Every unlock still pays its price.
  let p = { ...firstProfile(), stars: mp };
  for (const id of roots) p = buy(p, id);
  for (const [base, silver, gold, ...abilities] of families) {
    p = buy(p, "job_" + silver);
    p = buy(p, "job_" + gold);
    for (let i = 0; i < count; i++) {
      assert.equal(abilityRankJob(abilities[i]), [base, silver, gold][i]);
      p = buy(p, "ability_" + abilities[i]);
      if (i > 0) p = buy(p, `ability_slots_${base}_${i + 1}`);
    }
  }
  for (let q = 0; q < families.length; q++) {
    const [, , gold, ...abilities] = families[q];
    p = withSquadJob(p, q + 1, gold);
    p = withGoddess(p, q + 1, true);
    for (let i = 0; i < count; i++) p = withJobAbilityAt(p, gold, i + 1, abilities[i]);
  }
  const saved = readProfile(writeProfile(p));
  assert(saved.ok);
  assert.deepEqual(saved.value, p);
  assert.equal(saved.value.schema_version, 3);
  assert.equal(p.legacy_abilities, undefined);
  const normal = runFromProfile(saved.value);
  const origin = normalOriginFromProfile(saved.value);
  assert.equal(origin.ability_schema_version, 3);
  const { setup } = normal;
  assert.deepEqual(validateSetup(setup), []);
  assert.equal(setup.tuning.start_loot, 600);
  assert.equal(setup.tuning.loot_per_tick, 50);
  assert.equal(setup.squad_limit, 3);
  assert.deepEqual(
    setup.squad_jobs,
    families.map((f) => f[2]),
  );
  assert.deepEqual(setup.ultimate_jobs, setup.squad_jobs);
  assert.equal(setup.start.length, 1);
  assert.equal(setup.abilities.length, count * 4);
  assert.equal(setup.unlocked.abilities.length, count * 4);
  for (const [base, silver, gold, ...abilities] of families) {
    assert.equal(setup.ability_slots?.[base] ?? 1, 1);
    assert.equal(setup.ability_slots?.[silver] ?? 1, count >= 2 ? 2 : 1);
    assert.equal(setup.ability_slots?.[gold] ?? 1, Math.max(1, count));
    assert.deepEqual(
      setup.abilities
        .filter((a) => a.job === gold)
        .map((a) => a.ability)
        .sort(),
      abilities.slice(0, count).sort(),
    );
  }
  assert.equal(Object.keys(normal.adjutants).length, 4);
  return { name: `G${count}`, mp_spent: mp - p.stars, normal, origin };
}

function one(prep, role, seed, representative) {
  const { setup, adjutants } = prep.normal;
  const fielded = new Set();
  const observe = (view) => {
    for (const a of view.adventurers) fielded.add(a.job);
  };
  let result, inputs, botSeed, replay;
  if (role === "apprentice_session") {
    const session = new Session({
      seed,
      playMode: "normal",
      setup,
      normalOrigin: prep.origin,
      adjutants,
    });
    observe(session.view());
    while (!session.over()) observe(session.stepOnce().view);
    result = session.result();
    replay = session.replay();
    inputs = replay.commands;
    botSeed = replay.adjutant_log.map((x) => x.bot_seed);
    assert.equal(replay.play_mode, "normal");
    assert.equal(replay.normal_ability_schema_version, 3);
    assert.deepEqual(replay.normal_origin, prep.origin);
    assert(replay.command_sources.every((s) => s === "adjutant"));
    if (representative) assert.deepEqual(replaySession(replay), { replay, result });
  } else {
    botSeed = botSeedStr(1, role);
    const executed = play(role, setup, seed, botSeed, observe);
    result = executed.run.result;
    inputs = executed.inputs;
  }
  if (representative) assert.deepEqual(runSim({ seed, setup }, inputs), result);
  assert(result.won ? result.end_tick === RUN_TICKS : result.fell_tick >= 0);
  for (const value of [result.score, result.end_tick, result.depth, result.loot])
    assert(Number.isSafeInteger(value) && value >= 0);
  const { perMinute, capRejections } = commandsPerMinute(inputs, result);
  const max = Math.max(...perMinute);
  assert(max <= 30);
  const casts = result.record.ultimates ?? [];
  assert(
    casts.every(
      (c) =>
        setup.ultimate_jobs.includes(c.job) &&
        setup.squad_jobs[c.squad - 1] === c.job &&
        fielded.has(c.job) &&
        c.target_count > 0 &&
        c.effective_total > 0,
    ),
  );
  assert(
    !result.record.rejected.some((r) =>
      ["ultimate_locked", "ultimate_invalid_payload", "unknown_type"].includes(r.reason),
    ),
  );
  return {
    result,
    casts,
    max,
    capRejections,
    fielded: [...fielded],
    digest: sha({ setup, seed, botSeed, result, inputs, ...(replay ? { replay } : {}) }),
  };
}

const preparations = [0, 1, 2, 3].map(prepare);
const summary = [],
  digests = [];
let coreReplays = 0,
  sessionReplays = 0;
for (const role of roles) {
  for (const seeds of groups) {
    let previous;
    for (const prep of preparations) {
      const rows = seeds.map((seed, i) => one(prep, role, seed, i === 0));
      coreReplays++;
      if (role === "apprentice_session") sessionReplays++;
      digests.push(...rows.map((r) => r.digest));
      const jobs = Object.fromEntries(
        prep.normal.setup.squad_jobs.map((j) => [
          j,
          { fielded_runs: 0, casts: 0, targets: 0, effective: 0 },
        ]),
      );
      const fieldedAbilities = Object.fromEntries(
        prep.normal.setup.abilities.map((a) => [a.ability, 0]),
      );
      const rejected = {},
        spent = {};
      for (const r of rows) {
        for (const j of r.fielded) jobs[j].fielded_runs++;
        for (const { job, ability } of prep.normal.setup.abilities)
          if (r.fielded.includes(job)) fieldedAbilities[ability]++;
        for (const c of r.casts) {
          jobs[c.job].casts++;
          jobs[c.job].targets += c.target_count;
          jobs[c.job].effective += c.effective_total;
        }
        for (const { reason } of r.result.record.rejected)
          rejected[reason] = (rejected[reason] ?? 0) + 1;
        for (const { node, count, loot_centi } of r.result.record.loot_spent) {
          spent[node] ??= { count: 0, loot_centi: 0 };
          spent[node].count += count;
          spent[node].loot_centi += loot_centi;
        }
      }
      summary.push({
        preparation: prep.name,
        role,
        seeds,
        score_p50: median(rows.map((r) => r.result.score)),
        end_tick_p50: median(rows.map((r) => r.result.end_tick)),
        depth_p50: median(rows.map((r) => r.result.depth)),
        wins: rows.filter((r) => r.result.won).length,
        nests: sum(rows, (r) => r.result.nests_destroyed),
        apexes: sum(rows, (r) => r.result.apex_kills),
        downs: sum(rows, (r) => r.result.record.downs),
        arrivals: sum(rows, (r) => r.result.record.arrivals),
        accepted_commands: sum(rows, (r) => r.result.record.commands_accepted),
        max_commands_per_minute: Math.max(...rows.map((r) => r.max)),
        cap_rejected: sum(rows, (r) => r.capRejections),
        rejected,
        spent,
        jobs,
        fielded_abilities: fieldedAbilities,
        ...(previous
          ? {
              paired_score_change_p50: median(
                rows.map((r, i) => r.result.score - previous[i].result.score),
              ),
            }
          : {}),
      });
      previous = rows;
    }
  }
}
process.stdout.write(
  JSON.stringify(
    {
      rules_version: RULES_VERSION,
      runs: digests.length,
      core_replays: coreReplays,
      session_replays: sessionReplays,
      digest: sha(digests),
      preparations: preparations.map(({ name, mp_spent, normal, origin }) => ({
        name,
        mp_spent,
        setup: normal.setup,
        origin,
      })),
      summary,
    },
    null,
    2,
  ),
);
