// #488: isolated allocation of nest-derived TP, no product rules changed.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import process from "node:process";
import console from "node:console";
import {
  RULES_VERSION,
  TICKS_PER_SECOND,
  RUN_TICKS,
  defaultContent,
  resolveTuning,
  within,
} from "@g-iolite/core";
import { resolveSetupPreset } from "@g-iolite/session";
import { botSeed, botSeedStr, play } from "../dist/index.js";
import {
  measurementSource,
  SIMULATION_INPUT_PATHS,
  SESSION_PRESET_INPUT_PATHS,
} from "./measurement-source.mjs";

const cache = ".cache/488";
const path = "packages/batch/experiments/reward-tradeoff.mjs";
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
const source = provenance.sourceObjects();
const setup = resolveSetupPreset("jobs_gold");
const t = resolveTuning(setup.tuning).tuning;
assert.equal(t.nest_loot_bonus, 65);
assert.equal(t.start_loot, 600);
assert.equal(t.loot_per_tick, 0);
assert(!setup.ability_tp_trial && !setup.ultimate_jobs && setup.abilities.length === 0);
const minute = 60 * TICKS_PER_SECOND;
const roles = ["gather_mix", "skilled_human", "skilled_delayed", "apprentice_all"];
const groups = [
  [1, 2, 3, 4, 5],
  [101, 102, 103, 104, 105],
];
const oldBonus = 65,
  newBonus = 33;
const setupFor = (bonus) => ({ ...setup, tuning: { ...setup.tuning, nest_loot_bonus: bonus } });
const sha = (value) => createHash("sha256").update(value).digest("hex");
const json = JSON.stringify;
const sum = (values) => values.reduce((a, b) => a + b, 0);
const read = (file) => readFileSync(file, "utf8");
const write = (file, data) => writeFileSync(file, json(data) + "\n");
const simPath = "packages/core/dist/sim.js",
  original = read(simPath);
const EV_EXPERIMENT_KILL = 120,
  EV_EXPERIMENT_NEST = 121,
  EV_EXPERIMENT_SPEND = 122;
function once(text, from, to) {
  assert.equal(text.split(from).length, 2, "compiled anchor changed: " + from);
  return text.replace(from, to);
}
async function overlay(dir, direct) {
  const pkg = (name) => join(dir, "node_modules/@g-iolite", name);
  for (const name of ["core", "bots"]) {
    mkdirSync(pkg(name), { recursive: true });
    cpSync("packages/" + name + "/dist", join(pkg(name), "dist"), { recursive: true });
    cpSync("packages/" + name + "/package.json", join(pkg(name), "package.json"));
  }
  let text = read(join(pkg("core"), "dist/sim.js"));
  assert.equal(text, original);
  // Base/bonus split uses the same ordinary-kind, weight and truncation as the
  // core, including zero reward escorts. Extra events do not enter the hash.
  text = once(
    text,
    "this.loot += gain;",
    "const baseRaw=e.tier>0?0:d.role===Role.Normal?killLoot(e.kind,e.stage,0,this.tuning):0;" +
      "const base=Math.trunc(baseRaw*w/1000);" +
      "this.eventSink?.(this.tickNum,120,base,e.tier>0?0:gain-base,e.tier>0?gain:0);" +
      "this.loot += gain;",
  );
  text = once(
    text,
    "this.destroyed++;",
    "this.destroyed++; const beforeLoot=this.loot; this.loot+=" +
      direct * 100 +
      ";" +
      "this.eventSink?.(this.tickNum,121," +
      direct * 100 +
      ",beforeLoot,this.loot);",
  );
  text = once(
    text,
    "sp.loot_centi += cost;",
    "sp.loot_centi += cost; this.eventSink?.(this.tickNum,122,cost,0,0);",
  );
  writeFileSync(join(pkg("core"), "dist/sim.js"), text);
  return {
    core: await import(pathToFileURL(join(pkg("core"), "dist/index.js")).href),
    bots: await import(pathToFileURL(join(pkg("bots"), "dist/index.js")).href),
    overlay_sha256: sha(text),
  };
}

