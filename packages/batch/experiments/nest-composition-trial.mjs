// #413: small functional comparison, not balance/price approval. Actual core and current
// bot entry points, public forecast data and presentation spawn events only.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import console from "node:console";
import {
  CommandType,
  NodeName,
  EV_SPAWN,
  RULES_VERSION,
  newSim,
  createViewBuffer,
  defaultContent,
  validateSetup,
} from "@g-iolite/core";
import { createRunBot } from "@g-iolite/bots";
import { botSeed } from "../dist/index.js";
import {
  measurementSource,
  SIMULATION_INPUT_PATHS,
  SESSION_PRESET_INPUT_PATHS,
} from "./measurement-source.mjs";

const path = "packages/batch/experiments/nest-composition-trial.mjs";
const cache = ".cache/413";
const recordPath = "packages/batch/records/measure-nest-composition-trial.json";
const provenance = measurementSource({
  inputPaths: [
    ...SIMULATION_INPUT_PATHS,
    ...SESSION_PRESET_INPUT_PATHS,
    "packages/session/src",
    path,
    "packages/batch/experiments/measurement-source.mjs",
  ],
  manifest: cache + "/source-objects.txt",
});
const source = {
  kind: "experiment",
  ...provenance.sourceObjects(),
  rules: RULES_VERSION,
  runtime: process.version,
};
// Keep the session → core/bots and batch → core/bots boundaries intact.
// The preset definitions are exported through the root-level Node entry point,
// as for #135, not imported by the batch package.
const presetsRaw = readFileSync(cache + "/presets.json", "utf8");
const { jobs_bronze: bronze, nest_composition_trial: trial } = JSON.parse(presetsRaw);
const control = { ...bronze, tuning: { ...bronze.tuning, strong_max_percent: 0 } };
const exportPresets =
  "docker compose run --rm node node --input-type=module -e " +
  '\'import {resolveSetupPreset} from "@g-iolite/session"; console.log(JSON.stringify(Object.fromEntries(["jobs_bronze","nest_composition_trial"].map(n=>[n,resolveSetupPreset(n)]))))\'' +
  " > " +
  cache +
  "/presets.json";
assert.deepEqual(trial, { ...control, nest_composition: true });
for (const setup of [trial, control]) assert.deepEqual(validateSetup(setup), []);
const setups = { control, trial };
const bots = ["gather_mix", "skilled_human", "apprentice_all"];
const groups = [
  [1, 2, 3, 4, 5],
  [101, 102, 103, 104, 105],
];
const kinds = ["normal", "strong", "fast"];
const profiles = ["group", "strong", "fast"];
const counts = () => ({ normal: 0, strong: 0, fast: 0 });
const table = defaultContent().enemies;
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const sha = (s) => createHash("sha256").update(s).digest("hex");
const median = (values) => {
  const x = [...values].sort((a, b) => a - b);
  return x[Math.floor(x.length / 2)];
};

// Same exact commands on each paired setup; both use the seed's announced
// trial positions even in control. These are genuine moves, not teleports.
function placementInputs(seed, swapped) {
  const v = newSim({ seed, setup: trial }).view();
  const group = v.nests.find((n) => n.composition?.profile === "group").pos;
  const strong = v.nests.find((n) => n.composition?.profile === "strong").pos;
  return [
    ...[2, 3].map((squad) => ({ tick: 0, type: CommandType.Buy, squad, node: NodeName.Deploy })),
    { tick: 1, type: CommandType.Move, squad: 1, point: swapped ? group : strong },
    { tick: 1, type: CommandType.Move, squad: 3, point: swapped ? strong : group },
  ];
}

