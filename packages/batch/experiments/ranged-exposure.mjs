// #516: fixed reference only. Reuse #416's flat/post/announced response
// encounter and #502's isolated compiled core/HP accounting. Real enemy rows.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import console from "node:console";
import {
  CommandType,
  NodeName,
  RUN_TICKS,
  TICKS_PER_SECOND,
  EV_ADV_HIT,
  EV_ENEMY_HIT,
  EV_REVIVE,
  EV_SPAWN,
  EV_KILL,
  EV_ARRIVE,
  defaultContent,
  createViewBuffer,
} from "@g-iolite/core";
import {
  makeFlowProbe,
  flowAccumulator,
  combatStock,
  observeRunFlow,
  FLOW_COLUMNS,
  pairDelta,
} from "./combat-flow.mjs";
import { sha } from "./carry-comparison.mjs";
import { measurementSource, SIMULATION_INPUT_PATHS } from "./measurement-source.mjs";

const basePath = "packages/batch/records/measure-combat-flow.json";
const oldPath = "packages/batch/records/measure-ranged-enemy-trial.json";
const baseline = JSON.parse(readFileSync(basePath, "utf8"));
const dir = ".cache/516";
const sourceInfo = measurementSource({
  inputPaths: [
    ...SIMULATION_INPUT_PATHS,
    basePath,
    oldPath,
    ...(["standoff-fixed", "standoff-compare"].includes(process.argv[2])
      ? ["packages/batch/records/measure-ranged-exposure.json"]
      : []),
    ...[
      "ranged-exposure",
      "ranged-enemy-trial",
      "combat-flow",
      "squad-matchups",
      "carry-comparison",
      "base-pressure",
      "measurement-source",
    ].map((n) => "packages/batch/experiments/" + n + ".mjs"),
  ],
  manifest: dir + "/source.txt",
});
const source = sourceInfo.sourceObjects();
const names = defaultContent().enemies.map((e) => e.name),
  types = ["strong", "ranged"];
const fixedStages = [
  { depth: 4, stage: 6 },
  { depth: 7, stage: 10 },
  { depth: 10, stage: 14 },
];
const pairs = [
  ["warrior", "archer"],
  ["paladin", "bowmaster"],
];

