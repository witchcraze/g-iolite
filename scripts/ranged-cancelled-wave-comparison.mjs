// #577: one isolated diagnostic pair of existing ideas, not a product flag
// combination. The #557 nominal/instance wrapper/fixed fixtures are reused
// below without importing that driver's top-level historical measurements.
// Only the current rules33 credit(nest, 0) signature and absent trial flag are
// checked additionally. This never changes the uploaded core or bot.
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  newSim,
  defaultContent,
  Role,
  EV_NEST_DESTROY,
  EV_SPAWN,
  EV_ENEMY_HIT,
  EV_KILL,
  EV_ARRIVE,
  EV_REVIVE,
  RULES_VERSION,
  TICKS_PER_SECOND as TPS,
  createViewBuffer,
} from "@g-iolite/core";
import { stage4JobSetup } from "@g-iolite/core/meta";
import { JobTier } from "@g-iolite/core/content";
import { createRunBot } from "@g-iolite/bots";
import { resolveSetupPreset } from "@g-iolite/session";
import { botSeed, botSeedStr } from "../packages/batch/dist/index.js";
import {
  measurementSource,
  SIMULATION_INPUT_PATHS,
  SESSION_PRESET_INPUT_PATHS,
} from "../packages/batch/experiments/measurement-source.mjs";
assert.equal(process.argv.length, 2);
assert.equal(RULES_VERSION, 33);
const dir = ".cache/577";
mkdirSync(dir, { recursive: true });
const oldWrapper = "packages/batch/experiments/cancelled-wave-value.mjs";
const oldRanged = "packages/batch/records/measure-ranged-standoff.json";
const oldPayout = "packages/batch/records/measure-cancelled-wave-payout.json";
const source = measurementSource({
  inputPaths: [
    ...SIMULATION_INPUT_PATHS,
    ...SESSION_PRESET_INPUT_PATHS,
    "packages/session/src",
    oldWrapper,
    oldRanged,
    oldPayout,
    "packages/batch/experiments/measurement-source.mjs",
    "scripts/ranged-cancelled-wave-comparison.mjs",
  ],
  manifest: dir + "/source-objects.txt",
}).sourceObjects();
const prior = JSON.parse(readFileSync(oldRanged, "utf8"));
const normal = stage4JobSetup(JobTier.Bronze);
const preps = [{ setup: normal }]; // #557 fixed fixtures only
const setup = resolveSetupPreset("ranged_standoff_trial");
assert.deepEqual(setup, {
  ...normal,
  nest_composition: true,
  enemy_kinds: ["normal", "strong", "fast", "ranged"],
  ranged_standoff_trial: "standoff",
});
assert.equal(setup.cancelled_wave_payout_trial, undefined);
assert.throws(
  () => newSim({ seed: 1, setup: { ...setup, cancelled_wave_payout_trial: true } }),
  /separate playtest/,
);
const roles = ["early", "delayed"],
  seeds = [1, 101],
  botName = "skilled_human";
const kinds = defaultContent().enemies;
const sum = (xs, f) => xs.reduce((n, x) => n + f(x), 0);
const sha = (x) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const clone = (x) => JSON.parse(JSON.stringify(x));
const name = (k) => kinds[k].name;
const index = (n) => kinds.findIndex((x) => x.name === n);
const spent = (s) => sum(s.rec.loot_spent, (x) => x.loot_centi);
const rng = (s) =>
  Object.fromEntries(
    Object.entries(s)
      .filter(([k, v]) => k.startsWith("rng") && v !== undefined)
      .map(([k, v]) => [k, clone(v)]),
  );
