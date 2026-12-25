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
async function overlay(dir) {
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
  };
}

mkdirSync(cache, { recursive: true });
const dir = mkdtempSync(join(process.cwd(), cache, "overlay-"));
try {
  const o = await overlay(dir),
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
  write(cache + "/baseline.json", { record, rows });
  console.log(
    "baseline",
    rows.length,
    record.baseline_rows_sha256,
    "budget",
    JSON.stringify(record.calibration),
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
  assert.equal(read(originalPath), original);
}
