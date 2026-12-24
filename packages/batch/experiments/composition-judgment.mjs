// #415: same trial, same seed and goddess personality; only the optional ranking differs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import process from "node:process";
import console from "node:console";
import {
  CommandType,
  RULES_VERSION,
  newSim,
  createViewBuffer,
  defaultContent,
  EV_SPAWN,
} from "@g-iolite/core";
import {
  createRunBot,
  createGoddess,
  withGoddesses,
  goddessSeeds,
  DEFAULT_GODDESS,
  APPRENTICE_GODDESS,
} from "@g-iolite/bots";
import { botSeed } from "../dist/index.js";
import {
  measurementSource,
  SIMULATION_INPUT_PATHS,
  SESSION_PRESET_INPUT_PATHS,
} from "./measurement-source.mjs";

const path = "packages/batch/experiments/composition-judgment.mjs";
const cache = ".cache/415";
const manifest = cache + "/source-objects.txt";
const provenance = measurementSource({
  inputPaths: [
    ...SIMULATION_INPUT_PATHS,
    ...SESSION_PRESET_INPUT_PATHS,
    "packages/session/src",
    path,
    "packages/batch/experiments/measurement-source.mjs",
    "packages/batch/records/measure-squad-matchups.json",
    "packages/batch/records/measure-job-tier-matchups.json",
  ],
  manifest,
});
const pilot = process.argv[2] === "pilot";
assert(pilot || process.argv.length === 2);
const source = pilot
  ? undefined
  : {
      kind: "experiment",
      ...provenance.sourceObjects(),
      rules: RULES_VERSION,
      runtime: process.version,
    };
const presetText = readFileSync(cache + "/preset.json", "utf8");
const setup = JSON.parse(presetText);
assert.equal(setup.nest_composition, true);
assert.equal(setup.abilities.length, 0);
const bots = ["goddess_all", "apprentice_all"];
const groups = pilot
  ? [[1], [101]]
  : [
      [1, 2, 3, 4, 5],
      [101, 102, 103, 104, 105],
    ];
const sha = (str) => createHash("sha256").update(str).digest("hex");
const median = (v) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];
const sum = (v) => v.reduce((a, b) => a + b, 0);
const persons = (name, aware) => {
  const seed = botSeed(1, name);
  if (!aware || name === "skilled_human") return createRunBot(name, setup, seed);
  const params = name === "goddess_all" ? DEFAULT_GODDESS : APPRENTICE_GODDESS;
  return withGoddesses(
    null,
    goddessSeeds(seed, setup.squad_jobs.length).map((own, i) => ({
      squad: i + 1,
      bot: createGoddess(own, { ...params, squad: i + 1, compositionJudgment: true }),
    })),
  );
};
// The old fields and all public combat observations remain untouched. This
// projection is only handed to the isolated comparison bot, never to core/UI.
const mask = (v) => ({
  ...v,
  nests: v.nests.map((n) => {
    const copy = { ...n };
    delete copy.composition;
    return copy;
  }),
  markers: v.markers.map((m) => {
    const copy = { ...m };
    delete copy.kind_counts;
    delete copy.weight;
    return copy;
  }),
});

function run(seed, name, condition) {
  const sim = newSim({ seed, setup });
  const bot = persons(name, condition !== "old");
  bot.useTerrain?.(sim.terrainView());
  const buffer = createViewBuffer();
  const dispatch = { group: 0, strong: 0, fast: 0 };
  const down = new Map();
  let recoveries = 0;
  const moves = [];
  while (!sim.over()) {
    const view = sim.viewInto(buffer);
    for (const a of view.adventurers) {
      if (down.get(a.id) === true && !a.downed) recoveries++;
      down.set(a.id, a.downed);
    }
    const commands = bot.act(condition === "masked" ? mask(view) : view);
    for (const c of commands) {
      if (c.type === CommandType.Run && c.point) {
        const nest = view.nests.find(
          (n) => n.composition && n.pos.x === c.point.x && n.pos.y === c.point.y,
        );
        if (nest) {
          dispatch[nest.composition.profile]++;
          moves.push({
            tick: view.tick,
            squad: c.squad,
            nest: nest.id,
            profile: nest.composition.profile,
          });
        }
      }
    }
    assert(view.nests.every((n) => n.composition !== undefined));
    assert(view.markers.every((m) => m.kind_counts !== undefined && m.weight !== undefined));
    sim.step(commands);
  }
  const r = sim.result(),
    rec = r.record;
  const row = {
    bot: name,
    condition,
    seed,
    hash: r.hash,
    command_sha: sha(JSON.stringify(sim.inputs())),
    score: r.score,
    end_tick: r.end_tick,
    depth: r.depth,
    nests: r.nests_destroyed,
    apex: r.apex_kills,
    kills: r.kills,
    arrivals: rec.arrivals,
    downs: rec.downs,
    recoveries,
    guild_hp: sim.view().guild_durability,
    tp_income_centi: rec.loot_time_centi + rec.loot_kills_centi,
    tp_spent_centi: sum(rec.loot_spent.map((s) => s.loot_centi)),
    accepted: rec.commands_accepted,
    rejected: rec.rejected.length,
    cap_rejected: rec.rejected.filter((x) => x.reason === "command_cap").length,
    dispatch,
    moves,
  };
  assert.equal(rec.commands_accepted + rec.rejected.length, sim.inputs().length);
  return row;
}

