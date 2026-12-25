// #430: isolated target-priority experiment. Production source/dist is never
// patched. Only the primary attack target is changed in disposable compiled core.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { arch, cpus, availableParallelism } from "node:os";
import process from "node:process";
import console from "node:console";
import * as original from "@g-iolite/core";
import { createRunBot } from "@g-iolite/bots";
import { botSeed, botSeedStr } from "../dist/index.js";
import { measurementSource, SIMULATION_INPUT_PATHS } from "./measurement-source.mjs";

const cache = ".cache/430";
const script = "packages/batch/experiments/target-priority.mjs";
const inputPaths = [...SIMULATION_INPUT_PATHS, "packages/batch/experiments/measurement-source.mjs"];
const source = measurementSource({ inputPaths, manifest: cache + "/source-objects.txt" });
const sha = (data) => createHash("sha256").update(data).digest("hex");
const json = JSON.stringify;
const table = original.defaultContent();
const names = table.enemies.map((e) => e.name);
const jobs = table.jobs.map((j) => j.name);
const kind = (name) => {
  const k = names.indexOf(name);
  assert(k >= 0, name);
  return k;
};
const sourceSim = readFileSync("packages/core/dist/sim.js", "utf8");
const policyNames = ["base", "tag", "density", "combined"];
const metrics = [
  "score",
  "won",
  "end",
  "depth",
  "kills",
  "apex",
  "nests",
  "arrivals",
  "downs",
  "guildLoss",
  "arrivedHp",
  "incoming",
  "primary",
  "tagged",
  "escortPrimary",
  "nestPrimary",
  "generated",
  "effective",
  "waste",
  "splashHits",
  "carryHits",
  "accepted",
  "rejected",
];
function once(s, from, to) {
  assert.equal(s.split(from).length, 2, "unexpected compiled anchor: " + from);
  return s.replace(from, to);
}

// These observation events never touch the result hash or inputs and are not
// available to bots. Carry redistributes primary damage, not new generated damage.
function observe(s) {
  for (const [anchor, after] of [
    [
      "const dmg = hitDamage(a.attack, st, tables.enemies[e.kind].tag);",
      "sink?.(this.tickNum, 101, (a.job << 8) | e.kind, dmg, e.owner !== 0 ? 1 : 0);",
    ],
    ["this.enemyDmg[next] = this.enemyDmg[next] + part;", "sink?.(this.tickNum, 102, part, 0, 0);"],
    [
      "this.enemyDmg[idx] = this.enemyDmg[idx] + splashDmg;",
      "sink?.(this.tickNum, 103, splashDmg, 0, 0);",
    ],
  ])
    s = once(s, anchor, anchor + "\n" + after);
  s = once(
    s,
    "e.hp -= this.enemyDmg[i];",
    "if (this.enemyDmg[i] > 0) this.eventSink?.(this.tickNum,105,Math.min(e.hp,this.enemyDmg[i]),0,0);\ne.hp -= this.enemyDmg[i];",
  );
  s = once(
    s,
    "this.enemies[this.burstPicked[j]].hp -= b.dmg;",
    "const measuredHit = this.enemies[this.burstPicked[j]];\nthis.eventSink?.(this.tickNum,104,b.dmg,Math.min(Math.max(0,measuredHit.hp),b.dmg),0);\nmeasuredHit.hp -= b.dmg;",
  );
  return once(
    s,
    "this.rec.arrivals++;",
    "this.eventSink?.(this.tickNum,106,e.hp,0,0);\nthis.rec.arrivals++;",
  );
}

