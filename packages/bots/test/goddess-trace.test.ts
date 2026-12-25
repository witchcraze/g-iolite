import { CommandType, defaultSetup, newSim, type View } from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  createGoddess,
  DEFAULT_GODDESS,
  withUltimatePolicy,
  type GoddessDecision,
} from "../src/index.js";

function scene(): View {
  const base = defaultSetup();
  const setup = {
    ...base,
    start: [
      { squad: 1, job: "warrior" },
      { squad: 1, job: "warrior" },
      { squad: 2, job: "warrior" },
      { squad: 2, job: "warrior" },
    ],
  };
  const v = newSim({ setup, seed: 5 }).view();
  const guild = { x: 0, y: 0 };
  return {
    ...v,
    guild,
    tick: 0,
    loot: 0,
    enemies: [],
    markers: [],
    apexes: [],
    nests: [
      {
        id: 1,
        pos: { x: 1000, y: 0 },
        small: false,
        open: true,
        opens_at: 0,
        hp: 1000,
        max_hp: 1000,
      },
    ],
    adventurers: v.adventurers.map((a) => ({ ...a, pos: guild })),
    squads: v.squads.map((q) => ({ ...q, point: guild })),
  };
}

describe("goddess's actual selected purpose", () => {
  it("keeps the movement decision tick across reaction delay, without changing commands or draws", () => {
    const log: GoddessDecision[] = [];
    const params = { ...DEFAULT_GODDESS, squad: 2, reactMinSeconds: 1, reactMaxSeconds: 1 };
    const observed = createGoddess(12, params, (d) => log.push(d));
    const plain = createGoddess(12, params);
    const start = scene();
    expect(observed.act(start)).toEqual(plain.act(start));
    expect(log).toContainEqual({ phase: "move", purpose: "reaction_wait", tick: 0 });
    expect(log).toContainEqual({ phase: "buy", purpose: "tp_reserve", tick: 0 });
    const ready = { ...start, tick: 10 };
    const commands = observed.act(ready);
    expect(commands).toEqual(plain.act(ready));
    const move = commands.find((c) => c.type === CommandType.Run);
    expect(move).toBeDefined();
    expect(log).toContainEqual({
      phase: "move",
      purpose: "raid_nest",
      tick: 10,
      decidedTick: 0,
      command: move,
      target: { nest: 1, enemy: 0 },
    });
    // Make the held raid unsafe by losing more than half the members.
    const danger = {
      ...ready,
      tick: 11,
      adventurers: ready.adventurers.map((a) => (a.squad === 2 ? { ...a, downed: true } : a)),
      squads: ready.squads.map((q, i) => (i === 1 ? { ...q, point: move!.point! } : q)),
    };
    expect(observed.act(danger)).toEqual(plain.act(danger));
    const goHome = { ...danger, tick: 21 };
    const returned = observed.act(goHome);
    expect(returned).toEqual(plain.act(goHome));
    expect(log).toContainEqual({
      phase: "move",
      purpose: "return_losses",
      tick: 21,
      decidedTick: 11,
      command: returned.find((c) => c.type === CommandType.Run),
      target: { nest: 0, enemy: 0 },
    });
  });

  it("reports guard conditions, actual purchase and capacity, not guessed strategy", () => {
    const log: GoddessDecision[] = [];
    const v = { ...scene(), nests: [], loot: 1_000_000 };
    const bot = createGoddess(
      1,
      { ...DEFAULT_GODDESS, squad: 2, reactMinSeconds: 0, reactMaxSeconds: 0 },
      (d) => log.push(d),
    );
    const [purchase] = bot.act(v);
    expect(purchase?.type).toBe(CommandType.Buy);
    expect(log).toContainEqual({ phase: "move", purpose: "guard_no_target", tick: 0 });
    expect(log).toContainEqual({
      phase: "buy",
      purpose: "buy_cheapest",
      tick: 0,
      decidedTick: 0,
      command: purchase,
    });
    bot.act({ ...v, tick: 1, commands_used: v.command_cap });
    expect(log).toContainEqual({ phase: "buy", purpose: "command_capacity", tick: 1 });
  });

  it("reports current technique decision even when bot arbitration does not submit it", () => {
    const log: GoddessDecision[] = [];
    const base = scene();
    const v: View = {
      ...base,
      tick: 600,
      adventurers: [{ ...base.adventurers[0]!, job: "ranger", attack: 100 }],
      squads: [
        {
          ...base.squads[0]!,
          job: "ranger",
          deployed: true,
          ultimate: {
            job: "ranger",
            remaining_ticks: 0,
            ready: true,
            target_count: 1,
            effective_total: 600,
          },
        },
      ],
    };
    const bot = withUltimatePolicy({ act: () => [] }, [1], "situational", 0, (d) => log.push(d));
    const command = bot.act(v)[0]!;
    expect(command.type).toBe(CommandType.Ultimate);
    expect(log).toContainEqual({
      phase: "ultimate",
      purpose: "ultimate_worthwhile",
      tick: 600,
      decidedTick: 600,
      command,
    });
    const capped = { ...v, tick: 601, commands_used: v.command_cap };
    expect(bot.act(capped)).toEqual([]);
    expect(log).toContainEqual({
      phase: "ultimate",
      purpose: "ultimate_worthwhile",
      tick: 601,
      decidedTick: 601,
      command: { type: CommandType.Ultimate, tick: 601, squad: 1 },
    });
  });
});
