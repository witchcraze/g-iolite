// #450: normal profile/Session smoke and no-technique control, no value adoption.
// Reproduce after the usual workspace build with node scripts/normal-ultimate-check.mjs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import process from "node:process";
import { botSeedStr, commandsPerMinute, play } from "@g-iolite/batch";
import { RULES_VERSION, RUN_TICKS, runSim } from "@g-iolite/core";
import {
  Session,
  deriveAdjutantSeed,
  firstProfile,
  normalOriginFromProfile,
  openForNextRun,
  replaySession,
  resolveSetupPreset,
  runFromProfile,
  withGoddess,
  withSquadJob,
} from "@g-iolite/session";

const groups = [1, 101].map((base) => Array.from({ length: 10 }, (_, i) => base + i));
const roles = ["reactive", "skilled_human", "apprentice_all"];
const sha = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const median = (v) => {
  const a = [...v].sort((x, y) => x - y);
  return (a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2;
};
function prepare(tier) {
  const control = resolveSetupPreset("stage4_" + tier);
  let profile = { ...firstProfile(), stars: 100000 };
  for (const id of [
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
    ...control.unlocked.jobs
      .filter((job) => !["warrior", "archer", "mage", "priest"].includes(job))
      .map((job) => "job_" + job),
  ])
    profile = openForNextRun(profile, id);
  for (let i = 0; i < control.squad_jobs.length; i++) {
    profile = withSquadJob(profile, i + 1, control.squad_jobs[i]);
    profile = withGoddess(profile, i + 1, true);
  }
  const normal = runFromProfile(profile);
  const origin = normalOriginFromProfile(profile);
  assert.deepEqual(normal.setup, { ...control, ultimate_jobs: control.squad_jobs });
  for (let q = 1; q <= control.squad_jobs.length; q++)
    assert.equal(deriveAdjutantSeed(control, q), deriveAdjutantSeed(normal.setup, q));
  return { control, normal, origin };
}

function one(p, role, seed, enabled) {
  const setup = enabled ? p.normal.setup : p.control;
  let result, inputs, botSeed, replay;
  if (role === "apprentice_all") {
    const session = new Session({
      seed,
      setup,
      adjutants: p.normal.adjutants,
      ...(enabled ? { playMode: "normal", normalOrigin: p.origin } : {}),
    });
    while (!session.over()) session.advanceBy(60000);
    result = session.result();
    // Reconstruct the historical technique-free normal replay, without using
    // its raw setup as the new ordinary start authority (#453).
    replay = enabled ? session.replay() : { ...session.replay(), play_mode: "normal" };
    inputs = replay.commands;
    botSeed = replay.adjutant_log.map((x) => x.bot_seed);
    assert.deepEqual(replaySession(replay), { replay, result });
  } else {
    const kind = enabled ? "ultimate_" + role : role;
    botSeed = botSeedStr(1, kind);
    assert.equal(botSeed, botSeedStr(1, role));
    const executed = play(kind, setup, seed, botSeed);
    result = executed.run.result;
    inputs = executed.inputs;
  }
  assert.deepEqual(runSim({ seed, setup }, inputs), result);
  assert(result.won ? result.end_tick === RUN_TICKS : result.fell_tick >= 0);
  const { perMinute, capRejections } = commandsPerMinute(inputs, result);
  const max = Math.max(...perMinute);
  assert(max <= 30);
  const casts = result.record.ultimates ?? [];
  assert(
    casts.every(
      (c) =>
        enabled &&
        setup.ultimate_jobs.includes(c.job) &&
        setup.squad_jobs[c.squad - 1] === c.job &&
        c.target_count > 0 &&
        c.effective_total > 0,
    ),
  );
  const techRejected = result.record.rejected.filter((c) => c.type === "ultimate");
  assert(techRejected.every((c) => c.reason !== "ultimate_locked"));
  if (replay)
    assert(
      replay.commands.every(
        (c, i) => c.type !== "ultimate" || replay.command_sources[i] === "adjutant",
      ),
    );
  return {
    seed,
    botSeed,
    result,
    casts,
    techRejected,
    max,
    capRejections,
    digest: sha({ setup, seed, botSeed, result, inputs, ...(replay ? { replay } : {}) }),
  };
}

const rows = [],
  summary = [];
for (const tier of ["silver", "gold"]) {
  const prep = prepare(tier);
  for (const role of roles)
    for (const seeds of groups) {
      let previous;
      for (const enabled of [false, true]) {
        const compared = seeds.map((seed) => one(prep, role, seed, enabled));
        rows.push(...compared.map((r) => r.digest));
        const jobs = Object.fromEntries(
          prep.control.squad_jobs.map((j) => [j, { casts: 0, targets: 0, effective: 0 }]),
        );
        for (const r of compared)
          for (const c of r.casts) {
            jobs[c.job].casts++;
            jobs[c.job].targets += c.target_count;
            jobs[c.job].effective += c.effective_total;
          }
        summary.push({
          tier,
          role,
          seeds: [seeds[0], seeds.at(-1)],
          enabled,
          score_p50: median(compared.map((r) => r.result.score)),
          end_tick_p50: median(compared.map((r) => r.result.end_tick)),
          wins: compared.filter((r) => r.result.won).length,
          nests: compared.reduce((n, r) => n + r.result.nests_destroyed, 0),
          apexes: compared.reduce((n, r) => n + r.result.apex_kills, 0),
          downs: compared.reduce((n, r) => n + r.result.record.downs, 0),
          arrivals: compared.reduce((n, r) => n + r.result.record.arrivals, 0),
          max_commands: Math.max(...compared.map((r) => r.max)),
          cap_rejected: compared.reduce((n, r) => n + r.capRejections, 0),
          tech_rejected: compared.reduce((n, r) => n + r.techRejected.length, 0),
          jobs,
          ...(previous
            ? {
                paired_score_change_p50: median(
                  compared.map((r, i) => r.result.score - previous[i].result.score),
                ),
              }
            : {}),
        });
        previous = compared;
      }
    }
}
process.stdout.write(
  JSON.stringify(
    { rules_version: RULES_VERSION, runs: rows.length, digest: sha(rows), summary },
    null,
    2,
  ),
);
