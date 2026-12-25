// #487: physical contact, actual attacks, and resurrection. No product changes.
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
  defaultContent,
  defaultSetup,
  resolveTuning,
  within,
  EV_SPAWN,
  EV_ARRIVE,
  EV_KILL,
  EV_GUILD_HIT,
  EV_ENEMY_HIT,
  EV_ADV_HIT,
  EV_ADV_HIT_NEST,
  EV_DOWN,
  EV_REVIVE,
} from "@g-iolite/core";
import { resolveSetupPreset } from "@g-iolite/session";
import { botSeed, botSeedStr, play } from "../packages/batch/dist/index.js";
import {
  measurementSource,
  SIMULATION_INPUT_PATHS,
  SESSION_PRESET_INPUT_PATHS,
} from "../packages/batch/experiments/measurement-source.mjs";

const cache = ".cache/487",
  path = "scripts/defense-opportunities.mjs";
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
const read = (path) => readFileSync(path, "utf8");
const write = (path, x) => writeFileSync(path, JSON.stringify(x) + "\n");
const sha = (x) =>
  createHash("sha256")
    .update(typeof x === "string" ? x : JSON.stringify(x))
    .digest("hex");
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const originalPath = "packages/core/dist/sim.js",
  original = read(originalPath);
const kinds = defaultContent().enemies.map((e) => e.name),
  kind = (name) => kinds.indexOf(name);
const PHYS = 120,
  ADV_LOSS = 121,
  APEX_LOSS = 122;