// Exact current killLoot and weight application. It is nominal at the
// destruction's PRE-credit stage/counter; future enemy stage is not known.
function nominal(kind, stage, destroyed, t, weight) {
  assert.equal(kinds[kind].role, Role.Normal);
  const base = (1 + Math.trunc(stage / 3)) * (kinds[kind].loot ?? 0);
  const gain = Math.trunc(
    (base * (100 + t.nest_loot_bonus * destroyed) * t.kill_loot_percent) / 100,
  );
  return weight === 1000 ? gain : Math.trunc((gain * weight) / 1000);
}
function attach(sim, payout = false, measured = false) {
  assert(
    !sim.setup.cancelledWavePayoutTrial && !sim.setup.nestRewardTrial,
    "existing trial flags must be absent",
  );
  const rows = [];
  const purchases = [];
  let active = null;
  if (payout) {
    assert(!sim.setup.nestRewardTrial, "trial mixing");
    const credit = sim.credit,
      event3 = sim.event3;
    sim.credit = function (nest, direct = 0) {
      assert.equal(direct, 0, "existing direct payout disabled");
      assert(active && active.nest === nest && !active.credited);
      active.credited = true;
      const amount = active.nominalTP;
      assert(Number.isSafeInteger(amount) && amount >= 0);
      this.loot += amount;
      if (amount > 0) this.rec.loot_nests_centi = (this.rec.loot_nests_centi ?? 0) + amount;
      return credit.call(this, nest, direct);
    };
    sim.event3 = function (kind, a, b, c) {
      if (kind === EV_NEST_DESTROY) {
        assert(active && active.credited && active.nest === a && !active.emitted && c === 0);
        active.emitted = true;
        return event3.call(this, kind, a, b, active.nominalTP);
      }
      return event3.call(this, kind, a, b, c);
    };
  }
  const actual = { ordinaryKills: 0, ordinaryTP: 0, apexKills: 0, apexTP: 0, otherTP: 0 };
  const destroy = sim.destroyNest,
    kill = sim.kill,
    command = sim.command;
  sim.kill = function (e) {
    const before = this.rec.loot_kills_centi;
    const r = kill.call(this, e);
    const earned = this.rec.loot_kills_centi - before;
    if (e.tier > 0) {
      actual.apexKills++;
      actual.apexTP += earned;
    } else if (kinds[e.kind].role === Role.Normal) {
      actual.ordinaryKills++;
      actual.ordinaryTP += earned;
    } else actual.otherTP += earned;
    return r;
  };
  sim.command = function (i, c) {
    const buy = c.type === "buy";
    const before = buy ? spent(this) : 0;
    const accepted = this.rec.commands_accepted;
    const result = command.call(this, i, c);
    if (buy && this.rec.commands_accepted > accepted) {
      const purchase = {
        tick: this.tickNum,
        squad: c.squad,
        node: c.node,
        priceCenti: spent(this) - before,
      };
      if (measured) purchases.push(purchase);
      for (const row of rows) if (row.nextBuy === null) row.nextBuy = purchase;
    }
    return result;
  };
  sim.destroyNest = function (n) {
    if (n.destroyed) return destroy.call(this, n);
    const stage = this.stage(),
      destroyed = this.destroyed;
    const target = this.pending.filter((p) => p.nest === n.id);
    const other = this.pending.filter((p) => p.nest !== n.id);
    const existing = [...this.enemies];
    const waves = target.map((p) => {
      const perKind = {};
      for (const kind of p.kinds) {
        const k = name(kind),
          r = (perKind[k] ??= { heads: 0, nominalTP: 0 });
        r.heads++;
        r.nominalTP += nominal(kind, stage, destroyed, this.tuning, p.weight);
      }
      return {
        tick: p.tick,
        weight: p.weight,
        heads: p.kinds.length,
        kinds: perKind,
        nominalTP: sum(Object.values(perKind), (x) => x.nominalTP),
      };
    });
    const row = {
      nest: n.id,
      tick: this.tickNum,
      stage,
      destroyed,
      depth: this.depth,
      lootBefore: this.loot,
      pendingWaves: waves.length,
      heads: sum(waves, (w) => w.heads),
      weight: sum(waves, (w) => w.heads * w.weight),
      nominalTP: sum(waves, (w) => w.nominalTP),
      ordinaryTPBefore: actual.ordinaryTP,
      apexTPBefore: actual.apexTP,
      existingFromOrigin: existing.filter((e) => e.nest === n.id).length,
      waves,
      nextBuy: null,
    };
    const directBefore = this.rec.loot_nests_centi ?? 0;
    assert(!active);
    if (payout) active = { nest: n.id, nominalTP: row.nominalTP, credited: false, emitted: false };
    const result = destroy.call(this, n);
    if (payout) {
      assert(active.credited && active.emitted);
      active = null;
    }
    assert.equal(this.destroyed, destroyed + 1);
    assert.equal(this.pending.length, other.length);
    for (let i = 0; i < other.length; i++) assert.strictEqual(this.pending[i], other[i]);
    assert.equal(this.enemies.length, existing.length);
    for (let i = 0; i < existing.length; i++) assert.strictEqual(this.enemies[i], existing[i]);
    assert(!this.pending.some((p) => p.nest === n.id));
    const paid = payout ? row.nominalTP : 0;
    assert.equal(this.loot, row.lootBefore + paid, "direct TP only");
    assert.equal((this.rec.loot_nests_centi ?? 0) - directBefore, paid);
    if (measured) {
      row.paidTPCenti = paid;
      row.purchaseIndex = purchases.length;
    }
    rows.push(row);
    return result;
  };
  return { rows, actual, purchases };
}
function fixed(payout = false, check = false) {
  const setup = preps[0].setup;
  const events = [];
  const s = newSim({ seed: 1, setup }, check ? (...args) => events.push(args) : undefined),
    o = attach(s, payout);
  s.depth = 7;
  s.destroyed = 2;
  s.tickNum = 40;
  const n = s.nests[0],
    other = s.nests[1],
    empty = s.nests[2];
  // A due wave is really spawned before destruction, not counted as still due.
  const pending = (nest, tick, kindIDs, weight) => ({
    ...s.newSpawn(nest, tick, false, kindIDs.length, 0, weight),
    kinds: kindIDs,
  });
  const a = pending(n, 40, [index("normal")], 1000),
    b = pending(n, 41, [index("strong"), index("fast")], 1250),
    c = pending(other, 42, [index("normal")], 1000);
  s.pending.push(a, b, c);
  s.spawnDue();
  assert(s.enemies.some((e) => e.nest === n.id));
  const existing = s.enemies.filter((e) => e.nest === n.id).length;
  const actualBefore = s.loot,
    escBefore = s.destroyed;
  s.destroyNest(n);
  assert.equal(o.rows.length, 1);
  const row = o.rows[0];
  assert.equal(row.existingFromOrigin, existing);
  assert.equal(row.heads, 2);
  assert.equal(row.weight, 2500);
  assert.equal(row.stage, 6);
  assert.equal(row.destroyed, escBefore);
  assert.equal(
    row.nominalTP,
    nominal(index("strong"), 6, 2, s.tuning, 1250) + nominal(index("fast"), 6, 2, s.tuning, 1250),
  );
  assert.equal(s.loot, actualBefore + (payout ? row.nominalTP : 0));
  assert.strictEqual(s.pending[0], c);
  s.destroyNest(n);
  assert.equal(o.rows.length, 1);
  s.destroyNest(empty);
  assert.equal(o.rows.length, 2);
  assert.equal(o.rows[1].heads, 0);
  assert.equal(o.rows[1].nominalTP, 0);
  // Both cancelled origins share the same next real purchase opportunity,
  // not two extra purchases or two payouts.
  const quote = s.view().squads[0].upgrade_cost * 100;
  s.command(0, { tick: s.tickNum, type: "buy", squad: 1, node: "upgrade" });
  assert.equal(row.nextBuy.priceCenti, quote);
  assert.deepEqual(o.rows[1].nextBuy, row.nextBuy);
  // Verify formula including two-step integer truncation against real kill.
  const checks = [];
  for (const kind of ["normal", "strong", "fast", "ranged"])
    for (const weight of [1000, 1250]) {
      const k = newSim({ seed: 1, setup });
      k.depth = 7;
      k.destroyed = 2;
      const obs = attach(k),
        e = k.enemies[k.addEnemy(index(kind), 6, k.guild, weight)];
      const expected = nominal(index(kind), 6, 2, k.tuning, weight);
      k.kill(e);
      assert.equal(obs.actual.ordinaryTP, expected);
      checks.push({ kind, stage: 6, destroyed: 2, weight, expected });
    }
  // Natural retirement never enters destroyNest or awards active credit.
  const natural = newSim({
    seed: 1,
    setup: {
      ...setup,
      nest_composition: true,
      guild_attack_trial: true,
      front_renewal_trial: true,
    },
  });
  const nat = attach(natural, payout),
    waiting = natural.nests[0];
  natural.tickNum = 2;
  waiting.renewal = { nest: waiting.id, notice_tick: 0, stop_reservations_at: 1 };
  natural.renewingNest = waiting;
  const loot = natural.loot,
    d = natural.destroyed;
  natural.updateFrontRenewal();
  assert(waiting.destroyed);
  assert.equal(waiting.renewal.end_kind, "natural");
  assert.equal(nat.rows.length, 0);
  assert.equal(natural.loot, loot);
  assert.equal(natural.destroyed, d);
  const fixedResult = {
    canceled: row,
    zero: o.rows[1],
    killPriceChecks: checks,
    naturalExcluded: true,
  };
  if (!check) return fixedResult;
  const boundaries = [];
  for (const depth of [3, 4])
    for (const destroyed of [0, 1]) {
      const c = newSim({ seed: 1, setup }),
        o = attach(c, payout);
      c.depth = depth;
      c.destroyed = destroyed;
      const kind = index("normal"),
        weight = 1333,
        stage = c.stage(),
        target = c.nests[0];
      const pending = {
        ...c.newSpawn(target, c.tickNum + 1, false, 2, 0, weight),
        kinds: [kind, kind],
      };
      c.pending.push(pending);
      const comparison = newSim({ seed: 1, setup });
      comparison.depth = depth;
      comparison.destroyed = destroyed;
      const e = comparison.enemies[comparison.addEnemy(kind, stage, comparison.guild, weight)];
      comparison.kill(e);
      const expected = comparison.rec.loot_kills_centi * 2;
      const before = c.loot;
      c.destroyNest(target);
      assert.equal(o.rows[0].nominalTP, expected);
      assert.equal(c.loot - before, payout ? expected : 0);
      boundaries.push({ stage, destroyed, weight, heads: 2, expected });
    }
  return {
    ...fixedResult,
    boundaries,
    state: {
      loot: s.loot,
      direct: s.rec.loot_nests_centi ?? 0,
      record: s.result().record,
      depth: s.depth,
      gauge: s.gauge,
      score: s.result().score,
      kills: s.kills,
      rng: rng(s),
      countEsc: s.countEsc,
      windowLen: s.windowLen,
      strongPct: s.strongPct,
      pending: clone(s.pending),
      enemies: clone(s.enemies),
      events,
    },
  };
}
function eventDigest() {
  const h = createHash("sha256");
  let count = 0;
  return {
    sink: (...args) => {
      h.update(JSON.stringify(args) + "\n");
      count++;
    },
    end: () => ({ count, sha256: h.digest("hex") }),
  };
}