function run(setup, botName, seed, fixed) {
  const actual = counts();
  let baseHp = 0,
    baseAttack = 0;
  const sim = newSim({ seed, setup }, (_tick, kind, _id, encoded) => {
    if (kind !== EV_SPAWN) return;
    const row = table[encoded >> 8];
    if (!row || !kinds.includes(row.name)) return;
    actual[row.name]++;
    baseHp += row.hp;
    baseAttack += row.attack;
  });
  const bot = fixed ? undefined : createRunBot(botName, setup, botSeed(1, botName));
  bot?.useTerrain?.(sim.terrainView());
  const buffer = createViewBuffer();
  const due = Object.fromEntries(
    profiles.map((p) => [p, { ...counts(), heads: 0, swarm_heads: 0, weighted_heads: 0 }]),
  );
  let maxPhase = 0,
    dueHeads = 0,
    swarmHeads = 0;
  while (!sim.over()) {
    const view = sim.viewInto(buffer);
    const byId = new Map(view.nests.map((n) => [n.id, n.composition]));
    for (const c of byId.values()) if (c) maxPhase = Math.max(maxPhase, c.phase);
    for (const marker of view.markers) {
      if (marker.tick !== view.tick) continue;
      dueHeads += marker.count;
      if (marker.swarm) swarmHeads += marker.count;
      if (!setup.nest_composition) continue;
      const c = byId.get(marker.nest);
      assert(c && marker.kind_counts && marker.weight);
      assert.equal(sum(Object.values(marker.kind_counts)), marker.count);
      const d = due[c.profile];
      for (const k of kinds) d[k] += marker.kind_counts[k];
      d.heads += marker.count;
      d.swarm_heads += marker.swarm ? marker.count : 0;
      d.weighted_heads += marker.count * marker.weight;
    }
    sim.step(fixed ? fixed.filter((c) => c.tick === view.tick) : bot.act(view));
  }
  const r = sim.result(),
    rec = r.record;
  assert.equal(
    r.loot,
    Math.trunc(
      (rec.loot_start_centi +
        rec.loot_time_centi +
        rec.loot_kills_centi -
        sum(rec.loot_spent.map((s) => s.loot_centi))) /
        100,
    ),
  );
  assert(rec.nests_destroyed.every((n) => n.escalation !== "strong"));
  if (fixed) assert.equal(rec.commands_accepted, fixed.length);
  if (setup.nest_composition) assert.equal(sum(profiles.map((p) => due[p].heads)), dueHeads);
  return {
    hash: r.hash,
    score: r.score,
    end_tick: r.end_tick,
    depth: r.depth,
    apex_kills: r.apex_kills,
    nests_destroyed: r.nests_destroyed,
    kills: r.kills,
    downs: rec.downs,
    arrivals: rec.arrivals,
    loot_start_centi: rec.loot_start_centi,
    loot_time_centi: rec.loot_time_centi,
    loot_kills_centi: rec.loot_kills_centi,
    loot_spent_centi: sum(rec.loot_spent.map((s) => s.loot_centi)),
    deployed: sim.view().squads.filter((s) => s.deployed).length,
    count_credits: rec.nests_destroyed.filter((n) => n.escalation === "count").length,
    interval_credits: rec.nests_destroyed.filter((n) => n.escalation === "interval").length,
    spawn_decided: rec.spawn_decided,
    spawn_capped: rec.spawn_capped ?? 0,
    spawn_windows_without_nest: rec.spawn_windows_without_nest,
    ordinary_spawn_events: actual,
    ordinary_base_hp_sum: baseHp,
    ordinary_base_attack_sum: baseAttack,
    due_heads: dueHeads,
    due_swarm_heads: swarmHeads,
    max_phase: maxPhase,
    ...(setup.nest_composition ? { due_by_profile: due } : {}),
  };
}
const rows = [];
for (const [g, seeds] of groups.entries())
  for (const bot of bots)
    for (const seed of seeds)
      for (const [condition, setup] of Object.entries(setups))
        rows.push({ group: g + 1, bot, seed, condition, ...run(setup, bot, seed) });
for (const seed of [1, 101])
  for (const swapped of [false, true]) {
    const fixed = placementInputs(seed, swapped);
    for (const [condition, setup] of Object.entries(setups))
      rows.push({
        group: seed === 1 ? 1 : 2,
        bot: swapped ? "fixed_swap" : "fixed_candidate",
        seed,
        condition,
        fixed,
        ...run(setup, "fixed", seed, fixed),
      });
  }
