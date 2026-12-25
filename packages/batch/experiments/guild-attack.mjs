// #432: compare nest-born enemy priorities / surviving contact, strictly in
// disposable compiled copies. No Setup flag or production rule is added.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import process from "node:process";
import console from "node:console";
import {
  defaultContent,
  defaultSetup,
  RULES_VERSION,
  EV_SPAWN,
  EV_ARRIVE,
  EV_KILL,
  EV_ENEMY_HIT,
  EV_DOWN,
  EV_REVIVE,
  resolveTuning,
  validateSetup,
  RUN_TICKS,
} from "@g-iolite/core";
import { botSeed, distOf, play as normal } from "../dist/index.js";
import { measurementSource, SIMULATION_INPUT_PATHS } from "./measurement-source.mjs";

const script = "packages/batch/experiments/guild-attack.mjs";
const cache = resolve(".cache/432");
const txt = (p) => readFileSync(p, "utf8");
const sha = (s) => createHash("sha256").update(s).digest("hex");
const source = measurementSource({
  inputPaths: [
    ...SIMULATION_INPUT_PATHS,
    "packages/session/src",
    "packages/session/package.json",
    "packages/session/tsconfig.json",
    "packages/batch/experiments/measurement-source.mjs",
  ],
  manifest: ".cache/432/source-objects.txt",
});
const presetRaw = txt(join(cache, "presets.json"));
const presets = JSON.parse(presetRaw);
const preparations = Object.fromEntries(
  Object.entries(presets).map(([name, setup]) => {
    assert.equal(setup.ultimate_jobs, undefined);
    assert.deepEqual(setup.abilities, []);
    const trial = { ...setup, nest_composition: true, enemy_kinds: ["normal", "strong", "fast"] };
    assert.deepEqual(validateSetup(trial), []);
    return [name, trial];
  }),
);
assert.deepEqual(Object.keys(preparations), ["jobs_bronze", "jobs_gold"]);
const bots = ["gather_mix", "skilled_human", "apprentice_all"];
const groups = [1, 101];
const specs = [
  { name: "base", priority: false, persist: false },
  { name: "approach", priority: true, persist: false },
  { name: "linger", priority: false, persist: true },
  { name: "both", priority: true, persist: true },
];
// Arbitrarily small stress caps, only for explicitly labelled window fixtures;
// never silently alter the standard full-run generation table.
const capSpecs = [
  { name: "both_wave_cap", priority: true, persist: true, cap: "wave" },
  { name: "both_origin_cap", priority: true, persist: true, cap: "origin" },
];
const kinds = defaultContent().enemies.map((e) => e.name);
const kind = (name) => kinds.indexOf(name);
const simFile = "packages/core/dist/sim.js";
const before = sha(txt(simFile));
const HIT = 110,
  PRESSURE = 111,
  LOCAL_DROP = 112;
