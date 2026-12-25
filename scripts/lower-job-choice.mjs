// #53: representative normal-profile choice, not a formal job-tier verdict.
// Same paid ownership & common equipment: selection is free after unlock.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import process from "node:process";
import console from "node:console";
import { BotKind, createBot } from "@g-iolite/bots";
import { commandsPerMinute, play } from "@g-iolite/batch";
import { RULES_VERSION, runSim } from "@g-iolite/core";
import {
  defaultChart,
  firstProfile,
  openItem,
  normalOriginFromProfile,
  runFromProfile,
  Session,
  replaySession,
  deriveAdjutantSeed,
} from "@g-iolite/session";
import {
  measurementSource,
  SIMULATION_INPUT_PATHS,
} from "../packages/batch/experiments/measurement-source.mjs";

const jobs = [
  { base: "warrior", silver: "knight", gold: "paladin", ability: "brace" },
  { base: "archer", silver: "ranger", gold: "bowmaster", ability: "snipe" },
  { base: "mage", silver: "sorcerer", gold: "archmage", ability: "fireball" },
  { base: "priest", silver: "bishop", gold: "saint", ability: "blessing" },
];
const arms = ["gold", "warrior-bronze", "priest-silver"];
const roles = ["skilled", "iolite-shared"];
const groups = [1, 101].map((n) => Array.from({ length: 5 }, (_, i) => n + i));
const initialMp = 100000,
  skilledSeed = 742;
const sha = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const median = (a) => {
  const x = [...a].sort((a, b) => a - b);
  return x[Math.floor(x.length / 2)];
};
const sum = (values) => values.reduce((a, b) => a + b, 0);

