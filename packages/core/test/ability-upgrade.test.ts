import { describe, expect, it } from "vitest";
import { resolveAbilityGrowth } from "../src/ability-growth.js";
import {
  AbilityUpgradeReject,
  abilityUpgradeIndex,
  abilityUpgradeNode,
  planAbilityUpgrade,
} from "../src/ability-upgrade.js";
import { CommandType, NodeName, RejectReason, type Command } from "../src/command.js";
import { abilityIndex, jobIndex } from "../src/content/index.js";
import { tables } from "../src/params.js";

const snipe = abilityIndex(tables, "snipe");
const heal = abilityIndex(tables, "heal");
const archer = jobIndex(tables, "archer");
const priest = jobIndex(tables, "priest");
const unlocked = tables.abilities.map((a) => a.name);

function setup(mp: number) {
  const result = resolveAbilityGrowth(tables.abilities, unlocked, { snipe: mp });
  if (!result.ok) throw new Error(result.errors.join(", "));
  return {
    squadJob: [archer, priest, archer],
    abilityOf: tables.jobs.map((_, job) =>
      job === archer ? [snipe] : job === priest ? [heal] : [],
    ),
    abilityGrowth: result.abilities,
  };
}

function buy(squad = 1, node = abilityUpgradeNode("snipe")): Command {
  return { type: CommandType.Buy, squad, node, tick: 7 };
}

describe("TP ability upgrade plan candidate (#477)", () => {
  it("routes exact stable ability IDs without changing legacy purchases", () => {
    expect(abilityUpgradeIndex(abilityUpgradeNode("snipe"))).toBe(snipe);
    for (const raw of [123, {}, null, []]) {
      expect(abilityUpgradeIndex(raw as unknown as string)).toBeUndefined();
    }
    for (const node of Object.values(NodeName)) {
      expect(abilityUpgradeIndex(node)).toBeUndefined();
      expect(planAbilityUpgrade(setup(1), [], 1, 1000, buy(1, node))).toBeUndefined();
    }
    for (const node of [
      "ability_upgrade:",
      "ability_upgrade:1",
      "ability_upgrade:snipe:",
      "ability_upgrade:__proto__",
    ]) {
      expect(abilityUpgradeIndex(node)).toBe(-1);
      expect(planAbilityUpgrade(setup(1), [], 1, 1000, buy(1, node))).toEqual({
        reason: RejectReason.UnknownNode,
      });
    }
    expect(
      planAbilityUpgrade(setup(1), [], 1, 1000, { ...buy(), type: CommandType.Move }),
    ).toBeUndefined();
  });

  it("rejects malformed scope, point payload and non-formation equipment", () => {
    for (const squad of [0, 4, 1.5, Infinity, NaN]) {
      expect(planAbilityUpgrade(setup(1), [], 1, 1000, buy(squad))).toEqual({
        reason: RejectReason.UnknownSquad,
      });
    }
    expect(planAbilityUpgrade(setup(1), [], 1, 1000, { ...buy(), point: { x: 0, y: 0 } })).toEqual({
      reason: AbilityUpgradeReject.InvalidPayload,
    });
    expect(planAbilityUpgrade(setup(1), [], 1, 1000, buy(2))).toEqual({
      reason: AbilityUpgradeReject.NotEquipped,
    });
  });

  it("exposes the true next cost/cap, including undeployed, locked and max", () => {
    expect(planAbilityUpgrade(setup(1), [], 0, 1000, buy())).toEqual({
      reason: RejectReason.Undeployed,
      quote: { ability: snipe, node: abilityUpgradeNode("snipe"), level: 0, cap: 2, nextCost: 4 },
    });
    expect(planAbilityUpgrade(setup(0), [], 1, 1000, buy())).toMatchObject({
      reason: AbilityUpgradeReject.Locked,
      quote: { level: 0, cap: 0, nextCost: 0 },
    });
    const levels = tables.abilities.map((_, i) => (i === snipe ? 2 : 0));
    expect(planAbilityUpgrade(setup(1), [levels], 1, 10000, buy())).toMatchObject({
      reason: AbilityUpgradeReject.Max,
      quote: { level: 2, cap: 2, nextCost: 0 },
    });
  });

  it("re-evaluates a same-tick next purchase and keeps each squad independent", () => {
    const st = setup(1);
    const levels = tables.abilities.map(() => 0);
    const state = [levels, undefined, undefined];
    const first = planAbilityUpgrade(st, state, 1, 400, buy());
    expect(first).toMatchObject({ reason: "", quote: { nextCost: 4, level: 0, cap: 2 } });
    expect(levels[snipe]).toBe(0); // pure, no state update or spend by the planner
    expect(planAbilityUpgrade(st, state, 1, 399, buy())).toMatchObject({
      reason: RejectReason.NoLoot,
    });
    levels[snipe] = 1; // caller's accepted update
    expect(planAbilityUpgrade(st, state, 1, 0, buy())).toMatchObject({
      reason: RejectReason.NoLoot,
      quote: { nextCost: 16, level: 1 },
    });
    expect(planAbilityUpgrade(st, state, 1, 1600, buy())).toMatchObject({
      reason: "",
      quote: { nextCost: 16 },
    });
    expect(planAbilityUpgrade(st, state, 1, 400, buy(3))).toMatchObject({
      reason: "",
      quote: { level: 0, nextCost: 4 },
    });
    expect(levels[heal]).toBe(0);
  });
});
