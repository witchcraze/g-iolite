import {
  abilityUpgradeNode,
  CommandType,
  NodeName,
  defaultSetup,
  newSim,
  type Command,
  type View,
} from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  APPRENTICE_GODDESS,
  createGoddess,
  createProfiledGoddess,
  SharedGoddessPlanner,
  type BudgetedBot,
  type GoddessBudget,
  type GoddessDecision,
  type GoddessProfile,
  type SharedGoddessSeat,
} from "../src/index.js";

const profile: GoddessProfile = {
  id: "trial-a",
  version: 1,
  capacity: 2,
  params: {
    ...APPRENTICE_GODDESS,
    reactMinSeconds: 1,
    reactMaxSeconds: 1,
    buyReservePct: 100,
    buyIntervalSeconds: 1,
  },
  ultimate: "immediate",
  coordinate: false,
};
function scene(n = 4): View {
  const setup = {
    ...defaultSetup(),
    squad_jobs: Array.from({ length: n }, () => "warrior" as const),
    start: Array.from({ length: n }, (_, i) => ({ squad: i + 1, job: "warrior" as const })),
    squad_limit: 4,
  };
  const base = newSim({ setup, seed: 5 }).view();
  const guild = { x: 0, y: 0 };
  return {
    ...base,
    guild,
    tick: 0,
    loot: 100,
    nests: [],
    enemies: [],
    apexes: [],
    markers: [],
    recruit_cost: 70,
    adventurers: base.adventurers.map((a) => ({ ...a, pos: guild })),
    squads: base.squads.map((q) => ({ ...q, point: guild, upgrade_cost: 90 })),
  };
}
function seat(
  squad: number,
  p = profile,
  record?: (budget: GoddessBudget) => void,
  type: Command["type"] = CommandType.Run,
): SharedGoddessSeat {
  const actWithBudget = (v: View, budget: GoddessBudget): Command[] => {
    record?.(budget);
    return budget.commands > 0
      ? [
          {
            tick: v.tick,
            squad,
            type,
            ...(type === CommandType.Buy
              ? { node: NodeName.Recruit }
              : type === CommandType.Run
                ? { point: { x: 1000, y: 0 } }
                : {}),
          },
        ]
      : [];
  };
  const bot: BudgetedBot = {
    act: () => {
      throw new Error("must use budgeted act");
    },
    actWithBudget,
  };
  return { squad, profile: p, bot };
}
function submit(
  planner: SharedGoddessPlanner,
  v: View,
  seats: readonly SharedGoddessSeat[],
  earlier = 0,
) {
  const plan = planner.plan(v, seats, earlier);
  planner.commit(plan, new Set(plan.commands.map((c) => c.command)));
  return plan.commands.map((c) => c.squad);
}

