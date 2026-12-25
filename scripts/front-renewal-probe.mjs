// #489: actual ring/age/finite emission accounting. Isolated dist only.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import process from "node:process";
import console from "node:console";
import {
  RULES_VERSION,
  TICKS_PER_SECOND,
  RUN_TICKS,
  resolveTuning,
  defaultContent,
  walkToGuild,
  isqrt,
  within,
  EV_NEST_FORECAST,
  EV_NEST_OPEN,
  EV_NEST_DESTROY,
  EV_ADV_HIT_NEST,
  EV_ADV_HIT,
  EV_REVIVE,
  EV_DOWN,
} from "@g-iolite/core";
import { resolveSetupPreset } from "@g-iolite/session";
import { botSeed, botSeedStr, play } from "../packages/batch/dist/index.js";
import {
  measurementSource,
  SIMULATION_INPUT_PATHS,
  SESSION_PRESET_INPUT_PATHS,
} from "../packages/batch/experiments/measurement-source.mjs";

const cache = ".cache/489",
  path = "scripts/front-renewal-probe.mjs";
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
const read = (path) => readFileSync(path, "utf8"),
  write = (path, x) => writeFileSync(path, JSON.stringify(x) + "\n");
const sha = (x) =>
  createHash("sha256")
    .update(typeof x === "string" ? x : JSON.stringify(x))
    .digest("hex");
const sum = (xs) => xs.reduce((a, b) => a + b, 0),
  med = (xs) => {
    if (!xs.length) return null;
    const a = [...xs].sort((x, y) => x - y),
      i = Math.floor(a.length / 2);
    return a.length % 2 ? a[i] : (a[i - 1] + a[i]) / 2;
  };
const stat = (xs) => [
  xs.length,
  med(xs),
  xs.length ? Math.min(...xs) : null,
  xs.length ? Math.max(...xs) : null,
];
const originalPath = "packages/core/dist/sim.js",
  original = read(originalPath);
const ALLOC = 120,
  EMIT = 121,
  CANCEL = 122,
  NATURAL = 123,
  RETIRE = 124,
  DROP = 125,
  VIRTUAL = 126;
const groups = [
    [1, 2, 3],
    [101, 102, 103],
  ],
  roles = ["gather_mix", "skilled_human"],
  preps = ["bronze", "gold"];
const preparations = {
  bronze: resolveSetupPreset("nest_composition_trial"),
  gold: {
    ...resolveSetupPreset("jobs_gold"),
    nest_composition: true,
    tuning: { ...resolveSetupPreset("jobs_gold").tuning, strong_max_percent: 0 },
  },
};
assert.deepEqual(resolveSetupPreset("guild_attack_trial"), {
  ...preparations.bronze,
  guild_attack_trial: true,
});
const setupFor = (p, on) => ({ ...preparations[p], ...(on ? { guild_attack_trial: true } : {}) });
const minute = 60 * TICKS_PER_SECOND,
  exposure = 5 * minute;
const target = (depth, t) =>
  Math.min(
    t.max_open_nests,
    t.start_open_nests + Math.min(t.nest_ring_steps, Math.trunc((depth - 1) / t.nest_ring_depths)),
  );