function sharedOwnership() {
  const chart = defaultChart();
  const bought = new Set();
  function include(id) {
    if (bought.has(id)) return;
    const item = chart.find((x) => x.id === id);
    assert(item, id);
    for (const pre of item.requires) include(pre);
    bought.add(id);
  }
  for (const id of ["squad_limit_up_3", "start_loot_up_1", "income_up_1"]) include(id);
  for (const j of jobs) {
    include("job_" + j.gold);
    include("ability_" + j.ability);
    include("job_level_" + j.base + "_1");
  }
  let profile = { ...firstProfile(), stars: initialMp };
  for (const item of chart.filter((x) => bought.has(x.id))) {
    const next = openItem(profile, item.id);
    assert(next.ok, JSON.stringify(next));
    profile = next.value;
  }
  assert.equal(
    initialMp - profile.stars,
    sum(chart.filter((x) => bought.has(x.id)).map((x) => x.price)),
  );
  return profile;
}
function preparation(shared, arm, role) {
  const selected = jobs.map((j) => j.gold);
  if (arm === "warrior-bronze") selected[0] = jobs[0].base;
  if (arm === "priest-silver") selected[3] = jobs[3].silver;
  const profile = {
    ...shared,
    formation: {
      squad_jobs: selected,
      // All 12 own exactly one same-lineage common ability; no unused picked
      // ability differences or extra high-tier slots. Growth MP is shared.
      abilities: jobs.flatMap((j) =>
        [j.base, j.silver, j.gold].map((job) => ({ job, ability: j.ability })),
      ),
      goddess_ids: Array(4).fill("iolite"),
      goddess_squads: role === "iolite-shared" ? [1, 2, 3, 4] : [],
    },
  };
  const plan = runFromProfile(profile);
  const origin = normalOriginFromProfile(profile);
  assert.equal(plan.setup.unlocked.jobs.length, 12);
  assert.deepEqual(plan.setup.squad_jobs, selected);
  assert.equal(plan.setup.start.length, 1);
  assert.equal(plan.setup.start[0].job, selected[0]);
  assert.equal(plan.setup.squad_limit, 4);
  assert.equal(plan.setup.tuning.start_loot, 600);
  assert.deepEqual(plan.setup.job_levels, Object.fromEntries(jobs.map((j) => [j.base, 1])));
  assert.equal(plan.setup.ability_slots, undefined);
  assert.equal(plan.setup.ultimate_levels, undefined);
  // Upper professions' own techniques remain intrinsic. The normal seed
  // derives from the formation; arbitrary equality is *not* a valid normal
  // goddess configuration. Store actual seeds and avoid causal claims.
  assert.deepEqual(
    plan.setup.ultimate_jobs,
    plan.setup.unlocked.jobs.filter((j) => selected.includes(j) && j !== "warrior"),
  );
  const seeds = Object.keys(plan.adjutants).map((q) => deriveAdjutantSeed(plan.setup, Number(q)));
  return { profile, plan, origin, seeds };
}
function observe(prep, arm, role, seed, checkBatch = false) {
  const s = new Session({
    seed,
    playMode: "normal",
    normalOrigin: prep.origin,
    adjutants: prep.plan.adjutants,
  });
  assert.deepEqual(s.getSetup(), prep.plan.setup);
  const bot =
    role === "skilled" ? createBot(BotKind.UltimateSkilledHuman, s.getSetup(), skilledSeed) : null;
  bot?.useTerrain?.(s.terrainView());
  const chosen = prep.plan.setup.squad_jobs;
  const samples = chosen.map(() => ({ deployedAt: null, livingSamples: 0, maxMembers: 0 }));
  let view = s.view(),
    submitted = 0,
    scopeRejected = 0;
  const guildWindows = [];
  while (!s.over()) {
    if (view.tick % 10 === 0)
      for (let i = 0; i < samples.length; i++) {
        const q = view.squads[i],
          r = samples[i];
        if (q.deployed && r.deployedAt === null) r.deployedAt = view.tick;
        r.maxMembers = Math.max(r.maxMembers, q.members);
        if (view.adventurers.some((a) => a.squad === i + 1 && a.job === chosen[i] && !a.downed))
          r.livingSamples++;
      }
    if ([600, 1800, 3000].includes(view.tick))
      guildWindows.push({ tick: view.tick, hp: Math.max(0, view.guild_durability) });
    for (const cmd of bot?.act(view) ?? []) {
      assert(s.enqueue(cmd, "agent").queued);
      submitted++;
    }
    const report = s.stepOnce();
    scopeRejected += report.rejections.filter((r) => r.reason.startsWith("adjutant_")).length;
    view = report.view;
  }
  const result = s.result(),
    replay = s.replay();
  assert.deepEqual(replaySession(replay), { replay, result });
  assert.deepEqual(
    replay.adjutant_log.map((x) => x.bot_seed),
    prep.seeds,
  );
  assert.deepEqual(runSim({ seed, setup: s.getSetup() }, replay.commands), result);
  if (checkBatch) {
    assert.equal(role, "skilled");
    const ref = play(BotKind.UltimateSkilledHuman, s.getSetup(), seed, skilledSeed);
    assert.deepEqual(replay.commands, ref.inputs);
    assert.deepEqual(result, ref.run.result);
  }
  const { perMinute, capRejections } = commandsPerMinute(replay.commands, result);
  const max = Math.max(...perMinute);
  assert(max <= 30);
  const casts = chosen.map((job) => {
    const matching = result.record.ultimates.filter((r) => r.job === job);
    return {
      job,
      casts: matching.length,
      targets: sum(matching.map((r) => r.target_count)),
      effective: sum(matching.map((r) => r.effective_total)),
    };
  });
  return {
    arm,
    role,
    seed,
    goddessSeeds: prep.seeds,
    resultHash: result.hash,
    score: result.score,
    end: result.end_tick,
    won: result.won,
    depth: result.depth,
    nests: result.nests_destroyed,
    apex: result.apex_kills,
    kills: result.kills,
    downs: result.record.downs,
    arrivals: result.record.arrivals,
    guildEnd: Math.max(0, view.guild_durability),
    guildWindows,
    scopeRejected,
    tpSpent: sum(result.record.loot_spent.map((r) => r.loot_centi)),
    accepted: result.record.commands_accepted,
    rejected: result.record.rejected.length,
    capRejections,
    max,
    submittedAgent: submitted,
    submittedAdjutant: replay.command_sources.filter((x) => x === "adjutant").length,
    samples,
    casts,
  };
}

const output = process.argv[2];
assert(
  output === "--smoke" || output?.startsWith(".cache/"),
  "output must be an ignored .cache/... record path, or --smoke",
);
const shared = sharedOwnership(),
  preps = [];
for (const role of roles)
  for (const arm of arms) preps.push({ arm, role, ...preparation(shared, arm, role) });