const tally = () => Array(kinds.length).fill(0);
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const lines = (xs) => xs.map((x) => JSON.stringify(x) + "\n").join("");
function once(s, from, to) {
  assert.equal(s.split(from).length, 2, "compiled anchor changed: " + from);
  return s.replace(from, to);
}
async function overlay(dir, spec) {
  const path = (p) => join(dir, "node_modules/@g-iolite", p);
  for (const p of ["core", "bots"]) {
    mkdirSync(path(p), { recursive: true });
    cpSync("packages/" + p + "/dist", join(path(p), "dist"), { recursive: true });
    cpSync("packages/" + p + "/package.json", join(path(p), "package.json"));
  }
  const file = path("core/dist/sim.js");
  let s = txt(file);
  assert.equal(sha(s), before);
  const replace = (from, to) => {
    s = once(s, from, to);
  };
  const taunt =
    "t >= 0 && this.st[t].tauntR > 0 && within(e.pos,this.advs[t].pos,this.st[t].tauntR)";
  if (spec.priority) {
    // Only the nest-born fast kind skips an ordinary chase. Prior taunt,
    // blocked ground, detour, escorts, Heavy / fortress / boss are untouched.
    replace(
      "if (t >= 0 && this.enemyFightInto(e, t, this.enemyRange[e.kind], speed, slot, false)) {",
      "if (t >= 0 && (e.nest === 0 || e.kind !== ENEMY_FAST || (" +
        taunt +
        ")) && this.enemyFightInto(e, t, this.enemyRange[e.kind], speed, slot, false)) {",
    );
  }
  const oldArrival =
    "this.guildHP -= e.attack * this.tuning.guild_damage_ratio;\n                        this.rec.arrivals++;\n                        this.event2(EV_ARRIVE, e.id, this.guildHP);\n                        continue;";
  const hit =
    "const damage=e.attack*this.tuning.guild_damage_ratio; this.eventSink?.(this.tickNum,110,e.id,damage,Math.min(Math.max(0,this.guildHP),damage)); this.guildHP-=damage;";
  if (spec.persist) {
    // First contact is counted once even if a subsequent pursuit leaves the
    // radius. Hash all arrival flags for this candidate. Only the survivor
    // of the ordinary simultaneous damage/kill pass can hit the guild.
    replace("nextEscort: this.tickNum,", "nextEscort: this.tickNum, guildContact: false,");
    replace("fnvInt(h, e.nextEscort);", "fnvInt(h, e.nextEscort); fnvInt(h,e.guildContact?1:0);");
    replace(
      oldArrival,
      "if(!e.guildContact){e.guildContact=true;this.rec.arrivals++;this.event2(EV_ARRIVE,e.id,this.guildHP);}" +
        "if(e.cooldown===0){" +
        hit +
        "e.cooldown=tables.enemies[e.kind].interval;}",
    );
    if (spec.priority) {
      // At contact, fast chooses the guild unless an actually attackable
      // taunt target takes its attack. A doomed ally is already excluded by
      // the old picker. No second attack in the same tick.
      replace(
        "const t = this.pickAdventurer(e.pos, this.enemyRange[e.kind]);",
        "const t = this.pickAdventurer(e.pos, this.enemyRange[e.kind]);" +
          "if(e.nest!==0 && e.kind===ENEMY_FAST && within(e.pos,this.guild,this.tuning.guild_reach_range) && !(" +
          taunt +
          "))continue;",
      );
    }
  } else {
    replace(
      oldArrival,
      hit + "this.rec.arrivals++; this.event2(EV_ARRIVE,e.id,this.guildHP); continue;",
    );
  }
  replace(
    "this.guildHP -= apexDrain(this.apexStanding, this.overflowing(), this.tuning);",
    "const drain=apexDrain(this.apexStanding,this.overflowing(),this.tuning);this.eventSink?.(this.tickNum,111,Math.min(Math.max(0,this.guildHP),drain),0,0);this.guildHP-=drain;",
  );
  if (spec.cap) {
    // Compute the original global room, weight, and fixed profile allocation
    // before the additional per-origin restriction. Do not reweight or carry
    // forward local drops, change plans already made, or double count.
    replace(
      "this.rec.spawn_decided += total;\n        this.event2(EV_WINDOW, start, total);",
      "const phaseBeforeCap=this.compositionPhase;",
    );
    const local =
      spec.cap === "wave"
        ? "const cap=2*profileWeight(n.profile); const allow=Math.min(counts[i],cap);"
        : "const cap=4*profileWeight(n.profile); let present=0;for(const e of this.enemies)if(e.nest===n.id)present++;for(const p of this.pending)if(p.nest===n.id)present+=p.kinds.length; const allow=Math.min(counts[i],Math.max(0,cap-present));";
    replace(
      "const swarmPct = bandPercent(start, 20, 40, 60);",
      "let localDrop=0;for(let i=0;i<open.length;i++){const n=this.nestByID(open[i]);" +
        local +
        "localDrop+=counts[i]-allow;counts[i]=allow;} total-=localDrop;this.capped+=localDrop;" +
        "if(localDrop)this.eventSink?.(this.tickNum,112,localDrop,weight,0);" +
        "if(total===0)this.compositionPhase=phaseBeforeCap;this.rec.spawn_decided+=total;this.event2(EV_WINDOW,start,total);" +
        "const swarmPct = bandPercent(start, 20, 40, 60);",
    );
  }
  writeFileSync(file, s);
  return {
    core: await import(pathToFileURL(path("core/dist/index.js")).href),
    bots: await import(pathToFileURL(path("bots/dist/index.js")).href),
    sha: sha(s),
  };
}
function fixture(core, seed, taunted = false, tuning = {}) {
  const events = [];
  const setup = {
    ...defaultSetup(),
    start: [{ squad: 1, job: "warrior" }],
    abilities: taunted ? [{ job: "warrior", ability: "taunt" }] : [],
    no_boss: true,
    nest_composition: true,
    enemy_kinds: ["normal", "strong", "fast", "ranged"],
    tuning: { terrain_land_count: 0, spawn_per_window: 0, guild_durability: 10000, ...tuning },
  };
  const sim = core.newSim({ seed, setup }, (...e) => events.push(e));
  const g = sim.view().guild;
  const at = (x, y = 0) => ({ x: g.x + x, y: g.y + y });
  const adv = (x, y = 0) => {
    const a = sim.advs[0];
    a.pos = at(x, y);
    sim.squads[0].point = at(x, y);
    a.attack = 0;
    a.hp = a.maxHP = 100000;
    return a;
  };
  const removeDefender = () => {
    const a = adv(0);
    a.downed = true;
    a.hp = 0;
    a.reviveAt = 1000;
  };
  const spawn = (name, x = 0, y = 0, nest = 1, weight = 1000) => {
    const e = sim.enemies[sim.addEnemy(kind(name), 0, at(x, y), weight)];
    e.nest = nest;
    return e;
  };
  const run = (ticks) => {
    for (let i = 0; i < ticks && !sim.over(); i++) sim.step([]);
  };
  return { sim, events, g, at, adv, removeDefender, spawn, run };
}
function fixedCombat(core, spec, seed) {
  const out = { seed, mode: spec.name, approach: [], contacts: [] };
  // Before contact: ordinary pursuit to north, fast priority toward guild
  // to west; taunt restores chase. Long-range enemies already hold in range.
  for (const name of ["normal", "strong", "fast", "ranged"])
    for (const taunted of [false, true]) {
      const f = fixture(core, seed, taunted);
      f.adv(100, 100);
      const e = f.spawn(name, 100, 0);
      f.run(1);
      const pos = [e.pos.x - f.g.x, e.pos.y - f.g.y];
      let want;
      if (name === "fast" && spec.priority && !taunted) want = [82, 0];
      else if (name === "ranged") want = [100, 0];
      else want = [100, defaultContent().enemies[e.kind].speed];
      assert.deepEqual(pos, want);
      out.approach.push([name, taunted, pos]);
    }
  const contact = (
    name,
    { defender = false, taunted = false, cooldown = 0, kill = false, weight = 1000 } = {},
  ) => {
    const f = fixture(core, seed, taunted);
    if (defender) {
      const a = f.adv(20);
      if (kill) a.attack = 100000;
    } else f.removeDefender();
    const e = f.spawn(name, 0, 0, 1, weight);
    e.cooldown = cooldown;
    f.run(21);
    const hits = f.events.filter((e) => e[1] === HIT).map((e) => [e[0], e[3], e[4]]);
    const advHits = f.events.filter((e) => e[1] === EV_ENEMY_HIT).map((e) => e[0]);
    const arrivals = f.events.filter((e) => e[1] === EV_ARRIVE).map((e) => e[0]);
    const remaining = f.sim.enemies.some((other) => other.id === e.id);
    const damage = e.attack * f.sim.tuning.guild_damage_ratio;
    if (kill) {
      assert.deepEqual(hits, []);
      assert.deepEqual(arrivals, []);
      assert(!remaining);
    } else if (!spec.persist) {
      assert.deepEqual(hits, [[0, damage, damage]]);
      assert.deepEqual(arrivals, [0]);
      assert(!remaining);
    } else {
      assert(remaining);
      assert.deepEqual(arrivals, [0]);
      const guildFirst = !defender || (name === "fast" && spec.priority && !taunted);
      const start = Math.max(0, cooldown - 1);
      const expected = [];
      for (let t = start; t < 21; t += 10) expected.push(t);
      assert.deepEqual(
        hits.map((h) => h[0]),
        guildFirst ? expected : [],
      );
      if (defender) assert.deepEqual(advHits, guildFirst ? [] : expected);
      assert(hits.every((h) => h[1] === damage && h[2] === damage));
    }
    return { name, defender, taunted, cooldown, kill, weight, hits, advHits, arrivals, remaining };
  };
  for (const name of ["normal", "strong", "fast", "ranged"]) out.contacts.push(contact(name));
  out.contacts.push(
    contact("fast", { defender: true }),
    contact("fast", { defender: true, taunted: true }),
    contact("normal", { defender: true }),
    contact("fast", { cooldown: 5 }),
    contact("fast", { defender: true, kill: true }),
    contact("strong", { weight: 2500 }),
  );
  // Exact contact boundary and non-nest origin exclusion. Do not call move,
  // so reach+1 cannot walk into reach in the measurement itself.
  const f = fixture(core, seed);
  const r = f.sim.tuning.guild_reach_range;
  const inside = f.spawn("normal", r),
    outside = f.spawn("normal", r + 1);
  const escort = f.spawn("normal", 0, 0, 0);
  escort.owner = 1;
  const nonArrival = ["heavy", "fortress", "boss"].map((n) => f.spawn(n, 0, 0, 0));
  f.sim.takeArrivals();
  assert.deepEqual(
    f.events.filter((e) => e[1] === HIT).map((e) => e[2]),
    [inside.id],
  );
  assert(
    f.sim.enemies.includes(outside) &&
      f.sim.enemies.includes(escort) &&
      nonArrival.every((e) => f.sim.enemies.includes(e)),
  );
  out.boundary = { r, contactId: inside.id, remaining: f.sim.enemies.map((e) => e.id) };
  return out;
}
function byNest(sim) {
  const counts = Object.fromEntries(
    sim.nests.map((n) => [
      n.id,
      { live: 0, due: 0, profile: n.profile, open: n.open && !n.destroyed },
    ]),
  );
  for (const e of sim.enemies) if (e.nest !== 0) counts[e.nest].live++;
  for (const p of sim.pending) counts[p.nest].due += p.kinds.length;
  return counts;
}
function measureWindow(sim, decide) {
  const before = byNest(sim),
    prev = new Set(sim.pending);
  const room = sim.tuning.max_enemies - sim.normalEnemiesStandingOrDue();
  const capped = sim.capped,
    decided = sim.rec.spawn_decided;
  decide();
  const planned = sim.pending.filter((p) => !prev.has(p));
  const after = byNest(sim);
  const added = sum(planned.map((p) => p.kinds.length));
  assert.equal(sim.rec.spawn_decided - decided, added);
  assert(added <= Math.max(0, room));
  assert(planned.every((p) => before[p.nest].open));
  return {
    before,
    after,
    room,
    added,
    capped: sim.capped - capped,
    weight: Math.max(0, ...planned.map((p) => p.weight)),
    counts: Object.fromEntries(
      Object.keys(before).map((id) => [id, after[id].due - before[id].due]),
    ),
  };
}
function decision(sim) {
  sim.tickNum = sim.nextWindow - sim.tuning.window_decide_ahead;
  return measureWindow(sim, () => sim.decideWindow());
}
function fixedWindow(core, spec, seed) {
  const make = (amount = 60000) =>
    fixture(core, seed, false, {
      spawn_per_window: amount,
      max_enemies: 18,
      guild_durability: 1000000,
    });
  const empty = make();
  const noOccupancy = decision(empty.sim);
  // Six real contact bodies and two already decided group heads; two
  // specialist heads also reserved. Simulate their contact, not just a
  // pre-filled occupancy counter, so one-hit removal releases capacity.
  const fill = (f) => {
    const sim = f.sim,
      group = sim.nests.find((n) => n.profile === "group"),
      specialist = sim.nests.find((n) => n.profile !== "group");
    for (let i = 0; i < 6; i++) f.spawn("normal", 0, 0, group.id);
    sim.takeArrivals();
    for (const n of [group, specialist])
      sim.pending.push(sim.newSpawn(n, sim.nextWindow - 1, true, 2, 0, 1000));
    return group;
  };
  const f = make(),
    sim = f.sim,
    group = fill(f);
  const occupied = decision(sim);
  // The moderate window shows actual weight amplification, before the
  // 60-head burst would saturate both variants at the weight cap.
  const moderateFixture = make(24000);
  fill(moderateFixture);
  const moderate = decision(moderateFixture.sim);
  assert.equal(moderate.room, spec.persist ? 8 : 14);
  if (moderate.added > 0)
    assert.equal(moderate.weight, Math.min(Math.trunc(24000 / moderate.room), 3000));
  if (spec.cap === "wave" || spec.cap === "origin") {
    for (const d of [noOccupancy, occupied])
      for (const [id, c] of Object.entries(d.counts)) {
        const origin = d.before[id],
          mult = origin.profile === "group" ? 2 : 1;
        const cap =
          spec.cap === "wave" ? 2 * mult : Math.max(0, 4 * mult - origin.live - origin.due);
        assert(c <= cap);
      }
    assert(noOccupancy.capped > 60000 / 1000 - 18); // local cap added beyond global cap.
    if (spec.cap === "origin") assert.equal(occupied.counts[group.id], 0);
  }
  const old = byNest(sim)[group.id];
  const beforeDue = sim.normalEnemiesStandingOrDue();
  sim.destroyNest(group);
  const gone = byNest(sim)[group.id];
  assert.equal(gone.live, old.live);
  assert.equal(gone.due, 0);
  assert.equal(beforeDue - sim.normalEnemiesStandingOrDue(), old.due);
  const afterDestroy = decision(sim);
  assert.equal(afterDestroy.counts[group.id], 0);
  let allLocalFull;
  if (spec.cap === "origin") {
    const z = fixture(core, seed, false, { spawn_per_window: 60000, max_enemies: 100 });
    for (const n of z.sim.nests.filter((n) => n.open && !n.destroyed))
      for (let i = 0; i < (n.profile === "group" ? 8 : 4); i++) z.spawn("normal", 300, 0, n.id);
    // AdvancePhase would qualify, but all local capacity is gone; no new
    // planned wave means no phase can advance.
    z.sim.depth = 4;
    z.sim.destroyed = 1;
    const phase = z.sim.compositionPhase;
    allLocalFull = decision(z.sim);
    assert(allLocalFull.room > 0);
    assert.equal(allLocalFull.added, 0);
    assert.equal(z.sim.compositionPhase, phase);
  }
  return {
    seed,
    mode: spec.name,
    noOccupancy,
    occupied,
    moderate,
    allLocalFull,
    localDropped: f.events.filter((e) => e[1] === LOCAL_DROP).map((e) => [e[2], e[3]]),
    destroyed: { before: old, after: gone },
    afterDestroy,
  };
}

