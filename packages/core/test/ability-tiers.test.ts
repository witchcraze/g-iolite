import { describe, expect, it } from "vitest";
import {
  MetaReason,
  defaultChart,
  legacyChartV5,
  checkChart,
  checkProfile,
  openItem,
  openRange,
  planRun,
  readLegacyProfileV5,
  readProfile,
  writeProfile,
  type Profile,
  type MetaResult,
} from "../src/meta/index.js";

const LINEAGES = [
  ["warrior", "knight", "paladin", "brace", "taunt", "charge"],
  ["archer", "ranger", "bowmaster", "snipe", "pin", "high_ground"],
  ["mage", "sorcerer", "archmage", "fireball", "quick_cast", "burst"],
  ["priest", "bishop", "saint", "blessing", "heal", "retreat"],
] as const;
const TRUNK = ["squads_2", "squads_3", "squads_4", "squad_limit_up_1", "squad_limit_up_2"];
const BASE = [...TRUNK, "job_archer", "job_mage", "job_priest"];
const ALL_ABILITIES = LINEAGES.flatMap((line) =>
  line.slice(3).map((ability) => `ability_${ability}`),
);
const LEGACY = LINEAGES.flatMap((line) => line.slice(4).map((ability) => `ability_${ability}`));
const original = {
  stars: 112345,
  opened: [...BASE, ...ALL_ABILITIES],
  formation: {
    squad_jobs: ["warrior", "archer", "mage", "priest"],
    abilities: [
      { job: "warrior", ability: "burst" },
      { job: "archer", ability: "charge" },
      { job: "mage", ability: "retreat" },
      { job: "priest", ability: "high_ground" },
    ],
    goddess_squads: [1, 3],
  },
};
const value = <T>(result: MetaResult<T>): T => {
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.value;
};
const buy = (profile: Profile, id: string): Profile => value(openItem(profile, id));

describe("rank-specific ability acquisition (#453)", () => {
  it.each(LINEAGES)(
    "opens %s / %s / %s choices without restricting equipment",
    (bronze, silver, gold, basic, advanced, expert) => {
      let profile: Profile = { stars: 100_000, opened: BASE };
      profile = buy(profile, `ability_${basic}`);
      expect(openItem(profile, `ability_${advanced}`)).toMatchObject({
        ok: false,
        errors: [{ reason: MetaReason.MissingRequirement }],
      });
      expect(openItem(profile, `ability_${expert}`)).toMatchObject({
        ok: false,
        errors: [{ reason: MetaReason.MissingRequirement }],
      });
      profile = buy(profile, `job_${silver}`);
      profile = buy(profile, `ability_${advanced}`);
      expect(openItem(profile, `ability_${expert}`)).toMatchObject({
        ok: false,
        errors: [{ reason: MetaReason.MissingRequirement }],
      });
      profile = buy(profile, `job_${gold}`);
      profile = buy(profile, `ability_${expert}`);
      const other = bronze === "warrior" ? "archer" : "warrior";
      expect(
        value(
          planRun(profile, {
            squad_jobs: [other],
            abilities: [{ job: other, ability: expert }],
            goddess_squads: [],
          }),
        ).setup.abilities,
      ).toEqual([{ job: other, ability: expert }]);
      expect(profile.legacy_abilities).toBeUndefined();
      expect(checkChart(defaultChart())).toEqual([]);
    },
  );
});

