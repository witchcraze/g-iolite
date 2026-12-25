// #514: one existing tuning value, same production core and existing HP ledger.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import console from "node:console";
import { CommandType, NodeName, EV_REVIVE, resolveTuning } from "@g-iolite/core";
import { makeFlowProbe, observeRunFlow, FLOW_COLUMNS, pairDelta } from "./combat-flow.mjs";
import { sha } from "./carry-comparison.mjs";
import { measurementSource, SIMULATION_INPUT_PATHS } from "./measurement-source.mjs";

const priorPath = "packages/batch/records/measure-overflow-pressure.json";
const oldPath = "packages/batch/records/measure-combat-flow.json";
const prior = JSON.parse(readFileSync(priorPath, "utf8")),
  old = JSON.parse(readFileSync(oldPath, "utf8"));
const modes = [50, 45],
  dir = ".cache/514";
const provenance = measurementSource({
  inputPaths: [
    ...SIMULATION_INPUT_PATHS,
    priorPath,
    oldPath,
    ...[
      "upgrade-growth",
      "combat-flow",
      "squad-matchups",
      "carry-comparison",
      "base-pressure",
      "measurement-source",
    ].map((n) => "packages/batch/experiments/" + n + ".mjs"),
  ],
  manifest: dir + "/source.txt",
});
const source = provenance.sourceObjects();
const setupWith = (setup, growth) =>
  growth === 50 ? setup : { ...setup, tuning: { ...setup.tuning, upgrade_growth_percent: growth } };