const fixedControl = fixed(false, true),
  fixedPayout = fixed(true, true);
assert.equal(fixedControl.canceled.nominalTP, fixedPayout.canceled.nominalTP);
assert.deepEqual(fixedControl.killPriceChecks, fixedPayout.killPriceChecks);
assert.deepEqual(fixedControl.boundaries, fixedPayout.boundaries);
const expected = clone(fixedControl.state);
expected.loot += fixedControl.canceled.nominalTP;
expected.direct = fixedControl.canceled.nominalTP;
expected.record.loot_nests_centi = expected.direct;
const creditEvent = expected.events.find(
  (e) => e[1] === EV_NEST_DESTROY && e[2] === fixedControl.canceled.nest,
);
assert(creditEvent && creditEvent[4] === 0);
creditEvent[4] = expected.direct;
assert.deepEqual(fixedPayout.state, expected, "only TP/record/credit event in fixed pair");

function battleObserver(digest) {
  const ids = new Set(),
    targetJobs = new Map(),
    targetHits = new Map();
  const d = {
    firstSpawn: null,
    firstHit: null,
    firstForecast: null,
    forecastPeak: 0,
    spawned: 0,
    killed: 0,
    arrivals: 0,
    hitCount: 0,
    rawHit: 0,
    presenceTicks: 0,
    downs: 0,
    naturalRevives: 0,
    paidRevives: 0,
    grossTP: 0,
    apexes: [],
    byJob: {},
  };
  const b = { totalEnemyHits: 0, totalEnemyRaw: 0, netHpLoss: 0, netHpGain: 0 };
  let beforeHP = new Map();
  return {
    d,
    b,
    event(tick, kind, a, v, c) {
      digest.sink(tick, kind, a, v, c);
      if (kind === EV_SPAWN && name(v >> 8) === "ranged") {
        ids.add(a);
        d.spawned++;
        d.firstSpawn ??= tick;
      }
      if (kind === EV_ENEMY_HIT) {
        b.totalEnemyHits++;
        b.totalEnemyRaw += c;
        if (ids.has(a)) {
          d.hitCount++;
          d.rawHit += c;
          d.firstHit ??= tick;
          const hits = targetHits.get(v) ?? [0, 0];
          hits[0]++;
          hits[1] += c;
          targetHits.set(v, hits);
        }
      }
      if (kind === EV_KILL && ids.has(a)) d.killed++;
      if (kind === EV_ARRIVE && ids.has(a)) d.arrivals++;
      if (kind === EV_REVIVE) {
        if (v === 1) d.paidRevives++;
        else d.naturalRevives++;
      }
    },
    before(v) {
      beforeHP = new Map(v.adventurers.map((a) => [a.id, a.hp]));
    },
    after(v) {
      for (const a of v.adventurers) {
        targetJobs.set(a.id, a.job);
        const old = beforeHP.get(a.id);
        if (old !== undefined) {
          b.netHpLoss += Math.max(0, old - a.hp);
          b.netHpGain += Math.max(0, a.hp - old);
        }
      }
      let count = 0;
      for (const m of v.markers) {
        assert.equal(
          Object.values(m.kind_counts).reduce((a, b) => a + b, 0),
          m.count,
        );
        count += m.kind_counts.ranged ?? 0;
      }
      d.forecastPeak = Math.max(d.forecastPeak, count);
      if (count) d.firstForecast ??= v.tick;
      d.presenceTicks += v.enemies.filter((e) => e.kind === "ranged").length;
    },
    finish(r) {
      d.downs = r.record.downs;
      d.grossTP = r.record.loot_time_centi + r.record.loot_kills_centi;
      d.apexes = r.record.apexes;
      for (const [id, [hits, raw]] of targetHits) {
        const job = targetJobs.get(id);
        assert(job);
        const row = (d.byJob[job] ??= [0, 0]);
        row[0] += hits;
        row[1] += raw;
      }
      assert(d.killed + d.arrivals <= d.spawned);
    },
  };
}
function play(role, seed, payout) {
  const cfg = { seed, setup },
    digest = eventDigest(),
    battle = battleObserver(digest);
  const bot = createRunBot(botName, setup, botSeed(1, botName));
  const sim = newSim(cfg, battle.event),
    obs = attach(sim, payout, true);
  bot.useTerrain?.(sim.terrainView());
  const buffer = createViewBuffer(),
    windows = [];
  let redirected = 0,
    submitted = 0;
  function snapshot(label) {
    const r = sim.rec,
      direct = r.loot_nests_centi ?? 0,
      spentCenti = spent(sim),
      grossCenti = r.loot_start_centi + r.loot_time_centi + r.loot_kills_centi + direct;
    assert.equal(grossCenti - spentCenti, sim.loot, "TP ledger residual");
    const v = sim.viewInto(buffer);
    windows.push({
      label,
      tick: sim.tick(),
      depth: sim.depth,
      nests: sim.destroyed,
      kills: sim.kills,
      score: sim.result().score,
      ordinaryTPCenti: obs.actual.ordinaryTP,
      apexTPCenti: obs.actual.apexTP,
      otherTPCenti: obs.actual.otherTP,
      directTPCenti: direct,
      startTPCenti: r.loot_start_centi,
      timeTPCenti: r.loot_time_centi,
      grossCenti,
      spentCenti,
      purchases: sum(r.loot_spent, (x) => x.count),
      balanceCenti: sim.loot,
      guildHP: sim.guildHP,
      apexLoss: sim.guildApexLoss,
      intrusionLoss: sim.guildIntrusionLoss,
      ordinaryArrivals: r.arrivals,
      downs: r.downs,
      rangedSpawned: battle.d.spawned,
      rangedHits: battle.d.hitCount,
      rangedRaw: battle.d.rawHit,
      ...battle.b,
      living: v.adventurers.filter((a) => !a.downed).length,
      allyHP: v.adventurers.reduce((n, a) => n + (a.downed ? 0 : a.hp), 0),
    });
  }
  while (!sim.over()) {
    const v = sim.viewInto(buffer);
    battle.before(v);
    let commands = bot.act(v);
    if (role === "delayed" && v.tick < 3 * 60 * TPS)
      commands = commands.map((c) => {
        if (
          (c.type === "move" || c.type === "run") &&
          c.point &&
          (c.point.x !== v.guild.x || c.point.y !== v.guild.y)
        ) {
          redirected++;
          return { ...c, point: { ...v.guild } };
        }
        return c;
      });
    submitted += commands.length;
    sim.step(commands);
    battle.after(sim.viewInto(buffer));
    if ([60, 180, 300].some((seconds) => sim.tick() === seconds * TPS)) snapshot("common");
    const first = obs.rows[0];
    if (first && !windows.some((w) => w.label === "after-first")) snapshot("after-first");
    if (first && sim.tick() === first.tick + 60 * TPS) snapshot("first+60s");
  }
  snapshot("end");
  const result = sim.result(),
    inputs = sim.inputs(),
    eventHash = digest.end(),
    r = result.record;
  battle.finish(result);
  assert.equal(obs.rows.length, result.nests_destroyed);
  assert.deepEqual(
    obs.rows.map((x) => [x.nest, x.tick]),
    r.nests_destroyed.map((x) => [x.nest, x.tick]),
  );
  assert.equal(obs.actual.ordinaryTP + obs.actual.apexTP + obs.actual.otherTP, r.loot_kills_centi);
  assert.equal(submitted, inputs.length);
  assert.equal(submitted, r.commands_accepted + r.rejected.length);
  const cleanDigest = eventDigest(),
    clean = newSim(cfg, cleanDigest.sink),
    cleanObs = payout ? attach(clean, true, true) : null;
  let i = 0;
  while (!clean.over()) {
    const start = i;
    while (i < inputs.length && inputs[i].tick === clean.tick()) i++;
    clean.step(inputs.slice(start, i));
  }
  assert.deepEqual(clean.result(), result);
  assert.deepEqual(clean.inputs(), inputs);
  assert.deepEqual(rng(clean), rng(sim));
  assert.deepEqual(cleanDigest.end(), eventHash);
  if (payout) {
    assert.deepEqual(cleanObs.rows, obs.rows);
    assert.deepEqual(cleanObs.purchases, obs.purchases);
    assert.deepEqual(cleanObs.actual, obs.actual);
  }
  const outcome = {
    won: result.won,
    end_tick: result.end_tick,
    score: result.score,
    depth: result.depth,
    nests: result.nests_destroyed,
    kills: result.kills,
    accepted: r.commands_accepted,
    rejected: r.rejected.length,
    tpSpent: spent(sim),
    tpPurchases: sum(r.loot_spent, (x) => x.count),
  };
  const nominalTP = sum(obs.rows, (x) => x.nominalTP),
    paidTPCenti = r.loot_nests_centi ?? 0;
  assert.equal(paidTPCenti, payout ? nominalTP : 0);
  if (!payout) {
    const old = prior.pairs.find(
      (p) => p.prep === "bronze-stage4" && p.role === role && p.seed === seed,
    ).candidate;
    for (const key of Object.keys(outcome))
      assert.deepEqual(
        outcome[key],
        old.outcome[key],
        "#534 real-value mismatch " + role + "/" + seed + "/" + key,
      );
    for (const key of Object.keys(battle.d))
      assert.deepEqual(
        battle.d[key],
        old.ranged[key],
        "#534 ranged mismatch " + role + "/" + seed + "/" + key,
      );
    assert.equal(battle.b.totalEnemyRaw, old.totals.allyRawDamage, "#534 all enemy raw");
    assert.equal(r.arrivals, old.totals.contacts, "#534 ordinary contacts");
  }
  const first = obs.rows[0],
    firstWindow = first
      ? obs.purchases
          .slice(first.purchaseIndex)
          .filter((x) => x.tick >= first.tick && x.tick < first.tick + 60 * TPS)
      : [];
  return {
    role,
    seed,
    payout,
    botName,
    botSeed: botSeedStr(1, botName),
    redirected,
    submitted,
    inputsSHA: sha(inputs),
    eventHash,
    outcome,
    resultHash: result.hash,
    resultSHA: sha(result),
    replayExact: true,
    ranged: battle.d,
    combat: battle.b,
    actual: obs.actual,
    nominalTP,
    paidTPCenti,
    heads: sum(obs.rows, (x) => x.heads),
    nests: obs.rows.map((x) => [
      x.nest,
      x.tick,
      x.stage,
      x.destroyed,
      x.depth,
      x.lootBefore,
      x.pendingWaves,
      x.heads,
      x.weight,
      x.nominalTP,
      x.paidTPCenti,
      x.ordinaryTPBefore,
      x.apexTPBefore,
      x.existingFromOrigin,
      x.nextBuy,
      x.waves.map((w) => [w.tick, w.weight, w.heads, w.nominalTP]),
    ]),
    first60: first
      ? {
          complete: result.end_tick >= first.tick + 60 * TPS,
          purchases: firstWindow.length,
          spentCenti: sum(firstWindow, (x) => x.priceCenti),
        }
      : null,
    windows,
  };
}
// Validate all four actual historical controls before any payout arm.
const controls = roles.flatMap((role) => seeds.map((seed) => play(role, seed, false)));
const rows = controls.map((control) => ({
  control,
  candidate: play(control.role, control.seed, true),
}));
const measurement = {
  source: { ...source, rules: RULES_VERSION, node: process.version },
  setup,
  seeds,
  roles,
  oldControlMatches: controls.length,
  fixed: {
    nominal: fixedControl.canceled.nominalTP,
    heads: fixedControl.canceled.heads,
    zero: fixedControl.zero.nominalTP,
    checks: fixedControl.killPriceChecks,
    boundaries: fixedControl.boundaries,
    naturalExcluded: true,
    onlyTPRecordEvent: true,
  },
  nestCols: [
    "nest",
    "tick",
    "stage",
    "destroyedBefore",
    "depth",
    "lootBeforeCenti",
    "pendingWaves",
    "heads",
    "weightMilli",
    "nominalTPCenti",
    "paidTPCenti",
    "actualOrdinaryTPBefore",
    "actualApexTPBefore",
    "existingFromOrigin",
    "nextBuy",
    "waves",
  ],
  waveCols: ["dueTick", "weightMilli", "heads", "nominalTPCenti"],
  rows,
  rowsSHA256: sha(rows),
};
const bytes = JSON.stringify(measurement) + "\n";
writeFileSync(dir + "/observation.json", bytes);
console.log(
  JSON.stringify({
    pairs: rows.length,
    rowsSHA256: measurement.rowsSHA256,
    observationSHA256: createHash("sha256").update(bytes).digest("hex"),
  }),
);
