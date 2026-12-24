// #416: one candidate, actual accelerated trial and isolated matched-HP encounters.
// No gameplay source is patched; the disposable compiled core receives only a
// local wave-source method, following #372/#390. Full runs use the public API.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import process from "node:process";
import console from "node:console";
import {
  CommandType,
  RULES_VERSION,
  RUN_TICKS,
  EV_ADV_HIT,
  EV_ENEMY_HIT,
  EV_SPAWN,
  createViewBuffer,
  defaultContent,
  defaultSetup,
  firstStateSetup,
  newSim,
} from "@g-iolite/core";
import {
  createRunBot,
  createGoddess,
  withGoddesses,
  goddessSeeds,
  DEFAULT_GODDESS,
} from "@g-iolite/bots";
import { botSeed } from "../dist/index.js";
import {
  measurementSource,
  SIMULATION_INPUT_PATHS,
  SESSION_PRESET_INPUT_PATHS,
} from "./measurement-source.mjs";

const script = "packages/batch/experiments/ranged-enemy-trial.mjs";
const cache = ".cache/416";
mkdirSync(cache, { recursive: true });
const oldMode = process.argv[2] === "legacy";
const pilot = process.argv[2] === "pilot";
assert(oldMode || pilot || process.argv.length === 2);
const sha = (s) => createHash("sha256").update(s).digest("hex");
const js = (x) => JSON.stringify(x);
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const scriptSha = sha(readFileSync(script));
const presetText = readFileSync(cache + "/presets.json", "utf8");
const presets = JSON.parse(presetText);
const inputPaths = [
  ...SIMULATION_INPUT_PATHS,
  ...SESSION_PRESET_INPUT_PATHS,
  "packages/session/src",
  "packages/batch/experiments/measurement-source.mjs",
];
const provenance = measurementSource({
  inputPaths: oldMode ? inputPaths : [...inputPaths, script],
  manifest: cache + "/source-objects.txt",
});
const source = pilot
  ? null
  : { ...provenance.sourceObjects(), rules: RULES_VERSION, runtime: process.version };
const table = defaultContent().enemies;
const names = table.map((e) => e.name);
const first = (s, id, isAdv) =>
  (isAdv ? s.view().adventurers : s.view().enemies).find((x) => x.id === id);
function attackDistance(s, a, b, enemy) {
  const who = first(s, a, !enemy),
    target = first(s, b, enemy);
  if (!who || !target) return null;
  const dx = who.pos.x - target.pos.x,
    dy = who.pos.y - target.pos.y;
  return Math.floor(Math.sqrt(dx * dx + dy * dy));
}

