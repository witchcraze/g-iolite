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

describe("#522 limited new-front selection", () => {
  const home = { x: 0, y: 0 },
    first = { x: 1000, y: 0 },
    second = { x: 1500, y: 0 };
  const nest = (id: number, pos: { x: number; y: number }, hp = 100) => ({
    id,
    pos,
    small: false,
    open: true,
    opens_at: 0,
    hp,
    max_hp: hp,
  });
  const v0: View = {
    ...scene(4),
    loot: 0,
    squad_limit: 1,
    nests: [nest(1, first), nest(2, second)],
    adventurers: scene(4).adventurers.map((a) => ({ ...a, attack: 100 })),
    squads: scene(4).squads.map((q, i) => (i === 1 ? { ...q, point: first, order: "run" } : q)),
  };
  const withTick = (v: View, tick: number) => ({ ...v, tick });
  const params = { ...profile.params, leavesHolder: true, maxRaidSeconds: 45 };
  const make = (spread = true, rows?: GoddessDecision[]) =>
    createProfiledGoddess(
      9,
      {
        ...profile,
        coordinate: true,
        params: { ...params, ...(spread ? { disperseCoveredNests: true } : {}) },
      },
      1,
      rows === undefined ? undefined : (r) => rows.push(r),
    );
  const admission = (
    ownedSeats: readonly number[] = [1, 2, 3, 4],
    plannedPoints = new Map<number, { x: number; y: number }>(),
    commands = 1,
  ) => ({
    commands,
    loot: 0,
    capacityReason: "shared_capacity" as const,
    ownedSeats,
    plannedPoints,
  });
  function go(v: View, spread = true, b = admission()) {
    const bot = make(spread);
    expect(bot.actWithBudget(v, b)).toEqual([]);
    return bot.actWithBudget(withTick(v, 10), b);
  }
  const order = (point: { x: number; y: number }, tick = 10) => [
    { tick, type: CommandType.Run, squad: 1, point },
  ];

  it("opens a second viable front beyond the old 10% window, with the same reaction and one own command", () => {
    const trace: GoddessDecision[] = [];
    const candidate = make(true, trace);
    expect(go(v0, false)).toEqual(order(first));
    expect(candidate.actWithBudget(v0, admission())).toEqual([]);
    expect(candidate.actWithBudget(withTick(v0, 9), admission())).toEqual([]);
    expect(candidate.actWithBudget(withTick(v0, 10), admission())).toEqual(order(second));
    expect(
      trace.some(
        (r) =>
          r.purpose === "raid_disperse" && "command" in r && r.command.type === CommandType.Run,
      ),
    ).toBe(true);
  });
  it("retains needed reinforcements, sole objectives, other-ID and downed-peer exclusions", () => {
    const weak = {
      ...v0,
      adventurers: v0.adventurers.map((a) => (a.squad === 2 ? { ...a, attack: 1 } : a)),
    };
    const down = {
      ...v0,
      adventurers: v0.adventurers.map((a) => (a.squad === 2 ? { ...a, downed: true } : a)),
      squads: v0.squads.map((q, i) => (i === 1 ? { ...q, downed: 1 } : q)),
    };
    for (const v of [weak, down, { ...v0, nests: [v0.nests[0]!] }])
      expect(go(v)).toEqual(order(first));
    expect(go(v0, true, admission([1, 3, 4]))).toEqual(order(first));
  });
  it("does not extend viability or total raid travel/time, or leave a guard hole", () => {
    const far = { ...v0, nests: [v0.nests[0]!, nest(2, { x: 5000, y: 0 }, 4000)] };
    const strong = { ...v0, nests: [v0.nests[0]!, nest(2, second, 5000)] };
    const swarm = { ...v0, markers: [{ tick: 20, nest: 2, pos: second, swarm: true, count: 4 }] };
    expect(go(far)).toEqual(order(first));
    expect(go(strong)).toEqual(order(first));
    expect(go(swarm)).toEqual(order(first));
    const danger = {
      ...v0,
      enemies: [{ id: 801, kind: "normal", stage: 1, pos: home, hp: 100000, max_hp: 100000 }],
    };
    expect(go(danger)).toEqual([]);
    const unheld = {
      ...v0,
      squads: v0.squads.map((q, i) =>
        i === 0 ? q : { ...q, point: first, order: "run" as const },
      ),
    };
    expect(go(unheld)).toEqual([]);
  });
  it("does not change a Hikui winner or raid ordinary nests during stopped depth", () => {
    const hikuiPoint = { x: 0, y: 700 };
    const apex = {
      id: 901,
      kind: "fortress",
      tier: 1,
      pos: hikuiPoint,
      hp: 100,
      max_hp: 100,
      present: true,
      appears_at: 0,
    };
    const enemy = { id: 901, kind: "fortress", stage: 1, pos: hikuiPoint, hp: 100, max_hp: 100 };
    const withHikui = { ...v0, apexes: [apex], enemies: [enemy] };
    expect(go(withHikui, false)).toEqual(order(hikuiPoint));
    expect(go(withHikui)).toEqual(order(hikuiPoint));
    expect(go({ ...v0, depth_stopped: true, apexes: [] })).toEqual([]);
    expect(go({ ...withHikui, depth_stopped: true })).toEqual(order(hikuiPoint));
  });
  it("uses tentative same-ID planned orders only while they persist; no confirmed raid after rejection", () => {
    const peerHome = {
      ...v0,
      squads: v0.squads.map((q, i) =>
        i === 1 ? { ...q, point: home, order: "move" as const } : q,
      ),
    };
    const tentative = admission([1, 2, 3, 4], new Map([[2, first]]));
    const c = make();
    expect(c.actWithBudget(peerHome, tentative)).toEqual([]);
    // Peer submission never became actual. Choosing the original nest now
    // changes the pending target, so no early command slips through.
    expect(c.actWithBudget(withTick(peerHome, 10), admission())).toEqual([]);
    expect(c.actWithBudget(withTick(peerHome, 20), admission())).toEqual(order(first, 20));
    expect(go(peerHome, true, tentative)).toEqual(order(second));
    const rejected = make();
    rejected.actWithBudget(v0, admission());
    expect(rejected.actWithBudget(withTick(v0, 10), admission())).toEqual(order(second));
    expect(rejected.actWithBudget(withTick(v0, 11), admission())).toEqual([]);
    expect(rejected.actWithBudget(withTick(v0, 21), admission())).toEqual(order(second, 21));
  });
  it("continues an actual accepted raid, not a constant assignment optimizer, and rechecks capacity", () => {
    const c = make();
    expect(c.actWithBudget(v0, admission([1, 2, 3, 4], new Map(), 0))).toEqual([]);
    expect(c.actWithBudget(withTick(v0, 1), admission())).toEqual([]);
    expect(c.actWithBudget(withTick(v0, 10), admission())).toEqual([]);
    expect(c.actWithBudget(withTick(v0, 11), admission([1, 2, 3, 4], new Map(), 0))).toEqual([]);
    expect(c.actWithBudget(withTick(v0, 12), admission())).toEqual(order(second, 12));
    const actual = {
      ...v0,
      squads: v0.squads.map((q, i) =>
        i === 0
          ? { ...q, point: second, order: "run" as const }
          : i === 1
            ? { ...q, point: home }
            : q,
      ),
    };
    expect(c.actWithBudget(withTick(actual, 13), admission())).toEqual([]);
    expect(c.actWithBudget(withTick(actual, 30), admission())).toEqual([]);
    const gone = { ...actual, nests: [v0.nests[0]!] };
    expect(c.actWithBudget(withTick(gone, 31), admission())).toEqual([]);
    expect(c.actWithBudget(withTick(gone, 41), admission())).toEqual(order(first, 41));
  });
});
