import { firstStateSetup, moreSquadsSetup } from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import { Session, readProfile, runFromProfile, type SavedProfile } from "../src/index.js";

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
    expect(run.setup).toEqual(moreSquadsSetup(2));
    const session = new Session({ seed: 1, setup: run.setup, adjutants: run.adjutants });
    session.stepOnce();
    expect(session.replay().adjutant_log).toMatchObject([
      { tick: 0, squad: 2, enabled: true, kind: "apprentice_goddess" },
    ]);
  });
});