function full(seed, setup, name) {
  const baseName = name === "aware" ? "goddess_all" : name;
  const bs = botSeed(1, baseName);
  const bot =
    name !== "aware"
      ? createRunBot(name, setup, bs)
      : withGoddesses(
          null,
          goddessSeeds(bs, setup.squad_jobs.length).map((own, i) => ({
            squad: i + 1,
            bot: createGoddess(own, {
              ...DEFAULT_GODDESS,
              squad: i + 1,
              compositionJudgment: true,
            }),
          })),
        );
  const spawn = {},
    liveKinds = new Map(),
    enemyHit = {},
    views = [];
  let maxPhase = 0,
    rangedForecast = 0,
    rangedFirst = null,
    rangedIncoming = 0,
    rangedFirstHit = null;
  let recoveries = 0,
    peakEnemies = 0,
    enemyTicks = 0,
    peakMarkers = 0;
  const down = new Map();
  let sim;
  sim = newSim({ seed, setup }, (tick, kind, a, b, c) => {
    if (kind === EV_SPAWN) {
      const n = names[b >> 8];
      liveKinds.set(a, n);
      spawn[n] = (spawn[n] ?? 0) + 1;
    }
    if (kind === EV_ENEMY_HIT) {
      const n = liveKinds.get(a) ?? "prior-apex";
      enemyHit[n] = (enemyHit[n] ?? 0) + 1;
      if (n === "ranged") {
        rangedIncoming += c;
        if (rangedFirstHit === null)
          rangedFirstHit = { tick, distance: attackDistance(sim, a, b, true), damage: c };
      }
    }
  });
  bot.useTerrain?.(sim.terrainView());
  const initialGuild = sim.view().guild_durability;
  const buf = createViewBuffer();
  while (!sim.over()) {
    const view = sim.viewInto(buf);
    if (view.tick % 600 === 0) views.push(sha(js(view)));
    peakEnemies = Math.max(peakEnemies, view.enemies.length);
    peakMarkers = Math.max(peakMarkers, view.markers.length);
    enemyTicks += view.enemies.length;
    for (const n of view.nests) maxPhase = Math.max(maxPhase, n.composition?.phase ?? 0);
    for (const m of view.markers) {
      if (m.kind_counts) {
        assert.equal(sum(Object.values(m.kind_counts)), m.count);
        rangedForecast = Math.max(rangedForecast, m.kind_counts.ranged ?? 0);
      }
    }
    for (const a of view.adventurers) {
      if (down.get(a.id) === true && !a.downed) recoveries++;
      down.set(a.id, a.downed);
    }
    if (rangedFirst === null && view.enemies.some((e) => e.kind === "ranged"))
      rangedFirst = view.tick;
    sim.step(bot.act(view));
  }
  const r = sim.result(),
    rec = r.record;
  assert.equal(rec.commands_accepted + rec.rejected.length, sim.inputs().length);
  return {
    seed,
    bot: name,
    hash: r.hash,
    result_sha: sha(js(r)),
    commands_sha: sha(js(sim.inputs())),
    views_sha: sha(js(views)),
    score: r.score,
    end_tick: r.end_tick,
    depth: r.depth,
    nests: r.nests_destroyed,
    apex: r.apex_kills,
    kills: r.kills,
    arrivals: rec.arrivals,
    downs: rec.downs,
    recoveries,
    guild_loss: initialGuild - sim.view().guild_durability,
    spawn,
    enemyHit,
    rangedFirst,
    rangedFirstHit,
    rangedIncoming,
    maxPhase,
    rangedForecast,
    spawn_capped: rec.spawn_capped ?? 0,
    peakEnemies,
    peakMarkers,
    enemyTicks,
    tp_income_centi: rec.loot_kills_centi + rec.loot_time_centi,
    tp_spent_centi: sum(rec.loot_spent.map((s) => s.loot_centi)),
    accepted: rec.commands_accepted,
    rejected: rec.rejected.length,
    cap_rejected: rec.rejected.filter((x) => x.reason === "command_cap").length,
  };
}

const oldSetups = {
  normal: defaultSetup(),
  old_trial: presets.nest_composition_trial,
  listed_trial: {
    ...presets.nest_composition_trial,
    enemy_kinds: ["normal", "strong", "fast"],
  },
  restricted_range: {
    ...firstStateSetup(),
    nest_composition: true,
    enemy_kinds: ["normal"],
    tuning: { range_percent: 300 },
  },
  multiple_slots: presets.ability_slots_trial,
};
function oldCases() {
  return Object.entries(oldSetups).flatMap(([name, setup]) =>
    [1, 101].flatMap((seed) =>
      ["skilled_human", "goddess_all"].map((bot) => ({ name, ...full(seed, setup, bot) })),
    ),
  );
}
if (oldMode) {
  assert.equal(RULES_VERSION, 20);
  const rows = oldCases();
  writeFileSync(
    cache + "/legacy.json",
    js({ source, script_sha: scriptSha, presets_sha: sha(presetText), rows }) + "\n",
  );
  console.log("rule20 legacy", rows.length, sha(js(rows)));
  process.exit(0);
}

