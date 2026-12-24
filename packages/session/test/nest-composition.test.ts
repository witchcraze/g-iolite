import { BotKind } from "@g-iolite/bots";
import {
  CommandType,
  NodeName,
  RULES_VERSION,
  createViewBuffer,
  newSim,
  type Setup,
} from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  Session,
  deriveAdjutantSeed,
  replaySession,
  resolveSetupPreset,
  runFromProfile,
  firstProfile,
} from "../src/index.js";

describe("nest-composition trial through Session (#413)", () => {
  it("uses the bronze setup and opt-in only, validates and keeps copies; normal formation cannot opt in", () => {
    const base = resolveSetupPreset("jobs_bronze");
    const trial = resolveSetupPreset("nest_composition_trial");
    expect(trial).toEqual({
      ...base,
      nest_composition: true,
      tuning: { ...base.tuning, strong_max_percent: 0 },
    });
    expect(runFromProfile(firstProfile()).setup.nest_composition).toBeUndefined();
    const mutable = { ...trial };
    const s = new Session({ seed: 1, setup: mutable, playMode: "debug" });
    mutable.nest_composition = false;
    expect(s.getSetup().nest_composition).toBe(true);
    expect(s.replay().setup.nest_composition).toBe(true);
    expect(
      () =>
        new Session({ seed: 1, setup: { ...trial, nest_composition: "true" } as unknown as Setup }),
    ).toThrow(/nest_composition/);
    expect(deriveAdjutantSeed({ ...base, nest_composition: false }, 1)).toBe(
      deriveAdjutantSeed(base, 1),
    );
  });

  it("replays a genuine goddess/agent run, including all composition checkpoints and debug provenance", () => {
    const setup = resolveSetupPreset("nest_composition_trial");
    const s = new Session({
      seed: 101,
      setup,
      playMode: "debug",
      adjutants: { 2: { kind: BotKind.ApprenticeGoddess } },
    });
    expect(
      s
        .view()
        .nests.map((n) => n.composition?.profile)
        .sort(),
    ).toEqual(["fast", "group", "strong"]);
    s.enqueue({ type: CommandType.Buy, squad: 2, node: NodeName.Deploy }, "agent");
    while (!s.over()) s.advanceBy(60_000);
    const replay = s.replay();
    expect(replay.rules_version).toBe(RULES_VERSION);
    expect(replay.play_mode).toBe("debug");
    expect(replay.setup.nest_composition).toBe(true);
    expect(replaySession(replay).result).toEqual(s.result());
    expect(replaySession(replay).replay).toEqual(replay);
    expect(() => replaySession({ ...replay, rules_version: RULES_VERSION - 1 })).toThrow(
      /rules version/,
    );
    const core = newSim({ seed: replay.seed, setup: replay.setup });
    const buffer = createViewBuffer();
    expect(JSON.parse(JSON.stringify(core.viewInto(buffer)))).toEqual(core.view());
  });
});