describe("shared goddess admission", () => {
  it.each([1, 2, 4, 8, 20])(
    "uses the same capacity for %i seats across assignment changes",
    (n) => {
      const planner = new SharedGoddessPlanner();
      const v = scene(n);
      const seats = Array.from({ length: n }, (_, i) => seat(i + 1));
      const issued = [...submit(planner, v, seats), ...submit(planner, { ...v, tick: 1 }, seats)];
      expect(issued).toHaveLength(2);
      expect(submit(planner, { ...v, tick: 599 }, [seat(1)])).toEqual([]);
      // Disabling everyone and re-enabling a different seat cannot renew the cap.
      expect(submit(planner, { ...v, tick: 599 }, [])).toEqual([]);
      expect(submit(planner, { ...v, tick: 599 }, [seat(n)])).toEqual([]);
      expect(submit(planner, { ...v, tick: 600 }, [seat(n)])).toEqual([n]);
      expect(submit(planner, { ...v, tick: 601 }, [seat(n)])).toEqual([n]);
      expect(submit(planner, { ...v, tick: 602 }, seats)).toEqual([]);
    },
  );
  it("rotates each identity independently across minute windows, even when another ID submits last", () => {
    const planner = new SharedGoddessPlanner();
    const p = { ...profile, capacity: 1 };
    const other = { ...p, id: "trial-b" };
    const v = scene();
    const seats = [seat(1, p), seat(2, p), seat(3, other)];
    expect(submit(planner, v, seats)).toEqual([1, 3]);
    expect(submit(planner, { ...v, tick: 599 }, seats)).toEqual([]);
    expect(submit(planner, { ...v, tick: 600 }, seats)).toEqual([2, 3]);
    expect(submit(planner, { ...v, tick: 1200 }, seats)).toEqual([1, 3]);
    // Removing/reassigning a different ID does not modify A's cursor.
    expect(submit(planner, { ...v, tick: 1800 }, [seat(1, p), seat(2, p), seat(4, other)])).toEqual(
      [2, 4],
    );
  });
  it("counts only submitted proposals (including core-rejected attempts), not a discarded ultimate, and separates IDs", () => {
    const planner = new SharedGoddessPlanner();
    const v = scene();
    const p = { ...profile, capacity: 1 };
    const other = { ...p, id: "trial-b" };
    const plan = planner.plan(
      v,
      [seat(1, p, undefined, CommandType.Ultimate), seat(2, p), seat(3, other)],
      0,
    );
    expect(plan.commands.map((c) => c.squad)).toEqual([1, 3]);
    // The Session arbiter discards the ultimate, but a submitted core rejection is still a command attempt.
    planner.commit(plan, new Set([plan.commands[1]!.command]));
    expect(submit(planner, { ...v, tick: 1 }, [seat(2, p), seat(3, other)])).toEqual([2]);
    expect(submit(planner, { ...v, tick: 2 }, [seat(1, p), seat(3, other)])).toEqual([]);
  });
  it("charges shared submission capacity for TP ability attempts even when core rejects the second", () => {
    const planner = new SharedGoddessPlanner();
    const base = defaultSetup();
    const sim = newSim({
      seed: 1,
      setup: {
        ...base,
        squad_jobs: ["archer", "archer"],
        start: [
          { squad: 1, job: "archer" },
          { squad: 2, job: "archer" },
        ],
        abilities: [{ job: "archer", ability: "snipe" }],
        ability_levels: { snipe: 3 },
        ability_tp_trial: true,
        tuning: { start_loot: 4, spawn_per_window: 0, loot_per_tick: 0 },
      },
    });
    const purchaseSeat = (squad: number, target = squad): SharedGoddessSeat => ({
      squad,
      profile,
      bot: {
        act: () => [],
        actWithBudget: (v, budget) =>
          budget.commands > 0
            ? [
                {
                  tick: v.tick,
                  squad: target,
                  type: CommandType.Buy,
                  node: abilityUpgradeNode("snipe"),
                },
              ]
            : [],
      },
    });
    const seats = [purchaseSeat(1), purchaseSeat(2)];
    const plan = planner.plan(sim.view(), seats, 0);
    expect(plan.commands).toHaveLength(2);
    const commands = plan.commands.map((c) => c.command);
    sim.step(commands);
    planner.commit(plan, new Set(commands));
    expect(sim.result().record.commands_accepted).toBe(1);
    expect(sim.result().record.rejected[0]?.reason).toBe("not_enough_loot");
    expect(planner.plan(sim.view(), seats, 0).commands).toEqual([]);
    const invalid = new SharedGoddessPlanner();
    expect(() => invalid.plan(sim.view(), [purchaseSeat(1, 2)], 0)).toThrow(/seat scope/);
  });

  it("rotates admitted seats and returns canonical output only inside the global remaining slots", () => {
    const planner = new SharedGoddessPlanner();
    const v = scene();
    const seats = [
      seat(4, { ...profile, capacity: 30 }),
      seat(1, { ...profile, capacity: 30 }),
      seat(2, { ...profile, capacity: 30 }),
      seat(3, { ...profile, capacity: 30 }),
    ];
    expect(submit(planner, { ...v, commands_used: 28 }, seats, 1)).toEqual([1]);
    expect(submit(planner, { ...v, tick: 1, commands_used: 29 }, seats)).toEqual([2]);
    expect(submit(planner, { ...v, tick: 2, commands_used: 28 }, seats)).toEqual([3, 4]);
    expect(submit(planner, { ...v, tick: 3, commands_used: 29 }, seats, 1)).toEqual([]);
    expect(submit(planner, { ...v, tick: 4, commands_used: 29 }, seats)).toEqual([1]);
  });
  it("reserves the same ID's public TP and planned movement, not a different ID's", () => {
    const planner = new SharedGoddessPlanner();
    const v = scene();
    const p = { ...profile, capacity: 5, coordinate: true };
    const observed: GoddessBudget[] = [];
    const plan = planner.plan(
      v,
      [
        seat(1, p, undefined, CommandType.Buy),
        seat(2, p),
        seat(3, p, (b) => observed.push({ ...b, plannedPoints: new Map(b.plannedPoints) })),
        seat(4, { ...p, id: "other" }, (b) =>
          observed.push({ ...b, plannedPoints: new Map(b.plannedPoints) }),
        ),
      ],
      0,
    );
    expect(observed[0]?.loot).toBe(30);
    expect(observed[0]?.plannedPoints?.get(2)).toEqual({ x: 1000, y: 0 });
    expect(observed[1]?.loot).toBe(100);
    expect(observed[1]?.plannedPoints?.size).toBe(0);
    planner.commit(plan, new Set(plan.commands.map((c) => c.command)));
  });
  it("rejects duplicate seats, changing capacity or profile version, and zero reaction", () => {
    const v = scene();
    const p = new SharedGoddessPlanner();
    expect(() => p.plan(v, [seat(1), seat(1)], 0)).toThrow(/duplicate/);
    submit(p, v, [seat(1)]);
    expect(() => p.plan({ ...v, tick: 1 }, [seat(2, { ...profile, capacity: 3 })], 0)).toThrow(
      /version\/capacity/,
    );
    expect(() => p.plan({ ...v, tick: 1 }, [seat(2, { ...profile, version: 2 })], 0)).toThrow(
      /version\/capacity/,
    );
    expect(() =>
      createProfiledGoddess(
        5,
        { ...profile, params: { ...profile.params, reactMinSeconds: 0 } },
        1,
      ),
    ).toThrow(/nonzero/);
  });
});

