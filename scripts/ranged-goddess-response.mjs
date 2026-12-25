// #560: measure only the existing shared profiles after a genuine #552
// stand-off exposure. No new bot, simulation changes or hidden bot inputs.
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
const outDir = ".cache/560";
mkdirSync(outDir, { recursive: true });
const source = measurementSource({
  inputPaths: [
    ...SIMULATION_INPUT_PATHS,
    ...SESSION_PRESET_INPUT_PATHS,
    "packages/session/src",
    "packages/batch/experiments/measurement-source.mjs",
    "packages/batch/records/measure-ranged-standoff.json",
    "scripts/ranged-goddess-response.mjs",
  ],
  manifest: outDir + "/source-objects.txt",
}).sourceObjects();
const prior = JSON.parse(
  readFileSync("packages/batch/records/measure-ranged-standoff.json", "utf8"),
);
const setup = resolveSetupPreset("ranged_standoff_trial");
const seeds = [1, 101];
const modes = ["shared_basic", "shared_tactical"];
const guardBotSeed = "5130554675137377117"; // exactly #552 fixed prefix
const adjutantSeeds = setup.squad_jobs.map((_, i) => deriveAdjutantSeed(setup, i + 1));
const windowTicks = 60 * TICKS_PER_SECOND;
const guildRadius = 1500; // reactive.ts THREAT_RADIUS
const holdingRadius = 300; // goddess.ts HOLD_RADIUS
const rangedKind = defaultContent().enemies.findIndex((e) => e.name === "ranged");
assert(rangedKind >= 0);
const sha = (x) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const samePos = (a, b) => a.pos.x === b.pos.x && a.pos.y === b.pos.y;
const alive = (v) => v.adventurers.filter((a) => !a.downed);
const guarding = (v, a) =>
  within(a.pos, v.guild, guildRadius) && within(v.squads[a.squad - 1].point, v.guild, guildRadius);
const holding = (v, a) =>
  guarding(v, a) && within(v.squads[a.squad - 1].point, v.guild, holdingRadius);
const add = (map, key, n = 1) => (map[key] = (map[key] ?? 0) + n);

function guardView(v, affectedSeat) {
  const live = alive(v);
  const holder = live.filter((a) => holding(v, a));
  return {
    seats: new Set(holder.map((a) => a.squad)).size,
    otherSeats: new Set(holder.filter((a) => a.squad !== affectedSeat).map((a) => a.squad)).size,
    near: live.filter((a) => guarding(v, a)).length,
    live: live.length,
    hp: live.reduce((n, a) => n + a.hp, 0),
    guild: v.guild_durability,
    apexLoss: v.guild_damage.apex_loss,
    intrusionLoss: v.guild_damage.intrusion_loss,
    apexPressure: v.guild_damage.apex_pressure_per_second,
  };
}

// Frozen definition of the first qualifying observed exposure, before we
// compare any policy. EV_ENEMY_HIT proves an actual hit; the position and
// allied range checks use only the public pre/post Views. A sample of constant
// position cannot prove the internal targeting decision. No 600/680 assumption.
function firstExposure(before, step, rangedIds) {
  const after = step.view;
  if (step.over) return undefined;
  const live = alive(after);
  if (live.length === 0 || !live.every((a) => guarding(after, a))) return undefined;
  for (const ev of step.events) {
    if (ev.kind !== EV_ENEMY_HIT || ev.v3 <= 0 || !rangedIds.has(ev.v1)) continue;
    const a = before.enemies.find((e) => e.id === ev.v1);
    const b = after.enemies.find((e) => e.id === ev.v1);
    const victimBefore = before.adventurers.find((v) => v.id === ev.v2);
    const victim = after.adventurers.find((v) => v.id === ev.v2);
    if (
      a === undefined ||
      b === undefined ||
      b.kind !== "ranged" ||
      (b.owner ?? 0) !== 0 ||
      !samePos(a, b) ||
      !within(b.pos, after.guild, guildRadius) ||
      victimBefore === undefined ||
      victim === undefined ||
      victimBefore.downed ||
      victim.downed ||
      victim.hp >= victimBefore.hp ||
      !live.every((x) => !within(x.pos, b.pos, x.range)) ||
      !live.some((x) => x.squad !== victim.squad && holding(after, x))
    )
      continue;
    return {
      tick: after.tick,
      eventTick: ev.tick,
      enemy: b.id,
      enemyPos: { ...b.pos },
      enemyHp: b.hp,
      victim: victim.id,
      seat: victim.squad,
      victimHpBefore: victimBefore.hp,
      victimHpAfter: victim.hp,
      rawDamage: ev.v3,
      guard: live.map((x) => ({
        id: x.id,
        squad: x.squad,
        job: x.job,
        pos: { ...x.pos },
        range: x.range,
        hp: x.hp,
      })),
      viewSha: sha(after),
    };
  }
  return undefined;
}

