// #314 only: one isolated 10% ordinary attack candidate, no product changes.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import process from "node:process";
import console from "node:console";
import { createRunBot } from "@g-iolite/bots";
import { stage4JobSetup, stage5AbilitySetup } from "@g-iolite/core/meta";
import { JobTier } from "@g-iolite/core/content";
import { botSeed, botSeedStr } from "../dist/index.js";
import { measurementSource, SIMULATION_INPUT_PATHS } from "./measurement-source.mjs";

const driver = "packages/batch/experiments/streetlight-strike.mjs";
const oldPath = "packages/batch/records/measure-streetlight-overlap.json";
const historical = JSON.parse(readFileSync(oldPath, "utf8"));
const { preparations, roles, seeds } = historical;
assert.deepEqual(
  preparations.map((p) => p.setup),
  [stage4JobSetup(JobTier.Bronze), stage5AbilitySetup(1)],
);
assert.deepEqual(roles, ["road", "early"]);
assert.deepEqual(seeds, [1, 101]);
const hash = (x) =>
  createHash("sha256")
    .update(typeof x === "string" ? x : JSON.stringify(x))
    .digest("hex");
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const targetRadii = [];
// Exact rational floor, at experiment startup only. No per-strike float or BigInt.
for (let num = 800n, den = 1n; ; num *= 85n, den *= 100n) {
  const r = Number(num / den);
  targetRadii.push(r);
  if (!r) break;
}
const radiusAt = (n) => targetRadii[n] ?? 0;
const within = (p, q, r) => (p.x - q.x) ** 2 + (p.y - q.y) ** 2 <= r * r;
function band(lamps, p, tick, apex) {
  const r = radiusAt(apex);
  let n = 0;
  for (const l of lamps) {
    if (l.on <= tick && within(p, l, r) && ++n === 2) return 2;
  }
  return n;
}
const cache = ".cache/314-strike";
mkdirSync(cache, { recursive: true });
const tmp = mkdtempSync(join(process.cwd(), cache, "compiled-"));
const file = join(tmp, "dist/sim.js");
cpSync("packages/core/dist", join(tmp, "dist"), { recursive: true });
cpSync("packages/core/package.json", join(tmp, "package.json"));
const original = readFileSync(file, "utf8");
function once(text, anchor, replacement) {
  assert.equal(text.split(anchor).length, 2, "changed compiled anchor " + anchor);
  return text.replace(anchor, replacement);
}
let overlay = once(
  original,
  "const dmg = hitDamage(a.attack, st, tables.enemies[e.kind].tag);",
  "const dmg = this.expOverlapStrike(a, hitDamage(a.attack, st, tables.enemies[e.kind].tag), 'enemy');",
);
overlay = once(
  overlay,
  "const dmg = hitDamage(a.attack, st, Tag.Nest);",
  "const dmg = this.expOverlapStrike(a, hitDamage(a.attack, st, Tag.Nest), 'nest');",
);
writeFileSync(file, overlay);
const core = await import(pathToFileURL(join(tmp, "dist/index.js")).href);
const { ENEMY_NORMAL } = await import(pathToFileURL(join(tmp, "dist/params.js")).href);

