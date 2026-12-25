// #314: isolated candidate / exposure probe. Production sources, rules,
// rendering, bot View and ordinary play are unmodified.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import process from "node:process";
import console from "node:console";
import { runSim, RULES_VERSION, TICKS_PER_MINUTE, within } from "@g-iolite/core";
import { resolveSetupPreset } from "@g-iolite/session";
import { botSeed, longestGap } from "../packages/batch/dist/index.js";
import {
  measurementSource,
  SIMULATION_INPUT_PATHS,
  SESSION_PRESET_INPUT_PATHS,
} from "../packages/batch/experiments/measurement-source.mjs";

const phase = process.argv[2] ?? "exposure";
assert(["fixed", "exposure", "compare"].includes(phase));
const cache = ".cache/314",
  path = "scripts/streetlight-probe.mjs";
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
const radius = 800,
  visitRadius = 200,
  mitigation = 10;
const groups = [
    [1, 2],
    [101, 102],
  ],
  roles = ["gather_mix", "hold_roads", "skilled_human", "apprentice_all"];
const preparations = {
  bronze: resolveSetupPreset("jobs_bronze"),
  gold: resolveSetupPreset("jobs_gold"),
};
for (const s of Object.values(preparations))
  assert(
    !s.front_renewal_trial && !s.nest_reward_trial && !s.guild_attack_trial && !s.nest_composition,
  );
const sha = (x) =>
  createHash("sha256")
    .update(typeof x === "string" ? x : JSON.stringify(x))
    .digest("hex");
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const read = (p) => readFileSync(p, "utf8");
const write = (p, x) => writeFileSync(p, JSON.stringify(x) + "\n");
const d2 = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
function once(s, a, b) {
  assert.equal(s.split(a).length, 2, "changed anchor " + a);
  return s.replace(a, b);
}
mkdirSync(cache, { recursive: true });
const dir = mkdtempSync(join(process.cwd(), cache, "isolated-"));
const packageDir = (p) => join(dir, "node_modules/@g-iolite", p);
for (const p of ["core", "bots"]) {
  mkdirSync(packageDir(p), { recursive: true });
  cpSync("packages/" + p + "/dist", join(packageDir(p), "dist"), { recursive: true });
  cpSync("packages/" + p + "/package.json", join(packageDir(p), "package.json"));
}
const file = join(packageDir("core"), "dist/sim.js"),
  original = read(file);
const patched = once(
  original,
  "const dmg = Math.trunc((e.attack * this.takenPM[t]) / 1000);",
  "const rawDamage = Math.trunc((e.attack * this.takenPM[t]) / 1000);\n                const dmg = this.expLightDamage?.(t, rawDamage) ?? rawDamage;",
);
writeFileSync(file, patched);
const core = await import(pathToFileURL(join(packageDir("core"), "dist/index.js")).href);
const bots = await import(pathToFileURL(join(packageDir("bots"), "dist/index.js")).href);
const terrain = await import(pathToFileURL(join(packageDir("core"), "dist/terrain.js")).href);
const { tables, ENEMY_HEAVY, ENEMY_FORTRESS, ENEMY_BOSS, ENEMY_NORMAL } = await import(
  pathToFileURL(join(packageDir("core"), "dist/params.js")).href
);
const simInput = () => ({
  source: {
    ...source,
    rules: RULES_VERSION,
    node: process.version,
    compiled_sha256: sha(original),
    overlay_sha256: sha(patched),
  },
  preparations,
  groups,
  roles,
  radius,
  visitRadius,
  mitigation,
  reproduction: {
    checkout: source.commit,
    host: provenance.hostCommand,
    commands: [
      "npm ci --engine-strict=false",
      "npx --no-install tsc -b packages/batch packages/session",
      "node scripts/streetlight-probe.mjs exposure",
      "node scripts/streetlight-probe.mjs compare",
    ],
  },
});

