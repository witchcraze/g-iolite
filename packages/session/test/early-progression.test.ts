import { describe, expect, it } from "vitest";
import { resolveTuning } from "@g-iolite/core";
import {
  Session,
  firstProfile,
  normalOriginFromProfile,
  runFromProfile,
  normalRunStars,
  applyNormalRunResult,
  openForNextRun,
  openItem,
  replaySession,
  withGoddess,
  withSquadJob,
  readProfile,
  writeProfile,
  resolveSetupPreset,
  type SavedProfile,
  type SessionReplay,
} from "../src/index.js";

function run(profile: SavedProfile, seed: number) {
  const plan = runFromProfile(profile);
  const s = new Session({
    seed,
    playMode: "normal",
    normalOrigin: normalOriginFromProfile(profile),
    adjutants: plan.adjutants,
  });
  while (!s.over()) s.stepOnce();
  const result = s.result(),
    replay = s.replay();
  expect(replaySession(JSON.parse(JSON.stringify(replay)) as SessionReplay)).toEqual({
    replay,
    result,
  });
  expect(normalRunStars(result, replay)!.total).toBeGreaterThanOrEqual(3);
  expect(result.loot).toBe(0);
  const next = applyNormalRunResult(profile, result, replay);
  expect(readProfile(writeProfile(next))).toEqual({ ok: true, value: next });
  return { result, next };
}

describe("early normal MP progression (#597)", () => {
  it.each([1, 101])(
    "offers both two-adventurer starts after the first actual run, seed %i",
    (seed) => {
      const p = withGoddess(firstProfile(), 1, true);
      const { next: earned } = run(p, seed);
      expect(earned.stars).toBeGreaterThanOrEqual(3);
      const split = withGoddess(openForNextRun(earned, "squads_2"), 2, true);
      const stacked = openForNextRun(earned, "squad_limit_up_1");
      expect(split.stars).toBe(earned.stars - 3);
      expect(stacked.stars).toBe(earned.stars - 3);
      const a = runFromProfile(split).setup,
        b = runFromProfile(stacked).setup;
      expect(a.start.map((m) => m.squad)).toEqual([1, 2]);
      expect(b.start.map((m) => m.squad)).toEqual([1, 1]);
      expect(a.squad_limit).toBe(1);
      expect(b.squad_limit).toBe(2);
      const expected = resolveTuning(runFromProfile(p).setup.tuning).tuning;
      for (const setup of [a, b]) {
        expect(resolveTuning(setup.tuning).tuning.spawn_per_window).toBe(expected.spawn_per_window);
        expect(setup.apex_kinds).toEqual(["fortress", "heavy", "boss"]);
      }
      for (const path of [split, stacked]) {
        const second = run(path, seed).next;
        if (path === split) {
          const both = openForNextRun(second, "squad_limit_up_1");
          expect(both.stars).toBe(second.stars - 3);
          expect(runFromProfile(both).setup.start.map((m) => m.squad)).toEqual([1, 1, 2, 2]);
          run(both, seed);
        }
        const third = run(second, seed).next;
        // No injected MP: by the third completed run either path can obtain
        // another basic profession, independent of the other growth line.
        for (const job of ["archer", "mage", "priest"]) {
          const purchased = openForNextRun(third, `job_${job}`);
          expect(purchased.stars).toBe(third.stars - 6);
          expect(runFromProfile(withSquadJob(purchased, 1, job)).setup.squad_jobs[0]).toBe(job);
        }
        expect(openItem(third, "job_level_warrior_1").ok).toBe(true);
      }
      expect(
        resolveTuning(resolveSetupPreset("squads_2").tuning).tuning.spawn_per_window,
      ).toBeGreaterThan(expected.spawn_per_window);
      expect(resolveSetupPreset("first_state").apex_kinds).toEqual(["fortress"]);
    },
  );

  it("makes minor stat, passive and goddess improvements visible without another trunk purchase", () => {
    const p = { ...firstProfile(), stars: 50 };
    const buy = (profile: SavedProfile, id: string) => {
      const next = openForNextRun(profile, id);
      expect(next, id).not.toBe(profile);
      return next;
    };
    const s = (profile: SavedProfile) =>
      new Session({
        seed: 1,
        playMode: "normal",
        normalOrigin: normalOriginFromProfile(profile),
      });
    const before = s(p).view().adventurers[0]!;
    const grown = buy(p, "job_level_warrior_1");
    const after = s(grown).view().adventurers[0]!;
    expect(after.max_hp).toBeGreaterThan(before.max_hp);
    expect(after.attack).toBeGreaterThan(before.attack);
    const brace = buy(grown, "ability_brace");
    expect(runFromProfile(brace).setup.abilities).toEqual([{ job: "warrior", ability: "brace" }]);
    const goddess = buy(
      buy(brace, "goddess_level_iolite_capacity_1"),
      "goddess_level_iolite_reaction_1",
    );
    expect(runFromProfile(goddess).assignedAdjutants?.[1]).toMatchObject({
      capacity_level: 1,
      reaction_level: 1,
    });
  });
});