const accumulator = () => ({
  strikes: 0,
  overlap: 0,
  base: 0,
  applied: 0,
  overlapBase: 0,
  overlapApplied: 0,
});
function observe(cfg, candidate) {
  const events = createHash("sha256");
  let eventCount = 0,
    raw = 0,
    effective = 0,
    sim;
  const lamps = [],
    byKind = { enemy: accumulator(), nest: accumulator() };
  const event = (...args) => {
    events.update(JSON.stringify(args) + "\n");
    eventCount++;
    const [tick, kind, a, b, c] = args;
    if (kind === core.EV_NEST_DESTROY) {
      const nest = sim.nests.find((n) => n.id === a);
      assert(nest?.destroyed);
      assert(!lamps.some((l) => l.id === a), "duplicate lamp");
      lamps.push({ id: a, x: nest.pos.x, y: nest.pos.y, on: tick + 1 });
    } else if (kind === core.EV_NEST_RETIRE) {
      assert(!lamps.some((l) => l.id === a), "natural end never creates lamp");
    } else if (kind === core.EV_ENEMY_HIT) {
      const i = sim.advs.findIndex((x) => x.id === b);
      assert(i >= 0 && !sim.advs[i].downed);
      raw += c;
      const actual = Math.min(c, Math.max(0, sim.advs[i].hp - (sim.advDmg[i] - c)));
      assert(actual >= 0 && actual <= c);
      effective += actual;
    }
  };
  sim = core.newSim(cfg, event);
  sim.expOverlapStrike = (a, dmg, kind) => {
    assert(Number.isSafeInteger(dmg) && dmg >= 0);
    const lit = band(lamps, a.pos, sim.tickNum, sim.apexStanding) === 2;
    const applied = candidate && lit ? Math.trunc((dmg * 110) / 100) : dmg;
    assert(Number.isSafeInteger(applied) && applied >= dmg);
    const m = byKind[kind];
    m.strikes++;
    m.base += dmg;
    m.applied += applied;
    if (lit) {
      m.overlap++;
      m.overlapBase += dmg;
      m.overlapApplied += applied;
    }
    return applied;
  };
  const stats = () => ({ enemy: { ...byKind.enemy }, nest: { ...byKind.nest }, raw, effective });
  return {
    sim,
    lamps,
    event,
    stats,
    end: () => ({ count: eventCount, sha256: events.digest("hex") }),
  };
}

