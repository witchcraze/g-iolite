import {
  CommandType,
  defaultSetup,
  newSim,
  type Command,
  type MarkerView,
  type NestView,
  type Vec,
  type View,
} from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  createProfiledGoddess,
  resolveRosterGoddess,
  SharedGoddessPlanner,
  GODDESS_ROSTER_VERSION,
  type GoddessProfile,
  type GoddessBudget,
} from "../src/index.js";
const GUILD = { x: 0, y: 0 };
function nest(id: number, pos: Vec, hp = 100): NestView {
  return { id, pos, hp, max_hp: hp, open: true, opens_at: 0, small: false };
}
function scene(squads = 2): View {
  const setup = {
    ...defaultSetup(),
    squad_jobs: Array.from({ length: squads }, () => "warrior"),
    start: Array.from({ length: squads }, (_, i) => [
      { job: "warrior", squad: i + 1 },
      { job: "warrior", squad: i + 1 },
    ]).flat(),
  };
  const v = newSim({ setup, seed: 1 }).view();
  return {
    ...v,
    guild: GUILD,
    tick: 0,
    loot: 0,
    enemies: [],
    nests: [],
    markers: [],
    apexes: [],
    depth_stopped: false,
    adventurers: v.adventurers.map((a) => ({ ...a, pos: GUILD, attack: 100 })),
    squads: v.squads.map((q) => ({ ...q, point: GUILD, upgrade_cost: 90 })),
    recruit_cost: 70,
  };
}
function profile(id: string, cap = 0, reaction = 0): GoddessProfile {
  return resolveRosterGoddess(id, GODDESS_ROSTER_VERSION, { capacity: cap, reaction }).profile;
}
function judge(id: string, squad = 1) {
  const p = profile(id);
  const bot = createProfiledGoddess(
    9,
    { ...p, capacity: 6, params: { ...p.params, reactMinSeconds: 1, reactMaxSeconds: 1 } },
    squad,
  );
  return (
    v: View,
    plannedPoints?: ReadonlyMap<number, Vec>,
    ownedSeats?: readonly number[],
  ): Command[] => {
    const budget: GoddessBudget = {
      commands: 1,
      loot: v.loot,
      capacityReason: "shared_capacity",
      ...(p.coordinate && plannedPoints !== undefined
        ? { plannedPoints, ...(ownedSeats !== undefined ? { ownedSeats } : {}) }
        : {}),
    };
    return bot.actWithBudget(v, budget);
  };
}
function raid(id: string, v: View, squad = 1): Vec | undefined {
  const act = judge(id, squad);
  act(v);
  return act({ ...v, tick: 10 }).find((c) => c.type === CommandType.Run)?.point;
}
describe("equal-budget roster judgment fixtures", () => {
  it("Pyrite accepts a risk that Iolite/Turquoise hold, and Turquoise stays when there is a viable raid", () => {
    const base = scene();
    const target = nest(1, { x: 1000, y: 0 });
    const v = {
      ...base,
      nests: [target],
      enemies: [{ id: 99, kind: "normal", stage: 1, pos: GUILD, hp: 1500, max_hp: 1500 }],
    };
    expect(raid("iolite", v)).toBeUndefined();
    expect(raid("turquoise", v)).toBeUndefined();
    expect(raid("pyrite", v)).toEqual(target.pos);
    const safe = { ...v, enemies: [] };
    expect(raid("iolite", safe)).toEqual(target.pos);
    expect(raid("turquoise", safe)).toBeUndefined();
  });
  it("Selenite prefers a viable Hikui over a nearer nest, not a target outside the existing strength gate", () => {
    const base = scene();
    const nearer = nest(1, { x: 1000, y: 0 });
    const pos = { x: 2500, y: 0 };
    const apex = {
      id: 100,
      kind: "heavy",
      tier: 1,
      pos,
      appears_at: 0,
      present: true,
      hp: 100,
      max_hp: 100,
    };
    const enemy = { id: 100, kind: "heavy", stage: 1, pos, hp: 100, max_hp: 100 };
    const v = { ...base, nests: [nearer], apexes: [apex], enemies: [enemy] };
    expect(raid("iolite", v)).toEqual(nearer.pos);
    expect(raid("selenite", v)).toEqual(pos);
    expect(
      raid("selenite", {
        ...v,
        apexes: [{ ...apex, hp: 100_000, max_hp: 100_000 }],
        enemies: [{ ...enemy, hp: 100_000, max_hp: 100_000 }],
      }),
    ).toEqual(nearer.pos);
  });
  it("Citrine spends available TP that Iolite and Aquamarine reserve", () => {
    const v = { ...scene(), loot: 75 };
    for (const id of ["iolite", "aquamarine", "citrine"]) {
      const act = judge(id);
      expect(act(v)).toEqual([]);
      const c = act({ ...v, tick: 10 });
      expect(c.some((x) => x.type === CommandType.Buy)).toBe(id === "citrine");
    }
  });
  it("Fluorite and Garnet use visible composition; Mica's capacity is not composition judgment", () => {
    const base = scene();
    const group: NestView = {
      ...nest(1, { x: 1000, y: 0 }, 1000),
      composition: {
        profile: "group",
        phase: 1,
        allocation_weight: 2,
        swarm_percent: 60,
        kind_percent: { normal: 85, strong: 5, fast: 10 },
      },
    };
    const strong: NestView = {
      ...nest(2, { x: 0, y: 1000 }, 1000),
      composition: {
        profile: "strong",
        phase: 1,
        allocation_weight: 1,
        swarm_percent: 20,
        kind_percent: { normal: 75, strong: 20, fast: 5 },
      },
    };
    const markers: MarkerView[] = [
      {
        tick: 10,
        nest: 1,
        pos: group.pos,
        swarm: true,
        count: 6,
        kind_counts: { normal: 6, strong: 0, fast: 0 },
        weight: 1000,
      },
      {
        tick: 10,
        nest: 2,
        pos: strong.pos,
        swarm: false,
        count: 2,
        kind_counts: { normal: 0, strong: 2, fast: 0 },
        weight: 1000,
      },
    ];
    const v = { ...base, nests: [group, strong], markers };
    expect(raid("mica", v)).toEqual(group.pos);
    expect(raid("fluorite", v)).toEqual(strong.pos);
    expect(raid("garnet", v)).toEqual(strong.pos);
  });
  it("Mica coordinates planned departures and Aquamarine returns earlier than Garnet", () => {
    const base = scene();
    const target = nest(1, { x: 1000, y: 0 });
    const v = { ...base, nests: [target] };
    const mica = judge("mica"),
      iolite = judge("iolite");
    const planned = new Map([[2, target.pos]]);
    const owned = [1, 2];
    mica(v, planned, owned);
    iolite(v, planned, owned);
    expect(mica({ ...v, tick: 10 }, planned, owned)).toEqual([]);
    expect(iolite({ ...v, tick: 10 }, planned, owned)[0]?.point).toEqual(target.pos);
    for (const id of ["garnet", "aquamarine"]) {
      const act = judge(id);
      act(v);
      expect(act({ ...v, tick: 10 })[0]?.point).toEqual(target.pos);
      const danger = {
        ...v,
        tick: 11,
        squads: v.squads.map((q, i) => (i === 0 ? { ...q, point: target.pos } : q)),
        enemies: [{ id: 88, kind: "normal", stage: 1, pos: GUILD, hp: 1500, max_hp: 1500 }],
      };
      expect(act(danger)).toEqual([]);
      const commands = act({ ...danger, tick: 21 });
      if (id === "aquamarine") expect(commands[0]?.point).toEqual(GUILD);
      else expect(commands).toEqual([]);
    }
  });
  it("upper and supreme wait on the same low-value valid technique that the apprentice casts", () => {
    const base = scene();
    const offer = {
      job: "ranger",
      remaining_ticks: 0,
      ready: true,
      target_count: 1,
      effective_total: 100,
    } as const;
    const v: View = {
      ...base,
      adventurers: base.adventurers.map((a) => (a.squad === 1 ? { ...a, job: "ranger" } : a)),
      squads: base.squads.map((q, i) => (i === 0 ? { ...q, job: "ranger", ultimate: offer } : q)),
    };
    for (const id of ["iolite", "selenite", "aquamarine"]) {
      const act = judge(id);
      expect(act(v)).toEqual([]);
      expect(act({ ...v, tick: 10 }).some((c) => c.type === CommandType.Ultimate)).toBe(
        id === "iolite",
      );
      if (id !== "iolite")
        expect(
          act({
            ...v,
            tick: 11,
            squads: v.squads.map((q, i) =>
              i === 0 ? { ...q, ultimate: { ...offer, effective_total: 500 } } : q,
            ),
          })[0]?.type,
        ).toBe(CommandType.Ultimate);
    }
  });
});
describe("growth changes only timing/admission", () => {
  it("capacity growth adds shared submissions without changing the first base-capacity decisions", () => {
    const v = { ...scene(4), loot: 100_000 };
    function run(cap: number) {
      const p = profile("iolite", cap, 0);
      const planner = new SharedGoddessPlanner();
      const seats = Array.from({ length: 4 }, (_, i) => ({
        squad: i + 1,
        profile: p,
        bot: createProfiledGoddess(50 + i, p, i + 1),
      }));
      const commands: Command[] = [];
      for (let tick = 0; tick < 600; tick++) {
        const plan = planner.plan({ ...v, tick }, seats, 0);
        planner.commit(plan, new Set(plan.commands.map((c) => c.command)));
        commands.push(...plan.commands.map((c) => c.command));
      }
      return commands;
    }
    const base = run(0),
      grown = run(3);
    expect(base).toHaveLength(6);
    expect(grown).toHaveLength(12);
    expect(grown.slice(0, 6)).toEqual(base);
  });
  it("reaction growth remains nonzero and advances the same choice under equal capacity", () => {
    const v = { ...scene(), nests: [nest(1, { x: 1000, y: 0 })] };
    function first(id: string, lv: number, seed: number) {
      const p = profile(id, 0, lv);
      const b = createProfiledGoddess(seed, p, 1);
      for (let tick = 0; tick <= 60; tick++) {
        const c = b.actWithBudget(
          { ...v, tick },
          { commands: 1, loot: 0, capacityReason: "shared_capacity" },
        )[0];
        if (c) return c;
      }
      throw new Error("no movement");
    }
    const base = [1, 2, 3, 4].map((seed) => first("garnet", 0, seed));
    const grown = [1, 2, 3, 4].map((seed) => first("garnet", 3, seed));
    expect(grown.every((c) => c.tick === 10)).toBe(true);
    expect(base.some((c) => c.tick > 10)).toBe(true);
    expect(base.map((c) => c.point)).toEqual(grown.map((c) => c.point));
  });
});