// Reuse the original grid traversal, exact range test and pending-HP filter.
// Scores use the existing floor-distance bucket then stable enemy index.
// Both bonuses are bounded in map units; neither applies outside range.
// Density is a capped heuristic, not the actual splash-target selection.
function candidate(s, policy) {
  if (policy === "base") return s;
  const tag = policy !== "density";
  const density = policy !== "tag";
  const start = s.indexOf("    pickEnemy(p, r) {");
  const end = s.indexOf("    pickAdventurer(p, r) {", start);
  assert(start >= 0 && end > start);
  let m = s.slice(start, end);
  m = once(
    m,
    "pickEnemy(p, r) {",
    "pickPriorityEnemy(p, st, attack) {\nconst r=st.rng;\n" +
      "const tag=" +
      tag +
      " && st.vsTagCount > 0;\n" +
      "const area=" +
      density +
      " && st.splashPct > 0 && this.tuning.splash_max_targets > 0;\n" +
      "if (!tag && !area) return this.pickEnemy(p,r);",
  );
  m = once(m, "let bestD2Cap = 0;\n        let bestD2EqCap = 0;", "let bestScore=0;");
  const ranking =
    /if \(best < 0 \|\| d2 < bestD2Cap\) \{[\s\S]*?else if \(d2 < bestD2EqCap && i < best\) \{\s*best = i;\s*\}/;
  assert(m.match(ranking));
  m = m.replace(
    ranking,
    [
      "let score=isqrt(d2);",
      "if(tag && hitDamage(attack,st,tables.enemies[enemies[i].kind].tag)>attack)",
      "  score-=Math.trunc(r/3);",
      "if(area){",
      "  const maxBonus=Math.trunc(r/4);",
      "  if(best<0 || score-maxBonus<=bestScore)",
      "    score-=Math.trunc(maxBonus*this.priorityNeighbors(i,st.splashR)/this.tuning.splash_max_targets);",
      "}",
      "if(best<0 || score<bestScore || (score===bestScore && i<best)){best=i;bestScore=score;}",
    ].join("\n"),
  );
  // Cap the neighborhood count, preserve the existing grid and no allocations.
  const nearby = [
    "    priorityNeighbors(i, r) {",
    "const px=this.enemyX[i],py=this.enemyY[i],lim=(r+1)*(r+1),cap=this.tuning.splash_max_targets;",
    "let count=0;",
    "const minX=Math.max(0,Math.min(63,(px-r+16384)>>9)),maxX=Math.max(0,Math.min(63,(px+r+16384)>>9));",
    "const minY=Math.max(0,Math.min(63,(py-r+16384)>>9)),maxY=Math.max(0,Math.min(63,(py+r+16384)>>9));",
    "for(let cy=minY;cy<=maxY;cy++) for(let cx=minX;cx<=maxX;cx++){",
    "  let k=this.enemyGridHead[(cy<<6)|cx];",
    "  while(k!==-1){",
    "    if(k!==i && this.enemyDmg[k]<this.enemies[k].hp){",
    "      const dx=this.enemyX[k]-px,dy=this.enemyY[k]-py;",
    "      if(dx*dx+dy*dy<lim && ++count===cap) return count;",
    "    }",
    "    k=this.enemyGridNext[k];",
    "  }",
    "}",
    "return count;",
    "}\n",
  ].join("\n");
  s = s.slice(0, end) + m + nearby + s.slice(end);
  return once(
    s,
    "const t = this.pickEnemy(a.pos, st.rng);",
    "const t=this.pickPriorityEnemy(a.pos,st,a.attack);",
  );
}

// Local fixtures only, following the earlier isolated job/enemy matchup probes.
// Use normal movement, attack, cooldown and resolution after injecting the wave.
function fixture(s) {
  const anchor = "    addEnemy(kind, stage, pos, weight = 1000) {";
  return once(
    s,
    anchor,
    [
      "    fixtureEnemy(kind,pos,hp,attack,owner=0){",
      "const idx=this.addEnemy(kind,0,pos),e=this.enemies[idx];",
      "e.hp=e.maxHP=hp;e.attack=attack;",
      "if(owner){const host=this.enemies.find(x=>x.id===owner);",
      "e.owner=owner;e.home={...host.pos};e.leash=tables.enemies[host.kind].leash;}",
      "else if(tables.enemies[kind].role===Role.Normal)e.nest=1;",
      "if(tables.enemies[kind].escortCount>0)e.nextEscort=RUN_TICKS;",
      "return e.id;",
      "}",
      "fixtureNest(pos){const n=this.nests.find(x=>x.open&&!x.destroyed);",
      "if(!n)throw Error('no fixture open nest');n.pos={...pos};}",
      anchor,
    ].join("\n"),
  );
}
async function isolated(policy) {
  const dir = mkdtempSync(join(cache, policy + "-"));
  cpSync("packages/core/dist", join(dir, "dist"), { recursive: true });
  cpSync("packages/core/package.json", join(dir, "package.json"));
  const compiled = fixture(observe(candidate(sourceSim, policy)));
  writeFileSync(join(dir, "dist/sim.js"), compiled);
  return {
    dir,
    codeSha: sha(compiled),
    core: await import(pathToFileURL(resolve(dir, "dist/index.js")).href),
  };
}

function observer(local = false) {
  const spawned = new Map();
  const first = [];
  const killAt = {};
  const byTarget = {};
  const byJobTarget = {};
  const kindsKilled = {};
  const m = {
    incoming: 0,
    primary: 0,
    tagged: 0,
    escortPrimary: 0,
    nestPrimary: 0,
    generated: 0,
    effective: 0,
    splashHits: 0,
    carryHits: 0,
    arrivedHp: 0,
  };
  let lastTick = -1,
    seen = new Set();
  const sink = (tick, k, a, b, c) => {
    if (k === original.EV_SPAWN) spawned.set(a, names[b >> 8]);
    if (k === 101) {
      const enemy = names[a & 255],
        job = jobs[a >> 8];
      m.primary++;
      m.generated += b;
      m.escortPrimary += c;
      if (["boss", "heavy", "fortress"].includes(enemy)) m.tagged++;
      byTarget[enemy] = (byTarget[enemy] ?? 0) + 1;
      const key = job + "/" + enemy;
      byJobTarget[key] = (byJobTarget[key] ?? 0) + 1;
    }
    if (k === 102) m.carryHits++;
    if (k === 103) {
      m.splashHits++;
      m.generated += a;
    }
    if (k === 104) {
      m.generated += a;
      m.effective += b;
    }
    if (k === 105) m.effective += a;
    if (k === 106) m.arrivedHp += a;
    if (k === original.EV_ADV_HIT_NEST) m.nestPrimary++;
    if (k === original.EV_ENEMY_HIT) m.incoming += c;
    if (k === original.EV_KILL) {
      const name = spawned.get(a);
      assert(name, "unobserved victim");
      kindsKilled[name] = (kindsKilled[name] ?? 0) + 1;
      if (local) killAt[a] = tick;
      spawned.delete(a);
    }
    if (k === original.EV_ARRIVE) spawned.delete(a);
    if (local && (k === original.EV_ADV_HIT || k === original.EV_ADV_HIT_NEST)) {
      if (tick !== lastTick) {
        lastTick = tick;
        seen = new Set();
      }
      const carry = seen.has(a);
      if (k === original.EV_ADV_HIT) seen.add(a);
      if (first.length < 12)
        first.push({
          tick,
          actor: a,
          target: b,
          damage: c,
          carry,
          nest: k === original.EV_ADV_HIT_NEST,
        });
    }
  };
  return {
    sink,
    result() {
      assert(m.generated >= m.effective, "effective exceeds generated");
      return {
        ...m,
        waste: m.generated - m.effective,
        byTarget,
        byJobTarget,
        kindsKilled,
        ...(local ? { first, killAt } : {}),
      };
    },
  };
}
const base = original.defaultSetup();
function setupFor(assigned, options = {}) {
  return {
    ...base,
    unlocked: {
      jobs: [...new Set([...base.unlocked.jobs, ...assigned])],
      abilities: base.unlocked.abilities,
    },
    squad_jobs: assigned,
    start: options.start ?? [{ squad: 1, job: assigned[0] }],
    abilities: options.abilities ?? [],
    ...(options.local ? { no_boss: true, squad_limit: 4 } : {}),
    tuning: options.local
      ? {
          terrain_land_count: 0,
          first_window_start: original.RUN_TICKS,
          small_nest_radius: 2500,
          small_nest_hp: 1_000_000,
          nest_base_hp: 1_000_000,
          start_open_nests: 1,
          max_open_nests: 1,
          depth_per_second: 0,
          depth_per_kill: 0,
          carry_max_targets: options.carry ?? 0,
        }
      : { start_loot: 600, kill_score_depth_step_percent: 50, spawn_depth_step_percent: 5 },
  };
}
const taggedAbilities = [{ job: "archer", ability: "snipe" }];
const areaAbilities = [{ job: "mage", ability: "fireball" }];
const cluster = [
  ["normal", 0, 70, 200, 40],
  ["normal", 7, 70, 200, 40],
  ["normal", -7, 70, 200, 40],
  ["normal", 14, 72, 200, 40],
  ["normal", -14, 72, 200, 40],
];
const elites = (dist = 90, guard = 50, hp = 1200) => [
  ["boss", 0, dist, hp, 80],
  ["normal", 0, -guard, 200, 40, "escort"],
  ["normal", 10, -guard - 5, 200, 40, "escort"],
];
const dense = [["normal", 0, -43, 200, 40], ...cluster];
const lightDense = dense.map(([n, x, y]) => [n, x, y, 100, 20]);
const tagCase = (id, wave, extra = {}) => ({
  id,
  job: "archer",
  abilities: taggedAbilities,
  wave,
  policies: ["base", "tag"],
  ...extra,
});
const densityCase = (id, wave, extra = {}) => ({
  id,
  job: "mage",
  abilities: areaAbilities,
  wave,
  policies: ["base", "density"],
  ...extra,
});
const fitCase = (id, light, reverse) => ({
  id,
  job: "archer",
  other: "mage",
  abilities: [...taggedAbilities, ...areaAbilities],
  wave: elites(90, 50, light ? 450 : 1200),
  otherWave: light ? lightDense : dense,
  reverse,
  policies: ["base", "combined"],
});
const cases = [
  tagCase("tag", elites(), { policies: policyNames }),
  tagCase("tag-finish", elites(90, 50, 450)),
  tagCase(
    "innate-ranger",
    [
      ["fortress", 0, 90, 450, 0],
      ["normal", 0, -50, 200, 40, "escort"],
    ],
    { job: "ranger", abilities: [], horizon: 1 },
  ),
  tagCase("innate-bowmaster", elites(), { job: "bowmaster", abilities: [], horizon: 1 }),
  tagCase("cross-job-snipe", elites(45, 35), {
    job: "warrior",
    abilities: [{ job: "warrior", ability: "snipe" }],
    horizon: 1,
  }),
  tagCase("tag-absent", elites(), { abilities: [], policies: ["base", "tag", "combined"] }),
  tagCase("no-tag-target", dense, { policies: ["base", "tag", "combined"] }),
  tagCase("close-threat", elites(145, 30), { horizon: 1 }),
  tagCase("range-in", [["boss", 0, 150, 1200, 80]], { horizon: 1 }),
  tagCase(
    "range-out",
    [
      ["boss", 0, 151, 1200, 80],
      ["normal", 0, -40, 200, 40],
    ],
    { horizon: 1 },
  ),
  tagCase(
    "tag-tie",
    [
      ["boss", 0, 90, 1200, 80],
      ["boss", 0, -90, 1200, 80],
    ],
    { horizon: 1 },
  ),
  tagCase(
    "reserved-death",
    [
      ["boss", 0, 90, 1, 80],
      ["boss", 0, -100, 1, 80],
    ],
    { count: 2, horizon: 1 },
  ),
  tagCase("nest-block", [["boss", 0, 90, 1, 80]], { count: 2, nest: true, horizon: 1 }),
  tagCase("nest-alone", [], { nest: true, horizon: 1 }),
  tagCase(
    "carry",
    [
      ["boss", 0, 90, 1, 80],
      ["normal", 0, -50, 200, 40],
      ["normal", 0, 130, 200, 40],
    ],
    { carry: 2, horizon: 1 },
  ),
  densityCase("density", dense, { policies: policyNames }),
  densityCase("density-light", lightDense),
  densityCase("innate-archmage", dense, { job: "archmage", abilities: [], horizon: 1 }),
  densityCase("density-inert", dense, {
    job: "warrior",
    abilities: [],
    policies: ["base", "density", "combined"],
  }),
  fitCase("fit", false, false),
  fitCase("reverse", false, true),
  fitCase("fit-light", true, false),
  fitCase("reverse-light", true, true),
];
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
function arena(core, seed, c, policy) {
  const assigned = c.other ? [c.job, c.other] : [c.job],
    obs = observer(true);
  const start = Array.from({ length: c.count ?? 1 }, () => ({ squad: 1, job: c.job }));
  if (c.other) start.push({ squad: 2, job: c.other });
  const setup = setupFor(assigned, { local: true, start, abilities: c.abilities, carry: c.carry });
  const sim = core.newSim({ seed, setup }, obs.sink);
  const g = sim.view().guild;
  const at = (x, y) => (seed < 100 ? { x: g.x + x, y: g.y + y } : { x: g.x - y, y: g.y + x });
  const posts = [at(-450, 0), at(450, 0)];
  const cmds = assigned.map((_, i) => ({
    type: "move",
    tick: 0,
    squad: i + 1,
    point: posts[c.reverse ? 1 - i : i],
  }));
  const warm = 80,
    horizon = c.horizon ?? 180;
  for (let t = 0; t < warm; t++) sim.step(t === 0 ? cmds : []);
  assert.equal(sim.view().enemies.length, 0);
  assert(sim.view().adventurers.every((a) => json(a.pos) === json(cmds[a.squad - 1].point)));
  const ids = {};
  function wave(w, post, site) {
    let owner = 0;
    for (const [n, x, y, hp, attack, escort] of w) {
      const pos = seed < 100 ? { x: post.x + x, y: post.y + y } : { x: post.x - y, y: post.y + x };
      const id = sim.fixtureEnemy(kind(n), pos, hp, attack, escort ? owner : 0);
      if (n === "boss" || n === "fortress") owner = id;
      ids[id] = { name: n, site, hp, escort: !!escort };
    }
  }
  wave(c.wave, posts[0], 0);
  if (c.otherWave) wave(c.otherWave, posts[1], 1);
  if (c.nest) sim.fixtureNest(posts[0]);
  let elapsed = 0;
  for (let i = 0; i < horizon && !sim.over(); i++) {
    sim.step([]);
    elapsed++;
    if (!c.nest && !sim.view().enemies.length) break;
  }
  const r = sim.result(),
    v = sim.view(),
    o = obs.result();
  assert.equal(r.record.rejected.length, 0);
  assert.equal(r.record.commands_accepted, cmds.length);
  assert.equal(r.record.spawned, Object.keys(ids).length);
  assert.equal(r.kills, Object.keys(o.killAt).length);
  assert.equal(r.kills + r.record.arrivals + v.enemies.length, Object.keys(ids).length);
  assert.equal(
    o.effective + o.arrivedHp + sum(v.enemies.map((e) => e.hp)),
    sum(Object.values(ids).map((e) => e.hp)),
  );
  return {
    case: c.id,
    seed,
    policy,
    ids,
    elapsed,
    kills: r.kills,
    downs: r.record.downs,
    arrivals: r.record.arrivals,
    endHp: sum(v.adventurers.map((a) => a.hp)),
    residual: sum(v.enemies.map((e) => e.hp)),
    hash: r.hash,
    ...o,
  };
}
function assertions(rows) {
  for (const seed of [1, 101]) {
    const find = (c, p) => rows.find((r) => r.seed === seed && r.case === c && r.policy === p);
    const name = (r) => r.ids[r.first[0].target]?.name;
    assert.equal(name(find("tag", "base")), "normal");
    assert.equal(name(find("tag", "tag")), "boss");
    assert.equal(name(find("innate-ranger", "base")), "normal");
    assert.equal(name(find("innate-ranger", "tag")), "fortress");
    for (const c of ["innate-bowmaster", "cross-job-snipe"]) {
      assert.equal(name(find(c, "base")), "normal");
      assert.equal(name(find(c, "tag")), "boss");
    }
    assert.equal(find("innate-archmage", "base").first[0].target, 1);
    assert.notEqual(find("innate-archmage", "density").first[0].target, 1);
    assert.equal(find("tag", "tag").hash, find("tag", "combined").hash);
    assert.equal(find("tag", "base").hash, find("tag", "density").hash);
    for (const c of ["tag-absent", "no-tag-target", "close-threat"])
      assert.equal(find(c, "base").hash, find(c, "tag").hash, c);
    assert.equal(name(find("range-in", "tag")), "boss");
    assert.equal(name(find("range-out", "tag")), "normal");
    assert.equal(find("range-in", "base").hash, find("range-in", "tag").hash);
    assert.equal(find("range-out", "base").hash, find("range-out", "tag").hash);
    assert.equal(find("tag-tie", "tag").first[0].target, 1);
    assert.deepEqual(
      find("reserved-death", "tag").first.map((x) => x.target),
      [1, 2],
    );
    assert.equal(find("nest-block", "tag").first.length, 1);
    assert.equal(find("nest-block", "tag").nestPrimary, 0);
    assert.equal(find("nest-alone", "tag").nestPrimary, 1);
    assert.deepEqual(
      find("carry", "tag").first.map((x) => [x.target, x.carry]),
      [
        [1, false],
        [2, true],
      ],
    );
    assert.equal(find("density", "base").first[0].target, 1);
    assert.notEqual(find("density", "density").first[0].target, 1);
    assert.equal(find("density", "base").hash, find("density", "tag").hash);
    assert.equal(find("density", "density").hash, find("density", "combined").hash);
    assert.equal(find("density-inert", "base").hash, find("density-inert", "combined").hash);
  }
}
const preparations = {
  bronze: {
    ...base,
    tuning: { start_loot: 600, kill_score_depth_step_percent: 50, spawn_depth_step_percent: 5 },
  },
  gold: setupFor(["paladin", "bowmaster", "archmage", "saint"], {
    start: [
      { squad: 1, job: "paladin" },
      { squad: 1, job: "bowmaster" },
    ],
  }),
};
const bots = ["reactive", "skilled_human", "apprentice_all"];
function run(core, seed, setup, botName, observable = true) {
  const obs = observer(),
    sim = core.newSim({ seed, setup }, observable ? obs.sink : undefined);
  const bot = createRunBot(botName, setup, botSeed(1, botName));
  bot.useTerrain?.(sim.terrainView());
  const vbuf = core.createViewBuffer(),
    views = [];
  const initial = sim.view().guild_durability;
  while (!sim.over()) {
    const v = sim.viewInto(vbuf);
    if (v.tick % 600 === 0) views.push(sha(json(v)));
    sim.step(bot.act(v));
  }
  const r = sim.result(),
    rec = r.record;
  const identity = {
    hash: r.hash,
    resultSha: sha(json(r)),
    inputsSha: sha(json(sim.inputs())),
    checkpointsSha: sha(json(sim.checkpoints())),
    viewsSha: sha(json(views)),
  };
  if (!observable) return identity;
  const o = obs.result();
  assert.equal(rec.commands_accepted + rec.rejected.length, sim.inputs().length);
  return {
    ...identity,
    ...o,
    score: r.score,
    won: Number(r.won),
    end: r.end_tick,
    depth: r.depth,
    kills: r.kills,
    apex: r.apex_kills,
    nests: r.nests_destroyed,
    arrivals: rec.arrivals,
    downs: rec.downs,
    guildLoss: initial - sim.view().guild_durability,
    accepted: rec.commands_accepted,
    rejected: rec.rejected.length,
    apexKillTicks: rec.apexes.filter((x) => x.kill_tick >= 0).map((x) => x.kill_tick),
  };
}
const median = (xs) => {
  const a = [...xs].sort((x, y) => x - y);
  return (a[Math.floor((a.length - 1) / 2)] + a[Math.ceil((a.length - 1) / 2)]) / 2;
};
function summary(rows) {
  const out = [];
  for (const prep of Object.keys(preparations))
    for (const bot of bots)
      for (const group of [0, 1]) {
        const a = rows.filter(
          (r) => r.prep === prep && r.bot === bot && r.group === group && r.policy === "base",
        );
        const b = rows.filter(
          (r) => r.prep === prep && r.bot === bot && r.group === group && r.policy === "combined",
        );
        assert.equal(a.length, b.length);
        out.push({
          prep,
          bot,
          group,
          n: a.length,
          changed: b.filter((r, i) => r.hash !== a[i].hash).length,
          metrics: Object.fromEntries(
            metrics.map((k) => [
              k,
              {
                base: median(a.map((r) => r[k])),
                candidate: median(b.map((r) => r[k])),
                pairedDelta: median(b.map((r, i) => r[k] - a[i][k])),
                sumBase: sum(a.map((r) => r[k])),
                sumCandidate: sum(b.map((r) => r[k])),
              },
            ]),
          ),
          targetSelections: Object.fromEntries(
            jobs
              .flatMap((j) =>
                names.map((n) => {
                  const key = j + "/" + n;
                  return [
                    key,
                    [
                      sum(a.map((r) => r.byJobTarget[key] ?? 0)),
                      sum(b.map((r) => r.byJobTarget[key] ?? 0)),
                    ],
                  ];
                }),
              )
              .filter(([, x]) => x[0] || x[1]),
          ),
          killKinds: Object.fromEntries(
            names.map((k) => [
              k,
              [sum(a.map((r) => r.kindsKilled[k] ?? 0)), sum(b.map((r) => r.kindsKilled[k] ?? 0))],
            ]),
          ),
          firstApexKill: {
            countBase: a.filter((r) => r.apexKillTicks.length).length,
            countCandidate: b.filter((r) => r.apexKillTicks.length).length,
            both: a.flatMap((r, i) =>
              r.apexKillTicks.length && b[i].apexKillTicks.length
                ? [b[i].apexKillTicks[0] - r.apexKillTicks[0]]
                : [],
            ),
          },
        });
      }
  return out;
}

const mode = process.argv[2] ?? "pilot";
assert(["arena", "pilot", "full"].includes(mode));
mkdirSync(cache, { recursive: true });
const variants = {},
  rows = [],
  fixed = [],
  legacy = [],
  timing = [];
function timed(core, seed, setup, bot, prep, group, policy) {
  const start = performance.now();
  const row = run(core, seed, setup, bot);
  timing.push({ prep, bot, group, seed, policy, ms: performance.now() - start, end: row.end });
  return row;
}
try {
  for (const p of policyNames) variants[p] = await isolated(p);
  for (const seed of [1, 101])
    for (const c of cases)
      for (const policy of c.policies) fixed.push(arena(variants[policy].core, seed, c, policy));
  assertions(fixed);
  if (mode !== "arena") {
    const n = mode === "pilot" ? 1 : 10;
    for (const [prep, setup] of Object.entries(preparations))
      for (const bot of bots)
        for (const group of [0, 1])
          for (let i = 1; i <= n; i++) {
            const seed = group * 100 + i;
            let control, option;
            if ((i + group) % 2 === 0) {
              option = timed(variants.combined.core, seed, setup, bot, prep, group, "combined");
              control = timed(variants.base.core, seed, setup, bot, prep, group, "base");
            } else {
              control = timed(variants.base.core, seed, setup, bot, prep, group, "base");
              option = timed(variants.combined.core, seed, setup, bot, prep, group, "combined");
            }
            if (i === 1) {
              const ordinary = run(original, seed, setup, bot, false);
              assert.deepEqual(
                ordinary,
                Object.fromEntries(Object.keys(ordinary).map((k) => [k, control[k]])),
              );
              legacy.push({ prep, bot, seed, ...ordinary });
            }
            rows.push({ prep, bot, group, seed, policy: "base", ...control });
            rows.push({ prep, bot, group, seed, policy: "combined", ...option });
          }
  }
  const raw = { fixed, rows, legacy };
  const fixedColumns = [
    "case",
    "seed",
    "policy",
    "firstTickHits",
    "kills",
    "downs",
    "arrivals",
    "endHp",
    "residual",
    "arrivedHp",
    "incoming",
    "effective",
    "waste",
    "tagged",
    "splashHits",
    "killsByKind",
    "bossKillAt",
    "hash",
  ];
  const compactFixed = fixed.map((r) => [
    r.case,
    r.seed,
    r.policy,
    r.first
      .filter((x) => x.tick === 80)
      .map((x) => [x.actor, x.target, x.nest ? "nest" : r.ids[x.target]?.name, x.damage, x.carry]),
    r.kills,
    r.downs,
    r.arrivals,
    r.endHp,
    r.residual,
    r.arrivedHp,
    r.incoming,
    r.effective,
    r.waste,
    r.tagged,
    r.splashHits,
    r.kindsKilled,
    Object.entries(r.killAt)
      .filter(([id]) => r.ids[id].name === "boss")
      .map(([, tick]) => tick - 80),
    r.hash,
  ]);
  const performanceReport = {
    host: { arch: arch(), cpu: cpus()[0]?.model ?? "unknown", parallelism: availableParallelism() },
    note: "Serial observed run wall times include decision and diagnostics. Alternating order; no device/isolated CPU guarantee. Timing excluded from raw hash.",
    groups: Object.keys(preparations).flatMap((prep) =>
      bots.map((bot) => ({
        prep,
        bot,
        ...Object.fromEntries(
          ["base", "combined"].map((policy) => {
            const t = timing.filter((r) => r.prep === prep && r.bot === bot && r.policy === policy);
            return [
              policy,
              t.length
                ? {
                    n: t.length,
                    p50ms: median(t.map((r) => r.ms)),
                    p50usPerTick: median(t.map((r) => (1000 * r.ms) / Math.max(1, r.end))),
                  }
                : null,
            ];
          }),
        ),
      })),
    ),
  };
  const paired = rows.length ? summary(rows) : [];
  const provenance = {
    ...source.sourceObjects(),
    rules: original.RULES_VERSION,
    runtime: process.version,
  };
  const scriptSha = sha(readFileSync(script));
  const sources = {
    base: { kind: "main", ...provenance, sim_raw_sha: sha(sourceSim) },
    ...Object.fromEntries(
      policyNames.map((p) => [
        "isolated_" + p,
        {
          kind: "experiment",
          ...provenance,
          policy: p,
          source_script: script,
          script_sha: scriptSha,
          sim_sha: variants[p].codeSha,
        },
      ]),
    ),
  };
  const command = "docker compose run --rm node node " + script + " " + mode;
  const caseRows = paired.flatMap((r) =>
    ["base", "combined"].map((policy) => ({
      name: [r.prep, r.bot, r.group, policy].join("/"),
      role: policy === "base" ? "baseline" : "candidate",
      source: "isolated_" + policy,
      config: {
        setup: preparations[r.prep],
        bot: r.bot,
        bot_seed_base: 1,
        bot_seed_effective: botSeedStr(1, r.bot),
        seeds: Array.from({ length: r.n }, (_, i) => 100 * r.group + i + 1),
      },
      sample_count: r.n,
      reproduction: command,
      metrics: {
        columns: ["median", "sum"],
        values: Object.fromEntries(
          metrics.map((k) => [
            k,
            policy === "base"
              ? [r.metrics[k].base, r.metrics[k].sumBase]
              : [r.metrics[k].candidate, r.metrics[k].sumCandidate],
          ]),
        ),
      },
    })),
  );
  const comparisons = paired.map((r) => ({
    prep: r.prep,
    bot: r.bot,
    group: r.group,
    n: r.n,
    changed: r.changed,
    pairedDelta: Object.fromEntries(metrics.map((k) => [k, r.metrics[k].pairedDelta])),
    targetSelections: r.targetSelections,
    killKinds: r.killKinds,
    firstApexKill: r.firstApexKill,
  }));
  const candidate = {
    tag: "matching actual hitDamage: -floor(r/3) to integer distance",
    density:
      "-floor(floor(r/4)*count/splash_max_targets), unreserved neighbors in splash radius, capped; heuristic, not actual AoE target ordering",
    tie: "smallest stable enemy index; original exact range and pending-death filter; primary attack only",
  };
  const report = {
    measurement_format: 1,
    purpose: "#430 role-dependent primary attack target priority (isolated comparison)",
    measured_at: new Date().toISOString(),
    mode,
    sources,
    cases: caseRows,
    comparisons,
    candidate,
    reproduction: {
      prepare:
        "Checkout the exact sources.base.commit; obtain the experiment script from the PR that added this record and verify script_sha before running.",
      host: source.hostCommand,
      build:
        "docker compose run --rm node npm ci && docker compose run --rm node npx tsc -b packages/core packages/bots packages/batch",
      run: command,
      repeat:
        "Repeat the same command and compare raw_sha. Timing and measured_at are intentionally excluded.",
    },
    raw_sha: sha(json(raw)),
    legacy_count: legacy.length,
    fixedColumns,
    fixed: compactFixed,
    metric_notes: {
      primary:
        "one initial enemy hit (excludes carries and splash), tagged=fortress/heavy/boss names; targetSelections per job/kind [base,candidate] totals",
      generated:
        "primary + splash + burst; carry is redistributed, not added; effective=min(force, remaining enemy HP), excludes nests; waste=generated-effective; arrivedHp measured separately",
      guildLoss:
        "initial durability minus final durability (raw; includes overshoot), not just damage caused by normal enemies",
      won: "15-minute survival (1/0); score and kill kinds are not interchangeable with player experience",
      firstApexKill:
        "number with any apex kill and first kill tick candidate minus baseline only for matched runs with kills in both",
      fixed:
        "firstTickHits entries [actor ID,target ID,target kind,damage,carry]; bossKillAt relative to fixture spawn tick80, not real apex tiers",
      performance:
        "observed serial wall time including View/bot/diagnostics; p50 microseconds per end tick, descriptive only",
    },
    conclusion:
      "No automatic acceptance from score or effective damage. Fixed encounters identify target selection and counterexamples; full-run results are interpreted together with guard pressure and survival, before any separate adoption decision.",
    limitations: [
      "No human/device play; no production rule, value or content change.",
      "Fixed fixtures set HP/attack/positions/escort owner; tagged enemies do not set real apex tier in the local fixtures.",
      "Actual full runs use old technique-free preparations and ordinary bots with their actual deployment choices; different deployments are not a direct judgment-quality comparison.",
      "No formal adoption; separate rule/spec and remeasurement after ability/HP/enemy/goddess changes.",
    ],
    playtest: { status: "not_run" },
    performance: performanceReport,
  };
  assert.equal(
    sha(readFileSync("packages/core/dist/sim.js")),
    sha(sourceSim),
    "production dist changed",
  );
  writeFileSync(cache + "/" + mode + "-raw.json", json(raw) + "\n");
  writeFileSync(cache + "/" + mode + "-timing.json", json(timing) + "\n");
  writeFileSync(cache + "/" + mode + "-record.json", JSON.stringify(report, null, 2) + "\n");
  console.log(
    json({
      mode,
      fixed: fixed.length,
      runs: rows.length,
      legacy: legacy.length,
      raw_sha: report.raw_sha,
      fixedFirst: fixed
        .filter((r) => r.seed === 1)
        .map((r) => [
          r.case,
          r.policy,
          r.first[0]?.target,
          r.kills,
          r.tagged,
          r.splashHits,
          r.downs,
        ]),
      summary: paired.map((r) => [
        r.prep,
        r.bot,
        r.group,
        r.changed,
        r.metrics.score.pairedDelta,
        r.metrics.apex.pairedDelta,
        r.metrics.waste.pairedDelta,
      ]),
    }),
  );
} finally {
  for (const v of Object.values(variants)) rmSync(v.dir, { recursive: true, force: true });
}