// One local controlled engagement, same actual attack loop, with artificial
// positions/ready cooldowns/HP (not a waveform or normal run).
function fixed() {
  assert.deepEqual(targetRadii.slice(0, 5), [800, 680, 578, 491, 417]);
  assert.equal(
    band(
      [
        { x: 0, y: 0, on: 2 },
        { x: 1200, y: 0, on: 3 },
      ],
      { x: 600, y: 0 },
      2,
      0,
    ),
    1,
  );
  assert.equal(
    band(
      [
        { x: 0, y: 0, on: 2 },
        { x: 1200, y: 0, on: 3 },
      ],
      { x: 600, y: 0 },
      3,
      0,
    ),
    2,
  );
  assert.equal(
    band(
      [
        { x: 0, y: 0, on: 2 },
        { x: 1200, y: 0, on: 3 },
      ],
      { x: 600, y: 0 },
      3,
      2,
    ),
    0,
  );
  assert.equal(
    band(
      [
        { x: 0, y: 0, on: 2 },
        { x: 1360, y: 0, on: 2 },
      ],
      { x: 680, y: 0 },
      2,
      1,
    ),
    2,
  );
  assert.equal(
    band(
      [
        { x: 0, y: 0, on: 2 },
        { x: 1360, y: 0, on: 2 },
      ],
      { x: 681, y: 0 },
      2,
      1,
    ),
    1,
  );
  function volley(candidate, count, next, apex = 0, nestOnly = false) {
    const base = core.defaultSetup();
    const setup = {
      ...base,
      squad_jobs: ["mage", "priest"],
      start: [
        { squad: 1, job: "mage" },
        { squad: 2, job: "priest" },
      ],
      abilities: [{ job: "mage", ability: nestOnly ? "snipe" : "fireball" }],
      no_boss: true,
      tuning: {
        terrain_land_count: 0,
        start_open_nests: 3,
        max_open_nests: 4,
        carry_max_targets: 1,
      },
    };
    const o = observe({ seed: 1, setup }, candidate),
      s = o.sim;
    s.tickNum = 600;
    for (const n of s.nests) n.pos = { x: 3000, y: 3000 };
    // Only actual destroyNest path can create a lamp.
    for (let i = 0; i < count; i++) {
      const n = s.nests[i];
      assert(n);
      n.pos = { x: i === 1 ? 1200 : 0, y: 0 };
      s.destroyNest(n);
    }
    const before = o.lamps.length;
    // A synthetic EV_NEST_RETIRE notification is ignored by the observer.
    o.event(600, core.EV_NEST_RETIRE, 999, 0, 0);
    assert.equal(o.lamps.length, before);
    s.tickNum += next ? 1 : 0;
    s.apexStanding = apex;
    for (const a of s.advs) {
      a.pos = { x: 600, y: 0 };
      a.arrived = true;
    }
    const mage = s.advs[0],
      priest = s.advs[1];
    mage.hp = Math.trunc(mage.maxHP / 2);
    mage.cooldown = 0;
    priest.cooldown = 99;
    priest.healCD = 0;
    let small, large, nest;
    if (nestOnly) {
      nest = s.nests.find((n) => !n.destroyed);
      nest.open = true;
      nest.hp = nest.maxHP = 100000;
      nest.pos = { x: 610, y: 0 };
    } else {
      small = s.enemies[s.addEnemy(ENEMY_NORMAL, 0, { x: 610, y: 0 })];
      large = s.enemies[s.addEnemy(ENEMY_NORMAL, 0, { x: 620, y: 0 })];
      for (const [e, hp] of [
        [small, 1],
        [large, 100000],
      ]) {
        e.hp = e.maxHP = hp;
        e.attack = 0;
        e.cooldown = 99;
        e.stride = 0;
      }
    }
    s.computeStats();
    s.buildAliveCache();
    s.anyAdvMoved = false;
    const hp = mage.hp;
    s.attack();
    const st = o.stats();
    assert.equal(st[nestOnly ? "nest" : "enemy"].strikes, 1);
    if (!nestOnly) {
      const damage = st.enemy.applied;
      assert.equal(100000 - large.hp, damage - 1 + Math.trunc((damage * s.st[0].splashPct) / 100));
    }
    return {
      st,
      largeLoss: large ? 100000 - large.hp : 0,
      nestLoss: nest ? 100000 - nest.hp : 0,
      healed: mage.hp - hp,
      mageAttack: mage.attack,
      cooldown: mage.cooldown,
      priestCooldown: priest.healCD,
      smallKilled: small ? small.hp <= 0 : false,
    };
  }
  const base = volley(false, 2, true);
  const active = volley(true, 2, true);
  for (const off of [
    volley(true, 0, true),
    volley(true, 1, true),
    volley(true, 2, false),
    volley(true, 2, true, 2),
  ]) {
    assert.equal(off.st.enemy.overlap, 0);
    assert.equal(off.st.enemy.applied, base.st.enemy.applied);
    assert.equal(off.largeLoss, base.largeLoss);
  }
  const three = volley(true, 3, true);
  assert.deepEqual(three, active);
  assert.equal(active.st.enemy.overlap, 1);
  assert.equal(active.st.enemy.applied, Math.trunc((base.st.enemy.base * 110) / 100));
  assert(active.largeLoss > base.largeLoss && base.smallKilled && active.smallKilled);
  assert(base.healed > 0);
  for (const k of ["healed", "mageAttack", "cooldown", "priestCooldown"])
    assert.equal(active[k], base[k]);
  const baseNest = volley(false, 2, true, 0, true),
    activeNest = volley(true, 2, true, 0, true);
  assert.equal(activeNest.nestLoss, Math.trunc((baseNest.nestLoss * 110) / 100));
  assert.equal(activeNest.nestLoss, activeNest.st.nest.applied);
  assert.equal(baseNest.nestLoss, baseNest.mageAttack * 2, "tag multiplier before light");
  function technique(candidate) {
    const setup = {
      ...preparations[1].setup,
      tuning: { ...preparations[1].setup.tuning, start_open_nests: 3, max_open_nests: 4 },
    };
    const o = observe({ seed: 1, setup }, candidate),
      s = o.sim;
    s.tickNum = 600;
    for (let i = 0; i < 2; i++) {
      s.nests[i].pos = { x: 600 * i, y: 0 };
      s.destroyNest(s.nests[i]);
    }
    s.tickNum = 601;
    const a = s.advs[0];
    a.pos = { x: 300, y: 0 };
    a.arrived = true;
    const e = s.enemies[s.addEnemy(ENEMY_NORMAL, 0, { x: 310, y: 0 })];
    e.hp = e.maxHP = 100000;
    assert.equal(band(o.lamps, a.pos, s.tickNum, s.apexStanding), 2);
    s.command(0, { tick: 601, type: core.CommandType.Ultimate, squad: 1 });
    const cast = s.result().record.ultimates?.at(-1);
    assert(cast && cast.effective_total > 0);
    assert.equal(o.stats().enemy.strikes + o.stats().nest.strikes, 0);
    return { cast, hp: e.hp };
  }
  const tech = technique(false);
  assert.deepEqual(technique(true), tech);
  return {
    radii: targetRadii,
    base,
    active,
    baseNest,
    activeNest,
    noSameTick: true,
    noNaturalLamp: true,
    threeSameAsTwo: true,
    singleAndPressureOff: true,
    healAndCooldownUnchanged: true,
    techniqueUnchanged: tech,
  };
}

