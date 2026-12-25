import { describe, expect, it } from "vitest";
import {
  abilityUpgradeNode,
  CommandType,
  createViewBuffer,
  defaultSetup,
  EV_ADV_HIT_NEST,
  newSim,
  NodeName,
  RejectReason,
  runSim,
  validateSetup,
  type Command,
  type Setup,
  type Sim,
  type Vec,
} from "../src/index.js";
import { tables } from "../src/params.js";
import type { AdvStats } from "../src/effects.js";

const buy = (squad: number, ability: string, tick = 0): Command => ({
  tick,
  squad,
  type: CommandType.Buy,
  node: abilityUpgradeNode(ability),
});
const node = (squad: number, name: string, tick = 0): Command => ({
  tick,
  squad,
  type: CommandType.Buy,
  node: name,
});
function setup(extra: Partial<Setup> = {}): Setup {
  return {
    ...defaultSetup(),
    unlocked: {
      jobs: ["archer", "priest", "mage", "warrior", "saint"],
      abilities: [
        "snipe",
        "quick_cast",
        "heal",
        "blessing",
        "brace",
        "fireball",
        "high_ground",
        "charge",
      ],
    },
    squad_jobs: ["archer", "archer", "priest"],
    start: [
      { squad: 1, job: "archer" },
      { squad: 2, job: "archer" },
    ],
    squad_limit: 3,
    ability_slots: { archer: 3 },
    abilities: [
      { job: "archer", ability: "snipe" },
      { job: "archer", ability: "quick_cast" },
      { job: "archer", ability: "high_ground" },
      { job: "priest", ability: "heal" },
    ],
    ability_levels: { snipe: 3, quick_cast: 3, high_ground: 3, heal: 1 },
    ability_tp_trial: true,
    no_boss: true,
    tuning: { start_loot: 10000, spawn_per_window: 0, loot_per_tick: 0 },
    ...extra,
  };
}
interface Inner {
  advs: {
    pos: Vec;
    hp: number;
    maxHP: number;
    downed: boolean;
    arrived: boolean;
    reviveAt: number;
    stage: number;
  }[];
  st: AdvStats[];
  takenPM: number[];
  nearRange: number;
  topAdvSpeed: number;
  nests: { pos: Vec; hp: number; open: boolean }[];
  enemies: { hp: number; maxHP: number; nextEscort: number }[];
  addEnemy(kind: number, stage: number, pos: Vec): number;
  computeStats(): void;
}
const inner = (s: Sim) => s as unknown as Inner;
const offer = (s: Sim, q: number, ability: string) =>
  s.view().squads[q - 1]!.ability_upgrades?.find((r) => r.ability === ability);
const reasons = (s: Sim) => s.result().record.rejected.map((r) => r.reason);

