// #523: baseline observation of a second, uncapped-by-Hikui threat gauge.
// Never apply speculative stats in this script; product state/hash stay intact.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import console from "node:console";
import { defaultContent, MAX_DEPTH, TICKS_PER_SECOND as TPS } from "@g-iolite/core";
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
function decorate(s) {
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
  const pending = structuredClone(sim.pending),
    old = sim.enemies.map((e) => [e.stage, e.hp, e.attack, e.weight]);
  const rng = () =>
    Object.fromEntries(
      Object.keys(sim)
        .filter((k) => k.startsWith("rng") && sim[k]?.state)
        .map((k) => [k, structuredClone(sim[k].state)]),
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
  for (const [_t, _k, stage, shadow, weight, hp, hypHp, atk, hypAtk] of events) {
    assert.equal(stage, sim.stage());
    assert.equal(shadow, 4);
    assert(weight > 0);
    assert(hypHp >= hp && hypAtk >= atk);
  }
  const modestBirths = events.length;
  const nextPending = structuredClone(sim.pending);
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
  for (const [_t, _k, stage, shadow, weight, hp, hypHP, atk, hypAtk] of events.slice(
    modestBirths,
  )) {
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
mkdirSync(dir, { recursive: true });
const mode = process.argv[2];
const identity =
  mode === "fixed"
    ? null
    : measurementSource({
        inputPaths: [
          ...SIMULATION_INPUT_PATHS,
          priorPath,
          priorFlowPath,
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
  } else throw Error("expected fixed/observe");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
