import {
  CommandType,
  NodeName,
  abilityUpgradeNode,
  defaultSetup,
  newSim,
  type Command,
  type View,
} from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import { chooseAbilityTpPurchase } from "../src/abilityPurchase.js";
import {
  APPRENTICE_GODDESS,
  SharedGoddessPlanner,
  type GoddessBudget,
  type GoddessProfile,
  type SharedGoddessSeat,
} from "../src/index.js";

function scene(): View {
  const setup = {
    ...defaultSetup(),
    squad_jobs: ["archer", "mage", "priest"],
    start: ["archer", "mage", "priest"].map((job, i) => ({ job, squad: i + 1 })),
    abilities: [
      { job: "archer", ability: "snipe" },
      { job: "mage", ability: "fireball" },
      { job: "priest", ability: "heal" },
    ],
    ability_levels: { snipe: 3, fireball: 3, heal: 3 },
    ability_tp_trial: true,
    tuning: { start_loot: 100 },
  };
  const v = newSim({ seed: 1, setup }).view();
  const point = v.guild;
  return {
    ...v,
    loot: 100,
    recruit_cost: 90,
    revive_cost: 25,
    nests: [],
    enemies: [],
    markers: [],
    apexes: [],
    squads: v.squads.map((s) => ({ ...s, point, upgrade_cost: 50 })),
    adventurers: v.adventurers.map((a) => ({ ...a, pos: point })),
  };
}

function node(v: View, squad: number, loot = v.loot, owned: readonly number[] = [squad]) {
  return chooseAbilityTpPurchase(v, squad, loot, 100, owned)?.cmd.node;
}

function nest(v: View): View {
  return {
    ...v,
    nests: [{ id: 1, small: true, pos: v.guild, open: true, opens_at: 0, hp: 1000, max_hp: 1000 }],
  };
}

describe("explicit TP purchase trial selection (#478)", () => {
  it("chooses tagged and group investment only when the visible demand supports it", () => {
    const v = scene();
    expect(node(v, 1)).not.toBe(abilityUpgradeNode("snipe"));
    expect(node(nest(v), 1)).toBe(abilityUpgradeNode("snipe"));
    expect(node(v, 2)).not.toBe(abilityUpgradeNode("fireball"));
    const enemies = Array.from({ length: 4 }, (_, i) => ({
      id: i + 1,
      kind: "normal",
      stage: 0,
      hp: 50,
      max_hp: 50,
      pos: { x: v.guild.x + i, y: v.guild.y },
    }));
    expect(node({ ...v, enemies: enemies.slice(0, 1) }, 2)).not.toBe(
      abilityUpgradeNode("fireball"),
    );
    expect(node({ ...v, enemies }, 2)).toBe(abilityUpgradeNode("fireball"));
  });

  it("skips nonchanging, unavailable, unowned/masked offers instead of treating a cheap quote as value", () => {
    const v = nest(scene());
    const first = v.squads[0]!;
    const offer = first.ability_upgrades![0]!;
    for (const patch of [
      { effect_changes: false },
      { ready: false },
      { next_effects: undefined },
    ]) {
      const bad = {
        ...v,
        squads: [{ ...first, ability_upgrades: [{ ...offer, ...patch }] }, ...v.squads.slice(1)],
      };
      expect(node(bad, 1)).not.toBe(offer.node);
    }
    expect(
      node(
        {
          ...v,
          adventurers: v.adventurers.map((a) => (a.squad === 1 ? { ...a, job: "warrior" } : a)),
        },
        1,
      ),
    ).not.toBe(offer.node);
    // Priest's intrinsic healing coefficient dominates the equipped heal quote.
    expect(node({ ...v, adventurers: v.adventurers.map((a) => ({ ...a, hp: 1 })) }, 3)).not.toBe(
      abilityUpgradeNode("heal"),
    );
    const notTrial = {
      ...v,
      squads: [{ ...first, ability_upgrades: undefined }, ...v.squads.slice(1)],
    };
    expect(node(notTrial, 1)).toBeUndefined();
  });

  it("keeps the next assigned deployment reserve and uses the existing sequential deploy quote", () => {
    const v = nest(scene());
    const pending = {
      ...v,
      loot: 31,
      next_deploy_squad: 3,
      deploy_cost: 30,
      squads: [...v.squads.slice(0, 2), { ...v.squads[2]!, deployed: false, members: 0 }],
      adventurers: v.adventurers.filter((a) => a.squad !== 3),
    };
    expect(node(pending, 1, 31, [1, 2, 3])).toBeUndefined();
    expect(node(pending, 1, 31, [1])).toBe(abilityUpgradeNode("snipe"));
    expect(node(pending, 3, 31, [1, 2, 3])).toBe(NodeName.Deploy);
  });

  it("sees a real crisis revival quote but does not pay for a nearly due natural revive", () => {
    const v = scene();
    const lost = {
      ...v,
      squads: [{ ...v.squads[0]!, downed: 1 }, ...v.squads.slice(1)],
      adventurers: v.adventurers.map((a) =>
        a.squad === 1 ? { ...a, downed: true, hp: 0, revive_at: v.tick + 100 } : a,
      ),
    };
    expect(node(lost, 1)).toBe(NodeName.Revive);
    expect(
      node(
        {
          ...lost,
          adventurers: lost.adventurers.map((a) =>
            a.squad === 1 ? { ...a, revive_at: v.tick + 1 } : a,
          ),
        },
        1,
      ),
    ).not.toBe(NodeName.Revive);
  });
});

