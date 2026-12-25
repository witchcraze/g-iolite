import { describe, expect, it } from "vitest";
import { CommandType, newSim, defaultSetup, type Command, type View } from "@g-iolite/core";
import {
  BotKind,
  BOT_KINDS,
  DEFAULT_GODDESS,
  APPRENTICE_GODDESS,
  createUltimateGoddess,
  GODDESS_KINDS,
  appendBotUltimate,
  createBot,
  createRunBot,
  ultimateTrial,
  withGoddesses,
  withUltimatePolicy,
  type Bot,
} from "../src/index.js";

const initial = newSim({ seed: 1, setup: defaultSetup() }).view();
const cast = (tick: number, squad: number): Command => ({
  tick,
  squad,
  type: CommandType.Ultimate,
});
const idle: Bot = { act: () => [] };

function offer(
  job: string,
  count: number,
  effect: number,
  tick = 600,
  changes: Partial<View["squads"][number]["ultimate"]> = {},
): View {
  return {
    ...initial,
    tick,
    adventurers: [{ ...initial.adventurers[0]!, job, attack: 100 }],
    squads: [
      {
        ...initial.squads[0]!,
        job,
        deployed: true,
        ultimate: {
          job,
          remaining_ticks: 0,
          ready: true,
          target_count: count,
          effective_total: effect,
          ...changes,
        },
      },
    ],
  };
}