function outcome(s) {
  const r = s.result(),
    rec = r.record;
  return {
    hash: r.hash,
    won: r.won,
    end_tick: r.end_tick,
    depth: r.depth,
    score: r.score,
    nests: r.nests_destroyed,
    kills: r.kills,
    accepted: rec.commands_accepted,
    rejected: rec.rejected.length,
    tpSpent: sum(rec.loot_spent.map((x) => x.loot_centi)),
    tpPurchases: sum(rec.loot_spent.map((x) => x.count)),
  };
}
const rng = (s) =>
  Object.fromEntries(Object.entries(s).filter(([k, v]) => k.startsWith("rng") && v !== undefined));
function snapshot(o) {
  const s = o.sim,
    r = s.result(),
    rec = r.record;
  return {
    tick: s.tick(),
    strikes: o.stats(),
    guildHP: Math.max(0, s.guildHP),
    guildApexLoss: s.guildApexLoss,
    guildIntrusionLoss: s.guildIntrusionLoss,
    living: s.advs.filter((a) => !a.downed).length,
    downs: rec.downs,
    arrivals: rec.arrivals,
    spawned: rec.spawned,
    enemyHP: sum(s.enemies.map((e) => e.hp)),
    apexKills: r.apex_kills,
    kills: r.kills,
    nests: r.nests_destroyed,
    depth: r.depth,
    score: r.score,
    tpCenti: s.loot,
    timedTP: rec.loot_time_centi,
    killTP: rec.loot_kills_centi,
    spentTP: sum(rec.loot_spent.map((x) => x.loot_centi)),
    purchases: sum(rec.loot_spent.map((x) => x.count)),
  };
}
function play(p, role, seed, candidate) {
  const setup = p.setup,
    cfg = { seed, setup };
  for (const flag of [
    "nest_composition",
    "nest_reward_trial",
    "cancelled_wave_payout_trial",
    "front_renewal_trial",
    "guild_attack_trial",
    "ranged_standoff_trial",
  ])
    assert(!setup[flag]);
  const name =
    role === "road"
      ? "hold_roads"
      : setup.ultimate_jobs?.length
        ? "ultimate_skilled_human"
        : "skilled_human";
  const o = observe(cfg, candidate),
    s = o.sim,
    bot = createRunBot(name, setup, botSeed(1, name)),
    view = core.createViewBuffer(),
    windows = [];
  bot.useTerrain?.(s.terrainView());
  while (!s.over()) {
    s.step(bot.act(s.viewInto(view)));
    if (!s.over() && [600, 1800, 3000].includes(s.tick())) windows.push(snapshot(o));
  }
  const final = snapshot(o),
    result = s.result(),
    inputs = s.inputs(),
    eventDigest = o.end();
  const clean = observe(cfg, candidate);
  let i = 0;
  const replayWindows = [];
  while (!clean.sim.over()) {
    const start = i;
    while (i < inputs.length && inputs[i].tick === clean.sim.tick()) i++;
    clean.sim.step(inputs.slice(start, i));
    if (!clean.sim.over() && [600, 1800, 3000].includes(clean.sim.tick()))
      replayWindows.push(snapshot(clean));
  }
  assert.equal(i, inputs.length);
  assert.deepEqual(clean.sim.result(), result);
  assert.deepEqual(clean.sim.inputs(), inputs);
  assert.deepEqual(clean.end(), eventDigest);
  assert.deepEqual(rng(clean.sim), rng(s));
  assert.deepEqual(snapshot(clean), final);
  assert.deepEqual(replayWindows, windows);
  assert.deepEqual(clean.lamps, o.lamps);
  assert.deepEqual(
    o.lamps.map((l) => [l.id, l.on - 1]),
    result.record.nests_destroyed.map((n) => [n.nest, n.tick]),
  );
  const row = {
    prep: p.id,
    role,
    seed,
    botName: name,
    botSeed: botSeedStr(1, name),
    candidate,
    outcome: outcome(s),
    inputsSHA: hash(inputs),
    eventDigest,
    lamps: o.lamps,
    windows,
    final,
  };
  if (!candidate) {
    const prior = historical.rows.find(
      (x) => x.prep === p.id && x.role === role && x.seed === seed,
    );
    assert(prior);
    for (const k of ["outcome", "inputsSHA", "eventDigest", "botName", "botSeed"])
      assert.deepEqual(row[k], prior[k], "#571 " + k);
    assert.deepEqual(
      row.lamps,
      prior.lamps.map((l) => ({ id: l.id, x: l.x, y: l.y, on: l.on })),
    );
    assert.equal(final.strikes.raw, sum(prior.nominal.rawDamage));
    assert.equal(final.strikes.effective, sum(prior.nominal.effectiveDamage));
    assert.equal(final.strikes.enemy.base, final.strikes.enemy.applied);
    assert.equal(final.strikes.nest.base, final.strikes.nest.applied);
  }
  return row;
}
try {
  const fixture = fixed();
  if (process.argv[2] === "fixed") console.log(JSON.stringify(fixture));
  else {
    assert.equal(process.argv[2], "compare");
    const prov = measurementSource({
      inputPaths: [
        ...SIMULATION_INPUT_PATHS,
        driver,
        oldPath,
        "packages/batch/experiments/measurement-source.mjs",
      ],
      manifest: cache + "/source.txt",
    });
    const source = prov.sourceObjects(),
      rows = [];
    for (const p of preparations)
      for (const role of roles)
        for (const seed of seeds)
          for (const candidate of [false, true]) rows.push(play(p, role, seed, candidate));
    const measured = {
      source: {
        ...source,
        node: process.version,
        rules: core.RULES_VERSION,
        compiledSHA: hash(original),
        overlaySHA: hash(overlay),
      },
      fixture,
      preparations,
      roles,
      seeds,
      rows,
      rowsSHA: hash(rows),
      replays: 16,
      definitions: {
        effect:
          "Only actual ordinary main enemy/nest strike after tag damage at post-movement attacker position; 2+ previously actively defeated sites (following tick), integer target R=floor(800*85^standing/100^standing), floor 110% one time. Carry/splash use increased main damage through existing logic. No additional multipliers, heal, ultimate, stats, burn, pressure, TP, enemy, RNG or product rules changed.",
        exposure:
          "Primary strike count only, base/applied raw pre-carry/splash, not effective dealt damage. Later kills, down, income and health are actual outcomes; common windows only while alive. Candidate replay uses same isolated wrapper, not ordinary replay.",
        limits:
          "8 paired preparations as #571, no human trial, no other radius/bonus or new seeds, no formal values adopted. Integer target not renderer interpolation, no overlap area calculation.",
      },
    };
    const raw = JSON.stringify(measured) + "\n";
    // Write both upfront, before a fragile cloud teardown. The compact keeps
    // actual paired per-run endpoints and common windows, not the full events.
    const paired = [];
    for (let i = 0; i < rows.length; i += 2) {
      const a = rows[i],
        b = rows[i + 1];
      assert(
        !a.candidate && b.candidate && a.prep === b.prep && a.role === b.role && a.seed === b.seed,
      );
      paired.push({
        prep: a.prep,
        role: a.role,
        seed: a.seed,
        results: [a.outcome, b.outcome],
        exposure: [a.final.strikes, b.final.strikes],
        commonTicks: a.windows
          .filter((x) => b.windows.some((y) => y.tick === x.tick))
          .map((x) => x.tick),
        changed: a.outcome.hash !== b.outcome.hash,
      });
    }
    const compact = {
      issue: 314,
      source: measured.source,
      reproduction: {
        node: process.version,
        commands: [
          "npm ci --engine-strict=false",
          "npx --no-install tsc -b packages/batch",
          "node " + driver + " compare",
        ],
        note: "Exact source and Node version for full raw SHA; use same source with Docker Node26 for numerical/rows comparison. The script writes raw.json and compact.json in .cache/314-strike.",
      },
      definitions: measured.definitions,
      fixture,
      preparations,
      roles,
      seeds,
      rowsSHA: measured.rowsSHA,
      rawSHA: hash(raw),
      replays: 16,
      paired,
      rows: rows.map((x) => ({ ...x, lamps: x.lamps.length })),
    };
    writeFileSync(cache + "/raw.json", raw);
    writeFileSync(cache + "/compact.json", JSON.stringify(compact) + "\n");
    console.log(
      JSON.stringify({
        source: measured.source,
        rawSHA: hash(raw),
        rowsSHA: measured.rowsSHA,
        paired,
      }),
    );
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