describe("ability TP quote reservations in shared planner (#478)", () => {
  const profile: GoddessProfile = {
    id: "trial_ability_tp",
    version: 1,
    capacity: 2,
    params: { ...APPRENTICE_GODDESS, abilityTpPurchase: true },
    ultimate: "immediate",
    coordinate: false,
  };
  function seat(
    squad: number,
    node: string,
    p = profile,
    observe?: (b: GoddessBudget) => void,
  ): SharedGoddessSeat {
    return {
      squad,
      profile: p,
      bot: {
        act: () => {
          throw new Error("shared planner required");
        },
        actWithBudget(v, b) {
          observe?.(b);
          const cost =
            node === NodeName.Revive
              ? v.revive_cost
              : (v.squads[squad - 1]?.ability_upgrades?.find((r) => r.node === node)?.next_cost ??
                0);
          return b.commands > 0 && b.loot >= cost
            ? [{ tick: v.tick, type: CommandType.Buy, squad, node }]
            : [];
        },
      },
    };
  }

  it("reserves quoted ability and revive TP before a peer proposes, with actual submission capacity", () => {
    const v = { ...scene(), loot: 30 };
    const seen: number[] = [];
    const seats = [
      seat(1, NodeName.Revive),
      seat(2, abilityUpgradeNode("fireball"), profile, (b) => seen.push(b.loot)),
      seat(3, abilityUpgradeNode("heal"), profile, (b) => seen.push(b.loot)),
    ];
    const planner = new SharedGoddessPlanner();
    const plan = planner.plan(v, seats, 0);
    expect(seen).toEqual([5, 1]);
    expect(plan.commands.map((r) => r.command.node)).toEqual([
      NodeName.Revive,
      abilityUpgradeNode("fireball"),
    ]);
    // A rejected submission is still a submitted command: capacity cannot be minted.
    planner.commit(plan, new Set(plan.commands.map((r) => r.command)));
    const next = planner.plan({ ...v, tick: 1 }, seats, 0);
    expect(next.commands).toEqual([]);
    planner.commit(next, new Set());
  });

  it("subtracts earlier TP quotes only for the opt-in trial and keeps legacy reservations", () => {
    const v = { ...scene(), loot: 6 };
    const earlier: Command[] = [
      { tick: v.tick, type: CommandType.Buy, squad: 1, node: abilityUpgradeNode("snipe") },
    ];
    const trial = new SharedGoddessPlanner().plan(
      v,
      [seat(2, abilityUpgradeNode("fireball"))],
      1,
      earlier,
    );
    expect(trial.commands).toEqual([]);
    const legacy: GoddessProfile = { ...profile, id: "legacy", params: APPRENTICE_GODDESS };
    const old = new SharedGoddessPlanner().plan(
      v,
      [seat(2, abilityUpgradeNode("fireball"), legacy)],
      1,
      earlier,
    );
    // Old profiled bots do not emit these ability commands; the planner's
    // preexisting reservation semantics are unchanged for them regardless.
    expect(old.commands).toHaveLength(1);
  });
});