// A conservative route probe: actual ordinary route-field, only if its center
// path and candidate endpoint stay within the existing home leash. Cache
// geometry within this run, never change the product terrain cache.
function routeFor(s, e, lamp) {
  const leash = tables.enemies[e.kind].leash;
  if (!within(e.home, lamp.pos, leash) || !within(e.home, e.pos, leash)) return undefined;
  if (s.terrain.flat) return { field: null };
  const from = terrain.cellOf(e.pos.x, e.pos.y),
    to = terrain.cellOf(lamp.pos.x, lamp.pos.y);
  const field = new terrain.Field(s.terrain, to, [from]);
  if (!field.reachable(from)) return undefined;
  let cell = from,
    n = 0;
  while (cell !== to) {
    if (++n > 14400) return undefined;
    cell = field.next[cell];
    if (
      cell < 0 ||
      !within(e.home, { x: terrain.cellCenterX(cell), y: terrain.cellCenterY(cell) }, leash)
    )
      return undefined;
  }
  return { field };
}
function instrument(seed, setup, mode) {
  assert(["base", "buff", "move", "extinguish"].includes(mode));
  const lamps = new Map(),
    visits = new Map(),
    reachablePairs = new Set(),
    triedPairs = new Set(),
    heavyIds = new Set();
  const m = {
    lampTicks: 0,
    livingTicks: 0,
    litTicks: 0,
    litHits: 0,
    rawLit: 0,
    appliedLit: 0,
    rawAll: 0,
    appliedAll: 0,
    effectiveAll: 0,
    preventedLit: 0,
    healActual: 0,
    heavyTicks: 0,
    heavyEligibleTicks: 0,
    selected: 0,
    arrived: 0,
    abandoned: 0,
    peakNearHP: 0,
    peakLamps: 0,
    quietCombat: 0,
  };
  let lastCombat = 0,
    s;
  const event = (tick, kind) => {
    if (
      [
        core.EV_ADV_HIT,
        core.EV_ADV_HIT_NEST,
        core.EV_ENEMY_HIT,
        core.EV_KILL,
        core.EV_NEST_DESTROY,
        core.EV_GUILD_HIT,
      ].includes(kind)
    ) {
      m.quietCombat = Math.max(m.quietCombat, tick - lastCombat);
      lastCombat = tick;
    }
  };
  s = core.newSim({ seed, setup }, event);
  const active = (tick = s.tickNum) =>
    [...lamps.values()].filter((l) => l.on <= tick && l.off === null);
  const inLamp = (p) => active().some((l) => within(p, l.pos, radius));
  const originalDestroy = s.destroyNest.bind(s);
  s.destroyNest = (n) => {
    const was = n.destroyed;
    originalDestroy(n);
    if (!was && n.destroyed) {
      assert(!lamps.has(n.id));
      lamps.set(n.id, { id: n.id, pos: { ...n.pos }, on: s.tickNum + 1, off: null });
    }
  };
  s.expLightDamage = (i, raw) => {
    const a = s.advs[i],
      lit = inLamp(a.pos),
      dmg = mode !== "base" && lit ? Math.trunc((raw * (100 - mitigation)) / 100) : raw;
    m.rawAll += raw;
    m.appliedAll += dmg;
    m.effectiveAll += Math.min(dmg, Math.max(0, a.hp - s.advDmg[i]));
    if (lit) {
      m.litHits++;
      m.rawLit += raw;
      m.appliedLit += dmg;
      m.preventedLit += raw - dmg;
    }
    return dmg;
  };
  const origAttack = s.attack.bind(s);
  s.attack = () => {
    // Existing attack applies heals after simultaneous damage if still alive.
    const hp = s.advs.map((a) => a.hp);
    origAttack();
    for (let i = 0; i < s.advs.length; i++) {
      const a = s.advs[i],
        afterDamage = Math.max(0, hp[i] - s.advDmg[i]);
      if (!a.downed) m.healActual += Math.max(0, a.hp - afterDamage);
    }
  };
  const origStep = s.enemyStepInto.bind(s);
  const movable = mode === "move" || mode === "extinguish";
  s.enemyStepInto = (e, slot) => {
    if (!movable || e.kind !== ENEMY_HEAVY || e.tier === 0) return origStep(e, slot);
    let v = visits.get(e.id);
    if (v?.done) return origStep(e, slot);
    const d = tables.enemies[e.kind];
    // Preserve the existing local combat/taunt priority.
    if (s.targetFor(e.pos.x, e.pos.y, d.chase, e.home.x, e.home.y, d.leash) >= 0)
      return origStep(e, slot);
    if (v === undefined) {
      const choices = active()
        .filter((l) => within(l.pos, e.home, d.leash))
        .sort((a, b) => d2(a.pos, e.pos) - d2(b.pos, e.pos) || a.id - b.id);
      for (const lamp of choices) {
        const route = routeFor(s, e, lamp);
        if (route !== undefined) {
          v = { lamp: lamp.id, route: route.field, done: false };
          visits.set(e.id, v);
          m.selected++;
          break;
        }
      }
      if (v === undefined) return origStep(e, slot);
    }
    const lamp = lamps.get(v.lamp);
    if (lamp.off !== null) {
      v.done = true;
      m.abandoned++;
      return origStep(e, slot);
    }
    let speed = d.speed;
    if (e.slowUntil > s.tickNum) speed = Math.trunc((speed * (100 - e.slowPct)) / 100);
    if (within(e.pos, lamp.pos, visitRadius)) {
      s.movesX[slot] = e.pos.x;
      s.movesY[slot] = e.pos.y;
      return;
    }
    if (v.route !== null && !v.route.reachable(terrain.cellOf(e.pos.x, e.pos.y))) {
      const newRoute = routeFor(s, e, lamp);
      if (newRoute === undefined) {
        v.done = true;
        m.abandoned++;
        return origStep(e, slot);
      }
      v.route = newRoute.field;
    }
    s.routeStepInto(v.route, e.pos.x, e.pos.y, lamp.pos.x, lamp.pos.y, speed, slot);
    if (!within(e.home, { x: s.movesX[slot], y: s.movesY[slot] }, d.leash)) {
      v.done = true;
      m.abandoned++;
      return origStep(e, slot);
    }
  };
  function observe() {
    const tick = s.tick();
    const lit = active(tick);
    m.lampTicks += lit.length;
    m.peakLamps = Math.max(m.peakLamps, lit.length);
    for (const a of s.advs)
      if (!a.downed) {
        m.livingTicks++;
        if (lit.some((l) => within(a.pos, l.pos, radius))) m.litTicks++;
      }
    // A pair observed geometrically within home leash is tested with one
    // actual route-field. This is an exposure estimate, not future motion.
    for (const e of s.enemies)
      if (e.tier > 0 && e.kind === ENEMY_HEAVY) {
        heavyIds.add(e.id);
        m.heavyTicks++;
        let eligible = false;
        for (const lamp of lit) {
          const key = e.id + ":" + lamp.id;
          if (
            !within(e.home, lamp.pos, tables.enemies[e.kind].leash) ||
            !within(e.home, e.pos, tables.enemies[e.kind].leash)
          )
            continue;
          if (!triedPairs.has(key)) {
            triedPairs.add(key);
            if (routeFor(s, e, lamp) !== undefined) reachablePairs.add(key);
          }
          if (reachablePairs.has(key)) eligible = true;
        }
        if (eligible) m.heavyEligibleTicks++;
      }
    if (tick % TICKS_PER_MINUTE === 0)
      m.peakNearHP = Math.max(
        m.peakNearHP,
        sum(s.enemies.filter((e) => within(e.pos, s.guild, 600)).map((e) => e.hp)),
      );
  }
  function afterStep() {
    // Only surviving heavy at the lamp after simultaneous combat completes a
    // visit. Removal takes effect on the next step. One visit per heavy.
    if (movable)
      for (const e of s.enemies) {
        const v = visits.get(e.id);
        if (v === undefined || v.done || e.hp <= 0) continue;
        const lamp = lamps.get(v.lamp);
        if (lamp.off !== null) {
          v.done = true;
          m.abandoned++;
          continue;
        }
        if (within(e.pos, lamp.pos, visitRadius)) {
          v.done = true;
          m.arrived++;
          if (mode === "extinguish") lamp.off = s.tick();
        }
      }
  }
  function finish() {
    const result = s.result(),
      r = result.record;
    m.quietCombat = Math.max(m.quietCombat, result.end_tick - lastCombat);
    const fields = {
      ...m,
      lamps: lamps.size,
      extinguished: [...lamps.values()].filter((l) => l.off !== null).length,
      heavy: heavyIds.size,
      reachablePairs: reachablePairs.size,
      score: result.score,
      won: +result.won,
      end: result.end_tick,
      depth: result.depth,
      active: result.nests_destroyed,
      spawned: r.spawned,
      arrivals: r.arrivals,
      downs: r.downs,
      gross: r.loot_kills_centi + r.loot_time_centi,
      spent: sum(r.loot_spent.map((x) => x.loot_centi)),
      guildHP: Math.max(0, s.guildHP),
      quietMilestone: longestGap(
        [
          ...r.nests_destroyed.map((n) => n.tick),
          ...r.depth_ticks,
          ...r.apexes.filter((a) => a.kill_tick >= 0).map((a) => a.kill_tick),
        ],
        result.end_tick,
      ),
    };
    assert.equal(lamps.size, result.nests_destroyed);
    assert.equal(result.record.loot_nests_centi, undefined);
    assert.equal(Math.trunc((r.loot_start_centi + fields.gross - fields.spent) / 100), result.loot);
    return {
      result,
      fields,
      extraHash: sha({
        lamps: [...lamps.values()],
        visits: [...visits].map(([id, v]) => [id, v.lamp, v.done]),
        fields,
      }),
    };
  }
  return { s, lamps, visits, m, observe, afterStep, finish, inLamp };
}
function runCase(prep, seed, role, mode, commands) {
  const setup = preparations[prep],
    p = instrument(seed, setup, mode),
    s = p.s;
  const bot = commands === undefined ? bots.createRunBot(role, setup, botSeed(1, role)) : undefined;
  bot?.useTerrain?.(s.terrainView());
  const buf = core.createViewBuffer();
  let k = 0;
  while (!s.over()) {
    p.observe();
    const v = s.viewInto(buf);
    let inputs;
    if (bot !== undefined) inputs = bot.act(v);
    else {
      inputs = [];
      while (k < commands.length && commands[k].tick === s.tick()) inputs.push(commands[k++]);
    }
    s.step(inputs);
    p.afterStep();
  }
  const result = p.finish(),
    input = s.inputs();
  if (commands !== undefined) {
    assert.equal(k, commands.length);
    assert.deepEqual(input, commands);
  }
  return { ...result, input };
}
function pair(prep, seed, role, mode) {
  const a = runCase(prep, seed, role, mode);
  if (mode === "base")
    assert.deepEqual(runSim({ seed, setup: preparations[prep] }, a.input), a.result);
  else {
    const b = runCase(prep, seed, role, mode, a.input);
    assert.deepEqual(b, a);
  }
  return { prep, seed, role, mode, ...a.fields, hash: a.result.hash, extraHash: a.extraHash };
}
function fixed() {
  const setup = {
    ...preparations.bronze,
    no_boss: true,
    apex_kinds: ["heavy"],
    tuning: {
      ...preparations.bronze.tuning,
      terrain_land_count: 0,
      spawn_per_window: 0,
      guild_durability: 10000,
    },
  };
  const f = instrument(1, setup, "buff"),
    s = f.s,
    n = s.nests[0],
    a = s.advs[0];
  const origin = { ...n.pos };
  s.destroyNest(n);
  a.pos = { ...origin };
  s.advDmg[0] = 0;
  assert.equal(s.expLightDamage(0, 100), 100, "new site activates only next tick");
  s.tickNum++;
  assert.equal(s.expLightDamage(0, 100), 90);
  const n2 = s.nests[1];
  n2.pos = { ...origin };
  s.destroyNest(n2);
  s.tickNum++;
  assert.equal(s.expLightDamage(0, 100), 90, "two lights do not stack");
  a.pos = { x: origin.x + radius, y: origin.y };
  assert.equal(s.expLightDamage(0, 100), 90);
  a.pos = { x: origin.x + radius + 1, y: origin.y };
  assert.equal(s.expLightDamage(0, 100), 100);
  a.pos = { ...origin };
  // Exercise actual post-move enemy hit, not only the multiplier helper.
  s.squads[0].point = { ...origin };
  a.cooldown = 90;
  const e = s.enemies[s.addEnemy(ENEMY_NORMAL, 0, { ...origin })];
  e.attack = 100;
  const litHits = f.m.litHits;
  s.step();
  f.afterStep();
  assert(f.m.litHits > litHits);
  const naturalSetup = {
    ...setup,
    nest_composition: true,
    guild_attack_trial: true,
    front_renewal_trial: true,
  };
  const g = instrument(1, naturalSetup, "buff");
  g.s.depth = 3;
  g.s.tickNum = 10;
  g.s.updateNests();
  const chosen = g.s.renewingNest;
  assert(chosen);
  g.s.tickNum = chosen.renewal.stop_reservations_at;
  g.s.updateNests();
  assert(chosen.destroyed);
  assert.equal(g.lamps.size, 0, "natural retirement cannot light");

  const visits = [];
  for (const mode of ["base", "buff", "move", "extinguish"]) {
    const p = instrument(1, setup, mode),
      sim = p.s,
      site = sim.nests[0];
    sim.destroyNest(site);
    sim.tickNum = 1;
    // Use the real heavy constructor/record, then place a fixed local fixture.
    sim.announceApex(1, 0);
    sim.appearApexes();
    const h = sim.enemies.find((x) => x.kind === ENEMY_HEAVY && x.tier > 0);
    assert(h);
    h.pos = { x: site.pos.x + 240, y: site.pos.y };
    h.home = { ...h.pos };
    for (const a of sim.advs) {
      a.pos = { ...sim.guild };
      a.cooldown = 200;
    }
    const hp = sim.guildHP;
    for (let i = 0; i < 20; i++) {
      sim.step();
      p.afterStep();
    }
    const lamp = p.lamps.get(site.id);
    assert.equal(p.m.arrived, mode === "move" || mode === "extinguish" ? 1 : 0);
    assert.equal(lamp.off !== null, mode === "extinguish");
    visits.push({ mode, arrived: p.m.arrived, off: lamp.off, guildDamage: hp - sim.guildHP });
    assert.equal(sim.apexStanding, 1);
    // Stationary types are unaffected even if a lamp is nearby.
    for (const kind of [ENEMY_FORTRESS, ENEMY_BOSS]) {
      const other = sim.enemies[sim.addEnemy(kind, 0, { ...site.pos })];
      other.tier = 1;
      sim.enemyStepInto(other, 0);
      assert.equal(sim.movesX[0], other.pos.x);
      assert.equal(sim.movesY[0], other.pos.y);
      assert(!p.visits.has(other.id));
    }
    const dummy = { ...h, pos: { ...h.home } };
    assert.equal(routeFor(sim, dummy, { pos: { x: h.home.x + 1501, y: h.home.y } }), undefined);
  }
  assert.equal(new Set(visits.map((v) => v.guildDamage)).size, 1, "standing pressure unchanged");
  const dead = instrument(1, setup, "extinguish"),
    ds = dead.s,
    dn = ds.nests[0];
  ds.destroyNest(dn);
  ds.tickNum = 1;
  ds.announceApex(1, 0);
  ds.appearApexes();
  const dh = ds.enemies.find((e) => e.kind === ENEMY_HEAVY && e.tier > 0);
  dh.pos = { ...dn.pos };
  dh.home = { ...dn.pos };
  dh.hp = 1;
  dh.cooldown = 200;
  dead.visits.set(dh.id, { lamp: dn.id, route: null, done: false });
  const da = ds.advs[0];
  da.pos = { ...dn.pos };
  da.attack = 10000;
  da.cooldown = 0;
  ds.squads[0].point = { ...dn.pos };
  ds.step();
  dead.afterStep();
  assert.equal(
    ds.enemies.some((e) => e.id === dh.id),
    false,
  );
  assert.equal(dead.lamps.get(dn.id).off, null, "a slain heavy cannot extinguish");

  const lost = instrument(1, setup, "extinguish"),
    ls = lost.s,
    ln = ls.nests[0];
  ls.destroyNest(ln);
  ls.tickNum = 1;
  ls.announceApex(1, 0);
  ls.appearApexes();
  const lh = ls.enemies.find((e) => e.kind === ENEMY_HEAVY && e.tier > 0);
  lh.pos = { x: ln.pos.x + 240, y: ln.pos.y };
  lh.home = { ...lh.pos };
  // Local adventurer target takes precedence over visiting a lamp.
  ls.advs[0].pos = { ...lh.pos };
  ls.computeStats();
  ls.buildAliveCache();
  ls.enemyStepInto(lh, 0);
  assert.equal(lost.visits.size, 0);
  ls.advs[0].pos = { ...ls.guild };
  ls.computeStats();
  ls.buildAliveCache();
  ls.enemyStepInto(lh, 0);
  assert(lost.visits.has(lh.id));
  lost.lamps.get(ln.id).off = ls.tickNum;
  ls.enemyStepInto(lh, 0);
  assert.equal(lost.visits.get(lh.id).done, true);
  assert.equal(lost.m.abandoned, 1);

  // Real obstacle route fixture: choose a blocked cell with an unblocked
  // neighbor within the existing leash; no invented route may reach it.
  const map = instrument(
    1,
    { ...setup, tuning: { ...setup.tuning, terrain_land_count: 11 } },
    "move",
  ).s;
  assert(!map.terrain.flat);
  let blocked = -1,
    open = -1;
  for (let i = 1; i < map.terrain.cells.length - 1; i++) {
    if (
      map.terrain.cells[i] === terrain.Ground.Blocked &&
      map.terrain.cells[i - 1] !== terrain.Ground.Blocked &&
      i % 120 !== 0
    ) {
      blocked = i;
      open = i - 1;
      break;
    }
  }
  assert(blocked >= 0);
  const point = (c) => ({ x: terrain.cellCenterX(c), y: terrain.cellCenterY(c) });
  assert.equal(
    routeFor(
      map,
      { kind: ENEMY_HEAVY, home: point(open), pos: point(open) },
      { pos: point(blocked) },
    ),
    undefined,
  );

  return {
    local: "100→90 within one or overlapping lamp, outside100, next-tick start",
    natural: "no lamp",
    combat:
      "local combat first, killed before visit cannot extinguish, lost target abandons, blocked route rejected",
    visits,
  };
}
try {
  const fixture = fixed();
  const rows = [];
  if (phase === "fixed") {
    console.log(JSON.stringify({ fixture }));
  } else if (phase === "exposure") {
    for (const prep of Object.keys(preparations))
      for (const group of groups)
        for (const seed of group)
          for (const role of roles) rows.push(pair(prep, seed, role, "base"));
    const out = {
      ...simInput(),
      phase,
      fixture,
      rows,
      rows_sha256: sha(rows),
      limitations: [
        "Baseline exact original runSim replay. Exposure is current behavior, not the candidate outcome.",
        "Lit HP hit counts are post-move recipient positions; heavy reachability is conservative per-pair route from first eligible position.",
        "Old explicit apprentice_all not normal roster. Plain trial professions without equipped abilities/ultimates, no other gameplay debug flags.",
      ],
    };
    write(cache + "/exposure.json", out);
    console.log(
      JSON.stringify({
        runs: rows.length,
        rows_sha256: out.rows_sha256,
        fixture,
        results: rows.map((r) => ({
          prep: r.prep,
          seed: r.seed,
          role: r.role,
          lamps: r.lamps,
          litTicks: r.litTicks,
          litHits: r.litHits,
          heavy: r.heavy,
          reachable: r.reachablePairs,
        })),
      }),
    );
  } else {
    const exposure = JSON.parse(read(cache + "/exposure.json"));
    assert.deepEqual(exposure.source, simInput().source);
    assert.equal(sha(exposure.rows), exposure.rows_sha256);
    const selected = [],
      mobile = [];
    // Frozen, exposure-only selection: each prep/group retains one road and
    // one guard control (first seed), plus first actually exposed raid/goddess
    // for each role. No score/result is used in selection.
    for (const prep of Object.keys(preparations))
      for (const group of groups) {
        const local = exposure.rows.filter((r) => r.prep === prep && group.includes(r.seed));
        for (const role of ["gather_mix", "hold_roads"]) {
          const r = local.find((r) => r.role === role && r.seed === group[0]);
          selected.push(r);
        }
        for (const role of ["skilled_human", "apprentice_all"]) {
          const r = local.find((r) => r.role === role && r.rawLit > 0);
          if (r) selected.push(r);
        }
        const chosen = local.find((r) => r.reachablePairs > 0 && r.rawLit > 0);
        if (chosen) mobile.push(chosen);
      }
    const mobileGroups = groups.filter((g) => mobile.some((r) => g.includes(r.seed)));
    // Movement/consumption only if genuinely reachable and actually lit hits
    // exist in both independent seed groups. Otherwise fixed-only diagnosis.
    if (mobileGroups.length < groups.length) mobile.length = 0;
    const keys = new Set(selected.map((r) => [r.prep, r.seed, r.role].join(":")));
    for (const r of mobile) {
      const k = [r.prep, r.seed, r.role].join(":");
      if (!keys.has(k)) {
        selected.push(r);
        keys.add(k);
      }
    }
    for (const r of selected) rows.push(pair(r.prep, r.seed, r.role, "buff"));
    for (const r of mobile)
      for (const mode of ["move", "extinguish"]) rows.push(pair(r.prep, r.seed, r.role, mode));
    const out = {
      ...simInput(),
      phase,
      fixture,
      exposure_rows_sha256: exposure.rows_sha256,
      selection: {
        buff: selected.map((r) => [r.prep, r.seed, r.role]),
        mobile: mobile.map((r) => [r.prep, r.seed, r.role]),
      },
      rows,
      rows_sha256: sha(rows),
      limitations: [
        "Candidate reruns use the same experimental rules and exact inputs; production runSim applies no candidate. Extra state/digest checked separately.",
        "10% mitigation applies after existing integer mitigation, only enemy hits on living adventurers in any active streetlight; no guild mitigation. No new lamp commands/resources.",
        "Mobility only heavy, one visit per actor, same reach/leash and valid local combat priority; extinguishment after surviving the tick. If no exposure across both seed groups, only synthetic fixed movement tests.",
        "Plain Bronze/Gold jobs with no abilities/ultimates/other debug gameplay; existing bots unmodified, not a human trial or final acceptance.",
      ],
    };
    write(cache + "/compare.json", out);
    console.log(
      JSON.stringify({
        runs: rows.length,
        rows_sha256: out.rows_sha256,
        fixture,
        selection: out.selection,
        rows,
      }),
    );
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