function beginWindow(v, anchor) {
  const initial = guardView(v, anchor.seat);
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
  };
}

function observeWindow(w, before, step, rangedIds, anchor) {
  const after = step.view;
  w.observedTicks++;
  w.lastCommandTickExclusive = before.tick + 1;
  const summary = guardView(after, anchor.seat);
  w.final = summary;
  w.minHoldingSeats = Math.min(w.minHoldingSeats, summary.seats);
  w.minOtherHoldingSeats = Math.min(w.minOtherHoldingSeats, summary.otherSeats);
  w.minNearGuard = Math.min(w.minNearGuard, summary.near);
  w.minLive = Math.min(w.minLive, summary.live);
  w.maxApexPressure = Math.max(w.maxApexPressure, summary.apexPressure);
  for (const e of step.events) {
    if (e.kind === EV_SPAWN && e.v2 >> 8 === rangedKind) w.rangedSpawns++;
    if (e.kind === EV_ENEMY_HIT) {
      if (rangedIds.has(e.v1)) {
        w.rangedHits++;
        w.rangedRawDamage += e.v3;
        if (e.v1 === anchor.enemy) {
          w.anchorHits++;
          w.anchorRawDamage += e.v3;
        }
      } else {
        w.otherHits++;
        w.otherRawDamage += e.v3;
      }
    } else if (e.kind === EV_ADV_HIT && rangedIds.has(e.v2)) {
      w.allyHitsToRanged++;
      if (e.v2 === anchor.enemy && w.firstAnchorHit === null) w.firstAnchorHit = e.tick;
    } else if (e.kind === EV_KILL && rangedIds.has(e.v1)) {
      w.rangedKills++;
      if (e.v1 === anchor.enemy) w.anchorKilled = e.tick;
    } else if (e.kind === EV_DOWN) {
      w.downs++;
    }
  }
  // Net per-tick changes among adventurers present in both snapshots; this
  // includes simultaneous healing, growth and other hits, not ranged-attributed
  // effective damage. Raw event damage is separately counted above.
  const previous = new Map(before.adventurers.map((a) => [a.id, a.hp]));
  for (const a of after.adventurers) {
    const oldHp = previous.get(a.id);
    if (oldHp === undefined) continue;
    w.netHpLoss += Math.max(0, oldHp - a.hp);
    w.netHpGain += Math.max(0, a.hp - oldHp);
  }
  const target = after.enemies.find((e) => e.id === anchor.enemy);
  if (target !== undefined) {
    if (
      w.firstAnchorInRange === null &&
      alive(after).some((a) => within(a.pos, target.pos, a.range))
    )
      w.firstAnchorInRange = after.tick;
  } else if (w.anchorKilled === null && w.anchorGoneWithoutKill === null) {
    w.anchorGoneWithoutKill = after.tick;
  }
  for (const t of step.goddessDecisions ?? [])
    add(w.traces, [t.phase, t.purpose, t.outcome].join("/"));
  for (const r of step.rejections) add(w.rejections, r.reason);
}

function commandsInWindow(replay, result, w) {
  const refused = new Set(result.record.rejected.map((r) => r.tick + ":" + r.index));
  const submitted = {},
    accepted = {},
    rejected = {},
    byFixedMinute = {},
    positional = [];
  let atTick = -1,
    index = 0;
  for (const [i, c] of replay.commands.entries()) {
    index = c.tick === atTick ? index + 1 : 0;
    atTick = c.tick;
    if (c.tick < w.start || c.tick >= w.lastCommandTickExclusive) continue;
    const key = replay.command_sources[i] + "/" + c.type;
    add(submitted, key);
    add(byFixedMinute, Math.trunc(c.tick / windowTicks) + "/" + replay.command_sources[i]);
    const failed = refused.has(c.tick + ":" + index);
    add(failed ? rejected : accepted, key);
    if (c.type === "move" || c.type === "run")
      positional.push({
        tick: c.tick,
        squad: c.squad,
        type: c.type,
        point: c.point,
        rejected: failed,
      });
  }
  return { submitted, accepted, rejected, byFixedMinute, positional };
}

