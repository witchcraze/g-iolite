import { readFileSync } from "node:fs";
import { createRunBot } from "@g-iolite/bots";
import { EV_ENEMY_HIT, EV_SPAWN, RULES_VERSION, defaultContent, type Setup } from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  Session,
  adjutantKindForPreset,
  deriveAdjutantSeed,
  firstProfile,
  normalOriginFromProfile,
  replaySession,
  resolveSetupPreset,
  runFromProfile,
} from "../src/index.js";

const control = resolveSetupPreset("ranged_early_trial");
const trial = resolveSetupPreset("ranged_standoff_trial");
// Actual #502 bronze-stage4 preparation, used by both arms of #534.
const bronze = JSON.parse(
  readFileSync(new URL("../../batch/records/measure-combat-flow.json", import.meta.url), "utf8"),
) as { setups: { id: string; setup: Setup }[] };

describe("#547 named early ranged/stand-off trials", () => {
  it("exact measured setup, closed mode, normal/replay isolation and equal bot seeds", () => {
    expect(control).toEqual({
      ...bronze.setups[0]!.setup,
      nest_composition: true,
      enemy_kinds: ["normal", "strong", "fast", "ranged"],
      ranged_standoff_trial: "early",
    });
    expect(trial).toEqual({ ...control, ranged_standoff_trial: "standoff" });
    expect(adjutantKindForPreset("ranged_early_trial")).toBe(
      adjutantKindForPreset("ranged_standoff_trial"),
    );
    for (let q = 1; q <= 4; q++)
      expect(deriveAdjutantSeed(trial, q)).toBe(deriveAdjutantSeed(control, q));
    const mutable = { ...trial };
    const s = new Session({ seed: 1, setup: mutable, playMode: "debug" });
    mutable.ranged_standoff_trial = "early";
    expect(s.getSetup()).toEqual(trial);
    expect(s.replay().setup).toEqual(trial);
    expect(() => new Session({ seed: 1, setup: trial })).toThrow(/debug play mode/);
    expect(() => new Session({ seed: 1, setup: trial, playMode: "normal" })).toThrow(
      /debug play mode/,
    );
    expect(
      () =>
        new Session({
          seed: 1,
          setup: { ...trial, ranged_standoff_trial: "other" } as unknown as Setup,
          playMode: "debug",
        }),
    ).toThrow(/ranged_standoff_trial/);
    const normal = runFromProfile(firstProfile()).setup;
    expect(normal.ranged_standoff_trial).toBeUndefined();
    expect(
      () =>
        new Session({
          seed: 1,
          setup: { ...normal, ranged_standoff_trial: "early" },
          playMode: "normal",
          normalOrigin: normalOriginFromProfile(firstProfile()),
        }),
    ).toThrow(/normal plan/);
    expect(resolveSetupPreset("ranged_enemy_trial").ranged_standoff_trial).toBeUndefined();
  });
});

const measured = JSON.parse(
  readFileSync(
    new URL("../../batch/records/measure-ranged-standoff.json", import.meta.url),
    "utf8",
  ),
) as {
  guard: {
    prep: string;
    seed: number;
    spawned: number[];
    hit: number[];
    downs: number[];
    score: number[];
    endTicks: number[];
  }[];
};
const ranged = defaultContent().enemies.findIndex((e) => e.name === "ranged");
for (const seed of [1, 101])
  it(`seed ${seed}: actual Session, same guard policy and known measured event counts; replay both arms`, () => {
    const previous = measured.guard.find((r) => r.prep === "bronze-stage4" && r.seed === seed)!;
    const rows = [control, trial].map((setup) => {
      const s = new Session({ seed, setup, playMode: "debug" });
      // Exact batch.botSeed(1,"gather_mix") from the historical source; seed
      // independent of run seed and identical for both trial arms.
      const bot = createRunBot("gather_mix", setup, "5130554675137377117");
      bot.useTerrain?.(s.terrainView());
      let view = s.view();
      const ids = new Set<number>();
      let hits = 0,
        stationaryBeyond600 = 0;
      while (!s.over()) {
        for (const c of bot.act(view)) expect(s.enqueue(c, "agent").queued).toBe(true);
        const step = s.stepOnce();
        for (const e of step.events) {
          if (e.kind === EV_SPAWN && e.v2 >> 8 === ranged) ids.add(e.v1);
          if (e.kind !== EV_ENEMY_HIT || !ids.has(e.v1)) continue;
          hits++;
          const a = view.enemies.find((x) => x.id === e.v1),
            b = step.view.enemies.find((x) => x.id === e.v1);
          const target = step.view.adventurers.find((x) => x.id === e.v2);
          if (a && b && target && a.pos.x === b.pos.x && a.pos.y === b.pos.y) {
            const dx = b.pos.x - target.pos.x,
              dy = b.pos.y - target.pos.y,
              d2 = dx * dx + dy * dy;
            if (d2 > 600 * 600 && d2 <= 680 * 680) stationaryBeyond600++;
          }
        }
        view = step.view;
      }
      const result = s.result(),
        replay = s.replay();
      expect(replay.rules_version).toBe(RULES_VERSION);
      expect(replay.play_mode).toBe("debug");
      expect(replay.setup).toEqual(setup);
      expect(replaySession(replay)).toEqual({ result, replay });
      const unmarked = { ...replay };
      delete unmarked.play_mode;
      expect(() => replaySession(unmarked)).toThrow(/debug play mode/);
      expect(() => replaySession({ ...replay, rules_version: RULES_VERSION - 1 })).toThrow(
        /rules version/,
      );
      return {
        spawned: ids.size,
        hits,
        stationaryBeyond600,
        downs: result.record.downs,
        score: result.score,
        endTick: result.end_tick,
      };
    });
    expect(rows.map((x) => x.spawned)).toEqual(previous.spawned);
    expect(rows.map((x) => x.hits)).toEqual(previous.hit);
    expect(rows.map((x) => x.downs)).toEqual(previous.downs);
    expect(rows.map((x) => x.score)).toEqual(previous.score);
    expect(rows.map((x) => x.endTick)).toEqual(previous.endTicks);
    // Public View samples before/after the tick, not the private target-acquisition
    // probe in #534. An old enemy can appear stationary at this sampling boundary,
    // so compare exposure rather than equating the two observation methods.
    expect(rows[1]!.stationaryBeyond600).toBeGreaterThan(rows[0]!.stationaryBeyond600);
  }, 30_000);