function observe(o, spec, role, seed) {
  const cfg = setupFor(spec.bonus);
  const actualBot = role === "skilled_delayed" ? "skilled_human" : role;
  const bot = o.bots.createRunBot(actualBot, cfg, botSeed(1, actualBot));
  let ordinary = 0,
    bonus = 0,
    apex = 0,
    direct = 0,
    spent = 0,
    purchases = 0,
    redirected = 0,
    submitted = 0;
  let first = null,
    firstAfter = null,
    firstSpend = null,
    nextNest = null;
  const snapshots = [];
  const sim = o.core.newSim({ seed, setup: cfg }, (tick, k, a, b, c) => {
    if (k === EV_EXPERIMENT_KILL) {
      ordinary += a;
      bonus += b;
      apex += c;
    } else if (k === EV_EXPERIMENT_NEST) {
      direct += a;
      if (first === null)
        first = { tick, before_centi: b, after_centi: c, spent_centi: spent, purchases };
      else if (nextNest === null) nextNest = tick;
    } else if (k === EV_EXPERIMENT_SPEND) {
      spent += a;
      purchases++;
      if (first !== null && firstSpend === null) firstSpend = { tick, cost_centi: a };
    }
  });
  bot.useTerrain?.(sim.terrainView());
  const buffer = o.core.createViewBuffer();
  let v = sim.viewInto(buffer);
  function snapshot() {
    const local = v.enemies.filter(
      (e) => e.owner === undefined && ["normal", "strong", "fast", "ranged"].includes(e.kind),
    );
    return {
      tick: v.tick,
      hp: v.guild_durability,
      loot_centi: sim.loot,
      spent_centi: spent,
      purchases,
      ordinary_centi: ordinary,
      bonus_centi: bonus,
      apex_centi: apex,
      direct_centi: direct,
      time_centi: sim.rec.loot_time_centi,
      nests: v.nests_destroyed,
      depth: v.depth,
      spawn: sim.rec.spawned,
      decided: sim.rec.spawn_decided,
      enemies: local.length,
      near: local.filter((e) => within(e.pos, v.guild, 600)).length,
      near_hp: sum(local.filter((e) => within(e.pos, v.guild, 600)).map((e) => e.hp)),
      arrivals: sim.rec.arrivals,
      downs: sim.rec.downs,
      commands: sim.rec.commands_accepted,
    };
  }
  while (!sim.over()) {
    if ([minute, 3 * minute, 5 * minute, 7 * minute, 10 * minute].includes(v.tick))
      snapshots.push(snapshot());
    if (first !== null && firstAfter === null && v.tick === first.tick + minute + 1)
      firstAfter = snapshot();
    let commands = bot.act(v);
    // Same skilled policy/seed and cap, but delay actual outward movement by
    // redirecting submitted orders to home. No suppression of commands or buys.
    // Bot's internal target and actual experience differ: this is a diagnostic,
    // not a perfectly matched counterfactual or a proposed real player policy.
    if (role === "skilled_delayed" && v.tick < 3 * minute) {
      commands = commands.map((c) => {
        if ((c.type === "move" || c.type === "run") && c.point && !within(c.point, v.guild, 0)) {
          redirected++;
          return { ...c, point: { ...v.guild } };
        }
        return c;
      });
    }
    submitted += commands.length;
    sim.step(commands);
    v = sim.viewInto(buffer);
  }
  const r = sim.result(),
    rec = r.record;
  const end = snapshot();
  if (r.won && r.end_tick === RUN_TICKS) snapshots.push(end);
  assert.equal(ordinary + bonus + apex, rec.loot_kills_centi);
  assert.equal(spent, sum(rec.loot_spent.map((x) => x.loot_centi)));
  assert.equal(purchases, sum(rec.loot_spent.map((x) => x.count)));
  assert.equal(
    rec.loot_start_centi + rec.loot_time_centi + ordinary + bonus + apex + direct - spent,
    sim.loot,
  );
  assert.equal(direct, 100 * spec.direct * r.nests_destroyed);
  assert.equal(first?.tick ?? null, rec.nests_destroyed[0]?.tick ?? null);
  assert.equal(nextNest, rec.nests_destroyed[1]?.tick ?? null);
  return {
    seed,
    role,
    spec: spec.name,
    bot_seed: botSeedStr(1, actualBot),
    result: r,
    receipts: {
      start_centi: rec.loot_start_centi,
      time_centi: rec.loot_time_centi,
      ordinary_centi: ordinary,
      bonus_centi: bonus,
      apex_centi: apex,
      direct_centi: direct,
      gross_centi: ordinary + bonus + apex + direct + rec.loot_time_centi,
      spent_centi: spent,
      purchases,
      remaining_centi: sim.loot,
    },
    first,
    firstAfter,
    firstSpend,
    nextNest,
    snapshots,
    end,
    submitted,
    redirected,
  };
}

