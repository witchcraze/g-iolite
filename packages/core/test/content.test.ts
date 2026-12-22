import { describe, expect, it } from "vitest";
import {
  Condition,
  EffectKind,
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
