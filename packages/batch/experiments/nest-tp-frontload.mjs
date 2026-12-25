// #519: current NORMAL stage4/5 reward economy, not the old #488/#495 preset.
// All patches and probes exist only in a disposable compiled copy.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import console from "node:console";
import { defaultContent, resolveTuning, TICKS_PER_SECOND as TPS } from "@g-iolite/core";
import { makeFlowProbe, observeRunFlow, summarize, compactRecord } from "./combat-flow.mjs";
import { measurementSource, SIMULATION_INPUT_PATHS } from "./measurement-source.mjs";
import { sha } from "./carry-comparison.mjs";

const priorPath = "packages/batch/records/measure-combat-flow.json";
const prior = JSON.parse(readFileSync(priorPath, "utf8"));
const dir = ".cache/519";
const roles = ["early", "delayed"];
const points = [1, 2, 3];
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return (s[Math.floor((s.length - 1) / 2)] + s[Math.floor(s.length / 2)]) / 2;
};
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const once = (s, a, b) => {
  assert.equal(s.split(a).length, 2, "compiled anchor changed: " + a);
  return s.replace(a, b);
};
function decorate(s, d = 0) {
  assert.equal(sha(s), prior.compiled.overlay, "#502 instrumentation unchanged");
  // The canonical gain has already been computed, with the canonical weight
  // floor. Recompute all marginal losses using that exact double truncation.
  s = once(
    s,
    "this.loot += gain;",
    `if(e.tier===0 && d.role===Role.Normal){
    const at=(bonus)=>Math.trunc(killLoot(e.kind,e.stage,this.destroyed,{...this.tuning,nest_loot_bonus:bonus})*w/1000);
    const baseline=at(30);
    this.eventSink?.(this.tickNum,121,gain,baseline,[1,2,3].map(p=>baseline-at(30-p)),e.kind,e.stage,w,this.destroyed);
  }else this.eventSink?.(this.tickNum,125,gain,Number(e.tier>0),0);
  this.loot += gain;`,
  );
  s = once(
    s,
    "const direct = this.setup.nestRewardTrial ? NEST_REWARD_TRIAL_CENTI : 0;",
    "const direct = " + d + "; this.eventSink?.(this.tickNum,123,nestID,this.loot,direct);",
  );
  s = once(
    s,
    "this.event3(EV_NEST_DESTROY, nestID, esc, direct);",
    "this.event3(EV_NEST_DESTROY, nestID, esc, direct); this.eventSink?.(this.tickNum,124,nestID,this.loot,direct);",
  );
  s = once(
    s,
    "this.recordSpend(quote.node, cost);",
    "this.recordSpend(quote.node, cost); this.eventSink?.(this.tickNum,122,quote.node,cost,this.loot,c.squad);",
  );
  s = once(
    s,
    "this.recordSpend(c.node === NodeName.Deploy ? NodeName.Deploy : tables.nodes[node].name, cost);",
    "this.recordSpend(c.node === NodeName.Deploy ? NodeName.Deploy : tables.nodes[node].name, cost); this.eventSink?.(this.tickNum,122,c.node === NodeName.Deploy ? NodeName.Deploy : tables.nodes[node].name,cost,this.loot,c.squad);",
  );
  s = once(
    s,
    "this.rec.loot_time_centi += this.tuning.loot_per_tick;",
    "this.rec.loot_time_centi += this.tuning.loot_per_tick; this.eventSink?.(this.tickNum,126,this.tuning.loot_per_tick,0,0);",
  );
  return s;
}
function checkSetup(setup, p = 0) {
  assert(
    !setup.nest_reward_trial &&
      !setup.nestRewardTrial &&
      !setup.front_renewal_trial &&
      !setup.guild_attack_trial &&
      !setup.nest_composition,
  );
  const t = resolveTuning(setup.tuning).tuning;
  assert.equal(t.nest_loot_bonus, 30);
  assert.equal(t.kill_loot_percent, 1000);
  if (!p) return setup;
  const next = { ...setup, tuning: { ...setup.tuning, nest_loot_bonus: 30 - p } };
  assert.deepEqual(resolveTuning(next.tuning).tuning, { ...t, nest_loot_bonus: 30 - p });
  return next;
}
function observe(p, d, replay) {
  let before = null,
    first = null,
    nextNest = null,
    nextPurchase = null,
    spent = 0,
    purchases = 0,
    normal = 0,
    apex = 0,
    other = 0,
    direct = 0;
  const diff = [0, 0, 0],
    window = {
      seconds: 60,
      observedTicks: null,
      normal: 0,
      apex: 0,
      other: 0,
      direct: 0,
      spent: 0,
      purchases: 0,
      time: 0,
    },
    hist = new Map();
  let endpoint,
    firstView = null,
    windowView = null;
  const inWindow = (t) => first !== null && t < first.tick + 60 * TPS;
  function event(t, k, a, b, c, kind, stage, w, n) {
    if (k === 121) {
      assert.equal(a, b - (p ? c[p - 1] : 0));
      normal += a;
      c.forEach((v, i) => {
        assert(Number.isSafeInteger(v) && v >= 0);
        diff[i] += v;
      });
      const key = [kind, stage, w, n].join("/");
      hist.set(key, (hist.get(key) ?? 0) + 1);
      if (inWindow(t)) window.normal += a;
    } else if (k === 125) {
      if (b) {
        apex += a;
        if (inWindow(t)) window.apex += a;
      } else {
        other += a;
        if (inWindow(t)) window.other += a;
      }
    } else if (k === 126) {
      if (inWindow(t)) window.time += a;
    } else if (k === 123) {
      assert.equal(before, null);
      before = { tick: t, nest: a, lootBefore: b, direct: c, spent, purchases };
    } else if (k === 124) {
      assert.equal(before.nest, a);
      assert.equal(before.tick, t);
      assert.equal(before.lootBefore + c, b);
      assert.equal(c, d);
      direct += c;
      if (!first) first = { ...before, lootAfter: b };
      else nextNest ??= t;
      if (inWindow(t)) window.direct += c;
      before = null;
    } else if (k === 122) {
      spent += b;
      purchases++;
      if (first) {
        nextPurchase ??= {
          tick: t,
          node: a,
          squad: kind,
          price: b,
          lootBefore: c + b,
          lootAfter: c,
        };
        if (inWindow(t)) {
          window.spent += b;
          window.purchases++;
        }
      }
    }
  }
  function view(v) {
    const state = () => ({
      tick: v.tick,
      tp: v.loot,
      depth: v.depth,
      guildHp: v.guild_durability,
      nests: v.nests_destroyed,
    });
    if (first && !firstView) firstView = state();
    if (first && v.tick <= first.tick + 60 * TPS) windowView = state();
  }
  const finish = (r) => {
    const rec = r.record;
    assert.equal(normal + apex + other, rec.loot_kills_centi);
    assert.equal(direct, rec.loot_nests_centi ?? 0);
    assert.equal(direct, d * r.nests_destroyed);
    assert.equal(spent, sum(rec.loot_spent.map((x) => x.loot_centi)));
    assert.equal(purchases, sum(rec.loot_spent.map((x) => x.count)));
    const gross = rec.loot_start_centi + rec.loot_time_centi + normal + apex + other + direct;
    assert.equal(Math.trunc((gross - spent) / 100), r.loot);
    if (first) window.observedTicks = Math.min(60 * TPS, r.end_tick - first.tick);
    endpoint = {
      gross,
      normal,
      apex,
      other,
      direct,
      spent,
      purchases,
      time: rec.loot_time_centi,
      start: rec.loot_start_centi,
      remainder: gross - spent,
    };
  };
  return {
    observer: { event, view, finish, ...(replay ? { replay } : {}) },
    data: () => ({
      first,
      nextNest,
      nextPurchase,
      firstView,
      windowView,
      window,
      endpoint,
      diff,
      killKindsStageWeightNests: [...hist.entries()].sort(),
    }),
  };
}
function freeze(rows) {
  // Prespecified before any candidate run. Do not use score, survival or a
  // held-out seed to choose the policy. Pool costs: both preparations share
  // the same pricing parameters, and keep a per-cell observation floor.
  const cells = prior.setups.flatMap((prep) =>
    roles.map((role) => {
      const all = rows.filter((r) => r.prep === prep.id && r.role === role);
      assert.equal(all.length, 3);
      return {
        prep: prep.id,
        role,
        total: all.length,
        nest: all.filter((r) => r.d.first).length,
        purchase: all.filter((r) => r.d.nextPurchase).length,
      };
    }),
  );
  const prices = rows.flatMap((r) => (r.d.nextPurchase ? [r.d.nextPurchase.price] : []));
  const nests = sum(rows.map((r) => r.result.nests));
  const totals = points.map((_, i) => sum(rows.map((r) => r.d.diff[i])));
  const averages = totals.map((v) => (nests ? v / nests : null));
  const m = median(prices);
  const eligible = m !== null && cells.every((c) => c.nest >= 2 && c.purchase >= 2);
  const p = eligible ? points.find((_, i) => averages[i] >= m && averages[i] <= 2 * m) : undefined;
  return {
    cells,
    nests,
    prices,
    totals,
    averages,
    medianCenti: m,
    eligible,
    policy: p
      ? {
          p,
          dTP: Math.floor(m / 100),
          dCenti: Math.floor(m / 100) * 100,
          unreturnedSameTrajectory: totals[p - 1] - nests * Math.floor(m / 100) * 100,
        }
      : null,
  };
}
// Fixed fixture payloads are plain JSON: assert that copying loses no type or field.
const fixtureCopy = (value) => {
  const copy = JSON.parse(JSON.stringify(value));
  assert.deepEqual(copy, value);
  return copy;
};
function fixed(core, p, d) {
  const normal = defaultContent().enemies.findIndex((e) => e.name === "normal");
  assert(normal >= 0);
  const rows = [];
  for (const { setup } of prior.setups) {
    const sim = core.newSim({ seed: 42, setup: checkSetup(setup, p) });
    const kill = (stage, w) => {
      const n = sim.addEnemy(normal, stage, sim.view().guild, w),
        e = sim.enemies[n],
        before = sim.loot;
      const hp = e.hp,
        atk = e.attack;
      sim.kill(e);
      return { gain: sim.loot - before, hp, atk };
    };
    const first = kill(0, 1000);
    assert.equal(first.gain, 1000);
    for (const n of sim.nests) if (!n.open) sim.openNest(n);
    sim.tickNum = sim.nextWindow - sim.tuning.window_decide_ahead;
    sim.decideWindow();
    const nest = sim.nests.find((n) => !n.destroyed && sim.pending.some((x) => x.nest === n.id));
    assert(nest);
    const pendingBefore = fixtureCopy(sim.pending);
    const liveBefore = fixtureCopy(sim.enemies);
    const before = sim.loot,
      recBefore = sim.rec.nests_destroyed.length;
    sim.destroyNest(nest);
    assert.equal(sim.loot - before, d);
    assert.equal(sim.rec.nests_destroyed.length, recBefore + 1);
    const after = sim.loot;
    sim.destroyNest(nest);
    assert.equal(sim.loot, after);
    assert.equal(sim.rec.nests_destroyed.length, recBefore + 1);
    assert(sim.pending.every((x) => x.nest !== nest.id));
    assert.deepEqual(
      sim.pending,
      pendingBefore.filter((x) => x.nest !== nest.id),
    );
    assert.deepEqual(sim.enemies, liveBefore);
    const second = kill(0, 1000),
      weighted = kill(3, 1250);
    assert.equal(second.gain, 1300 - 10 * p);
    assert.equal(weighted.gain, Math.trunc((2600 - 20 * p) * 1.25));
    sim.depth = 4;
    sim.announceApex(4, 0);
    sim.appearApexes();
    const apex = sim.enemies.find((e) => e.tier > 0);
    assert(apex);
    const lootBeforeApex = sim.loot;
    sim.kill(apex);
    const apexGain = sim.loot - lootBeforeApex;
    const rng = Object.fromEntries(
      Object.keys(sim)
        .filter((k) => k.startsWith("rng") && sim[k]?.state)
        .map((k) => [k, fixtureCopy(sim[k].state)]),
    );
    const oldTime = sim.rec.loot_time_centi;
    sim.step([]);
    assert.equal(sim.rec.loot_time_centi - oldTime, sim.tuning.loot_per_tick);
    rows.push({
      apexGain,
      rng,
      pendingBefore,
      first,
      second,
      weighted,
      nest: nest.id,
      direct: sim.rec.loot_nests_centi ?? 0,
      depth: sim.depth,
      gauge: sim.gauge,
      escalation: sim.rec.nests_destroyed[0].escalation,
      window: sim.windowLen,
      count: sim.countEsc,
      strong: sim.strongPct,
      enemyCount: sim.enemies.length,
      pending: sim.pending,
      time: sim.rec.loot_time_centi,
    });
  }
  return rows;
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
          ...[
            "nest-tp-frontload",
            "combat-flow",
            "squad-matchups",
            "carry-comparison",
            "base-pressure",
            "measurement-source",
          ].map((n) => "packages/batch/experiments/" + n + ".mjs"),
        ],
        manifest: dir + "/source.txt",
      }).sourceObjects();