// Deliberate identical-state nest credit + controlled enemy kills at stage 3,
// before and after one credit. No time income, movement or combat policy.
// Exercise actual credit/kill methods of each isolated copy: synthetic fixture,
// not an additional full-run observation. Checks growth state independently.
function fixed(o, spec) {
  const cfg = setupFor(spec.bonus);
  const sim = o.core.newSim({ seed: 42, setup: cfg });
  const normal = defaultContent().enemies.findIndex((e) => e.name === "normal");
  assert(normal >= 0);
  function kill() {
    const previous = sim.loot;
    const enemy = sim.addEnemy(normal, 3, sim.view().guild, 1000);
    sim.kill(sim.enemies[enemy]);
    return sim.loot - previous;
  }
  const beforeKill = kill(),
    before = sim.loot;
  sim.credit(1);
  const instant = sim.loot - before;
  const afterKill = kill();
  assert.equal(instant, spec.direct * 100);
  assert.equal(afterKill, (beforeKill * (100 + spec.bonus)) / 100);
  return {
    before_kill: beforeKill,
    instant,
    after_kill: afterKill,
    depth: sim.depth,
    depth_gauge: sim.gauge,
    count_esc: sim.countEsc,
    window: sim.windowLen,
    strong: sim.strongPct,
    escalation: sim.rec.nests_destroyed[0].escalation,
  };
}
const median = (items) => {
  if (!items.length) return null;
  const a = [...items].sort((x, y) => x - y),
    i = Math.floor(a.length / 2);
  return a.length % 2 ? a[i] : (a[i - 1] + a[i]) / 2;
};
const measures = (values) => [
  values.length,
  median(values),
  values.length ? Math.min(...values) : null,
  values.length ? Math.max(...values) : null,
];
const endFields = {
  score: (r) => r.result.score,
  won: (r) => Number(r.result.won),
  end: (r) => r.result.end_tick,
  nests: (r) => r.result.nests_destroyed,
  apex: (r) => r.result.apex_kills,
  depth: (r) => r.result.depth,
  gross: (r) => r.receipts.gross_centi,
  ordinary: (r) => r.receipts.ordinary_centi,
  bonus: (r) => r.receipts.bonus_centi,
  direct: (r) => r.receipts.direct_centi,
  apex_tp: (r) => r.receipts.apex_centi,
  time: (r) => r.receipts.time_centi,
  left: (r) => r.receipts.remaining_centi,
  spent: (r) => r.receipts.spent_centi,
  purchases: (r) => r.receipts.purchases,
  deploy_spent: (r) => r.result.record.loot_spent.find((x) => x.node === "deploy")?.loot_centi ?? 0,
  upgrade_spent: (r) =>
    r.result.record.loot_spent.find((x) => x.node === "upgrade")?.loot_centi ?? 0,
  recruit_spent: (r) =>
    r.result.record.loot_spent.find((x) => x.node === "recruit")?.loot_centi ?? 0,
  revive_spent: (r) => r.result.record.loot_spent.find((x) => x.node === "revive")?.loot_centi ?? 0,
  commands: (r) => r.result.record.commands_accepted,
  submitted: (r) => r.submitted,
  redirected: (r) => r.redirected,
  first_nest: (r) => r.first?.tick ?? null,
  first_instant: (r) => (r.first ? r.first.after_centi - r.first.before_centi : null),
  first_after_loot: (r) => r.first?.after_centi ?? null,
  first_to_spend: (r) => (r.firstSpend ? r.firstSpend.tick - r.first.tick : null),
  first_to_next: (r) => (r.nextNest === null ? null : r.nextNest - r.first.tick),
  hp: (r) => r.end.hp,
  arrivals: (r) => r.end.arrivals,
  downs: (r) => r.end.downs,
};
const fields = (rows, funcs) =>
  Object.fromEntries(
    Object.entries(funcs).map(([key, fn]) => [
      key,
      measures(rows.map(fn).filter((x) => x !== null)),
    ]),
  );