function once(s, a, b) {
  assert.equal(s.split(a).length, 2, "compiled anchor changed: " + a);
  return s.replace(a, b);
}
async function overlay(dir, spec = { name: "base" }) {
  const pkg = (p) => join(dir, "node_modules/@g-iolite", p);
  for (const p of ["core", "bots"]) {
    mkdirSync(pkg(p), { recursive: true });
    cpSync("packages/" + p + "/dist", join(pkg(p), "dist"), { recursive: true });
    cpSync("packages/" + p + "/package.json", join(pkg(p), "package.json"));
  }
  const file = join(pkg("core"), "dist/sim.js");
  let s = read(file);
  assert.equal(s, original);
  s = once(
    s,
    "return {\n            tick,\n            nest: n.id,\n            swarm,",
    "this.eventSink?.(this.tickNum,120,n.id,size,weight); return {\n            tick,\n            nest: n.id,\n            swarm,",
  );
  s = once(
    s,
    "e.nest = sp.nest;",
    "e.nest = sp.nest; this.eventSink?.(this.tickNum,121,sp.nest,sp.weight,e.id);",
  );
  s = once(
    s,
    "this.pending[write] = sp;\n                write++;\n            }",
    "this.pending[write] = sp;\n                write++;\n            }else this.eventSink?.(this.tickNum,122,n.id,sp.kinds.length,sp.weight);",
  );
  const finite = spec.name.startsWith("finite"),
    frontier = spec.name === "front_oldest" || spec.name === "outer_slot";
  if (finite || frontier) {
    let init = finite
      ? "nn.expBudget=" + spec.budget + ";nn.expAllocated=0;nn.expEmitted=0;"
      : "nn.expDeadline=-1;";
    if (spec.name === "outer_slot")
      init +=
        "if(!small&&(initial||this.expOuterId===undefined||this.nestByID(this.expOuterId).destroyed))this.expOuterId=nn.id;";
    s = once(s, "this.nests.push(nn);", init + "this.nests.push(nn);");
    // Reserve head count at window allocation, move reservation to emitted at
    // spawnDue. Weight remains the original global window weight.
    if (finite) {
      s = once(
        s,
        "this.eventSink?.(this.tickNum,120,n.id,size,weight);",
        "n.expAllocated+=size;this.eventSink?.(this.tickNum,120,n.id,size,weight);",
      );
      s = once(
        s,
        "this.eventSink?.(this.tickNum,121,sp.nest,sp.weight,e.id);",
        "nn.expEmitted++;this.eventSink?.(this.tickNum,121,sp.nest,sp.weight,e.id);",
      );
    }
    const retire = finite
      ? "for(const n of this.nests){if(!n.destroyed&&n.open&&n.expEmitted===n.expBudget){if(this.pending.some(p=>p.nest===n.id))throw Error('finite exhausted with reservation');n.open=false;n.destroyed=true;n.hp=0;this.eventSink?.(this.tickNum,123,n.id,0,0);}}"
      : "const steps=this.ringSteps(),previous=this.expLastSteps??0;this.expLastSteps=steps;const pendingRetirement=this.nests.some(n=>!n.destroyed&&n.expDeadline>=0);" +
        "for(const n of this.nests){if(!n.destroyed&&n.expDeadline>=0&&this.tickNum>=n.expDeadline&&!this.pending.some(p=>p.nest===n.id)){n.open=false;n.destroyed=true;n.hp=0;this.eventSink?.(this.tickNum,123,n.id,0,0);}}" +
        "if(steps>previous&&!pendingRetirement){const eligible=n=>!n.destroyed&&n.open&&(n.small||n.ring<this.ring());" +
        (spec.name === "front_oldest"
          ? "const chosen=this.nests.find(eligible);"
          : "const chosen=this.nestByID(this.expOuterId);") +
        "if(chosen&&eligible(chosen)){chosen.expDeadline=this.tickNum+" +
        minute +
        ";this.eventSink?.(this.tickNum,124,chosen.id,chosen.expDeadline,0);}}";
    s = once(
      s,
      `updateNests() {
        let live = 0;`,
      "updateNests() {" +
        retire +
        `
        let live = 0;`,
    );
    // Reassign only overflow from the original random distribution. Keep
    // total and weight where possible; explicit drop if no eligible capacity.
    // Do not carry the rejected head counts into a later burst.
    s = once(
      s,
      `this.rec.spawn_decided += total;
        this.event2(EV_WINDOW, start, total);`,
      "const expPhaseBefore=this.compositionPhase;",
    );
    const cap = finite
      ? "n.expBudget-n.expAllocated"
      : "(n.expDeadline>=0&&this.tickNum>=n.expDeadline?0:total)";
    s = once(
      s,
      "const swarmPct = bandPercent(start, 20, 40, 60);",
      "const capacities=open.map(id=>{const n=this.nestByID(id);return " +
        cap +
        ";});let overflow=0;" +
        "for(let i=0;i<counts.length;i++){const keep=Math.min(counts[i],capacities[i]);overflow+=counts[i]-keep;counts[i]=keep;}" +
        "let remaining=overflow;while(remaining>0){let added=0;for(let i=0;i<counts.length&&remaining>0;i++){if(counts[i]<capacities[i]){counts[i]++;remaining--;added++;}}if(!added)break;}" +
        "if(overflow)this.eventSink?.(this.tickNum,125,remaining,overflow-remaining,weight);total-=remaining;" +
        "if(total===0)this.compositionPhase=expPhaseBefore;this.rec.spawn_decided+=total;this.event2(EV_WINDOW,start,total);" +
        "const swarmPct = bandPercent(start, 20, 40, 60);",
    );
    if (finite && spec.reward) {
      // Nominal unweighted normal-enemy equivalent at destruction's CURRENT
      // depth/stage. Reserved and never scheduled slots are both un-emitted;
      // neither receives imaginary kills/depth or the existing nest bonus.
      const tp =
        spec.reward === "both"
          ? "remaining*killLoot(ENEMY_NORMAL,this.stage(),0,this.tuning)"
          : "0";
      s = once(
        s,
        "this.credit(n.id);",
        "const remaining=n.expBudget-n.expEmitted, score=remaining*(100+(this.depth-1)*this.tuning.kill_score_depth_step_percent), tp=" +
          tp +
          ";" +
          "this.expVirtualScoreCenti=(this.expVirtualScoreCenti??0)+score;this.loot+=tp;this.eventSink?.(this.tickNum,126,n.id,score,tp);this.credit(n.id);",
      );
      s = once(
        s,
        "const scoreNests = this.destroyed * this.tuning.nest_score;",
        "const scoreNests = this.destroyed * this.tuning.nest_score+Math.trunc((this.expVirtualScoreCenti??0)/100);",
      );
    }
    s = once(
      s,
      "fnvInt(h, this.destroyed);",
      "fnvInt(h, this.destroyed);fnvInt(h,this.expVirtualScoreCenti??0);fnvInt(h,this.expLastSteps??0);fnvInt(h,this.expOuterId??0);",
    );
    s = once(
      s,
      "fnvInt(h, n.hp);",
      "fnvInt(h, n.hp);" +
        (finite
          ? "fnvInt(h,n.expBudget);fnvInt(h,n.expAllocated);fnvInt(h,n.expEmitted);"
          : "fnvInt(h,n.expDeadline);"),
    );
  }
  writeFileSync(file, s);
  return {
    core: await import(pathToFileURL(join(pkg("core"), "dist/index.js")).href),
    bots: await import(pathToFileURL(join(pkg("bots"), "dist/index.js")).href),
    sha256: sha(s),
  };
}

