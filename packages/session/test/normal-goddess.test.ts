import { BotKind } from "@g-iolite/bots";
import { CommandType, runSim } from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  Session,
  firstProfile,
  normalOriginFromProfile,
  openForNextRun,
  readProfile,
  replaySession,
  runFromProfile,
  withAssignedGoddess,
  withGoddess,
  type SavedProfile,
  type SessionReplay,
} from "../src/index.js";

function paid(): SavedProfile {
  let p = { ...firstProfile(), stars: 100_000 };
  for (const id of [
    "squads_2",
    "squads_3",
    "squads_4",
    "squad_limit_up_1",
    "squad_limit_up_2",
    "start_loot_up_1",
    "income_up_1",
    "goddess_pyrite",
    "goddess_level_pyrite_capacity_1",
  ])
    p = openForNextRun(p, id);
  p = withAssignedGoddess(withAssignedGoddess(p, 1, "pyrite"), 2, "pyrite");
  p = withAssignedGoddess(p, 3, null);
  return withGoddess(p, 1, true);
}

function finish(session: Session) {
  while (!session.over()) session.advanceBy(60_000);
  return session.replay();
}

describe("normal goddess identity entitlement (#319)", () => {
  it("selects only opened identities and keeps ON and assignment independent", () => {
    const profile = paid();
    expect(profile.formation?.goddess_ids).toEqual(["pyrite", "pyrite", null, "iolite"]);
    expect(profile.formation?.goddess_squads).toEqual([1]);
    expect(withAssignedGoddess(profile, 1, "mica")).toBe(profile);
    expect(withGoddess(profile, 3, true)).toBe(profile);
    expect(withAssignedGoddess(profile, 1, null).formation?.goddess_squads).toEqual([]);
    expect(withAssignedGoddess(profile, 2, "iolite").formation?.goddess_squads).toEqual([1]);
    const run = runFromProfile(profile);
    expect(Object.keys(run.assignedAdjutants!)).toEqual(["1", "2", "4"]);
    expect(Object.keys(run.adjutants)).toEqual(["1"]);
    expect(run.assignedAdjutants![1]).toEqual(run.assignedAdjutants![2]);
    expect(run.assignedAdjutants![2]).toMatchObject({
      goddess_id: "pyrite",
      capacity_level: 1,
      reaction_level: 0,
    });
  });

  it("requires the marker, exact seats, acquired levels and the derived seed", () => {
    const profile = paid();
    const run = runFromProfile(profile);
    const normalOrigin = normalOriginFromProfile(profile);
    const cfg = { seed: 1, setup: run.setup, playMode: "normal" as const, normalOrigin };
    expect(
      () =>
        new Session({
          ...cfg,
          normalOrigin: { ...normalOrigin, goddess_schema_version: undefined },
        }),
    ).toThrow(/assignment schema/);
    expect(
      () =>
        new Session({
          ...cfg,
          normalOrigin: { ...normalOrigin, goddess_profile_version: undefined },
        }),
    ).toThrow(/assignment schema/);
    expect(
      () =>
        new Session({
          ...cfg,
          normalOrigin: {
            ...normalOrigin,
            formation: { ...normalOrigin.formation, goddess_ids: undefined },
          },
        }),
    ).toThrow(/assignment schema/);
    expect(
      () =>
        new Session({
          ...cfg,
          normalOrigin: {
            ...normalOrigin,
            formation: {
              ...normalOrigin.formation,
              goddess_ids: ["mica", "pyrite", null, "iolite"],
            },
          },
        }),
    ).toThrow(/invalid normal origin/);
    const s = new Session(cfg);
    const pyrite = run.assignedAdjutants![1]!;
    for (const forged of [
      { ...pyrite, capacity_level: 2 },
      { ...pyrite, reaction_level: 1 },
      { ...pyrite, profile_version: 2 },
      { ...pyrite, goddess_id: "trial_basic_a" },
      { ...pyrite, goddess_id: "iolite" },
      { kind: BotKind.ApprenticeGoddess },
    ])
      expect(() => s.setSquadAdjutant(1, forged)).toThrow(/normal profile/);
    expect(() => s.setSquadAdjutant(1, { ...pyrite, bot_seed: 0 })).toThrow(/derived goddess seed/);
    expect(() => s.setSquadAdjutant(3, pyrite)).toThrow(/normal profile/);
    expect(() => s.setAssignedGoddesses(true, 3)).toThrow(/no assigned goddess/);
    expect(() => s.setAllSquadAdjutants(pyrite)).toThrow(/assigned goddess toggles/);
    expect(() =>
      s.setProfiledSquadAdjutants({ 1: pyrite, 2: pyrite, 3: pyrite, 4: pyrite }),
    ).toThrow(/debug/);
    expect(s.getAdjutantSquads()).toEqual([false, false, false, false]);
  });

  it("shares an identity ledger across seats and OFF/ON; replays exact assignment records", () => {
    const p = paid();
    const run = runFromProfile(p);
    const s = new Session({
      seed: 1,
      playMode: "normal",
      normalOrigin: normalOriginFromProfile(p),
      adjutants: run.adjutants,
    });
    s.setAssignedGoddesses(true);
    expect(s.getAdjutantSquads()).toEqual([true, true, false, true]);
    const log = s.replay().adjutant_log;
    s.setAssignedGoddesses(true);
    expect(s.replay().adjutant_log).toEqual(log); // already ON is idempotent
    s.advanceBy(30_000);
    expect(s.over()).toBe(false);
    s.setAssignedGoddesses(false);
    s.setAssignedGoddesses(true);
    expect(s.getAdjutantSquads()).toEqual([true, true, false, true]);
    expect(s.enqueue({ type: CommandType.Move, squad: 3, point: { x: 0, y: 0 } }).queued).toBe(
      true,
    );
    expect(s.enqueue({ type: CommandType.Move, squad: 2, point: { x: 0, y: 0 } }).queued).toBe(
      false,
    );
    s.advanceBy(30_000);
    const commands = s.replay().commands.filter((c) => c.squad <= 2 && c.tick < 600);
    expect(commands.length).toBeGreaterThan(0);
    expect(commands.length).toBeLessThanOrEqual(8); // shared pyrite 6 + capacity level 1 (2)
    const replay = finish(s);
    expect(replay.normal_goddess_schema_version).toBe(1);
    expect(replay.normal_origin).toEqual(normalOriginFromProfile(p));
    expect(replaySession(replay)).toEqual({ replay, result: s.result() });
    expect(runSim({ seed: replay.seed, setup: replay.setup }, replay.commands)).toEqual(s.result());
    expect(() => replaySession({ ...replay, normal_goddess_schema_version: undefined })).toThrow(
      /marker/,
    );
    expect(() => replaySession({ ...replay, normal_origin: undefined })).toThrow(/normal origin/);
    const changed = replay.adjutant_log.map((e, i) => (i === 0 ? { ...e, capacity_level: 3 } : e));
    expect(() => replaySession({ ...replay, adjutant_log: changed })).toThrow(/assigned goddess/);
  });

  it("reads the historical schema-3 implicit Iolite replay but not as a new ordinary start", () => {
    const p = firstProfile();
    const { territory_rules, ...setup } = runFromProfile(p).setup;
    expect(territory_rules).toBe("normalized");
    const s = new Session({
      seed: 2,
      setup,
      adjutants: { 1: { kind: BotKind.ApprenticeGoddess } },
    });
    const raw = finish(s);
    const replay: SessionReplay = {
      ...raw,
      play_mode: "normal",
      normal_ability_schema_version: 3,
      normal_origin: {
        ability_schema_version: 3,
        opened: [],
        formation: { squad_jobs: ["warrior"], abilities: [] },
      },
    };
    expect(
      () => new Session({ seed: 2, setup, playMode: "normal", normalOrigin: replay.normal_origin }),
    ).toThrow(/assignment schema/);
    expect(replaySession(replay)).toEqual({ replay, result: s.result() });
    expect(() =>
      replaySession({
        ...replay,
        normal_origin: { ...replay.normal_origin!, opened: ["goddess_rank_2"] },
      }),
    ).toThrow(/historical normal origin/);
    expect(replaySession({ ...raw, play_mode: "normal" })).toEqual({
      replay: { ...raw, play_mode: "normal" },
      result: s.result(),
    });
  });
});