const tmp = mkdtempSync(join(dir, "overlay-"));
try {
  const base = await makeFlowProbe(join(tmp, "base"), (s) => decorate(s));
  assert.equal(base.raw, prior.compiled.raw);
  if (mode === "fixed") {
    const c = await makeFlowProbe(join(tmp, "fixture"), (s) => decorate(s, 100));
    const a = fixed(base.core, 0, 0),
      b = fixed(c.core, 1, 100);
    const comparable = (row) => ({
      ...row,
      direct: 0,
      second: { ...row.second, gain: 0 },
      weighted: { ...row.weighted, gain: 0 },
    });
    assert.deepEqual(a.map(comparable), b.map(comparable));
    console.log(JSON.stringify({ base: a, trial: b }));
  } else if (mode === "explore") {
    const rows = [];
    for (const prep of prior.setups)
      for (const role of roles) {
        const selected = [];
        for (const seed of [1, 2, 3]) {
          const o = observe(0, 0);
          const result = observeRunFlow(
            base.core,
            checkSetup(prep.setup),
            role,
            seed,
            true,
            seed === 1 && role === "early",
            o.observer,
          );
          for (const w of result.windows)
            assert.deepEqual(
              [w.enemyHpResidual, w.enemyCountResidual, w.allyHpResidual, w.guildResidual],
              [0, 0, 0, 0],
            );
          selected.push(result);
          rows.push({ prep: prep.id, ...result, d: o.data() });
        }
        const expected = prior.summaries.find(
          (r) => r.prep === prep.id && r.mode === "normal" && r.group === 1 && r.role === role,
        );
        assert.deepEqual(
          compactRecord({
            summaries: [{ prep: prep.id, mode: "normal", role, group: 1, ...summarize(selected) }],
            pairs: [],
          }).summaries[0],
          expected,
        );
      }
    const decision = freeze(rows);
    const r = {
      source: identity,
      compiled: { raw: base.raw, overlay: base.overlay },
      group: 1,
      rows,
      checks: { sha: sha(JSON.stringify(rows)), replay: rows.length },
      decision,
    };
    writeFileSync(join(dir, "explore.json"), JSON.stringify(r) + "\n");
    console.log(JSON.stringify(decision));
  } else throw Error("expected fixed or explore");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
