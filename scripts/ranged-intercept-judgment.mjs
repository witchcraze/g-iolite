// #569: explicit debug judgment comparison at the two already observed #560
// live exposures. No new seeds, setup changes, additional Move or searches.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import console from "node:console";
import { createRunBot } from "@g-iolite/bots";
import {
  defaultContent,
  EV_ADV_HIT,
  EV_DOWN,
  EV_ENEMY_HIT,
  EV_KILL,
  EV_SPAWN,
  RULES_VERSION,
  TICKS_PER_SECOND,
  within,
} from "@g-iolite/core";
import {
  Session,
  debugGoddessTrialAdjutants,
  deriveAdjutantSeed,
  replaySession,
  resolveSetupPreset,
} from "@g-iolite/session";
import {
  measurementSource,
  SIMULATION_INPUT_PATHS,
  SESSION_PRESET_INPUT_PATHS,
} from "../packages/batch/experiments/measurement-source.mjs";
assert.equal(process.argv.length, 2);
assert.equal(RULES_VERSION, 33);
const outDir = ".cache/569";
mkdirSync(outDir, { recursive: true });
const priorPath = "packages/batch/records/measure-ranged-goddess-response.json";
const fixedPath = "packages/batch/records/measure-ranged-local-response.json";
const source = measurementSource({
  inputPaths: [
    ...SIMULATION_INPUT_PATHS,
    ...SESSION_PRESET_INPUT_PATHS,
    "packages/session/src",
    "packages/batch/experiments/measurement-source.mjs",
    priorPath,
    fixedPath,
    "scripts/ranged-intercept-judgment.mjs",
  ],
  manifest: outDir + "/source-objects.txt",
}).sourceObjects();
const prior = JSON.parse(readFileSync(priorPath, "utf8"));
const setup = resolveSetupPreset("ranged_standoff_trial");
assert.deepEqual(setup, prior.shared_setup);
assert.equal(setup.cancelled_wave_payout_trial, undefined);
const seeds = [1, 101];
const modes = ["shared_tactical", "shared_local_intercept"];
const guardBotSeed = "5130554675137377117";
const adjutantSeeds = setup.squad_jobs.map((_, i) => deriveAdjutantSeed(setup, i + 1));
const windowTicks = 60 * TICKS_PER_SECOND;
const rangedKind = defaultContent().enemies.findIndex((e) => e.name === "ranged");
assert(rangedKind >= 0);
const sha = (x) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const same = (a, b) => a.x === b.x && a.y === b.y;
const live = (v) => v.adventurers.filter((a) => !a.downed);
const guarding = (v, a) =>
  within(a.pos, v.guild, 1500) && within(v.squads[a.squad - 1].point, v.guild, 1500);
