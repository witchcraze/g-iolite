// #453: minimum operation point for acquisition/legacy migration, not balance adoption.
// Reproduce after npm run typecheck: node scripts/ability-rank-check.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import process from "node:process";
import { botSeedStr, play } from "@g-iolite/batch";
import { RULES_VERSION, RUN_TICKS, runSim, validateSetup } from "@g-iolite/core";
import {
  Session,
  firstProfile,
  normalOriginFromProfile,
  openForNextRun,
  readProfile,
  replaySession,
  runFromProfile,
  withGoddess,
  withJobAbility,
  withSquadJob,
  writeProfile,
} from "@g-iolite/session";

const family = [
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
const kinds = ["reactive", "skilled_human", "apprentice_all"];
const groups = process.argv.includes("--representative")
  ? [[1]]
  : [1, 101].map((first) => Array.from({ length: 10 }, (_, i) => first + i));
const sha = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const median = (v) => {
  const a = [...v].sort((x, y) => x - y);
  return (a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2;
};
const buy = (p, id) => {
  const next = openForNextRun(p, id);
  assert.notEqual(next, p, id);
  assert(next.opened.includes(id));
  return next;
};
function prepare(tier, legacy = false) {
  let profile;
  if (legacy) {
    const old = {
      ...firstProfile(),
      schema_version: 2,
      stars: 100000,
      opened: [...roots, ...family.flatMap((row) => row.slice(3).map((a) => "ability_" + a))],
    };
    const read = readProfile(JSON.stringify(old));
    assert(read.ok);
    profile = read.value;
    assert.equal(profile.stars, old.stars);
    assert.equal(profile.legacy_abilities.length, 8);
    assert.deepEqual(profile.opened, old.opened);
  } else {
    profile = { ...firstProfile(), stars: 100000 };
    for (const id of roots) profile = buy(profile, id);
    for (const row of family) {
      profile = buy(profile, "ability_" + row[3]);
      if (tier >= 1) {
        profile = buy(profile, "job_" + row[1]);
        profile = buy(profile, "ability_" + row[4]);
      }
      if (tier >= 2) {
        profile = buy(profile, "job_" + row[2]);
        profile = buy(profile, "ability_" + row[5]);
      }
    }
    assert.equal(profile.legacy_abilities, undefined);
  }
  for (let q = 0; q < family.length; q++) {
    const row = family[q];
    const job = row[tier];
    profile = withSquadJob(profile, q + 1, job);
    profile = withJobAbility(profile, job, row[legacy ? 5 : tier + 3]);
    profile = withGoddess(profile, q + 1, true);
  }
  const restored = readProfile(writeProfile(profile));
  assert(restored.ok);
  assert.deepEqual(restored.value, profile);
  const normal = runFromProfile(profile);
  assert.deepEqual(validateSetup(normal.setup), []);
  assert.deepEqual(
    normal.setup.squad_jobs,
    family.map((row) => row[tier]),
  );
  assert.equal(normal.setup.abilities.length, 4);
  assert(
    normal.setup.abilities.every(
      ({ job, ability }) =>
        normal.setup.unlocked.jobs.includes(job) &&
        normal.setup.unlocked.abilities.includes(ability),
    ),
  );
  assert.equal(new Set(normal.setup.abilities.map((a) => a.job)).size, 4);
  assert.deepEqual(normal.setup.ultimate_jobs, tier === 0 ? undefined : normal.setup.squad_jobs);
  return { profile, normal, origin: normalOriginFromProfile(profile) };
}
function one(prep, role, seed) {
  const setup = prep.normal.setup;
  const fielded = new Set();
  const observe = (view) => {
    for (const a of view.adventurers) fielded.add(a.job);
  };
  let result, inputs, botSeed, replay;
  if (role === "apprentice_all") {
    const session = new Session({
      seed,
      playMode: "normal",
      setup,
      normalOrigin: prep.origin,
      adjutants: prep.normal.adjutants,
    });
    observe(session.view());
    while (!session.over()) observe(session.stepOnce().view);
    result = session.result();
    replay = session.replay();
    inputs = replay.commands;
    botSeed = replay.adjutant_log.map((x) => x.bot_seed);
    assert.deepEqual(replaySession(replay), { replay, result });
  } else {
    const kind = setup.ultimate_jobs === undefined ? role : "ultimate_" + role;
    botSeed = botSeedStr(1, kind);
    const executed = play(kind, setup, seed, botSeed, observe);
    result = executed.run.result;
    inputs = executed.inputs;
  }
  assert.deepEqual(runSim({ seed, setup }, inputs), result);
  assert(result.won ? result.end_tick === RUN_TICKS : result.fell_tick >= 0);
  const casts = result.record.ultimates ?? [];
  assert(
    casts.every(
      (c) =>
        setup.ultimate_jobs?.includes(c.job) &&
        setup.squad_jobs[c.squad - 1] === c.job &&
        c.target_count > 0,
    ),
  );
  assert(!result.record.rejected.some((r) => r.reason === "ultimate_locked"));
  return {
    result,
    casts,
    fielded: setup.abilities.filter((a) => fielded.has(a.job)).map((a) => a.ability),
    core_digest: sha({ setup, seed, botSeed, result, inputs }),
    digest: sha({ setup, seed, botSeed, result, inputs, ...(replay ? { replay } : {}) }),
  };
}
const coreRows = [];
const rows = [],
  summary = [],
  preparations = [];
for (const [name, tier, legacy] of [
  ["bronze", 0, false],
  ["silver", 1, false],
  ["gold", 2, false],
  ["legacy_v2_gold_abilities", 0, true],
]) {
  const prep = prepare(tier, legacy);
  preparations.push({
    name,
    setup: prep.normal.setup,
    origin: prep.origin,
    stars: prep.profile.stars,
  });
  for (const role of kinds) {
    for (const seeds of groups) {
      const compared = seeds.map((seed) => one(prep, role, seed));
      rows.push(...compared.map((row) => row.digest));
      coreRows.push(...compared.map((row) => row.core_digest));
      const rejected = {};
      const fielded = Object.fromEntries(prep.normal.setup.abilities.map((a) => [a.ability, 0]));
      for (const r of compared) {
        for (const reason of r.result.record.rejected.map((x) => x.reason))
          rejected[reason] = (rejected[reason] ?? 0) + 1;
        for (const ability of r.fielded) fielded[ability]++;
      }
      summary.push({
        preparation: name,
        role,
        seeds: [seeds[0], seeds.at(-1)],
        score_p50: median(compared.map((r) => r.result.score)),
        end_tick_p50: median(compared.map((r) => r.result.end_tick)),
        wins: compared.filter((r) => r.result.won).length,
        nests: compared.reduce((n, r) => n + r.result.nests_destroyed, 0),
        apexes: compared.reduce((n, r) => n + r.result.apex_kills, 0),
        casts: compared.reduce((n, r) => n + r.casts.length, 0),
        rejected,
        fielded,
      });
    }
  }
}
process.stdout.write(
  JSON.stringify(
    {
      rules_version: RULES_VERSION,
      runs: rows.length,
      core_replays: rows.length,
      session_replays: rows.length / kinds.length,
      digest: sha(rows),
      core_digest: sha(coreRows),
      preparations,
      summary,
    },
    null,
    2,
  ),
);
