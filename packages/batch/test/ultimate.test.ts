import { describe, expect, it } from "vitest";
import { BotKind, ultimateTrial } from "@g-iolite/bots";
import { defaultSetup } from "@g-iolite/core";
import { botSeedStr, play } from "../src/index.js";
import { runBlock } from "../src/diversityRun.js";

it("derives identical effective seeds for the old/immediate/situational aliases (#158)", () => {
  for (const k of Object.values(BotKind)) {
    const s = ultimateTrial(k);
    if (s !== undefined) expect(botSeedStr(1, k)).toBe(botSeedStr(1, s.base));
  }
});

describe("paired ultimate commands", () => {
  it("repeats inputs/results exactly on a real setup", () => {
    const jobs = ["knight", "ranger", "sorcerer", "bishop"];
    const base = defaultSetup();
    const setup = {
      ...base,
      unlocked: { ...base.unlocked, jobs },
      squad_jobs: jobs,
      start: jobs.map((job, i) => ({ squad: i + 1, job })),
      abilities: [],
      ultimate_jobs: jobs,
      tuning: { start_loot: 600, range_percent: 500, guild_durability: 30000 },
    };
    for (const k of [BotKind.UltimateSkilledHuman, BotKind.UltimateSkilledHumanImmediate]) {
      const seed = botSeedStr(1, k);
      const a = play(k, setup, 1, seed);
      const b = play(k, setup, 1, seed);
      expect(a).toEqual(b);
      expect(a.run.result.record.ultimates?.length ?? 0).toBeGreaterThan(0);
      expect(a.run.result.record.rejected.filter((r) => r.type === "ultimate")).toEqual([]);
    }
  }, 20_000);

  it("counts trial goddess ownership without treating an ultimate as a move", () => {
    const jobs = ["knight", "ranger", "sorcerer", "bishop"];
    const base = defaultSetup();
    const setup = {
      ...base,
      unlocked: { ...base.unlocked, jobs },
      squad_jobs: jobs,
      start: jobs.map((job, i) => ({ squad: i + 1, job })),
      abilities: [],
      ultimate_jobs: jobs,
      tuning: { start_loot: 600, range_percent: 500, guild_durability: 30000 },
    };
    for (const bot of [
      BotKind.UltimateGatherMixGoddessImmediate,
      BotKind.UltimateGoddessAllImmediate,
    ]) {
      const { run, inputs } = play(bot, setup, 1, botSeedStr(1, bot));
      expect(run.result.record.ultimates?.length ?? 0).toBeGreaterThan(0);
      const rejected = new Set(run.result.record.rejected.map((r) => `${r.tick}:${r.index}`));
      let index = 0;
      const accepted = inputs.filter((c, i) => {
        index = i > 0 && inputs[i - 1]!.tick === c.tick ? index + 1 : 0;
        return (
          (bot === BotKind.UltimateGoddessAllImmediate || c.squad === 1) &&
          !rejected.has(`${c.tick}:${index}`)
        );
      });
      const [stats] = runBlock({ bot, setup, bot_seed: 1, seed_start: 1, seed_count: 1 });
      expect(stats).toMatchObject({
        goddess_moves: accepted.filter((c) => c.type === "move" || c.type === "run").length,
        goddess_buys: accepted.filter((c) => c.type === "buy").length,
      });
    }
  }, 20_000);
});
