import { describe, expect, it } from "vitest";
import {
  Condition,
  EffectKind,
  JobTier,
  Tag,
  checkContent,
  defaultContent,
  strictUpgrades,
  type ContentSet,
} from "../src/content/index.js";

function cloneContent(s: ContentSet): {
  jobs: ContentSet["jobs"][number][];
  abilities: ContentSet["abilities"][number][];
  nodes: ContentSet["nodes"][number][];
  enemies: ContentSet["enemies"][number][];
} {
  return {
    jobs: s.jobs.map((j) => ({ ...j, effects: j.effects.map((e) => ({ ...e })) })),
    abilities: s.abilities.map((a) => ({ ...a, effects: a.effects.map((e) => ({ ...e })) })),
    nodes: s.nodes.map((n) => ({ ...n })),
    enemies: s.enemies.map((e) => ({ ...e })),
  };
}

describe("content tables and strict-upgrade checks", () => {
  it("passes checkContent on defaultContent with zero errors", () => {
    expect(checkContent(defaultContent())).toEqual([]);
    expect(strictUpgrades(defaultContent())).toEqual([]);
  });

  it("detects a strict-upgrade job", () => {
    const s = cloneContent(defaultContent());
    s.jobs.push({
      name: "super_warrior",
      tier: JobTier.Bronze,
      tag: Tag.Warrior,
      hp: 950,
      attack: 95,
      range: 50,
      interval: 10,
      speed: 14,
      effects: [],
    });
    const upgrades = strictUpgrades(s);
    expect(upgrades.some((m) => m.includes("super_warrior") && m.includes("warrior"))).toBe(true);
    expect(checkContent(s).length).toBeGreaterThan(0);
  });

  it("keeps the original four jobs in the bronze comparison group", () => {
    const jobs = defaultContent().jobs;
    for (const id of ["warrior", "archer", "mage", "priest"]) {
      expect(jobs.find((job) => job.name === id)?.tier, id).toBe(JobTier.Bronze);
    }
  });

  it("has the eight #52 trial jobs in the existing four lineages without reindexing bronze", () => {
    const jobs = defaultContent().jobs;
    expect(jobs.map(({ name, tier, tag }) => [name, tier, tag])).toEqual([
      ["warrior", JobTier.Bronze, Tag.Warrior],
      ["archer", JobTier.Bronze, Tag.Archer],
      ["mage", JobTier.Bronze, Tag.Mage],
      ["priest", JobTier.Bronze, Tag.Priest],
      ["knight", JobTier.Silver, Tag.Warrior],
      ["ranger", JobTier.Silver, Tag.Archer],
      ["sorcerer", JobTier.Silver, Tag.Mage],
      ["bishop", JobTier.Silver, Tag.Priest],
      ["paladin", JobTier.Gold, Tag.Warrior],
      ["bowmaster", JobTier.Gold, Tag.Archer],
      ["archmage", JobTier.Gold, Tag.Mage],
      ["saint", JobTier.Gold, Tag.Priest],
    ]);
    expect(jobs.map(({ effects }) => effects.map(({ kind }) => kind))).toEqual([
      [],
      [],
      [EffectKind.Splash],
      [EffectKind.Heal],
      [EffectKind.Taunt],
      [EffectKind.DamageVsTag],
      [EffectKind.Splash],
      [EffectKind.Heal],
      [EffectKind.Taunt, EffectKind.Splash],
      [EffectKind.DamageVsTag],
      [EffectKind.Splash],
      [EffectKind.Heal, EffectKind.GuardAura],
    ]);
  });

  it("permits a stronger job in another tier, but excludes no same-tier pair", () => {
    const s = cloneContent(defaultContent());
    // The comparison group is synthetic, not the evolving production Gold tier.
    const bronze = s.jobs.find((job) => job.name === "warrior")!;
    const higher = { ...bronze, name: "future_job", tier: JobTier.Gold, hp: 1000 };
    s.jobs = [bronze, higher];
    expect(checkContent(s)).toEqual([]);
    s.jobs.push({ ...higher, name: "joke_job", hp: 1100 });
    expect(strictUpgrades(s)).toEqual(['job "joke_job" is as good as "future_job" in every value']);
    expect(checkContent(s)).toContain('job "joke_job" is as good as "future_job" in every value');
  });

  it("accepts future positive integral tiers, rejects invalid or missing tiers", () => {
    const s = cloneContent(defaultContent());
    const bronze = s.jobs.find((job) => job.name === "warrior")!;
    const future = { ...bronze, name: "future_job", tier: 4 };
    s.jobs = [bronze, future];
    expect(checkContent(s)).toEqual([]);
    const futureIndex = s.jobs.findIndex((job) => job.name === future.name);
    for (const tier of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, undefined]) {
      s.jobs[futureIndex] = { ...future, tier: tier as number };
      expect(checkContent(s).some((msg) => msg.includes('job "future_job": invalid tier'))).toBe(
        true,
      );
    }
  });

  it("detects a strict-upgrade ability", () => {
    const s = cloneContent(defaultContent());
    s.abilities.push({
      name: "mega_brace",
      effects: [
        {
          kind: EffectKind.DamageTaken,
          cond: Condition.Holding,
          tag: Tag.None,
          amount: 60,
          radius: 0,
          ticks: 0,
        },
      ],
    });
    const upgrades = strictUpgrades(s);
    expect(upgrades.some((m) => m.includes("mega_brace") && m.includes("brace"))).toBe(true);
  });

  it("detects duplicate names and invalid ranges", () => {
    const s = cloneContent(defaultContent());
    s.jobs.push({ ...s.jobs[0]!, hp: 0 });
    const errs = checkContent(s);
    expect(errs.some((m) => m.includes("repeated name"))).toBe(true);
    expect(errs.some((m) => m.includes("hp 0 is outside"))).toBe(true);
  });

  it("allows loot on normal enemies only, since a Hikui pays apex_loot (#203)", () => {
    const s = cloneContent(defaultContent());
    s.enemies = s.enemies.map((e) => ({ ...e, loot: 5 }));
    const errs = checkContent(s).filter((m) => m.includes("loot"));
    expect(errs.map((m) => m.split(":")[0])).toEqual([
      "enemy fortress",
      "enemy heavy",
      "enemy boss",
    ]);
  });
});
