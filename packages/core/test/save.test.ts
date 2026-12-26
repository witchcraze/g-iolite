import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MetaReason,
  PROFILE_SCHEMA_VERSION,
  applyRunResult,
  defaultChart,
  isAvailable,
  openItem,
  readProfile,
  writeProfile,
  type MetaResult,
  type ProfileUpgrade,
  type SavedProfile,
} from "../src/meta/index.js";

import { V2_REQUIREMENTS, V4_REQUIREMENTS, RETIRED_MP_REFUNDS } from "../src/meta/legacy.js";

// The saved form of a profile and its versions (0002 §4.4, #207).

const EMPTY: SavedProfile = {
  schema_version: PROFILE_SCHEMA_VERSION,
  stars: 0,
  opened: [],
  formation: null,
};
const SAVE: SavedProfile = {
  schema_version: PROFILE_SCHEMA_VERSION,
  stars: 12,
  opened: ["squads_2"],
  formation: {
    squad_jobs: ["warrior", "warrior"],
    abilities: [],
    goddess_squads: [2],
    goddess_ids: ["iolite", "iolite"],
  },
};
const RUN = { score: 400, score_nests: 50, score_apex: 0 };

// Split only the *test deadline*, not the simulated purchasing path. RUN is
// worth 40 MP (§4.5, 10 score/MP); calculate fixtures independently of the
// reward, purchase, serialization and migration functions being tested.
const RUN_MP = 40;
const PATH = defaultChart().filter(isAvailable);
const prefixCosts = [0];
for (const item of PATH) prefixCosts.push(prefixCosts.at(-1)! + item.price);

function checkpoint(end: number): { readonly profile: SavedProfile; readonly runs: number } {
  const cost = prefixCosts[end]!;
  const runs = Math.ceil(cost / RUN_MP);
  return {
    profile: {
      ...EMPTY,
      stars: runs * RUN_MP - cost,
      opened: PATH.slice(0, end).map((item) => item.id),
    },
    runs,
  };
}

interface Segment {
  readonly start: number;
  readonly end: number;
  readonly label: string;
}
const SEGMENTS: Segment[] = [];
for (let start = 0; start < PATH.length;) {
  let end = start + 1;
  // Bound the long test by work, not the chart's stage names or item prices.
  // A future individually expensive item is still tested in full.
  while (
    end < PATH.length &&
    end - start < 20 &&
    checkpoint(end + 1).runs - checkpoint(start).runs <= 2000
  ) {
    end++;
  }
  SEGMENTS.push({
    start,
    end,
    label: `${start + 1}–${end} (${PATH[start]!.id} → ${PATH[end - 1]!.id})`,
  });
  start = end;
}

function value<T>(r: MetaResult<T>): T {
  if (!r.ok) {
    throw new Error(JSON.stringify(r.errors));
  }
  return r.value;
}

function refusal(text: string): string | undefined {
  const r = readProfile(text);
  return r.ok ? undefined : r.errors[0]!.reason;
}

