// #553: observational only. Wrap individual compiled Sim methods; never
// patch product code, mutate a live reservation, or credit hypothetical loot.
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  newSim,
  defaultContent,
  Role,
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
function attach(sim) {
  const rows = [];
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
    const result = destroy.call(this, n);
    assert.equal(this.destroyed, destroyed + 1);
    assert.equal(this.pending.length, other.length);
    for (let i = 0; i < other.length; i++) assert.strictEqual(this.pending[i], other[i]);
    assert.equal(this.enemies.length, existing.length);
    for (let i = 0; i < existing.length; i++) assert.strictEqual(this.enemies[i], existing[i]);
    assert(!this.pending.some((p) => p.nest === n.id));
    assert.equal(this.loot, row.lootBefore, "ordinary credit gives no direct TP");
    rows.push(row);
    return result;
  };
  return { rows, actual };
}
function fixed() {
  const setup = preps[0].setup;
  const s = newSim({ seed: 1, setup }),
    o = attach(s);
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
  assert.equal(s.loot, actualBefore);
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
  const nat = attach(natural),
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
  return { canceled: row, zero: o.rows[1], killPriceChecks: checks, naturalExcluded: true };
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
function play(p, role, seed) {
  const setup = p.setup,
    cfg = { seed, setup };
  assert.equal(setup.nest_composition, undefined);
  assert.equal(setup.nest_reward_trial, undefined);
  const botName = setup.ultimate_jobs?.length ? "ultimate_skilled_human" : "skilled_human";
  const bot = createRunBot(botName, setup, botSeed(1, botName)),
    events = eventDigest();
  const sim = newSim(cfg, events.sink),
    obs = attach(sim);
  bot.useTerrain?.(sim.terrainView());
  const buf = createViewBuffer();
  let redirected = 0;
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
  }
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
  assert.deepEqual(old, previous.slice(0, 11), "prior normal #506 outcome changed");
  return {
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
}
const cases = fixed();
if (process.argv[2] === "fixed") console.log(JSON.stringify(cases));
else {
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
