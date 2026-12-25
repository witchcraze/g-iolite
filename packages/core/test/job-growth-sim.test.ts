import { describe, expect, it } from "vitest";
import {
  CommandType,
  NodeName,
  defaultSetup,
  firstStateSetup,
  newSim,
  validateSetup,
  type Setup,
} from "../src/index.js";

function trial(): Setup {
  return {
    unlocked: { jobs: ["warrior", "knight", "paladin", "archer"], abilities: [] },
    squad_jobs: ["warrior", "knight", "paladin", "archer"],
    start: [
      { squad: 1, job: "warrior" },
      { squad: 2, job: "knight" },
      { squad: 3, job: "paladin" },
      { squad: 4, job: "archer" },
    ],
    abilities: [],
    squad_limit: 2,
    job_levels: { warrior: 3, knight: 2, paladin: 1 },
    tuning: {
      start_loot: 10000,
      upgrade_step_percent: 0,
      upgrade_growth_percent: 50,
      recruit_stage_percent: 100,
      adventurer_hp_percent: 100,
    },
  };
}

describe("job MP growth simulation (#175)", () => {
  it("uses a shared single base multiplier at spawn and for every later upgrade/recruit", () => {
    const s = newSim({ seed: 1, setup: trial() });
    expect(
      s.view().adventurers.map(({ job, max_hp, attack }) => ({ job, max_hp, attack })),
    ).toEqual([
      { job: "warrior", max_hp: 1170, attack: 117 },
      { job: "knight", max_hp: 1560, attack: 143 },
      { job: "paladin", max_hp: 2015, attack: 175 },
      { job: "archer", max_hp: 550, attack: 75 },
    ]);
    s.step([
      { tick: 0, type: CommandType.Buy, squad: 1, node: NodeName.Upgrade },
      { tick: 0, type: CommandType.Buy, squad: 1, node: NodeName.Recruit },
    ]);
    const squad = s.view().adventurers.filter((a) => a.squad === 1);
    expect(squad).toHaveLength(2);
    expect(squad.map(({ max_hp, attack, stage }) => ({ max_hp, attack, stage }))).toEqual([
      { max_hp: 1755, attack: 175, stage: 2 },
      { max_hp: 1755, attack: 175, stage: 2 },
    ]);
    s.step([{ tick: 1, type: CommandType.Buy, squad: 1, node: NodeName.Upgrade }]);
    expect(
      s
        .view()
        .adventurers.filter((a) => a.squad === 1)
        .map((a) => a.max_hp),
    ).toEqual([2632, 2632]);
  });

  it.each([defaultSetup(), firstStateSetup()])(
    "keeps zero and omitted setup/results identical",
    (base) => {
      const a = newSim({ seed: 3, setup: base });
      const b = newSim({ seed: 3, setup: { ...base, job_levels: { warrior: 0 } } });
      for (let i = 0; i < 100; i++) {
        a.step([]);
        b.step([]);
      }
      expect(b.view()).toEqual(a.view());
      expect(b.result()).toEqual(a.result());
      expect(b.replay()).toEqual(a.replay());
    },
  );

  it("keeps canonical purchased identity even when total and effective bases are equal", () => {
    const base = trial();
    const a = newSim({ seed: 5, setup: base });
    const b = newSim({
      seed: 5,
      setup: { ...base, job_levels: { paladin: 1, knight: 2, warrior: 3, archer: 0 } },
    });
    const c = newSim({
      seed: 5,
      setup: { ...base, job_levels: { paladin: 3, knight: 2, warrior: 1 } },
    });
    expect(b.view()).toEqual(a.view());
    expect(b.replay()).toEqual(a.replay());
    expect(c.view()).toEqual(a.view());
    expect(c.stateHashHex()).not.toBe(a.stateHashHex());
  });

  it("rejects raw invalid shape, unlocked IDs, and range before cloning", () => {
    for (const job_levels of [
      null,
      [],
      { warrior: 4 },
      { mage: 1 },
      Object.create({ warrior: 1 }),
    ]) {
      const setup = { ...trial(), job_levels } as Setup;
      expect(validateSetup(setup).length).toBeGreaterThan(0);
      expect(() => newSim({ seed: 2, setup })).toThrow(/job_levels/);
    }
  });
});
