// #523: baseline observation of a second, uncapped-by-Hikui threat gauge.
// Never apply speculative stats in this script; product state/hash stay intact.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import console from "node:console";
import {
  defaultContent,
  MAX_DEPTH,
  resolveTuning,
  EV_ARRIVE,
  EV_DOWN,
  EV_ULTIMATE_HEAL,
  EV_GUILD_HIT,
  EV_ULTIMATE_HIT,
  TICKS_PER_SECOND as TPS,
} from "@g-iolite/core";
import { makeFlowProbe, observeRunFlow, FLOW_COLUMNS } from "./combat-flow.mjs";
import { measurementSource, SIMULATION_INPUT_PATHS } from "./measurement-source.mjs";
import { sha } from "./carry-comparison.mjs";

const priorPath = "packages/batch/records/measure-combat-flow.json";
const prior = JSON.parse(readFileSync(priorPath, "utf8"));
const priorFlowPath = "packages/batch/records/measure-overflow-pressure.json";
const priorFlow = JSON.parse(readFileSync(priorFlowPath, "utf8"));
const dir = ".cache/523";
const roles = ["defense", "early", "delayed"],
  seeds = [1, 101],
  minute = 60 * TPS;
const once = (s, a, b) => {
  assert.equal(s.split(a).length, 2, "compiled anchor changed: " + a);
  return s.replace(a, b);
};
const add = (s, a, b) => once(s, a, a + "\n" + b);
function decorate(s, project = false) {
  assert.equal(sha(s), prior.compiled.overlay);
  assert(
    s.indexOf("this.command(i, c);") < s.indexOf("this.updateDepth();") &&
      s.indexOf("this.updateDepth();") < s.indexOf("this.attack();"),
  );
  s = once(
    s,
    "updateDepth() {",
    `shadowGain(points) {
   this.shadowGauge=(this.shadowGauge??0)+points;
 }
 shadowStep() {
   this.shadowDepth??=1;
   this.shadowGauge??=0;
   if(this.tickNum>0&&this.tickNum%TICKS_PER_SECOND===0) this.shadowGain(this.tuning.depth_per_second);
   while(this.shadowGauge>=this.depthTab.need[tableIndex(this.shadowDepth)]){
      this.shadowGauge-=this.depthTab.need[tableIndex(this.shadowDepth)];this.shadowDepth++;
   }
 }
 updateDepth() {
   this.shadowStep();`,
  );
  // Command techniques use kill before updateDepth; ordinary attack calls kill
  // after updateDepth. The added gauge does not advance until shadowStep.
  s = once(
    s,
    "gain = killLoot(e.kind, e.stage, this.destroyed, this.tuning);",
    `
   this.shadowGain(w===1000?this.tuning.depth_per_kill:Math.trunc(this.tuning.depth_per_kill*w/1000));
   gain = killLoot(e.kind, e.stage, this.destroyed, this.tuning);`,
  );
  // This exact site is spawnDue, not addEnemy: no Hikui or escorts become
  // shadow births. Keep the canonical base HP, attack, stage, position, RNG.
  s = add(
    s,
    "e.nest = sp.nest;",
    `
   const d=tables.enemies[e.kind], ss=Math.min((this.shadowDepth??1)-1,MAX_DEPTH);
   if(d.role===Role.Normal && d.scales) {
      const stat=Math.max(e.stage,ss), mult=this.statMult[stat];
      let hp=Math.trunc(d.hp*mult/1000), atk=Math.trunc(d.attack*mult/1000);
      if(e.weight!==1000){hp=Math.max(1,Math.trunc(hp*e.weight/1000));atk=Math.trunc(atk*e.weight/1000);}
      this.eventSink?.(this.tickNum,121,e.stage,ss,e.weight,e.hp,hp,e.attack,atk,Number(this.overflowing()),e.kind);
   }`,
  );
  if (project) {
    // Only the spawnDue call supplies a stat stage. addEnemy retains its
    // reward stage and all other callers use their original stage.
    s = once(
      s,
      "addEnemy(kind, stage, pos, weight = 1000) {",
      "addEnemy(kind, stage, pos, weight = 1000, statStage = stage) {",
    );
    s = once(s, "const mult = this.statMult[st];", "const mult = this.statMult[statStage];");
    s = once(
      s,
      "const idx = this.addEnemy(sp.kinds[j], stage, sp.position, sp.weight);",
      `
      const dSpawn=tables.enemies[sp.kinds[j]], shadow=Math.min((this.shadowDepth??1)-1,MAX_DEPTH);
      const stat=dSpawn.role===Role.Normal&&dSpawn.scales?Math.max(stage,shadow):stage;
      const idx=this.addEnemy(sp.kinds[j],stage,sp.position,sp.weight,stat);`,
    );
    s = once(
      s,
      "this.eventSink?.(this.tickNum,121,e.stage,ss,e.weight,e.hp,hp,e.attack,atk,Number(this.overflowing()),e.kind);",
      `
      const baseMult=this.statMult[e.stage];
      let baseHP=Math.trunc(d.hp*baseMult/1000),baseAtk=Math.trunc(d.attack*baseMult/1000);
      if(e.weight!==1000){baseHP=Math.max(1,Math.trunc(baseHP*e.weight/1000));baseAtk=Math.trunc(baseAtk*e.weight/1000);}
      if(e.hp!==hp||e.attack!==atk)throw Error("projected birth disagrees with canonical rounded stats");
      this.eventSink?.(this.tickNum,121,e.stage,ss,e.weight,baseHP,hp,baseAtk,atk,Number(this.overflowing()),e.kind);`,
    );
  }
  return s;
}
const sum = (a, k) => a.reduce((n, x) => n + x[k], 0);
function bucket() {
  return {
    births: 0,
    weight: 0,
    baseHP: 0,
    potentialHP: 0,
    baseAttack: 0,
    potentialAttack: 0,
    overflowWeight: 0,
    exposedWeight: 0,
    overflowExposedWeight: 0,
    exposedBirths: 0,
    maxStageGap: 0,
    maxRatio: 1,
  };
}
function accumulate(b, a) {
  b.births++;
  b.weight += a.weight;
  b.baseHP += a.baseHP;
  b.potentialHP += a.potentialHP;
  b.baseAttack += a.baseAttack;
  b.potentialAttack += a.potentialAttack;
  if (a.overflow) b.overflowWeight += a.weight;
  if (a.shadowStage > a.stage) {
    b.exposedBirths++;
    b.exposedWeight += a.weight;
    if (a.overflow) b.overflowExposedWeight += a.weight;
    b.maxStageGap = Math.max(b.maxStageGap, a.shadowStage - a.stage);
    b.maxRatio = Math.max(b.maxRatio, a.potentialHP / a.baseHP);
  }
}
function observer() {
  const totals = bucket(),
    windows = [],
    ratioWeight = new Map();
  let first = null,
    firstOverflow = null,
    depthStageRange = null;
  return {
    event(
      t,
      k,
      stage,
      shadowStage,
      weight,
      baseHP,
      potentialHP,
      baseAttack,
      potentialAttack,
      overflow,
      kind,
    ) {
      if (k !== 121) return;
      assert(potentialHP >= baseHP && potentialAttack >= baseAttack);
      const a = {
        tick: t,
        stage,
        shadowStage,
        weight,
        baseHP,
        potentialHP,
        baseAttack,
        potentialAttack,
        overflow,
        kind,
      };
      if (overflow) firstOverflow ??= t;
      if (shadowStage > stage) {
        first ??= a;
        const ratio = potentialHP / baseHP;
        ratioWeight.set(ratio, (ratioWeight.get(ratio) ?? 0) + weight);
      }
      depthStageRange ??= {
        minStage: stage,
        maxStage: stage,
        minShadowStage: shadowStage,
        maxShadowStage: shadowStage,
      };
      depthStageRange.minStage = Math.min(depthStageRange.minStage, stage);
      depthStageRange.maxStage = Math.max(depthStageRange.maxStage, stage);
      depthStageRange.minShadowStage = Math.min(depthStageRange.minShadowStage, shadowStage);
      depthStageRange.maxShadowStage = Math.max(depthStageRange.maxShadowStage, shadowStage);
      accumulate(totals, a);
      const n = Math.floor(t / minute);
      while (windows.length <= n) windows.push(bucket());
      accumulate(windows[n], a);
    },
    data() {
      const sorted = [...ratioWeight.entries()].sort((a, b) => a[0] - b[0]);
      let weight = 0,
        p90 = null;
      for (const [ratio, w] of sorted) {
        weight += w;
        if (p90 === null && weight >= 0.9 * totals.exposedWeight) p90 = ratio;
      }
      assert.equal(weight, totals.exposedWeight);
      return { totals, windows, first, firstOverflow, depthStageRange, p90 };
    },
  };
}
const pct = (a, b) => (b > 0 ? a / b : null);
function gate(rows) {
  const guards = rows
    .filter((r) => r.role === "defense")
    .map((r) => ({
      prep: r.prep,
      seed: r.seed,
      overflowFraction: pct(r.shadow.totals.overflowExposedWeight, r.shadow.totals.overflowWeight),
      totalFraction: pct(r.shadow.totals.overflowExposedWeight, r.shadow.totals.weight),
    }));
  const exposureOK = guards.every(
    (r) =>
      r.overflowFraction !== null &&
      r.overflowFraction >= 0.25 &&
      r.totalFraction !== null &&
      r.totalFraction >= 0.1,
  );
  const extremes = rows
    .filter((r) => r.shadow.p90 !== null && r.shadow.p90 > 4)
    .map((r) => [r.prep, r.role, r.seed, r.shadow.p90]);
  const pairs = [];
  for (const prep of prior.setups)
    for (const seed of seeds) {
      const a = rows.find((r) => r.prep === prep.id && r.role === "defense" && r.seed === seed),
        b = rows.find((r) => r.prep === prep.id && r.role === "early" && r.seed === seed);
      const count = Math.floor(Math.min(a.result.end_tick, b.result.end_tick) / minute);
      const rate = (r) => {
        const w = r.shadow.windows.slice(0, count);
        return pct(sum(w, "potentialHP") - sum(w, "baseHP"), sum(w, "baseHP"));
      };
      pairs.push({
        prep: prep.id,
        seed,
        commonCompleteMinutes: count,
        guard: rate(a),
        early: rate(b),
      });
    }
  const valid = pairs.filter((r) => r.guard !== null && r.early !== null);
  const offensiveBias = valid.filter((r) => r.early > r.guard).length;
  const stop = !exposureOK || extremes.length > 0 || valid.length < 4 || offensiveBias >= 3;
  return { guards, exposureOK, extremes, pairs, validPairs: valid.length, offensiveBias, stop };
}
// Fixed fixture payloads are plain JSON; verify no information is lost.
const fixtureCopy = (value) => {
  const copy = JSON.parse(JSON.stringify(value));
  assert.deepEqual(copy, value);
  return copy;
};
function fixed(core) {
  const setup = prior.setups[0].setup,
    cfg = { seed: 42, setup },
    events = [];
  const sim = core.newSim(cfg, (...a) => {
    if (a[1] === 121) events.push(a);
  });
  const normal = defaultContent().enemies.findIndex((e) => e.name === "normal");
  assert(normal >= 0);
  const steps = [];
  const snapshot = () => ({
    depth: sim.depth,
    gauge: sim.gauge,
    shadowDepth: sim.shadowDepth,
    shadowGauge: sim.shadowGauge,
  });
  const kill = (w) => {
    const i = sim.addEnemy(normal, 0, sim.guild, w),
      e = sim.enemies[i];
    const tp = sim.loot;
    sim.kill(e);
    assert.equal(sim.loot - tp, Math.trunc((1000 * w) / 1000));
  };
  sim.updateDepth();
  assert.equal(sim.shadowDepth, 1);
  assert.equal(sim.shadowGauge, 0);
  sim.tickNum = TPS;
  sim.updateDepth();
  assert.equal(sim.shadowGauge, sim.tuning.depth_per_second);
  const need = sim.depthTab.need[1],
    gain = Math.trunc((sim.tuning.depth_per_kill * 2500) / 1000);
  sim.shadowGauge = need - gain;
  sim.tickNum = TPS + 1;
  kill(2500);
  assert.equal(sim.shadowGauge, need); // before update = command-order kill
  sim.updateDepth();
  assert.equal(sim.shadowDepth, 2);
  assert.equal(sim.shadowGauge, 0);
  steps.push(snapshot());
  sim.shadowGauge = sim.depthTab.need[2] - gain;
  sim.updateDepth();
  kill(2500);
  assert.equal(sim.shadowDepth, 2); // after update = attack-order kill
  sim.tickNum++;
  sim.updateDepth();
  assert.equal(sim.shadowDepth, 3);
  assert.equal(sim.shadowGauge, 0);
  steps.push(snapshot());
  const before = sim.shadowGauge;
  const nest = sim.nests.find((n) => !n.destroyed);
  sim.destroyNest(nest);
  assert.equal(sim.shadowGauge, before);
  sim.depth = 4;
  sim.announceApex(4, 0);
  sim.appearApexes();
  sim.kill(sim.enemies.find((e) => e.tier > 0));
  assert.equal(sim.shadowGauge, before);
  // Real forecasts can fill the overflow gate; ordinary shadow remains live.
  for (const d of [7, 10, 13]) sim.announceApex(d, 1000);
  assert(sim.overflowing());
  sim.tickNum = 2 * TPS;
  const actual = sim.gauge;
  sim.updateDepth();
  assert.equal(sim.gauge, actual);
  assert.equal(sim.shadowGauge, before + sim.tuning.depth_per_second);
  sim.shadowDepth = MAX_DEPTH + 1;
  sim.shadowGauge = sim.depthTab.need[MAX_DEPTH];
  sim.tickNum++;
  sim.updateDepth();
  assert.equal(sim.shadowDepth, MAX_DEPTH + 2);
  assert.equal(sim.shadowGauge, 0);
  steps.push(snapshot());
  // A real reservation made now, later birth only. Use modest shadow stage in
  // fixture; separate table-cap exercise above verifies no out-of-range stage.
  sim.shadowDepth = 5;
  for (const n of sim.nests) if (!n.destroyed && !n.open) sim.openNest(n);
  sim.tickNum = sim.nextWindow - sim.tuning.window_decide_ahead;
  sim.decideWindow();
  assert(sim.pending.length > 0);
  const pending = fixtureCopy(sim.pending),
    old = sim.enemies.map((e) => [e.stage, e.hp, e.attack, e.weight]);
  const rng = () =>
    Object.fromEntries(
      Object.keys(sim)
        .filter((k) => k.startsWith("rng") && sim[k]?.state)
        .map((k) => [k, fixtureCopy(sim[k].state)]),
    );
  const states = rng();
  sim.tickNum = sim.pending[0].tick;
  sim.spawnDue();
  assert.deepEqual(
    sim.enemies.slice(0, old.length).map((e) => [e.stage, e.hp, e.attack, e.weight]),
    old,
  );
  assert.deepEqual(rng(), states);
  assert.deepEqual(
    sim.pending,
    pending.filter((p) => p.tick !== sim.tickNum),
  );
  assert(events.length > 0);
  for (const [, , stage, shadow, weight, hp, hypHp, atk, hypAtk] of events) {
    assert.equal(stage, sim.stage());
    assert.equal(shadow, 4);
    assert(weight > 0);
    assert(hypHp >= hp && hypAtk >= atk);
  }
  const modestBirths = events.length;
  const nextPending = fixtureCopy(sim.pending);
  const beforeCap = sim.enemies.map((e) => [e.stage, e.hp, e.attack, e.weight]);
  sim.shadowDepth = MAX_DEPTH + 2;
  sim.tickNum = sim.pending[0].tick;
  sim.spawnDue();
  assert.deepEqual(
    sim.enemies.slice(0, beforeCap.length).map((e) => [e.stage, e.hp, e.attack, e.weight]),
    beforeCap,
  );
  assert.deepEqual(
    sim.pending,
    nextPending.filter((p) => p.tick !== sim.tickNum),
  );
  assert.deepEqual(rng(), states);
  assert(events.length > modestBirths);
  for (const [, , stage, shadow, weight, hp, hypHP, atk, hypAtk] of events.slice(modestBirths)) {
    assert.equal(shadow, MAX_DEPTH);
    assert.equal(stage, sim.stage());
    assert(weight > 0);
    assert(hypHP >= hp && hypAtk >= atk);
  }
  return {
    steps,
    births: events,
    modestBirths,
    pendingBefore: pending.length,
    pendingAfter: sim.pending.length,
  };
}
function projectionFixture(base, candidate, setup = prior.setups[0].setup) {
  const rows = [];
  for (const [label, core] of [
    ["baseline", base],
    ["projected", candidate],
  ]) {
    const events = [];
    const sim = core.newSim({ seed: 42, setup }, (...a) => events.push(a));
    sim.depth = 4;
    sim.shadowDepth = 5;
    sim.shadowGauge = 0;
    for (const n of sim.nests) if (!n.open) sim.openNest(n);
    sim.tickNum = sim.nextWindow - sim.tuning.window_decide_ahead;
    sim.decideWindow();
    assert(sim.pending.length > 0);
    // Diagnostic fixture uses a valid fractional weight, identical across arms.
    sim.pending[0].weight = 1250;
    const pending = fixtureCopy(sim.pending);
    const rng = () =>
      Object.fromEntries(
        Object.keys(sim)
          .filter((k) => k.startsWith("rng") && sim[k]?.state)
          .map((k) => [k, fixtureCopy(sim[k].state)]),
      );
    const states = rng();
    const before = sim.enemies.map((e) => [e.kind, e.stage, e.weight, e.hp, e.attack]);
    sim.tickNum = sim.pending[0].tick;
    const beforeCount = sim.enemies.length;
    sim.spawnDue();
    assert.deepEqual(
      sim.pending,
      pending.filter((p) => p.tick !== sim.tickNum),
    );
    assert.deepEqual(
      sim.enemies.slice(0, beforeCount).map((e) => [e.kind, e.stage, e.weight, e.hp, e.attack]),
      before,
    );
    assert.deepEqual(rng(), states);
    const e = sim.enemies[beforeCount],
      obs = events.find((x) => x[1] === 121);
    assert(obs);
    assert.equal(e.stage, 3);
    assert.equal(e.weight, 1250);
    const [, , stage, shadow, weight, baseHP, hypHP, baseAtk, hypAtk] = obs;
    assert.equal(shadow, 4);
    assert.equal(stage, e.stage);
    assert.equal(weight, e.weight);
    assert.equal(e.hp, label === "baseline" ? baseHP : hypHP);
    assert.equal(e.attack, label === "baseline" ? baseAtk : hypAtk);
    const tp = sim.loot,
      score = sim.scoreKillsCenti,
      gauge = sim.gauge,
      sg = sim.shadowGauge;
    const stats = [e.hp, e.maxHP, e.attack];
    sim.kill(e);
    const reward = {
      tp: sim.loot - tp,
      score: sim.scoreKillsCenti - score,
      gauge: sim.gauge - gauge,
      shadowGauge: sim.shadowGauge - sg,
    };
    const beforeApex = events.filter((x) => x[1] === 121).length;
    sim.shadowDepth = MAX_DEPTH + 2;
    sim.announceApex(7, 0);
    sim.appearApexes();
    const apex = sim.enemies.find((e) => e.tier > 0);
    assert(apex);
    const apexBefore = [apex.kind, apex.stage, apex.hp, apex.attack];
    sim.spawnEscorts();
    const escorts = sim.enemies
      .filter((e) => e.owner === apex.id)
      .map((e) => [e.kind, e.stage, e.hp, e.attack, e.weight]);
    const afterApex = events.filter((x) => x[1] === 121).length;
    assert.equal(afterApex, beforeApex);
    assert(escorts.length > 0);
    rows.push({
      label,
      stats,
      stage,
      shadow,
      weight,
      reward,
      pendingAfter: sim.pending,
      apexBefore,
      escorts,
      statesBeforeBirth: states,
      spawn: obs.slice(2),
    });
  }
  const [a, b] = rows;
  assert(b.stats[0] > a.stats[0] && b.stats[2] > a.stats[2]);
  for (const k of [
    "stage",
    "shadow",
    "weight",
    "reward",
    "pendingAfter",
    "apexBefore",
    "escorts",
    "statesBeforeBirth",
    "spawn",
  ])
    assert.deepEqual(a[k], b[k], k);
  return rows;
}
const BASE_SHA = "27f0eae8ca8858203d5025c97b93050a37e670bf7a895eaaaef54f86e7ae7b47";
const BASE_ROWS_SHA = "ba3e2b6346ea51b1516c8690423789224ad143421c17387d532554b9d3341427";
const BASE_SOURCE = "479cc57b679b752913026b029b453a8a9dde756d";
function comparePairs(a, b) {
  return a.map((old, i) => {
    const next = b[i];
    assert.deepEqual([next.prep, next.role, next.seed], [old.prep, old.role, old.seed]);
    const common = Math.floor(Math.min(old.result.end_tick, next.result.end_tick) / minute);
    const select = (r) =>
      r.windows.slice(0, common).map((w) => ({ tick: w.end.tick, stock: w.end, flow: w.flow }));
    return {
      prep: old.prep,
      role: old.role,
      seed: old.seed,
      commonCompleteMinutes: common,
      base: old.result,
      candidate: next.result,
      baseCommon: select(old),
      candidateCommon: select(next),
    };
  });
}
// #526: one new arm only. Reuse #506 and #523 immutable aggregate records;
// the old pressure-only per-seed minute trajectories were not retained.
const shadowRecordPath = "packages/batch/records/measure-shadow-threat.json";
const interactionDir = ".cache/526";
function pressureSetup(setup) {
  const t = resolveTuning(setup.tuning).tuning;
  assert.equal(t.apex_overflow_drain_mult, 3);
  const next = { ...setup, tuning: { ...setup.tuning, apex_overflow_drain_mult: 2 } };
  assert.deepEqual(resolveTuning(next.tuning).tuning, { ...t, apex_overflow_drain_mult: 2 });
  return next;
}
function interactionDecorate(s) {
  const projected = decorate(s, true);
  const anchor =
    "this.eventSink?.(this.tickNum,112,Math.min(Math.max(0,this.guildHP),apexDrain(this.apexStanding,this.overflowing(),this.tuning)),0,0);";
  return once(
    projected,
    anchor,
    anchor.replace(",0,0);", ",this.apexStanding,Number(this.overflowing()));"),
  );
}
function pressureFixed(core, mult) {
  const setup = mult === 2 ? pressureSetup(prior.setups[0].setup) : prior.setups[0].setup;
  const sim = core.newSim({ seed: 42, setup });
  const steps = [];
  const pressure = () => {
    const hp = sim.guildHP;
    sim.apexPressure();
    steps.push([
      sim.apexStanding,
      sim.announced.length,
      Number(sim.overflowing()),
      hp - sim.guildHP,
    ]);
    sim.tickNum += TPS;
  };
  sim.tickNum = TPS;
  sim.depth = 4;
  sim.announceApex(4, 0);
  sim.appearApexes();
  pressure();
  sim.depth = 7;
  sim.announceApex(7, 0);
  sim.appearApexes();
  pressure();
  sim.depth = 10;
  sim.announceApex(10, TPS);
  pressure();
  sim.appearApexes();
  pressure();
  sim.enemies.find((e) => e.tier === 10).hp = 0;
  sim.removeDead();
  pressure();
  assert.deepEqual(steps, [
    [1, 0, 0, 4],
    [2, 0, 0, 8],
    [2, 1, 1, 8 * mult],
    [3, 0, 1, 12 * mult],
    [2, 0, 0, 8],
  ]);
  return steps;
}
function oldArms() {
  const raw = readFileSync(shadowRecordPath, "utf8"),
    record = JSON.parse(raw);
  assert.equal(sha(raw), "e2bf496c522eb483b1c1b82dc24bdb310838384db97dc963b05df8e8d4777755");
  assert.equal(record.source.commit, "e5c6e494521317de7f726530e30cde7d37e89f7a");
  assert.equal(record.base.source.commit, BASE_SOURCE);
  assert.equal(record.checks.baseRowsSha256, BASE_ROWS_SHA);
  assert.equal(
    record.checks.candidateRowsSha256,
    "de4c08acd2ae45087871d04bf1464ede7bf7560037600ccd42ca834fc3846e76",
  );
  assert.equal(record.compiled.raw, priorFlow.compiled.raw);
  assert.deepEqual(priorFlow.preps, prior.setups);
  const cols = priorFlow.pair_columns,
    exposure = [];
  const rows = [];
  for (const p of record.pairs) {
    const old = priorFlow.paired_rows.find(
      (x) => x[0] === p.prep && x[1] === p.role && x[2] === p.seed,
    );
    assert(old);
    const from = (x) => Object.fromEntries(cols.map((k, i) => [k, x[i]]));
    const a = from(old[3]),
      b = from(old[4]);
    for (const k of cols.slice(0, 11)) assert.equal(a[k], p.base.result[k], k);
    for (const k of cols.slice(19, 30)) assert.equal(a[k], p.base.totals[k], k);
    assert.equal(a.enemyHp, p.base.endpoint[record.columns.stock.indexOf("enemyHp")]);
    assert.equal(a.guildHp, p.base.endpoint[record.columns.stock.indexOf("guildHp")]);
    if (p.role === "defense") {
      const before = a.apexes.map((x) => x[4]);
      assert(before.every((x) => x === -1));
      assert.deepEqual(b.apexes, a.apexes);
      const extraTicks = b.end_tick - a.end_tick;
      const t = resolveTuning(prior.setups.find((x) => x.id === p.prep).setup.tuning).tuning;
      exposure.push({
        prep: p.prep,
        seed: p.seed,
        extraTicks,
        baseDepth: a.depth,
        pressureDepth: b.depth,
        baseKills: a.kills,
        pressureKills: b.kills,
        baseSpawnHP: a.spawnHp,
        pressureSpawnHP: b.spawnHp,
        baseShadowBirthMax: p.base.shadow.depthStageRange.maxShadowStage,
        extraTimeGaugeLowerBound: Math.floor(extraTicks / TPS) * t.depth_per_second,
      });
    }
    rows.push({ p, pressure: b });
  }
  assert.equal(rows.length, 12);
  assert(
    exposure.length === 4 &&
      exposure.every(
        (e) =>
          e.extraTicks > 0 &&
          e.pressureSpawnHP > e.baseSpawnHP &&
          e.pressureDepth === e.baseDepth &&
          e.baseShadowBirthMax >= e.baseDepth,
      ),
  );
  return { record, rows, exposure };
}
function extension(start) {
  const data = {
    spawnHp: 0,
    removed: 0,
    contacts: 0,
    guildArrivals: 0,
    guildPersistent: 0,
    guildDrain: 0,
    allyDamage: 0,
    heal: 0,
    reviveHP: 0,
    downs: 0,
    exposedWeight: 0,
  };
  return {
    event(t, k, a, b, c) {
      // Strictly after the reference end boundary. The fall event at the new
      // endpoint can still occur in this interval; report elapsed ticks too.
      if (t <= start) return;
      if (k === 109) data.spawnHp += a;
      if (k === 107) data.removed += a;
      if (k === 108) data.removed += b;
      if (k === EV_ULTIMATE_HIT) data.removed += c;
      if (k === EV_ARRIVE) data.contacts++;
      if (k === 111) data.guildArrivals += a;
      if (k === EV_GUILD_HIT) data.guildPersistent += c;
      if (k === 112) data.guildDrain += a;
      if (k === 116) data.allyDamage += b;
      if (k === 115) data.heal += b;
      if (k === EV_ULTIMATE_HEAL) data.heal += c;
      if (k === 119) data.reviveHP += a;
      if (k === EV_DOWN) data.downs++;
      if (k === 121 && b > a) data.exposedWeight += c;
    },
    finish(end) {
      const ticks = Math.max(0, end - start);
      return {
        start,
        end,
        ticks,
        counts: data,
        perSecond: Object.fromEntries(
          Object.entries(data).map(([k, v]) => [k, ticks ? (v * TPS) / ticks : null]),
        ),
      };
    },
  };
}
function interactionRow(p, pressure, combo, pressureData, extensionData, record) {
  const keys = priorFlow.pair_columns
    .slice(0, 10)
    .concat(priorFlow.pair_columns.slice(19, 32))
    .filter((k) => k !== "won");
  const compact = (r) => ({
    ...r.result,
    ...r.totals,
    enemyHp: r.endpoint[record.columns.stock.indexOf("enemyHp")],
    guildHp: r.endpoint[record.columns.stock.indexOf("guildHp")],
  });
  const a = compact(p.base),
    b = pressure,
    c = compact(p.candidate),
    d = {
      ...combo.result,
      ...combo.combatTotals,
      enemyHp: combo.windows.at(-1).end.enemyHp,
      guildHp: combo.windows.at(-1).end.guildHp,
    };
  const interaction = Object.fromEntries(keys.map((k) => [k, d[k] - c[k] - b[k] + a[k]]));
  assert(Object.values(interaction).every(Number.isFinite));
  const commonMinutes = Math.floor(
    Math.max(0, Math.min(...[a, b, c, d].map((r) => r.end_tick - (r.won ? 0 : 1)))) / minute,
  );
  const common = p.common.slice(0, commonMinutes).map((w, i) => ({
    tick: (i + 1) * minute,
    baseStock: w[0],
    shadowStock: w[1],
    comboStock: record.columns.stock.map((k) => combo.windows[i].end[k]),
    baseFlow: w[2],
    shadowFlow: w[3],
    comboFlow: record.columns.flow.map((k) => combo.windows[i].flow[k]),
  }));
  return {
    prep: p.prep,
    role: p.role,
    seed: p.seed,
    base: a,
    pressure: b,
    shadow: c,
    combo: d,
    interaction,
    commonMinutes,
    common,
    pressureOnlyCommonWindowUnavailable: true,
    pressureData,
    extensionData,
    shadowExposure: combo.shadow,
  };
}
mkdirSync(dir, { recursive: true });
const mode = process.argv[2];
const identity =
  mode === "fixed" || mode === "projection-fixed" || mode === "interaction-fixed"
    ? null
    : measurementSource({
        inputPaths: [
          ...SIMULATION_INPUT_PATHS,
          priorPath,
          priorFlowPath,
          ...(mode === "interaction" ? [shadowRecordPath] : []),
          ...[
            "shadow-threat",
            "combat-flow",
            "squad-matchups",
            "carry-comparison",
            "base-pressure",
            "measurement-source",
          ].map((name) => "packages/batch/experiments/" + name + ".mjs"),
        ],
        manifest: dir + "/source.txt",
      }).sourceObjects();