function fixed(core) {
  const samples = [],
    techniques = [],
    healing = [];
  const command = (sim, node, squad = 1) => {
    const old = sim.rec.commands_accepted;
    sim.command(0, { tick: sim.tickNum, type: CommandType.Buy, squad, node });
    assert.equal(sim.rec.commands_accepted, old + 1);
  };
  for (const growth of modes) {
    const sim = core.newSim({ seed: 1, setup: setupWith(prior.preps[0].setup, growth) });
    // Synthetic fixture has sufficient TP; real command validation and quote,
    // but no wave/attack progression to confound the stage comparison.
    sim.loot = 10 ** 9;
    sim.tickNum = 600;
    const a = sim.advs[0],
      base = { hp: a.maxHP, attack: a.attack };
    command(sim, NodeName.Recruit);
    const d = sim.advs[1];
    a.hp = a.maxHP - 7;
    d.downed = true;
    d.hp = 0;
    d.reviveAt = 10000;
    const progress = [],
      prices = [];
    const snapshot = () => ({
      stage: a.stage,
      hp: a.maxHP,
      attack: a.attack,
      missing: a.maxHP - a.hp,
      downHp: d.hp,
      downMax: d.maxHP,
    });
    progress.push(snapshot());
    for (let i = 0; i < 4; i++) {
      const price = sim.upgradeCost(1),
        before = sim.loot;
      command(sim, NodeName.Upgrade);
      assert.equal(before - sim.loot, price * 100);
      assert.equal(a.maxHP - a.hp, 7);
      assert.equal(d.hp, 0);
      assert.equal(d.maxHP, a.maxHP);
      assert.equal(d.attack, a.attack);
      prices.push(price);
      progress.push(snapshot());
    }
    command(sim, NodeName.Recruit);
    const recruit = sim.advs.at(-1);
    assert.equal(recruit.stage, a.stage);
    assert.equal(recruit.maxHP, a.maxHP);
    assert.equal(recruit.hp, a.maxHP);
    assert.equal(recruit.attack, a.attack);
    d.pos = { x: sim.guild.x + 100, y: sim.guild.y };
    const fallenPos = { ...d.pos };
    command(sim, NodeName.Revive);
    assert.equal(d.hp, d.maxHP);
    assert.equal(d.stage, a.stage);
    assert.deepEqual(d.pos, fallenPos);
    recruit.downed = true;
    recruit.hp = 0;
    recruit.pos = { x: sim.guild.x + 100, y: sim.guild.y };
    recruit.reviveAt = sim.tickNum;
    sim.revive();
    assert.equal(recruit.hp, recruit.maxHP);
    assert.equal(recruit.stage, a.stage);
    assert.deepEqual(recruit.pos, sim.guild);
    samples.push({
      growth,
      base,
      progress,
      prices,
      recruitStage: recruit.stage,
      recruitHp: recruit.hp,
      paidReviveHp: d.hp,
      naturalReviveHp: recruit.hp,
    });
    // Non-saturated vs capped skill fixed using the actual Bowmaster/MP rows,
    // same setup except deliberate fixture job/target and chosen MP level.
    for (const stage of [0, 4])
      for (const mp of [0, 1])
        for (const hp of [7, 1_000_000]) {
          const g = prior.preps[1].setup;
          const setup = setupWith(
            {
              ...g,
              squad_jobs: ["bowmaster", "paladin", "archmage", "saint"],
              start: [{ squad: 1, job: "bowmaster" }],
              ...(mp ? { ultimate_levels: { bowmaster: mp } } : {}),
            },
            growth,
          );
          const u = core.newSim({ seed: 1, setup });
          u.loot = 10 ** 9;
          u.tickNum = 600;
          for (let i = 0; i < stage; i++) command(u, NodeName.Upgrade);
          for (const n of u.nests) n.pos = { x: u.guild.x + 4000, y: u.guild.y };
          const id = u.fixtureEnemy(u.guild, hp, 0),
            e = u.enemies.find((v) => v.id === id);
          const v = u.view();
          const q = v.squads[0].ultimate;
          assert(q.ready);
          assert.equal(q.target_count, 1);
          const attack = u.advs[0].attack;
          const predicted = Math.min(hp, Math.trunc((attack * (800 + 80 * mp)) / 100));
          assert.equal(q.effective_total, predicted);
          u.command(0, { tick: u.tickNum, type: CommandType.Ultimate, squad: 1 });
          assert.equal(hp - e.hp, predicted);
          assert.equal(u.rec.ultimates.at(-1).effective_total, predicted);
          techniques.push({
            growth,
            stage,
            mp,
            hp,
            attack,
            effective: predicted,
            range: v.adventurers[0].range,
            interval: v.adventurers[0].interval,
          });
        }
    // Fixed capped saint recovery remains missing-HP-limited, not an
    // automatic benefit of lower maxHP or higher raw technique power.
    const g = prior.preps[1].setup;
    const h = core.newSim({
      seed: 1,
      setup: setupWith(
        {
          ...g,
          squad_jobs: ["saint", "paladin", "bowmaster", "archmage"],
          start: [{ squad: 1, job: "saint" }],
          ultimate_levels: { saint: 1 },
        },
        growth,
      ),
    });
    h.loot = 10 ** 9;
    h.tickNum = 600;
    for (let i = 0; i < 4; i++) command(h, NodeName.Upgrade);
    const target = h.advs[0];
    target.hp = target.maxHP - 9;
    assert.equal(h.view().squads[0].ultimate.effective_total, 9);
    h.command(0, { tick: h.tickNum, type: CommandType.Ultimate, squad: 1 });
    assert.equal(target.hp, target.maxHP);
    assert.equal(h.rec.ultimates.at(-1).effective_total, 9);
    healing.push({ growth, missing: 9, effective: 9 });
  }
  for (const x of techniques.filter((t) => t.growth === 50)) {
    const y = techniques.find(
      (t) => t.growth === 45 && t.stage === x.stage && t.mp === x.mp && t.hp === x.hp,
    );
    assert.equal(x.range, y.range);
    assert.equal(x.interval, y.interval);
  }
  assert.deepEqual(samples[0].base, samples[1].base);
  assert.deepEqual(samples[0].prices, samples[1].prices);
  assert.deepEqual(samples[0].progress[0], samples[1].progress[0]);
  assert(samples[1].progress.at(-1).hp < samples[0].progress.at(-1).hp);
  assert(samples[1].progress.at(-1).attack < samples[0].progress.at(-1).attack);
  for (const t of techniques.filter((t) => t.hp === 7)) assert.equal(t.effective, 7);
  for (const growth of modes)
    for (const stage of [0, 4]) {
      const x = techniques.filter(
        (t) => t.growth === growth && t.stage === stage && t.hp === 1_000_000,
      );
      assert(x[1].effective > x[0].effective);
    }
  return { samples, techniques, healing };
}
function observer() {
  const d = {
    carryRest: 0,
    carryCap: 0,
    apexNormalRemoved: 0,
    apexBurstRemoved: 0,
    apexes: [],
    maxStage: 1,
    endStage: [],
    naturalRevives: 0,
    paidRevives: 0,
    downs: 0,
    spending: [],
    grossTP: 0,
    firstOverflowSample: null,
    overflowTicks: 0,
  };
  return {
    d,
    observer: {
      event(_tick, kind, a, b, c) {
        if (kind === 103) {
          d.carryRest += b;
          d.carryCap += c;
        }
        if (kind === 107 && b) d.apexNormalRemoved += a;
        if (kind === 108 && c) d.apexBurstRemoved += b;
        if (kind === EV_REVIVE) {
          if (b === 1) d.paidRevives++;
          else d.naturalRevives++;
        }
      },
      view(v) {
        if (v.depth_stopped) {
          d.firstOverflowSample ??= v.tick;
          d.overflowTicks++;
        }
        d.endStage = v.squads.map((_, i) =>
          Math.max(0, ...v.adventurers.filter((a) => a.squad === i + 1).map((a) => a.stage)),
        );
        d.maxStage = Math.max(d.maxStage, ...d.endStage);
      },
      finish(r) {
        d.apexes = r.record.apexes;
        d.downs = r.record.downs;
        d.spending = r.record.loot_spent;
        d.grossTP = r.record.loot_kills_centi + r.record.loot_time_centi;
      },
    },
  };
}
function compare(probe, fixture) {
  const rows = [],
    comparisons = [],
    earlyDelayed = [],
    matches = [];
  for (const p of prior.preps) {
    const t = resolveTuning(p.setup.tuning).tuning;
    assert.equal(t.upgrade_growth_percent, 50);
    const candidate = resolveTuning(setupWith(p.setup, 45).tuning);
    assert.deepEqual(candidate.errors, []);
    assert.deepEqual(candidate.tuning, { ...t, upgrade_growth_percent: 45 });
    assert(
      !p.setup.guild_attack_trial && !p.setup.front_renewal_trial && !p.setup.nest_reward_trial,
    );
    for (const growth of modes)
      for (const role of prior.roles)
        for (const group of prior.groups)
          for (const seed of [group, group + 1, group + 2]) {
            const { d, observer: hooks } = observer();
            const r = observeRunFlow(
              probe.core,
              setupWith(p.setup, growth),
              role,
              seed,
              true,
              false,
              hooks,
            );
            for (const w of r.windows)
              assert.deepEqual(
                [w.enemyHpResidual, w.enemyCountResidual, w.allyHpResidual, w.guildResidual],
                [0, 0, 0, 0],
              );
            const totals = Object.fromEntries(
              FLOW_COLUMNS.map((k) => [k, r.windows.reduce((n, w) => n + w.flow[k], 0)]),
            );
            const end = r.windows.at(-1).end;
            if (growth === 50) {
              const base = prior.paired_rows.find(
                (a) => a[0] === p.id && a[1] === role && a[2] === seed,
              );
              const actual = {
                ...r.result,
                ...totals,
                enemyHp: end.enemyHp,
                guildHp: end.guildHp,
                firstOverflowSample: d.firstOverflowSample,
                overflowTicks: d.overflowTicks,
                apexes: d.apexes.map((a) => [
                  a.tier,
                  a.kind,
                  a.forecast_tick,
                  a.appear_tick,
                  a.kill_tick,
                ]),
              };
              for (const [k, v] of Object.entries(actual)) {
                const i = prior.pair_columns.indexOf(k);
                if (i >= 0)
                  assert.deepEqual(v, base[3][i], p.id + " " + role + " " + seed + " " + k);
              }
              matches.push({ prep: p.id, role, seed });
            }
            rows.push({
              prep: p.id,
              growth,
              group,
              ...r,
              d,
              totals,
              enemyHp: end.enemyHp,
              guildHp: end.guildHp,
            });
          }
    const select = (growth, role, group) =>
      rows.filter(
        (r) => r.prep === p.id && r.growth === growth && r.role === role && r.group === group,
      );
    for (const group of prior.groups) {
      for (const role of prior.roles)
        comparisons.push({
          prep: p.id,
          role,
          group,
          ...pairDelta(select(45, role, group), select(50, role, group)),
        });
      for (const growth of modes)
        earlyDelayed.push({
          prep: p.id,
          group,
          growth,
          ...pairDelta(select(growth, "early", group), select(growth, "delayed", group)),
        });
    }
  }
  const fields = [
    "generated",
    "normalRemoved",
    "carryRest",
    "burstGenerated",
    "burstRemoved",
    "techniqueRemoved",
    "techniqueLethal",
    "techniqueHits",
    "nestRemoved",
    "spawnCount",
    "spawnHp",
    "apexDelta",
    "allyDamage",
    "healRequested",
    "heal",
    "techniqueHeal",
    "recruitHp",
    "upgradeHp",
    "reviveHp",
    "guildArrivals",
    "guildDrain",
    "guildPersistent",
    "contacts",
  ].filter((k) => FLOW_COLUMNS.includes(k));
  const record = {
    source,
    rules: probe.core.RULES_VERSION,
    node: process.version,
    compiled: { raw: probe.raw, overlay: probe.overlay },
    priorSource: prior.source.commit,
    priorRows: prior.rows_sha256,
    reproduction: {
      host: provenance.hostCommand,
      commands: [
        "npm ci --engine-strict=false",
        "npx --no-install tsc -b packages/batch",
        "node packages/batch/experiments/upgrade-growth.mjs compare",
      ],
    },
    fixture,
    preps: prior.preps,
    modes,
    roles: prior.roles,
    groups: prior.groups,
    runs: rows.length,
    replayed: rows.length,
    baselineMatches: matches.length,
    residualsZero: true,
    rows_sha256: sha(JSON.stringify(rows)),
    comparisons,
    earlyDelayed,
    fields,
    rows: rows.map((r) => ({
      prep: r.prep,
      growth: r.growth,
      group: r.group,
      seed: r.seed,
      role: r.role,
      outcome: r.result,
      observed: r.d,
      flow: fields.map((k) => r.totals[k]),
      enemyHp: r.enemyHp,
      guildHp: r.guildHp,
    })),
    limitations: [
      "One tuning factor, setup/seed/strategy contract common, actual inputs may diverge. Fixed uses known synthetic available TP and target HP, not a representative run. 0 purchases is internal stage1. HP from upgrades/recruits/revives is distinct from ordinary or technique healing.",
      "Generated/removed enemy damage and unspent carry remainder are recorded; techniqueLethal is amount equal to remaining target HP, not proof of overkill. No full raw technique potential or ability-specific causal attribution in live runs; fixed technique isolates MP level/cap. Full-run totals depend on duration; paired windows include common survivors only.",
      "Normal historical preparations, no other gameplay trial. No human play or final values.",
    ],
  };
  writeFileSync(dir + "/record.json", JSON.stringify(record) + "\\n");
  console.log(
    JSON.stringify({
      runs: rows.length,
      rows_sha256: record.rows_sha256,
      baselineMatches: matches.length,
    }),
  );
}
mkdirSync(dir, { recursive: true });
const tmp = mkdtempSync(join(dir, "overlay-"));
try {
  const probe = await makeFlowProbe(tmp);
  assert.equal(probe.raw, prior.compiled.raw);
  assert.equal(probe.overlay, old.compiled.overlay);
  const fixture = fixed(probe.core);
  if (process.argv[2] === "fixed") console.log(JSON.stringify({ source, fixture }));
  else {
    assert.equal(process.argv[2], "compare");
    compare(probe, fixture);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
