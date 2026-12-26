// #584: diagnostic only, fixed normal-profile #511 comparison; no product changes.
// Same paid ownership & common equipment: selection is free after unlock.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import process from "node:process";
import console from "node:console";
import { BotKind, createBot } from "@g-iolite/bots";
import { commandsPerMinute } from "@g-iolite/batch";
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
const roles = ["skilled"];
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
function observe(prep, arm, role, seed, reserve) {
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
  const guildWindows = [],
    suppressed = [],
    earlyMoves = [],
    capTicks = [];
  const windows = [],
    firstPurchases = {};
  const snapshot = (v) => ({
    tick: v.tick,
    hp: v.guild_durability,
    depth: v.depth,
    kills: v.kills,
    nests: v.nests_destroyed,
    loot: v.loot,
    units: v.squads.map((q) => [q.members, q.downed]),
  });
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
    if ([600, 1800, 3000].includes(view.tick)) windows.push(snapshot(view));
    if ([600, 1800, 3000].includes(view.tick))
      guildWindows.push({ tick: view.tick, hp: Math.max(0, view.guild_durability) });
    if (view.tick < 600 && view.commands_used >= view.command_cap) capTicks.push(view.tick);
    let cmds = bot?.act(view) ?? [];
    if (
      reserve &&
      view.tick < 600 &&
      view.commands_used + cmds.length >= view.command_cap &&
      cmds.at(-1)?.type === "buy"
    ) {
      suppressed.push({ tick: view.tick, cmd: cmds.at(-1) });
      cmds = cmds.slice(0, -1);
    }
    for (const cmd of cmds) {
      if (view.tick < 600 && cmd.type === "run") earlyMoves.push(cmd);
      if (cmd.type === "buy") firstPurchases[cmd.squad + ":" + cmd.node] ??= cmd.tick;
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
  const { perMinute, capRejections } = commandsPerMinute(replay.commands, result);
  const max = Math.max(...perMinute);
  assert.equal(result.record.rejected.length, 0, "all commands were accepted");
  const acceptedByType = {};
  for (const cmd of replay.commands)
    acceptedByType[cmd.type + (cmd.node ? ":" + cmd.node : "")] =
      (acceptedByType[cmd.type + (cmd.node ? ":" + cmd.node : "")] ?? 0) + 1;
  const acceptedFirstMinute = replay.commands
    .filter((c) => c.tick < 600)
    .reduce(
      (o, c) => (
        (o[c.type + (c.node ? ":" + c.node : "")] =
          (o[c.type + (c.node ? ":" + c.node : "")] ?? 0) + 1),
        o
      ),
      {},
    );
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
    reserve,
    arm,
    role,
    windows,
    firstPurchases,
    acceptedByType,
    acceptedFirstMinute,
    suppressedCount: suppressed.length,
    firstSuppressed: suppressed[0] ?? null,
    lastSuppressed: suppressed.at(-1) ?? null,
    earlyMoves,
    capTicks: capTicks.length,
    firstCap: capTicks[0] ?? null,
    firstNest: result.record.nests_destroyed[0]?.tick ?? null,
    thirdNest: result.record.nests_destroyed[2]?.tick ?? null,
    scoreParts: [result.score_kills, result.score_nests, result.score_apex],
    commandHash: sha(replay.commands),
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
assert(output?.startsWith(".cache/"), "output must be an ignored .cache/... record path");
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

assert.equal(RULES_VERSION, 34);
const rows = [];
for (const p of preps.filter((p) => p.profile.formation.goddess_squads.length === 0))
  for (const seed of groups.flat())
    for (const reserve of [false, true]) {
      const row = observe(
        p,
        p.plan.setup.squad_jobs[0] === "warrior"
          ? "warrior-bronze"
          : p.plan.setup.squad_jobs[3] === "bishop"
            ? "priest-silver"
            : "gold",
        "skilled",
        seed,
        reserve,
      );
      rows.push(row);
      console.log(row.arm, seed, reserve, row.score, row.end, row.suppressedCount);
    }
assert.equal(rows.length, 60);
const compact = rows.map((r) => ({
  reserve: r.reserve,
  arm: r.arm,
  role: r.role,
  seed: r.seed,
  score: r.score,
  scoreParts: r.scoreParts,
  end: r.end,
  won: r.won,
  depth: r.depth,
  firstNest: r.firstNest,
  thirdNest: r.thirdNest,
  nests: r.nests,
  apex: r.apex,
  kills: r.kills,
  downs: r.downs,
  arrivals: r.arrivals,
  windows: r.windows,
  resultHash: r.resultHash,
  commandHash: r.commandHash,
  rejected: r.rejected,
  capRejections: r.capRejections,
  max: r.max,
  accepted: r.accepted,
  acceptedByType: r.acceptedByType,
  acceptedFirstMinute: r.acceptedFirstMinute,
  firstPurchases: r.firstPurchases,
  samples: r.samples,
  tpSpent: r.tpSpent,
  suppressedCount: r.suppressedCount,
  firstSuppressed: r.firstSuppressed,
  lastSuppressed: r.lastSuppressed,
  capTicks: r.capTicks,
  firstCap: r.firstCap,
  ...(r.seed === 105 ? { earlyMoves: r.earlyMoves } : {}),
}));
const source = measurementSource({
  inputPaths: [
    ...SIMULATION_INPUT_PATHS,
    "packages/session/src",
    "packages/session/package.json",
    "packages/session/tsconfig.json",
    "scripts/first-minute-budget-reserve.mjs",
  ],
  manifest: ".cache/584/source-objects.txt",
});
const r = {
  rules: RULES_VERSION,
  node: process.version,
  seed: skilledSeed,
  basis: "2af0715a2de0e65cda15fc5ae0808e0bc761557a",
  source: source.sourceObjects(),
  reproduction: {
    hostCommand: source.hostCommand,
    command:
      "npx tsc -b packages/session packages/batch && node scripts/first-minute-budget-reserve.mjs .cache/584/record.json",
  },
  candidate:
    "first 600 ticks only, drop only a trailing buy if proposed commands would use the last command slot; retain other commands and base bot state",
  fixedSeeds: groups.flat(),
  arms,
  policy: "no adjutants; same UltimateSkilledHuman with a final-command filter",
  preparedProfiles: preps.map((p) => ({ profile: p.profile, setup: p.plan.setup })),
  priorRowsSha: "34c0d12fe8cf60b2644b74f072a4de43cc249807fedd2a8bb59bedb2ddc5591e",
  note: "Exploratory; no adopted formal values or player-facing change. Comparison based on prior #511 fixed seeds, not independent formal seeds. Parent independently reproduced old 60-row SHA; all 30 skilled controls match old fields including resultHash.",
  rawRowsSha: sha(rows),
  compactRowsSha: sha(compact),
  rows: compact,
};
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, JSON.stringify(r));
console.log("ROW SHA", r.rawRowsSha, r.compactRowsSha);