function create(core, seed, jobs, depth, stage, sink) {
  const tier = pairs[0].includes(jobs[0]) ? 0 : 1;
  const prep = baseline.setups[tier].setup;
  const same = jobs.length === 1;
  const setup = {
    ...prep,
    squad_jobs: jobs,
    start: same
      ? [
          { squad: 1, job: jobs[0] },
          { squad: 1, job: jobs[0] },
        ]
      : jobs.map((job, i) => ({ squad: i + 1, job })),
    squad_limit: 2,
    abilities: prep.abilities.filter((a) => jobs.includes(a.job)),
    ...(prep.ultimate_jobs
      ? { ultimate_jobs: prep.ultimate_jobs.filter((j) => jobs.includes(j)) }
      : {}),
    no_boss: true,
    nest_composition: true,
    enemy_kinds: ["normal", "strong", "ranged"],
    tuning: {
      ...prep.tuning,
      terrain_land_count: 0,
      first_window_start: RUN_TICKS,
      small_nest_radius: 2500,
      small_nest_hp: 1_000_000,
      nest_base_hp: 1_000_000,
      start_open_nests: 1,
      max_open_nests: 1,
      depth_per_second: 0,
      depth_per_kill: 0,
      depth_nest_permille: 0,
    },
  };
  const sim = core.newSim({ seed, setup }, sink);
  // Fixed, same purchases pre-engagement. Stage1 is zero purchases.
  sim.loot = 1e9;
  sim.depth = depth;
  for (let i = 0; i < stage - 1; i++)
    for (let q = 1; q <= jobs.length; q++) {
      const old = sim.rec.commands_accepted;
      sim.command(0, {
        tick: sim.tickNum,
        type: CommandType.Buy,
        squad: q,
        node: NodeName.Upgrade,
      });
      assert.equal(sim.rec.commands_accepted, old + 1);
    }
  assert(sim.advs.every((a) => a.stage === stage));
  return sim;
}
function point(g, seed, n) {
  return { x: g.x + (seed < 100 ? 0 : -n), y: g.y + (seed < 100 ? n : 0) };
}
function spawn(sim, kind, depth, p) {
  const e = sim.enemies[sim.addEnemy(names.indexOf(kind), depth - 1, p)];
  e.nest = 1;
  return e;
}
function encounter(core, seed, jobs, depth, stage, kind, advance) {
  const accum = flowAccumulator();
  let active = false,
    sim;
  const d = {
    firstEnemy: null,
    firstAlly: null,
    rawEnemy: 0,
    rawAlly: 0,
    enemyHits: 0,
    allyHits: 0,
    revives: 0,
  };
  const distance = (a, b) => Math.floor(Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y));
  sim = create(core, seed, jobs, depth, stage, (t, k, a, b, c) => {
    accum.event(t, k, a, b, c);
    if (!active) return;
    if (k === EV_ENEMY_HIT || k === EV_ADV_HIT) {
      const enemy = k === EV_ENEMY_HIT;
      const ea = sim.enemies.find((e) => e.id === (enemy ? a : b)),
        adv = sim.advs.find((x) => x.id === (enemy ? b : a));
      if (enemy) {
        d.enemyHits++;
        d.rawEnemy += c;
        d.firstEnemy ??= { tick: t - 80, distance: distance(ea, adv) };
      } else {
        d.allyHits++;
        d.rawAlly += c;
        d.firstAlly ??= { tick: t - 80, distance: distance(ea, adv) };
      }
    }
    if (k === EV_REVIVE) d.revives++;
  });
  const initial = sim.view().adventurers.map((a) => ({
    job: a.job,
    stage: a.stage,
    hp: a.max_hp,
    attack: a.attack,
    range: a.range,
    interval: a.interval,
  }));
  const post = point(sim.guild, seed, 450),
    origin = point(sim.guild, seed, 1100);
  const orders = (p) =>
    jobs.map((_, i) => ({ type: CommandType.Move, tick: sim.tickNum, squad: i + 1, point: p }));
  for (let t = 0; t < 80; t++) sim.step(t === 0 ? orders(post) : []);
  assert(sim.advs.every((a) => a.pos.x === post.x && a.pos.y === post.y));
  assert.equal(sim.enemies.length, 0);
  assert.equal(sim.depth, depth);
  const start = combatStock(sim, sim.view());
  accum.open(start);
  active = true;
  const e = spawn(sim, kind, depth, origin);
  const stats = { hp: e.hp, attack: e.attack, range: sim.enemyRange[e.kind] };
  let elapsed = 0;
  for (let t = 0; t < 400 && !sim.over(); t++) {
    const cmds = t === 15 && advance && sim.enemies.length ? orders({ ...sim.enemies[0].pos }) : [];
    sim.step(cmds);
    elapsed++;
    if (!sim.enemies.length) break;
  }
  const end = combatStock(sim, sim.view()),
    f = accum.close(end, elapsed);
  assert.deepEqual(
    [f.enemyHpResidual, f.enemyCountResidual, f.allyHpResidual, f.guildResidual],
    [0, 0, 0, 0],
  );
  const r = sim.result();
  assert.equal(r.record.rejected.length, 0);
  return {
    seed,
    jobs,
    depth,
    stage,
    kind,
    advance,
    initial,
    stats,
    elapsed,
    ...d,
    effectiveEnemy: f.flow.allyDamage,
    effectiveAlly: f.flow.normalRemoved + f.flow.burstRemoved,
    actualHeal: f.flow.heal,
    reviveHp: f.flow.reviveHp,
    kills: r.kills,
    arrivals: r.record.arrivals,
    downs: r.record.downs,
    residual: end.enemyHp,
    endHp: end.allyHp,
    guildLoss: start.guildHp - end.guildHp,
    hash: r.hash,
  };
}
function techFixed(core, job, gap) {
  const sim = create(core, 1, [job], 7, 10, () => {});
  sim.tickNum = 600;
  const post = point(sim.guild, 1, 450);
  for (const a of sim.advs) a.pos = { ...post };
  const e = spawn(sim, "ranged", 7, point(sim.guild, 1, 450 + gap));
  const hp = e.hp,
    view = sim.view().squads[0].ultimate;
  const before = sim.rec.commands_accepted;
  if (view.ready) {
    sim.command(0, { tick: sim.tickNum, type: CommandType.Ultimate, squad: 1 });
    assert.equal(sim.rec.commands_accepted, before + 1);
    assert.equal(hp - e.hp, view.effective_total);
  }
  return {
    job,
    gap,
    enemyHp: hp,
    ready: view.ready,
    reason: view.reason ?? null,
    effective: view.effective_total,
    capped: view.ready && hp === view.effective_total,
    actual: hp - e.hp,
  };
}
// Independent early five-percent flag, not a jump to composition phase4.
// The existing phase machine and allocation/weight remain untouched.
function earlyOverlay(raw) {
  function replace(s, a, b) {
    assert.equal(s.split(a).length, 2, a);
    return s.replace(a, b);
  }
  let s = replace(
    raw,
    "writeComposition(out, profile, this.compositionPhase, this.setup.strongAllowed, this.setup.fastAllowed, this.setup.rangedAllowed);",
    "writeComposition(out, profile, this.compositionPhase, this.setup.strongAllowed, this.setup.fastAllowed, this.setup.rangedAllowed);\n        if(this.expEarlyRanged && this.compositionPhase<4 && this.setup.rangedAllowed){out.kind_percent.normal-=5;out.kind_percent.ranged=5;}",
  );
  s = replace(
    s,
    "    nestComposition(profile) {",
    `
    pickEarlyKind(profile){
        const draw=this.rngMix.intn(100);
        const k=pickKind({intn:()=>draw},profile,this.compositionPhase,this.setup.strongAllowed,this.setup.fastAllowed,this.setup.rangedAllowed);
        const rates=this.nestComposition(profile).kind_percent;
        return k===ENEMY_NORMAL && draw<rates.strong+rates.fast+5?ENEMY_RANGED:k;
    }
    nestComposition(profile) {`,
  );
  s = replace(
    s,
    "const swarmPct = bandPercent(start, 20, 40, 60);",
    `
        if(!this.expEarlyRanged && total>0 && this.rngMix!==undefined && this.setup.rangedAllowed && this.depth>=4){
            this.expEarlyRanged=true;
            this.eventSink?.(this.tickNum,121,this.depth,this.destroyed+this.apexKills,total);
        }
        const swarmPct = bandPercent(start, 20, 40, 60);`,
  );
  s = replace(
    s,
    "const kind = pickKind(this.rngMix, n.profile, this.compositionPhase, this.setup.strongAllowed, this.setup.fastAllowed, this.setup.rangedAllowed);",
    "const kind = this.expEarlyRanged && this.compositionPhase<4 && this.setup.rangedAllowed ? this.pickEarlyKind(n.profile) : pickKind(this.rngMix, n.profile, this.compositionPhase, this.setup.strongAllowed, this.setup.fastAllowed, this.setup.rangedAllowed);",
  );
  s = replace(
    s,
    "fnvInt(h, this.compositionPhase);",
    'fnvInt(h, this.compositionPhase);\n            if(this.expEarlyRanged) fnvString(h,"exp_early_ranged_5");',
  );
  return s;
}
function runSetup(prep, enabled = true) {
  return enabled
    ? { ...prep, nest_composition: true, enemy_kinds: ["normal", "strong", "fast", "ranged"] }
    : prep;
}
const rngSnapshot = (sim) => JSON.stringify([sim.rngMix, sim.rngSpawn]);
const schedule = (sim) =>
  sim.pending.map((p) => [
    p.tick,
    p.nest,
    p.swarm,
    p.detour,
    p.weight,
    p.position.x,
    p.position.y,
    p.kinds.length,
  ]);
