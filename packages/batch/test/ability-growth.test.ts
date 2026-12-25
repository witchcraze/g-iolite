import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  EV_ADV_HIT,
  EV_ADV_HIT_NEST,
  EV_ENEMY_HIT,
  TICKS_PER_MINUTE,
  defaultSetup,
  newSim,
  type Setup,
} from "@g-iolite/core";
import { BotKind } from "@g-iolite/bots";
import { botSeed, checkSetup, parseConfigJson, play } from "../src/batch.js";
import { conditionDiff } from "../src/search.js";

describe("ability growth trial batch input (#467)", () => {
  it("accepts valid setup and rejects invalid levels through the core", () => {
    const base = defaultSetup();
    expect(() => checkSetup({ ...base, ability_levels: { snipe: 2 } }, "trial")).not.toThrow();
    expect(() => checkSetup({ ...base, ability_levels: { snipe: 4 } }, "trial")).toThrow(
      /ability_levels/,
    );
    expect(() => checkSetup({ ...base, ability_levels: { unknown: 1 } }, "trial")).toThrow(
      /ability_levels/,
    );
  });

  it("does not distinguish zero or reordered purchases as different search conditions", () => {
    const base = defaultSetup();
    expect(conditionDiff(base, { ...base, ability_levels: { snipe: 0 } })).toEqual([]);
    expect(
      conditionDiff(
        { ...base, ability_levels: { snipe: 2, fireball: 1 } },
        { ...base, ability_levels: { fireball: 1, snipe: 2 } },
      ),
    ).toEqual([]);
    expect(conditionDiff(base, { ...base, ability_levels: { snipe: 2 } })).toEqual([
      "ability_levels",
    ]);
  });
});

// Opt-in, purpose-limited measurement. The ordinary CI above retains the
// fixed boundary checks; the full 90-case trial does not inflate every CI run.
if (process.env.G_IOLITE_ABILITY_GROWTH_FULL === "1") {
  const base = parseConfigJson(
    readFileSync(resolve(import.meta.dirname, "../configs/stage5-slots-3.json"), "utf8"),
  ).setup!;
  const seeds = [1, 2, 3, 4, 5, 101, 102, 103, 104, 105] as const;
  const bots = [BotKind.ApprenticeAll, BotKind.SkilledHuman, BotKind.Reactive] as const;
  const cases = [0, 1, 3].flatMap((level) =>
    bots.flatMap((bot) => seeds.map((seed) => ({ level, bot, seed }))),
  );
  describe("ability growth full representative trial (#467)", () => {
    it.each(cases)("$bot MP$level seed $seed", ({ level, bot, seed }) => {
      const setup: Setup =
        level === 0
          ? base
          : {
              ...base,
              ability_levels: Object.fromEntries(
                base.unlocked.abilities.map((ability) => [ability, level]),
              ),
            };
      const checkpoints: number[][] = [];
      const before = performance.now();
      const played = play(bot, setup, seed, botSeed(1, bot), (v) => {
        if (v.tick % TICKS_PER_MINUTE !== 0) return;
        const active = v.adventurers.filter((a) => !a.downed);
        checkpoints.push([
          v.tick,
          v.guild_durability,
          active.length,
          active.reduce((sum, a) => sum + a.hp, 0),
          active.reduce((sum, a) => sum + a.max_hp, 0),
          v.squads.filter((q) => q.deployed).length,
        ]);
      });
      const wallMs = Math.round(performance.now() - before);
      // Actual direct-hit event amounts, not true total damage (splash and
      // carry differ), no ordinary healing event. Early/late are disjoint.
      const hitPhase = [
        [0, 0, 0],
        [0, 0, 0],
      ];
      const replay = newSim({ seed, setup }, (tick, kind, _source, _target, dmg) => {
        const phase = hitPhase[tick < 3 * TICKS_PER_MINUTE ? 0 : 1]!;
        if (kind === EV_ADV_HIT) phase[0]! += dmg;
        if (kind === EV_ADV_HIT_NEST) phase[1]! += dmg;
        if (kind === EV_ENEMY_HIT) phase[2]! += dmg;
      });
      let i = 0;
      const replayStart = performance.now();
      while (!replay.over()) {
        let j = i;
        while (j < played.inputs.length && played.inputs[j]!.tick === replay.tick()) j++;
        replay.step(played.inputs.slice(i, j));
        i = j;
      }
      const replayWallMs = Math.round(performance.now() - replayStart);
      const run = played.run;
      expect(i).toBe(played.inputs.length);
      expect(replay.result()).toEqual(run.result);
      const r = run.result;
      console.log(
        "ABILITY_GROWTH_MEASURE " +
          JSON.stringify({
            level,
            bot,
            seed,
            bot_seed: run.bot_seed,
            hash: r.hash,
            end: r.end_tick,
            score: r.score,
            kills: r.kills,
            nests: r.nests_destroyed,
            depth: r.depth,
            won: r.won,
            downs: r.record.downs,
            arrivals: r.record.arrivals,
            submitted: i,
            accepted: r.record.commands_accepted,
            capRejected: run.cap_rejections,
            attackPerMinute: run.attack_per_minute,
            checkpoints,
            hitPhase,
            wallMs,
            replayWallMs,
          }),
      );
    });
  });
}