describe("admission before real judgment", () => {
  const budget = (commands: number, loot = 100): GoddessBudget => ({
    commands,
    loot,
    capacityReason: "shared_capacity",
  });
  it("does not advance a pending purchase when slots are unavailable", () => {
    const decisions: GoddessDecision[] = [];
    const bot = createProfiledGoddess(9, profile, 1, (d) => decisions.push(d));
    const v = scene();
    expect(bot.actWithBudget(v, budget(0))).toEqual([]);
    expect(bot.actWithBudget({ ...v, tick: 100 }, budget(1))).toEqual([]); // first decision after admission
    expect(bot.actWithBudget({ ...v, tick: 110 }, budget(0))).toEqual([]); // ready but not admitted
    expect(bot.actWithBudget({ ...v, tick: 111 }, budget(1))[0]?.type).toBe(CommandType.Buy);
    expect(bot.actWithBudget({ ...v, tick: 112 }, budget(1))).toEqual([]);
    expect(decisions.some((d) => d.purpose === "shared_capacity")).toBe(true);
  });
  it("holds back a purchase when another owned seat has reserved the visible TP", () => {
    const decisions: GoddessDecision[] = [];
    const bot = createProfiledGoddess(9, profile, 1, (d) => decisions.push(d));
    const v = scene();
    expect(bot.actWithBudget(v, budget(1, 30))).toEqual([]);
    expect(decisions.some((d) => d.purpose === "shared_tp")).toBe(true);
    expect(bot.actWithBudget({ ...v, tick: 10 }, budget(1))).toEqual([]);
    expect(bot.actWithBudget({ ...v, tick: 20 }, budget(1))[0]?.type).toBe(CommandType.Buy);
  });
  it("legacy and unlimited budgeted basic decisions match under the same public inputs", () => {
    const params = { ...profile.params, squad: 1 };
    const old = createGoddess(9, params);
    const budgeted = createGoddess(9, params);
    const v = scene();
    for (let tick = 0; tick < 200; tick++)
      expect(budgeted.actWithBudget({ ...v, tick }, budget(30))).toEqual(old.act({ ...v, tick }));
  });
  it("keeps the last holder home and permits a near-equal alternative instead of redundant attack", () => {
    const base = scene(4);
    const nest = (id: number, x: number, y: number) => ({
      id,
      pos: { x, y },
      small: false,
      open: true,
      opens_at: 0,
      hp: 100,
      max_hp: 100,
    });
    const v: View = {
      ...base,
      squad_limit: 1,
      loot: 0,
      nests: [nest(1, 1000, 0), nest(2, 1000, 20)],
      adventurers: base.adventurers.map((a) => ({ ...a, attack: 100 })),
    };
    const plain = createProfiledGoddess(9, profile, 1);
    const coordinated = createProfiledGoddess(9, { ...profile, coordinate: true }, 1);
    const planned = {
      ...budget(1, 0),
      plannedPoints: new Map([[2, v.nests[0]!.pos]]),
      ownedSeats: [1, 2],
    };
    plain.actWithBudget(v, budget(1, 0));
    coordinated.actWithBudget(v, planned);
    expect(plain.actWithBudget({ ...v, tick: 10 }, budget(1, 0))[0]?.point).toEqual(
      v.nests[0]!.pos,
    );
    expect(coordinated.actWithBudget({ ...v, tick: 10 }, planned)[0]?.point).toEqual(
      v.nests[1]!.pos,
    );
    // When the other 3 are already ordered away by this identity, the last
    // holder is no longer entitled to start a raid on the old start View.
    const holder = createProfiledGoddess(9, { ...profile, coordinate: true }, 1);
    const noGuard = {
      ...planned,
      ownedSeats: [1, 2, 3, 4],
      plannedPoints: new Map([2, 3, 4].map((q) => [q, v.nests[0]!.pos])),
    };
    holder.actWithBudget(v, noGuard);
    expect(holder.actWithBudget({ ...v, tick: 10 }, noGuard)).toEqual([]);
  });
  it("same reaction and capacity allow naive low-value technique versus situational waiting", () => {
    const base = scene(1);
    const offer = {
      job: "ranger",
      remaining_ticks: 0,
      ready: true,
      target_count: 1,
      effective_total: 100,
    } as const;
    const v: View = {
      ...base,
      loot: 0,
      adventurers: base.adventurers.map((a) => ({ ...a, job: "ranger", attack: 100 })),
      squads: base.squads.map((q) => ({ ...q, job: "ranger", ultimate: offer })),
    };
    const naive = createProfiledGoddess(9, profile, 1);
    const deliberate = createProfiledGoddess(9, { ...profile, ultimate: "situational" }, 1);
    expect(naive.actWithBudget(v, budget(1, 0))).toEqual([]);
    expect(deliberate.actWithBudget(v, budget(1, 0))).toEqual([]);
    expect(naive.actWithBudget({ ...v, tick: 10 }, budget(1, 0))[0]?.type).toBe(
      CommandType.Ultimate,
    );
    expect(deliberate.actWithBudget({ ...v, tick: 10 }, budget(1, 0))).toEqual([]);
    const cooling: View = {
      ...v,
      tick: 11,
      squads: v.squads.map((q) => ({
        ...q,
        ultimate: { ...offer, ready: false, remaining_ticks: 50 },
      })),
    };
    naive.actWithBudget(cooling, budget(0, 0));
    expect(naive.actWithBudget({ ...v, tick: 100 }, budget(1, 0))).toEqual([]);
    expect(naive.actWithBudget({ ...v, tick: 110 }, budget(1, 0))[0]?.type).toBe(
      CommandType.Ultimate,
    );
  });
});