assert.equal(rows.length, 68);
const raw = rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
const metrics = [
  "score",
  "end_tick",
  "depth",
  "apex_kills",
  "nests_destroyed",
  "arrivals",
  "downs",
  "loot_kills_centi",
  "loot_time_centi",
  "loot_spent_centi",
  "count_credits",
  "interval_credits",
  "spawn_decided",
  "spawn_capped",
  "ordinary_base_hp_sum",
  "ordinary_base_attack_sum",
  "due_heads",
  "due_swarm_heads",
  "max_phase",
  "deployed",
];
const cases = [];
for (const group of [1, 2])
  for (const bot of bots)
    for (const condition of ["control", "trial"]) {
      const selected = rows.filter(
        (r) => r.group === group && r.bot === bot && r.condition === condition,
      );
      const aggregate = Object.fromEntries(
        metrics.map((k) => [k, median(selected.map((r) => r[k]))]),
      );
      cases.push({
        name: `${condition}/${bot}/${group}`,
        role: condition === "control" ? "baseline" : "candidate",
        source: "trial",
        config: {
          setup: setups[condition],
          bot,
          seeds: groups[group - 1],
          bot_seed: "base=1; botSeed(base,kind)",
        },
        sample_count: selected.length,
        metrics: {
          medians: aggregate,
          ordinary_spawn_events: Object.fromEntries(
            kinds.map((k) => [k, sum(selected.map((r) => r.ordinary_spawn_events[k]))]),
          ),
          ...(condition === "trial"
            ? {
                phase_histogram: Object.fromEntries(
                  [0, 1, 2, 3].map((phase) => [
                    phase,
                    selected.filter((r) => r.max_phase === phase).length,
                  ]),
                ),
                due_by_profile: Object.fromEntries(
                  profiles.map((p) => [
                    p,
                    Object.fromEntries(
                      Object.keys(selected[0].due_by_profile[p]).map((k) => [
                        k,
                        sum(selected.map((r) => r.due_by_profile[p][k])),
                      ]),
                    ),
                  ]),
                ),
              }
            : {}),
        },
      });
    }
const record = {
  measurement_format: 1,
  purpose: "nest-composition-trial (#413)",
  measured_at: new Date().toISOString(),
  sources: { trial: source },
  cases,
  comparisons: [
    {
      purpose: "exact paired seed/setup, fixed candidate vs swap",
      rows: rows.filter((r) => r.fixed),
    },
  ],
  raw: {
    count: rows.length,
    sha256: sha(raw),
    path: cache + "/runs.jsonl",
    presets_sha256: sha(presetsRaw),
  },
  reproduction: [
    "docker compose run --rm node npm run typecheck",
    provenance.hostCommand,
    exportPresets,
    "docker compose run --rm node node " + path,
  ],
  limitations: [
    "既存3種の試遊・小機能確認。固定戦略・既存botであり相性を判断する新botは未実装、正式採否なし。",
    "spawn eventsの通常3種には灯喰いの護衛も入る。基礎HP/攻撃の合計はstage/weightを乗せない代理値で、実効被害ではない。",
    "due_headsは公開予告で当該tickに予定された巣出現。群れ人数は個数、weighted_headsは個数×per-mille重み。旧方式は種類内訳/weight非公開。",
    "同credit条件でも敵構成により攻略数・深度・count/interval・収入/時間が変化するため純粋な相性効果ではない。旧#372/#390の同総HP局所比較を参照。",
    "fixedは同じ初期TPで2個出撃＋部隊1/3の派遣先だけを交換し、その後増員・強化なし。仮の配置比較で、最適化・正式採否ではない。",
  ],
  playtest: { status: "not_run" },
};
mkdirSync(cache, { recursive: true });
writeFileSync(cache + "/runs.jsonl", raw);
writeFileSync(recordPath, JSON.stringify(record, null, 2) + "\n");
console.log(
  JSON.stringify(
    {
      rows: rows.length,
      sha256: sha(raw),
      metrics: cases.map((c) => ({
        name: c.name,
        medians: c.metrics.medians,
        spawn: c.metrics.ordinary_spawn_events,
      })),
    },
    null,
    2,
  ),
);
