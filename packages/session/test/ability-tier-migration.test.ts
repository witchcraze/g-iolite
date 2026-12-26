import { beforeAll, describe, expect, it } from "vitest";
import { planRun, readLegacyProfileV5 } from "@g-iolite/core/meta";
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
const legacyOrigin = {
  opened: origin.opened,
  formation: { squad_jobs: origin.formation.squad_jobs, abilities: oldProfile.formation.abilities },
};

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
    expect(run.setup.abilities).toEqual([
      { job: "warrior", ability: "brace" },
      { job: "knight", ability: "brace" },
    ]);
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

  it("records schema 3 for a basic new ordinary run without techniques or additional slots", () => {
    const data = readProfile(
      JSON.stringify({ schema_version: 3, stars: 0, opened: [], formation: null }),
    );
    if (!data.ok) throw new Error(JSON.stringify(data.errors));
    const origin = normalOriginFromProfile(data.value);
    expect(
      new Session({ seed: 2, playMode: "normal", normalOrigin: origin }).replay(),
    ).toMatchObject({
      normal_ability_schema_version: 3,
      normal_origin: origin,
    });
  });

  it("rejects a raw new normal run, but accepts the historic one-slot normal replay", () => {
    const legacy = readLegacyProfileV5(
      JSON.stringify({
        ...oldProfile,
        opened: opened.filter((id) => id !== "job_knight"),
        formation: {
          squad_jobs: ["warrior"],
          abilities: [{ job: "warrior", ability: "charge" }],
          goddess_squads: [],
        },
      }),
    );
    if (!legacy.ok) throw new Error(JSON.stringify(legacy.errors));
    const plan = planRun(legacy.value, legacy.value.formation!);
    if (!plan.ok) throw new Error("legacy plan");
    const setup = plan.value.setup;
    expect(setup.ultimate_jobs).toBeUndefined();
    expect(setup.ability_slots).toBeUndefined();
    expect(setup.unlocked.jobs).toEqual(["warrior"]);
    expect(() => new Session({ seed: 2, setup, playMode: "normal" })).toThrow(/normal origin/);
    const raw = new Session({ seed: 2, setup });
    while (!raw.over()) raw.advanceBy(60_000);
    const replay = { ...raw.replay(), play_mode: "normal" as const };
    expect(replaySession(replay)).toEqual({ replay, result: raw.result() });
  });

  describe("replay boundaries", () => {
    let completed: Session;
    beforeAll(() => {
      completed = new Session(config);
      while (!completed.over()) completed.advanceBy(60_000);
    });
    it("keeps acquisition schema 3 and reproduces the actual replay", () => {
      const replay = completed.replay();
      expect(replay.normal_ability_schema_version).toBe(3);
      expect(replay.normal_origin).toEqual(origin);
      expect(replaySession(replay)).toEqual({ replay, result: completed.result() });
    });
    it("reconstructs the same historical origin only through explicit legacy replay", () => {
      const {
        normal_ability_schema_version: _schema,
        normal_goddess_schema_version: _goddessSchema,
        normal_growth_schema_version: _growthSchema,
        normal_economy_schema_version: _economySchema,
        ...current
      } = completed.replay();
      void _schema;
      void _goddessSchema;
      void _growthSchema;
      void _economySchema;
      expect(() => replaySession({ ...current, normal_origin: legacyOrigin })).toThrow(
        /normal plan/,
      );
      const old = readLegacyProfileV5(JSON.stringify(oldProfile));
      if (!old.ok) throw new Error("old profile");
      const plan = planRun(old.value, old.value.formation!);
      if (!plan.ok) throw new Error("old plan");
      const setup = plan.value.setup;
      const historical = new Session({ seed: config.seed, setup, playMode: "debug" });
      while (!historical.over()) historical.advanceBy(60_000);
      const replay = {
        ...historical.replay(),
        play_mode: "normal" as const,
        normal_origin: legacyOrigin,
      };
      expect(replaySession(replay)).toEqual({ replay, result: historical.result() });
      expect(runSim({ seed: replay.seed, setup: replay.setup }, replay.commands)).toEqual(
        historical.result(),
      );
    });
    it("rejects invalid unversioned replay claims", () => {
      const replay = completed.replay();
      const old = {
        ...replay,
        normal_ability_schema_version: undefined,
        normal_goddess_schema_version: undefined,
        normal_growth_schema_version: undefined,
        normal_economy_schema_version: undefined,
      };
      expect(() => replaySession({ ...replay, normal_origin: undefined })).toThrow(
        /schema 3.*normal origin/,
      );
      expect(() => replaySession({ ...replay, normal_ability_schema_version: undefined })).toThrow(
        /schema marker/,
      );
      expect(() =>
        replaySession({
          ...old,
          normal_origin: { ...legacyOrigin, legacy_abilities: ["ability_charge"] },
        }),
      ).toThrow(/legacy normal origin/);
      expect(() =>
        replaySession({
          ...old,
          normal_origin: { ...legacyOrigin, opened: opened.filter((id) => id !== "ability_brace") },
        }),
      ).toThrow(/legacy normal origin/);
      expect(() =>
        replaySession({ ...replay, normal_origin: { ...origin, legacy_abilities: undefined } }),
      ).toThrow(/invalid normal origin/);
    });
  });
});
