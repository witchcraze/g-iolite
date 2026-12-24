// #390: candidate jobs in a disposable compiled table, measured with real core.
// #372 wave geometry, #356 probes and ordinary #358 batch reused. No production write.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import process from "node:process";
import {
  defaultContent,
  Tag,
  JobTier,
  EffectKind,
  Condition,
  checkContent,
  strictUpgrades,
  enemyIndex,
} from "@g-iolite/core/content";
import {
  defaultSetup,
  EV_KILL,
  EV_ENEMY_HIT,
  EV_DOWN,
  EV_NEST_DESTROY,
  EV_ADV_HIT,
  EV_ADV_HIT_NEST,
  RULES_VERSION,
  RUN_TICKS,
  TICKS_PER_SECOND as TPS,
} from "@g-iolite/core";
import {
  play as ordinary,
  botSeed,
  distOf,
  parseConfigJson,
  formatRunsJsonl,
} from "../dist/index.js";
import { sourceObjects, hostCommand } from "./base-pressure.mjs";
import { instrument, sha } from "./carry-comparison.mjs";
const root = "packages/batch/",
  outDir = resolve(".cache/390"),
  txt = (p) => readFileSync(p, "utf8");
const base = defaultContent(),
  warm = 80,
  horizon = 400;
const seeds = [1, 2, 3, 4, 101, 102, 103, 104];
const eff = (kind, amount = 0, radius = 0, tag = 0) => ({
  kind,
  cond: Condition.Always,
  tag,
  amount,
  radius,
  ticks: 0,
});
const job = (name, tier, tag, [hp, attack, range, interval, speed], effects) => ({
  name,
  tier,
  tag,
  hp,
  attack,
  range,
  interval,
  speed,
  effects,
});
const { Taunt, Splash, DamageVsTag, Heal, GuardAura } = EffectKind;
const allJobsTag = Tag.Warrior | Tag.Archer | Tag.Mage | Tag.Priest;
const silver = [
  job("knight", JobTier.Silver, Tag.Warrior, [1200, 110, 50, 10, 12], [eff(Taunt, 0, 150)]),
  job(
    "ranger",
    JobTier.Silver,
    Tag.Archer,
    [700, 100, 180, 10, 17],
    [eff(DamageVsTag, 40, 0, Tag.Nest | Tag.MidBoss)],
  ),
  job("sorcerer", JobTier.Silver, Tag.Mage, [650, 95, 120, 11, 12], [eff(Splash, 55, 65)]),
  job("bishop", JobTier.Silver, Tag.Priest, [850, 50, 60, 10, 13], [eff(Heal, 130, 180)]),
];
const gold = [
  job(
    "paladin",
    JobTier.Gold,
    Tag.Warrior,
    [1550, 135, 65, 10, 11],
    [eff(Taunt, 0, 200), eff(Splash, 20, 50)],
  ),
  job(
    "bowmaster",
    JobTier.Gold,
    Tag.Archer,
    [850, 125, 220, 10, 17],
    [eff(DamageVsTag, 60, 0, Tag.Nest | Tag.MidBoss | Tag.Boss)],
  ),
  job("archmage", JobTier.Gold, Tag.Mage, [800, 110, 140, 11, 12], [eff(Splash, 70, 85)]),
  job(
    "saint",
    JobTier.Gold,
    Tag.Priest,
    [1000, 65, 70, 10, 13],
    [eff(Heal, 160, 210), eff(GuardAura, 15, 180, allJobsTag)],
  ),
];
const additions = [...silver, ...gold],
  table = { ...base, jobs: [...base.jobs, ...additions] };
