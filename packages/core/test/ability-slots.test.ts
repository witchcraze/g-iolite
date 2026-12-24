import { describe, expect, it } from "vitest";
import {
  CommandType,
  Condition,
  EffectKind,
  NodeName,
  Tag,
  defaultSetup,
  newSim,
  runSim,
  validateSetup,
  type Effect,
  type Setup,
} from "../src/index.js";
import {
  applyEffectToStats,
  createEmptyAdvStats,
  hitDamage,
  type AdvStats,
} from "../src/effects.js";

const trial: Setup = {
  ...defaultSetup(),
  unlocked: { ...defaultSetup().unlocked, jobs: ["warrior", "ranger", "archmage"] },
  squad_jobs: ["ranger", "archmage", "ranger"],
  start: [
    { squad: 1, job: "warrior" },
    { squad: 1, job: "ranger" },
  ],
  ability_slots: { ranger: 2, archmage: 3 },
  abilities: [
    { job: "warrior", ability: "snipe" },
    { job: "ranger", ability: "snipe" },
    { job: "ranger", ability: "pin" },
    { job: "archmage", ability: "fireball" },
    { job: "archmage", ability: "burst" },
    { job: "archmage", ability: "quick_cast" },
  ],
  tuning: { start_loot: 600 },
};

describe("opt-in per-job ability capacities (#184)", () => {
  it("accepts multi-slot jobs, rejects missing slots, overflow, same-job duplicates, locked and unknown assets", () => {
    expect(validateSetup(trial)).toEqual([]);
    const { ability_slots, ...legacy } = trial;
    expect(ability_slots).toEqual({ ranger: 2, archmage: 3 });
    expect(validateSetup(legacy).join("\n")).toMatch(/has two abilities/);
    expect(
      validateSetup({
        ...trial,
        abilities: [...trial.abilities, { job: "ranger", ability: "charge" }],
      }).join("\n"),
    ).toMatch(/exceeds ability_slots/);
    expect(
      validateSetup({
        ...trial,
        abilities: [...trial.abilities, { job: "ranger", ability: "snipe" }],
      }).join("\n"),
    ).toMatch(/twice/);
    expect(
      validateSetup({ ...trial, ability_slots: { mage: 2, nonexistent: 1 } }).join("\n"),
    ).toMatch(/not unlocked[\s\S]*unknown job/);
    for (const cap of [0, 4, 1.5, "2", null]) {
      expect(
        validateSetup({ ...trial, ability_slots: { ranger: cap } as Setup["ability_slots"] }).join(
          "\n",
        ),
      ).toMatch(/integer from 1 to 3/);
    }
    for (const cap of [null, 2, []]) {
      expect(
        validateSetup({ ...trial, ability_slots: cap as unknown as Setup["ability_slots"] }).join(
          "\n",
        ),
      ).toMatch(/must be an object/);
    }
    expect(
      validateSetup({ ...trial, abilities: [{ job: "ranger", ability: "unknown" }] }).join("\n"),
    ).toMatch(/unknown ability/);
    expect(
      validateSetup({
        ...trial,
        unlocked: {
          ...trial.unlocked,
          abilities: trial.unlocked.abilities.filter((a) => a !== "snipe"),
        },
      }).join("\n"),
    ).toMatch(/not unlocked/);
  });

  it("applies abilities by the actual member job, including a mixed start and a second squad of that job", () => {
    const sim = newSim({ seed: 1, setup: trial });
    sim.step([
      { tick: 0, type: CommandType.Buy, squad: 2, node: NodeName.Deploy },
      { tick: 0, type: CommandType.Buy, squad: 3, node: NodeName.Deploy },
    ]);
    const core = sim as unknown as { st: AdvStats[]; computeStats(): void };
    core.computeStats();
    expect(sim.view().adventurers.map((a) => a.job)).toEqual([
      "warrior",
      "ranger",
      "archmage",
      "ranger",
    ]);
    const [warrior, ranger, archmage, ranger2] = core.st;
    expect(hitDamage(100, warrior!, Tag.Nest)).toBe(200);
    for (const stats of [ranger!, ranger2!]) {
      expect(hitDamage(100, stats, Tag.Nest)).toBe(240);
      expect(stats.slowPct).toBe(50);
      expect(stats.slowTicks).toBe(20);
    }
    expect(archmage!.splashPct).toBe(115);
    expect(archmage!.splashR).toBe(85);
    expect(archmage!.burstPct).toBe(30);
    expect(archmage!.quickPct).toBe(3);
  });

  it("uses a canonical effect order, owns the replay's capacity map, and retains legacy one-slot results", () => {
    const input = structuredClone(trial);
    const a = newSim({ seed: 1, setup: input });
    (input.ability_slots as Record<string, number>).archmage = 1;
    expect(a.replay().setup.ability_slots).toEqual(trial.ability_slots);
    const b = newSim({
      seed: 1,
      setup: {
        ...trial,
        abilities: [...trial.abilities].reverse(),
        ability_slots: { archmage: 3, ranger: 2 },
      },
    });
    const commands = [
      { tick: 0, type: CommandType.Buy, squad: 2, node: NodeName.Deploy },
      { tick: 0, type: CommandType.Buy, squad: 3, node: NodeName.Deploy },
    ];
    a.step(commands);
    b.step(commands);
    while (!a.over() && !b.over()) {
      a.step([]);
      b.step([]);
    }
    expect(a.result()).toEqual(b.result());
    const legacy = defaultSetup();
    expect(runSim({ seed: 1, setup: { ...legacy, ability_slots: { warrior: 1 } } })).toEqual(
      runSim({ seed: 1, setup: legacy }),
    );
  }, 20_000);

  it("does not silently discard a third or later tagged damage effect", () => {
    const stats = createEmptyAdvStats();
    const damage = (amount: number, tag: Effect["tag"]): Effect => ({
      kind: EffectKind.DamageVsTag,
      cond: Condition.Always,
      amount,
      tag,
      radius: 0,
      ticks: 0,
    });
    for (const e of [
      damage(10, Tag.Nest),
      damage(20, Tag.Boss),
      damage(30, Tag.Nest),
      damage(40, Tag.Nest),
    ]) {
      applyEffectToStats(stats, e, { v: 0 });
    }
    expect(hitDamage(100, stats, Tag.Nest)).toBe(180);
    expect(hitDamage(100, stats, Tag.Boss)).toBe(120);
    stats.vsTagCount = 0;
    applyEffectToStats(stats, damage(15, Tag.Nest), { v: 0 });
    expect(hitDamage(100, stats, Tag.Nest)).toBe(115);
  });
});