function run(seed, mode, expectedAnchor) {
  const session = new Session({ seed, setup, playMode: "debug", traceGoddessDecisions: true });
  const guard = createRunBot("gather_mix", setup, guardBotSeed);
  guard.useTerrain?.(session.terrainView());
  const rangedIds = new Set();
  let view = session.view(),
    anchor,
    window,
    allHits = 0;
  while (!session.over()) {
    if (mode === "guard" || anchor === undefined)
      for (const c of guard.act(view)) assert.equal(session.enqueue(c, "agent").queued, true);
    const step = session.stepOnce();
    for (const ev of step.events) {
      if (ev.kind === EV_SPAWN && ev.v2 >> 8 === rangedKind) rangedIds.add(ev.v1);
      if (ev.kind === EV_ENEMY_HIT && rangedIds.has(ev.v1)) allHits++;
    }
    if (anchor === undefined) {
      const found = firstExposure(view, step, rangedIds);
      if (found !== undefined) {
        anchor = { ...found, prefixCommandsSha: sha(session.replay().commands) };
        if (expectedAnchor !== undefined) assert.deepEqual(anchor, expectedAnchor);
        window = beginWindow(step.view, anchor);
        if (mode !== "guard") {
          const adjutants = debugGoddessTrialAdjutants(mode, setup.squad_jobs.length);
          for (let q = 1; q <= setup.squad_jobs.length; q++)
            session.setSquadAdjutant(q, adjutants[q]);
        }
      }
    } else if (window.observedTicks < windowTicks) {
      observeWindow(window, view, step, rangedIds, anchor);
    }
    view = step.view;
  }
  if (expectedAnchor !== undefined) assert.deepEqual(anchor, expectedAnchor);
  const result = session.result(),
    replay = session.replay();
  assert.deepEqual(replaySession(replay), { result, replay });
  if (mode === "guard") {
    const measured = prior.guard.find((r) => r.prep === "bronze-stage4" && r.seed === seed);
    assert(measured);
    // Exact #552 candidate guard path and historical outcomes.
    assert.deepEqual(
      [rangedIds.size, allHits, result.record.downs, result.score, result.end_tick],
      [
        measured.spawned[1],
        measured.hit[1],
        measured.downs[1],
        measured.score[1],
        measured.endTicks[1],
      ],
    );
  } else {
    assert.deepEqual(
      replay.adjutant_log.map((entry) => [entry.tick, entry.squad, entry.enabled, entry.bot_seed]),
      adjutantSeeds.map((botSeed, i) => [anchor.tick, i + 1, true, botSeed]),
    );
    const perMinute = {};
    for (const [i, c] of replay.commands.entries()) {
      if (replay.command_sources[i] === "adjutant")
        add(perMinute, Math.trunc(c.tick / windowTicks));
    }
    assert(
      Object.values(perMinute).every((n) => n <= 6),
      "shared fixed-minute cap exceeded",
    );
  }
  return {
    seed,
    mode,
    anchor: anchor ?? null,
    window:
      window === undefined
        ? null
        : {
            ...window,
            guildApexLoss: window.final.apexLoss - window.initial.apexLoss,
            guildIntrusionLoss: window.final.intrusionLoss - window.initial.intrusionLoss,
            commands: commandsInWindow(replay, result, window),
          },
    fullReplay: {
      rules: replay.rules_version,
      endTick: result.end_tick,
      resultSha: sha(result),
      replaySha: sha(replay),
      resultHash: result.hash,
      replayExact: true,
    },
  };
}

const rows = [];
for (const seed of seeds) {
  const guard = run(seed, "guard");
  rows.push(guard);
  // No anchor means no exposed case, not evidence that bots failed. Never
  // add seeds, change gate/conditions, or substitute a synthetic encounter.
  if (guard.anchor === null) continue;
  for (const mode of modes) rows.push(run(seed, mode, guard.anchor));
}
const measurement = {
  source: { ...source, rules: RULES_VERSION, runtime: process.version },
  setup,
  seeds,
  guardBotSeed,
  adjutantSeeds,
  windowTicks,
  rows,
  rowsSha256: sha(rows),
};
writeFileSync(outDir + "/observation.json", JSON.stringify(measurement) + "\n");
console.log(JSON.stringify({ rows: rows.length, rowsSha256: measurement.rowsSha256 }));
