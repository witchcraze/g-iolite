// #509: isolated behavior overlay; no product source, tuning or rules changes.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import console from "node:console";
import {
  EV_ARRIVE,
  EV_GUILD_HIT,
  EV_ENEMY_HIT,
  TICKS_PER_SECOND as TPS,
  within,
} from "@g-iolite/core";
import { makeFlowProbe } from "./combat-flow.mjs";
import { measurementSource, SIMULATION_INPUT_PATHS } from "./measurement-source.mjs";

const priorPath = "packages/batch/records/measure-overflow-pressure.json";
const prior = JSON.parse(readFileSync(priorPath, "utf8"));
const dir = ".cache/509";
const provenance = measurementSource({
  inputPaths: [
    ...SIMULATION_INPUT_PATHS,
    priorPath,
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
    contacts: 2,
    plain,
    taunt,
    dead,
    ordinary: 21,
  };
}
mkdirSync(dir, { recursive: true });
const tmp = mkdtempSync(join(dir, "overlay-"));
try {
  for (const name of ["base", "walk"]) mkdirSync(join(tmp, name));
  const base = await makeFlowProbe(join(tmp, "base"));
  const walk = await makeFlowProbe(join(tmp, "walk"), decorate);
  assert.equal(base.raw, walk.raw);
  assert.equal(base.raw, prior.compiled.raw);
  assert.equal(process.argv[2], "fixed");
  console.log(
    JSON.stringify({
      source,
      base: base.overlay,
      walk: walk.overlay,
      fixed: fixed(base.core, walk.core),
    }),
  );
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
