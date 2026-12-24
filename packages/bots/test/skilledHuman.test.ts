import { describe, expect, it } from "vitest";
import { CommandType, NodeName, defaultSetup, newSim, type View } from "@g-iolite/core";
import { BotKind, createRunBot, createSkilledHuman } from "../src/index.js";

describe("independent skilled human role (#112)", () => {
  const initial = newSim({ seed: 1, setup: defaultSetup() }).view();

  it("chooses a different expedition squad when that squad is ready and the others can defend", () => {
    const a = initial.adventurers[0]!;
    const v: View = {
      ...initial,
      loot: 0,
      next_deploy_squad: 0,
      deploy_cost: 0,
      squads: initial.squads.map((s, i) => ({
        ...s,
        point: initial.guild,
        members: i === 1 ? 2 : 1,
        deployed: true,
        downed: 0,
      })),
      adventurers: [1, 2, 2, 3, 4].map((squad, i) => ({
        ...a,
        id: i + 1,
        squad,
        downed: false,
        pos: initial.guild,
      })),
      enemies: [],
      markers: [],
      apexes: [],
      nests: [
        {
          id: 1,
          small: true,
          open: true,
          opens_at: 0,
          hp: 90,
          max_hp: 90,
          pos: { x: initial.guild.x + 400, y: initial.guild.y },
        },
      ],
    };
    expect(createSkilledHuman(1).act(v)).toEqual([
      { tick: v.tick, type: CommandType.Run, squad: 2, point: v.nests[0]!.pos },
    ]);
  });

  it("buys centrally for the smallest squad when recruitment costs are the same", () => {
    const v: View = {
      ...initial,
      loot: 10,
      recruit_cost: 10,
      next_deploy_squad: 3,
      deploy_cost: 10,
      squads: initial.squads.map((s, i) => ({
        ...s,
        upgrade_cost: 100,
        members: i === 2 ? 0 : 1,
        deployed: i !== 2,
      })),
      nests: [],
      apexes: [],
      enemies: [],
    };
    expect(createSkilledHuman(1).act(v)).toEqual([
      { tick: v.tick, type: CommandType.Buy, squad: 3, node: NodeName.Deploy },
    ]);
  });

  for (const loot of [150, 600, 2400]) {
    it.each(Array.from({ length: 10 }, (_, i) => i + 1))(
      `repeats the same commands and result for the fixed CI seed %i (starting loot ${loot})`,
      (seed) => {
        const setup = {
          ...defaultSetup(),
          tuning: {
            start_loot: loot,
            kill_score_depth_step_percent: 50,
            spawn_depth_step_percent: 5,
          },
        };
        const run = () => {
          const sim = newSim({ seed, setup });
          const bot = createRunBot(BotKind.SkilledHuman, setup, 1);
          bot.useTerrain?.(sim.terrainView());
          while (!sim.over()) sim.step(bot.act(sim.view()));
          return { inputs: sim.inputs(), result: sim.result() };
        };
        const first = run();
        expect(run()).toEqual(first);
        expect(first.inputs.every((c) => c.squad >= 1 && c.squad <= 4)).toBe(true);
      },
    );
  }
});
