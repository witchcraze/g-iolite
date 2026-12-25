// #509: isolated behavior overlay; no product source, tuning or rules changes.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import console from "node:console";
import {
  EV_ARRIVE,
  EV_SPAWN,
  EV_REVIVE,
  resolveTuning,
  EV_GUILD_HIT,
  EV_ENEMY_HIT,
  TICKS_PER_SECOND as TPS,
  within,
} from "@g-iolite/core";
import { defaultContent, enemyIndex } from "@g-iolite/core/content";
import { makeFlowProbe, observeRunFlow, FLOW_COLUMNS, pairDelta } from "./combat-flow.mjs";
import { sha } from "./carry-comparison.mjs";
import { measurementSource, SIMULATION_INPUT_PATHS } from "./measurement-source.mjs";

const priorPath = "packages/batch/records/measure-overflow-pressure.json";
const prior = JSON.parse(readFileSync(priorPath, "utf8"));
const flowPath = "packages/batch/records/measure-combat-flow.json";
const flow = JSON.parse(readFileSync(flowPath, "utf8"));
const dir = ".cache/509";
const provenance = measurementSource({
  inputPaths: [
    ...SIMULATION_INPUT_PATHS,
    priorPath,
    flowPath,
    ...[
      "walking-hikui",
      "overflow-pressure",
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
// Freeze exposure-only choice from #506's retained control records. Do not
// inspect score, deadline, damage or candidate outcome during this selection.
function selectExposure() {
  assert.deepEqual(prior.pair_key_columns, ["prep", "role", "seed", "base3", "candidate2"]);
  const col = prior.pair_columns.indexOf("apexes");
  assert(col >= 0);
  assert.deepEqual(prior.apex_columns, [
    "tier",
    "kind",
    "forecast_tick",
    "appear_tick",
    "kill_tick",
  ]);
  const appeared = (r) => r[3][col].filter((a) => a[1] === "heavy" && a[3] >= 0).length;
  const selections = [];
  for (const p of prior.preps)
    for (const role of prior.roles)
      for (const group of prior.groups) {
        const rows = prior.paired_rows
          .filter((r) => r[0] === p.id && r[1] === role && r[2] >= group && r[2] <= group + 2)
          .sort((a, b) => a[2] - b[2]);
        assert.equal(rows.length, 3);
        const first = rows.find((r) => appeared(r) > 0);
        assert(first);
        selections.push({ prep: p.id, role, group, seed: first[2], baseAppeared: appeared(first) });
      }
  assert.equal(selections.length, 12);
  return {
    baseRuns: prior.paired_rows.length,
    baseHeavyAppeared: prior.paired_rows.reduce((n, r) => n + appeared(r), 0),
    selected: selections,
  };
}

function once(s, a, b) {
  assert.equal(s.split(a).length, 2, "changed anchor: " + a);
  return s.replace(a, b);
}
function decorate(raw) {
  let s = raw;
  // A walking type has an explicit guild route, not a larger stationary patrol
  // leash. It retains all original heavy stats and identity (nest=0, tier>0).
  s = once(
    s,
    "    prefersGuild(e, t) {",
    `
    isWalkingHikui(e){return e.tier>0 && tables.enemies[e.kind].role===Role.Heavy;}
    prefersGuild(e, t) {`,
  );
  s = once(
    s,
    `return (this.setup.guildAttackTrial &&
            e.nest !== 0 &&
            e.kind === ENEMY_FAST &&`,
    `return ((this.isWalkingHikui(e) || (this.setup.guildAttackTrial &&
            e.nest !== 0 &&
            e.kind === ENEMY_FAST)) &&`,
  );
  s = once(
    s,
    "        if (d.role === Role.Heavy) {\n            const t = this.targetFor",
    `        if(this.isWalkingHikui(e)){
            const t=this.targetFor(e.pos.x,e.pos.y,d.chase,0,0,0);
            if(t>=0 && !(within(e.pos,this.guild,this.tuning.guild_reach_range)&&this.prefersGuild(e,t)) &&
                this.enemyFightInto(e,t,this.enemyRange[e.kind],speed,slot,false)){
                return;
            }
            this.routeStepInto(this.routeGuild,e.pos.x,e.pos.y,this.guild.x,this.guild.y,speed,slot);
            return;
        }
        if (d.role === Role.Heavy) {
            const t = this.targetFor`,
  );
  const oldDrain = "apexDrain(this.apexStanding,this.overflowing(),this.tuning)";
  s = once(
    s,
    `this.eventSink?.(this.tickNum,112,Math.min(Math.max(0,this.guildHP),${oldDrain}),0,0);`,
    `
            const walking=this.enemies.filter(e=>this.isWalkingHikui(e)).length;
            const actualDrain=apexDrain(this.apexStanding-walking,this.overflowing(),this.tuning);
            this.eventSink?.(this.tickNum,121,walking,this.apexStanding,Number(this.overflowing()));
            this.eventSink?.(this.tickNum,112,Math.min(Math.max(0,this.guildHP),actualDrain),0,0);`,
  );
  s = once(
    s,
    "this.guildHP -= apexDrain(this.apexStanding, this.overflowing(), this.tuning);",
    "this.guildHP -= actualDrain;",
  );
  s = once(
    s,
    "if (e.nest !== 0 && e.stride === 0) {",
    "const walking=this.isWalkingHikui(e);\n            if ((e.nest !== 0 || walking) && e.stride === 0) {",
  );
  s = once(
    s,
    "if (!this.setup.guildAttackTrial) {\n                            this.eventSink",
    "if (!this.setup.guildAttackTrial && !walking) {\n                            this.eventSink",
  );
  s = once(
    s,
    "e.guildContact = true;",
    "e.guildContact = true;\n                            if(walking) this.eventSink?.(this.tickNum,122,e.id,0,0);",
  );
  s = once(
    s,
    "const damage = e.attack * this.tuning.guild_damage_ratio;",
    "const damage = walking ? Math.trunc(apexDrain(1,this.overflowing(),this.tuning)*tables.enemies[e.kind].interval/TICKS_PER_SECOND) : e.attack * this.tuning.guild_damage_ratio;",
  );
  s = once(
    s,
    "this.event3(EV_GUILD_HIT, e.id, damage, effective);",
    "if(walking) this.eventSink?.(this.tickNum,123,e.id,damage,effective);\n                            this.event3(EV_GUILD_HIT, e.id, damage, effective);",
  );
  s = once(
    s,
    "sink(this.tickNum, EV_ENEMY_HIT, e.id, this.advs[t].id, dmg);",
    "if(this.isWalkingHikui(e)) this.eventSink?.(this.tickNum,124,e.id,dmg,Number(this.st[t].tauntR>0 && within(e.pos,this.advs[t].pos,this.st[t].tauntR)));\n                    sink(this.tickNum, EV_ENEMY_HIT, e.id, this.advs[t].id, dmg);",
  );
  return s;
}

function fixed(base, walk) {
  const setup = { ...prior.preps[0].setup, apex_kinds: ["heavy"] };
  function create(core, kinds = ["heavy"]) {
    const events = [];
    const sim = core.newSim({ seed: 1, setup: { ...setup, apex_kinds: kinds } }, (...e) =>
      events.push(e),
    );
    return { sim, events };
  }
  function spawn(sim, tier = 4, ahead = 0) {
    sim.depth = tier;
    sim.announceApex(tier, ahead);
    sim.appearApexes();
    return sim.enemies.find((e) => e.tier === tier);
  }
  // Real forecast, appearance, and kill use the original archetype record.
  const a = create(base),
    b = create(walk);
  const ea = spawn(a.sim),
    eb = spawn(b.sim);
  assert.deepEqual({ ...ea }, { ...eb });
  assert.deepEqual(a.sim.rec.apexes, b.sim.rec.apexes);
  const duration = (sim) => {
    sim.tickNum = Math.max(TPS, Math.ceil(sim.tickNum / TPS) * TPS);
    let hp = sim.guildHP;
    sim.apexPressure();
    return hp - sim.guildHP;
  };
  assert.equal(duration(a.sim), 4);
  assert.equal(duration(b.sim), 0);
  // Walking route must cross old home leash and avoid blocked cells; use actual field.
  b.sim.advs.forEach((a) => (a.downed = true));
  b.sim.buildAliveCache();
  b.sim.movesX = new Int32Array(1);
  b.sim.movesY = new Int32Array(1);
  const origin = { ...eb.home };
  let steps = 0,
    peak = 0;
  while (!within(eb.pos, b.sim.guild, b.sim.tuning.guild_reach_range) && steps < 3000) {
    b.sim.enemyStepInto(eb, 0);
    eb.pos = { x: b.sim.movesX[0], y: b.sim.movesY[0] };
    assert(!b.sim.terrain.blocked(eb.pos.x, eb.pos.y));
    peak = Math.max(peak, (eb.pos.x - origin.x) ** 2 + (eb.pos.y - origin.y) ** 2);
    steps++;
  }
  assert(within(eb.pos, b.sim.guild, b.sim.tuning.guild_reach_range));
  assert(peak > 1500 ** 2, "walking type must actually leave old home leash");
  const hit = (sim) => {
    const hp = sim.guildHP;
    sim.takeArrivals();
    return hp - sim.guildHP;
  };
  assert.equal(hit(b.sim), 6);
  assert.equal(eb.cooldown, 15);
  assert.equal(eb.nest, 0);
  assert.equal(hit(b.sim), 0);
  for (let i = 1; i <= 15; i++) {
    b.sim.tickNum++;
    b.sim.move();
    assert.equal(hit(b.sim), i === 15 ? 6 : 0);
  }
  assert.equal(b.events.filter((e) => e[1] === 122).length, 1);
  assert.equal(b.events.filter((e) => e[1] === EV_ARRIVE).length, 1);
  assert.equal(b.events.filter((e) => e[1] === EV_GUILD_HIT).length, 2);
  assert(b.sim.enemies.includes(eb));
  // Exact reward/depth parity for the same tier kill, independent of movement.
  for (const [sim, e] of [
    [a.sim, ea],
    [b.sim, eb],
  ]) {
    sim.tickNum = 1000;
    e.hp = 0;
    sim.removeDead();
  }
  for (const k of [
    "loot",
    "scoreApex",
    "scoreKillsCenti",
    "apexKills",
    "apexStanding",
    "depth",
    "gauge",
  ])
    assert.equal(a.sim[k], b.sim[k], k);
  assert.deepEqual(a.sim.rec.apexes, b.sim.rec.apexes);
  assert.equal(a.sim.rec.loot_kills_centi, b.sim.rec.loot_kills_centi);

  // Two standing plus forecast already overflows. The forecast counts, but only
  // non-walking standing entities continue to drain the guild.
  const c = create(walk, ["heavy", "fortress"]);
  const fortress = create(walk, ["fortress"]);
  const f = spawn(fortress.sim);
  c.sim.setup.apexKinds = [eb.kind];
  const h = spawn(c.sim, 4);
  c.sim.setup.apexKinds = [f.kind];
  spawn(c.sim, 7);
  c.sim.tickNum = TPS;
  spawn(c.sim, 10, TPS);
  assert.equal(c.sim.apexStanding, 2);
  assert(c.sim.overflowing());
  assert.equal(duration(c.sim), 12);
  h.pos = { ...c.sim.guild };
  assert.equal(hit(c.sim), 18);
  c.sim.tickNum = 2 * TPS;
  c.sim.appearApexes();
  assert.equal(c.sim.apexStanding, 3);
  assert.equal(hit(c.sim), 0);
  const loot = c.sim.rec.loot_kills_centi;
  h.hp = 0;
  c.sim.removeDead();
  assert.equal(c.sim.apexStanding, 2);
  assert(!c.sim.overflowing());
  assert(c.sim.rec.loot_kills_centi > loot);
  assert(c.sim.rec.apexes.find((x) => x.tier === 4).kill_tick >= 0);
  assert.equal(hit(c.sim), 0);
  assert.equal(duration(c.sim), 8);
  // Ordinary nest-born enemy still strikes once and disappears.
  c.sim.fixtureEnemy(c.sim.guild, 100, 7);
  assert.equal(hit(c.sim), 7 * c.sim.tuning.guild_damage_ratio);
  assert.equal(hit(c.sim), 0);
  // Actual attack ordering at guild: taunt reserves ordinary hit, without
  // taunt heavy wants guild. A heavy killed by the attack cannot contact.
  function combat(taunt, kill) {
    const { sim, events } = create(walk);
    const e = spawn(sim);
    e.pos = { ...sim.guild };
    e.hp = kill ? 1 : e.hp;
    for (const a of sim.advs) {
      a.pos = { ...sim.guild };
      a.cooldown = kill ? 0 : 1000;
    }
    sim.computeStats();
    if (taunt) sim.st[0].tauntR = 500;
    sim.buildAliveCache();
    sim.buildEnemyGrid();
    sim.attack();
    const playerDamage = events.filter((x) => x[1] === EV_ENEMY_HIT && x[2] === e.id).length;
    const guild = hit(sim);
    return { playerDamage, guild, alive: sim.enemies.includes(e) };
  }
  const plain = combat(false, false),
    taunt = combat(true, false),
    dead = combat(false, true);
  assert.deepEqual(plain, { playerDamage: 0, guild: 6, alive: true });
  assert.deepEqual(taunt, { playerDamage: 1, guild: 0, alive: true });
  assert.deepEqual(dead, { playerDamage: 0, guild: 0, alive: false });
  return {
    routeSteps: steps,
    peakHomeDistance: Math.sqrt(peak),
    stationaryDrain: 4,
    walkingDrain: 0,
    contacts: 1,
    hits: 2,
    plain,
    taunt,
    dead,
    ordinary: 21,
  };
}
// Keep full flow accounting in the existing helper. Record only aggregated
// extra metrics, a tiny per-heavy life summary, and paired endpoint windows.
function observeHeavy(core, walking) {
  const heavyKind = enemyIndex(defaultContent(), "heavy");
  const ids = new Set(),
    contactIds = new Set(),
    active = new Map();
  const d = {
    appear: 0,
    playerHits: 0,
    playerRaw: 0,
    tauntHits: 0,
    diagHits: 0,
    diagPlayerRaw: 0,
    heavyHits: 0,
    heavyRaw: 0,
    heavyEffective: 0,
    heavyContacts: 0,
    excludedRaw: 0,
    remainingRaw: 0,
    overflowRawExcluded: 0,
    pressureEffective: 0,
    overflowEffective: 0,
    overflowTicks: 0,
    firstOverflow: null,
    naturalRevives: 0,
    paidRevives: 0,
    downs: 0,
    apexes: [],
    grossTP: 0,
    startTP: 0,
    heavySamples: 0,
    nearHeavySamples: 0,
    firstContact: null,
  };
  let overflowing = false;
  return {
    d,
    observer: {
      ...(walking ? { replay: core.runSim } : {}),
      event(tick, kind, a, b, c) {
        if (kind === EV_SPAWN && b >> 8 === heavyKind) {
          ids.add(a);
          d.appear++;
        }
        if (kind === EV_ENEMY_HIT && ids.has(a)) {
          d.playerHits++;
          d.playerRaw += c;
        }
        if (kind === EV_REVIVE) {
          if (b === 1) d.paidRevives++;
          else d.naturalRevives++;
        }
        if (kind === 121) {
          const rate = 4 * (c ? 3 : 1);
          overflowing = c === 1;
          d.excludedRaw += a * rate;
          d.remainingRaw += (b - a) * rate;
          if (c) d.overflowRawExcluded += a * rate;
        }
        if (kind === 112) {
          d.pressureEffective += a;
          if (walking && overflowing) d.overflowEffective += a;
        }
        if (kind === 122) {
          assert(ids.has(a));
          assert(!contactIds.has(a));
          contactIds.add(a);
          d.heavyContacts++;
          d.firstContact ??= tick;
        }
        if (kind === 123) {
          assert(contactIds.has(a));
          d.heavyHits++;
          d.heavyRaw += b;
          d.heavyEffective += c;
        }
        if (kind === 124) {
          assert(ids.has(a));
          d.diagHits++;
          d.diagPlayerRaw += b;
          d.tauntHits += c;
        }
      },
      view(v) {
        if (v.depth_stopped) {
          d.firstOverflow ??= v.tick;
          d.overflowTicks++;
        }
        for (const a of v.apexes) {
          if (a.kind !== "heavy" || !a.present) continue;
          assert(ids.has(a.id));
          const dist = (a.pos.x - v.guild.x) ** 2 + (a.pos.y - v.guild.y) ** 2;
          const h = active.get(a.id) ?? {
            id: a.id,
            tier: a.tier,
            first: v.tick,
            minDistSquared: dist,
            nearTicks: 0,
            sampledTicks: 0,
          };
          h.minDistSquared = Math.min(h.minDistSquared, dist);
          h.sampledTicks++;
          d.heavySamples++;
          if (dist <= 600 ** 2) {
            h.nearTicks++;
            d.nearHeavySamples++;
          }
          active.set(a.id, h);
        }
      },
      finish(result) {
        d.apexes = result.record.apexes;
        d.downs = result.record.downs;
        d.grossTP = result.record.loot_time_centi + result.record.loot_kills_centi;
        d.startTP = result.record.loot_start_centi;
        d.heavyLife = [...active.values()].map((x) => ({ ...x, contacted: contactIds.has(x.id) }));
        assert.equal(
          d.appear,
          d.apexes.filter((a) => a.kind === "heavy" && a.appear_tick >= 0).length,
        );
        if (walking) {
          assert.equal(d.playerHits, d.diagHits);
          assert.equal(d.playerRaw, d.diagPlayerRaw);
          assert(d.pressureEffective <= d.remainingRaw);
        }
      },
    },
  };
}
function compare(base, walk, fixture, selection) {
  const rows = [],
    comparisons = [];
  for (const key of selection.selected) {
    const prep = prior.preps.find((p) => p.id === key.prep).setup;
    const t = resolveTuning(prep.tuning);
    assert.deepEqual(t.errors, []);
    assert.equal(t.tuning.apex_drain_per_second, 4);
    assert.equal(t.tuning.apex_overflow_drain_mult, 3);
    assert.equal(t.tuning.apex_overflow, 3);
    assert(!prep.guild_attack_trial && !prep.front_renewal_trial && !prep.nest_reward_trial);

    const priorRow = prior.paired_rows.find(
      (r) => r[0] === key.prep && r[1] === key.role && r[2] === key.seed,
    );
    const observed = [];
    for (const [mode, probe] of [
      ["base", base],
      ["walk", walk],
    ]) {
      const { d, observer } = observeHeavy(probe.core, mode === "walk");
      const r = observeRunFlow(probe.core, prep, key.role, key.seed, true, false, observer);
      for (const w of r.windows)
        assert.deepEqual(
          [w.enemyHpResidual, w.enemyCountResidual, w.allyHpResidual, w.guildResidual],
          [0, 0, 0, 0],
        );
      const totals = Object.fromEntries(
        FLOW_COLUMNS.map((k) => [k, r.windows.reduce((n, w) => n + w.flow[k], 0)]),
      );
      assert.equal(totals.guildDrain, d.pressureEffective);
      assert.equal(totals.guildPersistent, d.heavyEffective);
      const end = r.windows.at(-1).end;
      if (mode === "base") {
        const values = {
          ...r.result,
          ...totals,
          enemyHp: end.enemyHp,
          guildHp: end.guildHp,
          firstOverflowSample: d.firstOverflow,
          overflowTicks: d.overflowTicks,
          apexes: d.apexes.map((a) => [
            a.tier,
            a.kind,
            a.forecast_tick,
            a.appear_tick,
            a.kill_tick,
          ]),
        };
        for (const [label, value] of Object.entries(values)) {
          const i = prior.pair_columns.indexOf(label);
          if (i >= 0)
            assert.deepEqual(
              value,
              priorRow[3][i],
              key.prep + " " + key.role + " " + key.seed + " " + label,
            );
        }
        assert.equal(d.appear, key.baseAppeared);
      }
      const full = { ...key, mode, ...r, d, totals, enemyHp: end.enemyHp, guildHp: end.guildHp };
      rows.push(full);
      observed.push(full);
    }
    const [a, b] = observed;
    comparisons.push({ ...key, ...pairDelta([b], [a]) });
  }
  // Only compare early vs delayed when exposure choice picked the same seed.
  // Missing matches are explicit null, not zero or cross-seed differences.
  const earlyDelayed = [];
  for (const p of prior.preps)
    for (const group of prior.groups) {
      const q = rows.filter((r) => r.prep === p.id && r.group === group && r.mode === "base");
      const early = q.find((r) => r.role === "early"),
        delayed = q.find((r) => r.role === "delayed");
      earlyDelayed.push({
        prep: p.id,
        group,
        seed: early.seed === delayed.seed ? early.seed : null,
        comparisons:
          early.seed !== delayed.seed
            ? null
            : ["base", "walk"].map((mode) => {
                const z = rows.filter(
                  (r) => r.prep === p.id && r.group === group && r.mode === mode,
                );
                return {
                  mode,
                  ...pairDelta(
                    [z.find((r) => r.role === "early")],
                    [z.find((r) => r.role === "delayed")],
                  ),
                };
              }),
      });
    }
  const metrics = [
    "spawnHp",
    "apexDelta",
    "normalRemoved",
    "burstRemoved",
    "techniqueRemoved",
    "guildArrivals",
    "guildPersistent",
    "guildDrain",
    "contacts",
    "allyDamage",
    "heal",
    "techniqueHeal",
    "reviveHp",
  ];
  const record = {
    source,
    rules: base.core.RULES_VERSION,
    node: process.version,
    compiled: { raw: base.raw, base: base.overlay, walk: walk.overlay },
    reproduction: {
      host: provenance.hostCommand,
      commands: [
        "npm ci --engine-strict=false",
        "npx --no-install tsc -b packages/batch",
        "node packages/batch/experiments/walking-hikui.mjs compare",
      ],
    },
    priorSource: prior.source.commit,
    priorRows: prior.rows_sha256,
    fixture,
    selection,
    preps: prior.preps,
    metrics,
    runs: rows.length,
    replayed: rows.length,
    baselineMatches: selection.selected.length,
    residualsZero: true,
    rows_sha256: sha(JSON.stringify(rows)),
    comparisons,
    earlyDelayed,
    rows: rows.map((r) => ({
      prep: r.prep,
      seed: r.seed,
      group: r.group,
      role: r.role,
      mode: r.mode,
      outcome: r.result,
      heavy: r.d,
      ordinaryContacts: r.totals.contacts - r.d.heavyContacts,
      flow: metrics.map((k) => r.totals[k]),
      enemyHp: r.enemyHp,
      guildHp: r.guildHp,
    })),
    limitations: [
      "Exposure-only selected 12 matched pairs, not representative of all 36 controls. Baseline outcome/hash, recorded flows, endpoints, overflow timing and apex history checked against #506. Early/delayed contrasted only same seed. Replay candidate applies isolated overlay, ordinary uses normal runSim; no product code or tuning changed.",
      "Heavy arrival count is first surviving physical contact only; number/amount of strikes separate. Raw excluded pressure is counterfactual on candidate states, not causal lost effective damage. Heavy enemy hits are after normal mitigation but before target HP truncation; all-ally effective damage is flow total. Post-step position population may omit appearance-and-death in one tick.",
      "Natural revives return to guild; paid revival count not proof of position or reengagement. Sampled near-heavy occupancy and full-run totals vary with duration. No human play or formal adoption.",
    ],
  };
  writeFileSync(dir + "/record.json", JSON.stringify(record) + "\n");
  console.log(
    JSON.stringify({
      runs: rows.length,
      rows_sha256: record.rows_sha256,
      baselineMatches: record.baselineMatches,
      selection,
    }),
  );
}

mkdirSync(dir, { recursive: true });
const tmp = mkdtempSync(join(dir, "overlay-"));
try {
  for (const name of ["base", "walk"]) mkdirSync(join(tmp, name));
  const base = await makeFlowProbe(join(tmp, "base"));
  const walk = await makeFlowProbe(join(tmp, "walk"), decorate);
  assert.equal(base.raw, walk.raw);
  assert.equal(base.raw, prior.compiled.raw);
  assert.equal(base.overlay, flow.compiled.overlay, "#502 unchanged baseline instrumentation");
  const fixture = fixed(base.core, walk.core),
    selection = selectExposure();
  if (process.argv[2] === "fixed")
    console.log(
      JSON.stringify({
        source,
        base: base.overlay,
        walk: walk.overlay,
        fixed: fixture,
        exposureSelection: selection,
      }),
    );
  else {
    assert.equal(process.argv[2], "compare");
    compare(base, walk, fixture, selection);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