describe("saved profile (#207)", () => {
  it("reads back what it wrote, and writes nothing but the decided fields", () => {
    const text = writeProfile(SAVE);
    expect(value(readProfile(text))).toEqual(SAVE);
    // No seed, replay, price, or amount (0002 §4.4).
    expect(Object.keys(JSON.parse(text) as object)).toEqual([
      "schema_version",
      "stars",
      "opened",
      "formation",
    ]);
  });

  it("chart run segments cover the entire original path in order with continuous balances", () => {
    expect(SEGMENTS[0]?.start).toBe(0);
    expect(SEGMENTS.at(-1)?.end).toBe(PATH.length);
    expect(
      SEGMENTS.flatMap(({ start, end }) => PATH.slice(start, end).map((item) => item.id)),
    ).toEqual(PATH.map((item) => item.id));
    expect(checkpoint(0).profile).toEqual(EMPTY);
    let runs = 0;
    let purchases = 0;
    for (const [i, segment] of SEGMENTS.entries()) {
      if (i > 0) expect(segment.start).toBe(SEGMENTS[i - 1]!.end);
      const from = checkpoint(segment.start);
      const to = checkpoint(segment.end);
      runs += to.runs - from.runs;
      purchases += segment.end - segment.start;
      const spent = PATH.slice(segment.start, segment.end).reduce(
        (sum, item) => sum + item.price,
        0,
      );
      expect(from.profile.stars + (to.runs - from.runs) * RUN_MP - spent).toBe(to.profile.stars);
      expect(to.profile.opened.slice(0, segment.start)).toEqual(from.profile.opened);
    }
    const cost = PATH.reduce((sum, item) => sum + item.price, 0);
    expect({ runs, purchases }).toEqual({ runs: Math.ceil(cost / RUN_MP), purchases: PATH.length });
    expect(checkpoint(PATH.length).profile).toEqual({
      ...EMPTY,
      opened: PATH.map((item) => item.id),
      stars: runs * RUN_MP - cost,
    });
  });

  it.each(SEGMENTS)(
    "reaches chart items $label through runs, saving and reading every step",
    ({ start, end }) => {
      // Each case can run alone, in any order. No previous test's earned balance,
      // mutated profile or deserialized output is needed to set up this one.
      let profile = structuredClone(checkpoint(start).profile);
      let runs = 0;
      let purchases = 0;
      let roundTrips = 0;
      for (let i = start; i < end; i++) {
        const item = PATH[i]!;
        const expected = checkpoint(i + 1);
        const needed = expected.runs - checkpoint(i).runs;
        for (let earned = 0; earned < needed; earned++) {
          profile = value(readProfile(writeProfile(applyRunResult(profile, RUN))));
          runs++;
          roundTrips++;
        }
        profile = value(readProfile(writeProfile(value(openItem(profile, item.id)))));
        purchases++;
        roundTrips++;
        expect(profile, item.id).toEqual(expected.profile);
      }
      const expectedRuns = checkpoint(end).runs - checkpoint(start).runs;
      expect({ runs, purchases, roundTrips }).toEqual({
        runs: expectedRuns,
        purchases: end - start,
        roundTrips: expectedRuns + end - start,
      });
      expect(profile).toEqual(checkpoint(end).profile);
    },
  );

  it.each([
    ["no JSON", "{"],
    ["an empty text", ""],
    ["null", "null"],
    ["a list", "[]"],
    ["no version", JSON.stringify({ stars: 1, opened: [] })],
    ["version 0", JSON.stringify({ ...SAVE, schema_version: 0 })],
    ["a version as text", JSON.stringify({ ...SAVE, schema_version: "1" })],
    ["negative stars", JSON.stringify({ ...SAVE, stars: -1 })],
    ["an unknown item", JSON.stringify({ ...SAVE, opened: ["squads_99"] })],
    ["an item without what it requires", JSON.stringify({ ...SAVE, opened: ["squads_3"] })],
    ["stars that cannot become text", JSON.stringify({ ...SAVE, stars: { toString: 1 } })],
    ["an item that cannot become text", JSON.stringify({ ...SAVE, opened: [{ toString: 1 }] })],
    [
      "a very deep list",
      `{"schema_version":1,"stars":1,"opened":[${"[".repeat(50_000)}${"]".repeat(50_000)}]}`,
    ],
  ])("refuses %s as damaged", (_name, text) => {
    expect(refusal(text)).toBe(MetaReason.BadProfile);
  });

  it("tells a newer version from damage", () => {
    expect(refusal(JSON.stringify({ schema_version: PROFILE_SCHEMA_VERSION + 1 }))).toBe(
      MetaReason.NewerVersion,
    );
  });

  it.each([
    ["a missing formation", undefined],
    ["a formation of another shape", { squad_jobs: "warrior" }],

    [
      "a job that is not open",
      { ...SAVE.formation, squad_jobs: ["mage"], goddess_ids: ["iolite"], goddess_squads: [] },
    ],
    [
      "more squads than are open",
      {
        ...SAVE.formation,
        squad_jobs: Array(3).fill("warrior"),
        goddess_ids: ["iolite", "iolite", "iolite"],
      },
    ],
    [
      "a job that cannot become text",
      {
        ...SAVE.formation,
        squad_jobs: [{ toString: 1 }],
        goddess_ids: ["iolite"],
        goddess_squads: [],
      },
    ],
  ])("drops only the formation for %s", (_name, formation) => {
    expect(value(readProfile(JSON.stringify({ ...SAVE, formation })))).toEqual({
      ...SAVE,
      formation: null,
    });
  });

  it("refuses equipment selections in a current profile", () => {
    for (const abilities of [[null], [{ job: "warrior", ability: "brace" }], undefined]) {
      expect(
        refusal(JSON.stringify({ ...SAVE, formation: { ...SAVE.formation, abilities } })),
      ).toBe(MetaReason.BadProfile);
    }
  });

  it("leaves out what the decided form does not have", () => {
    const data = { ...SAVE, note: "x", formation: { ...SAVE.formation, note: "x" } };
    expect(value(readProfile(JSON.stringify(data)))).toEqual(SAVE);
  });

  it("can still be read after a run on the most stars there can be", () => {
    const full = { ...SAVE, stars: Number.MAX_SAFE_INTEGER };
    expect(value(readProfile(writeProfile(applyRunResult(full, RUN))))).toEqual(full);
  });

  // UPGRADES is empty while version 1 is the only one, so the way in is tested with two made-up ones.
  it("upgrades an old save one version at a time, and leaves out the steps it is past", () => {
    const upgrades: ProfileUpgrade[] = [
      ({ fame, ...rest }) => ({ ...rest, stars: fame }),
      (data) => ({
        ...data,
        opened: (data["opened"] as string[]).map((id) => (id === "two_squads" ? "squads_2" : id)),
      }),
    ];
    const read = (data: object): MetaResult<SavedProfile> =>
      readProfile(JSON.stringify(data), defaultChart(), upgrades);
    const want = { schema_version: 3, stars: 7, opened: ["squads_2"], formation: null };
    expect(value(read({ schema_version: 1, fame: 7, opened: ["two_squads"] }))).toEqual(want);
    expect(value(read({ schema_version: 2, stars: 7, opened: ["two_squads"] }))).toEqual(want);
    expect(value(read({ schema_version: 3, stars: 7, opened: ["squads_2"] }))).toEqual(want);
    // An upgrade that meets damaged data must not throw.
    expect(read({ schema_version: 2, stars: 7 }).ok).toBe(false);
  });
});

