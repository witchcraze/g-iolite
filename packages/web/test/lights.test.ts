import { EV_NEST_DESTROY, EV_NEST_RETIRE } from "@g-iolite/core";
import { Session, resolveSetupPreset } from "@g-iolite/session";
import { describe, expect, it } from "vitest";
import { SnapshotInterpolator } from "../src/interpolator.js";
import { LightPressure, lightDiscs } from "../src/lights.js";

const session = new Session({ seed: 1, setup: resolveSetupPreset("default") });
const view = session.view();
const play = session.terrainView().play;

describe("goddess lighting (§3.7)", () => {
  it("lights the guild by stage, each living squad once, and each destroyed site", () => {
    const first = view.adventurers[0]!;
    const changed = {
      ...view,
      adventurers: [
        { ...first, pos: { x: 100, y: 200 }, stage: 3, squad: 1 },
        { ...first, pos: { x: 300, y: 200 }, squad: 1 },
        { ...first, pos: { x: 500, y: 200 }, downed: true, squad: 2 },
      ],
    };
    const site = { x: 900, y: 600 };
    expect(lightDiscs(changed, [site], play)).toEqual([
      { ...view.guild, radius: 1040 },
      { x: 200, y: 200, radius: 450 },
      { ...site, radius: 800 },
    ]);
    expect(lightDiscs(view, [], play)[0]).toEqual({ ...view.guild, radius: 700 });
  });
  it("uses real territory lights instead of guessed conquered sites", () => {
    const site = { x: 900, y: 600 };
    const trial = {
      ...view,
      territory_lamps: [
        { id: 1, pos: site, radius: 725, hp: 181, max_hp: 400 },
        { id: 2, pos: { x: 700, y: 400 }, radius: 0, hp: 0, max_hp: 400 },
      ],
    };
    expect(lightDiscs(trial, [{ x: 111, y: 222 }], play).at(-1)).toEqual({ ...site, radius: 725 });
    expect(lightDiscs(trial, [{ x: 111, y: 222 }], play)).not.toContainEqual({
      x: 111,
      y: 222,
      radius: 800,
    });
  });
  it("shrinks each radius for each standing Hikui and restores it in half a second", () => {
    const pressure = new LightPressure();
    expect(pressure.sample(0, 0)).toBe(1);
    expect(pressure.sample(2, 100)).toBe(1);
    expect(pressure.sample(2, 350)).toBeCloseTo((1 + 0.85 ** 2) / 2);
    expect(pressure.sample(2, 600)).toBeCloseTo(0.85 ** 2);
    expect(pressure.sample(0, 700)).toBeCloseTo(0.85 ** 2);
    expect(pressure.sample(0, 1200)).toBe(1);
  });
  it("lights only conquered origins when retirement and conquest share a catch-up snapshot", () => {
    const a = view.nests[0]!,
      b = view.nests[1]!;
    const remaining = view.nests.slice(2);
    for (const hidden of [false, true]) {
      const interp = new SnapshotInterpolator();
      interp.setFrontRenewalTrial(true);
      interp.pushSnapshot(view, [], 0, 0);
      if (hidden) interp.setVisible(false);
      const next = { ...view, tick: 30, nests: remaining, nests_destroyed: 1 };
      interp.pushSnapshot(
        next,
        [
          { tick: 10, kind: EV_NEST_RETIRE, v1: a.id, v2: 0, v3: 0 },
          { tick: 20, kind: EV_NEST_DESTROY, v1: b.id, v2: 0, v3: 0 },
        ],
        500,
        30,
      );
      expect(interp.streetlights).toEqual([b.pos]);
      interp.pushSnapshot(next, [], 600, 1);
      expect(interp.streetlights).toEqual([b.pos]);
    }
    // Catch-up may omit all transient events; do not invent an identity
    // from the aggregate counter in the renewal trial. Ordinary behavior
    // with no event is still covered by the regression below.
    const trimmed = new SnapshotInterpolator();
    trimmed.setFrontRenewalTrial(true);
    trimmed.pushSnapshot(view, [], 0, 0);
    trimmed.pushSnapshot(
      { ...view, nests: remaining, nests_destroyed: 1 },
      [{ tick: 20, kind: EV_NEST_DESTROY, v1: b.id, v2: 0, v3: 0 }],
      500,
      30,
    );
    expect(trimmed.streetlights).toEqual([b.pos]);
    trimmed.reset();
    trimmed.setFrontRenewalTrial(true);
    trimmed.pushSnapshot(view, [], 0, 0);
    trimmed.pushSnapshot({ ...view, nests: remaining, nests_destroyed: 1 }, [], 500, 30);
    expect(trimmed.streetlights).toEqual([]);
    trimmed.reset();
    trimmed.pushSnapshot(view, [], 0, 0);
    trimmed.pushSnapshot({ ...view, nests: view.nests.slice(1), nests_destroyed: 1 }, [], 500, 5);
    expect(trimmed.streetlights).toEqual([a.pos]);
  });

  it("retains destroyed positions across skipped draws and clears them between runs", () => {
    const interp = new SnapshotInterpolator();
    const first = view.nests[0]!;
    interp.pushSnapshot(view, [], 0, 0);
    interp.pushSnapshot({ ...view, nests: view.nests.slice(1), nests_destroyed: 1 }, [], 500, 5);
    expect(interp.streetlights).toEqual([first.pos]);
    interp.pushSnapshot({ ...view, nests: [], nests_destroyed: view.nests.length }, [], 1000, 5);
    expect(interp.streetlights).toEqual(view.nests.map((n) => n.pos));
    interp.reset();
    expect(interp.streetlights).toEqual([]);
  });
});
