// #566: fixed local Move pair after the actual #560 stand-off exposure.
// No new goddess, adaptive commands, purchases or game-rule changes.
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
import { Session, replaySession, resolveSetupPreset } from "@g-iolite/session";
import {
  measurementSource,
  SIMULATION_INPUT_PATHS,
  SESSION_PRESET_INPUT_PATHS,
} from "../packages/batch/experiments/measurement-source.mjs";

assert.equal(process.argv.length, 2);
assert.equal(RULES_VERSION, 32);
const outDir = ".cache/566";
mkdirSync(outDir, { recursive: true });
const priorPath = "packages/batch/records/measure-ranged-goddess-response.json";
const source = measurementSource({
  inputPaths: [
    ...SIMULATION_INPUT_PATHS,
    ...SESSION_PRESET_INPUT_PATHS,
    "packages/session/src",
    "packages/batch/experiments/measurement-source.mjs",
    priorPath,
    "scripts/ranged-local-response.mjs",
  ],
  manifest: outDir + "/source-objects.txt",
}).sourceObjects();
const prior = JSON.parse(readFileSync(priorPath, "utf8"));
const setup = resolveSetupPreset("ranged_standoff_trial");
assert.deepEqual(setup, prior.shared_setup);
const seeds = [1, 101];
const guardBotSeed = "5130554675137377117";
const windowTicks = 60 * TICKS_PER_SECOND;
const returnTicks = 10 * TICKS_PER_SECOND;
const rangedKind = defaultContent().enemies.findIndex((e) => e.name === "ranged");
assert(rangedKind >= 0);
const sha = (x) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const same = (a, b) => a.x === b.x && a.y === b.y;
const live = (v) => v.adventurers.filter((a) => !a.downed);

// Same integer rounded line toward the observed enemy, first point in the
// longest-range squad's actual attack radius. No safety margin, path search,
// follow-up adjustment, hidden targeting or seed-dependent choice of policy.
function plan(view, anchor) {
  const home = { ...view.guild };
  const others = live(view);
  assert(others.every((a) => same(a.pos, home)));
  assert(view.squads.every((q) => same(q.point, home)));
  const longest = Math.max(...others.map((a) => a.range));
  const chosen = others.filter((a) => a.range === longest);
  assert(chosen.every((a) => a.squad === 2 && a.job === "archer"));
  const seat = 2;
  const enemy = anchor.enemyPos;
  assert(!within(home, enemy, longest));
  const dx = enemy.x - home.x,
    dy = enemy.y - home.y;
  const length = Math.ceil(Math.hypot(dx, dy));
  for (let i = 1; i <= length; i++) {
    const point = {
      x: home.x + Math.round((i * dx) / length),
      y: home.y + Math.round((i * dy) / length),
    };
    if (within(point, enemy, longest)) {
      assert(within(point, home, 299));
      return { seat, home, point, range: longest, segmentStep: i };
    }
  }
  throw Error("no integer point in range");
}

function snapshot(v, seat) {
  const a = live(v);
  const holders = a.filter(
    (x) => within(x.pos, v.guild, 1500) && within(v.squads[x.squad - 1].point, v.guild, 300),
  );
  return {
    holdingSeats: new Set(holders.map((x) => x.squad)).size,
    otherHoldingSeats: new Set(holders.filter((x) => x.squad !== seat).map((x) => x.squad)).size,
    nearGuild: a.filter((x) => within(x.pos, v.guild, 1500)).length,
    live: a.length,
    hp: a.reduce((n, x) => n + x.hp, 0),
    guild: v.guild_durability,
    ...v.guild_damage,
  };
}

