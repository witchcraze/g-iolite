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
});
