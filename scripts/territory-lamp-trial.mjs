// #582: fixed small comparison of the genuine named debug candidate with its control.
// No value or seed search. Raw attack amounts are not effective HP removed.
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolveSetupPreset, Session, replaySession } from "@g-iolite/session";
import { createRunBot } from "@g-iolite/bots";
import { botSeedStr } from "@g-iolite/batch";
import {
  EV_NEST_DESTROY,
  EV_ADV_HIT,
  EV_ADV_HIT_NEST,
  EV_ENEMY_HIT,
  EV_ULTIMATE_HEAL,
  RULES_VERSION,
  within,
} from "@g-iolite/core";

const roleNames = ["hold_roads", "skilled_human"];
const seeds = [1, 101];
const presetNames = ["stage4_bronze", "territory_lamp_trial"];
const hash = (x) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const control = resolveSetupPreset(presetNames[0]);
assert.deepEqual(resolveSetupPreset(presetNames[1]), { ...control, territory_lamp_trial: true });
const stats = (s) => {
  const r = s.result(),
    v = s.view();
  return {
    tick: v.tick,
    score: r.score,
    depth: r.depth,
    nests: r.nests_destroyed,
    apex: r.apex_kills,
    kills: r.kills,
    downs: r.record.downs,
    arrivals: r.record.arrivals,
    guildHP: v.guild_durability,
    apexLoss: v.guild_damage?.apex_loss,
    intrusionLoss: v.guild_damage?.intrusion_loss,
    loot: v.loot,
    killTPCenti: r.record.loot_kills_centi,
    spentTPCenti: r.record.loot_spent.reduce((a, b) => a + b.loot_centi, 0),
    commands: r.record.commands_accepted,
    rejected: r.record.rejected.length,
  };
};
const run = (preset, role, seed) => {
  const setup = resolveSetupPreset(preset),
    candidate = setup.territory_lamp_trial === true;
  const s = new Session({ seed, setup, playMode: "debug" });
  const botSeed = botSeedStr(1, role),
    bot = createRunBot(role, setup, botSeed);
  bot.useTerrain?.(s.terrainView());
  const sites = [],
    windows = [],
    unitTicks = [0, 0, 0, 0];
  let outgoingEnemy = 0,
    outgoingNest = 0,
    incoming = 0,
    techniqueHeal = 0;
  let rawEnemyHits = 0,
    rawNestHits = 0,
    rawIncomingHits = 0;
  while (!s.over()) {
    const v = s.view();
    if ([600, 1800, 3000].includes(v.tick))
      windows.push({
        ...stats(s),
        unitTicks: [...unitTicks],
        outgoingEnemy,
        outgoingNest,
        incoming,
        techniqueHeal,
      });
    for (const a of v.adventurers) {
      if (a.downed) continue;
      let n = 0;
      for (const lamp of sites) if (within(lamp.pos, a.pos, 1600)) n++;
      unitTicks[Math.min(3, n)]++;
      if (candidate) assert.equal(a.territory_power_halves, Math.min(3, n) + 2);
    }
    for (const c of bot.act(v)) assert(s.enqueue(c, "agent").queued);
    const report = s.stepOnce();
    for (const e of report.events) {
      if (e.kind === EV_NEST_DESTROY) {
        const nest = v.nests.find((n) => n.id === e.v1);
        assert(nest, "prior forecast/current nest is known");
        sites.push({ id: e.v1, pos: nest.pos, tick: e.tick });
      } else if (e.kind === EV_ADV_HIT) {
        outgoingEnemy += e.v3;
        rawEnemyHits++;
      } else if (e.kind === EV_ADV_HIT_NEST) {
        outgoingNest += e.v3;
        rawNestHits++;
      } else if (e.kind === EV_ENEMY_HIT) {
        incoming += e.v3;
        rawIncomingHits++;
      } else if (e.kind === EV_ULTIMATE_HEAL) techniqueHeal += e.v3;
    }
    if (candidate)
      assert.deepEqual(
        report.view.territory_lamps,
        sites.map((l) => ({ id: l.id, pos: l.pos, hp: 400, max_hp: 400, radius: 1600 })),
      );
  }
  const replay = s.replay(),
    result = s.result();
  assert.deepEqual(replaySession(replay).result, result);
  const row = {
    preset,
    role,
    seed,
    botSeed,
    won: result.won,
    ...stats(s),
    endHash: result.hash,
    inputSha: hash(replay.commands),
    unitTicks,
    sites: sites.length,
    windows,
    outgoingEnemy,
    outgoingNest,
    incoming,
    techniqueHeal,
    rawEnemyHits,
    rawNestHits,
    rawIncomingHits,
  };
  console.log(
    JSON.stringify({
      preset,
      role,
      seed,
      score: row.score,
      nests: row.nests,
      tick: row.tick,
      unitTicks,
    }),
  );
  return row;
};
const rows = [];
for (const role of roleNames)
  for (const seed of seeds) for (const preset of presetNames) rows.push(run(preset, role, seed));
const record = {
  rules_version: RULES_VERSION,
  source: {
    commit: git("rev-parse", "HEAD"),
    tree: git("rev-parse", "HEAD^{tree}"),
    node: process.version,
  },
  presets: presetNames,
  roles: roleNames,
  seeds,
  rows,
  rowsSha256: hash(rows),
  notes: [
    "8 full Session runs + own replay, fixed role/seed; candidate and control differ only by named debug flag. The control's hypothetical 1600-radius sites are observed from real destruction events only, never applied. Exposure counts living adventurer-ticks pre-step; actual combat positions after move may differ. Candidate exposure equals core View multiplier at every sample.",
    "Raw hit amount can include overkill; techniques heal field is effective technique healing only, not ordinary healing. Actual ordinary healing and incoming multiplier are checked in fixed core tests. Terminal windows are not equally long. Values provisional; not adopted; no human play.",
  ],
};
writeFileSync(process.argv[2] ?? ".cache/territory-lamp-trial.json", JSON.stringify(record) + "\n");