const holding = (v, a) => guarding(v, a) && within(v.squads[a.squad - 1].point, v.guild, 300);
const add = (o, k, n = 1) => (o[k] = (o[k] ?? 0) + n);
function summary(v, excluded) {
  const a = live(v),
    h = a.filter((x) => holding(v, x));
  return {
    seats: new Set(h.map((x) => x.squad)).size,
    otherSeats: new Set(h.filter((x) => x.squad !== excluded).map((x) => x.squad)).size,
    near: a.filter((x) => guarding(v, x)).length,
    live: a.length,
    hp: a.reduce((n, x) => n + x.hp, 0),
    guild: v.guild_durability,
    apexLoss: v.guild_damage.apex_loss,
    intrusionLoss: v.guild_damage.intrusion_loss,
    apexPressure: v.guild_damage.apex_pressure_per_second,
  };
}
function finance(session) {
  const r = session.result(),
    rec = r.record;
  return {
    tpTimeCenti: rec.loot_time_centi,
    tpKillsCenti: rec.loot_kills_centi,
    tpNestsCenti: rec.loot_nests_centi ?? 0,
    tpSpentCenti: rec.loot_spent.reduce((n, x) => n + x.loot_centi, 0),
    depth: r.depth,
    kills: r.kills,
    nests: r.nests_destroyed,
    apex: r.apex_kills,
    score: r.score,
  };
}
function checkAnchor(before, step, ids, a, session) {
  const after = step.view,
    spawned = after.enemies.find((e) => e.id === a.enemy);
  const old = before.enemies.find((e) => e.id === a.enemy);
  assert.equal(after.tick, a.tick);
  assert.equal(sha(after), a.viewSha);
  assert.equal(sha(session.replay().commands), a.prefixCommandsSha);
  assert(
    spawned && old && ids.has(a.enemy) && spawned.kind === "ranged" && (spawned.owner ?? 0) === 0,
  );
  assert(same(old.pos, spawned.pos) && same(spawned.pos, a.enemyPos));
  assert.equal(spawned.hp, a.enemyHp);
  assert(
    step.events.some(
      (e) =>
        e.kind === EV_ENEMY_HIT &&
        e.v1 === a.enemy &&
        e.v2 === a.victim &&
        e.v3 === a.rawDamage &&
        e.tick === a.eventTick,
    ),
  );
  assert.equal(before.adventurers.find((x) => x.id === a.victim).hp, a.victimHpBefore);
  assert.equal(after.adventurers.find((x) => x.id === a.victim).hp, a.victimHpAfter);
  assert(live(after).every((x) => guarding(after, x) && !within(x.pos, spawned.pos, x.range)));
  assert(live(after).some((x) => x.squad !== a.seat && holding(after, x)));
}
function startWindow(v, a, session) {
  const initial = summary(v, a.seat);
  return {
    start: v.tick,
    observedTicks: 0,
    lastCommandTickExclusive: v.tick,
    initial,
    final: initial,
    minHoldingSeats: initial.seats,
    minOtherHoldingSeats: initial.otherSeats,
    minNearGuard: initial.near,
    minLive: initial.live,
    maxApexPressure: initial.apexPressure,
    rangedSpawns: 0,
    rangedHits: 0,
    rangedRawDamage: 0,
    anchorHits: 0,
    anchorRawDamage: 0,
    otherHits: 0,
    otherRawDamage: 0,
    netHpLoss: 0,
    netHpGain: 0,
    downs: 0,
    rangedKills: 0,
    allyHitsToRanged: 0,
    firstAnchorInRange: null,
    firstAnchorHit: null,
    anchorKilled: null,
    anchorGoneWithoutKill: null,
    traces: {},
    rejections: {},
    localCommands: [],
    episodes: [],
    financeStart: finance(session),
    financeEnd: null,
  };
}
function observedOrder(v, c) {
  const q = v.squads[c.squad - 1];
  return q.order === c.type && same(q.point, c.point);
}
function observeLocal(w, before, step) {
  const v = step.view;
  for (const d of step.goddessDecisions ?? []) {
    if (!d.command || !(d.purpose === "local_intercept" || d.purpose.startsWith("local_return_")))
      continue;
    const c = d.command;
    const row = {
      tick: d.tick,
      seat: d.seat,
      enemy: d.target?.enemy,
      purpose: d.purpose,
      decisionTick: d.decidedTick,
      point: c.point,
      outcome: d.outcome,
      index: d.index ?? null,
      rejection: d.rejection ?? null,
      orderReceipt: observedOrder(v, c),
    };
    w.localCommands.push(row);
    if (d.purpose === "local_intercept" && d.outcome === "accepted" && row.orderReceipt) {
      const e = before.enemies.find((x) => x.id === row.enemy);
      assert(e);
      assert.equal(c.type, "move");
      assert(
        within(c.point, before.guild, 299) &&
          live(before).some((a) => a.squad === d.seat && within(c.point, e.pos, a.range)),
      );
      assert(!w.episodes.some((x) => x.enemy === e.id), "repeated attempt");
      w.episodes.push({
        enemy: e.id,
        enemyPos: { ...e.pos },
        seat: d.seat,
        departTick: d.tick,
        departDecisionTick: d.decidedTick,
        point: c.point,
        otherHoldingMin: summary(before, d.seat).otherSeats,
        firstRange: null,
        firstHit: null,
        killed: null,
        firstPublicReturnCondition: null,
        returnCommand: null,
        allLivingHomeTick: null,
      });
    } else if (d.purpose.startsWith("local_return_")) {
      const ep = w.episodes.find(
        (x) => x.enemy === row.enemy && x.seat === row.seat && x.returnCommand === null,
      );
      if (ep !== undefined) ep.returnCommand = row;
    }
  }
  for (const ep of w.episodes) {
    if (ep.allLivingHomeTick !== null) continue;
    const target = v.enemies.find((e) => e.id === ep.enemy),
      own = live(v).filter((a) => a.squad === ep.seat);
    const others = summary(v, ep.seat).otherSeats;
    ep.otherHoldingMin = Math.min(ep.otherHoldingMin, others);
    if (
      ep.firstRange === null &&
      target !== undefined &&
      own.some((a) => within(a.pos, target.pos, a.range))
    )
      ep.firstRange = v.tick;
    for (const e of step.events) {
      if (e.kind === EV_ADV_HIT && e.v2 === ep.enemy && ep.firstHit === null)
        ep.firstHit = {
          tick: e.tick,
          attacker: e.v1,
          seat: before.adventurers.find((a) => a.id === e.v1)?.squad ?? null,
        };
      if (e.kind === EV_KILL && e.v1 === ep.enemy) ep.killed = e.tick;
    }
    if (ep.firstPublicReturnCondition === null) {
      const reason =
        target === undefined
          ? "gone"
          : !same(target.pos, ep.enemyPos)
            ? "moved"
            : others === 0 || own.length === 0
              ? "guard"
              : v.tick >= ep.departTick + 10 * TICKS_PER_SECOND
                ? "time"
                : undefined;
      if (reason !== undefined) ep.firstPublicReturnCondition = { tick: v.tick, reason };
    }
    if (
      ep.returnCommand?.outcome === "accepted" &&
      ep.returnCommand.orderReceipt &&
      own.length > 0 &&
      own.every((a) => same(a.pos, v.guild))
    )
      ep.allLivingHomeTick = v.tick;
  }
}
function observe(w, before, step, ids, a) {
  const v = step.view;
  w.observedTicks++;
  w.lastCommandTickExclusive = before.tick + 1;
  w.final = summary(v, a.seat);
  w.minHoldingSeats = Math.min(w.minHoldingSeats, w.final.seats);
  w.minOtherHoldingSeats = Math.min(w.minOtherHoldingSeats, w.final.otherSeats);
  w.minNearGuard = Math.min(w.minNearGuard, w.final.near);
  w.minLive = Math.min(w.minLive, w.final.live);
  w.maxApexPressure = Math.max(w.maxApexPressure, w.final.apexPressure);
  for (const e of step.events) {
    if (e.kind === EV_SPAWN && e.v2 >> 8 === rangedKind) w.rangedSpawns++;
    if (e.kind === EV_ENEMY_HIT) {
      if (ids.has(e.v1)) {
        w.rangedHits++;
        w.rangedRawDamage += e.v3;
        if (e.v1 === a.enemy) {
          w.anchorHits++;
          w.anchorRawDamage += e.v3;
        }
      } else {
        w.otherHits++;
        w.otherRawDamage += e.v3;
      }
    } else if (e.kind === EV_ADV_HIT && ids.has(e.v2)) {
      w.allyHitsToRanged++;
      if (e.v2 === a.enemy && w.firstAnchorHit === null) w.firstAnchorHit = e.tick;
    } else if (e.kind === EV_KILL && ids.has(e.v1)) {
      w.rangedKills++;
      if (e.v1 === a.enemy) w.anchorKilled = e.tick;
    } else if (e.kind === EV_DOWN) w.downs++;
  }
  const hp = new Map(before.adventurers.map((x) => [x.id, x.hp]));
  for (const x of v.adventurers) {
    const old = hp.get(x.id);
    if (old === undefined) continue;
    w.netHpLoss += Math.max(0, old - x.hp);
    w.netHpGain += Math.max(0, x.hp - old);
  }
  const target = v.enemies.find((e) => e.id === a.enemy);
  if (target !== undefined) {
    if (w.firstAnchorInRange === null && live(v).some((x) => within(x.pos, target.pos, x.range)))
      w.firstAnchorInRange = v.tick;
  } else if (w.anchorKilled === null && w.anchorGoneWithoutKill === null)
    w.anchorGoneWithoutKill = v.tick;
  for (const d of step.goddessDecisions ?? [])
    add(w.traces, [d.phase, d.purpose, d.outcome].join("/"));
  for (const r of step.rejections) add(w.rejections, r.reason);
  observeLocal(w, before, step);
}
function commandSummary(replay, result, w) {
  const refused = new Set(result.record.rejected.map((r) => r.tick + ":" + r.index));
  const submitted = {},
    accepted = {},
    rejected = {},
    byFixedMinute = {},
    positional = [],
    allMinutes = {};
  let atTick = -1,
    index = 0;
  for (const [i, c] of replay.commands.entries()) {
    index = c.tick === atTick ? index + 1 : 0;
    atTick = c.tick;
    const source = replay.command_sources[i];
    if (source === "adjutant") add(allMinutes, Math.trunc(c.tick / windowTicks));
    if (c.tick < w.start || c.tick >= w.lastCommandTickExclusive) continue;
    const key = source + "/" + c.type,
      failed = refused.has(c.tick + ":" + index);
    add(submitted, key);
    add(failed ? rejected : accepted, key);
    add(byFixedMinute, Math.trunc(c.tick / windowTicks) + "/" + source);
    if (c.type === "move" || c.type === "run")
      positional.push([c.tick, c.squad, c.type, c.point.x, c.point.y, failed]);
  }
  assert(
    Object.values(allMinutes).every((n) => n <= 6),
    "same-ID cap exceeded",
  );
  return { submitted, accepted, rejected, byFixedMinute, positional_rows: positional, allMinutes };
}
function run(seed, mode) {
  const a = prior.anchors[seed];
  assert(a);
  const session = new Session({ seed, setup, playMode: "debug", traceGoddessDecisions: true });
  const guard = createRunBot("gather_mix", setup, guardBotSeed);
  guard.useTerrain?.(session.terrainView());
  const ids = new Set();
  let v = session.view(),
    w;
  while (!session.over()) {
    if (v.tick < a.tick)
      for (const c of guard.act(v)) assert.equal(session.enqueue(c, "agent").queued, true);
    const step = session.stepOnce();
    for (const e of step.events) if (e.kind === EV_SPAWN && e.v2 >> 8 === rangedKind) ids.add(e.v1);
    if (step.view.tick === a.tick) {
      checkAnchor(v, step, ids, a, session);
      w = startWindow(step.view, a, session);
      const configs = debugGoddessTrialAdjutants(mode, setup.squad_jobs.length);
      for (let q = 1; q <= setup.squad_jobs.length; q++) session.setSquadAdjutant(q, configs[q]);
    } else if (w !== undefined && w.observedTicks < windowTicks) {
      observe(w, v, step, ids, a);
      if (w.observedTicks === windowTicks || step.over) w.financeEnd = finance(session);
    }
    v = step.view;
  }
  assert(w && w.financeEnd);
  const result = session.result(),
    replay = session.replay();
  assert.deepEqual(replaySession(replay), { result, replay });
  assert.deepEqual(
    replay.adjutant_log.map((e) => [e.tick, e.squad, e.enabled, e.bot_seed]),
    adjutantSeeds.map((s, i) => [a.tick, i + 1, true, s]),
  );
  w.guildApexLoss = w.final.apexLoss - w.initial.apexLoss;
  w.guildIntrusionLoss = w.final.intrusionLoss - w.initial.intrusionLoss;
  w.commands = commandSummary(replay, result, w);
  if (mode === "shared_tactical") {
    // Historical shared_basic recorded exactly the same observable window as tactical.
    const control = prior.cases
      .find((c) => c.name === "shared_basic")
      .metrics.find((m) => m.seed === seed);
    const old = control.window;
    for (const k of Object.keys(old)) {
      if (k === "commands") continue;
      assert.deepEqual(w[k], old[k], "historical control drift: " + k);
    }
    for (const k of ["submitted", "accepted", "rejected", "byFixedMinute", "positional_rows"])
      assert.deepEqual(w.commands[k], old.commands[k], "historical control command drift: " + k);
  }
  return {
    seed,
    mode,
    anchorRef: String(seed),
    window: w,
    fullReplay: {
      rules: replay.rules_version,
      endTick: result.end_tick,
      score: result.score,
      resultSha: sha(result),
      replaySha: sha(replay),
      resultHash: result.hash,
      replayExact: true,
    },
  };
}
const rows = [];
for (const seed of seeds) for (const mode of modes) rows.push(run(seed, mode));
const measurement = {
  source: { ...source, rules: RULES_VERSION, runtime: process.version },
  setup,
  seeds,
  modes,
  guardBotSeed,
  adjutantSeeds,
  windowTicks,
  anchors: prior.anchors,
  rows,
  rowsSha256: sha(rows),
};
const bytes = JSON.stringify(measurement) + "\n";
writeFileSync(outDir + "/observation.json", bytes);
console.log(
  JSON.stringify({
    rows: rows.length,
    rowsSha256: measurement.rowsSha256,
    observationSha256: createHash("sha256").update(bytes).digest("hex"),
  }),
);
