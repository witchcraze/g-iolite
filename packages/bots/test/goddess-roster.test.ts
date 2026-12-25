import { goddessIdentities } from "@g-iolite/core/meta";
import { describe, expect, it } from "vitest";
import {
  GODDESS_ROSTER_VERSION,
  MAX_GODDESS_GROWTH_LEVEL,
  goddessRoster,
  resolveRosterGoddess,
  type GoddessGrowthLevels,
} from "../src/goddessRoster.js";
import type { GoddessProfile } from "../src/sharedGoddess.js";

const zero = { capacity: 0, reaction: 0 };
function resolve(id: string, growth = zero) {
  return resolveRosterGoddess(id, GODDESS_ROSTER_VERSION, growth);
}
function judgment(profile: GoddessProfile) {
  return {
    params: { ...profile.params, reactMinSeconds: 0, reactMaxSeconds: 0 },
    ultimate: profile.ultimate,
    coordinate: profile.coordinate,
  };
}

describe("#154 explicit trial roster", () => {
  it("has three distinct identities per tier, with established names and three labeled proposed names", () => {
    const roster = goddessRoster();
    expect(roster.map(({ id, tier }) => ({ id, tier }))).toEqual(goddessIdentities());
    expect(roster.map((r) => r.id)).toEqual([
      "iolite",
      "pyrite",
      "turquoise",
      "selenite",
      "citrine",
      "fluorite",
      "mica",
      "garnet",
      "aquamarine",
    ]);
    expect(roster.filter((r) => r.tier === "apprentice")).toHaveLength(3);
    expect(roster.filter((r) => r.tier === "upper")).toHaveLength(3);
    expect(roster.filter((r) => r.tier === "supreme")).toHaveLength(3);
    expect(roster.filter((r) => r.proposedName).map((r) => r.name)).toEqual([
      "フローライト",
      "ガーネット",
      "アクアマリン",
    ]);
    expect(roster[0]).toMatchObject({
      name: "アイオライト",
      tier: "apprentice",
      proposedName: false,
    });
    expect(new Set(roster.map((r) => r.role)).size).toBe(9);
  });
  it.each(goddessRoster().map((r) => r.id))(
    "%s: capacity and nonzero reaction levels are independent of judgment",
    (id) => {
      const untrained = resolve(id).profile;
      for (let c = 0; c <= MAX_GODDESS_GROWTH_LEVEL; c++)
        for (let r = 0; r <= MAX_GODDESS_GROWTH_LEVEL; r++) {
          const trained = resolve(id, { capacity: c, reaction: r }).profile;
          expect(trained.capacity).toBe(untrained.capacity + 2 * c);
          expect(trained.params.reactMinSeconds).toBe(
            Math.max(1, untrained.params.reactMinSeconds - r),
          );
          expect(trained.params.reactMaxSeconds).toBe(untrained.params.reactMaxSeconds - r);
          expect(trained.params.reactMaxSeconds).toBeGreaterThanOrEqual(
            trained.params.reactMinSeconds,
          );
          expect(trained.params.reactMinSeconds).toBeGreaterThan(0);
          expect(judgment(trained)).toEqual(judgment(untrained));
        }
    },
  );
  it("assigns concrete different judgment pieces, without making tiers just a capacity/response reskin", () => {
    const profile = (id: string) => resolve(id).profile;
    expect(profile("pyrite").params.maxRaidSeconds).toBeGreaterThan(
      profile("iolite").params.maxRaidSeconds,
    );
    expect(profile("turquoise").params.maxRaidSeconds).toBe(0);
    expect(profile("selenite").params.hikuiWorth).toBeGreaterThan(
      profile("citrine").params.hikuiWorth,
    );
    expect(profile("citrine").params.buyReservePct).toBeLessThan(
      profile("fluorite").params.buyReservePct,
    );
    expect(profile("fluorite").params.compositionJudgment).toBe(true);
    expect(profile("mica").capacity).toBeGreaterThan(profile("garnet").capacity);
    expect(profile("mica").params.compositionJudgment).toBe(false);
    expect(profile("garnet").params.compositionJudgment).toBe(true);
    expect(profile("aquamarine").params.dangerSeconds).toBeLessThan(
      profile("garnet").params.dangerSeconds,
    );
    for (const row of goddessRoster()) {
      const p = resolve(row.id).profile;
      expect(p.ultimate).toBe(row.tier === "apprentice" ? "immediate" : "situational");
      expect(p.params.buyIntervalSeconds).toBe(6);
    }
  });
  it("rejects an unknown identity/version and invalid level inputs, and does not expose mutable table references", () => {
    for (const id of ["unknown", "__proto__", "constructor", "trial_basic_a"])
      expect(() => resolve(id)).toThrow(/identity/);
    expect(() => resolveRosterGoddess("iolite", 0, zero)).toThrow(/version/);
    for (const v of [-1, 4, 1.5, NaN, Infinity, "1", undefined]) {
      expect(() => resolve("iolite", { capacity: v, reaction: 0 } as GoddessGrowthLevels)).toThrow(
        /level/,
      );
      expect(() => resolve("iolite", { capacity: 0, reaction: v } as GoddessGrowthLevels)).toThrow(
        /level/,
      );
    }
    expect(() => resolveRosterGoddess("iolite", 1, null as unknown as GoddessGrowthLevels)).toThrow(
      /levels/,
    );
    const first = resolve("iolite");
    (first.profile.params.alone as unknown as { safeSeconds: number }).safeSeconds = 999;
    expect(resolve("iolite").profile.params.alone?.safeSeconds).toBe(6);
  });
});