describe("saves of every version stay readable", () => {
  interface Fixture {
    readonly schema_version: number;
    readonly requires: Readonly<Record<string, readonly string[]>>;
  }
  const fixtures = Array.from({ length: PROFILE_SCHEMA_VERSION }, (_, i) => {
    const url = new URL(`./fixtures/profile-v${i + 1}.json`, import.meta.url);
    return JSON.parse(readFileSync(url, "utf8")) as Fixture;
  });

  /** The item with everything that had to be open before it. */
  function withRequired({ requires }: Fixture, id: string): string[] {
    const ids = new Set([id]);
    for (const x of ids) {
      requires[x]!.forEach((need) => ids.add(need));
    }
    return [...ids];
  }

  it.each(fixtures)("version $schema_version", (fixture) => {
    const { schema_version } = fixture;
    for (const id of Object.keys(fixture.requires)) {
      const opened = withRequired(fixture, id);
      const text = JSON.stringify({ schema_version, stars: 5, opened });
      const res = readProfile(text);
      expect(
        res.ok,
        `a save with "${id}" is lost: add an upgrade in save.ts, do not edit the fixture`,
      ).toBe(true);
      if (res.ok) {
        expect(res.value.schema_version).toBe(PROFILE_SCHEMA_VERSION);
        expect(res.value.stars).toBe(
          5 +
            opened.reduce(
              (sum, id) =>
                sum + (Object.hasOwn(RETIRED_MP_REFUNDS, id) ? RETIRED_MP_REFUNDS[id]! : 0),
              0,
            ),
        );
        for (const kept of opened) {
          if (Object.hasOwn(RETIRED_MP_REFUNDS, kept)) expect(res.value.opened).not.toContain(kept);
          else expect(res.value.opened, `${id} keeps ${kept}`).toContain(kept);
        }
      }
    }
  });

  it("upgrades v1 saves with multiple branch abilities once and still rejects broken v1 saves (#316)", () => {
    const base = [
      "squads_2",
      "squads_3",
      "squads_4",
      "squad_limit_up_1",
      "squad_limit_up_2",
      "squad_limit_up_3",
      "squad_limit_up_4",
      "job_archer",
      "job_mage",
      "job_priest",
    ];
    const upgraded = value(
      readProfile(
        JSON.stringify({
          schema_version: 1,
          stars: 9,
          opened: [...base, "ability_charge", "ability_taunt"],
        }),
      ),
    );
    expect(upgraded.schema_version).toBe(PROFILE_SCHEMA_VERSION);
    expect(upgraded.stars).toBe(9);
    expect(upgraded.opened.filter((id) => id === "ability_brace")).toHaveLength(1);
    expect(upgraded.opened).toContain("ability_charge");
    expect(upgraded.opened).toContain("ability_taunt");

    // A damaged v1 save missing its trunk stays rejected even after upgradeV1ToV2.
    expect(
      refusal(JSON.stringify({ schema_version: 1, stars: 0, opened: ["ability_charge"] })),
    ).toBe(MetaReason.BadProfile);
  });

  it("refunds the 12 historical purchases just once, preserves lawful dependents, rejects invalid ownership", () => {
    const opened = Object.keys(fixtures[4]!.requires);
    const old = {
      schema_version: 5,
      stars: 7,
      opened,
      formation: {
        squad_jobs: ["paladin"],
        abilities: [{ job: "paladin", ability: "brace" }],
        goddess_squads: [1],
        goddess_ids: ["mica"],
      },
    };
    const current = value(readProfile(JSON.stringify(old)));
    expect(current.stars).toBe(64107);
    expect(current.opened).toEqual(opened.filter((id) => !Object.hasOwn(RETIRED_MP_REFUNDS, id)));
    expect(current.formation).toEqual({ ...old.formation, abilities: [] });
    expect(value(readProfile(writeProfile(current)))).toEqual(current);
    for (const damaged of [
      { ...old, opened: [...opened, "income_up_1"] },
      { ...old, opened: opened.filter((id) => id !== "income_up_1") },
      { ...old, opened: [...opened, "ability_slots_2"] },
      { ...old, stars: Number.MAX_SAFE_INTEGER },
      { ...current, opened: [...current.opened, "income_up_1"] },
      { ...current, schema_version: 5 },
    ])
      expect(readProfile(JSON.stringify(damaged)).ok).toBe(false);
  });

  it("keeps the V2 migration ownership graph fixed to the V2 fixture", () => {
    expect(V2_REQUIREMENTS).toEqual(fixtures[1]!.requires);
  });

  it("keeps the V4 migration ownership graph fixed to the V4 fixture", () => {
    expect(V4_REQUIREMENTS).toEqual(fixtures[3]!.requires);
  });

  it("preserves every v6 acquisition ID and only relaxes its historical prerequisites", () => {
    const now = defaultChart().filter(isAvailable);
    const previous = fixtures.at(-1)!.requires;
    const old = now.filter((row) => Object.hasOwn(previous, row.id));
    expect(old.map((row) => row.id)).toEqual(Object.keys(previous));
    for (const row of old) {
      expect(previous[row.id], row.id).toEqual(expect.arrayContaining([...row.requires]));
    }
    expect(now).toHaveLength(274);
    const all = {
      schema_version: PROFILE_SCHEMA_VERSION,
      stars: 7,
      opened: now.map((row) => row.id),
      formation: null,
    };
    expect(value(readProfile(writeProfile(all)))).toEqual(all);
  });
});