// Observe the ordinary public bot/simulation route. Wrappers on this private
// experiment instance read the actual window decisions and spawn origin; they
// neither change them nor supply hidden state to the bot.
function run(o, spec, prepName, setup, botName, seed, check) {
  const contact = tally(),
    guildHits = tally(),
    guildRaw = tally(),
    guildEffective = tally(),
    spawn = tally(),
    kill = tally(),
    postContactKill = tally();
  const kindOf = [],
    nestOf = [],
    contacted = [],
    weightOf = [];
  let retainedAlive = 0;
  const stats = {
    first_contact: -1,
    first_guild_hit: -1,
    apex_pressure: 0,
    enemy_raw_adv_damage: 0,
    enemy_adv_hits: 0,
    down: 0,
    auto_revive: 0,
    paid_revive: 0,
    windows: 0,
    zero_room: 0,
    capped_windows: 0,
    global_or_local_capped: 0,
    weighted_planned: 0,
    weighted_guild_hits: 0,
    weighted_guild_loss: 0,
    peak_weight: 0,
    local_dropped: 0,
    max_window_live_due: 0,
    max_window_origin_heads: 0,
    max_origin_live: 0,
    max_origin_due: 0,
    canceled_due: 0,
    live_at_destroy: 0,
    max_destroyed_origin_live: 0,
    peak_live: 0,
    peak_wave_live: 0,
    peak_wave_pending: 0,
    peak_retained: 0,
    peak_in_contact: 0,
    enemy_ticks: 0,
  };
  const sim = o.core.newSim({ seed, setup }, (tick, k, id, a, b) => {
    if (k === EV_SPAWN) kindOf[id] = a >> 8;
    else if (k === EV_KILL && nestOf[id] !== undefined) {
      kill[kindOf[id]]++;
      if (contacted[id]) {
        postContactKill[kindOf[id]]++;
        assert(spec.persist);
        retainedAlive--;
        assert(retainedAlive >= 0);
      }
    } else if (k === EV_ARRIVE) {
      assert(!contacted[id]);
      contacted[id] = true;
      if (spec.persist) {
        retainedAlive++;
        stats.peak_retained = Math.max(stats.peak_retained, retainedAlive);
      }
      contact[kindOf[id]]++;
      if (stats.first_contact < 0) stats.first_contact = tick;
    } else if (k === HIT) {
      guildHits[kindOf[id]]++;
      guildRaw[kindOf[id]] += a;
      guildEffective[kindOf[id]] += b;
      if (weightOf[id] > 1000) {
        stats.weighted_guild_hits++;
        stats.weighted_guild_loss += b;
      }
      if (stats.first_guild_hit < 0) stats.first_guild_hit = tick;
    } else if (k === PRESSURE) stats.apex_pressure += id;
    else if (k === EV_ENEMY_HIT) {
      stats.enemy_adv_hits++;
      stats.enemy_raw_adv_damage += b;
    } else if (k === EV_DOWN) stats.down++;
    else if (k === EV_REVIVE) stats[a === 1 ? "paid_revive" : "auto_revive"]++;
    else if (k === LOCAL_DROP) stats.local_dropped += id;
  });
  const decide = sim.decideWindow.bind(sim);
  sim.decideWindow = () => {
    if (
      sim.tickNum !== sim.nextWindow - sim.tuning.window_decide_ahead ||
      sim.nextWindow >= RUN_TICKS ||
      !sim.nests.some((n) => n.open && !n.destroyed)
    )
      return decide();
    const d = measureWindow(sim, decide);
    stats.windows++;
    stats.zero_room += Number(d.room <= 0);
    stats.capped_windows += Number(d.capped > 0);
    stats.global_or_local_capped += d.capped;
    if (d.weight > 1000) stats.weighted_planned += d.added;
    stats.peak_weight = Math.max(stats.peak_weight, d.weight);
    stats.max_window_live_due = Math.max(
      stats.max_window_live_due,
      sim.tuning.max_enemies - d.room + d.added,
    );
    stats.max_window_origin_heads = Math.max(
      stats.max_window_origin_heads,
      0,
      ...Object.values(d.counts),
    );
  };
  const spawnDue = sim.spawnDue.bind(sim);
  sim.spawnDue = () => {
    const previous = sim.enemies.length;
    spawnDue();
    for (let i = previous; i < sim.enemies.length; i++) {
      const e = sim.enemies[i];
      assert(e.nest !== 0);
      spawn[e.kind]++;
      nestOf[e.id] = e.nest;
      weightOf[e.id] = e.weight;
    }
  };
  const destroy = sim.destroyNest.bind(sim);
  sim.destroyNest = (n) => {
    const counts = byNest(sim)[n.id];
    destroy(n);
    const after = byNest(sim)[n.id];
    assert.equal(after.live, counts.live);
    assert.equal(after.due, 0);
    stats.canceled_due += counts.due;
    stats.live_at_destroy += counts.live;
  };
  const bSeed = botSeed(1, botName),
    bot = o.bots.createRunBot(botName, setup, bSeed),
    viewBuf = o.core.createViewBuffer();
  bot.useTerrain?.(sim.terrainView());
  let steps = 0;
  const cpu = process.cpuUsage();
  while (!sim.over()) {
    const v = sim.viewInto(viewBuf);
    stats.enemy_ticks += v.enemies.length;
    stats.peak_live = Math.max(stats.peak_live, v.enemies.length);
    if (v.tick % 10 === 0) {
      const countMap = byNest(sim);
      const counts = Object.values(countMap);
      stats.peak_wave_live = Math.max(stats.peak_wave_live, sum(counts.map((x) => x.live)));
      stats.peak_wave_pending = Math.max(stats.peak_wave_pending, sum(counts.map((x) => x.due)));
      stats.max_origin_live = Math.max(stats.max_origin_live, 0, ...counts.map((x) => x.live));
      stats.max_origin_due = Math.max(stats.max_origin_due, 0, ...counts.map((x) => x.due));
      stats.max_destroyed_origin_live = Math.max(
        stats.max_destroyed_origin_live,
        sum(sim.nests.filter((n) => n.destroyed).map((n) => countMap[n.id].live)),
      );

      stats.peak_in_contact = Math.max(
        stats.peak_in_contact,
        sim.enemies.filter(
          (e) =>
            e.nest !== 0 &&
            e.stride === 0 &&
            o.core.within(e.pos, v.guild, sim.tuning.guild_reach_range),
        ).length,
      );
    }
    sim.step(bot.act(v));
    steps++;
  }
  const elapsed = process.cpuUsage(cpu);
  const result = sim.result(),
    inputs = sim.inputs(),
    rec = result.record;
  if (check) {
    const ref = normal(botName, setup, seed, bSeed);
    assert.deepEqual(result, ref.run.result);
    assert.deepEqual(inputs, ref.inputs);
  }
  const pending = sum(sim.pending.map((p) => p.kinds.length));
  assert.equal(sum(spawn) + pending + stats.canceled_due, rec.spawn_decided);
  assert.equal(sum(contact), rec.arrivals);
  assert.equal(retainedAlive, sim.enemies.filter((e) => e.guildContact).length);
  if (spec.persist) assert.equal(sum(contact), retainedAlive + sum(postContactKill));
  assert.equal(stats.down, rec.downs);
  assert.equal(
    sum(guildEffective) + stats.apex_pressure,
    resolveTuning(setup.tuning).tuning.guild_durability - Math.max(0, sim.guildHP),
  );
  assert.equal(stats.global_or_local_capped, rec.spawn_capped ?? 0);
  if (!spec.persist) {
    assert.deepEqual(guildHits, contact);
    assert.equal(stats.peak_retained, 0);
    assert.equal(sum(postContactKill), 0);
  }
  return {
    row: {
      mode: spec.name,
      prep: prepName,
      bot: botName,
      seed,
      bot_seed: o.core.u64ToDecimal(bSeed),
      steps,
      score: result.score,
      end: result.end_tick,
      won: result.won,
      depth: result.depth,
      nests: result.nests_destroyed,
      apex_kills: result.apex_kills,
      kills: result.kills,
      spawn,
      kill,
      postContactKill,
      contact,
      guildHits,
      guildRaw,
      guildEffective,
      pending,
      retained_end: retainedAlive,
      end_in_contact: sim.enemies.filter(
        (e) =>
          e.nest !== 0 &&
          e.stride === 0 &&
          o.core.within(e.pos, sim.guild, sim.tuning.guild_reach_range),
      ).length,
      ...stats,
      contacts: sum(contact),
      guild_hits: sum(guildHits),
      guild_loss: sum(guildEffective),
      wave_spawns: sum(spawn),
      post_contact_kills: sum(postContactKill),
      kill_tp_centi: rec.loot_kills_centi,
      result_hash: result.hash,
      result_sha256: sha(JSON.stringify(result)),
      inputs_sha256: sha(JSON.stringify(inputs)),
    },
    cpu_us_per_step: Math.round((elapsed.user + elapsed.system) / steps),
  };
}