const base = preps[0].plan.setup;
for (const p of preps) {
  const noChoices = (x) =>
    Object.fromEntries(
      Object.entries(x).filter(([k]) => !["squad_jobs", "start", "ultimate_jobs"].includes(k)),
    );
  const fixed = noChoices(p.plan.setup),
    expected = noChoices(base);
  assert.deepEqual(fixed, expected, "only formation/start/intrinsic technique permissions differ");
  assert.deepEqual(p.profile.opened, shared.opened);
  assert.equal(p.profile.stars, shared.stars);
}
if (output === "--smoke") {
  // Local wiring smoke only; not a measured cohort or job balance conclusion.
  for (const p of preps.filter((x) => x.arm === "gold"))
    console.log(observe(p, p.arm, p.role, 1, p.role === "skilled"));
} else {
  const source = measurementSource({
    inputPaths: [
      ...SIMULATION_INPUT_PATHS,
      "packages/session/src",
      "packages/session/package.json",
      "packages/session/tsconfig.json",
      "scripts/lower-job-choice.mjs",
      "packages/batch/experiments/measurement-source.mjs",
    ],
    manifest: ".cache/53-lower/source.txt",
  });
  const provenance = source.sourceObjects();
  const rows = [];
  for (const p of preps)
    for (const seeds of groups)
      for (const seed of seeds)
        rows.push(
          observe(p, p.arm, p.role, seed, p.arm === "gold" && p.role === "skilled" && seed === 1),
        );
  const summary = [];
  const columns = [
    "score",
    "end",
    "depth",
    "nests",
    "apex",
    "kills",
    "downs",
    "arrivals",
    "guildEnd",
    "tpSpent",
    "accepted",
    "rejected",
    "max",
    "capRejections",
    "scopeRejected",
    "submittedAgent",
    "submittedAdjutant",
  ];
  for (const role of roles)
    for (const seeds of groups)
      for (const arm of arms) {
        const a = rows.filter((r) => r.role === role && r.arm === arm && seeds.includes(r.seed));
        const b = rows.filter((r) => r.role === role && r.arm === "gold" && seeds.includes(r.seed));
        assert.deepEqual(
          a.map((r) => r.seed),
          b.map((r) => r.seed),
        );
        const delta = a.map((r, i) => r.score - b[i].score);
        const slot = arm === "warrior-bronze" ? 0 : arm === "priest-silver" ? 3 : null;
        summary.push({
          role,
          arm,
          seeds,
          wins: a.filter((r) => r.won).length,
          median: Object.fromEntries(columns.map((k) => [k, median(a.map((r) => r[k]))])),
          pairedScoreDelta: median(delta),
          pairedScoreUpEqualDown: [
            delta.filter((x) => x > 0).length,
            delta.filter((x) => x === 0).length,
            delta.filter((x) => x < 0).length,
          ],
          pairedEndDelta: median(a.map((r, i) => r.end - b[i].end)),
          guildWindows: [600, 1800, 3000].map((tick) => {
            const xs = a.map((r) => r.guildWindows.find((w) => w.tick === tick)).filter(Boolean);
            return { tick, n: xs.length, hpP50: xs.length ? median(xs.map((x) => x.hp)) : null };
          }),
          replacement:
            slot === null
              ? null
              : {
                  aliveN: a.filter((r) => r.samples[slot].livingSamples > 0).length,
                  aliveMedian: median(a.map((r) => r.samples[slot].livingSamples)),
                  deployedN: a.filter((r) => r.samples[slot].deployedAt !== null).length,
                  maxMembersMedian: median(a.map((r) => r.samples[slot].maxMembers)),
                },
          techniques: a[0].casts.map((r, i) => ({
            job: r.job,
            casts: sum(a.map((x) => x.casts[i].casts)),
            targets: sum(a.map((x) => x.casts[i].targets)),
            effective: sum(a.map((x) => x.casts[i].effective)),
          })),
        });
      }
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(
    output,
    JSON.stringify({
      purpose:
        "Provisional normal profile, same MP ownership; no automatic class replacement decision.",
      rules: RULES_VERSION,
      node: process.version,
      source: provenance,
      reproduction: {
        host: source.hostCommand,
        commands: [
          "npm ci",
          "npx tsc -b packages/session packages/batch",
          "node scripts/lower-job-choice.mjs .cache/53-lower/record.json",
        ],
      },
      profile: {
        initialMp,
        spent: initialMp - shared.stars,
        remaining: shared.stars,
        opened: shared.opened,
      },
      preparations: preps.map((p) => ({
        arm: p.arm,
        role: p.role,
        setup: p.plan.setup,
        goddessIds: p.profile.formation.goddess_ids,
        goddessSeeds: p.seeds,
      })),
      skilledSeed,
      note: "Iolite shares its normal command budget across all four seats. Counts are actual accepted/input commands, not equal realized counts; deployed and living are 10-tick samples. Guild windows exclude already fallen runs and record n. Normal goddess seed is derived from the chosen formation, so goddess comparison is a practical outcome, not isolated class causality. Ability slots fixed to one and common ability level zero; each lineage has base job growth 1. Upper job techniques are intrinsic at MP growth zero. Effective technique healing and damage stay per job.",
      rows: rows.length,
      rowsSha256: sha(rows),
      replayed: rows.length,
      batchPolicyEquivalent: 1,
      summary,
    }) + "\n",
  );
}
