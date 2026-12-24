// #400: diagnose defensive headroom with the ordinary live core and existing
// policies. No isolated core rewrite and no production numerical changes.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import process from "node:process";
import console from "node:console";
import {
  RULES_VERSION,
  TICKS_PER_SECOND,
  newSim,
  createViewBuffer,
  resolveTuning,
  apexDrain,
  apexOverflowing,
  defaultContent,
  within,
  EV_SPAWN,
  EV_ARRIVE,
  EV_KILL,
  EV_DOWN,
  EV_REVIVE,
  EV_ADV_HIT,
  EV_ADV_HIT_NEST,
  EV_ENEMY_HIT,
} from "@g-iolite/core";
import { createRunBot } from "@g-iolite/bots";
import { botSeed } from "../dist/index.js";
import {
  measurementSource,
  SIMULATION_INPUT_PATHS,
  SESSION_PRESET_INPUT_PATHS,
} from "./measurement-source.mjs";

const path = "packages/batch/experiments/defense-causality.mjs",
  cache = ".cache/400";
const priorPath = "packages/batch/records/measure-job-tier-progression.json";
const provenance = measurementSource({
  inputPaths: [
    ...SIMULATION_INPUT_PATHS,
    ...SESSION_PRESET_INPUT_PATHS,
    "packages/session/src",
    path,
    "packages/batch/experiments/measurement-source.mjs",
    priorPath,
    "packages/batch/records/measure-base-pressure.json",
    "packages/batch/records/measure-revival-comparison.json",
  ],
  manifest: cache + "/source-objects.txt",
});
const pilot = process.argv[2] === "baseline";
assert(pilot || process.argv.length === 2);
const source = pilot
  ? undefined
  : {
      kind: "experiment",
      ...provenance.sourceObjects(),
      rules: RULES_VERSION,
      runtime: process.version,
    };
const txt = readFileSync(cache + "/presets.json", "utf8"),
  presets = JSON.parse(txt);
const sha = (v) => createHash("sha256").update(v).digest("hex");
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const table = defaultContent().enemies;
const groups = [
  [1, 2, 3],
  [101, 102, 103],
];
const roles = ["gather_mix", "skilled_human"];
// Exploratory candidate choices are frozen from the baseline diagnosis, not
// tuned over candidate outcomes. All candidate rows have a matching base row.
const variants = roles.flatMap((bot) => [
  ...[
    ["hp_half", { guild_durability: 5000 }],
    ["reach_60", { guild_reach_range: 60 }],
    ["spawn_growth_40", { spawn_growth_percent: 40 }],
  ].map(([name, override]) => ({ prep: "jobs_gold", bot, name, override, seeds: groups.flat() })),
  {
    prep: "members_5",
    bot,
    name: "reach_240",
    override: { guild_reach_range: 240 },
    seeds: groups.flat(),
  },
  // Only seeds 2/108 revived under Gold gather; skilled has a matching
  // baseline at seed 2. Do not introduce unpaired candidate runs.
  {
    prep: "jobs_gold",
    bot,
    name: "revive_2x",
    override: { revive_ticks: 400 },
    seeds: bot === "gather_mix" ? [2, 108] : [2],
  },
]);