// Matches the actual mixed ordinary formation selected by the real Worker E2E.
// Compare its explicit setup with the direct Session-derived setup, same
// origin and input clocks. The seed is never passed to the goddess itself.
describe("ordinary mixed formation versus direct preparation (#319)", () => {
  const raw: SavedProfile = {
    schema_version: 4,
    stars: 123,
    opened: [
      "squads_2",
      "squads_3",
      "squads_4",
      "squad_limit_up_1",
      "squad_limit_up_2",
      "squad_limit_up_3",
      "start_loot_up_1",
      "income_up_1",
      "goddess_rank_2",
      "goddess_selenite",
      "goddess_level_selenite_capacity_1",
    ],
    formation: {
      squad_jobs: Array(4).fill("warrior"),
      abilities: [],
      goddess_squads: [1],
      goddess_ids: ["selenite", "selenite", null, "iolite"],
    },
  };
  const parsed = readProfile(JSON.stringify(raw));
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  const run = runFromProfile(parsed.value);
  const normalOrigin = normalOriginFromProfile(parsed.value);

  it.each(Array.from({ length: 10 }, (_, index) => index + 1))(
    "seed %s: same setup, commands and full result",
    (seed) => {
      const config = { seed, playMode: "normal" as const, normalOrigin, adjutants: run.adjutants };
      const explicit = new Session({ ...config, setup: run.setup });
      const direct = new Session(config);
      for (const s of [explicit, direct]) {
        s.setAssignedGoddesses(true, 2);
        s.setAssignedGoddesses(true);
        s.advanceBy(30_000);
        s.setAssignedGoddesses(false);
        s.setAssignedGoddesses(true);
      }
      const actual = finish(explicit);
      const expected = finish(direct);
      expect(actual).toEqual(expected);
      expect(explicit.result()).toEqual(direct.result());
    },
  );
});
