import { describe, expect, it } from "vitest";
import type { Setup } from "@g-iolite/core";
import {
  Session,
  firstProfile,
  normalOriginFromProfile,
  runFromProfile,
  isCurrentNormalReplay,
  replaySession,
} from "../src/index.js";

describe("lineage-passive ordinary planner (#596)", () => {
  it("rejects raw and false/forged selections, including claimed current normal origin", () => {
    const profile = firstProfile(),
      base = runFromProfile(profile).setup,
      origin = normalOriginFromProfile(profile);
    for (const setup of [
      { ...base, ability_rules: false },
      { ...base, economy_rules: undefined, ability_rules: "lineage_passive" },
      { ...base, ability_rules: false },
    ] as Setup[]) {
      for (const playMode of [undefined, "debug", "normal"] as const) {
        expect(() => new Session({ seed: 1, setup, playMode })).toThrow(
          /ability_rules requires an exact normal origin/,
        );
      }
      expect(
        () => new Session({ seed: 1, setup, playMode: "normal", normalOrigin: origin }),
      ).toThrow(/normal plan/);
    }
    const normal = new Session({ seed: 1, playMode: "normal", normalOrigin: origin });
    expect(normal.getSetup().ability_rules).toBe("lineage_passive");
    expect(normal.getSetup().economy_rules).toBe("none");
    expect(normal.view().ability_rules).toBe("lineage_passive");
    expect(isCurrentNormalReplay(normal.replay())).toBe(true);
    const forged = {
      ...normal.replay(),
      setup: { ...base, ability_rules: undefined },
    };
    expect(isCurrentNormalReplay(forged)).toBe(false);
    expect(() => replaySession(forged)).toThrow(/normal plan/);
  });
});
