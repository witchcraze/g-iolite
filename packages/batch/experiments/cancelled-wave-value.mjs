// #553: default observational only. #557: explicit isolated payout mode.
// Wrap individual compiled Sim methods; never patch product code or reservations.
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  newSim,
  defaultContent,
  Role,
  EV_NEST_DESTROY,
  RULES_VERSION,
  TICKS_PER_SECOND as TPS,
  createViewBuffer,
} from "@g-iolite/core";
import { stage4JobSetup, stage5AbilitySetup } from "@g-iolite/core/meta";
import { JobTier } from "@g-iolite/core/content";
import { createRunBot } from "@g-iolite/bots";
import { botSeed, botSeedStr } from "../dist/index.js";
import { measurementSource, SIMULATION_INPUT_PATHS } from "./measurement-source.mjs";

const driver = "packages/batch/experiments/cancelled-wave-value.mjs";
const basePath = "packages/batch/records/measure-combat-flow.json";
const priorPath = "packages/batch/records/measure-overflow-pressure.json";
const prior = JSON.parse(readFileSync(priorPath, "utf8"));
const preps = JSON.parse(readFileSync(basePath, "utf8")).setups;
assert.deepEqual(
  preps.map((x) => x.setup),
  [stage4JobSetup(JobTier.Bronze), stage5AbilitySetup(1)],
);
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
  const rows = [];
  const purchases = [];
  let active = null;
  if (payout) {
    assert(!sim.setup.nestRewardTrial, "trial mixing");
    const credit = sim.credit,
      event3 = sim.event3;
    sim.credit = function (nest) {
      assert(active && active.nest === nest && !active.credited);
      active.credited = true;
      const amount = active.nominalTP;
      assert(Number.isSafeInteger(amount) && amount >= 0);
      this.loot += amount;
      if (amount > 0) this.rec.loot_nests_centi = (this.rec.loot_nests_centi ?? 0) + amount;
      return credit.call(this, nest);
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
function play(p, role, seed, mode = "observe") {
  const measured = mode !== "observe",
    payout = mode === "payout";
  const setup = p.setup,
    cfg = { seed, setup };
  assert.equal(setup.nest_composition, undefined);
  assert.equal(setup.nest_reward_trial, undefined);
  const botName = setup.ultimate_jobs?.length ? "ultimate_skilled_human" : "skilled_human";
  const bot = createRunBot(botName, setup, botSeed(1, botName)),
    events = eventDigest();
  const sim = newSim(cfg, events.sink),
    obs = attach(sim, payout, measured);
  bot.useTerrain?.(sim.terrainView());
  const buf = createViewBuffer();
  let redirected = 0;
  const windows = [];
  function snapshot(label) {
    const r = sim.rec;
    const direct = r.loot_nests_centi ?? 0;
    const spentCenti = spent(sim),
      purchases = sum(r.loot_spent, (x) => x.count);
    const grossCenti = r.loot_start_centi + r.loot_time_centi + r.loot_kills_centi + direct;
    assert.equal(grossCenti - spentCenti, sim.loot, "TP ledger residual");
    windows.push({
      label,
      tick: sim.tick(),
      depth: sim.depth,
      nests: sim.destroyed,
      kills: sim.kills,
      ordinaryTPCenti: obs.actual.ordinaryTP,
      apexTPCenti: obs.actual.apexTP,
      otherTPCenti: obs.actual.otherTP,
      directTPCenti: direct,
      startTPCenti: r.loot_start_centi,
      timeTPCenti: r.loot_time_centi,
      grossCenti,
      spentCenti,
      purchases,
      balanceCenti: sim.loot,
      guildHP: sim.guildHP,
      apexLoss: sim.guildApexLoss,
      intrusionLoss: sim.guildIntrusionLoss,
    });
  }
  while (!sim.over()) {
    const v = sim.viewInto(buf);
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
    sim.step(commands);
    if (measured) {
      if ([60, 180, 300].some((seconds) => sim.tick() === seconds * TPS)) snapshot("common");
      const first = obs.rows[0];
      if (first && !windows.some((w) => w.label === "after-first")) snapshot("after-first");
      if (first && sim.tick() === first.tick + 60 * TPS) snapshot("first+60s");
    }
  }
  if (measured) snapshot("end");
  const result = sim.result(),
    inputs = sim.inputs(),
    digest = events.end();
  assert.equal(obs.rows.length, result.nests_destroyed);
  assert.deepEqual(
    obs.rows.map((r) => [r.nest, r.tick]),
    result.record.nests_destroyed.map((r) => [r.nest, r.tick]),
  );
  assert.equal(
    obs.actual.ordinaryTP + obs.actual.apexTP + obs.actual.otherTP,
    result.record.loot_kills_centi,
  );
  const cleanEvents = eventDigest(),
    clean = newSim(cfg, cleanEvents.sink);
  const cleanObs = payout ? attach(clean, true, measured) : null;
  let i = 0;
  while (!clean.over()) {
    const start = i;
    while (i < inputs.length && inputs[i].tick === clean.tick()) i++;
    clean.step(inputs.slice(start, i));
  }
  assert.deepEqual(clean.result(), result, "observer changed Result");
  assert.deepEqual(clean.inputs(), inputs, "observer changed inputs");
  assert.deepEqual(rng(clean), rng(sim), "observer changed random state");
  assert.deepEqual(cleanEvents.end(), digest, "observer changed event stream");
  if (payout) {
    assert.deepEqual(cleanObs.rows, obs.rows, "payout replay rows");
    assert.deepEqual(cleanObs.purchases, obs.purchases, "payout replay purchases");
  }
  const r = result.record;
  const previous = prior.paired_rows.find(
    (x) => x[0] === p.id && x[1] === role && x[2] === seed,
  )[3];
  const old = [
    result.won,
    result.end_tick,
    result.score,
    result.depth,
    result.nests_destroyed,
    result.kills,
    r.commands_accepted,
    r.rejected.length,
    sum(r.loot_spent, (x) => x.loot_centi),
    sum(r.loot_spent, (x) => x.count),
    result.hash,
  ];
  if (!payout) assert.deepEqual(old, previous.slice(0, 11), "prior normal #506 outcome changed");
  const legacy = {
    prep: p.id,
    role,
    seed,
    botName,
    botSeed: botSeedStr(1, botName),
    redirected,
    inputsSHA: sha(inputs),
    digest,
    result: {
      won: result.won,
      end_tick: result.end_tick,
      score: result.score,
      depth: result.depth,
      nests: result.nests_destroyed,
      kills: result.kills,
      hash: result.hash,
      record: r,
    },
    actual: obs.actual,
    rows: obs.rows,
    nominalTP: sum(obs.rows, (x) => x.nominalTP),
    heads: sum(obs.rows, (x) => x.heads),
    weight: sum(obs.rows, (x) => x.weight),
  };
  if (!measured) return legacy;
  assert.equal(r.loot_nests_centi ?? 0, payout ? legacy.nominalTP : 0);
  // #553 recorded projection, excluding new-only paid field.
  const projected = {
    prep: p.id,
    role,
    seed,
    botName,
    botSeed: legacy.botSeed,
    redirected,
    inputsSHA: legacy.inputsSHA,
    digest,
    outcome: old,
    actual: obs.actual,
    nominalTP: legacy.nominalTP,
    heads: legacy.heads,
    weight: legacy.weight,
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
      x.ordinaryTPBefore,
      x.apexTPBefore,
      x.existingFromOrigin,
      x.nextBuy,
      x.waves.map((w) => [w.tick, w.weight, w.heads, w.kinds, w.nominalTP]),
    ]),
  };
  const first = obs.rows[0];
  const firstWindow = first
    ? obs.purchases
        .slice(first.purchaseIndex)
        .filter((x) => x.tick >= first.tick && x.tick < first.tick + 60 * TPS)
    : [];
  return {
    ...projected,
    arm: mode,
    paidTPCenti: r.loot_nests_centi ?? 0,
    perNestPaidTPCenti: obs.rows.map((x) => x.paidTPCenti),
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
const cases = fixed();
if (process.argv[2] === "fixed") console.log(JSON.stringify(cases));
else if (process.argv[2] === "payout-fixed" || process.argv[2] === "payout") {
  const controlFixed = fixed(false, true),
    paid = fixed(true, true);
  assert.equal(controlFixed.canceled.nominalTP, paid.canceled.nominalTP);
  assert.deepEqual(controlFixed.killPriceChecks, paid.killPriceChecks);
  assert.deepEqual(controlFixed.boundaries, paid.boundaries);
  const expected = clone(controlFixed.state);
  expected.loot += controlFixed.canceled.nominalTP;
  expected.direct = controlFixed.canceled.nominalTP;
  expected.record.loot_nests_centi = expected.direct;
  const creditEvent = expected.events.find(
    (e) => e[1] === EV_NEST_DESTROY && e[2] === controlFixed.canceled.nest,
  );
  assert(creditEvent && creditEvent[4] === 0);
  creditEvent[4] = expected.direct;
  assert.deepEqual(paid.state, expected, "only direct loot/record/event changes in fixed pair");
  if (process.argv[2] === "payout-fixed")
    console.log(JSON.stringify({ control: controlFixed, paid }));
  else {
    const comparisonPath = "packages/batch/records/measure-cancelled-wave-value.json";
    const prior553 = JSON.parse(readFileSync(comparisonPath, "utf8"));
    const prov = measurementSource({
      inputPaths: [
        ...SIMULATION_INPUT_PATHS,
        driver,
        basePath,
        priorPath,
        comparisonPath,
        "packages/batch/experiments/measurement-source.mjs",
      ],
      manifest: ".cache/557/source.txt",
    });
    const source = prov.sourceObjects(),
      rows = [];
    assert.equal(RULES_VERSION, 32);
    for (const p of preps)
      for (const role of ["early", "delayed"])
        for (const seed of [1, 101]) {
          const control = play(p, role, seed, "control");
          const priorRow = prior553.rows.find(
            (x) => x.prep === p.id && x.role === role && x.seed === seed,
          );
          const legacy = Object.fromEntries(Object.keys(priorRow).map((k) => [k, control[k]]));
          assert.deepEqual(legacy, priorRow, "prior #553 projection");
          const candidate = play(p, role, seed, "payout");
          rows.push({ control, candidate });
        }
    console.log(
      JSON.stringify({
        source: { ...source, node: process.version, rules: RULES_VERSION },
        fixed: { control: controlFixed, paid },
        rows,
        rowsSHA: sha(rows),
        replays: 16,
      }),
    );
  }
} else {
  const prov = measurementSource({
    inputPaths: [
      ...SIMULATION_INPUT_PATHS,
      driver,
      basePath,
      priorPath,
      "packages/batch/experiments/measurement-source.mjs",
    ],
    manifest: ".cache/553/source.txt",
  });
  const source = prov.sourceObjects();
  const rows = [];
  assert.equal(RULES_VERSION, 32);
  for (const p of preps)
    for (const role of ["early", "delayed"])
      for (const seed of [1, 101]) rows.push(play(p, role, seed));
  console.log(
    JSON.stringify({
      source: { ...source, node: process.version, rules: RULES_VERSION },
      fixed: cases,
      preps,
      rows,
      rowsSHA: sha(rows),
      cleanReplays: 8,
    }),
  );
}
