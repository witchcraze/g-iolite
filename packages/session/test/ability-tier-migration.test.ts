import { beforeAll, describe, expect, it } from "vitest";
import { runSim } from "@g-iolite/core";
import {
  Session,
  normalOriginFromProfile,
  readProfile,
  replaySession,
  runFromProfile,
  writeProfile,
  type SavedProfile,
} from "../src/index.js";

const opened = [
  "squads_2",
  "squads_3",
  "squads_4",
  "squad_limit_up_1",
  "squad_limit_up_2",
  "job_knight",
  "ability_brace",
  "ability_charge",
];
const oldProfile = {
  schema_version: 2,
  stars: 123,
  opened,
  formation: {
    squad_jobs: ["knight"],
    abilities: [{ job: "knight", ability: "charge" }],
    goddess_squads: [],
  },
};
function migrate(): SavedProfile {
  const read = readProfile(JSON.stringify(oldProfile));
  if (!read.ok) throw new Error(JSON.stringify(read.errors));
  return read.value;
}
const profile = migrate();
const origin = normalOriginFromProfile(profile);
const run = runFromProfile(profile);
const config = { seed: 2, playMode: "normal" as const, setup: run.setup, normalOrigin: origin };
const legacyOrigin = { opened: origin.opened, formation: origin.formation };

describe("normal ability acquisition origin (#453)", () => {
  it("requires explicit schema and valid narrow legacy ownership for a new run", () => {
    expect(readProfile(writeProfile(profile))).toEqual({ ok: true, value: profile });
    expect(origin).toMatchObject({
      ability_schema_version: 3,
      legacy_abilities: ["ability_charge"],
    });
    expect(origin).not.toHaveProperty("stars");
    expect(run.setup.unlocked.jobs).toEqual(["warrior", "knight"]);
    expect(run.setup.ultimate_jobs).toEqual(["knight"]);
    expect(run.setup.abilities).toEqual([{ job: "knight", ability: "charge" }]);
    expect(new Session(config).getSetup()).toEqual(run.setup);
    expect(() => new Session({ ...config, normalOrigin: legacyOrigin })).toThrow(/schema 3/);
    expect(
      () => new Session({ ...config, normalOrigin: { ...origin, legacy_abilities: undefined } }),
    ).toThrow(/invalid normal origin/);
    expect(
      () =>
        new Session({
          ...config,
          normalOrigin: { ...origin, legacy_abilities: ["ability_charge", "ability_taunt"] },
        }),
    ).toThrow(/invalid normal origin/);
    expect(
      () =>
        new Session({
          ...config,
          normalOrigin: { ...origin, opened: opened.filter((id) => id !== "ability_brace") },
        }),
    ).toThrow(/invalid normal origin/);
    expect(() => new Session({ ...config, playMode: "debug" })).toThrow(/normal play mode/);
    expect(
      () =>
        new Session({ ...config, setup: { ...run.setup, ultimate_jobs: ["knight", "paladin"] } }),
    ).toThrow(/normal plan/);
  });

  describe("replay boundaries", () => {
    let completed: Session;
    beforeAll(() => {
      completed = new Session(config);
      while (!completed.over()) completed.advanceBy(60_000);
    });
    it("keeps acquisition schema 3 and reproduces the actual replay", () => {
      const replay = completed.replay();
      expect(replay.normal_origin).toEqual(origin);
      expect(replaySession(replay)).toEqual({ replay, result: completed.result() });
    });
    it("reconstructs the same historical origin only through explicit legacy replay", () => {
      const replay = { ...completed.replay(), normal_origin: legacyOrigin };
      expect(replaySession(replay)).toEqual({ replay, result: completed.result() });
      expect(runSim({ seed: replay.seed, setup: replay.setup }, replay.commands)).toEqual(
        completed.result(),
      );
    });
    it("rejects invalid unversioned replay claims", () => {
      const replay = completed.replay();
      expect(() =>
        replaySession({
          ...replay,
          normal_origin: { ...legacyOrigin, legacy_abilities: ["ability_charge"] },
        }),
      ).toThrow(/legacy normal origin/);
      expect(() =>
        replaySession({
          ...replay,
          normal_origin: { ...legacyOrigin, opened: opened.filter((id) => id !== "ability_brace") },
        }),
      ).toThrow(/legacy normal origin/);
      expect(() =>
        replaySession({ ...replay, normal_origin: { ...origin, legacy_abilities: undefined } }),
      ).toThrow(/invalid normal origin/);
    });
  });
});
