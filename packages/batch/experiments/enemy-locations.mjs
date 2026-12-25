// #530: observe positions/route travel/engagement in an isolated compiled copy.
// No gameplay parameter, geometry, target decision, or public View is changed.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import console from "node:console";
import { TICKS_PER_SECOND as TPS } from "@g-iolite/core";
import { makeFlowProbe, observeRunFlow, FLOW_COLUMNS } from "./combat-flow.mjs";
import { measurementSource, SIMULATION_INPUT_PATHS } from "./measurement-source.mjs";
import { sha } from "./carry-comparison.mjs";

const priorPath = "packages/batch/records/measure-combat-flow.json";
const prior = JSON.parse(readFileSync(priorPath, "utf8"));
const oldPath = "packages/batch/records/measure-overflow-pressure.json";
const old = JSON.parse(readFileSync(oldPath, "utf8"));
const dir = ".cache/530",
  minute = 60 * TPS;
const roles = ["defense", "early"],
  seeds = [1, 101];
const once = (s, a, b) => {
  assert.equal(s.split(a).length, 2, "compiled anchor changed: " + a);
  return s.replace(a, b);
};
function decorate(s) {
  assert.equal(sha(s), prior.compiled.overlay);
  s = once(
    s,
    "combatFlowStock() {",
    `locationClass(e) {
   return e.tier>0?"hikui":e.owner!==0?"escort":e.nest!==0?"wave":"other";
 }
 locationBand(d,reach=0){
   if(d===null)return "none";
   if(reach>0&&d<=reach)return "reach";
   return d<=300?"<=300":d<=600?"301-600":d<=1200?"601-1200":d<=2400?"1201-2400":">2400";
 }
 nearestLiving(e,live=this.advs.filter(a=>!a.downed)){
   let best=Infinity;
   for(const a of live)best=Math.min(best,dist2(e.pos,a.pos));
   return Number.isFinite(best)?isqrt(best):null;
 }
 locationMove(e,code,dx,dy,t=-1){
   if(!this.eventSink||this.tickNum%TICKS_PER_SECOND!==0||this.locationClass(e)!=="wave")return;
   // Sample one in ten real movement decisions; stride is a reused decision,
   // not a new targetFor call. "still" is not by itself a blocked path.
   this.eventSink(this.tickNum,121,e.kind,e.weight,code,Number(dx===0&&dy===0),Number(t>=0));
 }
 locationEvent(code,e,target=null,damage=0){
   if(!this.eventSink)return;
   this.eventSink(this.tickNum,code,this.locationClass(e),e.kind,e.weight,
     this.locationBand(isqrt(dist2(e.pos,this.guild)),this.tuning.guild_reach_range),
     this.locationBand(target===null?this.nearestLiving(e):isqrt(dist2(e.pos,target))),damage);
 }
 locationStock(){
   const live=this.advs.filter(a=>!a.downed);
   const terrain=this.locationTerrain??=this.terrainView();
   const groups={};
   const acc=(obj,key,e)=>{const row=obj[key]??= [0,0,0];row[0]++;row[1]+=e.weight;row[2]+=e.hp;};
   for(const e of this.enemies){
     const cls=this.locationClass(e), key=cls+"/"+e.kind;
     const group=groups[key]??={totals:{},guild:{},ally:{},route:{},range:{},flags:{}};
     const dg=isqrt(dist2(e.pos,this.guild)), da=this.nearestLiving(e,live);
     acc(group.totals,"all",e);acc(group.guild,this.locationBand(dg,this.tuning.guild_reach_range),e);
     acc(group.ally,this.locationBand(da),e);
     if(cls==="wave"){
       const c=cellOf(e.pos.x,e.pos.y), w=terrain.walk[c];
       // Guild field cost is a hypothetical direct-to-guild route, not the
       // actual detour/chase trajectory; no route cache/target call per entity.
       const walk=terrain.walk.length===0||terrain.direct[c]===1||c===cellOf(this.guild.x,this.guild.y)?dg:w===0x7fffffff?null:w;
       acc(group.route,this.locationBand(walk),e);
       acc(group.flags,e.detour?"detour":"noDetour",e);
       if(dg<=this.tuning.guild_reach_range){acc(group.flags,"insideGuild",e);if(e.stride===0)acc(group.flags,"guildGeometryEligible",e);}
     }else acc(group.route,"notGuildWalker",e);
     acc(group.flags,e.stride>0?"stride":"noStride",e);
     if(e.stride>0&&(e.stepX!==0||e.stepY!==0))acc(group.flags,"strideMoving",e);
     const enemyGeo=da!==null&&da<=this.enemyRange[e.kind],allyGeo=live.some(a=>this.fights(a)&&within(a.pos,e.pos,a.viewRng));
     acc(group.range,enemyGeo?(allyGeo?"both":"enemyOnly"):(allyGeo?"allyOnly":"neither"),e);
     if(enemyGeo)acc(group.flags,"enemyRangeGeometry",e);
     if(allyGeo)acc(group.flags,"allyFightingRangeGeometry",e);
     if(live.some(a=>within(a.pos,e.pos,a.viewRng)))acc(group.flags,"allyAnyRangeGeometry",e);
   }
   const squads=this.squads.map((q,i)=>{
     const a=live.filter(x=>x.squad===i+1),ds=a.map(x=>isqrt(dist2(x.pos,this.guild))),ranges=a.map(x=>x.viewRng);
     return {squad:i+1,members:a.length,fighting:a.filter(x=>this.fights(x)).length,guildDistance:a.length?[Math.min(...ds),Math.max(...ds)]:null,range:a.length?[Math.min(...ranges),Math.max(...ranges)]:null,order:q.kind};
   });
   return {groups,squads};
 }
 combatFlowStock() {`,
  );
  s = once(
    s,
    "allyHp:live.reduce((n,a)=>n+a.hp,0),",
    "position:this.locationStock(),allyHp:live.reduce((n,a)=>n+a.hp,0),",
  );
  // Actual movement branch instrumentation only, unchanged target/route code.
  s = once(
    s,
    "if (e.stride > 0) {\n                e.stride--;",
    'if (e.stride > 0) {\n                this.locationMove(e,"stride",e.stepX,e.stepY);\n                e.stride--;',
  );
  s = once(
    s,
    "this.enemyFightInto(e, t, this.enemyRange[e.kind], speed, slot, false)) {\n            return;",
    'this.enemyFightInto(e, t, this.enemyRange[e.kind], speed, slot, false)) {\n            this.locationMove(e,"chase",this.movesX[slot]-e.pos.x,this.movesY[slot]-e.pos.y,t);\n            return;',
  );
  s = once(
    s,
    "e.wayField = null;\n            }\n            return;",
    'e.wayField = null;\n            }\n            this.locationMove(e,"detour",this.movesX[slot]-e.pos.x,this.movesY[slot]-e.pos.y,t);\n            return;',
  );
  s = once(
    s,
    "this.routeStepInto(this.routeGuild, e.pos.x, e.pos.y, this.guild.x, this.guild.y, speed, slot);",
    'this.routeStepInto(this.routeGuild, e.pos.x, e.pos.y, this.guild.x, this.guild.y, speed, slot); this.locationMove(e,"guildRoute",this.movesX[slot]-e.pos.x,this.movesY[slot]-e.pos.y,t);',
  );
  // Triggered actual raw post-defense enemy hit, not assigned effective loss.
  s = once(
    s,
    "this.advDmg[t] = this.advDmg[t] + dmg;",
    "this.advDmg[t] = this.advDmg[t] + dmg; this.locationEvent(122,e,this.advs[t].pos,dmg);",
  );
  s = once(s, "kill(e) {", "kill(e) { this.locationEvent(123,e);");
  s = once(
    s,
    "this.guildHP -= e.attack * this.tuning.guild_damage_ratio;",
    "this.locationEvent(124,e); this.guildHP -= e.attack * this.tuning.guild_damage_ratio;",
  );
  return s;
}
function observer() {
  const move = new Map(),
    event = new Map();
  return {
    event(t, k, a, b, c, d, e, f) {
      if (k === 121) {
        const key = [Math.floor(t / minute), a, c, d, e].join("/");
        const row = move.get(key) ?? [0, 0];
        row[0]++;
        row[1] += b;
        move.set(key, row);
      } else if (k >= 122 && k <= 124) {
        const key = [Math.floor(t / minute), k, a, b, d, e].join("/");
        const row = event.get(key) ?? [0, 0, 0];
        row[0]++;
        row[1] += c;
        row[2] += f;
        event.set(key, row);
      }
    },
    get() {
      return { move: [...move.entries()].sort(), event: [...event.entries()].sort() };
    },
  };
}
const sumRows = (a) => a.reduce((x, y) => x.map((v, i) => v + y[i]), [0, 0, 0]);
function checkStock(s) {
  const total = sumRows(Object.values(s.position.groups).map((g) => g.totals.all));
  assert.deepEqual(total, [s.enemyCount, s.enemyWeight, s.enemyHp]);
  for (const g of Object.values(s.position.groups)) {
    for (const key of ["guild", "ally", "route", "range"])
      assert.deepEqual(sumRows(Object.values(g[key])), g.totals.all);
    for (const key of [
      "detour",
      "noDetour",
      "stride",
      "noStride",
      "strideMoving",
      "insideGuild",
      "guildGeometryEligible",
      "enemyRangeGeometry",
      "allyFightingRangeGeometry",
      "allyAnyRangeGeometry",
    ])
      if (g.flags[key]) assert(g.flags[key].every((v, i) => v <= g.totals.all[i]));
  }
}
function fixed(core) {
  const events = [],
    sim = core.newSim({ seed: 42, setup: prior.setups[0].setup }, (...a) => {
      if (a[1] >= 121 && a[1] <= 124) events.push(a);
    });
  const g = sim.guild,
    r = sim.tuning.guild_reach_range;
  const p = (d) => ({ x: g.x + d, y: g.y });
  sim.fixtureEnemy(p(r), 100, 5);
  sim.fixtureEnemy(p(r + 1), 100, 5);
  sim.fixtureEnemy(p(600), 100, 5);
  const stock = sim.combatFlowStock();
  checkStock(stock);
  const wave = stock.position.groups["wave/0"];
  assert(wave);
  assert.equal(wave.guild.reach[0], 1);
  assert.equal(wave.flags.guildGeometryEligible[0], 1);
  assert.equal(wave.guild["<=300"][0], 1);
  assert.equal(wave.guild["301-600"][0], 1);
  const terrain = sim.terrainView();
  assert(terrain.walk.length > 0);
  const before = sim.enemies.length;
  sim.takeArrivals();
  assert.equal(sim.enemies.length, before - 1);
  assert.equal(events.filter((e) => e[1] === 124).length, 1);
  // Actual move/attack path: place a nest-born ordinary enemy at living ally.
  const routeCell = terrain.route.findIndex(
    (n, c) => n >= 0 && terrain.direct[c] === 0 && terrain.walk[c] < 0x7fffffff,
  );
  assert(routeCell >= 0);
  const routePos = {
    x: terrain.origin + (routeCell % terrain.size) * terrain.cell + Math.floor(terrain.cell / 2),
    y:
      terrain.origin +
      Math.floor(routeCell / terrain.size) * terrain.cell +
      Math.floor(terrain.cell / 2),
  };
  const cost = terrain.walk[routeCell];
  const prev = sim.locationStock().groups["wave/0"].route[sim.locationBand(cost)]?.[0] ?? 0;
  sim.fixtureEnemy(routePos, 100, 5);
  const next = sim.locationStock().groups["wave/0"].route[sim.locationBand(cost)][0];
  assert.equal(next, prev + 1);
  const a = sim.advs.find((a) => !a.downed);
  assert(a);
  sim.fixtureEnemy(a.pos, 1, 10);
  sim.step([]);
  assert(events.some((e) => e[1] === 121));
  assert(events.some((e) => e[1] === 122));
  assert(events.some((e) => e[1] === 123));
  checkStock(sim.combatFlowStock());
  return {
    stock: stock.position,
    waveWeight: wave.totals.all[1],
    routeFixture: { cost, band: sim.locationBand(cost), cell: routeCell },
    events,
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
          oldPath,
          ...[
            "enemy-locations",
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
  const probe = await makeFlowProbe(tmp, decorate);
  assert.equal(probe.raw, prior.compiled.raw);
  const fixture = fixed(probe.core);
  if (mode === "fixed") console.log(JSON.stringify(fixture));
  else if (mode === "observe") {
    const rows = [];
    for (const prep of prior.setups)
      for (const role of roles)
        for (const seed of seeds) {
          const o = observer(),
            r = observeRunFlow(probe.core, prep.setup, role, seed, true, seed === 1, o);
          for (const w of r.windows) {
            assert.deepEqual(
              [w.enemyHpResidual, w.enemyCountResidual, w.allyHpResidual, w.guildResidual],
              [0, 0, 0, 0],
            );
            checkStock(w.end);
          }
          checkStock(r.initial);
          const combatTotals = Object.fromEntries(
            FLOW_COLUMNS.map((k) => [k, r.windows.reduce((n, w) => n + w.flow[k], 0)]),
          );
          const a = old.paired_rows.find(
              (x) => x[0] === prep.id && x[1] === role && x[2] === seed,
            )[3],
            cols = old.pair_columns;
          assert.deepEqual(
            cols.slice(0, 11).map((k) => r.result[k]),
            a.slice(0, 11),
          );
          for (const k of cols.slice(19, 30)) assert.equal(combatTotals[k], a[cols.indexOf(k)]);
          const m = o.get();
          const counts = (kind) =>
            m.event
              .filter(([k]) => Number(k.split("/")[1]) === kind)
              .reduce((n, [, v]) => n + v[0], 0);
          assert.equal(counts(123), r.result.kills);
          assert.equal(counts(124), combatTotals.contacts);
          const rawHits = m.event
            .filter(([k]) => Number(k.split("/")[1]) === 122)
            .reduce((n, [, v]) => n + v[2], 0);
          assert.equal(rawHits, combatTotals.allyRawDamage);
          rows.push({ prep: prep.id, ...r, combatTotals, locations: m });
        }
    const record = {
      source: identity,
      compiled: { raw: probe.raw, overlay: probe.overlay },
      fixed: fixture,
      rows,
      checks: { sha: sha(JSON.stringify(rows)), replay: rows.length },
    };
    writeFileSync(join(dir, "observe.json"), JSON.stringify(record) + "\n");
    console.log(
      JSON.stringify(
        rows.map((r) => [
          r.prep,
          r.role,
          r.seed,
          r.result,
          r.windows.length,
          r.locations.move.length,
          r.locations.event.length,
        ]),
      ),
    );
  } else throw Error("expected fixed/observe");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