const groups = [
    [1, 2, 3, 4, 5],
    [101, 102, 103, 104, 105],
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
const setupFor = (prep, on, extra = {}) => ({
  ...preparations[prep],
  ...(on ? { guild_attack_trial: true } : {}),
  tuning: { ...preparations[prep].tuning, ...extra },
});
for (const p of preps) {
  const t = resolveTuning(preparations[p].tuning).tuning;
  assert.equal(t.start_loot, 600);
  assert.equal(t.revive_ticks, 200);
  assert(!preparations[p].ultimate_jobs && preparations[p].abilities.length === 0);
}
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
  let s = read(join(pkg("core"), "dist/sim.js"));
  assert.equal(s, original);
  // Same geometric contract as takeArrivals, but immediately after movement
  // and before simultaneous combat. It includes units killed before official
  // first surviving contact; never count those as official arrivals.
  s = once(
    s,
    "const sink = this.eventSink;\n        for (let i = 0; i < na; i++) {",
    "const sink = this.eventSink;\n        if(sink)for(const e of this.enemies){if(e.nest!==0&&e.stride===0&&within(e.pos,this.guild,this.tuning.guild_reach_range))sink(this.tickNum,120,e.id,e.cooldown,e.attack);}\n        for (let i = 0; i < na; i++) {",
  );
  s = once(
    s,
    "a.hp -= this.advDmg[i];",
    "if(this.advDmg[i]>0)sink?.(this.tickNum,121,a.id,this.advDmg[i],Math.min(a.hp,this.advDmg[i])); a.hp -= this.advDmg[i];",
  );
  s = once(
    s,
    "this.guildHP -= apexDrain(this.apexStanding, this.overflowing(), this.tuning);",
    "const drain=apexDrain(this.apexStanding,this.overflowing(),this.tuning); this.eventSink?.(this.tickNum,122,drain,Math.min(Math.max(0,this.guildHP),drain),0); this.guildHP-=drain;",
  );
  writeFileSync(join(pkg("core"), "dist/sim.js"), s);
  return {
    core: await import(pathToFileURL(join(pkg("core"), "dist/index.js")).href),
    bots: await import(pathToFileURL(join(pkg("bots"), "dist/index.js")).href),
    overlay_sha256: sha(s),
  };
}
const median = (xs) => {
  if (!xs.length) return null;
  const a = [...xs].sort((x, y) => x - y),
    i = Math.floor(a.length / 2);
  return a.length % 2 ? a[i] : (a[i - 1] + a[i]) / 2;
};
const stat = (xs) => [
  xs.length,
  median(xs),
  xs.length ? Math.min(...xs) : null,
  xs.length ? Math.max(...xs) : null,
];
const dist2 = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
function run(o, prep, on, role, seed, name, extra = {}) {
  const setup = setupFor(prep, on, extra),
    t = resolveTuning(setup.tuning).tuning;
  const player = o.bots.createRunBot(role, setup, botSeed(1, role));
  const entities = new Map(),
    down = new Map(),
    active = new Map(),
    cycles = [];
  const ready = new Set(),
    hit = new Set(),
    killed = new Set();
  let rawAdv = 0,
    observedRawAdv = 0,
    effectiveAdv = 0,
    apexRaw = 0,
    apexEffective = 0,
    guildRaw = 0,
    guildEffective = 0;
  let commands = 0,
    peakNear = 0,
    peakContact = 0,
    peakTotal = 0,
    peakDown = 0;
  let sim;
  function entity(id) {
    const e = entities.get(id);
    assert(e, "missing enemy " + id);
    return e;
  }
  function markAttack(e, tick, isGuild) {
    if (e.physical !== null) {
      if (e.firstAny === null) e.firstAny = tick;
      if (isGuild) {
        if (e.firstGuild === null) e.firstGuild = tick;
        e.guildHits++;
      } else {
        if (e.firstAdv === null) e.firstAdv = tick;
        e.advAfter++;
      }
    } else if (!isGuild) e.advBefore++;
  }
  function member(id) {
    const a = sim.advs.find((x) => x.id === id);
    assert(a);
    return a;
  }
  function markResume(id, tick, received) {
    const c = active.get(id);
    if (c === undefined) return;
    const key = received ? "received" : "attacked";
    if (c[key] === null) c[key] = tick;
  }
  sim = o.core.newSim({ seed, setup }, (tick, k, a, b, c) => {
    if (k === EV_SPAWN) {
      entities.set(a, {
        kind: kinds[b >> 8],
        physical: null,
        arrive: null,
        kill: null,
        firstAny: null,
        firstGuild: null,
        firstAdv: null,
        advAfter: 0,
        advBefore: 0,
        guildHits: 0,
        ready: 0,
        readyKillNoAttack: 0,
        readyIdle: 0,
        rawAttack: 0,
        physTicks: 0,
      });
    } else if (k === PHYS) {
      const e = entity(a);
      if (e.physical === null) e.physical = tick;
      e.physTicks++;
      e.rawAttack = c;
      if (b === 0) {
        ready.add(a);
        e.ready++;
      }
    } else if (k === EV_ENEMY_HIT) {
      const e = entity(a);
      markAttack(e, tick, false);
      hit.add(a);
      rawAdv += c;
      markResume(b, tick, true);
    } else if (k === ADV_LOSS) {
      observedRawAdv += b;
      effectiveAdv += c;
    } else if (k === APEX_LOSS) {
      apexRaw += a;
      apexEffective += b;
    } else if (k === EV_ARRIVE) {
      const e = entity(a);
      assert(e.arrive === null);
      e.arrive = tick;
      assert(e.physical !== null);
      if (!on) {
        const raw = e.rawAttack * t.guild_damage_ratio;
        guildRaw += raw;
        guildEffective += Math.max(0, b + raw) - Math.max(0, b);
        markAttack(e, tick, true);
        hit.add(a);
      }
    } else if (k === EV_GUILD_HIT) {
      assert(on);
      const e = entity(a);
      assert(e.arrive !== null);
      guildRaw += b;
      guildEffective += c;
      markAttack(e, tick, true);
      hit.add(a);
    } else if (k === EV_KILL) {
      const e = entity(a);
      e.kill = tick;
      killed.add(a);
    } else if (k === EV_DOWN) {
      assert(!down.has(a));
      active.delete(a);
      const m = member(a),
        cycle = {
          id: a,
          down: tick,
          near: within(m.pos, sim.guild, 600),
          fall_d2: dist2(m.pos, sim.guild),
          fall_pos: { ...m.pos },
          revive: null,
          paid: null,
          return_d2: null,
          same_fall: null,
          attacked: null,
          received: null,
        };
      down.set(a, cycle);
      cycles.push(cycle);
    } else if (k === EV_REVIVE) {
      const cycle = down.get(a);
      assert(cycle);
      down.delete(a);
      const m = member(a);
      cycle.revive = tick;
      cycle.paid = b === 1;
      cycle.return_d2 = dist2(m.pos, sim.guild);
      cycle.same_fall = dist2(m.pos, cycle.fall_pos) === 0;
      if (cycle.paid) assert(cycle.same_fall);
      else {
        assert.equal(cycle.return_d2, 0);
        assert.equal(tick - cycle.down, t.revive_ticks);
      }
      active.set(a, cycle);
    } else if (k === EV_ADV_HIT || k === EV_ADV_HIT_NEST) markResume(a, tick, false);
  });
  player.useTerrain?.(sim.terrainView());
  const buf = o.core.createViewBuffer(),
    init = sim.viewInto(buf).guild_durability;
  let v = buf.view;
  const minute = 60 * TICKS_PER_SECOND,
    snapshots = [];
  function snapshot() {
    const near = v.enemies.filter((e) => e.owner === undefined && within(e.pos, v.guild, 600));
    return [
      v.tick,
      v.guild_durability,
      v.depth,
      v.nests_destroyed,
      v.enemies.length,
      near.length,
      sum(near.map((e) => e.hp)),
      v.adventurers.filter((a) => a.downed).length,
      sim.rec.arrivals,
      sim.rec.downs,
      sim.rec.commands_accepted,
      sim.rec.spawned,
    ];
  }
  while (!sim.over()) {
    if ([minute, 3 * minute, 5 * minute, 7 * minute, 10 * minute].includes(v.tick))
      snapshots.push(snapshot());
    if (v.tick % TICKS_PER_SECOND === 0) {
      peakNear = Math.max(peakNear, v.enemies.filter((e) => within(e.pos, v.guild, 600)).length);
      peakTotal = Math.max(peakTotal, v.enemies.length);
      peakDown = Math.max(peakDown, v.adventurers.filter((a) => a.downed).length);
    }
    ready.clear();
    hit.clear();
    killed.clear();
    const cmds = player.act(v);
    commands += cmds.length;
    sim.step(cmds);
    v = sim.viewInto(buf);
    if (on)
      for (const id of ready) {
        const e = entity(id);
        if (!hit.has(id)) {
          if (killed.has(id)) e.readyKillNoAttack++;
          else e.readyIdle++;
        }
      }
    if (on) peakContact = Math.max(peakContact, sim.enemies.filter((e) => e.guildContact).length);
  }
  const result = sim.result(),
    rec = result.record,
    revived = cycles.filter((c) => c.revive !== null);
  assert.equal(rawAdv, observedRawAdv);
  assert.equal(init - Math.max(0, v.guild_durability), guildEffective + apexEffective);
  assert.equal(init - v.guild_durability, guildRaw + apexRaw);
  assert.equal(cycles.length, rec.downs);
  assert.equal(cycles.length, revived.length + down.size);
  if (result.won && result.end_tick === RUN_TICKS) snapshots.push(snapshot());
  const contactRows = Object.fromEntries(
    ["normal", "strong", "fast", "ranged"].map((kind) => {
      const es = [...entities.values()].filter((e) => e.kind === kind && e.physical !== null);
      const arr = es.filter((e) => e.arrive !== null),
        post = arr.filter((e) => e.kill !== null),
        die = es.filter((e) => e.kill !== null);
      return [
        kind,
        {
          physical: es.length,
          official: arr.length,
          killed: die.length,
          kill_before_official: die.filter((e) => e.arrive === null).length,
          killed_after_official: post.length,
          kill_without_post_attack: die.filter((e) => e.firstAny === null).length,
          official_kill_without_post_attack: post.filter((e) => e.firstAny === null).length,
          guild_ever: es.filter((e) => e.guildHits > 0).length,
          adv_ever: es.filter((e) => e.advAfter > 0).length,
          guild_hits: sum(es.map((e) => e.guildHits)),
          adv_hits: sum(es.map((e) => e.advAfter)),
          adv_before: sum(es.map((e) => e.advBefore)),
          ready: sum(es.map((e) => e.ready)),
          ready_kill_no_attack: sum(es.map((e) => e.readyKillNoAttack)),
          ready_idle: sum(es.map((e) => e.readyIdle)),
          first_any_delay: stat(
            es.filter((e) => e.firstAny !== null).map((e) => e.firstAny - e.physical),
          ),
          first_guild_delay: stat(
            es.filter((e) => e.firstGuild !== null).map((e) => e.firstGuild - e.physical),
          ),
          killed_delay: stat(die.map((e) => e.kill - e.physical)),
          physical_ticks: sum(es.map((e) => e.physTicks)),
        },
      ];
    }),
  );
  assert.equal(sum(Object.values(contactRows).map((x) => x.official)), rec.arrivals);
  const rev = Object.fromEntries(
    [true, false].map((near) => {
      const cs = cycles.filter((c) => c.near === near),
        rs = cs.filter((c) => c.revive !== null);
      const type = (paid) => {
        const a = rs.filter((c) => c.paid === paid);
        return {
          n: a.length,
          wait: stat(a.map((c) => c.revive - c.down)),
          attacked: stat(a.filter((c) => c.attacked !== null).map((c) => c.attacked - c.revive)),
          received: stat(a.filter((c) => c.received !== null).map((c) => c.received - c.revive)),
          fall_d2: stat(a.map((c) => c.fall_d2)),
          return_d2: stat(a.map((c) => c.return_d2)),
        };
      };
      return [
        near ? "near" : "far",
        {
          downs: cs.length,
          censored: cs.length - rs.length,
          natural: type(false),
          paid: type(true),
        },
      ];
    }),
  );
  const paid = revived.filter((c) => c.paid).length,
    paidSpend = rec.loot_spent.find((s) => s.node === "revive");
  assert.equal(paid, paidSpend?.count ?? 0);
  return {
    prep,
    on,
    role,
    seed,
    name,
    bot_seed: botSeedStr(1, role),
    result,
    snapshots,
    contactRows,
    rev,
    paid_centi: paidSpend?.loot_centi ?? 0,
    rawAdv,
    effectiveAdv,
    guildRaw,
    guildEffective,
    apexRaw,
    apexEffective,
    peakNear,
    peakContact,
    peakTotal,
    peakDown,
    commands,
  };
}