function gateFixed(base, early) {
  const fixture = [];
  const controlSetup = runSetup(baseline.setups[0].setup);
  const create = (core, seed, extra = {}, enabled = true) =>
    core.newSim({ seed, setup: { ...runSetup(baseline.setups[0].setup, enabled), ...extra } });
  const decide = (s, depth) => {
    s.depth = depth;
    s.tickNum = s.nextWindow - s.tuning.window_decide_ahead;
    s.decideWindow();
  };
  const phase = (s) => s.compositionPhase;
  const cRates = (s) => s.nestComposition("group").kind_percent;
  const verifyMarkers = (s) => {
    const v = s.view();
    assert.deepEqual(
      JSON.parse(JSON.stringify(s.viewInto(createViewBuffer()))),
      JSON.parse(JSON.stringify(v)),
    );
    for (const p of s.pending) {
      const counts = { normal: 0, strong: 0, fast: 0, ranged: 0 };
      for (const k of p.kinds) counts[names[k]]++;
      assert.deepEqual(p.kindCounts, counts);
    }
    // Only waves within the existing public reveal horizon are visible.
    const visible = s.pending.filter((p) => p.tick - s.tickNum <= s.tuning.window_decide_ahead);
    assert.equal(v.markers.length, visible.length);
    for (let i = 0; i < v.markers.length; i++) {
      const m = v.markers[i],
        p = visible[i];
      assert.equal(m.count, p.kinds.length);
      assert.deepEqual(m.kind_counts, p.kindCounts);
      assert.equal(
        Object.values(m.kind_counts ?? {}).reduce((a, b) => a + b, 0),
        m.count,
      );
      assert.equal(m.weight, p.weight);
    }
  };
  for (const seed of [1, 101]) {
    const extra = { tuning: { ...controlSetup.tuning, spawn_per_window: 100000 } };
    const a = create(base, seed, extra),
      b = create(early, seed, extra);
    decide(a, 3);
    decide(b, 3);
    assert(a.pending.length > 0);
    assert.deepEqual(a.pending, b.pending);
    assert.equal(rngSnapshot(a), rngSnapshot(b));
    assert.equal(a.stateHashHex(), b.stateHashHex());
    const old = JSON.stringify(b.pending),
      n = b.pending.length;
    decide(a, 4);
    decide(b, 4);
    assert(b.expEarlyRanged);
    assert.equal(phase(a), 0);
    assert.equal(phase(b), 0);
    assert.equal(JSON.stringify(b.pending.slice(0, n)), old);
    assert.deepEqual(schedule(a), schedule(b));
    assert.equal(rngSnapshot(a), rngSnapshot(b));
    assert.equal(cRates(a).ranged, 0);
    assert.equal(cRates(b).ranged, 5);
    let changed = 0;
    a.pending.forEach((p, i) =>
      p.kinds.forEach((k, j) => {
        const next = b.pending[i].kinds[j];
        if (k !== next) {
          assert.equal(names[k], "normal");
          assert.equal(names[next], "ranged");
          changed++;
        }
      }),
    );
    assert(changed > 0);
    for (const profile of ["group", "strong", "fast"]) {
      const x = a.nestComposition(profile),
        y = b.nestComposition(profile);
      assert.deepEqual(
        { ...x, kind_percent: { ...x.kind_percent, normal: x.kind_percent.normal - 5, ranged: 5 } },
        y,
      );
    }
    verifyMarkers(a);
    verifyMarkers(b);
    // No new reservation at cap must not activate the candidate.
    const cap = create(early, seed, { tuning: { ...controlSetup.tuning, max_enemies: 1 } });
    spawn(cap, "normal", 4, cap.guild);
    decide(cap, 4);
    assert(!cap.expEarlyRanged);
    assert.equal(cap.pending.length, 0);
    assert.equal(cRates(cap).ranged, 0);
    // Ordinary non-opt-in keeps exactly the old state/preparation and reservation.
    const plain = create(base, seed, {}, false),
      other = create(early, seed, {}, false);
    decide(plain, 4);
    decide(other, 4);
    assert(!other.expEarlyRanged);
    assert.deepEqual(plain.pending, other.pending);
    assert.equal(plain.stateHashHex(), other.stateHashHex());
    // Later phase gates still depend on objective counts AND actually exposed
    // phase4/5, not on this early exposure. Isolate transition with empty queues.
    const future = create(early, seed, extra);
    future.expEarlyRanged = true;
    const test = (p, depth, objectives, exposed, want, rate) => {
      future.pending = [];
      future.compositionPhase = p;
      future.destroyed = objectives;
      future.exposedRangedPhase = exposed;
      decide(future, depth);
      assert.equal(phase(future), want);
      assert.equal(cRates(future).ranged, rate);
    };
    test(0, 4, 0, 0, 0, 5);
    test(0, 4, 1, 0, 1, 5);
    test(1, 7, 2, 0, 2, 5);
    test(2, 10, 3, 0, 3, 5);
    test(3, 13, 3, 3, 3, 5);
    test(3, 13, 4, 3, 4, 5);
    test(4, 16, 5, 3, 4, 5);
    test(4, 16, 5, 4, 5, 10);
    test(5, 19, 6, 4, 5, 10);
    test(5, 19, 6, 5, 6, 20);
    fixture.push({
      seed,
      priorReservations: n,
      changedNormalToRanged: changed,
      total: b.pending.reduce((n, p) => n + p.kinds.length, 0),
      sameRng: true,
      sameSchedule: true,
      ordinarySame: true,
      capNoActivation: true,
      laterGate: true,
    });
  }
  return fixture;
}

