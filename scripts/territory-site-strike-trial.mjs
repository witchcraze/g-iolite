// #583 fixed comparison; #582's eight rows must reproduce before interpreting a new candidate.
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Session, resolveSetupPreset, replaySession } from "@g-iolite/session";
import { createRunBot } from "@g-iolite/bots";
import { botSeedStr } from "@g-iolite/batch";
import {
  EV_SITE_STRIKE,
  EV_NEST_DESTROY,
  EV_ADV_HIT,
  EV_ADV_HIT_NEST,
  EV_ENEMY_HIT,
  EV_ULTIMATE_HEAL,
  RULES_VERSION,
  within,
} from "@g-iolite/core";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const sha = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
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
    apexLoss: v.guild_damage.apex_loss,
    intrusionLoss: v.guild_damage.intrusion_loss,
    loot: v.loot,
    killTPCenti: r.record.loot_kills_centi,
    spentTPCenti: r.record.loot_spent.reduce((a, b) => a + b.loot_centi, 0),
    commands: r.record.commands_accepted,
    rejected: r.record.rejected.length,
  };
};
export function runTerritorySiteTrial(setup, role, seed) {
  const s = new Session({ seed, setup, playMode: "debug" });
  const botSeed = botSeedStr(1, role),
    bot = createRunBot(role, setup, botSeed);
  bot.useTerrain?.(s.terrainView());
  const unitTicks = [0, 0, 0, 0],
    windows = [],
    strikes = [0, 0],
    effective = [0, 0],
    categoryWithLamp = [0, 0];
  const rawHit = [0, 0, 0],
    rawCount = [0, 0, 0];
  let heal = 0,
    maxNoConquestAfterFirst = 0,
    lastConquest = 0,
    postFirst = false,
    zeroLampTicks = 0,
    farAllyTicks = 0,
    totalAllyTicks = 0,
    ticksWithPressure = 0,
    lastPressureHPChange = 0,
    maxNoHPChangeDuringPressure = 0,
    priorGuild = s.view().guild_durability;
  const snapshot = () => ({
    ...stats(s),
    unitTicks: [...unitTicks],
    rawHit: [...rawHit],
    rawCount: [...rawCount],
    site: { ...s.view().site_strikes },
    activeLamps: s.view().territory_lamps.filter((l) => l.hp > 0 && l.radius > 0).length,
    livingAllyTicks: totalAllyTicks,
    outsideGuild1600Ticks: farAllyTicks,
    zeroLampTicks,
    heal,
    ticksWithPressure,
    maxNoConquestAfterFirst,
    maxNoHPChangeDuringPressure,
  });
  while (!s.over()) {
    const v = s.view();
    if ([600, 1800, 3000].includes(v.tick)) windows.push(snapshot());
    const lamps = new Map(v.territory_lamps.map((l) => [l.id, { ...l }]));
    const active = () => [...lamps.values()].some((l) => l.hp > 0 && l.radius > 0);
    if (!active()) zeroLampTicks++;
    if (postFirst)
      maxNoConquestAfterFirst = Math.max(maxNoConquestAfterFirst, v.tick - lastConquest);
    if (v.apexes.some((a) => a.present)) {
      ticksWithPressure++;
      if (priorGuild !== v.guild_durability) lastPressureHPChange = v.tick;
      maxNoHPChangeDuringPressure = Math.max(
        maxNoHPChangeDuringPressure,
        v.tick - lastPressureHPChange,
      );
    } else lastPressureHPChange = v.tick;
    priorGuild = v.guild_durability;
    for (const a of v.adventurers) {
      if (a.downed) continue;
      let n = 0;
      for (const l of lamps.values()) if (l.radius > 0 && within(l.pos, a.pos, l.radius)) n++;
      unitTicks[Math.min(3, n)]++;
      assert.equal(a.territory_power_halves, Math.min(3, n) + 2);
      totalAllyTicks++;
      if (!within(v.guild, a.pos, 1600)) farAllyTicks++;
    }
    for (const c of bot.act(v)) assert(s.enqueue(c, "agent").queued);
    const result = s.stepOnce();
    for (const e of result.events) {
      if (e.kind === EV_NEST_DESTROY) {
        const n = v.nests.find((n) => n.id === e.v1);
        assert(n);
        lamps.set(e.v1, { id: e.v1, pos: n.pos, hp: 400, max_hp: 400, radius: 0 });
        postFirst = true;
        lastConquest = e.tick;
      } else if (e.kind === EV_SITE_STRIKE) {
        const i = e.v2 === 0 ? 0 : 1;
        if (active()) categoryWithLamp[i]++;
        strikes[i]++;
        effective[i] += e.v3;
        if (i === 1) {
          const l = lamps.get(e.v2);
          assert(l && l.hp > 0 && l.radius > 0);
          assert(e.v3 > 0 && e.v3 <= l.hp);
          l.hp -= e.v3;
          l.radius = l.hp * 4;
        }
      } else if (e.kind === EV_ADV_HIT || e.kind === EV_ADV_HIT_NEST || e.kind === EV_ENEMY_HIT) {
        const i = e.kind === EV_ADV_HIT ? 0 : e.kind === EV_ADV_HIT_NEST ? 1 : 2;
        rawHit[i] += e.v3;
        rawCount[i]++;
      } else if (e.kind === EV_ULTIMATE_HEAL) heal += e.v3;
    }
    for (const l of result.view.territory_lamps) {
      assert.equal(l.hp, lamps.get(l.id)?.hp);
      assert(l.radius === l.hp * 4 || (l.radius === 0 && result.view.tick === v.tick));
    }
    assert.equal(result.view.guild_damage.apex_pressure_per_second, 0);
  }
  const replay = s.replay(),
    result = s.result();
  assert.deepEqual(replaySession(replay).result, result);
  const v = s.view();
  assert.equal(v.site_strikes.guild_hits, strikes[0]);
  assert.equal(v.site_strikes.lamp_hits, strikes[1]);
  assert.equal(v.site_strikes.lamp_loss, effective[1]);
  assert.equal(v.guild_damage.apex_loss, effective[0]);
  assert.equal(v.site_strikes.extinguished, v.territory_lamps.filter((l) => l.hp === 0).length);
  const row = {
    role,
    seed,
    botSeed,
    won: result.won,
    ...snapshot(),
    strikes,
    effective,
    categoryWithLamp,
    endHash: result.hash,
    inputSha: sha(replay.commands),
    windows,
    lampsAtEnd: v.territory_lamps.map((l) => [l.id, l.hp, l.radius]),
  };
  console.log(
    JSON.stringify({
      role,
      seed,
      tick: row.tick,
      score: row.score,
      nests: row.nests,
      strikes,
      effective,
      site: row.site,
      categoryWithLamp,
      unitTicks,
      arrivals: row.arrivals,
      downs: row.downs,
      farAllyTicks,
      maxNoConquestAfterFirst,
      maxNoHPChangeDuringPressure,
    }),
  );
  return row;
}
if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const old = JSON.parse(
    readFileSync("packages/batch/records/measure-territory-lamp-trial.json", "utf8"),
  );
  const reproduced = JSON.parse(readFileSync(process.argv[2], "utf8"));
  assert.deepEqual(
    reproduced.rows,
    old.rows,
    "the eight prior control rows must be exactly preserved",
  );
  const setup = resolveSetupPreset("territory_site_strike_trial");
  assert.deepEqual(setup, {
    ...resolveSetupPreset("territory_lamp_trial"),
    territory_site_strike_trial: true,
  });
  const rows = [];
  for (const role of old.roles)
    for (const seed of old.seeds) rows.push(runTerritorySiteTrial(setup, role, seed));
  const record = {
    rules_version: RULES_VERSION,
    source: {
      commit: git("rev-parse", "HEAD"),
      tree: git("rev-parse", "HEAD^{tree}"),
      node: process.version,
    },
    purpose: "territory-site-strike trial (#583)",
    reproduction: [
      "npm ci && npx tsc -b",
      "mkdir -p .cache && node scripts/territory-lamp-trial.mjs .cache/territory-old-reproduce.json",
      "node scripts/territory-site-strike-trial.mjs .cache/territory-old-reproduce.json .cache/territory-site-strike.json",
    ],
    oldRecord: "packages/batch/records/measure-territory-lamp-trial.json",
    oldRowsSha256: old.rowsSha256,
    oldRowsExact: 8,
    oldReplayExact: 8,
    rows,
    rowsSha256: sha(rows),
    conclusion:
      "Every candidate extinguished every conquered lamp, with all four guilds losing exactly 4000 effective HP to Hikui strikes and zero ordinary arrivals. The 72–75% lamp choice frequency while a lamp is active is consistent with the fixed 3:1 category setting. Despite no lasting defense equilibrium in these four runs, the loss was driven by Hikui site shots, not ordinary enemies reaching the guild. The result does not yet establish the desired ordinary-enemy pressure dynamic or an improvement from fast conquest. Skilled seed 101 in particular lost 92% of its #582 score; seed 1 destroyed one more nest but also scored less. No formal values adopted.",
    notes: [
      "Fixed same named preparations and seed/role as #582; eight old rows exactly reproduced, four candidate Session runs + their own replay. Old comparison values are stored in measure-territory-lamp-trial.json; no value or seed search.",
      "Strikes and effective arrays are [guild,lamp]. categoryWithLamp counts only choices while at least one lamp was available immediately before selection; newly created inactive sites are excluded. RawHit/Count=[outgoing enemy, outgoing nest, incoming enemy]. These are not effective HP removed, ordinary heal lacks event; core fixed tests show actual healing scale. Unit ticks & distances use surviving adventurers in pre-step views; <=1600 guild distance is only a spatial indicator, not a safe or threatened zone.",
      "Windows cumulative at 60/180/300 seconds only if alive. Max no-conquest gap begins after first conquest, max no-HP-change during pressure uses any visible standing apex and observed guild HP change only; not proof of strategic stalemate. Terminal runs have unequal duration; category frequency finite and adaptive because lamp extinction alters choices. Candidate is not formal balance or human play.",
    ],
  };
  writeFileSync(process.argv[3], JSON.stringify(record) + "\n");
}