// Local fixed-position check: same two squads, same seed/waves, no purchases,
// no depth growth or nest destruction; candidate and inverse swap lanes only.
// Unlike the matched-HP #372 arena, these are the real current trial waves.
function local(seed, swapped) {
  const localSetup = {
    ...setup,
    squad_jobs: ["warrior", "mage"],
    start: [
      { squad: 1, job: "warrior" },
      { squad: 1, job: "warrior" },
      { squad: 2, job: "warrior" },
      { squad: 2, job: "mage" },
    ],
    no_boss: true,
    tuning: {
      ...setup.tuning,
      terrain_land_count: 0,
      small_nest_radius: 2000,
      small_nest_hp: 1_000_000,
      nest_base_hp: 1_000_000,
      guild_durability: 1_000_000,
      spawn_per_window: 12_000,
      spawn_growth_percent: 0,
      depth_per_second: 0,
      depth_per_kill: 0,
      start_open_nests: 3,
      max_open_nests: 3,
    },
  };
  const actual = { normal: 0, strong: 0, fast: 0 };
  const table = defaultContent().enemies;
  const sim = newSim({ seed, setup: localSetup }, (_t, kind, _id, encoded) => {
    if (kind === EV_SPAWN) {
      const name = table[encoded >> 8].name;
      assert(Object.hasOwn(actual, name));
      actual[name]++;
    }
  });
  const initial = sim.view();
  const point = (profile) => {
    const n = initial.nests.find((n) => n.composition.profile === profile);
    return {
      x: Math.trunc((n.pos.x + initial.guild.x) / 2),
      y: Math.trunc((n.pos.y + initial.guild.y) / 2),
    };
  };
  const fixed = [
    { tick: 0, type: CommandType.Move, squad: 1, point: point(swapped ? "group" : "strong") },
    { tick: 0, type: CommandType.Move, squad: 2, point: point(swapped ? "strong" : "group") },
  ];
  // Layout/actual waves, not a claim that a raid is always safe.
  for (let t = 0; t < 1200 && !sim.over(); t++) sim.step(t === 0 ? fixed : []);
  const r = sim.result(),
    view = sim.view();
  assert.equal(sim.tick(), 1200);
  assert.equal(r.depth, 1);
  assert.equal(r.nests_destroyed, 0);
  assert.equal(r.record.commands_accepted, 2);
  return {
    seed,
    swapped,
    horizon: 1200,
    setup: localSetup,
    fixed,
    hash: r.hash,
    spawned: actual,
    spawn_decided: r.record.spawn_decided,
    kills: r.kills,
    arrivals: r.record.arrivals,
    downs: r.record.downs,
    guild_damage: initial.guild_durability - view.guild_durability,
    enemy_hp: sum(view.enemies.map((e) => e.hp)),
    enemy_heads: view.enemies.length,
    loot_kills_centi: r.record.loot_kills_centi,
  };
}

const rows = [];
for (const [g, seeds] of groups.entries())
  for (const seed of seeds) {
    for (const bot of bots)
      for (const condition of ["old", "aware"])
        rows.push({ group: g + 1, ...run(seed, bot, condition) });
    rows.push({ group: g + 1, ...run(seed, "skilled_human", "reference") });
  }
for (const seed of [1, 101])
  for (const bot of bots) {
    const old = rows.find((r) => r.seed === seed && r.bot === bot && r.condition === "old");
    const masked = run(seed, bot, "masked");
    const baseline = { ...old };
    delete baseline.group;
    assert.deepEqual({ ...masked, condition: "old" }, baseline);
  }
