import { firstStateSetup, moreSquadsSetup } from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  Session,
  firstProfile,
  openForNextRun,
  readProfile,
  resolveSetupPreset,
  runFromProfile,
  withGoddess,
  type SavedProfile,
  type SetupPresetName,
} from "../src/index.js";

function saved(data: object): SavedProfile {
  const r = readProfile(JSON.stringify({ schema_version: 1, stars: 0, opened: [], ...data }));
  if (!r.ok) {
    throw new Error(JSON.stringify(r.errors));
  }
  return r.value;
}

describe("runFromProfile (#207)", () => {
  it("starts from the first state when nothing is open", () => {
    expect(runFromProfile(saved({}))).toEqual({
      setup: firstStateSetup(),
      goddess: "apprentice_goddess",
      adjutants: {},
    });
  });

  it("brings every open squad before the first pick", () => {
    expect(runFromProfile(saved({ opened: ["squads_2"] })).setup).toEqual(moreSquadsSetup(2));
  });

  it("starts from the formation picked last, with its goddess squads on", () => {
    const run = runFromProfile(
      saved({
        opened: ["squads_2", "squads_3"],
        formation: { squad_jobs: ["warrior", "warrior"], abilities: [], goddess_squads: [2] },
      }),
    );
    // Two of three open squads: what the third one opened stays.
    const three = moreSquadsSetup(3);
    expect(run.setup).toEqual({ ...three, squad_jobs: three.squad_jobs.slice(1) });
    const session = new Session({ seed: 1, setup: run.setup, adjutants: run.adjutants });
    session.stepOnce();
    expect(session.replay().adjutant_log).toMatchObject([
      { tick: 0, squad: 2, enabled: true, kind: "apprentice_goddess" },
    ]);
  });
});

describe("the first profile, and opening items (#168)", () => {
  it("begins with nothing, in a form that can be saved", () => {
    const first = firstProfile();
    expect(readProfile(JSON.stringify(first))).toEqual({ ok: true, value: first });
    expect(first).toMatchObject({ stars: 0, opened: [] });
  });

  it("plays the runs that ?setup= gives for the same items", () => {
    let profile: SavedProfile = { ...firstProfile(), stars: 3 + 150 + 300 };
    const steps: [string | null, SetupPresetName][] = [
      [null, "first_state"],
      ["squads_2", "squads_2"],
      ["squads_3", "squads_3"],
      ["squads_4", "squads_4"],
    ];
    for (const [id, preset] of steps) {
      profile = id === null ? profile : openForNextRun(profile, id);
      for (let seed = 1; seed <= 10; seed++) {
        const end = (setup = resolveSetupPreset(preset)): string => {
          const session = new Session({ seed, setup });
          while (!session.over()) {
            session.stepOnce();
          }
          return JSON.stringify(session.result());
        };
        expect(end(runFromProfile(profile).setup)).toBe(end());
      }
    }
    expect(profile).toMatchObject({ stars: 0, opened: ["squads_2", "squads_3", "squads_4"] });
  });

  it("leaves a profile that cannot open the item as it is", () => {
    const poor = saved({ stars: 2 });
    expect(openForNextRun(poor, "squads_2")).toBe(poor);
    const early = saved({ stars: 199 });
    expect(openForNextRun(early, "squads_3")).toBe(early);
  });

  it("brings a squad it opened beside the formation picked last", () => {
    const formation = { squad_jobs: ["warrior"], abilities: [], goddess_squads: [1] };
    expect(openForNextRun(saved({ stars: 3, formation }), "squads_2").formation).toEqual({
      ...formation,
      squad_jobs: ["warrior", "warrior"],
    });
  });
});

describe("withGoddess (#269)", () => {
  it("switches one squad of the next run, and keeps the rest", () => {
    const two = saved({ stars: 150, opened: ["squads_2"] });
    const on = withGoddess(two, 2, true);
    expect(on).toEqual({
      ...two,
      formation: { squad_jobs: ["warrior", "warrior"], abilities: [], goddess_squads: [2] },
    });
    expect(Object.keys(runFromProfile(on).adjutants)).toEqual(["2"]);
    const three = openForNextRun(on, "squads_3");
    expect(withGoddess(three, 1, true).formation?.goddess_squads).toEqual([1, 2]);
    expect(withGoddess(three, 2, false).formation?.goddess_squads).toEqual([]);
  });

  it("does not take a squad that is not there", () => {
    expect(withGoddess(firstProfile(), 2, true).formation?.goddess_squads).toEqual([]);
  });
});