function observeRanged(core, candidate) {
  const ids = new Set(),
    targets = new Map(),
    targetJobs = new Map();
  const d = {
    activated: null,
    firstSpawn: null,
    firstHit: null,
    firstForecast: null,
    forecastPeak: 0,
    spawned: 0,
    killed: 0,
    arrivals: 0,
    hitCount: 0,
    rawHit: 0,
    presenceTicks: 0,
    downs: 0,
    naturalRevives: 0,
    paidRevives: 0,
    grossTP: 0,
    apexes: [],
    byJob: {},
  };
  return {
    d,
    observer: {
      ...(candidate ? { replay: core.runSim } : {}),
      event(tick, kind, a, b, c) {
        if (kind === 121) {
          assert(!d.activated);
          d.activated = { tick, depth: a, objectives: b, head: c };
        }
        if (kind === EV_SPAWN && names[b >> 8] === "ranged") {
          ids.add(a);
          d.spawned++;
          d.firstSpawn ??= tick;
        }
        if (kind === EV_ENEMY_HIT && ids.has(a)) {
          d.hitCount++;
          d.rawHit += c;
          d.firstHit ??= tick;
          const x = targets.get(b) ?? [0, 0];
          x[0]++;
          x[1] += c;
          targets.set(b, x);
        }
        if (kind === EV_KILL && ids.has(a)) d.killed++;
        if (kind === EV_ARRIVE && ids.has(a)) d.arrivals++;
        if (kind === EV_REVIVE) {
          if (b === 1) d.paidRevives++;
          else d.naturalRevives++;
        }
      },
      view(v) {
        for (const a of v.adventurers) targetJobs.set(a.id, a.job);
        let count = 0;
        for (const m of v.markers) {
          assert.equal(
            Object.values(m.kind_counts).reduce((a, b) => a + b, 0),
            m.count,
          );
          count += m.kind_counts.ranged ?? 0;
        }
        d.forecastPeak = Math.max(d.forecastPeak, count);
        if (count) d.firstForecast ??= v.tick;
        for (const n of v.nests)
          assert.equal(
            Object.values(n.composition.kind_percent).reduce((a, b) => a + b, 0),
            100,
          );
        d.presenceTicks += v.enemies.filter((e) => e.kind === "ranged").length;
      },
      finish(r) {
        d.downs = r.record.downs;
        d.grossTP = r.record.loot_time_centi + r.record.loot_kills_centi;
        d.apexes = r.record.apexes;
        for (const [id, [hits, raw]] of targets) {
          const job = targetJobs.get(id);
          assert(job);
          const x = d.byJob[job] ?? [0, 0];
          x[0] += hits;
          x[1] += raw;
          d.byJob[job] = x;
        }
        assert(d.killed + d.arrivals <= d.spawned);
      },
    },
  };
}
function compare(base, early) {
  const rows = [],
    comparisons = [],
    earlyDelayed = [];
  const roles = ["defense", "early", "delayed"],
    seeds = [1, 101];
  for (const p of baseline.setups)
    for (const seed of seeds)
      for (const role of roles) {
        const paired = [];
        for (const [mode, probe] of [
          ["base", base],
          ["early", early],
        ]) {
          const { d, observer } = observeRanged(probe.core, mode === "early");
          const r = observeRunFlow(
            probe.core,
            runSetup(p.setup),
            role,
            seed,
            true,
            mode === "base" && seed === 1 && role !== "delayed",
            observer,
          );
          for (const w of r.windows)
            assert.deepEqual(
              [w.enemyHpResidual, w.enemyCountResidual, w.allyHpResidual, w.guildResidual],
              [0, 0, 0, 0],
            );
          const totals = Object.fromEntries(
              FLOW_COLUMNS.map((k) => [k, r.windows.reduce((n, w) => n + w.flow[k], 0)]),
            ),
            end = r.windows.at(-1).end;
          const full = {
            prep: p.id,
            mode,
            ...r,
            d,
            totals,
            guildHp: end.guildHp,
            enemyHp: end.enemyHp,
          };
          rows.push(full);
          paired.push(full);
        }
        comparisons.push({ prep: p.id, seed, role, ...pairDelta([paired[1]], [paired[0]]) });
      }
  for (const p of baseline.setups)
    for (const seed of seeds)
      for (const mode of ["base", "early"]) {
        const find = (role) =>
          rows.find(
            (r) => r.prep === p.id && r.seed === seed && r.mode === mode && r.role === role,
          );
        earlyDelayed.push({
          prep: p.id,
          seed,
          mode,
          ...pairDelta([find("early")], [find("delayed")]),
        });
      }
  const flowColumns = [
    "spawnCount",
    "spawnHp",
    "normalRemoved",
    "burstRemoved",
    "techniqueRemoved",
    "nestRemoved",
    "allyDamage",
    "heal",
    "techniqueHeal",
    "reviveHp",
    "guildArrivals",
    "guildDrain",
    "guildPersistent",
    "contacts",
  ];
  return {
    runs: rows.length,
    replayed: rows.length,
    batchBaseMatches: 4,
    rows_sha256: sha(JSON.stringify(rows)),
    comparisons,
    earlyDelayed,
    flowColumns,
    rows: rows.map((r) => ({
      prep: r.prep,
      seed: r.seed,
      role: r.role,
      mode: r.mode,
      outcome: r.result,
      ranged: r.d,
      flow: flowColumns.map((k) => r.totals[k]),
      guildHp: r.guildHp,
      enemyHp: r.enemyHp,
    })),
    limitations: [
      "Both arms use composition+ranged permission, distinct from ordinary domain. Only the first five-percent slot moves, later phase progression unchanged. Ranged raw hit is after existing mitigation but before target HP cap, total-ally effective damage separate; ranged-arrival count and total guild effective damage not identical. Early-forecast sample follows step, is not intended to be exact reservation-event tick. Same policy/seed not necessarily same inputs. No human play or final adoption.",
    ],
  };
}