const fixed = [];
for (const seed of [1, 101]) {
  const a = local(seed, false),
    b = local(seed, true);
  assert.deepEqual(a.spawned, b.spawned);
  assert.equal(a.spawn_decided, b.spawn_decided);
  fixed.push(a, b);
}
const metrics = [
  "score",
  "end_tick",
  "depth",
  "nests",
  "apex",
  "kills",
  "arrivals",
  "downs",
  "recoveries",
  "guild_hp",
  "tp_income_centi",
  "tp_spent_centi",
  "accepted",
  "rejected",
  "cap_rejected",
];
const cases = [];
for (const [g, seeds] of groups.entries())
  for (const bot of [...bots, "skilled_human"])
    for (const condition of bot === "skilled_human" ? ["reference"] : ["old", "aware"]) {
      const set = rows.filter(
        (r) => r.group === g + 1 && r.bot === bot && r.condition === condition,
      );
      cases.push({
        name: `${bot}/${condition}/${g + 1}`,
        role: condition === "aware" ? "candidate" : "baseline",
        source: "trial",
        config: {
          setup,
          bot,
          condition,
          seeds,
          bot_seed: "base 1, identical personality + per-squad derived seed",
        },
        sample_count: set.length,
        metrics: {
          medians: Object.fromEntries(metrics.map((k) => [k, median(set.map((r) => r[k]))])),
          dispatch: Object.fromEntries(
            ["group", "strong", "fast"].map((p) => [p, sum(set.map((r) => r.dispatch[p]))]),
          ),
        },
      });
    }
const pairs = [];
for (const [g, seeds] of groups.entries())
  for (const bot of bots)
    for (const seed of seeds) {
      const a = rows.find((r) => r.seed === seed && r.bot === bot && r.condition === "old"),
        b = rows.find((r) => r.seed === seed && r.bot === bot && r.condition === "aware");
      const changedAt = Array.from(
        { length: Math.max(a.moves.length, b.moves.length) },
        (_, i) => i,
      ).find((i) => JSON.stringify(a.moves[i]) !== JSON.stringify(b.moves[i]));
      pairs.push({
        group: g + 1,
        bot,
        seed,
        old_hash: a.hash,
        new_hash: b.hash,
        old_commands: a.command_sha,
        new_commands: b.command_sha,
        delta: Object.fromEntries(metrics.map((k) => [k, b[k] - a[k]])),
        old_dispatch: a.dispatch,
        new_dispatch: b.dispatch,
        first_changed_dispatch:
          changedAt === undefined
            ? null
            : {
                old: a.moves[changedAt] ?? null,
                new: b.moves[changedAt] ?? null,
              },
      });
    }
const raw =
  rows
    .concat(fixed)
    .map((r) => JSON.stringify(r))
    .join("\n") + "\n";
console.log(
  JSON.stringify(
    {
      rows: rows.length,
      raw_sha: sha(raw),
      cases: cases.map(({ name, metrics }) => ({ name, metrics })),
      pairs: pairs.map((p) => ({
        seed: p.seed,
        bot: p.bot,
        changed: p.old_commands !== p.new_commands,
        score: p.delta.score,
      })),
      fixed: fixed.map(({ seed, swapped, kills, arrivals, downs, guild_damage, enemy_hp }) => ({
        seed,
        swapped,
        kills,
        arrivals,
        downs,
        guild_damage,
        enemy_hp,
      })),
    },
    null,
    2,
  ),
);
if (!pilot) {
  const record = {
    measurement_format: 1,
    purpose: "#415 composition judgment (trial only)",
    measured_at: new Date().toISOString(),
    sources: { trial: source },
    cases,
    pairs,
    fixed,
    raw: {
      count: rows.length + fixed.length,
      sha256: sha(raw),
      presets_sha256: sha(presetText),
      masked_equal: 4,
      paired_commands_equal: pairs.filter((p) => p.old_commands === p.new_commands).length,
      paired_commands_changed: pairs.filter((p) => p.old_commands !== p.new_commands).length,
    },
    prior_evidence: [
      "#372 same HP, blade/splash pair appropriate vs inverse 8/8; sequential arrivals all ~10.9s",
      "#390 localized job-tier differences; not exact present full-run gains",
    ],
    reproduction: [
      "docker compose run --rm node npm run typecheck",
      provenance.hostCommand,
      'docker compose run --rm node node --input-type=module -e \'import {resolveSetupPreset} from "@g-iolite/session"; console.log(JSON.stringify(resolveSetupPreset("nest_composition_trial")))\' > ' +
        cache +
        "/preset.json",
      "docker compose run --rm node node " + path,
    ],
    limitations: [
      "New apprentice policy here is an isolated comparison, not a new product kind. Only composition_goddess is the trial session's new explicit kind.",
      "Mask uses copies of only the two public arrays; same old/aware parameters and seeds. Full-run differences include timing/loot/pressure feedback.",
      "Fixed local swap holds the real wave seed/total and phase, no growth/purchases; not matched HP between lanes. #372/#390 are older matched local evidence, not a new measurement of their arena.",
      "Actual future phase/HP not inferred. No final superiority/tuning claim.",
    ],
    playtest: { status: "not_run" },
  };
  mkdirSync(cache, { recursive: true });
  writeFileSync(cache + "/runs.jsonl", raw);
  writeFileSync(
    "packages/batch/records/measure-composition-judgment.json",
    JSON.stringify(record, null, 2) + "\n",
  );
}
