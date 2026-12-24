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

  it("keeps all existing jobs in the bronze comparison group", () => {
    expect(defaultContent().jobs.every((job) => job.tier === JobTier.Bronze)).toBe(true);
  });

  it("permits a stronger job in another tier, but excludes no same-tier pair", () => {
    const s = cloneContent(defaultContent());
    const higher = { ...s.jobs[0]!, name: "future_job", tier: JobTier.Gold, hp: 1000 };
    s.jobs.push(higher);
    expect(checkContent(s)).toEqual([]);
    s.jobs.push({ ...higher, name: "joke_job", hp: 1100 });
    expect(strictUpgrades(s)).toEqual(['job "joke_job" is as good as "future_job" in every value']);
    expect(checkContent(s)).toContain('job "joke_job" is as good as "future_job" in every value');
  });

  it("accepts future positive integral tiers, rejects invalid or missing tiers", () => {
    const s = cloneContent(defaultContent());
    s.jobs.push({ ...s.jobs[0]!, name: "future_job", tier: 4 });
    expect(checkContent(s)).toEqual([]);
    for (const tier of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, undefined]) {
      s.jobs[4] = { ...s.jobs[4]!, tier: tier as number };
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
