// #126: existing policies on normal-derived stage4 bronze, only Run -> Move.
// All proposals still come from the unchanged bot's own current public View.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import process from "node:process";
import console from "node:console";
import { createRunBot } from "@g-iolite/bots";
import {
  CommandType,
  EV_COMMAND,
  EV_REJECT,
  EV_ADV_HIT,
  EV_ADV_HIT_NEST,
  EV_ENEMY_HIT,
  EV_DOWN,
  RULES_VERSION,
  TICKS_PER_SECOND,
  within,
  dist2,
  isqrt,
} from "@g-iolite/core";
import { Session, resolveSetupPreset, replaySession } from "@g-iolite/session";
import {
  measurementSource,
  SIMULATION_INPUT_PATHS,
  SESSION_PRESET_INPUT_PATHS,
} from "../packages/batch/experiments/measurement-source.mjs";
assert.equal(process.argv.length, 2);
assert.equal(RULES_VERSION, 33);
const outDir = ".cache/126";
mkdirSync(outDir, { recursive: true });
const source = measurementSource({
  inputPaths: [
    ...SIMULATION_INPUT_PATHS,
    ...SESSION_PRESET_INPUT_PATHS,
    "packages/session/src",
    "packages/batch/experiments/measurement-source.mjs",
    "scripts/run-move-observation.mjs",
  ],
  manifest: outDir + "/source-objects.txt",
}).sourceObjects();
const setup = resolveSetupPreset("stage4_bronze");
assert.deepEqual(setup.squad_jobs, ["warrior", "archer", "mage", "priest"]);
assert.equal(setup.abilities.length, 0);
assert.equal(setup.cancelled_wave_payout_trial, undefined);
assert.equal(setup.ranged_standoff_trial, undefined);
const bots = ["reactive", "skilled_human", "gather_mix_goddess"];
const seeds = [1, 101];
const arms = ["existing", "run_to_move"];
const botSeed = 1;
const interval = 60 * TICKS_PER_SECOND;
const sha = (x) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const same = (a, b) => a.x === b.x && a.y === b.y;
const add = (o, k, n = 1) => (o[k] = (o[k] ?? 0) + n);
const live = (v, q) => v.adventurers.filter((a) => !a.downed && a.squad === q);
function totals(session, v, combat, intents) {
  const r = session.result(),
    rec = r.record;
  return {
    tick: v.tick,
    score: r.score,
    depth: r.depth,
    kills: r.kills,
    nests: r.nests_destroyed,
    apex: r.apex_kills,
    arrivals: rec.arrivals,
    commandsAccepted: rec.commands_accepted,
    commandsRejected: rec.rejected.length,
    runIntentsSubmitted: { ...intents.runIntent.submitted },
    runIntentsAccepted: { ...intents.runIntent.accepted },
    fellTick: r.fell_tick,
    won: r.won,
    tpTimeCenti: rec.loot_time_centi,
    tpKillsCenti: rec.loot_kills_centi,
    tpNestsCenti: rec.loot_nests_centi ?? 0,
    tpSpentCenti: rec.loot_spent.reduce((n, x) => n + x.loot_centi, 0),
    viewTp: v.loot,
    guild: v.guild_durability,
    guildApexLoss: v.guild_damage.apex_loss,
    guildIntrusionLoss: v.guild_damage.intrusion_loss,
    live: v.adventurers.filter((a) => !a.downed).length,
    hp: v.adventurers.reduce((n, x) => n + (x.downed ? 0 : x.hp), 0),
    ...combat,
  };
}
function startEpisode(c, actual, before, after) {
  const members = live(before, c.squad);
  const order = after.squads[c.squad - 1];
  assert.equal(order.order, actual.type);
  return {
    tick: c.tick,
    squad: c.squad,
    requestedPoint: { ...c.point },
    point: { ...order.point },
    snapped: !same(c.point, order.point),
    actualType: actual.type,
    purpose: same(c.point, before.guild) ? "home" : "field",
    startAlive: members.length,
    startAllAtPoint: members.length > 0 && members.every((a) => same(a.pos, order.point)),
    firstAnyAt: null,
    firstAllLivingAt: null,
    walked: 0,
    movedMemberTicks: 0,
    stillOutOfPointInEnemyRangeMemberTicks: 0,
    enemyRaw: 0,
    enemyHits: 0,
    allyHits: 0,
    allyNestHits: 0,
    downs: 0,
    closeTick: null,
    closeReason: null,
  };
}
function finishEpisode(ep, tick, reason, episodes) {
  ep.closeTick = tick;
  ep.closeReason = reason;
  episodes.push(ep);
}
function summarizeEpisodes(episodes) {
  const groups = {};
  for (const ep of episodes) {
    const r = (groups[ep.purpose] ??= {
      n: 0,
      startAllAtPoint: 0,
      snapped: 0,
      anyAt: 0,
      allLivingAt: 0,
      sumAnyAtTicks: 0,
      sumAllLivingAtTicks: 0,
      durationTicks: 0,
      walked: 0,
      movedMemberTicks: 0,
      stillOutOfPointInEnemyRangeMemberTicks: 0,
      enemyRaw: 0,
      enemyHits: 0,
      allyHits: 0,
      allyNestHits: 0,
      downs: 0,
      closed: {},
      first: null,
    });
    r.n++;
    r.startAllAtPoint += ep.startAllAtPoint ? 1 : 0;
    r.snapped += ep.snapped ? 1 : 0;
    if (ep.firstAnyAt !== null) {
      r.anyAt++;
      r.sumAnyAtTicks += ep.firstAnyAt - ep.tick;
    }
    if (ep.firstAllLivingAt !== null) {
      r.allLivingAt++;
      r.sumAllLivingAtTicks += ep.firstAllLivingAt - ep.tick;
    }
    r.durationTicks += ep.closeTick - ep.tick;
    for (const k of [
      "walked",
      "movedMemberTicks",
      "stillOutOfPointInEnemyRangeMemberTicks",
      "enemyRaw",
      "enemyHits",
      "allyHits",
      "allyNestHits",
      "downs",
    ])
      r[k] += ep[k];
    add(r.closed, ep.closeReason);
    r.first ??= ep;
  }
  return { groups, episodeRowsSha256: sha(episodes) };
}
function run(bot, seed, arm) {
  const session = new Session({ seed, setup, playMode: "debug" });
  const policy = createRunBot(bot, setup, botSeed);
  policy.useTerrain?.(session.terrainView());
  const active = new Map(),
    episodes = [],
    intentRows = [],
    expectedTape = [];
  const intents = {
    submitted: {},
    accepted: {},
    rejected: {},
    runIntent: { submitted: {}, accepted: {}, rejected: {} },
  };
  const combat = {
    enemyRaw: 0,
    enemyHits: 0,
    allyHits: 0,
    allyNestHits: 0,
    downs: 0,
    netHpLoss: 0,
    netHpGain: 0,
  };
  let v = session.view();
  const checkpoints = [totals(session, v, combat, intents)];
  while (!session.over()) {
    const proposed = policy.act(v);
    const actual = proposed.map((c) => {
      assert.equal(c.tick, v.tick);
      return {
        ...c,
        ...(arm === "run_to_move" && c.type === CommandType.Run ? { type: CommandType.Move } : {}),
      };
    });
    for (const c of actual) {
      const { tick: _tick, ...input } = c;
      void _tick;
      assert.equal(session.enqueue(input, "agent").queued, true);
      expectedTape.push(c);
    }
    const step = session.stepOnce(),
      after = step.view;
    const receipt = new Map();
    for (const e of step.events)
      if (e.kind === EV_COMMAND || e.kind === EV_REJECT) {
        assert(!receipt.has(e.v1));
        receipt.set(e.v1, e.kind === EV_COMMAND);
      }
    assert.equal(receipt.size, actual.length);
    const positional = new Set();
    for (const [i, c] of actual.entries()) {
      const original = proposed[i],
        accepted = receipt.get(i);
      assert.notEqual(accepted, undefined);
      add(intents.submitted, c.type);
      add(accepted ? intents.accepted : intents.rejected, c.type);
      if (original.type === CommandType.Run) {
        const purpose = same(c.point, v.guild) ? "home" : "field";
        add(intents.runIntent.submitted, purpose);
        add(accepted ? intents.runIntent.accepted : intents.runIntent.rejected, purpose);
        intentRows.push([c.tick, c.squad, purpose, c.point, original.type, c.type, accepted]);
      }
      if (accepted && (c.type === CommandType.Move || c.type === CommandType.Run)) {
        assert(
          !positional.has(c.squad),
          "ambiguous multiple accepted positional orders in one seat/tick",
        );
        positional.add(c.squad);
        const old = active.get(c.squad);
        if (old !== undefined) {
          finishEpisode(old, v.tick, "superseded", episodes);
          active.delete(c.squad);
        }
        if (original.type === CommandType.Run)
          active.set(c.squad, startEpisode(original, c, v, after));
      }
    }
    const previous = new Map(v.adventurers.map((a) => [a.id, a]));
    const current = new Map(after.adventurers.map((a) => [a.id, a]));
    for (const a of after.adventurers) {
      const b = previous.get(a.id);
      if (b !== undefined) {
        combat.netHpLoss += Math.max(0, b.hp - a.hp);
        combat.netHpGain += Math.max(0, a.hp - b.hp);
      }
    }
    for (const e of step.events) {
      let key,
        raw = 0,
        adventurer;
      if (e.kind === EV_ENEMY_HIT) {
        key = "enemyHits";
        raw = e.v3;
        adventurer = e.v2;
      } else if (e.kind === EV_ADV_HIT) {
        key = "allyHits";
        adventurer = e.v1;
      } else if (e.kind === EV_ADV_HIT_NEST) {
        key = "allyNestHits";
        adventurer = e.v1;
      } else if (e.kind === EV_DOWN) {
        key = "downs";
        adventurer = e.v1;
      }
      if (key === undefined) continue;
      combat[key]++;
      combat.enemyRaw += raw;
      const a = previous.get(adventurer) ?? current.get(adventurer),
        ep = a === undefined ? undefined : active.get(a.squad);
      if (ep !== undefined) {
        ep[key]++;
        ep.enemyRaw += raw;
      }
    }
    for (const ep of active.values()) {
      const living = live(after, ep.squad);
      if (ep.firstAnyAt === null && living.some((a) => same(a.pos, ep.point)))
        ep.firstAnyAt = after.tick;
      if (
        ep.firstAllLivingAt === null &&
        living.length > 0 &&
        living.every((a) => same(a.pos, ep.point))
      )
        ep.firstAllLivingAt = after.tick;
      for (const a of living) {
        const old = previous.get(a.id);
        if (old === undefined || old.downed) continue;
        if (!same(old.pos, a.pos)) {
          ep.movedMemberTicks++;
          ep.walked += isqrt(dist2(old.pos, a.pos));
        } else if (
          !same(old.pos, ep.point) &&
          v.enemies.some((e) => within(old.pos, e.pos, old.range))
        )
          ep.stillOutOfPointInEnemyRangeMemberTicks++;
      }
    }
    v = after;
    if (v.tick % interval === 0) checkpoints.push(totals(session, v, combat, intents));
  }
  for (const ep of active.values()) finishEpisode(ep, v.tick, "terminal", episodes);
  const result = session.result(),
    replay = session.replay();
  assert.deepEqual(replay.commands, expectedTape);
  assert(replay.command_sources.every((s) => s === "agent"));
  assert.equal(replay.adjutant_log.length, 0);
  assert.equal(combat.downs, result.record.downs);
  assert.equal(
    result.record.commands_accepted,
    Object.values(intents.accepted).reduce((a, b) => a + b, 0),
  );
  assert.deepEqual(replaySession(replay), { result, replay });
  return {
    bot,
    seed,
    arm,
    checkpoints,
    terminal: totals(session, v, combat, intents),
    intents,
    intentRowsSha256: sha(intentRows),
    episodes: summarizeEpisodes(episodes),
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
for (const bot of bots)
  for (const seed of seeds) {
    const pair = arms.map((arm) => run(bot, seed, arm));
    const commonTick = Math.min(...pair.map((r) => r.checkpoints.at(-1).tick));
    const common = pair.map((r) => r.checkpoints.find((c) => c.tick === commonTick));
    assert(common.every(Boolean));
    // One latest shared complete fixed-minute checkpoint and the two complete
    // endpoints, not a full time-series or per-order/event log.
    const cases = pair.map(({ checkpoints: _checkpoints, ...r }) => {
      void _checkpoints;
      return r;
    });
    rows.push({ bot, seed, commonTick, common, cases });
  }
const measurement = {
  source: { ...source, rules: RULES_VERSION, runtime: process.version },
  setup,
  bots,
  seeds,
  arms,
  botSeed,
  interval,
  rows,
  rowsSha256: sha(rows),
};
const bytes = JSON.stringify(measurement) + "\n";
writeFileSync(outDir + "/observation.json", bytes);
console.log(
  JSON.stringify({
    pairs: rows.length,
    rowsSha256: measurement.rowsSha256,
    observationSha256: createHash("sha256").update(bytes).digest("hex"),
  }),
);