// Same real attack/movement paths in a small synthetic lane. Separate from
// full-run results. Match the published #463 fixture's plain ground and setup.
function fixture(o, seed, on = true, taunt = false, extra = {}) {
  const events = [];
  const setup = {
    ...defaultSetup(),
    start: [{ squad: 1, job: "warrior" }],
    abilities: taunt ? [{ job: "warrior", ability: "taunt" }] : [],
    no_boss: true,
    nest_composition: true,
    enemy_kinds: ["normal", "strong", "fast", "ranged"],
    ...(on ? { guild_attack_trial: true } : {}),
    tuning: {
      terrain_land_count: 0,
      spawn_per_window: 0,
      guild_durability: 10000,
      start_loot: 600,
      ...extra,
    },
  };
  let sim;
  const positions = [];
  sim = o.core.newSim({ seed, setup }, (...event) => {
    events.push(event);
    if (event[1] === EV_REVIVE)
      positions.push([event[0], event[3], { ...sim.advs.find((a) => a.id === event[2]).pos }]);
  });
  const g = sim.view().guild,
    at = (x, y = 0) => ({ x: g.x + x, y: g.y + y });
  const adv = (x, y = 0) => {
    const a = sim.advs[0];
    a.pos = at(x, y);
    sim.squads[0].point = at(x, y);
    a.attack = 0;
    a.hp = a.maxHP = 100000;
    return a;
  };
  const spawn = (name, x = 0, y = 0) => {
    const e = sim.enemies[sim.addEnemy(kind(name), 0, at(x, y), 1000)];
    e.nest = 1;
    return e;
  };
  const steps = (n) => {
    for (let i = 0; i < n && !sim.over(); i++) sim.step([]);
  };
  return { sim, events, positions, at, adv, spawn, steps, g };
}
function fixed(o, extra = {}) {
  const out = [];
  const ticks = (f, k, id) => f.events.filter((e) => e[1] === k && e[2] === id).map((e) => e[0]);
  for (const seed of [1, 101]) {
    for (const name of ["normal", "strong", "fast", "ranged"])
      for (const taunt of [false, true]) {
        const f = fixture(o, seed, true, taunt, extra);
        f.adv(20);
        const e = f.spawn(name);
        e.cooldown = 5;
        f.steps(21);
        assert.deepEqual(ticks(f, EV_ARRIVE, e.id), [0]);
        const guild = ticks(f, EV_GUILD_HIT, e.id),
          opponent = ticks(f, EV_ENEMY_HIT, e.id);
        assert.equal(guild.length > 0, name === "fast" && !taunt);
        assert.equal(opponent.length > 0, !(name === "fast" && !taunt));
        assert.equal(guild[0] ?? opponent[0], 4);
        out.push({ seed, name, taunt, case: "contact_cd5", guild, opponent });
        const g = fixture(o, seed, true, taunt, extra);
        g.adv(20).attack = 100000;
        const x = g.spawn(name);
        g.steps(1);
        assert.deepEqual(ticks(g, PHYS, x.id), [0]);
        assert.deepEqual(ticks(g, EV_KILL, x.id), [0]);
        assert.deepEqual(ticks(g, EV_ARRIVE, x.id), []);
        assert.deepEqual(ticks(g, EV_GUILD_HIT, x.id), []);
        const before = ticks(g, EV_ENEMY_HIT, x.id);
        assert.equal(before.length, name === "fast" && !taunt ? 0 : 1);
        out.push({ seed, name, taunt, case: "killed_on_contact_tick", opponent: before });
      }
    for (const paid of [false, true]) {
      const f = fixture(o, seed, true, false, extra);
      const a = f.adv(500);
      a.hp = 1;
      const e = f.spawn("normal", 500);
      f.steps(1);
      assert(a.downed);
      const downAt = ticks(f, EV_DOWN, a.id)[0];
      assert.equal(downAt, 0);
      const quote = f.sim.view().revive_cost,
        before = f.sim.loot,
        fall = { ...a.pos };
      if (paid) f.sim.step([{ type: "buy", node: "revive", squad: 1, tick: f.sim.view().tick }]);
      else f.steps(resolveTuning({ revive_ticks: extra.revive_ticks ?? 200 }).tuning.revive_ticks);
      const [at, flag, pos] = f.positions[0];
      assert.equal(flag, paid ? 1 : 0);
      assert.deepEqual(pos, paid ? fall : f.g);
      assert.equal(at, paid ? 1 : (extra.revive_ticks ?? 200));
      assert.equal(
        f.sim.result().record.loot_spent.find((s) => s.node === "revive")?.loot_centi ?? 0,
        paid ? quote * 100 : 0,
      );
      // The enemy may keep fighting. First return to attack and first received
      // hit in the next 80 ticks are observations, not a forced outcome.
      f.steps(80);
      out.push({
        seed,
        case: paid ? "paid_revive" : "natural_revive",
        downAt,
        at,
        pos,
        fall,
        guild: f.g,
        quote,
        spent: paid ? quote : 0,
        tp_before: before,
        after_attack: ticks(f, EV_ADV_HIT, a.id).filter((t) => t >= at)[0] ?? null,
        after_received:
          f.events.find((q) => q[1] === EV_ENEMY_HIT && q[3] === a.id && q[0] >= at)?.[0] ?? null,
        original_enemy: e.id,
      });
    }
  }
  return out;
}
mkdirSync(cache, { recursive: true });
const temp = mkdtempSync(join(process.cwd(), cache, "overlay-"));
try {
  const o = await overlay(temp);
  const fixtures = fixed(o);
  const rows = [];
  for (const on of [false, true])
    for (const group of groups)
      for (const prep of preps)
        for (const role of roles)
          for (const seed of group)
            rows.push(run(o, prep, on, role, seed, on ? "trial" : "legacy"));
  assert.equal(rows.length, 80);
  for (const on of [false, true])
    for (const group of groups)
      for (const prep of preps)
        for (const role of roles) {
          const seed = group[0],
            row = rows.find(
              (x) => x.seed === seed && x.prep === prep && x.role === role && x.on === on,
            );
          assert.deepEqual(
            row.result,
            play(role, setupFor(prep, on), seed, botSeed(1, role)).run.result,
          );
        }
  const record = {
    source: {
      ...source,
      rules: RULES_VERSION,
      node: process.version,
      original_sha256: sha(original),
      overlay_sha256: o.overlay_sha256,
    },
    groups,
    preps,
    roles,
    preparations,
    fixtures,
    normal_controls: 16,
    rows_sha256: sha(rows),
    snapshot_columns: [
      "tick",
      "hp",
      "depth",
      "nests",
      "enemies",
      "near600",
      "near_hp600",
      "downed",
      "arrivals",
      "downs",
      "accepted",
      "spawned",
    ],
    reproduction: {
      host: provenance.hostCommand,
      checkout: source.commit,
      measured_runtime:
        "Node v24.24.0 / npm 11.21.3, locked copied dependencies; fresh npm ci not run",
      exact_commands: [
        'test "$(node --version)" = v24.24.0',
        "npm ci --engine-strict=false",
        "npx --no-install tsc -b packages/batch packages/session",
        "node " + path,
      ],
      docker_commands: [
        "docker compose run --rm node npm ci",
        "docker compose run --rm node npx tsc -b packages/batch packages/session",
        "docker compose run --rm node node " + path,
      ],
      docker_compare:
        "Node26: compare rows_sha256 and numeric aggregate, not entire source-bearing object or environment-relative digests",
    },
  };
  write(cache + "/baseline.json", { record, rows });
  console.log("baseline", rows.length, record.rows_sha256);
} finally {
  rmSync(temp, { recursive: true, force: true });
  assert.equal(read(originalPath), original);
}
