import { describe, expect, it } from "vitest";
import { CommandType, NodeName, newSim, type Setup, type Command, type Vec } from "@g-iolite/core";
import {
  BOT_KINDS,
  GODDESS_KINDS,
  RAID_KINDS,
  PLACE_KINDS,
  BotKind,
  GODDESS_ROSTER_VERSION,
  createRunBot,
  createFixed,
  createProfiledGoddess,
  resolveRosterGoddess,
  SharedGoddessPlanner,
  type GoddessDecision,
} from "../src/index.js";
import { buyCheapest, recruit, upgrade } from "../src/types.js";

const jobs = ["knight", "ranger", "sorcerer", "bishop"];
const setup: Setup = {
  unlocked: { jobs, abilities: [] },
  squad_jobs: jobs,
  squad_limit: 2,
  start: jobs.flatMap((job, i) => [
    { job, squad: i + 1 },
    { job, squad: i + 1 },
  ]),
  abilities: [],
  ultimate_jobs: jobs,
  economy_rules: "none",
  territory_rules: "normalized",
  no_boss: true,
  tuning: { terrain_land_count: 0, spawn_per_window: 0, start_loot: 10000, loot_per_tick: 100 },
};
const ideas = [
  ...BOT_KINDS,
  ...GODDESS_KINDS,
  ...RAID_KINDS,
  ...PLACE_KINDS,
  BotKind.UltimateReactive,
  BotKind.UltimateReactiveImmediate,
  BotKind.UltimateSkilledHuman,
  BotKind.UltimateSkilledHumanImmediate,
  BotKind.UltimateGoddess,
  BotKind.UltimateGoddessImmediate,
  BotKind.UltimateGoddessAll,
  BotKind.UltimateGoddessAllImmediate,
  BotKind.UltimateGatherMixGoddess,
  BotKind.UltimateGatherMixGoddessImmediate,
];

describe("canonical no-TP runtime bot choices (#596)", () => {
  it.each(ideas)("does not send a Buy in a fixed no-TP world (%s)", (kind) => {
    const sim = newSim({ seed: 1, setup }),
      bot = createRunBot(kind, setup, 7);
    bot.useTerrain?.(sim.terrainView());
    // Short fixed exercise, not a balance/quality comparison.
    for (let i = 0; i < 90 && !sim.over(); i++) {
      const v = sim.view(),
        cmds = bot.act(v);
      expect(cmds.every((c) => c.type !== CommandType.Buy)).toBe(true);
      sim.step(cmds);
    }
    expect(sim.result().record.rejected.some((r) => r.reason === "economy_disabled")).toBe(false);
    expect(sim.result().loot).toBe(0);
  });

  it("suppresses offers on the View discriminant even with positive stale quotes; fixed move is preserved", () => {
    const sim = newSim({ seed: 1, setup }),
      v = sim.view();
    const stale = {
      ...v,
      loot: 10000,
      recruit_cost: 30,
      squads: v.squads.map((s) => ({ ...s, upgrade_cost: 10 })),
    };
    expect(recruit(stale, 1).cost).toBe(0);
    expect(upgrade(stale, 1).cost).toBe(0);
    expect(
      buyCheapest(stale, 1, [
        { cmd: { tick: 0, type: CommandType.Buy, squad: 1, node: NodeName.Upgrade }, cost: 1 },
      ]),
    ).toBeUndefined();
    const bot = createFixed({
      moves: [{ tick: 0, squad: 1, type: CommandType.Move, point: v.guild }],
      buys: [
        { squad: 1, node: NodeName.Recruit },
        { squad: 1, node: NodeName.Upgrade },
      ],
    });
    const commands = bot.act(v);
    expect(commands).toEqual([{ tick: 0, type: CommandType.Move, squad: 1, point: v.guild }]);
    sim.step(commands);
    expect(sim.result().record.commands_accepted).toBe(1);
    // The removed branch is conditional on the View, not setup absence or TP=0.
    const { economy_rules: _, ...old } = setup;
    void _;
    const oldSim = newSim({ seed: 1, setup: old });
    const oldBot = createRunBot(BotKind.Gather, old, 7);
    expect(oldBot.act(oldSim.view()).some((c) => c.type === CommandType.Buy)).toBe(true);
  });

  it("profiled goddess retains the shared cap and actual technique, without purchase decisions or reserves", () => {
    const sim = newSim({ seed: 1, setup }),
      guild = sim.view().guild;
    // Deterministic authored engagement makes a real technique available
    // after its existing initial cooldown, without relying on a score search.
    const c = sim as unknown as { tickNum: number; nests: { pos: Vec; hp: number }[] };
    c.nests[0]!.pos = { x: guild.x + 10, y: guild.y };
    c.nests[0]!.hp = 100000;
    c.tickNum = 600;
    const v = sim.view();
    const profile = resolveRosterGoddess("iolite", GODDESS_ROSTER_VERSION, {
      capacity: 0,
      reaction: 0,
    }).profile;
    const trace: GoddessDecision[] = [];
    const seats = [1, 2].map((squad) => ({
      squad,
      profile,
      bot: createProfiledGoddess(7 + squad, profile, squad, (d) => trace.push(d)),
    }));
    const planner = new SharedGoddessPlanner();
    const cmds: Command[] = [];
    for (let i = 0; i < 100; i++) {
      const view = sim.view(),
        plan = planner.plan(view, seats, 0);
      const submitted = plan.commands.map((x) => x.command);
      expect(submitted.every((x) => x.type !== CommandType.Buy)).toBe(true);
      expect(submitted.length).toBeLessThanOrEqual(view.command_cap - view.commands_used);
      planner.commit(plan, new Set(submitted));
      cmds.push(...submitted);
      sim.step(submitted);
    }
    expect(v.economy_rules).toBe("none");
    expect(trace.every((t) => t.phase !== "buy")).toBe(true);
    expect(cmds.length).toBeLessThanOrEqual(profile.capacity);
    expect(cmds.some((c) => c.type === CommandType.Ultimate)).toBe(true);
    expect(sim.result().record.ultimates?.length).toBeGreaterThan(0);
    expect(sim.result().loot).toBe(0);
  });
});