describe("run-local ability TP purchases (#477)", () => {
  it("requires explicit positive MP trial input and retains the old MP-only result/hash", () => {
    const trial = setup();
    const { ability_tp_trial: flag, ...mpOnly } = trial;
    expect(flag).toBe(true);
    expect(validateSetup({ ...trial, ability_levels: { snipe: 0 } })).toContain(
      "core: setup: ability_tp_trial requires a positive ability_levels purchase",
    );
    expect(validateSetup({ ...trial, ability_tp_trial: "yes" as unknown as boolean })).not.toEqual(
      [],
    );
    const a = newSim({ seed: 1, setup: mpOnly });
    const b = newSim({ seed: 1, setup: trial });
    const c = newSim({ seed: 1, setup: { ...mpOnly, ability_tp_trial: false } });
    for (let i = 0; i < 100; i++) {
      a.step();
      b.step();
      c.step();
    }
    expect(a.result()).toEqual(b.result());
    expect(a.result()).toEqual(c.result());
    expect(a.replay()).toEqual(c.replay());
    expect(b.replay().setup.ability_tp_trial).toBe(true);
    expect(a.view().squads.every((q) => q.ability_upgrades === undefined)).toBe(true);
    expect(offer(b, 1, "snipe")?.level).toBe(0);
    a.step([buy(1, "snipe", 100)]);
    expect(reasons(a)).toEqual([RejectReason.UnknownNode]);
    expect(a.result().record.commands_accepted).toBe(0);
  });

  it("prioritizes current TP, same-tick level and cap without consuming rejected commands", () => {
    const sim = newSim({
      seed: 1,
      setup: setup({ tuning: { start_loot: 20, spawn_per_window: 0, loot_per_tick: 0 } }),
    });
    expect(offer(sim, 1, "snipe")).toMatchObject({ level: 0, cap: 4, next_cost: 4, ready: true });
    expect(offer(sim, 3, "heal")).toMatchObject({
      level: 0,
      cap: 2,
      ready: false,
      reason: RejectReason.Undeployed,
    });
    sim.step([
      buy(3, "heal"),
      buy(1, "heal"),
      buy(1, "snipe"),
      buy(1, "snipe"),
      buy(1, "snipe"),
      buy(2, "snipe"),
    ]);
    expect(reasons(sim)).toEqual([
      RejectReason.Undeployed,
      RejectReason.AbilityUpgradeNotEquipped,
      RejectReason.NoLoot,
      RejectReason.NoLoot,
    ]);
    expect(sim.result().record.commands_accepted).toBe(2);
    expect(sim.view().loot).toBe(0);
    expect(offer(sim, 1, "snipe")).toMatchObject({
      level: 2,
      next_cost: 36,
      reason: RejectReason.NoLoot,
    });
    expect(offer(sim, 2, "snipe")).toMatchObject({
      level: 0,
      next_cost: 4,
      reason: RejectReason.NoLoot,
    });
  });

  it("rejects malformed and capped commands, then reopens the minute without losing paid levels", () => {
    const sim = newSim({
      seed: 1,
      setup: setup({
        tuning: { start_loot: 10000, commands_per_min: 2, spawn_per_window: 0, loot_per_tick: 0 },
      }),
    });
    sim.step([
      { ...buy(1, "snipe"), node: 123 as unknown as string },
      { ...buy(1, "snipe"), node: {} as unknown as string },
      { ...buy(1, "snipe"), point: { x: 0, y: 0 } },
      buy(1, "unknown"),
      buy(1, "snipe"),
      buy(1, "snipe"),
      buy(1, "snipe"),
    ]);
    expect(reasons(sim)).toEqual([
      RejectReason.UnknownNode,
      RejectReason.UnknownNode,
      RejectReason.AbilityUpgradeInvalidPayload,
      RejectReason.UnknownNode,
      RejectReason.CommandCap,
    ]);
    expect(sim.view().commands_used).toBe(2);
    expect(offer(sim, 1, "snipe")).toMatchObject({
      level: 2,
      next_cost: 36,
      ready: false,
      reason: RejectReason.CommandCap,
    });
    while (sim.tick() < 600) sim.step();
    sim.step([buy(1, "snipe", 600), buy(1, "snipe", 600), buy(1, "snipe", 600)]);
    expect(offer(sim, 1, "snipe")).toMatchObject({
      level: 4,
      next_cost: 0,
      ready: false,
      reason: RejectReason.AbilityUpgradeMax,
    });
    expect(reasons(sim).at(-1)).toBe(RejectReason.AbilityUpgradeMax);
    expect(sim.result().record.commands_accepted).toBe(4);
    expect(
      sim.result().record.loot_spent.find((r) => r.node === abilityUpgradeNode("snipe")),
    ).toEqual({ node: abilityUpgradeNode("snipe"), count: 4, loot_centi: 12000 });
  });

  it("keeps content/deploy spend rows and canonical ability order independent of purchase order", () => {
    const sim = newSim({ seed: 1, setup: setup() });
    sim.step([
      buy(1, "quick_cast"),
      buy(1, "snipe"),
      node(3, NodeName.Deploy),
      node(1, NodeName.Recruit),
      node(1, NodeName.Upgrade),
      buy(3, "heal"),
    ]);
    expect(sim.result().record.loot_spent.map((r) => r.node)).toEqual([
      ...tables.nodes.map((r) => r.name),
      NodeName.Deploy,
      abilityUpgradeNode("snipe"),
      abilityUpgradeNode("quick_cast"),
      abilityUpgradeNode("heal"),
    ]);
    expect(reasons(sim)).toEqual([]);
    expect(offer(sim, 3, "heal")).toMatchObject({ level: 1, cap: 2 });
    expect(offer(sim, 2, "snipe")?.level).toBe(0);
    const c = inner(sim);
    c.computeStats();
    expect(c.st[0]!.vsTag0?.amount).toBe(135);
    expect(c.st[1]!.vsTag0?.amount).toBe(115);
    expect(c.st[3]!.vsTag0?.amount).toBe(135); // recruit in same squad
    c.advs[0]!.downed = true;
    c.advs[0]!.hp = 0;
    c.advs[0]!.reviveAt = 500;
    sim.step([node(1, NodeName.Revive, 1)]);
    c.computeStats();
    expect(c.advs[0]!.downed).toBe(false);
    expect(c.st[0]!.vsTag0?.amount).toBe(135);
    expect(offer(newSim({ seed: 1, setup: setup() }), 1, "snipe")?.level).toBe(0);
  });

  it("uses the complete resolved row on actual same-tick tagged hit, including later stage growth", () => {
    function hit(level: number, upgrades: number) {
      const hits: number[] = [];
      const st = setup({
        squad_jobs: ["archer"],
        start: [{ squad: 1, job: "archer" }],
        abilities: [{ job: "archer", ability: "snipe" }],
      });
      const s = newSim({ seed: 1, setup: st }, (_tick, kind, _a, _target, damage) => {
        if (kind === EV_ADV_HIT_NEST) hits.push(damage);
      });
      const g = s.view().guild;
      inner(s).nests[0]!.pos = { x: g.x + 120, y: g.y };
      s.step([
        ...Array.from({ length: upgrades }, () => node(1, NodeName.Upgrade)),
        ...Array.from({ length: level }, () => buy(1, "snipe")),
      ]);
      expect(reasons(s)).toEqual([]);
      return { hit: hits[0], attack: s.view().adventurers[0]!.attack };
    }
    expect(hit(0, 0)).toEqual({ hit: 161, attack: 75 });
    expect(hit(4, 0)).toEqual({ hit: 221, attack: 75 });
    const grown = hit(4, 5);
    expect(grown.hit).toBe(Math.trunc((grown.attack * 295) / 100));
    expect(grown.attack).toBeGreaterThan(75);
  });

  it("retains the MP-only conservative bounds, refreshes view range/interval and reuses/reset buffers", () => {
    const sim = newSim({ seed: 1, setup: setup() });
    const c = inner(sim);
    const bound = [c.nearRange, c.topAdvSpeed];
    const old = createViewBuffer();
    expect(sim.viewInto(old)).toEqual(sim.view());
    const first = offer(sim, 1, "snipe")!;
    expect(first.next_effects?.before[0]?.amount).toBe(115);
    expect(first.next_effects?.after[0]?.amount).toBe(135);
    // Even a consumer ignoring the readonly contract cannot change combat data.
    Object.assign(first.next_effects!.after[0]!, { amount: 999 });
    expect(offer(sim, 1, "snipe")!.next_effects?.after[0]?.amount).toBe(135);
    sim.step([
      ...Array.from({ length: 4 }, () => buy(1, "high_ground")),
      ...Array.from({ length: 4 }, () => buy(1, "quick_cast")),
      ...Array.from({ length: 4 }, () => node(1, NodeName.Upgrade)),
    ]);
    expect(reasons(sim)).toEqual([]);
    c.computeStats();
    expect([c.nearRange, c.topAdvSpeed]).toEqual(bound);
    expect(c.st[0]!.rng).toBe(345);
    expect(c.st[0]!.quickPct).toBe(5);
    expect(sim.view().adventurers[0]!.interval).toBe(c.st[0]!.interval);
    expect(sim.viewInto(old)).toEqual(sim.view());
    expect(offer(sim, 1, "quick_cast")!.next_effects).toBeUndefined();
    expect(first.next_effects?.before[0]?.amount).toBe(115);
    const plain = newSim({ seed: 1, setup: defaultSetup() });
    expect(plain.viewInto(old)).toEqual(plain.view());
    expect(plain.viewInto(old).squads.every((q) => !Object.hasOwn(q, "ability_upgrades"))).toBe(
      true,
    );
  });

  it("preserves tags, splash and maximum healing/aura/mitigation under per-squad growth", () => {
    const s = newSim({
      seed: 1,
      setup: setup({
        squad_jobs: ["mage", "saint", "warrior"],
        start: ["mage", "saint", "warrior"].map((job, i) => ({ job, squad: i + 1 })),
        ability_slots: { saint: 2 },
        abilities: [
          { job: "mage", ability: "fireball" },
          { job: "saint", ability: "heal" },
          { job: "saint", ability: "blessing" },
          { job: "warrior", ability: "brace" },
        ],
        ability_levels: { fireball: 3, heal: 3, blessing: 3, brace: 3 },
      }),
    });
    s.step(
      ["fireball", "heal", "blessing", "brace"].flatMap((a, i) =>
        Array.from({ length: 4 }, () => buy(i === 0 ? 1 : i === 3 ? 3 : 2, a)),
      ),
    );
    expect(reasons(s)).toEqual([]);
    const c = inner(s);
    const g = s.view().guild;
    c.advs.forEach((a, i) => {
      a.pos = { x: g.x + i * 10, y: g.y };
    });
    c.advs[2]!.pos = { ...g };
    c.advs[2]!.arrived = true;
    c.computeStats();
    expect(c.st[0]!.splashPct).toBe(127); // innate 40 + effective fireball 87
    expect(c.st[1]!.healPct).toBe(160); // innate maximum, purchased heal remains masked
    expect(c.st[2]!.takenPM).toBe(310); // brace 69%; aura applied independently
    expect(c.takenPM[0]).toBe(850); // broad saint native aura, not Warrior-only blessing
    expect(c.takenPM[2]).toBe(201); // brace × 65% Warrior blessing
  });

  it.each([1, 101])("replays ordered accepted and rejected commands exactly (seed %i)", (seed) => {
    const st = setup({ tuning: { start_loot: 1000, spawn_per_window: 5, loot_per_tick: 0 } });
    const sim = newSim({ seed, setup: st });
    sim.step([
      buy(1, "snipe"),
      buy(2, "snipe"),
      buy(3, "heal"),
      node(3, NodeName.Deploy),
      buy(3, "heal"),
    ]);
    sim.step([buy(2, "snipe", 1), buy(1, "quick_cast", 1), node(1, NodeName.Upgrade, 1)]);
    while (!sim.over()) sim.step();
    expect(runSim({ seed, setup: sim.replay().setup }, sim.inputs())).toEqual(sim.result());
  });
});