const tmp = mkdtempSync(join(dir, "overlay-"));
try {
  const probe = await makeFlowProbe(tmp, decorate);
  assert.equal(probe.raw, prior.compiled.raw);
  const fixture = fixed(probe.core);
  if (mode === "fixed") console.log(JSON.stringify(fixture));
  else if (mode === "observe") {
    const rows = [];
    for (const prep of prior.setups)
      for (const role of roles)
        for (const seed of seeds) {
          const o = observer();
          const r = observeRunFlow(
            probe.core,
            prep.setup,
            role,
            seed,
            true,
            role !== "delayed" && seed === 1,
            o,
          );
          for (const w of r.windows)
            assert.deepEqual(
              [w.enemyHpResidual, w.enemyCountResidual, w.allyHpResidual, w.guildResidual],
              [0, 0, 0, 0],
            );
          const shadow = o.data();
          const combatTotals = Object.fromEntries(
            FLOW_COLUMNS.map((k) => [k, r.windows.reduce((n, w) => n + w.flow[k], 0)]),
          );
          const old = priorFlow.paired_rows.find(
            (x) => x[0] === prep.id && x[1] === role && x[2] === seed,
          )[3];
          const cols = priorFlow.pair_columns;
          assert.deepEqual(
            cols.slice(0, 11).map((k) => r.result[k]),
            old.slice(0, 11),
          );
          for (const k of cols.slice(19, 30)) assert.equal(combatTotals[k], old[cols.indexOf(k)]);
          rows.push({ prep: prep.id, ...r, shadow, combatTotals });
        }
    const decision = gate(rows);
    const out = {
      source: identity,
      compiled: { raw: probe.raw, overlay: probe.overlay },
      fixed: fixture,
      rows,
      checks: { sha: sha(JSON.stringify(rows)), replay: rows.length },
      decision,
    };
    writeFileSync(join(dir, "observe.json"), JSON.stringify(out) + "\n");
    console.log(JSON.stringify(decision));
  } else if (mode === "projection-fixed" || mode === "compare") {
    const candidate = await makeFlowProbe(join(tmp, "candidate"), (s) => decorate(s, true));
    assert.equal(candidate.raw, probe.raw);
    const projectedFixture = fixed(candidate.core);
    const extraFixture = projectionFixture(probe.core, candidate.core);
    if (mode === "projection-fixed") {
      console.log(JSON.stringify({ fixture, projectedFixture, extraFixture }));
    } else {
      const raw = readFileSync(join(dir, "observe.json"), "utf8"),
        baseline = JSON.parse(raw);
      assert.equal(sha(raw), BASE_SHA);
      assert.equal(baseline.source.commit, BASE_SOURCE);
      assert.equal(baseline.checks.sha, BASE_ROWS_SHA);
      assert.equal(sha(JSON.stringify(baseline.rows)), BASE_ROWS_SHA);
      assert.deepEqual(baseline.compiled, { raw: probe.raw, overlay: probe.overlay });
      assert.deepEqual(baseline.fixed, fixture);
      assert.deepEqual(baseline.decision, gate(baseline.rows));
      assert(!baseline.decision.stop);
      const rows = [];
      for (const prep of prior.setups)
        for (const role of roles)
          for (const seed of seeds) {
            const o = observer();
            const r = observeRunFlow(candidate.core, prep.setup, role, seed, true, false, {
              ...o,
              replay: candidate.core.runSim,
            });
            for (const w of r.windows)
              assert.deepEqual(
                [w.enemyHpResidual, w.enemyCountResidual, w.allyHpResidual, w.guildResidual],
                [0, 0, 0, 0],
              );
            const combatTotals = Object.fromEntries(
              FLOW_COLUMNS.map((k) => [k, r.windows.reduce((n, w) => n + w.flow[k], 0)]),
            );
            rows.push({ prep: prep.id, ...r, shadow: o.data(), combatTotals });
          }
      const comparisons = comparePairs(baseline.rows, rows);
      const output = {
        source: identity,
        base: {
          source: baseline.source,
          compiled: baseline.compiled,
          sha256: BASE_SHA,
          checks: baseline.checks,
          decision: baseline.decision,
        },
        compiled: { raw: candidate.raw, overlay: candidate.overlay },
        fixed: { fixture, projectedFixture, extraFixture },
        rows,
        comparisons,
        checks: { sha: sha(JSON.stringify(rows)), replay: rows.length },
      };
      writeFileSync(join(dir, "compare.json"), JSON.stringify(output) + "\n");
      console.log(
        JSON.stringify(
          rows.map((r) => [r.prep, r.role, r.seed, r.result, r.shadow.totals, r.shadow.p90]),
        ),
      );
    }
  } else if (mode === "interaction-fixed" || mode === "interaction") {
    const old = oldArms();
    const proj3 = await makeFlowProbe(join(tmp, "projection3"), (s) => decorate(s, true));
    const combo = await makeFlowProbe(join(tmp, "combo"), interactionDecorate);
    const fixture2 = projectionFixture(
      probe.core,
      combo.core,
      pressureSetup(prior.setups[0].setup),
    );
    const fixture3 = projectionFixture(probe.core, proj3.core);
    // Birth/reward/other type fixtures must be identical independent of pressure.
    assert.deepEqual(fixture2, fixture3);
    const pressure3 = pressureFixed(proj3.core, 3),
      pressure2 = pressureFixed(combo.core, 2);
    const checks = { fixture2, pressure3, pressure2, exposure: old.exposure };
    if (mode === "interaction-fixed") console.log(JSON.stringify(checks));
    else {
      assert.equal(proj3.overlay, old.record.compiled.overlay);
      const rows = [];
      for (const { p, pressure } of old.rows) {
        const setup = pressureSetup(prior.setups.find((x) => x.id === p.prep).setup);
        const o = observer(),
          extShadow = extension(p.candidate.result.end_tick),
          extPressure = extension(pressure.end_tick);
        const pd = { overflowDamage: 0, nonOverflowDamage: 0, downs: 0 };
        const r = observeRunFlow(combo.core, setup, p.role, p.seed, true, false, {
          ...o,
          replay: combo.core.runSim,
          event(...args) {
            o.event(...args);
            extShadow.event(...args);
            extPressure.event(...args);
            if (args[1] === 112) pd[args[4] ? "overflowDamage" : "nonOverflowDamage"] += args[2];
            if (args[1] === EV_DOWN) pd.downs++;
          },
        });
        for (const w of r.windows)
          assert.deepEqual(
            [w.enemyHpResidual, w.enemyCountResidual, w.allyHpResidual, w.guildResidual],
            [0, 0, 0, 0],
          );
        const totals = Object.fromEntries(
          FLOW_COLUMNS.map((k) => [k, r.windows.reduce((n, w) => n + w.flow[k], 0)]),
        );
        assert.equal(pd.overflowDamage + pd.nonOverflowDamage, totals.guildDrain);
        const row = { ...r, shadow: o.data(), combatTotals: totals };
        rows.push(
          interactionRow(
            p,
            pressure,
            row,
            pd,
            {
              afterShadow: extShadow.finish(r.result.end_tick),
              afterPressure: extPressure.finish(r.result.end_tick),
            },
            old.record,
          ),
        );
      }
      const result = {
        source: identity,
        inputs: {
          shadowSource: old.record.source.commit,
          shadowRecordSha: sha(readFileSync(shadowRecordPath, "utf8")),
          pressureSource: priorFlow.source.commit,
          pressureRowsSha: priorFlow.rows_sha256,
        },
        compiled: { raw: combo.raw, overlay: combo.overlay, projected3: proj3.overlay },
        fixed: checks,
        rows,
        checks: { sha: sha(JSON.stringify(rows)), replay: rows.length },
      };
      mkdirSync(interactionDir, { recursive: true });
      writeFileSync(join(interactionDir, "compare.json"), JSON.stringify(result) + "\n");
      console.log(
        JSON.stringify(
          rows.map((r) => [
            r.prep,
            r.role,
            r.seed,
            r.interaction,
            r.combo.end_tick,
            r.shadowExposure.p90,
            r.extensionData.afterShadow,
          ]),
        ),
      );
    }
  } else
    throw Error("expected fixed/observe/projection-fixed/compare/interaction-fixed/interaction");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