function observe(prep, bot, seed, variant, override = {}) {
  const setup = { ...presets[prep], tuning: { ...presets[prep].tuning, ...override } };
  assert(setup.nest_composition !== true);
  const tuned = resolveTuning(setup.tuning);
  assert.deepEqual(tuned.errors, []);
  const t = tuned.tuning;
  let incoming = 0,
    hits = 0,
    advHits = 0,
    arrivals = 0,
    apexDamage = 0,
    arrivalDamage = 0,
    ordinarySpawns = 0,
    ordinaryKills = 0;
  let auto = 0,
    paid = 0,
    downTicks = 0,
    resumeTicks = 0,
    resumed = 0,
    firstHit = -1,
    firstArrival = -1,
    firstDown = -1,
    firstStop = -1;
  let nearPeak = 0,
    rangePeak = 0,
    reachPeak = 0,
    enemyPeak = 0,
    remainingHpPeak = 0,
    sampleCount = 0;
  let arrivalHps = [],
    lastTickArrivals = 0;
  const downAt = new Map(),
    revivedAt = new Map(),
    spawnKinds = new Map(),
    kindCounts = { normal: 0, strong: 0, fast: 0 };
  const resume = (id, tick) => {
    const at = revivedAt.get(id);
    if (at !== undefined) {
      resumeTicks += tick - at;
      resumed++;
      revivedAt.delete(id);
    }
  };
  const sim = newSim({ seed, setup }, (tick, k, a, b, c) => {
    if (k === EV_SPAWN) {
      const name = table[b >> 8].name;
      spawnKinds.set(a, name);
      if (Object.hasOwn(kindCounts, name)) {
        kindCounts[name]++;
        ordinarySpawns++;
      }
    } else if (k === EV_KILL) {
      if (Object.hasOwn(kindCounts, spawnKinds.get(a))) ordinaryKills++;
    } else if (k === EV_ENEMY_HIT) {
      hits++;
      incoming += c;
      if (firstHit < 0) firstHit = tick;
      resume(b, tick);
    } else if (k === EV_ADV_HIT || k === EV_ADV_HIT_NEST) {
      advHits++;
      resume(a, tick);
    } else if (k === EV_DOWN) {
      if (firstDown < 0) firstDown = tick;
      downAt.set(a, tick);
    } else if (k === EV_REVIVE) {
      const at = downAt.get(a);
      assert(at !== undefined);
      downTicks += tick - at;
      downAt.delete(a);
      if (b === 1) paid++;
      else auto++;
      revivedAt.set(a, tick);
    } else if (k === EV_ARRIVE) {
      if (firstArrival < 0) firstArrival = tick;
      arrivals++;
      lastTickArrivals++;
      arrivalHps.push(b);
    }
  });
  const player = createRunBot(bot, setup, botSeed(1, bot));
  player.useTerrain?.(sim.terrainView());
  const buf = createViewBuffer(),
    init = sim.viewInto(buf).guild_durability;
  let v = buf.view;
  // viewInto is reused: copy scalars before the next step, not references.
  while (!sim.over()) {
    if (v.depth_stopped && firstStop < 0) firstStop = v.tick;
    if (v.tick % TICKS_PER_SECOND === 0) {
      let near = 0,
        range = 0,
        reach = 0,
        ordinary = 0,
        hp = 0;
      for (const e of v.enemies) {
        if (!Object.hasOwn(kindCounts, e.kind) || e.owner !== undefined) continue;
        ordinary++;
        hp += e.hp;
        if (within(e.pos, v.guild, 600)) near++;
        if (within(e.pos, v.guild, Math.trunc((50 * t.range_percent) / 100))) range++;
        if (within(e.pos, v.guild, t.guild_reach_range)) reach++;
      }
      nearPeak = Math.max(nearPeak, near);
      rangePeak = Math.max(rangePeak, range);
      reachPeak = Math.max(reachPeak, reach);
      enemyPeak = Math.max(enemyPeak, ordinary);
      remainingHpPeak = Math.max(remainingHpPeak, hp);
      sampleCount++;
    }
    const before = v.guild_durability,
      tick = v.tick;
    arrivalHps = [];
    lastTickArrivals = 0;
    sim.step(player.act(v));
    v = sim.viewInto(buf);
    // apexPressure occurs after fight/resolveKills, before takeArrivals;
    // the final public apex set is the pressure set for this exact tick.
    const standing = v.apexes.filter((a) => a.present).length;
    const continuous =
      tick % TICKS_PER_SECOND === 0
        ? apexDrain(standing, apexOverflowing(standing, v.apexes.length - standing, t), t)
        : 0;
    const loss = before - v.guild_durability;
    const direct = loss - continuous;
    assert(direct >= 0);
    if (lastTickArrivals === 0) assert.equal(direct, 0);
    else {
      assert.equal(arrivalHps.length, lastTickArrivals);
      assert.equal(arrivalHps.at(-1), v.guild_durability);
      let hpBefore = before - continuous,
        actual = 0;
      for (const hp of arrivalHps) {
        assert(hp <= hpBefore);
        actual += hpBefore - hp;
        hpBefore = hp;
      }
      assert.equal(actual, direct);
    }
    apexDamage += continuous;
    arrivalDamage += direct;
  }
  const r = sim.result(),
    rec = r.record;
  assert.equal(arrivals, rec.arrivals);
  assert.equal(init - v.guild_durability, apexDamage + arrivalDamage);
  assert.equal(rec.downs, auto + paid + downAt.size);
  return {
    prep,
    bot,
    seed,
    variant,
    override,
    hash: r.hash,
    score: r.score,
    end: r.end_tick,
    won: r.won,
    depth: r.depth,
    guild_initial: init,
    guild_hp: v.guild_durability,
    apex_damage: apexDamage,
    arrival_damage: arrivalDamage,
    arrivals,
    hits,
    incoming_raw: incoming,
    adv_hit_events: advHits,
    downs: rec.downs,
    auto,
    paid,
    down_ticks_completed: downTicks,
    down_censored: downAt.size,
    resumed,
    resume_ticks_sum: resumeTicks,
    resume_censored: revivedAt.size,
    first_hit: firstHit,
    first_arrival: firstArrival,
    first_down: firstDown,
    first_stop: firstStop,
    apexes: rec.apexes.length,
    apex_standing_end: v.apexes.filter((a) => a.present).length,
    apex_kills: r.apex_kills,
    nests: r.nests_destroyed,
    first_apex_appear: rec.apexes.find((a) => a.appear_tick >= 0)?.appear_tick ?? -1,
    spawn_decided: rec.spawn_decided,
    spawn_capped: rec.spawn_capped ?? 0,
    ordinary_spawns: ordinarySpawns,
    ordinary_kills: ordinaryKills,
    close_peak_600: nearPeak,
    range_peak: rangePeak,
    reach_peak: reachPeak,
    ordinary_peak: enemyPeak,
    ordinary_hp_peak: remainingHpPeak,
    sample_count: sampleCount,
    kind_counts: kindCounts,
    tp_income: rec.loot_time_centi + rec.loot_kills_centi,
    tp_spent: sum(rec.loot_spent.map((s) => s.loot_centi)),
    commands: rec.commands_accepted,
    rejections: rec.rejected.length,
  };
}
const rows = [];
for (const prep of Object.keys(presets))
  for (const bot of roles) {
    const seeds =
      prep === "jobs_gold" && bot === "gather_mix"
        ? [
            ...Array.from({ length: 10 }, (_, i) => i + 1),
            ...Array.from({ length: 10 }, (_, i) => i + 101),
          ]
        : groups.flat();
    for (const seed of seeds) rows.push(observe(prep, bot, seed, "base"));
  }