describe("situational ultimate trial (#158)", () => {
  it.each([
    ["knight", 2, 200],
    ["paladin", 2, 200],
    ["sorcerer", 3, 300],
    ["archmage", 4, 400],
    ["ranger", 1, 300],
    ["bowmaster", 1, 300],
    ["bishop", 2, 200],
    ["saint", 2, 200],
  ] as const)("selects a useful %s opportunity", (job, targets, effect) => {
    const v = offer(job, targets, effect);
    expect(withUltimatePolicy(idle, [1], "immediate", 0).act(v)).toEqual([cast(600, 1)]);
    expect(withUltimatePolicy(idle, [1], "situational", 0).act(v)).toEqual([cast(600, 1)]);
    const weak = offer(job, 1, 10);
    expect(withUltimatePolicy(idle, [1], "immediate", 0).act(weak)).toEqual([cast(600, 1)]);
    expect(withUltimatePolicy(idle, [1], "situational", 0).act(weak)).toEqual([]);
  });

  it("holds a small opportunity before fallback, honors reaction delay, and resets after cooldown", () => {
    const bot = withUltimatePolicy(idle, [1], "situational", 10);
    const v = (tick: number, effect: number, ready = true, remaining = 0) =>
      offer("ranger", 1, effect, tick, { ready, remaining_ticks: remaining });
    expect(bot.act(v(600, 10))).toEqual([]);
    expect(bot.act(v(609, 600))).toEqual([]);
    expect(bot.act(v(610, 600))).toEqual([cast(610, 1)]);
    expect(bot.act(v(611, 0, false, 599))).toEqual([]);
    expect(bot.act(v(1210, 10))).toEqual([]);
    expect(bot.act(v(1319, 10))).toEqual([]);
    expect(bot.act(v(1320, 10))).toEqual([cast(1320, 1)]);
  });

  it("can react to a later valid offer after the first one disappears, never to a stale one", () => {
    const bot = withUltimatePolicy(idle, [1], "situational", 100);
    expect(bot.act(offer("ranger", 1, 600, 600))).toEqual([]);
    expect(bot.act(offer("ranger", 0, 0, 650, { ready: false }))).toEqual([]);
    expect(bot.act(offer("ranger", 0, 0, 700, { ready: false }))).toEqual([]);
    expect(bot.act(offer("ranger", 1, 600, 701))).toEqual([cast(701, 1)]);
  });

  it("resets the reaction observation on full defeat or undeployed state", () => {
    for (const state of [
      { deployed: true, downed: 2 },
      { deployed: false, downed: 0 },
    ]) {
      const bot = withUltimatePolicy(idle, [1], "situational", 100);
      const first = offer("ranger", 1, 600, 600);
      expect(bot.act(first)).toEqual([]);
      const down = offer("ranger", 0, 0, 650, { ready: false });
      expect(bot.act({ ...down, squads: [{ ...down.squads[0]!, ...state }] })).toEqual([]);
      expect(bot.act(offer("ranger", 1, 600, 701))).toEqual([]);
      expect(bot.act(offer("ranger", 1, 600, 800))).toEqual([]);
      expect(bot.act(offer("ranger", 1, 600, 801))).toEqual([cast(801, 1)]);
    }
  });

  it("keeps the original standard/apprentice reaction lower bounds without altering RNG", () => {
    const standard = createUltimateGoddess(1, { ...DEFAULT_GODDESS, squad: 1 }, "situational");
    const apprentice = createUltimateGoddess(1, { ...APPRENTICE_GODDESS, squad: 1 }, "situational");
    const view = (tick: number): View => ({
      ...offer("ranger", 1, 600, tick),
      loot: 0,
      enemies: [],
      markers: [],
      nests: [],
      apexes: [],
    });
    expect(standard.act(view(600))).toEqual([]);
    expect(apprentice.act(view(600))).toEqual([]);
    expect(standard.act(view(630))).toEqual([]);
    expect(apprentice.act(view(630))).toEqual([cast(630, 1)]);
    expect(standard.act(view(700))).toEqual([cast(700, 1)]);
  });

  it("prioritizes a meaningful single recovery in a wounded squad", () => {
    const v = offer("bishop", 1, 200);
    expect(withUltimatePolicy(idle, [1], "situational", 0).act(v)).toEqual([]);
    const injured = { ...v, adventurers: [{ ...v.adventurers[0]!, hp: 1 }] };
    expect(withUltimatePolicy(idle, [1], "situational", 0).act(injured)).toEqual([cast(600, 1)]);
  });

  it("does not cast when absent, unready, empty, no target, or out of shared budget", () => {
    const bot = withUltimatePolicy(idle, [1, 2], "immediate", 0);
    const v = offer("ranger", 1, 600);
    expect(bot.act(initial)).toEqual([]); // bronze/unopened
    expect(bot.act({ ...v, squads: [{ ...v.squads[0]!, deployed: false }] })).toEqual([]);
    expect(bot.act(offer("ranger", 0, 0))).toEqual([]);
    expect(bot.act(offer("ranger", 1, 0))).toEqual([]);
    expect(bot.act(offer("ranger", 1, 600, 600, { ready: false }))).toEqual([]);
    expect(bot.act({ ...v, commands_used: v.command_cap })).toEqual([]);
    expect(withUltimatePolicy(idle, [2], "immediate", 0).act(v)).toEqual([]);
    const moving: Bot = {
      act: (view) => [{ tick: view.tick, squad: 1, type: CommandType.Run, point: view.guild }],
    };
    expect(withUltimatePolicy(moving, [1], "immediate", 0).act(v)).toEqual(moving.act(v));
  });

  it("arbitrates twenty ready offers while preserving the earlier commands and ownership", () => {
    const q = offer("ranger", 1, 600).squads[0]!;
    const v: View = {
      ...initial,
      tick: 600,
      commands_used: initial.command_cap - 2,
      squads: Array.from({ length: 20 }, (_, i) => ({
        ...q,
        ultimate: { ...q.ultimate!, effective_total: 600 + i },
      })),
    };
    const ordinary: Command[] = [{ tick: 600, squad: 20, type: CommandType.Run, point: v.guild }];
    const cmds = [...ordinary];
    const candidates = Array.from({ length: 20 }, (_, i) => cast(600, i + 1));
    expect(appendBotUltimate(v, cmds, candidates)).toBe(true);
    expect(cmds).toEqual([...ordinary, cast(600, 19)]);
    expect(appendBotUltimate(v, cmds, candidates)).toBe(false);
    const exhausted = [...ordinary];
    expect(
      appendBotUltimate({ ...v, commands_used: v.command_cap - 1 }, exhausted, candidates),
    ).toBe(false);
    expect(exhausted).toEqual(ordinary);
    const ext = [cast(600, 20)];
    expect(appendBotUltimate(v, ext, candidates)).toBe(false);
    expect(ext).toEqual([cast(600, 20)]);
    const paired = withGoddesses(
      { act: () => [...ordinary, cast(600, 1)] },
      candidates.slice(0, 19).map((c) => ({ squad: c.squad, bot: { act: () => [c] } })),
      true,
    );
    expect(paired.act(v)).toEqual([...ordinary, cast(600, 19)]);
  });

  it("uses the same baseline bot for every explicit kind and excludes them from default lists", () => {
    const entries = Object.values(BotKind).filter((k) => ultimateTrial(k) !== undefined);
    expect(entries).toHaveLength(10);
    const base = defaultSetup();
    const setup = {
      ...base,
      unlocked: { ...base.unlocked, jobs: [...base.unlocked.jobs, "knight"] },
      ultimate_jobs: ["knight"],
    };
    for (const kind of entries) {
      expect(BOT_KINDS).not.toContain(kind);
      expect(GODDESS_KINDS).not.toContain(kind);
      expect(() => createRunBot(kind, base, 1)).toThrow(/ultimate_jobs/);
      expect(() => createRunBot(kind, { ...setup, ultimate_jobs: [] }, 1)).toThrow(/ultimate_jobs/);
      // A declared trial with no fielded job still must not change the base
      // decisions or movement/purchase RNG when fed the same views.
      const a = createRunBot(kind, setup, 1);
      const b = createRunBot(ultimateTrial(kind)!.base, setup, 1);
      const s = newSim({ seed: 1, setup });
      a.useTerrain?.(s.terrainView());
      b.useTerrain?.(s.terrainView());
      for (let tick = 0; tick < 700 && !s.over(); tick++) {
        const v = s.view();
        const commands = b.act(v);
        expect(a.act(v)).toEqual(commands);
        s.step(commands);
      }
    }
    expect(() => createBot(BotKind.UltimateGoddessAll, setup, 1)).toThrow(/judge pairing/);
  });
});