describe("v3 ability acquisition migration (#453)", () => {
  it.each([1, 2])(
    "retains all twelve old purchases, MP, formation and no upper jobs (v%s)",
    (schema_version) => {
      const migrated = value(readLegacyProfileV5(JSON.stringify({ ...original, schema_version })));
      expect(migrated).toEqual({
        ...original,
        schema_version: 5,
        legacy_abilities: LEGACY,
        formation: {
          ...original.formation,
          goddess_ids: original.formation.squad_jobs.map(() => "iolite"),
        },
      });
      const range = value(openRange(migrated));
      expect(range.jobs).toEqual(["warrior", "archer", "mage", "priest"]);
      const plan = value(planRun(migrated, migrated.formation!));
      expect(plan.setup.ultimate_jobs).toBeUndefined();
      expect(plan.setup.abilities).toHaveLength(4);
      expect(value(readLegacyProfileV5(writeProfile(migrated)))).toEqual(migrated);
    },
  );

  it("keeps previously purchased slots and all distinct cross-lineage equipment", () => {
    const multi = {
      ...original,
      schema_version: 2,
      opened: [
        ...original.opened,
        "job_knight",
        "job_paladin",
        "ability_slots_warrior_2",
        "ability_slots_warrior_3",
      ],
      formation: {
        squad_jobs: ["paladin", "knight"],
        abilities: [
          { job: "paladin", ability: "charge" },
          { job: "paladin", ability: "burst" },
          { job: "paladin", ability: "retreat" },
          { job: "knight", ability: "high_ground" },
          { job: "knight", ability: "quick_cast" },
        ],
        goddess_squads: [1],
      },
    };
    const migrated = value(readLegacyProfileV5(JSON.stringify(multi)));
    expect(migrated.formation).toEqual({ ...multi.formation, goddess_ids: ["iolite", "iolite"] });
    expect(migrated.opened).toEqual(multi.opened);
    expect(migrated.stars).toBe(multi.stars);
    expect(migrated.legacy_abilities).toEqual(
      LEGACY.filter((id) => id !== "ability_taunt" && id !== "ability_charge"),
    );
    const setup = value(planRun(migrated, migrated.formation!)).setup;
    expect(setup.ability_slots).toEqual({ knight: 2, paladin: 3 });
    expect(setup.abilities).toHaveLength(5);
    expect(setup.unlocked.jobs).toEqual([
      "warrior",
      "archer",
      "mage",
      "priest",
      "knight",
      "paladin",
    ]);
    expect(setup.ultimate_jobs).toEqual(["knight", "paladin"]);
    expect(value(readLegacyProfileV5(writeProfile(migrated)))).toEqual(migrated);
  });

  it("removes only an exception whose rank has since been bought", () => {
    const migrated = value(readLegacyProfileV5(JSON.stringify({ ...original, schema_version: 2 })));
    const knight = value(openItem(migrated, "job_knight"));
    expect(knight.legacy_abilities).toEqual(LEGACY.filter((id) => id !== "ability_taunt"));
    expect(knight.stars).toBe(migrated.stars - 2400);
    expect(knight.formation).toEqual(migrated.formation);
    const paladin = value(openItem(knight, "job_paladin"));
    expect(paladin.legacy_abilities).toEqual(
      LEGACY.filter((id) => id !== "ability_taunt" && id !== "ability_charge"),
    );
    expect(paladin.opened).toContain("ability_charge");
  });

  it("does not treat a newer available chart ID as legal schema-2 ownership", () => {
    const newer = [
      ...defaultChart(),
      {
        id: "future_open",
        stage: 6,
        price: 9_999,
        requires: [],
        effect: { kind: "job", job: "warrior" } as const,
      },
    ];
    const raw = { ...original, opened: [...BASE, "future_open"], formation: null };
    // The current chart structurally permits it, but the historical schema did not.
    expect(checkProfile(raw, newer)).toEqual([]);
    expect(readProfile(JSON.stringify({ ...raw, schema_version: 2 }), newer).ok).toBe(false);
    expect(readProfile(JSON.stringify({ ...raw, schema_version: 3 }), newer).ok).toBe(false);
    expect(readProfile(JSON.stringify({ ...raw, schema_version: 4 }), newer).ok).toBe(false);
    expect(readProfile(JSON.stringify({ ...raw, schema_version: 6 }), newer).ok).toBe(true);
    const formerlyWaiting = legacyChartV5().map((item) =>
      item.id === "ability_slots_2"
        ? { ...item, effect: { kind: "squads", count: 4 } as const }
        : item,
    );
    const obsolete = { ...raw, opened: [...BASE, "ability_slots_2"] };
    expect(checkProfile(obsolete, formerlyWaiting)).toEqual([]);
    expect(
      readProfile(JSON.stringify({ ...obsolete, schema_version: 2 }), formerlyWaiting).ok,
    ).toBe(false);
  });

  it("rejects missing rank unless a narrow, still-applicable legacy exception is present", () => {
    expect(checkProfile(original)).not.toEqual([]);
    for (const legacy_abilities of [
      [...LEGACY, "ability_charge"],
      [...LEGACY, "ability_brace"],
      [...LEGACY, "ability_unknown"],
      LEGACY.filter((id) => id !== "ability_charge"),
    ]) {
      expect(
        readProfile(JSON.stringify({ ...original, schema_version: 3, legacy_abilities })).ok,
      ).toBe(false);
    }
    expect(
      readProfile(JSON.stringify({ ...original, schema_version: 2, legacy_abilities: LEGACY })).ok,
    ).toBe(false);
    expect(
      readProfile(
        JSON.stringify({
          ...original,
          schema_version: 2,
          opened: original.opened.filter((id) => id !== "ability_brace"),
        }),
      ).ok,
    ).toBe(false);
    expect(
      readProfile(
        JSON.stringify({
          ...original,
          schema_version: 3,
          legacy_abilities: LEGACY,
          opened: original.opened.filter((id) => id !== "ability_charge"),
        }),
      ).ok,
    ).toBe(false);
    expect(
      readProfile(
        JSON.stringify({
          ...original,
          schema_version: 3,
          legacy_abilities: LEGACY,
          opened: [...original.opened, "job_knight"],
        }),
      ).ok,
    ).toBe(false);
  });
});