assert.equal(rows.length, 50);
// The prior record contains exact Gold examples, not all per-seed rows.
const prior = JSON.parse(readFileSync(priorPath, "utf8"));
const oldGold = new Map();
for (const compare of prior.comparisons)
  for (const pair of compare.pairs ?? [])
    if (pair.bot === "gather_mix")
      for (const e of [pair.lowest_delta?.gold, pair.highest_delta?.gold])
        if (e) oldGold.set(e.seed, e.hash);
let oldMatched = 0;
for (const r of rows)
  if (r.prep === "jobs_gold" && r.bot === "gather_mix" && oldGold.has(r.seed)) {
    assert.equal(r.hash, oldGold.get(r.seed));
    oldMatched++;
  }
if (!pilot)
  for (const { prep, bot, name, override, seeds } of variants)
    for (const seed of seeds) rows.push(observe(prep, bot, seed, name, override));
const columns = [
  "score",
  "end",
  "depth",
  "guild_hp",
  "apex_damage",
  "arrival_damage",
  "arrivals",
  "hits",
  "downs",
  "auto",
  "paid",
  "ordinary_spawns",
  "ordinary_kills",
  "ordinary_peak",
  "close_peak_600",
  "range_peak",
  "reach_peak",
  "apex_kills",
  "nests",
  "tp_income",
  "tp_spent",
  "commands",
];
const stats = (set) =>
  Object.fromEntries(
    columns.map((k) => {
      const x = set.map((r) => r[k]).sort((a, b) => a - b);
      return [k, [x[0], x[Math.ceil(x.length / 2) - 1], x.at(-1)]];
    }),
  );
const grouped = [];
for (const prep of Object.keys(presets))
  for (const bot of roles)
    for (const variant of ["base", ...new Set(variants.map((v) => v.name))])
      for (const g of [1, 101]) {
        const set = rows.filter(
          (r) =>
            r.prep === prep &&
            r.bot === bot &&
            r.variant === variant &&
            (g === 1 ? r.seed < 101 : r.seed >= 101),
        );
        if (!set.length) continue;
        grouped.push({
          prep,
          bot,
          variant,
          seed_group: g,
          seeds: set.map((r) => r.seed),
          samples: set.length,
          metrics: stats(set),
          zero_arrival: set.filter((r) => r.arrivals === 0).length,
          zero_down: set.filter((r) => r.downs === 0).length,
          zero_hit: set.filter((r) => r.hits === 0).length,
          won: set.filter((r) => r.won).length,
        });
      }