const paired = (a, b, funcs) =>
  Object.fromEntries(
    Object.entries(funcs).map(([key, fn]) => {
      const values = a
        .map((x, i) => [fn(x), fn(b[i])])
        .filter(([x, y]) => x !== null && y !== null)
        .map(([x, y]) => y - x);
      return [
        key,
        [
          ...measures(values),
          values.filter((x) => x > 0).length,
          values.filter((x) => x < 0).length,
        ],
      ];
    }),
  );
const sampleFields = {
  hp: (r) => r.hp,
  loot: (r) => r.loot_centi,
  spent: (r) => r.spent_centi,
  purchases: (r) => r.purchases,
  nests: (r) => r.nests,
  depth: (r) => r.depth,
  spawn: (r) => r.spawn,
  decided: (r) => r.decided,
  near: (r) => r.near,
  near_hp: (r) => r.near_hp,
  arrivals: (r) => r.arrivals,
  downs: (r) => r.downs,
  commands: (r) => r.commands,
};
function samplePairs(a, b, select) {
  const pairs = a.map((x, i) => [select(x), select(b[i])]).filter(([x, y]) => x && y);
  return {
    n: pairs.length,
    delta: paired(
      pairs.map((p) => p[0]),
      pairs.map((p) => p[1]),
      sampleFields,
    ),
  };
}
const pilot = process.argv[2] === "pilot";
assert(pilot || process.argv.length === 2);
mkdirSync(cache, { recursive: true });
const dir = mkdtempSync(join(process.cwd(), cache, "overlay-"));
try {
  const o = await overlay(join(dir, "base"), 0);
  const base = { name: "base", direct: 0, bonus: oldBonus };
  const run = (o, spec, group) =>
    roles.flatMap((role) => group.map((seed) => observe(o, spec, role, seed)));
  const calibration = run(o, base, groups[0]);
  const nestCount = sum(calibration.map((r) => r.result.nests_destroyed));
  assert(nestCount > 0);
  const oldIncrement = sum(calibration.map((r) => r.receipts.bonus_centi));
  // Rounded whole TP, weighted by destroyed nests; approximate removed 32/65
  // of the *observed* delayed reward on the old trajectory, no candidate runs
  // enter this calibration, no score fit. Exact realized budgets can diverge.
  const direct = Math.round((oldIncrement * (oldBonus - newBonus)) / (oldBonus * nestCount * 100));
  assert(direct > 0);
  console.log("calibration", json({ nestCount, oldIncrement, direct }));
  if (pilot) {
    write(cache + "/pilot.json", { source, calibration, nestCount, oldIncrement, direct });
  } else {
    const control = run(o, base, groups[1]);
    for (const group of groups)
      for (const role of roles.filter((x) => x !== "skilled_delayed")) {
        const seed = group[0],
          r = [...calibration, ...control].find((x) => x.role === role && x.seed === seed);
        assert.deepEqual(r.result, play(role, setup, seed, botSeed(1, role)).run.result);
      }
    const p = await overlay(join(dir, "direct"), direct);
    const specs = [
      base,
      { name: "direct_only", direct, bonus: oldBonus },
      { name: "redistribute", direct, bonus: newBonus },
    ];
    const fixedRows = specs.map((s) => fixed(s === base ? o : p, s));
    for (const x of fixedRows)
      for (const k of ["depth", "depth_gauge", "count_esc", "window", "strong", "escalation"])
        assert.equal(x[k], fixedRows[0][k]);
    const rows = [...calibration, ...control];
    for (const s of specs.slice(1)) for (const g of groups) rows.push(...run(p, s, g));
    assert.equal(rows.length, 120);
    const result = {
      source: {
        ...source,
        rules: RULES_VERSION,
        node: process.version,
        original_sha256: sha(original),
        overlays: { base: o.overlay_sha256, direct: p.overlay_sha256 },
      },
      setup,
      config: {
        specs,
        groups,
        roles,
        bot_seed_base: 1,
        delay_until_tick: 3 * minute,
        calibration: { nestCount, oldIncrement, direct },
      },
      units: "TP columns are centi-TP, timing in ticks, deltas candidate minus reference",
      stat_columns: ["n", "p50", "min", "max"],
      delta_columns: ["n", "p50", "min", "max", "up", "down"],
      fixed: fixedRows,
      controls: 6,
      rows_sha256: sha(json(rows)),
      groups: [],
      reproduction: {
        host: provenance.hostCommand,
        commands: [
          "docker compose run --rm node npm ci",
          "docker compose run --rm node npx tsc -b packages/batch packages/session",
          "docker compose run --rm node node " + path,
        ],
        checkout: source.commit,
        raw: cache + "/rows.json",
      },
    };
    for (const g of groups) {
      const group = { seeds: g, roles: {}, attack_vs_delay: {} };
      const choose = (role, spec) =>
        rows
          .filter((r) => r.role === role && r.spec === spec && g.includes(r.seed))
          .sort((a, b) => a.seed - b.seed);
      for (const role of roles) {
        const a = choose(role, "base"),
          report = { base: fields(a, endFields), comparisons: {} };
        for (const s of specs.slice(1)) {
          const b = choose(role, s.name);
          report.comparisons[s.name] = {
            end: fields(b, endFields),
            delta: paired(a, b, endFields),
            common_times: Object.fromEntries(
              [1, 3, 5, 7, 10, 15].map((m) => [
                m,
                samplePairs(a, b, (r) => r.snapshots.find((x) => x.tick === m * minute)),
              ]),
            ),
            first_plus_minute: samplePairs(a, b, (r) => r.firstAfter),
          };
        }
        group.roles[role] = report;
      }
      for (const s of specs) {
        const a = choose("skilled_delayed", s.name),
          b = choose("skilled_human", s.name);
        group.attack_vs_delay[s.name] = {
          delta: paired(a, b, endFields),
          sooner: b.filter(
            (x, i) => x.first !== null && (a[i].first === null || x.first.tick < a[i].first.tick),
          ).length,
          common_times: Object.fromEntries(
            [3, 5, 7, 10, 15].map((m) => [
              m,
              samplePairs(a, b, (r) => r.snapshots.find((x) => x.tick === m * minute)),
            ]),
          ),
        };
      }
      result.groups.push(group);
    }
    write(cache + "/rows.json", rows);
    write(cache + "/measurement.json", result);
    console.log("rows", rows.length, "sha", result.rows_sha256);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
  assert.equal(read(simPath), original);
}