function observe(o, p, role, seed, on, name, budget = null) {
  const setup = setupFor(p, on),
    t = resolveTuning(setup.tuning).tuning;
  const player = o.bots.createRunBot(role, setup, botSeed(1, role));
  const nests = new Map(),
    down = new Map(),
    revived = new Map(),
    cycles = [];
  let dropWeight = 0,
    spillWeight = 0;
  let natural = 0,
    dropped = 0,
    spill = 0,
    virtualScoreCenti = 0,
    virtualTpCenti = 0;
  let peakLive = 0,
    peakEnemies = 0,
    peakPending = 0,
    outerlessTicks = 0,
    fullOldTicks = 0,
    maxRingTicks = 0,
    maxRingOuterless = 0,
    commands = 0;
  const ringChanges = [],
    snapshots = [];
  let sim;
  function nest(id) {
    const x = nests.get(id);
    assert(x, "missing nest " + id);
    return x;
  }
  function markHit(id, tick) {
    const r = revived.get(id);
    if (r && r.attack === null) r.attack = tick;
  }
  sim = o.core.newSim({ seed, setup }, (tick, k, a, b, c) => {
    if (k === EV_NEST_FORECAST)
      nests.set(a, {
        id: a,
        forecast: tick,
        open: null,
        ended: null,
        endKind: null,
        ring: null,
        planned: null,
        walk: null,
        radial: null,
        small: null,
        reserved: 0,
        emitted: 0,
        canceled: 0,
        allocated: 0,
        reservedWeight: 0,
        emittedWeight: 0,
        canceledWeight: 0,
        allocatedWeight: 0,
        emitted5min: 0,
        lastHit: null,
        announceRetire: null,
        retireDeadline: null,
        naturalTargeted: 0,
        naturalRecentlyHit: false,
        naturalEnemies: 0,
        virtualRemaining: 0,
        virtualScoreCenti: 0,
        virtualTpCenti: 0,
      });
    else if (k === EV_NEST_OPEN) nest(a).open = tick;
    else if (k === ALLOC) {
      const n = nest(a);
      n.reserved += b;
      n.allocated += b;
      n.reservedWeight += b * c;
      n.allocatedWeight += b * c;
    } else if (k === EMIT) {
      const n = nest(a);
      assert(n.reserved > 0);
      n.reserved--;
      n.emitted++;
      n.reservedWeight -= b;
      n.emittedWeight += b;
      if (n.open !== null && tick - n.open < exposure) n.emitted5min++;
    } else if (k === CANCEL) {
      const n = nest(a);
      n.reserved -= b;
      n.canceled += b;
      n.reservedWeight -= b * c;
      n.canceledWeight += b * c;
      assert(n.reserved >= 0);
    } else if (k === EV_NEST_DESTROY) {
      const n = nest(a);
      assert(n.ended === null);
      n.ended = tick;
      n.endKind = "active";
    } else if (k === RETIRE) {
      const n = nest(a);
      n.announceRetire = tick;
      n.retireDeadline = b;
    } else if (k === NATURAL) {
      const n = nest(a);
      assert(n.ended === null && n.reserved === 0);
      n.ended = tick;
      n.endKind = "natural";
      natural++;
      const coreNest = sim.nests[a - 1];
      n.naturalTargeted = sim.squads.filter(
        (s) => s.point.x === coreNest.pos.x && s.point.y === coreNest.pos.y,
      ).length;
      n.naturalRecentlyHit = n.lastHit !== null && tick - n.lastHit <= 10 * TICKS_PER_SECOND;
      n.naturalEnemies = sim.enemies.filter((e) => e.nest === a).length;
    } else if (k === DROP) {
      dropped += a;
      spill += b;
      dropWeight += a * c;
      spillWeight += b * c;
    } else if (k === VIRTUAL) {
      const n = nest(a);
      n.virtualRemaining = budget - n.emitted;
      n.virtualScoreCenti = b;
      n.virtualTpCenti = c;
      virtualScoreCenti += b;
      virtualTpCenti += c;
    } else if (k === EV_ADV_HIT_NEST) {
      nest(b).lastHit = tick;
      markHit(a, tick);
    } else if (k === EV_ADV_HIT) markHit(a, tick);
    else if (k === EV_DOWN) {
      const m = sim.advs.find((x) => x.id === a);
      assert(m);
      revived.delete(a);
      const r = {
        down: tick,
        near: within(m.pos, sim.guild, 600),
        revive: null,
        paid: null,
        attack: null,
      };
      down.set(a, r);
      cycles.push(r);
    } else if (k === EV_REVIVE) {
      const r = down.get(a);
      assert(r);
      down.delete(a);
      r.revive = tick;
      r.paid = b === 1;
      revived.set(a, r);
    }
  });
  const terrain = sim.terrainView();
  player.useTerrain?.(terrain);
  const buf = o.core.createViewBuffer();
  let v = sim.viewInto(buf),
    seen = 0,
    prevRing = null;
  function update() {
    while (seen < sim.nests.length) {
      const n = sim.nests[seen++],
        r = nest(n.id);
      r.ring = n.ring;
      r.small = n.small;
      r.planned = n.small ? t.small_nest_radius : n.ring;
      r.walk = walkToGuild(terrain, v.guild, n.pos);
      r.radial = isqrt((n.pos.x - v.guild.x) ** 2 + (n.pos.y - v.guild.y) ** 2);
    }
  }
  function snapshot() {
    const live = sim.nests.filter((n) => !n.destroyed),
      outer = live.filter((n) => !n.small && n.ring === v.nest_ring);
    return [
      v.tick,
      v.depth,
      v.nest_ring,
      live.length,
      live.filter((n) => n.open).length,
      outer.length,
      live.filter((n) => n.small || n.ring < v.nest_ring).length,
      Math.max(0, ...live.map((n) => nest(n.id).walk)),
      Math.max(0, ...live.map((n) => nest(n.id).radial)),
      sim.pending.reduce((s, x) => s + x.kinds.length, 0),
      v.enemies.length,
      v.guild_durability,
      sim.rec.spawn_decided,
      sim.rec.spawned,
      v.nests_destroyed,
      natural,
      v.loot,
      sim.rec.commands_accepted,
      sim.rec.downs,
    ];
  }
  const init = v.guild_durability;
  while (!sim.over()) {
    update();
    const live = sim.nests.filter((n) => !n.destroyed),
      outer = live.some((n) => !n.small && n.ring === v.nest_ring);
    if (v.nest_ring !== prevRing) {
      ringChanges.push(snapshot());
      prevRing = v.nest_ring;
    }
    if (v.tick % minute === 0) snapshots.push(snapshot());
    if (v.nest_ring > t.nest_ring_start && !outer) {
      outerlessTicks++;
      if (live.length >= target(v.depth, t)) fullOldTicks++;
    }
    if (v.nest_ring === t.nest_ring_start + t.nest_ring_steps * t.nest_ring_step) {
      maxRingTicks++;
      if (!outer) maxRingOuterless++;
    }
    peakLive = Math.max(peakLive, live.length);
    peakEnemies = Math.max(peakEnemies, sim.enemies.length);
    peakPending = Math.max(
      peakPending,
      sim.pending.reduce((s, x) => s + x.kinds.length, 0),
    );
    assert(live.length <= t.max_open_nests);
    const cmds = player.act(v);
    commands += cmds.length;
    sim.step(cmds);
    v = sim.viewInto(buf);
  }
  update();
  if (v.nest_ring !== prevRing) ringChanges.push(snapshot());
  if (sim.result().won && sim.result().end_tick === RUN_TICKS) snapshots.push(snapshot());
  const result = sim.result(),
    rec = result.record,
    ns = [...nests.values()];
  for (const n of ns) {
    assert.equal(n.allocated, n.emitted + n.canceled + n.reserved);
    assert.equal(n.allocatedWeight, n.emittedWeight + n.canceledWeight + n.reservedWeight);
    const pending = sim.pending.filter((x) => x.nest === n.id);
    assert.equal(n.reserved, sum(pending.map((x) => x.kinds.length)));
    assert.equal(n.reservedWeight, sum(pending.map((x) => x.weight * x.kinds.length)));
    if (n.ended !== null) assert.equal(n.reserved, 0);
    if (budget !== null) assert(n.allocated <= budget);
  }
  assert.equal(rec.spawn_decided, sum(ns.map((n) => n.allocated)));
  assert.equal(result.nests_destroyed, ns.filter((n) => n.endKind === "active").length);
  assert.equal(natural, ns.filter((n) => n.endKind === "natural").length);
  assert.equal(
    result.score_nests,
    result.nests_destroyed * t.nest_score + Math.trunc(virtualScoreCenti / 100),
  );
  assert.equal(cycles.length, rec.downs);
  const spent = sum(rec.loot_spent.map((s) => s.loot_centi));
  assert.equal(
    rec.loot_start_centi + rec.loot_time_centi + rec.loot_kills_centi + virtualTpCenti - spent,
    sim.loot,
  );
  const revival = Object.fromEntries(
    [true, false].map((near) => {
      const a = cycles.filter((c) => c.near === near),
        r = a.filter((c) => c.revive !== null);
      return [
        near ? "near" : "far",
        {
          down: a.length,
          natural: r.filter((c) => !c.paid).length,
          paid: r.filter((c) => c.paid).length,
          wait: stat(r.map((c) => c.revive - c.down)),
          offense: stat(r.filter((c) => c.attack !== null).map((c) => c.attack - c.revive)),
        },
      ];
    }),
  );
  return {
    prep: p,
    role,
    seed,
    on,
    name,
    bot_seed: botSeedStr(1, role),
    result,
    nests: ns,
    snapshots,
    ringChanges,
    peakLive,
    peakEnemies,
    peakPending,
    outerlessTicks,
    fullOldTicks,
    maxRingTicks,
    maxRingOuterless,
    commands,
    natural,
    dropped,
    spill,
    virtualScoreCenti,
    virtualTpCenti,
    spent,
    initialHp: init,
    endHp: v.guild_durability,
    revival,
    ...(name.startsWith("base") ? {} : { dropWeight, spillWeight }),
  };
}