function run(seed, mode) {
  const anchor = prior.anchors[seed];
  assert(anchor);
  const session = new Session({ seed, setup, playMode: "debug", traceGoddessDecisions: true });
  const guard = createRunBot("gather_mix", setup, guardBotSeed);
  guard.useTerrain?.(session.terrainView());
  const rangedIds = new Set();
  let v = session.view(),
    p,
    w;
  const commands = [];
  while (!session.over()) {
    assert(session.getAdjutantSquads().every((x) => !x));
    if (v.tick < anchor.tick) {
      for (const c of guard.act(v)) assert.equal(session.enqueue(c, "agent").queued, true);
    } else if (v.tick === anchor.tick || v.tick === anchor.tick + returnTicks) {
      const point = v.tick === anchor.tick && mode === "advance" ? p.point : p.home;
      const cmd = { type: "move", squad: p.seat, point };
      assert.equal(session.enqueue(cmd, "player").queued, true);
      commands.push({ ...cmd, tick: v.tick });
    }
    const step = session.stepOnce(),
      after = step.view;
    for (const e of step.events)
      if (e.kind === EV_SPAWN && e.v2 >> 8 === rangedKind) rangedIds.add(e.v1);
    if (after.tick === anchor.tick) {
      assert.equal(sha(after), anchor.viewSha);
      assert.equal(sha(session.replay().commands), anchor.prefixCommandsSha);
      assert(rangedIds.has(anchor.enemy));
      const e = v.enemies.find((x) => x.id === anchor.enemy);
      const f = after.enemies.find((x) => x.id === anchor.enemy);
      assert(e && f && f.kind === "ranged" && (f.owner ?? 0) === 0);
      assert(same(e.pos, f.pos) && same(f.pos, anchor.enemyPos));
      assert.equal(f.hp, anchor.enemyHp);
      assert(
        step.events.some(
          (e) =>
            e.kind === EV_ENEMY_HIT &&
            e.v1 === anchor.enemy &&
            e.v2 === anchor.victim &&
            e.v3 === anchor.rawDamage &&
            e.tick === anchor.eventTick,
        ),
      );
      assert.equal(v.adventurers.find((a) => a.id === anchor.victim).hp, anchor.victimHpBefore);
      assert.equal(after.adventurers.find((a) => a.id === anchor.victim).hp, anchor.victimHpAfter);
      assert(live(after).every((a) => !within(a.pos, anchor.enemyPos, a.range)));
      p = plan(after, anchor);
      const initial = snapshot(after, p.seat);
      w = {
        ticks: 0,
        initial,
        final: initial,
        minOtherHolding: initial.otherHoldingSeats,
        minHolding: initial.holdingSeats,
        minNear: initial.nearGuild,
        minLive: initial.live,
        rangedHits: 0,
        rangedRaw: 0,
        anchorHits: 0,
        anchorRaw: 0,
        otherHits: 0,
        otherRaw: 0,
        netHpLoss: 0,
        netHpGain: 0,
        downs: 0,
        rangedKills: 0,
        anchorKilled: null,
        firstRange: null,
        firstHit: null,
        anchorGoneWithoutKill: null,
        firstAway: null,
        allHomeAfterReturn: null,
      };
    } else if (w !== undefined && w.ticks < windowTicks) {
      w.ticks++;
      assert(after.squads.every((q, i) => i + 1 === p.seat || same(q.point, p.home)));
      w.final = snapshot(after, p.seat);
      w.minOtherHolding = Math.min(w.minOtherHolding, w.final.otherHoldingSeats);
      w.minHolding = Math.min(w.minHolding, w.final.holdingSeats);
      w.minNear = Math.min(w.minNear, w.final.nearGuild);
      w.minLive = Math.min(w.minLive, w.final.live);
      for (const e of step.events) {
        if (e.kind === EV_ENEMY_HIT) {
          if (rangedIds.has(e.v1)) {
            w.rangedHits++;
            w.rangedRaw += e.v3;
            if (e.v1 === anchor.enemy) {
              w.anchorHits++;
              w.anchorRaw += e.v3;
            }
          } else {
            w.otherHits++;
            w.otherRaw += e.v3;
          }
        } else if (e.kind === EV_ADV_HIT && e.v2 === anchor.enemy && w.firstHit === null) {
          w.firstHit = e.tick;
        } else if (e.kind === EV_KILL && rangedIds.has(e.v1)) {
          w.rangedKills++;
          if (e.v1 === anchor.enemy) w.anchorKilled = e.tick;
        } else if (e.kind === EV_DOWN) w.downs++;
      }
      const previous = new Map(v.adventurers.map((a) => [a.id, a.hp]));
      for (const a of after.adventurers) {
        const hp = previous.get(a.id);
        if (hp !== undefined) {
          w.netHpLoss += Math.max(0, hp - a.hp);
          w.netHpGain += Math.max(0, a.hp - hp);
        }
      }
      const selected = live(after).filter((a) => a.squad === p.seat);
      const target = after.enemies.find((e) => e.id === anchor.enemy);
      if (
        target &&
        w.firstRange === null &&
        selected.some((a) => within(a.pos, target.pos, a.range))
      )
        w.firstRange = after.tick;
      if (!target && w.anchorKilled === null && w.anchorGoneWithoutKill === null)
        w.anchorGoneWithoutKill = after.tick;
      if (w.firstAway === null && selected.some((a) => !same(a.pos, p.home)))
        w.firstAway = after.tick;
      if (
        after.tick > anchor.tick + returnTicks &&
        w.allHomeAfterReturn === null &&
        selected.length > 0 &&
        selected.every((a) => same(a.pos, p.home))
      )
        w.allHomeAfterReturn = after.tick;
    }
    v = after;
  }
  assert(p && w);
  const result = session.result(),
    replay = session.replay();
  assert.deepEqual(replaySession(replay), { result, replay });
  assert.equal(replay.adjutant_log.length, 0);
  const tail = replay.commands.filter((c) => c.tick >= anchor.tick);
  assert.deepEqual(tail, commands);
  assert(tail.length === (result.end_tick > anchor.tick + returnTicks ? 2 : 1));
  const rejections = result.record.rejected.filter((r) => r.tick >= anchor.tick);
  return {
    seed,
    mode,
    anchorRef: String(seed),
    plan: p,
    commands,
    rejections,
    window: {
      ...w,
      guildApexLoss: w.final.apex_loss - w.initial.apex_loss,
      guildIntrusionLoss: w.final.intrusion_loss - w.initial.intrusion_loss,
    },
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
for (const seed of seeds) {
  const home = run(seed, "home"),
    advance = run(seed, "advance");
  assert.deepEqual(home.plan, advance.plan);
  assert.deepEqual(home.window.initial, advance.window.initial);
  rows.push(home, advance);
}
const measurement = {
  source: { ...source, rules: RULES_VERSION, runtime: process.version },
  setup,
  seeds,
  guardBotSeed,
  windowTicks,
  returnTicks,
  anchors: prior.anchors,
  rows,
  rowsSha256: sha(rows),
};
// The complete output is already a compact decision projection; no raw trace
// or second-process extraction is necessary.
const bytes = JSON.stringify(measurement) + "\n";
writeFileSync(outDir + "/observation.json", bytes);
console.log(
  JSON.stringify({
    rows: rows.length,
    rowsSha256: measurement.rowsSha256,
    observationSha256: createHash("sha256").update(bytes).digest("hex"),
  }),
);