const raw = rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
mkdirSync(cache, { recursive: true });
writeFileSync(cache + (pilot ? "/baseline.jsonl" : "/runs.jsonl"), raw);
const gold = rows.filter(
  (r) => r.prep === "jobs_gold" && r.bot === "gather_mix" && r.variant === "base",
);
console.log(
  JSON.stringify(
    {
      rows: rows.length,
      raw_sha: sha(raw),
      oldMatched,
      gold: gold.map((r) => ({
        seed: r.seed,
        hash: r.hash,
        arrival: r.arrivals,
        apex: r.apex_damage,
        down: r.downs,
        auto: r.auto,
        hit: r.hits,
        close: r.close_peak_600,
        range: r.range_peak,
        reach: r.reach_peak,
        hp: r.guild_hp,
        stop: r.first_stop,
      })),
      groups: grouped,
    },
    null,
    2,
  ),
);
if (!pilot) {
  const record = {
    measurement_format: 1,
    purpose: "#400 defensive headroom causal comparison",
    measured_at: new Date().toISOString(),
    sources: { base: source },
    presets,
    variants,
    columns: ["min", "p50", "max"],
    cases: grouped,
    gold_baseline: gold.map((r) => ({
      seed: r.seed,
      hash: r.hash,
      arrival: r.arrivals,
      apex_damage: r.apex_damage,
      downs: r.downs,
      auto: r.auto,
      hits: r.hits,
      guild_hp: r.guild_hp,
      first_stop: r.first_stop,
    })),
    comparisons: grouped
      .filter((c) => c.variant !== "base")
      .map((c) => {
        const pairs = c.seeds.map((seed) => {
          const b = rows.find(
            (x) => x.prep === c.prep && x.bot === c.bot && x.seed === seed && x.variant === "base",
          );
          const r = rows.find(
            (x) =>
              x.prep === c.prep && x.bot === c.bot && x.seed === seed && x.variant === c.variant,
          );
          return { b, r, delta: Object.fromEntries(columns.map((k) => [k, r[k] - b[k]])) };
        });
        const sorted = pairs.slice().sort((a, b) => a.delta.score - b.delta.score);
        const example = ({ b, r, delta }) => ({
          seed: b.seed,
          baseline_hash: b.hash,
          candidate_hash: r.hash,
          delta,
        });
        return {
          prep: c.prep,
          bot: c.bot,
          variant: c.variant,
          seed_group: c.seed_group,
          seeds: c.seeds,
          base_won: pairs.filter((x) => x.b.won).length,
          candidate_won: pairs.filter((x) => x.r.won).length,
          paired_delta: stats(pairs.map((x) => x.delta)),
          score_delta_low: example(sorted[0]),
          score_delta_high: example(sorted.at(-1)),
        };
      }),
    verification: {
      oldGoldCount: oldGold.size,
      oldMatched,
      raw_sha256: sha(raw),
      presets_sha256: sha(txt),
      count: rows.length,
    },
    reproduction: [
      "docker compose run --rm node npm run typecheck",
      "mkdir -p " + cache,
      provenance.hostCommand,
      'docker compose run --rm node node --input-type=module -e \'import {resolveSetupPreset} from "@g-iolite/session"; console.log(JSON.stringify(Object.fromEntries(["jobs_gold","jobs_bronze","members_5"].map(n=>[n,resolveSetupPreset(n)]))))\' > ' +
        cache +
        "/presets.json",
      "docker compose run --rm node node " + path,
    ],
    limitations: [
      "Only non-trial preparations. No game/price/spec adoption. Near/range/reach peaks are public 1s samples, not all-tick contact or pixels.",
      "Incoming raw is damage event values before simultaneous overkill/heal, not final effective HP loss. adv_hit_events omits separate splash events; no claim of exact DPS.",
      "Guild loss is exact event+public post-fight-apex split. Spawn counts include ordinary escorts; close samples exclude them. No new core patch.",
      "Time and depth, loot/purchases, command responses confound later trajectories; stop at the first mechanism, not final score/time optimization.",
    ],
    playtest: { status: "not_run" },
  };
  writeFileSync(
    "packages/batch/records/measure-defense-causality.json",
    JSON.stringify(record, null, 2) + "\n",
  );
}