// Synthetic actual methods, not full-run data. The tiny capacity deliberately
// stresses allocation and pending cancellation. The normal run budget is B.
function fixedFinite(o, reward) {
  const rows = [];
  for (const seed of [1, 101]) {
    const make = (extra = {}) => {
      const events = [];
      const setup = {
        ...setupFor("bronze", true),
        tuning: {
          ...setupFor("bronze", true).tuning,
          terrain_land_count: 0,
          spawn_per_window: 5000,
          ...extra,
        },
      };
      const sim = o.core.newSim({ seed, setup }, (...e) => events.push(e));
      return { sim, events, setup };
    };
    const f = make(),
      sim = f.sim,
      n = sim.nests[0];
    n.expBudget = 3;
    sim.pending.push(sim.newSpawn(n, 0, false, 1, 0, 1000));
    sim.spawnDue();
    const alive = sim.enemies.find((e) => e.nest === n.id);
    assert(alive);
    sim.pending.push(sim.newSpawn(n, 2, true, 2, 0, 1500));
    assert.equal(n.expEmitted, 1);
    assert.equal(n.expAllocated, 3);
    const before = sim.result(),
      loot = sim.loot;
    sim.destroyNest(n);
    assert.equal(sim.pending.filter((p) => p.nest === n.id).length, 0);
    assert(sim.enemies.includes(alive));
    const result = sim.result();
    assert.equal(result.nests_destroyed - before.nests_destroyed, 1);
    assert.equal(result.kills, before.kills);
    assert.equal(result.score_nests - before.score_nests, sim.tuning.nest_score + (reward ? 2 : 0));
    const baseLoot = defaultContent().enemies.find((e) => e.name === "normal").loot;
    assert.equal(
      sim.loot - loot,
      reward === "both" ? 2 * baseLoot * sim.tuning.kill_loot_percent : 0,
    );
    assert.equal(
      f.events.filter((e) => e[1] === CANCEL && e[2] === n.id).reduce((s, e) => s + e[3], 0),
      2,
    );
    rows.push({
      seed,
      case: "active",
      reward: reward ?? null,
      emitted: 1,
      canceled: 2,
      retained: sim.enemies.includes(alive),
      score_delta: result.score - before.score,
      tp_centi: sim.loot - loot,
      depth: sim.depth,
      gauge: sim.gauge,
      count: sim.countEsc,
      window: sim.windowLen,
      strong: sim.strongPct,
    });
    const g = make(),
      s = g.sim,
      nn = s.nests[0];
    nn.expBudget = 3;
    s.pending.push(s.newSpawn(nn, 0, true, 3, 0, 1500));
    s.spawnDue();
    const prior = s.result(),
      beforeLoot = s.loot,
      beforeDepth = s.depth,
      beforeGauge = s.gauge,
      live = s.nests.length;
    s.updateNests();
    assert(nn.destroyed && !nn.open);
    assert.equal(s.enemies.filter((e) => e.nest === nn.id).length, 3);
    assert.equal(s.result().score, prior.score);
    assert.equal(s.result().nests_destroyed, prior.nests_destroyed);
    assert.equal(s.depth, beforeDepth);
    assert.equal(s.gauge, beforeGauge);
    assert.equal(s.loot, beforeLoot);
    assert.equal(s.nests.length, live + 1);
    rows.push({
      seed,
      case: "natural",
      retained: 3,
      weight: 1500,
      score_delta: 0,
      tp_centi: 0,
      replacement_ring: s.nests.at(-1).ring,
    });
    const h = make(),
      a = h.sim;
    for (const z of a.nests) z.expBudget = 1;
    a.tickNum = a.nextWindow - a.tuning.window_decide_ahead;
    a.decideWindow();
    const count = sum(a.pending.map((x) => x.kinds.length));
    assert.equal(count, 3);
    assert.equal(a.rec.spawn_decided, 3);
    const drops = h.events.filter((e) => e[1] === DROP).reduce((s, e) => s + e[2], 0);
    assert.equal(drops, 2);
    assert(a.nests.every((x) => x.expAllocated <= x.expBudget));
    assert.equal(a.carry, 0);
    rows.push({
      seed,
      case: "overflow",
      allocated: count,
      drops,
      spill: h.events.filter((e) => e[1] === DROP).reduce((s, e) => s + e[3], 0),
      carry: a.carry,
    });
    const w = make({ max_enemies: 2 }),
      ws = w.sim;
    for (const z of ws.nests) z.expBudget = 3;
    ws.tickNum = ws.nextWindow - ws.tuning.window_decide_ahead;
    ws.decideWindow();
    assert.equal(sum(ws.pending.map((x) => x.kinds.length)), 2);
    assert.equal(ws.rec.spawn_decided, 2);
    assert(ws.pending.every((x) => x.weight === 2500));
    rows.push({ seed, case: "global_cap_weight", head: 2, weight: 2500, rejected: ws.capped });
  }
  return rows;
}
function fixedFront(o, mode) {
  const rows = [];
  for (const seed of [1, 101]) {
    const events = [];
    const setup = {
      ...setupFor("bronze", true),
      tuning: { ...setupFor("bronze", true).tuning, terrain_land_count: 0 },
    };
    const sim = o.core.newSim({ seed, setup }, (...e) => events.push(e));
    // Fill cap at step 3 without triggering renewal, then jump to step 5.
    sim.depth = 7;
    sim.expLastSteps = 3;
    sim.updateNests();
    assert.equal(sim.nests.filter((n) => !n.destroyed).length, 6);
    sim.depth = 11;
    sim.tickNum = 10;
    sim.updateNests();
    const chosen = sim.nests.find((n) => n.expDeadline >= 0);
    assert(chosen);
    assert.equal(chosen.id, mode === "front_oldest" ? 1 : 3);
    assert.equal(chosen.expDeadline, 10 + minute);
    assert.equal(events.filter((e) => e[1] === RETIRE).length, 1);
    // Still receives committed waves during grace; no new reservation after
    // grace, but prior pending is consumed before retirement.
    sim.pending.push(sim.newSpawn(chosen, chosen.expDeadline + 10, false, 1, 0, 1000));
    sim.squads[0].point = { ...chosen.pos };
    const depth = sim.depth,
      gauge = sim.gauge,
      loot = sim.loot,
      score = sim.result().score;
    sim.tickNum = chosen.expDeadline;
    sim.updateNests();
    assert(!chosen.destroyed);
    sim.nextWindow = sim.tickNum + sim.tuning.window_decide_ahead;
    sim.decideWindow();
    assert.equal(
      sum(sim.pending.filter((p) => p.nest === chosen.id).map((p) => p.kinds.length)),
      1,
    );
    sim.tickNum = chosen.expDeadline + 10;
    sim.spawnDue();
    assert(sim.enemies.some((e) => e.nest === chosen.id));
    sim.tickNum++;
    sim.updateNests();
    assert(chosen.destroyed);
    assert.equal(sim.nests.filter((n) => !n.destroyed).length, 6);
    assert.equal(sim.nests.at(-1).ring, sim.ring());
    assert(sim.enemies.some((e) => e.nest === chosen.id));
    assert.equal(sim.depth, depth);
    assert.equal(sim.gauge, gauge);
    assert.equal(sim.loot, loot);
    assert.equal(sim.result().score, score);
    rows.push({
      seed,
      mode,
      chosen: chosen.id,
      small: chosen.small,
      deadline: chosen.expDeadline,
      retired: sim.tickNum,
      retained: 1,
      replacement_ring: sim.ring(),
      cap: 6,
      targeted: true,
    });
    // A second widening while a retirement is already pending coalesces;
    // active destruction before grace gets the OLD ordinary credit, not
    // natural expiry or finite-virtual reward, and cancels its reservation.
    const ev2 = [],
      s2 = o.core.newSim({ seed, setup }, (...e) => ev2.push(e));
    s2.depth = 3;
    s2.tickNum = 10;
    s2.updateNests();
    const chosen2 = s2.nests.find((n) => n.expDeadline >= 0);
    assert(chosen2);
    s2.depth = 7;
    s2.tickNum = 11;
    s2.updateNests();
    assert.equal(ev2.filter((e) => e[1] === RETIRE).length, 1);
    s2.pending.push(s2.newSpawn(chosen2, 12, false, 1, 0, 1000));
    const b2 = s2.result(),
      t2 = s2.loot;
    s2.destroyNest(chosen2);
    assert.equal(s2.result().nests_destroyed, b2.nests_destroyed + 1);
    assert.equal(s2.result().score_nests, b2.score_nests + s2.tuning.nest_score);
    assert.equal(s2.loot, t2);
    assert.equal(s2.pending.filter((p) => p.nest === chosen2.id).length, 0);
    assert.equal(ev2.filter((e) => e[1] === NATURAL).length, 0);
    rows.push({
      seed,
      mode,
      case: "active_during_grace",
      chosen: chosen2.id,
      retirement_notices: 1,
      canceled: 1,
      score: s2.result().score_nests - b2.score_nests,
      tp: 0,
    });
  }
  return rows;
}
mkdirSync(cache, { recursive: true });
const dir = mkdtempSync(join(process.cwd(), cache, "overlay-"));
try {
  const o = await overlay(join(dir, "base")),
    rows = [];
  for (const on of [false, true])
    for (const group of groups)
      for (const p of preps)
        for (const role of roles)
          for (const seed of group)
            rows.push(observe(o, p, role, seed, on, on ? "base_trial" : "base_legacy"));
  assert.equal(rows.length, 48);
  for (const on of [false, true])
    for (const group of groups)
      for (const p of preps)
        for (const role of roles) {
          const seed = group[0],
            row = rows.find(
              (x) => x.prep === p && x.role === role && x.seed === seed && x.on === on,
            );
          assert.deepEqual(
            row.result,
            play(role, setupFor(p, on), seed, botSeed(1, role)).run.result,
          );
        }
  // Frozen from the exploratory residual-trial rows only: typical count of
  // actual head emissions during the first five minutes of open life. Do not
  // count immature nests; other group and candidate results do not enter B.
  const eligible = rows
    .filter((r) => r.on && groups[0].includes(r.seed))
    .flatMap((r) =>
      r.nests.filter(
        (n) =>
          n.open !== null &&
          Math.min(n.ended ?? r.result.end_tick, r.result.end_tick) - n.open >= exposure,
      ),
    );
  const b = Math.floor(med(eligible.map((n) => n.emitted5min)));
  assert(b > 0);
  const record = {
    source: {
      ...source,
      rules: RULES_VERSION,
      node: process.version,
      original_sha256: sha(original),
      overlay_sha256: o.sha256,
    },
    groups,
    roles,
    preps,
    preparations,
    controls: 16,
    baseline_rows_sha256: sha(rows),
    calibration: {
      eligible_n: eligible.length,
      first_five_minute_head_stat: stat(eligible.map((n) => n.emitted5min)),
      budget: b,
      exposure_ticks: exposure,
    },
    snapshot_columns: [
      "tick",
      "depth",
      "ring",
      "live",
      "open",
      "outer",
      "inner",
      "max_walk",
      "max_radial",
      "pending",
      "enemies",
      "hp",
      "decided",
      "spawned",
      "active_destroy",
      "natural",
      "tp",
      "accepted",
      "downs",
    ],
    reproduction: { host: provenance.hostCommand, checkout: source.commit },
  };
  const baselineOnly = process.argv[2] === "baseline";
  assert(baselineOnly || process.argv.length === 2);
  if (baselineOnly) {
    write(cache + "/baseline.json", { record, rows });
    console.log(
      "baseline",
      rows.length,
      record.baseline_rows_sha256,
      "budget",
      JSON.stringify(record.calibration),
    );
  } else {
    const specs = [
      { name: "finite", budget: b },
      { name: "front_oldest" },
      { name: "outer_slot" },
      { name: "finite_score", budget: b, reward: "score" },
      { name: "finite_both", budget: b, reward: "both" },
    ];
    const fixed = {},
      overlays = {};
    for (const spec of specs) {
      const p = await overlay(join(dir, spec.name), spec);
      overlays[spec.name] = p.sha256;
      fixed[spec.name] = spec.name.startsWith("finite")
        ? fixedFinite(p, spec.reward)
        : fixedFront(p, spec.name);
      for (const group of groups)
        for (const prep of preps)
          for (const role of roles) {
            if (spec.reward && role !== "skilled_human") continue;
            for (const seed of group)
              rows.push(observe(p, prep, role, seed, true, spec.name, spec.budget ?? null));
          }
    }
    assert.equal(rows.length, 144);
    const activeFixtures = Object.values(fixed)
      .flat()
      .filter((f) => f.case === "active");
    for (const seed of [1, 101]) {
      const a = activeFixtures.filter((x) => x.seed === seed);
      assert.equal(a.length, 3);
      for (const x of a)
        for (const k of ["depth", "gauge", "count", "window", "strong"])
          assert.equal(x[k], a[0][k]);
    }
    Object.assign(record, {
      specs,
      fixed,
      overlays,
      rows_sha256: sha(rows),
      limits: [
        "Nominal head budgets tracked separately from actual weights: no future spawn kind/stage forecast. Reserved slots counted until spawn or cancellation. No natural retirement reward or progression.",
        "Full-run primary candidate uses residual composition trial; legacy control only. Gold/bronze prototype without abilities or ultimates; no current normal goddess claim.",
        "B=80 is a fixed exploratory 5-minute baseline head median; rising spawn pressure may accelerate retirement excessively. Changes to actual total output/weight/forecast gaps mean no claim of equal pressure.",
        "Current baseline reached neither maximal ring nor full-old/no-outer blockage. Fixed cap fixture only establishes structural possibility, not the user's exact screen state.",
        "Frontier retargets the oldest inner origin including starter small; outer slot serially renews one designated initial latest ordinary origin; grace 60s, remaining reservations drain, existing enemies keep origin. Jumped or overlapping ring changes coalesce, no extra simultaneous cap.",
        "Active virtual receipts are unweighted normal-at-current-depth nominal equivalents, not actual future kills (no kill/depth/gauge increments beyond original credit). Virtual score in nest score only; actual direct TP excludes the old destroyed-nest bonus. #488 direct TP candidate separate.",
        "Targeted natural expiry counts matching squad point at retirement, recent hit within 10s; only proxy for interrupted expedition and no UI warning presented. Resurrection offensive return proxy excludes healing.",
        "No playtest/actual-device performance or numerical adoption; evaluate with #488,#487,#376,#374 and modern ability/ultimate/goddess.",
      ],
    });
    const metrics = {
      score: (r) => r.result.score,
      end: (r) => r.result.end_tick,
      win: (r) => +r.result.won,
      depth: (r) => r.result.depth,
      active: (r) => r.result.nests_destroyed,
      natural: (r) => r.natural,
      origins: (r) => r.nests.length,
      emitted: (r) => sum(r.nests.map((n) => n.emitted)),
      emitted_weight: (r) => sum(r.nests.map((n) => n.emittedWeight)),
      allocated: (r) => sum(r.nests.map((n) => n.allocated)),
      canceled: (r) => sum(r.nests.map((n) => n.canceled)),
      pending: (r) => sum(r.nests.map((n) => n.reserved)),
      dropped: (r) => r.dropped,
      drop_weight: (r) => r.dropWeight ?? 0,
      spill: (r) => r.spill,
      global_capped: (r) => r.result.record.spawn_capped ?? 0,
      empty_windows: (r) => r.result.record.spawn_windows_without_nest,
      gross_tp: (r) =>
        r.result.record.loot_time_centi + r.result.record.loot_kills_centi + r.virtualTpCenti,
      spent: (r) => r.spent,
      virtual_tp: (r) => r.virtualTpCenti,
      virtual_score: (r) => r.virtualScoreCenti,
      unused_active: (r) =>
        r.name.startsWith("finite")
          ? sum(r.nests.filter((n) => n.endKind === "active").map((n) => b - n.emitted))
          : 0,
      peakLive: (r) => r.peakLive,
      peakEnemies: (r) => r.peakEnemies,
      peakPending: (r) => r.peakPending,
      outerless: (r) => r.outerlessTicks,
      fullOld: (r) => r.fullOldTicks,
      maxRing: (r) => r.maxRingTicks,
      maxRingOuterless: (r) => r.maxRingOuterless,
      highest_walk: (r) => Math.max(...r.nests.map((n) => n.walk)),
      outer_at_end: (r) => {
        const ring = r.ringChanges.at(-1)[2];
        return r.nests.filter((n) => n.ended === null && !n.small && n.ring === ring).length;
      },
      inner_at_end: (r) => {
        const ring = r.ringChanges.at(-1)[2];
        return r.nests.filter((n) => n.ended === null && (n.small || n.ring < ring)).length;
      },
      natural_targeted: (r) => sum(r.nests.map((n) => n.naturalTargeted)),
      natural_recent_hit: (r) => r.nests.filter((n) => n.naturalRecentlyHit).length,
      natural_enemy: (r) => sum(r.nests.map((n) => n.naturalEnemies)),
      accepted: (r) => r.result.record.commands_accepted,
      downs: (r) => r.result.record.downs,
      natural_revives: (r) => r.revival.near.natural + r.revival.far.natural,
    };
    const end = (xs) => Object.values(metrics).map((fn) => stat(xs.map(fn)));
    const delta = (a, b) =>
      Object.values(metrics).map((fn) => {
        const xs = a.map((r, i) => fn(b[i]) - fn(r));
        return [...stat(xs), xs.filter((x) => x > 0).length, xs.filter((x) => x < 0).length];
      });
    const windows = (a, b) =>
      [1, 3, 5, 7, 10, 15].map((m) => {
        const ps = a
          .map((x, i) => [
            x.snapshots.find((s) => s[0] === m * minute),
            b[i].snapshots.find((s) => s[0] === m * minute),
          ])
          .filter((p) => p[0] && p[1]);
        return [
          ps.length,
          ...record.snapshot_columns
            .slice(1)
            .map((_, i) => med(ps.map(([u, v]) => v[i + 1] - u[i + 1]))),
        ];
      });
    const natAges = (xs) =>
      stat(
        xs.flatMap((r) =>
          r.nests.filter((n) => n.endKind === "natural").map((n) => n.ended - n.open),
        ),
      );
    const revival = (xs) =>
      Object.fromEntries(
        ["near", "far"].map((k) => [
          k,
          {
            natural: sum(xs.map((r) => r.revival[k].natural)),
            attacked: sum(xs.map((r) => r.revival[k].offense[0])),
            offense_median_of_run_medians: stat(
              xs.map((r) => r.revival[k].offense[1]).filter((x) => x !== null),
            ),
          },
        ]),
      );
    function agg(xs) {
      return {
        end: end(xs),
        wins: sum(xs.map((r) => +r.result.won)),
        natural_ages: natAges(xs),
        revival: revival(xs),
      };
    }
    record.columns = {
      end_fields: Object.keys(metrics),
      end_stat: ["n", "p50", "min", "max"],
      delta_stat: ["n", "p50", "min", "max", "up", "down"],
      windows_minutes: [1, 3, 5, 7, 10, 15],
      window_stat: ["paired_n", ...record.snapshot_columns.slice(1)],
      window_caveat:
        "common surviving pre-step samples, victory at 15 included, death boundary excluded; paired p50 differences",
    };
    record.cohorts = groups.map((g) => ({
      seeds: g,
      conditions: preps.flatMap((prep) =>
        roles.map((role) => {
          const select = (name) =>
            rows
              .filter(
                (r) => r.name === name && r.prep === prep && r.role === role && g.includes(r.seed),
              )
              .sort((a, b) => a.seed - b.seed);
          const legacy = select("base_legacy"),
            trial = select("base_trial");
          const variants = Object.fromEntries(
            specs.flatMap((spec) => {
              const xs = select(spec.name);
              return xs.length
                ? [
                    [
                      spec.name,
                      {
                        aggregate: agg(xs),
                        delta: delta(trial, xs),
                        windows: windows(trial, xs),
                        ...(spec.reward ? { delta_vs_finite: delta(select("finite"), xs) } : {}),
                      },
                    ],
                  ]
                : [];
            }),
          );
          return {
            prep,
            role,
            legacy: agg(legacy),
            trial: agg(trial),
            trial_delta: delta(legacy, trial),
            variants,
          };
        }),
      ),
    }));
    record.numeric_sha256 = sha({
      fixed: record.fixed,
      columns: record.columns,
      cohorts: record.cohorts,
    });
    Object.assign(record.reproduction, {
      measured_runtime:
        "Node v24.24.0 / npm 11.21.3 copied lock-identical dependencies, Docker unavailable, fresh npm ci not run",
      exact_commands: [
        'test "$(node --version)" = v24.24.0 && test "$(npm --version)" = 11.21.3',
        "npm ci --engine-strict=false",
        "npx --no-install tsc -b packages/batch packages/session",
        "node " + path,
      ],
      docker_commands: [
        "docker compose run --rm node npm ci",
        "docker compose run --rm node npx tsc -b packages/batch packages/session",
        "docker compose run --rm node node " + path,
      ],
      verify:
        "Save expected record before source checkout; compare .cache/489/rows.json JSON.stringify SHA256 and generated .cache/489/measurement.json (parsed). Docker Node26 compare rows/numeric SHA, not source.node bearing whole record.",
    });
    write(cache + "/rows.json", rows);
    write(cache + "/measurement.json", record);
    console.log(
      "full",
      rows.length,
      record.rows_sha256,
      "baseline prefix",
      record.baseline_rows_sha256,
      "numeric",
      record.numeric_sha256,
    );
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
  assert.equal(read(originalPath), original);
}