// Test-only wave-source copied from #372: inject the actual content row only,
// with no changes to attack, HP, movement, cooldown, or combat. Same position,
// seed, squad, count and stage, changing exclusively enemy kind and a player
// response (hold at the starting post vs advance at the first announced sight).
async function localProbe() {
  const d = mkdtempSync(join(cache, "arena-"));
  cpSync("packages/core/dist", join(d, "dist"), { recursive: true });
  cpSync("packages/core/package.json", join(d, "package.json"));
  const p = join(d, "dist/sim.js"),
    raw = readFileSync(p, "utf8");
  const anchor = "    addEnemy(kind, stage, pos, weight = 1000) {";
  assert.equal(raw.split(anchor).length, 2);
  const patched = raw.replace(
    anchor,
    `    fixtureEnemy(kind, pos) {
      const idx=this.addEnemy(kind,0,pos);
      this.enemies[idx].nest=1;
      return this.enemies[idx].id;
    }
${anchor}`,
  );
  writeFileSync(p, patched);
  const { newSim: make } = await import(
    pathToFileURL(join(process.cwd(), d, "dist/index.js")).href
  );
  const rows = [];
  try {
    for (const seed of [1, 101])
      for (const job of ["warrior", "archer"])
        for (const type of ["strong", "ranged"])
          for (const advance of [false, true]) {
            const setup = {
              ...defaultSetup(),
              squad_jobs: [job],
              start: [
                { squad: 1, job },
                { squad: 1, job },
              ],
              squad_limit: 2,
              abilities: [],
              no_boss: true,
              nest_composition: true,
              enemy_kinds: ["normal", "strong", "ranged"],
              tuning: {
                terrain_land_count: 0,
                first_window_start: RUN_TICKS,
                small_nest_radius: 2500,
                small_nest_hp: 1_000_000,
                nest_base_hp: 1_000_000,
                start_open_nests: 1,
                max_open_nests: 1,
                depth_per_second: 0,
                depth_per_kill: 0,
              },
            };
            let firstEnemy = null,
              firstAlly = null,
              incoming = 0,
              outgoing = 0,
              sim;
            const warm = 80,
              horizon = 400;
            sim = make({ seed, setup }, (tick, kind, a, b, c) => {
              if (kind === EV_ENEMY_HIT) {
                incoming += c;
                if (firstEnemy === null)
                  firstEnemy = { tick: tick - warm, distance: attackDistance(sim, a, b, true) };
              }
              if (kind === EV_ADV_HIT) {
                outgoing += c;
                if (firstAlly === null)
                  firstAlly = { tick: tick - warm, distance: attackDistance(sim, a, b, false) };
              }
            });
            const g = sim.view().guild,
              side = seed < 100 ? 1 : -1,
              vertical = seed < 100;
            const point = (n) => ({
              x: g.x + (vertical ? 0 : n * side),
              y: g.y + (vertical ? n * side : 0),
            });
            const post = point(450),
              origin = point(650);
            let firstHP = null,
              elapsed = 0;
            for (let t = 0; t < warm + horizon && !sim.over(); t++) {
              if (t === warm) {
                assert(
                  sim.view().adventurers.every((a) => a.pos.x === post.x && a.pos.y === post.y),
                );
                sim.fixtureEnemy(names.indexOf(type), origin);
                firstHP = sim.view().enemies[0].hp;
                assert.equal(firstHP, 600);
              }
              const cmds =
                t === 0
                  ? [{ type: CommandType.Move, tick: 0, squad: 1, point: post }]
                  : t === warm + 15 && advance && sim.view().enemies.length > 0
                    ? [
                        {
                          type: CommandType.Move,
                          tick: t,
                          squad: 1,
                          point: sim.view().enemies[0].pos,
                        },
                      ]
                    : [];
              sim.step(cmds);
              if (t >= warm) {
                elapsed = t - warm + 1;
                if (sim.view().enemies.length === 0) break;
              }
            }
            const r = sim.result(),
              v = sim.view();
            assert.equal(r.record.rejected.length, 0);
            rows.push({
              seed,
              job,
              type,
              advance,
              firstHP,
              firstEnemy,
              firstAlly,
              incoming,
              outgoing,
              kills: r.kills,
              arrivals: r.record.arrivals,
              downs: r.record.downs,
              residual: sum(v.enemies.map((e) => e.hp)),
              end_hp: sum(v.adventurers.map((a) => a.hp)),
              elapsed,
              score: r.score,
              hash: r.hash,
            });
          }
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
  return { raw_sim_sha: sha(raw), probe_sim_sha: sha(patched), rows };
}

const arena = await localProbe();
const base = presets.ranged_enemy_trial;
const control = { ...base, enemy_kinds: ["normal", "strong", "fast"] };
const seeds = pilot ? [1, 101] : [1, 2, 3, 4, 5, 101, 102, 103, 104, 105];
const bots = ["gather_mix", "skilled_human", "apprentice_all", "goddess_all", "aware"];
const rows = [];
for (const seed of seeds)
  for (const bot of bots)
    for (const [name, setup] of [
      ["old", control],
      ["new", base],
    ])
      rows.push({ condition: name, ...full(seed, setup, bot) });
assert(
  rows.some(
    (r) => r.condition === "new" && r.maxPhase === 6 && r.spawn.ranged > 0 && r.rangedFirstHit,
  ),
);
assert(arena.rows.some((r) => r.type === "ranged" && r.firstEnemy?.distance > 50));
assert(
  arena.rows.every(
    (r) => r.type !== "strong" || r.firstEnemy === null || r.firstEnemy.distance <= 50,
  ),
);
const old = oldCases();
const raw = js({ arena, rows, old });
console.log(
  js({
    arena: arena.rows.map(
      ({ seed, job, type, advance, firstEnemy, firstAlly, incoming, kills, downs, residual }) => ({
        seed,
        job,
        type,
        advance,
        firstEnemy,
        firstAlly,
        incoming,
        kills,
        downs,
        residual,
      }),
    ),
    count: rows.length,
    rangeHits: rows.filter((r) => r.rangedFirstHit).length,
    phase6: rows.filter((r) => r.maxPhase === 6).length,
    raw_sha: sha(raw),
    legacy_sha: sha(js(old)),
  }),
);
if (!pilot) {
  const previous = JSON.parse(readFileSync(cache + "/legacy-baseline.json", "utf8"));
  assert.equal(previous.script_sha, scriptSha);
  assert.equal(previous.source.commit, "bff1bf7bf10ebe58a6100c67999168073800ad84");
  assert.deepEqual(previous.rows, old);
  const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  const metrics = [
    "score",
    "end_tick",
    "depth",
    "nests",
    "kills",
    "arrivals",
    "downs",
    "recoveries",
    "guild_loss",
    "accepted",
    "rejected",
    "tp_income_centi",
    "tp_spent_centi",
    "rangedIncoming",
    "peakEnemies",
    "peakMarkers",
    "enemyTicks",
    "spawn_capped",
    "cap_rejected",
  ];
  const summary = [];
  for (const bot of bots)
    for (const group of [1, 2]) {
      const ok = (r) => r.bot === bot && r.seed < 100 === (group === 1);
      const older = rows.filter((r) => ok(r) && r.condition === "old"),
        newer = rows.filter((r) => ok(r) && r.condition === "new");
      summary.push({
        bot,
        group,
        count: older.length,
        medians: Object.fromEntries(
          metrics.map((k) => [k, [median(older.map((r) => r[k])), median(newer.map((r) => r[k]))]]),
        ),
        phase6: newer.filter((r) => r.maxPhase === 6).length,
        rangedHeads: sum(newer.map((r) => r.spawn.ranged ?? 0)),
        rangedHitRuns: newer.filter((r) => r.rangedFirstHit).length,
        paired: Object.fromEntries(
          metrics.map((k) => [k, median(newer.map((r, i) => r[k] - older[i][k]))]),
        ),
      });
    }
  // Record exact bytes, and preserve rare outcome/command changes even if a
  // group median is zero. Workload counts are structural proxies only.
  const outcomeMetrics = metrics.filter(
    (k) => !["rangedIncoming", "peakEnemies", "peakMarkers", "enemyTicks"].includes(k),
  );
  const changed = (older, newer) =>
    older.flatMap((a) => {
      const b = newer.find((r) => r.seed === a.seed);
      assert(b);
      const delta = Object.fromEntries(
        outcomeMetrics.filter((k) => b[k] !== a[k]).map((k) => [k, b[k] - a[k]]),
      );
      const commandChanged = a.commands_sha !== b.commands_sha;
      return Object.keys(delta).length || commandChanged
        ? [
            {
              seed: a.seed,
              bot: a.bot,
              delta,
              commandChanged,
              old_commands: a.commands_sha,
              new_commands: b.commands_sha,
              rangedFirstHit: b.rangedFirstHit,
            },
          ]
        : [];
    });
  const changedPairs = bots.flatMap((bot) =>
    changed(
      rows.filter((r) => r.bot === bot && r.condition === "old"),
      rows.filter((r) => r.bot === bot && r.condition === "new"),
    ),
  );
  const changedPolicy = changed(
    rows.filter((r) => r.bot === "goddess_all" && r.condition === "new"),
    rows.filter((r) => r.bot === "aware" && r.condition === "new"),
  );
  writeFileSync(cache + "/runs.json", raw);
  const record = {
    measurement_format: 1,
    purpose: "#416 ranged candidate, accelerated debug only",
    measured_at: new Date().toISOString(),
    sources: { trial: source, old: previous.source },
    script_sha: scriptSha,
    presets_sha256: { trial: sha(presetText), old: previous.presets_sha },
    raw: {
      sha256: sha(raw),
      legacy_sha256: sha(js(old)),
      full_runs: rows.length,
      local_runs: arena.rows.length,
      legacy_pairs: old.length,
    },
    setup: {
      control,
      candidate: base,
      bot_seed: "base1; aware/old goddess use identical goddessSeeds",
    },
    arena,
    summary,
    changed_pairs: changedPairs,
    changed_policy_pairs: changedPolicy,
    legacy: old.map(({ name, seed, bot, hash, result_sha, commands_sha, views_sha }) => ({
      name,
      seed,
      bot,
      hash,
      result_sha,
      commands_sha,
      views_sha,
    })),
    full_examples: rows.filter((r) => [1, 101].includes(r.seed)),
    reproduction: [
      "Build candidate and old source with npm ci and tsc -b (Docker node service or Node26 host)",
      'Export named setup data from project root in each checkout: mkdir -p .cache/416 && node --input-type=module -e \'import {resolveSetupPreset,isSetupPresetName} from "@g-iolite/session"; console.log(JSON.stringify(Object.fromEntries(["nest_composition_trial","ability_slots_trial","ranged_enemy_trial"].filter(isSetupPresetName).map(n=>[n,resolveSetupPreset(n)]))))\' > .cache/416/presets.json',
      "Copy this exact script to old checkout; run node " +
        script +
        " legacy in rule20 checkout; copy .cache/416/legacy.json to candidate .cache/416/legacy-baseline.json",
      provenance.hostCommand,
      "node " + script,
    ],
    limitations: [
      "Accelerated depth/nest values and reduced stat growth only expose phases, not production balance.",
      "Local test injects stage0 existing rows into an isolated compiled core, no natural waves; no new attack mechanism.",
      "Attack distances are floor of Euclidean world distance at actual hit; local time measured from injection.",
      "Peak enemies/markers and enemy-ticks are structural workload proxies, not measured CPU or device performance.",
      "No final enemy curve/price/balance or device performance conclusion. No human playtest.",
    ],
    playtest: { status: "not_run" },
  };
  writeFileSync(
    "packages/batch/records/measure-ranged-enemy-trial.json",
    JSON.stringify(record, null, 2) + "\n",
  );
}
