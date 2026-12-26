import { describe, expect, it } from "vitest";
import { defaultContent, lineageAbilityRows } from "../src/content/index.js";
import { abilityOwner, abilityRankJob, defaultChart, jobLineages } from "../src/meta/chart.js";

const content = defaultContent();
const jobs = content.jobs.map(({ name }) => name);
const owned = content.abilities.map(({ name }) => name);

describe("lineage passive content projection (#599)", () => {
  it("preserves all acquired rank IDs and historical chart prerequisite meaning", () => {
    expect(jobLineages()).toEqual([
      ["warrior", "knight", "paladin"],
      ["archer", "ranger", "bowmaster"],
      ["mage", "sorcerer", "archmage"],
      ["priest", "bishop", "saint"],
    ]);
    expect([...jobLineages().flat()].sort((a, b) => a.localeCompare(b))).toEqual(
      [...jobs].sort((a, b) => a.localeCompare(b)),
    );
    for (const [ability, owner, rank] of [
      ["brace", "warrior", "warrior"],
      ["taunt", "warrior", "knight"],
      ["charge", "warrior", "paladin"],
      ["snipe", "archer", "archer"],
      ["pin", "archer", "ranger"],
      ["high_ground", "archer", "bowmaster"],
      ["fireball", "mage", "mage"],
      ["quick_cast", "mage", "sorcerer"],
      ["burst", "mage", "archmage"],
      ["blessing", "priest", "priest"],
      ["heal", "priest", "bishop"],
      ["retreat", "priest", "saint"],
    ] as const) {
      expect(abilityOwner(ability)).toBe(owner);
      expect(abilityRankJob(ability)).toBe(rank);
      const item = defaultChart().find((row) => row.id === `ability_${ability}`)!;
      if (rank !== owner) expect(item.requires).toContain(`job_${rank}`);
    }
    expect(
      owned.every(
        (ability) => abilityOwner(ability) !== undefined && abilityRankJob(ability) !== undefined,
      ),
    ).toBe(true);
    expect(abilityOwner("unknown")).toBeUndefined();
    expect(abilityRankJob("unknown")).toBeUndefined();
  });

  it("gives every eligible owned ability to each unlocked rank in content order", () => {
    const result = lineageAbilityRows([...jobs].reverse(), [...owned].reverse());
    const forJob = (job: string) =>
      result.filter((row) => row.job === job).map((row) => row.ability);
    expect(result.map(({ job }) => job)).toEqual(
      jobs.flatMap((job) => new Array<string>(forJob(job).length).fill(job)),
    );
    expect(Object.fromEntries(jobs.map((job) => [job, forJob(job)]))).toEqual({
      warrior: ["brace"],
      knight: ["taunt", "brace"],
      paladin: ["taunt", "brace", "charge"],
      archer: ["snipe"],
      ranger: ["snipe", "pin"],
      bowmaster: ["snipe", "pin", "high_ground"],
      mage: ["fireball"],
      sorcerer: ["fireball", "quick_cast"],
      archmage: ["fireball", "burst", "quick_cast"],
      priest: ["blessing"],
      bishop: ["heal", "blessing"],
      saint: ["heal", "blessing", "retreat"],
    });
    expect(result).toEqual(lineageAbilityRows(jobs, owned));
  });

  it("does not equip other lineages, locked jobs, missing acquisitions or duplicate picks", () => {
    expect(
      lineageAbilityRows(
        ["knight", "warrior", "knight", "unknown"],
        ["charge", "brace", "brace", "fireball", "unknown"],
      ),
    ).toEqual([
      { job: "warrior", ability: "brace" },
      { job: "knight", ability: "brace" },
    ]);
    expect(lineageAbilityRows(["paladin"], ["taunt", "charge"])).toEqual([
      { job: "paladin", ability: "taunt" },
      { job: "paladin", ability: "charge" },
    ]);
    expect(lineageAbilityRows([], owned)).toEqual([]);
    expect(lineageAbilityRows(jobs, [])).toEqual([]);
  });
});