const stage = process.argv[2];
assert(["fixed", "pilot", "full"].includes(stage));
mkdirSync(cache, { recursive: true });
const proven = source.sourceObjects(),
  rows = [],
  timing = [],
  fixed = [],
  window = [],
  overlays = {};
for (const spec of [...specs, ...capSpecs]) {
  const dir = mkdtempSync(join(cache, "isolate-"));
  try {
    const o = await overlay(dir, spec);
    overlays[spec.name] = o.sha;
    for (const seed of groups) {
      if (!spec.cap) fixed.push(fixedCombat(o.core, spec, seed));
      window.push(fixedWindow(o.core, spec, seed));
    }
    if (stage === "fixed" || spec.cap) continue;
    for (const [prep, setup] of Object.entries(preparations))
      for (const bot of bots)
        for (const first of groups)
          for (let seed = first; seed < first + (stage === "pilot" ? 1 : 10); seed++) {
            const out = run(
              o,
              spec,
              prep,
              setup,
              bot,
              seed,
              spec.name === "base" && groups.includes(seed),
            );
            rows.push(out.row);
            timing.push(out.cpu_us_per_step);
          }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
assert.equal(sha(txt(simFile)), before);
const meta = {
  source: proven,
  script_sha256: sha(txt(script)),
  preset_sha256: sha(presetRaw),
  overlays,
  fixed_sha256: sha(JSON.stringify(fixed)),
  window_sha256: sha(JSON.stringify(window)),
};
if (stage === "fixed") {
  writeFileSync(join(cache, "fixed.json"), JSON.stringify({ fixed, window }, null, 2) + "\n");
  console.log("fixed groups", fixed.length, "window groups", window.length);
} else {
  const raw = lines(rows);
  writeFileSync(join(cache, stage + ".jsonl"), raw);
  if (stage === "pilot") {
    writeFileSync(join(cache, "pilot-meta.json"), JSON.stringify(meta));
    console.log("pilot", rows.length, sha(raw));
  } else {
    assert.equal(rows.length, 480);
    assert.deepEqual(meta, JSON.parse(txt(join(cache, "pilot-meta.json"))));
    const pilot = txt(join(cache, "pilot.jsonl"));
    assert.equal(lines(rows.filter((r) => groups.includes(r.seed))), pilot);
    const keys = [
      "score",
      "end",
      "depth",
      "nests",
      "apex_kills",
      "kills",
      "contacts",
      "guild_hits",
      "guild_loss",
      "apex_pressure",
      "first_contact",
      "first_guild_hit",
      "down",
      "auto_revive",
      "paid_revive",
      "enemy_raw_adv_damage",
      "wave_spawns",
      "post_contact_kills",
      "kill_tp_centi",
      "zero_room",
      "capped_windows",
      "global_or_local_capped",
      "weighted_planned",
      "weighted_guild_hits",
      "weighted_guild_loss",
      "peak_weight",
      "max_window_live_due",
      "max_window_origin_heads",
      "max_origin_live",
      "max_origin_due",
      "canceled_due",
      "live_at_destroy",
      "max_destroyed_origin_live",
      "peak_live",
      "peak_retained",
      "retained_end",
      "end_in_contact",
      "peak_in_contact",
      "enemy_ticks",
    ];
    const vector = [
      "spawn",
      "kill",
      "postContactKill",
      "contact",
      "guildHits",
      "guildRaw",
      "guildEffective",
    ];
    const compareKeys = [
      "score",
      "end",
      "nests",
      "apex_kills",
      "contacts",
      "guild_hits",
      "guild_loss",
      "apex_pressure",
      "down",
      "wave_spawns",
      "post_contact_kills",
      "kill_tp_centi",
      "zero_room",
      "weighted_planned",
      "weighted_guild_hits",
      "weighted_guild_loss",
      "peak_live",
      "peak_retained",
      "retained_end",
      "end_in_contact",
    ];
    const cases = [],
      comparisons = [];
    const select = (mode, prep, bot, first) =>
      rows.filter(
        (r) =>
          r.mode === mode &&
          r.prep === prep &&
          r.bot === bot &&
          r.seed >= first &&
          r.seed < first + 10,
      );
    const p50 = (rs, key) => {
      const v = rs.map((r) => r[key]).filter((x) => !(key.startsWith("first_") && x < 0));
      return v.length ? distOf(v).p50 : null;
    };
    const pair = (a, b, key) => {
      const ds = a.map((r, i) => {
        assert.equal(r.seed, b[i].seed);
        return r[key] - b[i][key];
      });
      return [
        distOf(ds).p50,
        ds.filter((d) => d > 0).length,
        ds.filter((d) => d === 0).length,
        ds.filter((d) => d < 0).length,
      ];
    };
    for (const prep of Object.keys(preparations))
      for (const bot of bots)
        for (const first of groups) {
          for (const spec of specs) {
            const rs = select(spec.name, prep, bot, first);
            assert.equal(rs.length, 10);
            cases.push({
              name: [spec.name, prep, bot, first].join("_"),
              role: spec.name === "base" ? "baseline" : "candidate",
              source: spec.name,
              config: {
                setup: prep,
                bot,
                bot_seed_base: 1,
                bot_seed: rs[0].bot_seed,
                seed_start: first,
                seed_count: 10,
              },
              sample_count: rs.length,
              reproduction: "full.jsonl: select config",
              metrics: {
                p50: keys.map((k) => p50(rs, k)),
                totals_by_kind: vector.map((k) => kinds.map((_, i) => sum(rs.map((r) => r[k][i])))),
                wins: rs.filter((r) => r.won).length,
                contact_runs: rs.filter((r) => r.contacts > 0).length,
                guild_hit_runs: rs.filter((r) => r.guild_hits > 0).length,
                cap_runs: rs.filter((r) => r.capped_windows > 0).length,
                observed_cpu_us_per_step_p50: distOf(rs.map((r) => timing[rows.indexOf(r)])).p50,
              },
              raw_sha256: sha(lines(rs)),
            });
          }
          for (const [base, candidate] of [
            ["base", "approach"],
            ["base", "linger"],
            ["base", "both"],
            ["linger", "both"],
            ["approach", "both"],
          ]) {
            comparisons.push({
              prep,
              bot,
              seed_start: first,
              baseline: base,
              candidate,
              metrics: compareKeys.map((k) =>
                pair(select(candidate, prep, bot, first), select(base, prep, bot, first), k),
              ),
            });
          }
        }
    const record = {
      measurement_format: 1,
      purpose: "拠点への敵の接近優先・到達後攻撃 #432",
      measured_at: new Date().toISOString(),
      sources: {
        main: {
          kind: "main",
          ...proven,
          rules: RULES_VERSION,
          runtime: process.version,
          sim_sha256: before,
        },
        ...Object.fromEntries(
          Object.entries(overlays).map(([name, sim_sha256]) => [
            name,
            { kind: "experiment", base: "main", sim_sha256 },
          ]),
        ),
      },
      analysis: { script, script_sha256: meta.script_sha256, preset_sha256: meta.preset_sha256 },
      preparations,
      specs,
      capSpecs,
      reproduction: {
        preparation:
          "Checkout sources.main.commit, copy script from this PR, verify analysis.script_sha256, build fresh.",
        host: source.hostCommand,
        commands: [
          "docker compose run --rm node npm ci",
          "docker compose run --rm node npx tsc -b packages/core packages/bots packages/batch packages/session",
          "mkdir -p .cache/432",
          'docker compose run --rm node node --input-type=module -e \'import {resolveSetupPreset} from "@g-iolite/session"; console.log(JSON.stringify(Object.fromEntries(["jobs_bronze","jobs_gold"].map(n=>[n,resolveSetupPreset(n)]))))\' > .cache/432/presets.json',
          ...["fixed", "pilot", "full"].map(
            (m) => "docker compose run --rm node node " + script + " " + m,
          ),
        ],
        raw_sha256: sha(raw),
        pilot_sha256: sha(pilot),
        pilot_equal_rows: 48,
        ordinary_baseline_result_and_input_equal: 12,
        fixed_sha256: meta.fixed_sha256,
        window_sha256: meta.window_sha256,
      },
      fixed,
      window,
      cases,
      comparisons,
      columns: {
        p50: keys,
        totals_by_kind: vector,
        kinds,
        paired_metrics: compareKeys,
        pair_columns: ["candidate_minus_baseline_p50", "increase", "unchanged", "decrease"],
      },
      metric_notes: {
        contract:
          "Only nest-born fast skips non-taunt chase; ordinary opportunistic adventurer attack before contact unchanged. Persistence records first surviving contact once, retains body and current usual relocation; guild attack uses same reach, damage multiplier and enemy cooldown after adventurer damage/kill resolution, so no double hit or dead arrival. Both adds fast guild-first on contact except eligible in-range taunt target. Other enemy roles/escorts and Hikui standing pressure unchanged.",
        windows:
          "Wave admission counts all ordinary standing + due (including escorts standing). Existing separate escort creation does not itself obey the window admission cap; peak live is total incl Hikui/escort. Weighted planned heads and actual weighted guild hits/loss are distinct. Weight follows global room before any local drops; no local reweight/accumulation. Per-wave/per-origin limits are arbitrarily small stress fixtures only (wave group4 vs other2; origin live+due group8 vs other4). Existing plans stay fixed and destroyed origins' live remain.",
        observation:
          "Damage to guild is effective, separate Hikui standing pressure; post-contact kills are nest-born enemies killed after recorded surviving contact (retained bodies may become extra kill/TP opportunity). enemy_raw_adv_damage uses ordinary raw hit event. Peak live and enemy_ticks use each pre-step View; retained is exact initial contact minus subsequent kill (including end), in-contact exact at end and sample peak each second. Other population maxima once per second or at exact window decision. First contact/hit p50 excludes nonoccurrence, case counts report exposure. Observed CPU per simulation step includes diagnostics/host conditions and is not included in deterministic raw hash; not browser/device benchmark.",
      },
      conclusion:
        "候補未採用。固定の因果と同seed実ラン・回復/防衛圧・出現上限の差を判断材料とする。正式判断は実試遊と関連仕様の再評価後。",
      limitations: [
        "技なし12職試遊・明示profile条件。通常の開放チャート・後続通常必殺技導入とは別。敵の射程・HP・出現成長・復活・TP等は候補間で固定。比較のための固定局所状態だけ手動で生成。",
        "女神の判断・標的優先や多部隊化は更新前。人の実試遊、実端末、正式値は未確定。",
      ],
      playtest: { status: "not_run" },
    };
    const compact =
      "{\n" +
      Object.entries(record)
        .map(
          ([k, v]) =>
            "  " +
            JSON.stringify(k) +
            ": " +
            (["fixed", "window", "cases", "comparisons"].includes(k)
              ? "[\n    " + v.map((x) => JSON.stringify(x)).join(",\n    ") + "\n  ]"
              : JSON.stringify(v)),
        )
        .join(",\n") +
      "\n}\n";
    writeFileSync(join(cache, "record.json"), compact);
    console.log("full", rows.length, sha(raw), sha(compact));
  }
}