// #534: only the nest-born ranged enemy may use its existing attack range
// as a lower bound for chase acquisition. This is a disposable overlay.
function standoffOverlay(s) {
  const a = "const t = this.targetFor(e.pos.x, e.pos.y, this.tuning.aggro_range, 0, 0, 0);";
  assert.equal(s.split(a).length, 2);
  return s.replace(
    a,
    "const chaseRange = e.nest !== 0 && e.kind === ENEMY_RANGED ? Math.max(this.tuning.aggro_range, this.enemyRange[e.kind]) : this.tuning.aggro_range; const t = this.targetFor(e.pos.x, e.pos.y, chaseRange, 0, 0, 0);",
  );
}
function standoffEncounter(core, seed, jobs, gap, advance, kind = "ranged") {
  const accum = flowAccumulator();
  let sim,
    active = false;
  const d = {
    enemyHits: 0,
    allyHits: 0,
    firstEnemy: null,
    firstAlly: null,
    rawEnemy: 0,
    rawAlly: 0,
    initialMoves: [],
    firstKill: null,
  };
  const dist = (a, b) => Math.floor(Math.hypot(a.x - b.x, a.y - b.y));
  sim = create(core, seed, jobs, 7, 10, (t, k, a, b, c) => {
    accum.event(t, k, a, b, c);
    if (!active) return;
    if (k === EV_ENEMY_HIT || k === EV_ADV_HIT) {
      const enemy = k === EV_ENEMY_HIT,
        e = sim.enemies.find((e) => e.id === (enemy ? a : b)),
        adv = sim.advs.find((q) => q.id === (enemy ? b : a));
      const key = enemy ? "Enemy" : "Ally";
      d[enemy ? "enemyHits" : "allyHits"]++;
      d["raw" + key] += c;
      d["first" + key] ??= { tick: t - 80, distance: dist(e.pos, adv.pos) };
    } else if (k === EV_KILL) d.firstKill ??= t - 80;
  });
  const post = point(sim.guild, seed, 450),
    origin = point(sim.guild, seed, 450 + gap);
  const orders = (p) =>
    jobs.map((_, i) => ({ type: CommandType.Move, tick: sim.tickNum, squad: i + 1, point: p }));
  for (let t = 0; t < 80; t++) sim.step(t === 0 ? orders(post) : []);
  assert(sim.advs.every((a) => a.pos.x === post.x && a.pos.y === post.y));
  assert.equal(sim.enemies.length, 0);
  const start = combatStock(sim, sim.view());
  accum.open(start);
  active = true;
  const e = spawn(sim, kind, 7, origin),
    stats = {
      hp: e.hp,
      attack: e.attack,
      range: sim.enemyRange[e.kind],
      aggro: sim.tuning.aggro_range,
    };
  const allies = sim
    .view()
    .adventurers.map((a) => ({ job: a.job, range: a.range, maxHp: a.max_hp, attack: a.attack }));
  let elapsed = 0;
  for (let t = 0; t < 400 && !sim.over(); t++) {
    const before = { ...e.pos };
    const cmds = t === 15 && advance && sim.enemies.includes(e) ? orders({ ...e.pos }) : [];
    sim.step(cmds);
    elapsed++;
    if (t < 15) d.initialMoves.push(dist(before, e.pos));
    if (!sim.enemies.includes(e)) break;
  }
  const end = combatStock(sim, sim.view()),
    flow = accum.close(end, elapsed),
    r = sim.result();
  assert.deepEqual(
    [flow.enemyHpResidual, flow.enemyCountResidual, flow.allyHpResidual, flow.guildResidual],
    [0, 0, 0, 0],
  );
  assert.equal(r.record.rejected.length, 0);
  const { initialMoves, ...events } = d;
  return {
    seed,
    jobs,
    gap,
    advance,
    kind,
    stats,
    allies,
    elapsed,
    initialMovingTicks: initialMoves.filter((v) => v > 0).length,
    initialDistance: initialMoves.reduce((a, b) => a + b, 0),
    ...events,
    endEnemyHP: sim.enemies.includes(e) ? e.hp : 0,
    effectiveEnemy: flow.flow.allyDamage,
    effectiveAlly: flow.flow.normalRemoved + flow.flow.burstRemoved,
    actualHeal: flow.flow.heal,
    reviveHp: flow.flow.reviveHp,
    kills: r.kills,
    downs: r.record.downs,
    arrivals: r.record.arrivals,
    hash: r.hash,
  };
}
function standoffContracts(core) {
  // Use the real non-flat terrain field, and test the mob at a valid cell.
  const setup = baseline.setups[0].setup;
  const sim = core.newSim({ seed: 42, setup });
  // One explicitly equipped taunt at ordinary original radius, alongside a
  // nearer target. Both arms must retain the actual target preference.
  const tauntSetup = {
    ...setup,
    unlocked: { ...setup.unlocked, abilities: ["taunt"] },
    squad_jobs: ["warrior", "archer"],
    start: [
      { squad: 1, job: "warrior" },
      { squad: 2, job: "archer" },
    ],
    squad_limit: 2,
    abilities: [{ job: "warrior", ability: "taunt" }],
    no_boss: true,
    nest_composition: true,
    enemy_kinds: ["normal", "strong", "ranged"],
    tuning: { ...setup.tuning, terrain_land_count: 0 },
  };
  const t = core.newSim({ seed: 42, setup: tauntSetup });
  const g = t.guild;
  t.advs[0].pos = { ...g };
  t.advs[1].pos = { x: g.x + 90, y: g.y };
  const e = spawn(t, "ranged", 1, { x: g.x + 590, y: g.y });
  t.computeStats();
  t.buildAliveCache();
  const slot = t.advs.length;
  assert(t.st[0].tauntR > 0);
  const picked = t.targetFor(
    e.pos.x,
    e.pos.y,
    Math.max(t.tuning.aggro_range, t.enemyRange[e.kind]),
    0,
    0,
    0,
  );
  const target = t.advs[picked].id;
  t.enemyStepInto(e, slot);
  const taunt = {
    range: t.st[0].tauntR,
    target,
    expected: t.advs[0].id,
    step: [t.movesX[slot] - e.pos.x, t.movesY[slot] - e.pos.y],
  };
  assert.equal(taunt.target, taunt.expected);
  assert.deepEqual(taunt.step, [0, 0]);
  // Ranged escort is in the earlier owned branch, not the candidate.
  const escort = t.enemies[t.addEnemy(names.indexOf("ranged"), 0, { x: g.x + 740, y: g.y })];
  escort.owner = 123;
  escort.home = { ...escort.pos };
  escort.leash = 1000;
  t.enemyStepInto(escort, slot);
  const escortStep = [t.movesX[slot] - escort.pos.x, t.movesY[slot] - escort.pos.y];
  assert.deepEqual(escortStep, [0, 0]);
  // Terrain: place one ordinary ranged at an open, reachable point 650 away.
  const map = sim.terrainView(),
    gg = sim.guild;
  assert(map.walk.length > 0);
  const cell = (p) =>
    Math.floor((p.x - map.origin) / map.cell) +
    map.size * Math.floor((p.y - map.origin) / map.cell);
  const position = [
    { x: gg.x + 650, y: gg.y },
    { x: gg.x - 650, y: gg.y },
    { x: gg.x, y: gg.y + 650 },
    { x: gg.x, y: gg.y - 650 },
  ].find((p) => {
    const i = cell(p);
    return map.route[i] >= 0 || map.direct[i] === 1;
  });
  assert(position);
  const mob = spawn(sim, "ranged", 1, position);
  sim.computeStats();
  sim.buildAliveCache();
  const s = sim.advs.length;
  const beforeRng = rngSnapshot(sim),
    beforePending = JSON.stringify(sim.pending);
  sim.enemyStepInto(mob, s);
  assert.equal(rngSnapshot(sim), beforeRng);
  assert.equal(JSON.stringify(sim.pending), beforePending);
  const terrain = {
    cell: cell(position),
    direct: map.direct[cell(position)],
    walk: map.walk[cell(position)],
    step: [sim.movesX[s] - position.x, sim.movesY[s] - position.y],
    range: sim.enemyRange[mob.kind],
    aggro: sim.tuning.aggro_range,
  };
  return { taunt, escortStep, terrain };
}
function standoffFixed(base, candidate) {
  const rows = [];
  const cases = [];
  for (const seed of [1, 101])
    for (const job of ["warrior", "archer", "bowmaster"])
      for (const advance of [false, true]) cases.push({ seed, jobs: [job], gap: 650, advance });
  for (const advance of [false, true]) cases.push({ seed: 1, jobs: ["archer"], gap: 680, advance });
  for (const jobs of [
    ["archer", "priest"],
    ["warrior", "priest"],
  ])
    for (const advance of [false, true]) cases.push({ seed: 1, jobs, gap: 650, advance });
  for (const args of cases) {
    const a = standoffEncounter(base, args.seed, args.jobs, args.gap, args.advance),
      b = standoffEncounter(candidate, args.seed, args.jobs, args.gap, args.advance);
    assert.deepEqual(a.stats, b.stats);
    assert.deepEqual(a.allies, b.allies);
    rows.push({ base: a, candidate: b });
  }
  const normal = [];
  for (const kind of ["normal", "strong", "fast"])
    for (const advance of [false, true]) {
      const a = standoffEncounter(base, 1, ["archer"], 650, advance, kind),
        b = standoffEncounter(candidate, 1, ["archer"], 650, advance, kind);
      assert.deepEqual(a, b);
      normal.push(a);
    }
  const ca = standoffContracts(base),
    cb = standoffContracts(candidate);
  assert.deepEqual(ca.taunt, cb.taunt);
  assert.deepEqual(ca.escortStep, cb.escortStep);
  assert(ca.terrain.step.some((v) => v !== 0));
  assert.deepEqual(cb.terrain.step, [0, 0]);
  const holds = rows.filter(
    (r) => r.base.jobs.length === 1 && r.base.jobs[0] === "archer" && !r.base.advance,
  );
  const advances = rows.filter(
    (r) => r.base.jobs.length === 1 && r.base.jobs[0] === "archer" && r.base.advance,
  );
  const meaningful =
    holds.every(
      (r) =>
        r.base.initialMovingTicks > 0 &&
        r.candidate.initialMovingTicks === 0 &&
        r.candidate.firstEnemy !== null,
    ) && advances.every((r) => r.candidate.firstAlly !== null && r.candidate.kills > 0);
  return { rows, normal, contracts: { base: ca, candidate: cb }, meaningful };
}
function stanceMeasurementOverlay(raw, project, expectedEarly) {
  const early = earlyOverlay(raw);
  assert.equal(sha(early), expectedEarly, "#516 early5% overlay unchanged before observation");
  let s = project ? standoffOverlay(early) : early;
  const replace = (a, b) => {
    assert.equal(s.split(a).length, 2);
    s = s.replace(a, b);
  };
  replace(
    "this.advDmg[t] = this.advDmg[t] + dmg;",
    `this.advDmg[t] = this.advDmg[t] + dmg; if(e.kind===ENEMY_RANGED&&e.nest!==0)this.eventSink?.(this.tickNum,122,e.id,this.advs[t].id,isqrt(dist2(e.pos,this.advs[t].pos)),dmg);`,
  );
  replace(
    "this.enemyFightInto(e, t, this.enemyRange[e.kind], speed, slot, false)) {\n            return;",
    `this.enemyFightInto(e, t, this.enemyRange[e.kind], speed, slot, false)) {
            if(e.kind===ENEMY_RANGED&&e.nest!==0&&this.tickNum%TICKS_PER_SECOND===0)this.eventSink?.(this.tickNum,123,e.id,Number(this.movesX[slot]===e.pos.x&&this.movesY[slot]===e.pos.y),isqrt(dist2(e.pos,this.advs[t].pos)));
            return;`,
  );
  return s;
}
function stanceObserver(core) {
  const { d, observer } = observeRanged(core, true),
    position = {
      nearHit: 0,
      standoffHit: 0,
      farHit: 0,
      rawNear: 0,
      rawStandoff: 0,
      rawFar: 0,
      acquiredSamples: 0,
      stationarySamples: 0,
      stationaryBeyond600: 0,
      observedSamples: 0,
      nearestAllyBand: { near: 0, standoff: 0, far: 0, noAlive: 0 },
    };
  return {
    d,
    position,
    observer: {
      ...observer,
      event(...args) {
        observer.event(...args);
        const [, kind, , b, c, damage] = args;
        if (kind === 122) {
          const band = c <= 600 ? "Near" : c <= 680 ? "Standoff" : "Far";
          position[band.toLowerCase() + "Hit"]++;
          position["raw" + band] += damage;
        } else if (kind === 123) {
          position.acquiredSamples++;
          if (b) {
            position.stationarySamples++;
            if (c > 600) position.stationaryBeyond600++;
          }
        }
      },
      view(v) {
        observer.view(v);
        if (v.tick % TICKS_PER_SECOND !== 0) return;
        const alive = v.adventurers.filter((a) => !a.downed);
        for (const e of v.enemies)
          if (e.kind === "ranged" && e.owner === undefined) {
            const nearest = alive.length
              ? Math.min(
                  ...alive.map((a) => Math.floor(Math.hypot(e.pos.x - a.pos.x, e.pos.y - a.pos.y))),
                )
              : null;
            const band =
              nearest === null
                ? "noAlive"
                : nearest <= 600
                  ? "near"
                  : nearest <= 680
                    ? "standoff"
                    : "far";
            position.observedSamples++;
            position.nearestAllyBand[band]++;
          }
      },
    },
  };
}
function stanceCompare(control, candidate, prior) {
  const cases = baseline.setups.flatMap((p) =>
    [1, 101].flatMap((seed) => ["defense", "early", "delayed"].map((role) => ({ p, seed, role }))),
  );
  const rows = [];
  for (const [label, probe] of [
    ["control", control],
    ["candidate", candidate],
  ]) {
    for (const { p, seed, role } of cases) {
      const o = stanceObserver(probe.core);
      const r = observeRunFlow(probe.core, runSetup(p.setup), role, seed, true, false, o.observer);
      for (const w of r.windows)
        assert.deepEqual(
          [w.enemyHpResidual, w.enemyCountResidual, w.allyHpResidual, w.guildResidual],
          [0, 0, 0, 0],
        );
      const totals = Object.fromEntries(
        FLOW_COLUMNS.map((k) => [k, r.windows.reduce((n, w) => n + w.flow[k], 0)]),
      );
      const end = r.windows.at(-1).end;
      const projection = {
        ...r.result,
        ...o.d,
        ...totals,
        guildHp: end.guildHp,
        enemyHp: end.enemyHp,
        apexes: o.d.apexes.map((a) => prior.runs.apexCols.map((k) => a[k])),
      };
      if (label === "control") {
        const old = prior.runs.pairs.find(
          (a) => a[0] === p.id && a[1] === role && a[2] === seed,
        )[4];
        assert.deepEqual(
          prior.runs.pairCols.map((k) => projection[k]),
          old,
          "#516 early5% control mismatch " + p.id + "/" + role + "/" + seed,
        );
      }
      assert.equal(
        Object.values(o.position.nearestAllyBand).reduce((a, b) => a + b, 0),
        o.position.observedSamples,
      );
      assert(o.position.nearHit + o.position.standoffHit + o.position.farHit <= o.d.hitCount);
      rows.push({
        prep: p.id,
        role,
        seed,
        label,
        ...r,
        d: o.d,
        position: o.position,
        totals,
        guildHp: end.guildHp,
        enemyHp: end.enemyHp,
      });
    }
  }
  return {
    rows,
    checks: {
      controlExact: 12,
      controlReplays: 12,
      candidateReplays: 12,
      rowsSha256: sha(JSON.stringify(rows)),
    },
  };
}
mkdirSync(dir, { recursive: true });
const tmp = mkdtempSync(join(dir, "overlay-"));
diagnostics: try {
  const mode = process.argv[2];
  assert(["fixed", "compare", "standoff-fixed", "standoff-compare"].includes(mode));
  for (const name of ["base", "early"]) mkdirSync(join(tmp, name));
  const probe = await makeFlowProbe(join(tmp, "base"));
  const early = await makeFlowProbe(join(tmp, "early"), earlyOverlay);
  assert.equal(probe.raw, baseline.compiled.raw);
  assert.equal(probe.overlay, baseline.compiled.overlay);
  if (["standoff-fixed", "standoff-compare"].includes(mode)) {
    const candidate = await makeFlowProbe(join(tmp, "standoff"), standoffOverlay);
    const fixture = standoffFixed(probe.core, candidate.core);
    const out = {
      source,
      compiled: { raw: probe.raw, base: probe.overlay, candidate: candidate.overlay },
      fixture,
      rowsSha256: sha(JSON.stringify(fixture)),
    };
    mkdirSync(".cache/534", { recursive: true });
    writeFileSync(".cache/534/fixed.json", JSON.stringify(out) + "\n");
    if (mode === "standoff-compare") {
      assert(fixture.meaningful);
      const prior = JSON.parse(
        readFileSync("packages/batch/records/measure-ranged-exposure.json", "utf8"),
      );
      assert.equal(prior.source.commit, "0e2d89c32c00613c4441e0c89331b5c034195a87");
      assert.equal(prior.compiled.raw, probe.raw);
      assert.equal(prior.compiled.early, early.overlay);
      const control = await makeFlowProbe(join(tmp, "control"), (s) =>
        stanceMeasurementOverlay(s, false, prior.compiled.early),
      );
      const projected = await makeFlowProbe(join(tmp, "projection"), (s) =>
        stanceMeasurementOverlay(s, true, prior.compiled.early),
      );
      const results = stanceCompare(control, projected, prior);
      const record = {
        ...out,
        compiled: {
          ...out.compiled,
          early: prior.compiled.early,
          control: control.overlay,
          projected: projected.overlay,
        },
        priorSource: prior.source.commit,
        priorRows: prior.runs.rows_sha256,
        results,
      };
      writeFileSync(".cache/534/compare.json", JSON.stringify(record) + "\n");
      console.log(
        JSON.stringify(
          results.rows.map((r) => [
            r.prep,
            r.role,
            r.seed,
            r.label,
            r.result,
            r.d.hitCount,
            r.d.rawHit,
            r.position,
            r.totals.allyDamage,
            r.totals.heal,
            r.totals.contacts,
          ]),
        ),
      );
    }
    console.log(
      JSON.stringify({
        meaningful: fixture.meaningful,
        contracts: fixture.contracts,
        rows: fixture.rows.map((r) => [
          r.base.seed,
          r.base.jobs,
          r.base.gap,
          r.base.advance,
          r.base.initialMovingTicks,
          r.candidate.initialMovingTicks,
          r.base.enemyHits,
          r.candidate.enemyHits,
          r.base.allyHits,
          r.candidate.allyHits,
          r.base.kills,
          r.candidate.kills,
          r.base.actualHeal,
          r.candidate.actualHeal,
          r.base.effectiveEnemy,
          r.candidate.effectiveEnemy,
          r.base.downs,
          r.candidate.downs,
        ]),
      }),
    );
    break diagnostics;
  }
  const rows = [],
    support = [],
    tech = [];
  for (const seed of [1, 101])
    for (const jobs of pairs)
      for (const job of jobs)
        for (const { depth, stage } of fixedStages)
          for (const kind of types)
            for (const advance of [false, true])
              rows.push(encounter(probe.core, seed, [job], depth, stage, kind, advance));
  for (const seed of [1, 101])
    for (const jobs of [
      ["warrior", "priest"],
      ["paladin", "saint"],
    ])
      for (const kind of types)
        for (const advance of [false, true])
          support.push(encounter(probe.core, seed, jobs, 7, 10, kind, advance));
  for (const job of pairs[1])
    for (const gap of [200, 650]) tech.push(techFixed(probe.core, job, gap));
  // The only enemy row difference in this local fixture is actual attack range.
  for (const row of rows.filter((r) => r.kind === "strong")) {
    const other = rows.find(
      (r) =>
        r.kind === "ranged" &&
        r.jobs[0] === row.jobs[0] &&
        r.depth === row.depth &&
        r.seed === row.seed &&
        r.advance === row.advance,
    );
    assert.equal(row.stats.hp, other.stats.hp);
    assert.equal(row.stats.attack, other.stats.attack);
    assert.deepEqual(row.initial, other.initial);
    assert.equal(row.stats.range, 200);
    assert.equal(other.stats.range, 680);
  }
  const gate = gateFixed(probe.core, early.core);
  const record = {
    source,
    node: process.version,
    rules: probe.core.RULES_VERSION,
    compiled: { raw: probe.raw, overlay: probe.overlay, early: early.overlay },
    reproduction: {
      host: sourceInfo.hostCommand,
      commands: [
        "npm ci --engine-strict=false",
        "npx --no-install tsc -b packages/batch",
        "node packages/batch/experiments/ranged-exposure.mjs " + mode,
      ],
    },
    fixedStages,
    gate,
    rows,
    support,
    tech,
    rows_sha256: sha(JSON.stringify({ rows, support, tech })),
    limitations: [
      "Fixed only. #416 flat arena, no waves/Hikui and depth manually set; post450/origin1100 gap650 chosen before observing to respect current range percent400. Same enemy count1/actual scaled HP/attack, actual jobs, two members; stage approximate from #502 1/3/5min defender nominal values, not exact real-run matching.",
      "Observe actual HP ledger, first strike, advance vs hold. Support replaces one attacker by healer in another squad, not a pure one-job replacement proof. Gold technique fixed depth7/gap200 or650 only. No actual wave gate comparison, no human play, no formal adoption.",
    ],
  };
  if (mode === "compare") {
    const runs = compare(probe, early);
    writeFileSync(dir + "/compare.json", JSON.stringify({ fixed: record, runs }) + "\n");
    console.log(
      JSON.stringify({
        runs: runs.runs,
        rows_sha256: runs.rows_sha256,
        fixed_sha256: record.rows_sha256,
        gate,
      }),
    );
  } else {
    writeFileSync(dir + "/fixed.json", JSON.stringify(record) + "\n");
    console.log(
      JSON.stringify({
        rows: rows.length,
        support: support.length,
        tech,
        sha: record.rows_sha256,
        results: rows.map((r) => [
          r.seed,
          r.jobs[0],
          r.depth,
          r.kind,
          r.advance,
          r.effectiveEnemy,
          r.actualHeal,
          r.kills,
          r.arrivals,
          r.elapsed,
          r.downs,
        ]),
      }),
    );
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
