import { describe, expect, it } from "vitest";
import { Session, resolveSetupPreset } from "@g-iolite/session";
import type { RunClientState } from "../src/client.js";
import { planGroupMove, toggleGroupSquad } from "../src/groupMove.js";

describe("debug group Move UI-only plan", () => {
  const session = new Session({
    seed: 2,
    setup: resolveSetupPreset("squads_8_trial"),
    playMode: "debug",
  });
  session.enqueue({ type: "buy", squad: 2, node: "deploy" });
  session.stepOnce();
  const view = session.view();
  const state: RunClientState = {
    status: "running",
    seed: 2,
    setup: null,
    tick: view.tick,
    view,
    guildMax: view.guild_durability,
    adjutantSquads: [],
    result: null,
    replay: null,
    error: null,
  };

  it("adds/removes in canonical order, empty is not a fallback", () => {
    expect(toggleGroupSquad([2], 1)).toEqual([1, 2]);
    expect(toggleGroupSquad([1, 2], 1)).toEqual([2]);
    expect(toggleGroupSquad([2], 2)).toEqual([]);
    expect(planGroupMove(state, [])).toEqual({ targets: [], skipped: [] });
    expect(planGroupMove(state, [2, 1, 2, 8])).toEqual({
      targets: [1, 2],
      skipped: ["部隊8 未出撃"],
    });
  });

  it("rechecks latest public View: all-down, undeployed, goddess ON; no auto-revive or OFF", () => {
    const updated = {
      ...state,
      view: {
        ...view,
        squads: view.squads.map((sq, i) => (i === 1 ? { ...sq, downed: sq.members } : sq)),
      },
      adjutantSquads: [true],
    };
    expect(planGroupMove(updated, [8, 2, 1])).toEqual({
      targets: [],
      skipped: ["部隊1 女神ON", "部隊2 全滅", "部隊8 未出撃"],
    });
    expect(planGroupMove({ ...state, status: "ended" }, [1, 2]).targets).toEqual([]);
    expect(planGroupMove({ ...state, view: null }, [1, 2]).targets).toEqual([]);
  });
  it("plans a high numbered seat only when the latest 20-slot View is eligible", () => {
    // Existing #433 technical fixture: not the named trial's TP600 balance.
    const base = resolveSetupPreset("squads_20_trial");
    const extended = new Session({
      seed: 2,
      playMode: "debug",
      setup: { ...base, tuning: { ...base.tuning, start_loot: 5000 } },
    });
    const initial = {
      ...state,
      setup: extended.getSetup(),
      view: extended.view(),
      adjutantSquads: Array(20).fill(false),
    };
    expect(toggleGroupSquad([20], 1)).toEqual([1, 20]);
    expect(toggleGroupSquad([1, 20], 20)).toEqual([1]);
    expect(planGroupMove(initial, [20, 1, 20, 21])).toEqual({
      targets: [1],
      skipped: ["部隊20 未出撃", "部隊21 未出撃"],
    });
    for (let q = 2; q <= 20; q++) {
      expect(extended.enqueue({ type: "buy", squad: q, node: "deploy" }).queued).toBe(true);
      extended.stepOnce();
    }
    const latest = { ...initial, view: extended.view() };
    expect(latest.view.squads[19]).toMatchObject({ deployed: true, members: 1 });
    expect(planGroupMove(latest, [20, 1, 19, 20])).toEqual({ targets: [1, 19, 20], skipped: [] });
    const changed = {
      ...latest,
      view: {
        ...latest.view,
        squads: latest.view.squads.map((sq, i) => (i === 19 ? { ...sq, downed: sq.members } : sq)),
      },
      adjutantSquads: Array.from({ length: 20 }, (_, i) => i === 18),
    };
    expect(planGroupMove(changed, [20, 19, 1])).toEqual({
      targets: [1],
      skipped: ["部隊19 女神ON", "部隊20 全滅"],
    });
    expect(planGroupMove({ ...latest, view: null }, [1, 20])).toEqual({ targets: [], skipped: [] });
    expect(planGroupMove({ ...latest, status: "ended" }, [1, 20])).toEqual({
      targets: [],
      skipped: [],
    });
  });
});