const families = base.jobs.map((b, i) => [b.name, silver[i].name, gold[i].name]);
const profiles = { single: [1200], pack: Array(20).fill(60), mixed: [600, ...Array(10).fill(60)] };
const shape = {
  single: ["single", 0, false],
  packed: ["pack", 0, false],
  dispersed: ["pack", 0, true],
  trickle: ["pack", 5, false],
  mixed: ["mixed", 0, false],
};
const layout = (seed, guild) => {
  const side = seed % 2 ? 1 : -1,
    vertical = seed % 4 < 2;
  return (f, t) => ({
    x: guild.x + (vertical ? t : f) * side,
    y: guild.y + (vertical ? f : t) * side,
  });
};
function wavePlan(profile, seed, place, at = warm) {
  const [kind, gap, spread] = shape[profile],
    list = profiles[kind],
    n = list.length;
  return list.map((hp, i) => {
    const slot = (i * 7 + seed) % n;
    const across = n === 1 ? 0 : Math.trunc(((2 * slot - (n - 1)) * (spread ? 150 : 12)) / (n - 1));
    return {
      tick: at + i * gap,
      hp,
      attack: (hp * 2) / 15,
      pos: place(620 + ((seed * 11 + i * 3) % 17), across),
    };
  });
}
const setupFor = (partner, cap) => ({
  ...defaultSetup(),
  unlocked: {
    ...defaultSetup().unlocked,
    jobs: [
      ...base.jobs.map((j) => j.name),
      ...(base.jobs.some((j) => j.name === partner) ? [] : [partner]),
    ],
  },
  squad_jobs: ["warrior"],
  squad_limit: 2,
  start: ["warrior", partner].map((job) => ({ squad: 1, job })),
  abilities: [],
  no_boss: true,
  tuning: {
    carry_max_targets: cap,
    terrain_land_count: 0,
    first_window_start: RUN_TICKS,
    small_nest_radius: 2500,
    start_open_nests: 1,
    max_open_nests: 1,
    depth_per_second: 0,
    depth_per_kill: 0,
  },
});
function once(s, a, b) {
  assert.equal(s.split(a).length, 2, "compiled anchor " + a);
  return s.replace(a, b);
}
async function copy(tmp, extra, bronzeBoundsOnly = false, overlay = additions) {
  for (const p of ["core", "bots", "batch"]) {
    const dest = join(tmp, "node_modules/@g-iolite", p);
    mkdirSync(dest, { recursive: true });
    cpSync("packages/" + p + "/dist", join(dest, "dist"), { recursive: true });
    cpSync("packages/" + p + "/package.json", join(dest, "package.json"));
  }
  const path = (p) => join(tmp, "node_modules/@g-iolite", p);
  const contentFile = path("core/dist/content/default.js"),
    simFile = path("core/dist/sim.js"),
    batchFile = path("batch/dist/batch.js");
  const rawContent = txt(contentFile),
    rawSim = txt(simFile),
    rawBatch = txt(batchFile);
  const changedContent = extra
    ? once(
        rawContent,
        "export function defaultContent() {",
        "DEFAULT_CONTENT.jobs.push(..." +
          JSON.stringify(overlay) +
          ");\nexport function defaultContent() {",
      )
    : rawContent;
  writeFileSync(contentFile, changedContent);
  let patched = instrument(rawSim, rawBatch).sim;
  patched = once(
    patched,
    "    addEnemy(kind, stage, pos, weight = 1000) {",
    `    fixtureEnemy(pos,hp,attack,kind=ENEMY_NORMAL) {
        const idx=this.addEnemy(kind,1,pos);
        const enemy=this.enemies[idx];
        enemy.hp=enemy.maxHP=hp;
        enemy.attack=attack;
        if(kind===ENEMY_NORMAL)enemy.nest=1;
        else enemy.nextEscort=RUN_TICKS;
        return enemy.id;
    }
    fixtureNest(pos,hp){
        const n=this.nests[0];
        n.pos={x:pos.x,y:pos.y};n.hp=n.maxHP=hp;
        return n.id;
    }
    addEnemy(kind, stage, pos, weight = 1000) {`,
  );
  patched = once(
    patched,
    "this.rec.arrivals++;",
    "this.eventSink?.(this.tickNum,114,e.id,e.hp,0); this.rec.arrivals++;",
  );
  patched = once(
    patched,
    "a.hp = Math.min(a.maxHP, a.hp + this.healed[i]);",
    "this.eventSink?.(this.tickNum,115,a.id,Math.min(a.maxHP - a.hp,this.healed[i]),0); a.hp = Math.min(a.maxHP, a.hp + this.healed[i]);",
  );
  if (bronzeBoundsOnly)
    patched = once(
      patched,
      "for (let i = 0; i < tables.jobs.length; i++) {",
      `if(this.setup.squadJob.some(j=>j>=4)||this.setup.start.some(m=>jobIndex(tables,m.job)>=4))
        throw Error("diagnostic only: bronze jobs");
    for (let i = 0; i < 4; i++) {`,
    );
  writeFileSync(simFile, patched);
  const core = await import(pathToFileURL(path("core/dist/index.js")).href);
  const content = await import(pathToFileURL(path("core/dist/content/index.js")).href);
  const batch = await import(pathToFileURL(path("batch/dist/index.js")).href);
  const balance = await import(pathToFileURL(path("batch/dist/balance.js")).href);
  const expected = extra ? { ...base, jobs: [...base.jobs, ...overlay] } : base;
  assert.deepEqual(content.defaultContent(), expected);
  assert.deepEqual(content.checkContent(content.defaultContent()), []);
  assert.deepEqual(content.strictUpgrades(content.defaultContent()), []);
  return {
    core,
    content,
    batch,
    balance,
    sha: {
      sim_raw: sha(rawSim),
      sim_fixture: sha(patched),
      table_raw: sha(rawContent),
      table_loaded: sha(changedContent),
      table_json: sha(JSON.stringify(expected)),
    },
  };
}
function encounter(core, seed, partner, profile, cap) {
  const isNest = profile === "nest",
    tagged = profile === "midboss" || profile === "boss",
    attrition = profile === "attrition";
  const damageByUnit = [0, 0],
    healByUnit = [0, 0],
    firstHitByUnit = [null, null];
  let firstHit = null,
    arrivals = 0,
    generated = 0,
    main = 0,
    carry = 0,
    splash = 0,
    splashGen = 0,
    effective = 0,
    healed = 0,
    incoming = 0,
    leakedHp = 0,
    nestEffective = 0,
    downs = 0,
    queueTicks = 0,
    aliveTicks = [0, 0],
    nestDeathTick = null;
  const deathTick = [],
    spawned = new Set();
  const sim = core.newSim({ seed, setup: setupFor(partner, cap) }, (tick, k, a, b, c) => {
    if (k === 101) {
      generated += b;
      main += c;
    }
    if (k === 102) carry += b;
    if (k === 104) {
      splashGen += b;
      splash += c;
    }
    if (k === 107) effective += a;
    if (k === 113) nestEffective += a;
    if (k === 114) {
      leakedHp += b;
      assert(spawned.has(a));
      arrivals++;
    }
    if (k === 115) {
      healed += b;
      healByUnit[a - 1] += b;
    }
    if (k === EV_ENEMY_HIT) {
      incoming += c;
      damageByUnit[b - 1] += c;
    }
    if (k === EV_KILL) {
      assert(spawned.has(a));
      deathTick.push(tick);
    }
    if (k === EV_DOWN) downs++;
    if (k === EV_NEST_DESTROY) nestDeathTick = tick;
    if (k === EV_ADV_HIT || k === EV_ADV_HIT_NEST) {
      if (firstHitByUnit[a - 1] === null) firstHitByUnit[a - 1] = c;
    }
    if (k === 108) throw Error("unexpected burst");
  });
  const initial = sim.view(),
    place = layout(seed, initial.guild),
    post = place(450, 0);
  let schedule;
  if (isNest) schedule = [];
  else if (tagged)
    schedule = [
      {
        tick: warm,
        pos: place(480, 0),
        hp: 2400,
        attack: 0,
        kind: enemyIndex(base, profile === "midboss" ? "fortress" : "boss"),
      },
    ];
  else if (attrition)
    schedule = [0, 80, 160].flatMap((n, i) => wavePlan("mixed", seed + i, place, warm + n));
  else schedule = wavePlan(profile, seed, place);
  const totalHp = isNest ? 2400 : schedule.reduce((n, x) => n + x.hp, 0);
  if (!isNest && !tagged) assert.equal(totalHp, attrition ? 3600 : 1200);
  let at = 0,
    elapsed = 0;
  for (let t = 0; t < warm + horizon && !sim.over(); t++) {
    if (t === warm) {
      const v = sim.view();
      assert.equal(v.enemies.length, 0);
      assert(
        v.adventurers.every((a) => a.pos.x === post.x && a.pos.y === post.y),
        "not stationed",
      );
      if (isNest) sim.fixtureNest(place(480, 0), totalHp);
    }
    while (at < schedule.length && schedule[at].tick === t) {
      const f = schedule[at++];
      assert(Number.isSafeInteger(f.attack));
      spawned.add(sim.fixtureEnemy(f.pos, f.hp, f.attack, f.kind));
    }
    const prev = effective + nestEffective;
    sim.step(t === 0 ? [{ type: "move", squad: 1, tick: 0, point: post }] : []);
    if (t < warm) continue;
    const v = sim.view();
    if (effective + nestEffective > prev && firstHit === null) firstHit = t - warm;
    queueTicks += v.enemies.length;
    for (const a of v.adventurers) if (!a.downed) aliveTicks[a.id - 1]++;
    elapsed = t - warm + 1;
    if (isNest ? v.nests_destroyed === 1 : at === schedule.length && v.enemies.length === 0) break;
  }
  const v = sim.view(),
    r = sim.result();
  assert.equal(r.record.rejected.length, 0);
  assert.equal(r.record.commands_accepted, 1);
  assert.equal(r.record.spawned, at);
  assert.equal(at, schedule.length);
  assert.equal(r.record.arrivals, arrivals);
  assert.equal(r.kills, deathTick.length);
  assert.equal(r.record.downs, downs);
  assert.equal(main + carry + splash, effective);
  assert.equal(
    damageByUnit.reduce((a, b) => a + b, 0),
    incoming,
  );
  assert.equal(
    healByUnit.reduce((a, b) => a + b, 0),
    healed,
  );
  const residual = v.enemies.reduce((n, e) => n + e.hp, 0);
  if (isNest) {
    assert.equal(effective, 0);
    assert.equal(nestEffective + (v.nests[0]?.hp ?? 0), totalHp);
    assert.equal(r.kills, 0);
  } else {
    assert.equal(nestEffective, 0);
    assert.equal(effective + leakedHp + residual, totalHp);
    assert.equal(at, r.kills + arrivals + v.enemies.length);
  }
  const clear = isNest
    ? nestDeathTick === null
      ? null
      : nestDeathTick - warm + 1
    : r.kills === at
      ? deathTick.at(-1) - warm + 1
      : null;
  const dps = Math.round(((effective + nestEffective) * TPS) / elapsed);
  return {
    seed,
    hash: r.hash,
    first_hit_tick: firstHit,
    clear_ticks: clear,
    elapsed_ticks: elapsed,
    kills: r.kills,
    leaks: arrivals,
    residual: isNest ? (v.nests[0]?.hp ?? 0) : residual,
    queued_enemy_ticks: queueTicks,
    generated: generated + splashGen,
    effective: effective + nestEffective,
    carry,
    splash,
    healed,
    incoming,
    damage_companion: damageByUnit[0],
    damage_candidate: damageByUnit[1],
    heal_companion: healByUnit[0],
    heal_candidate: healByUnit[1],
    alive_companion_ticks: aliveTicks[0],
    alive_candidate_ticks: aliveTicks[1],
    first_hit_companion: firstHitByUnit[0],
    first_hit_candidate: firstHitByUnit[1],
    downs,
    guild_loss: initial.guild_durability - v.guild_durability,
    dps,
    kills_per_10s: Math.round((r.kills * TPS * 10) / elapsed),
    waste_permille:
      generated + splashGen === 0
        ? null
        : Math.round(1000 * (1 - effective / (generated + splashGen))),
  };
}
const metricCols = [
  "clear_n",
  "clear_p50_ticks",
  "min_clear_ticks",
  "max_clear_ticks",
  "kills",
  "leaks",
  "queued_enemy_ticks",
  "dps",
  "kills_per_10s",
  "waste_permille",
  "carry",
  "splash",
  "healed",
  "incoming",
  "downs",
  "guild_loss",
  "damage_companion",
  "damage_candidate",
  "heal_companion",
  "heal_candidate",
  "alive_companion_ticks",
  "alive_candidate_ticks",
  "first_hit_companion",
  "first_hit_candidate",
  "residual",
];
const groupCols = [
  "clear_n",
  "clear_p50_ticks",
  "dps",
  "healed",
  "downs",
  "leaks",
  "damage_companion",
  "damage_candidate",
  "alive_companion_ticks",
  "alive_candidate_ticks",
];
function groupSummary(rows) {
  return [
    { name: "explore", rows: rows.filter((r) => r.seed < 100) },
    { name: "confirm", rows: rows.filter((r) => r.seed >= 100) },
    { name: "outside_pilot", rows: rows.filter((r) => r.seed !== 1 && r.seed !== 101) },
  ]
    .filter((g) => g.rows.length > 0)
    .map((g) => ({
      name: g.name,
      seeds: g.rows.map((r) => r.seed),
      metrics: groupCols.map((k) => summary(g.rows)[metricCols.indexOf(k)]),
    }));
}
const p50 = (rows, k) => {
  const a = rows.map((r) => r[k]).filter((x) => x !== null);
  return a.length ? distOf(a).p50 : null;
};
function summary(rows) {
  const clear = rows.map((r) => r.clear_ticks).filter((x) => x !== null);
  return [
    clear.length,
    p50(rows, "clear_ticks"),
    clear.length ? Math.min(...clear) : null,
    clear.length ? Math.max(...clear) : null,
    ...metricCols.slice(4).map((k) => p50(rows, k)),
  ];
}
function fullRun(copy, tier, seed, kind) {
  const cfg = parseConfigJson(txt(root + "configs/goddess-loot600.json"));
  const jobs = families.map((f) => f[tier - 1]),
    setup = {
      ...cfg.setup,
      unlocked: {
        ...cfg.setup.unlocked,
        jobs: [...new Set([...cfg.setup.unlocked.jobs, ...jobs])],
      },
      squad_jobs: jobs,
      start: [
        { squad: 1, job: jobs[0] },
        { squad: 1, job: jobs[1] },
      ],
      abilities: [],
    };
  const r = copy.batch.play(kind, setup, seed, botSeed(1, kind)).run;
  return { setup, r };
}
async function main() {
  const phase = process.argv[2];
  assert(["pilot", "full"].includes(phase) && process.argv.length === 3);
  const src = sourceObjects();
  mkdirSync(outDir, { recursive: true });
  assert.deepEqual(checkContent(base), []);
  assert.deepEqual(checkContent(table), []);
  assert.deepEqual(strictUpgrades(table), []);
  for (const family of families) {
    const rows = family.map((n) => table.jobs.find((j) => j.name === n));
    assert.deepEqual(
      rows.map((j) => j.tier),
      [1, 2, 3],
    );
    assert(rows.every((j) => j.tag === rows[0].tag));
  }
  const tmp = mkdtempSync(join(outDir, "isolated-"));
  try {
    const stock = await copy(join(tmp, "stock"), false),
      candidate = await copy(join(tmp, "candidate"), true),
      diagnostic = await copy(join(tmp, "diagnostic"), true, true);
    const altAdditions = additions.map((j) =>
      j.name === "bishop"
        ? { ...j, effects: j.effects.map((e) => (e.kind === Heal ? { ...e, amount: 160 } : e)) }
        : j,
    );
    const alternative = await copy(join(tmp, "bishop-alt"), true, false, altAdditions);
    const ss = phase === "pilot" ? [1, 101] : seeds;
    const effectChecks = [];
    for (const partner of ["knight", "paladin", "bishop", "saint", "sorcerer", "archmage"]) {
      const sim = candidate.core.newSim({ seed: 1, setup: setupFor(partner, 0) });
      sim.step([]);
      const st = sim.st[1],
        j = table.jobs.find((x) => x.name === partner);
      const expected = {
        tauntR: j.effects.find((e) => e.kind === Taunt)?.radius ?? 0,
        splashPct: j.effects.find((e) => e.kind === Splash)?.amount ?? 0,
        healPct: j.effects.find((e) => e.kind === Heal)?.amount ?? 0,
      };
      for (const [key, val] of Object.entries(expected)) assert.equal(st[key], val);
      if (partner === "saint")
        assert.deepEqual(sim.takenPM, [850, 1000], "guard aura ally and self exclusion");
      effectChecks.push({ partner, expected, actualTakenPM: sim.takenPM.slice(0, 2) });
    }
    for (const partner of ["warrior", "knight", "paladin"]) {
      const s = setupFor(partner, 0),
        setup = {
          ...s,
          start: [
            { squad: 1, job: partner },
            { squad: 1, job: "priest" },
          ],
          abilities: [{ job: "priest", ability: "blessing" }],
        };
      const sim = candidate.core.newSim({ seed: 1, setup });
      sim.step([]);
      assert.deepEqual(sim.takenPM, [800, 1000], "warrior family inherits blessing target tag");
      effectChecks.push({ partner, blessingTakenPM: sim.takenPM.slice(0, 2) });
    }
    const cases = [],
      rows = [],
      parity = [];
    const run = (name, profile, cap, selected) => {
      const data = selected.map((seed) => encounter(candidate.core, seed, name, profile, cap));
      const item = { name, profile, cap, rows: data };
      rows.push(item);
      cases.push({
        name,
        profile,
        cap,
        source: "candidateJobs",
        role: base.jobs.some((j) => j.name === name) ? "baseline" : "candidate",
        tier: table.jobs.find((j) => j.name === name).tier,
        config: { seeds: selected, stage: 1, cap, profile },
        sample_count: data.length,
        metrics: summary(data),
        groups: groupSummary(data),
      });
      if (
        base.jobs.some((j) => j.name === name) &&
        cap === 0 &&
        !["attrition", "nest", "midboss", "boss"].includes(profile)
      ) {
        for (const row of data) {
          const ref = encounter(stock.core, row.seed, name, profile, cap);
          assert.deepEqual(row, ref);
          parity.push([name, profile, row.seed, row.hash]);
        }
      }
      return data;
    };
    // #372 prior fixture unchanged for the ordinary five wave shapes.
    for (const j of table.jobs)
      for (const p of [...Object.keys(shape), "attrition", "nest", "midboss", "boss"])
        run(j.name, p, 0, ss);
    // One deliberately small sensitivity where pilot exposed slow support recovery:
    // same bishop but Heal160 rather than 130, no new effect or stat change.
    for (const p of ["single", "packed", "attrition"]) {
      const data = ss.map((seed) => encounter(alternative.core, seed, "bishop", p, 0));
      rows.push({ name: "bishop", profile: p, cap: 0, variant: "heal160", rows: data });
      cases.push({
        name: "bishop",
        profile: p,
        cap: 0,
        variant: "heal160",
        source: "bishopHeal160",
        role: "candidate",
        tier: 2,
        config: { seeds: ss, stage: 1, cap: 0, profile: p },
        sample_count: data.length,
        metrics: summary(data),
        groups: groupSummary(data),
      });
    }
    // Existing carry8 sensitivity, only the anchor groups (not a candidate adoption).
    if (phase === "full")
      for (const j of table.jobs) for (const p of ["single", "packed"]) run(j.name, p, 8, [1, 101]);
    const prior = JSON.parse(txt(root + "records/measure-squad-matchups.json")),
      priorMap = { warrior: "blade", archer: "bow", mage: "splash", priest: "aid" };
    const priorProof = [];
    if (phase === "full") {
      for (const c of cases.filter(
        (c) => c.cap === 0 && c.role === "baseline" && Object.keys(shape).includes(c.profile),
      )) {
        const ref = prior.cases.find(
          (x) =>
            x.cap === 0 &&
            x.kinds[0] === c.profile &&
            x.kinds.length === 1 &&
            x.partners[0] === priorMap[c.name],
        );
        assert(ref);
        assert.deepEqual(
          c.metrics.slice(0, 16),
          ref.metrics,
          "#372 shared baseline " + c.name + " " + c.profile,
        );
        priorProof.push(c.name + ":" + c.profile);
      }
    }
    // #358 short exploratory full-run context, not a tier balance acceptance test.
    const controls = [],
      full = [],
      unusedContentDrift = [];
    for (const kind of ["gather_mix", "skilled_human"])
      for (const seed of [1, 101]) {
        for (const tier of [1, 2, 3]) {
          if (phase === "pilot" && tier !== 1) continue;
          const { setup, r } = fullRun(candidate, tier, seed, kind);
          if (tier === 1) {
            const ref = ordinary(kind, setup, seed, botSeed(1, kind)).run;
            const before = fullRun(stock, 1, seed, kind).r;
            const restored = fullRun(diagnostic, 1, seed, kind).r;
            assert.deepEqual(before, ref, "stock-only probe parity");
            assert.deepEqual(restored, ref, "bronze-only diagnostic reach bound parity");
            controls.push({
              seed,
              kind,
              old_hash: ref.result.hash,
              restored_hash: restored.result.hash,
            });
            const bounds = (c) => {
              const s = c.core.newSim({ seed, setup });
              return { nearRange: s.nearRange, topAdvSpeed: s.topAdvSpeed };
            };
            unusedContentDrift.push({
              seed,
              kind,
              bounds: {
                stock: bounds(stock),
                candidate: bounds(candidate),
                bronzeDiagnostic: bounds(diagnostic),
              },
              stock: {
                hash: before.result.hash,
                score: before.result.score,
                end_tick: before.result.end_tick,
                kills: before.result.kills,
              },
              bronzeInCandidateTable: {
                hash: r.result.hash,
                score: r.result.score,
                end_tick: r.result.end_tick,
                kills: r.result.kills,
              },
              bishopHeal160: {
                kind: "experiment",
                base: "candidateJobs",
                ...alternative.sha,
                only_change: { job: "bishop", heal_amount: 160 },
              },
              bronzeDiagnostic: {
                hash: restored.result.hash,
                score: restored.result.score,
                end_tick: restored.result.end_tick,
                kills: restored.result.kills,
              },
              unchanged: JSON.stringify(before) === JSON.stringify(r),
            });
          }
          const cfg = { bots: [kind], seed_start: seed, seed_count: 1, bot_seed: 1, setup };
          const jsonl = formatRunsJsonl({ config: cfg, code_version: src.commit }, [r]);
          const report = candidate.balance.buildBalanceReport(
            candidate.balance.parseBalanceRuns(jsonl),
            kind,
          );
          full.push({
            tier,
            seed,
            kind,
            setup,
            hash: r.result.hash,
            score: r.result.score,
            length: r.result.end_tick,
            won: r.result.won,
            depth: r.result.depth,
            apex_kills: r.result.apex_kills,
            downs: r.result.record.downs,
            arrivals: r.result.record.arrivals,
            balance_report_sha256: sha(JSON.stringify(report)),
            raw_sha256: sha(jsonl),
          });
          writeFileSync(
            join(outDir, phase + "-full-" + tier + "-" + kind + "-" + seed + ".jsonl"),
            jsonl,
          );
        }
      }
    const tagChecks = [];
    for (const name of ["archer", "ranger", "bowmaster"]) {
      const j = table.jobs.find((x) => x.name === name);
      for (const profile of ["nest", "midboss", "boss"]) {
        const c = rows.find((r) => r.name === name && r.profile === profile && r.cap === 0);
        const mask = profile === "nest" ? Tag.Nest : profile === "midboss" ? Tag.MidBoss : Tag.Boss;
        const boost =
          j.effects.find((e) => e.kind === DamageVsTag && (e.tag & mask) !== 0)?.amount ?? 0;
        const expected = Math.trunc((j.attack * (100 + boost)) / 100);
        assert(
          c.rows.every((r) => r.first_hit_candidate === expected),
          "tag damage not as expected " + name + " " + profile,
        );
        tagChecks.push({
          name,
          profile,
          expected,
          observed: c.rows.map((r) => r.first_hit_candidate),
        });
      }
    }
    const raw = JSON.stringify({ rows, full, unusedContentDrift }) + "\n";
    const report = {
      measurement_format: 1,
      purpose: "#390: 4系統×3階級、既存効果のみの職候補を等人数で比較",
      phase,
      measured_at: new Date().toISOString(),
      sources: {
        base: { kind: "main", ...src, rules: RULES_VERSION, runtime: process.version },
        stockJobs: { kind: "experiment", base: "base", ...stock.sha },
        candidateJobs: { kind: "experiment", base: "base", ...candidate.sha },
        bishopHeal160: {
          kind: "experiment",
          base: "candidateJobs",
          ...alternative.sha,
          only_change: { job: "bishop", heal_amount: 160 },
        },
        bronzeDiagnostic: {
          kind: "experiment",
          base: "candidateJobs",
          ...diagnostic.sha,
          scope:
            "bronze-only: reachBounds job loop limited to original 4; not usable for candidate jobs or an adopted change",
        },
      },
      analysis: {
        script_sha256: sha(txt(root + "experiments/job-tier-matchups.mjs")),
        provenance_sha256: sha(txt(root + "experiments/base-pressure.mjs")),
        probe_sha256: sha(txt(root + "experiments/carry-comparison.mjs")),
        prior_matchup_record_sha256: sha(txt(root + "records/measure-squad-matchups.json")),
      },
      reproduction: {
        host: hostCommand,
        commands: [
          "docker compose run --rm node npm ci",
          "docker compose run --rm node npx tsc -b",
          "docker compose run --rm node node packages/batch/experiments/job-tier-matchups.mjs " +
            phase,
        ],
        notes:
          "base.commitのfresh checkout、記録と同版実験スクリプトを取得。raw SHA/全ケース/普通run対照を照合。候補tableは同commitの隔離overlay、本番とは区別。",
      },
      candidate_table: additions,
      sensitivity: "pilotで支援の連戦処理不足が見えたbishopのみHeal130→160（他の値・追加効果不変）",
      families,
      base_jobs: base.jobs,
      config: {
        seeds: ss,
        positions: "#372の同位置・同波（通常5形状）",
        warm,
        horizon,
        ticks_per_second: TPS,
        input:
          "局所比較は同じ戦士1人（ブロンズ）＋候補1人、段1、追加能力なし、購入なし、移動1回。通常敵の初回総HP1200・名目一斉攻撃160/レーン。attritionは混成を80tick間隔で3回(合計HP3600)。nest/midboss/bossは2400HP、同一近距離・出現なし/護衛なし。タグ効果の確かめ用、実際の灯喰いtier/圧/護衛/報酬を再現しない。",
        carry:
          "通常比較はcarry0。fullのみ単体/密集で現行carry8の先頭seed1/101も比較。上位職専用上限・新しい範囲効果なし。",
        full_run:
          "goddess-loot600の現行tuning、tier別4職、初期部隊1に同じ2人、能力なし。gather_mix/ skilled_human各seed1/101。通常runのTP/敵/成長を変更しない。候補表内bronzeを階級比較の対照とする。別に元表・bronze-only bounds診断を照合し、未使用職追加による軌道近似の差を区別。少数対照、全体バランス判定にしない。",
      },
      verification: {
        content_checks: checkContent(table),
        same_tier_strict_upgrades: strictUpgrades(table),
        baseline_shared_wave_parity: parity,
        prior_372_summary_equal: priorProof,
        normal_control: controls,
        unused_content_drift: unusedContentDrift,
        tag_checks: tagChecks,
        actual_effect_checks: effectChecks,
        raw_sha256: sha(raw),
        encounter_rows: rows.reduce((n, r) => n + r.rows.length, 0),
        full_runs: full.length,
      },
      metric_cols: metricCols,
      group_metric_cols: groupCols,
      metric_notes:
        "p50は全seedまたはgroupsに明記した比較群（探索1〜4、確認101〜104、pilot外2〜4/102〜104）の値。clearのみ全滅/対象撃破完了seedに限定（n・min/max併記、失敗null）。DPSは実HP減少/波開始から全撃破/退場/400tickまで。余剰率は主打撃＋範囲に対する未消化分、carry二重加算なし（巣は対象外null）。damageは敵から軽減後の生ダメージ（過剰含む）、healは実HPに入った分、companion/candidateの別あり。alive ticksは各波開始以降のtick末標本。first_hitは初撃の生成ダメージ（carryや範囲による別ヒットではない）。タグ対象は特効の確認のみ。全seed同一資源の局面比較でありMP解放費や編成全体の合否スコアではない。",
      cases,
      full_run_context: full,
      playtest: {
        status: "not_run",
        observations: [],
        decision: "pending",
        questions: [
          "同階級の4系統を使い分ける意味があるか。",
          "上位の強さが体感できても下位・別系統の選択が死なないか。",
          "支援・挑発・拠点特効の利点が見えるか。",
        ],
      },
      limitations:
        "固定迎撃・平地・段1・同人数。上位職の解放価格、複数能力枠、必殺技、転職、新規効果、変化後の敵/地形と部隊数/#388、女神判断・実端末・実試遊未検証。採用に向けた初回候補の比較で、#53の全体検証を置き換えない。",
    };
    writeFileSync(join(outDir, phase + "-rows.json"), raw);
    writeFileSync(
      join(outDir, phase + "-measurement.json"),
      JSON.stringify(report, null, 2) + "\n",
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
await main();
