import { readFileSync } from "node:fs";
import { BotKind } from "@g-iolite/bots";
import {
  CommandType,
  NodeName,
  RULES_VERSION,
  createViewBuffer,
  newSim,
  type Setup,
  type Result,
} from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  Session,
  adjutantKindForPreset,
  type SessionReplay,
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

  it("generates the actual #413 old-kind run anew under the current rule (#184)", () => {
    const legacy = JSON.parse(
      readFileSync(
        new URL("./fixtures/nest-composition-legacy-replay.json", import.meta.url),
        "utf8",
      ),
    ) as {
      source_commit: string;
      replay: SessionReplay;
      result: Result;
    };
    expect(legacy.source_commit).toBe("dbb9aa492bf90ba89f38bc574934bbc23a7412b3");
    expect(legacy.replay.rules_version).toBe(18);
    expect(legacy.replay.setup.nest_composition).toBe(true);
    expect(legacy.replay.adjutant_log.filter((x) => x.enabled).map((e) => e.kind)).toEqual(
      Array(4).fill(BotKind.Goddess),
    );
    expect(legacy.replay.hash).toBe("676b4e8f39dc3f5e");
    expect(legacy.replay.commands).toHaveLength(55);
    expect(() => replaySession(legacy.replay)).toThrow(/rules version/);
    const current = JSON.parse(
      readFileSync(
        new URL("./fixtures/nest-composition-legacy-replay-rule19.json", import.meta.url),
        "utf8",
      ),
    ) as typeof legacy;
    expect(current.source_commit).toBe("d6b60bb4755a3e5d20dff7628e67eb31229bcdf1");
    expect(current.replay.rules_version).toBe(19);
    expect(current.replay.setup).toEqual(legacy.replay.setup);
    expect(current.replay.adjutant_log).toEqual(legacy.replay.adjutant_log);
    expect(current.replay.commands).toEqual(legacy.replay.commands);
    expect(current.replay.hash).toBe(legacy.replay.hash);
    expect(() => replaySession(current.replay)).toThrow(/rules version/);

    // Re-run from the original inputs and real old-kind decisions; preserve
    // both historical files instead of relabeling their replay headers.
    const fresh = new Session({
      seed: current.replay.seed,
      setup: current.replay.setup,
      playMode: "debug",
    });
    fresh.setAllSquadAdjutants({ kind: BotKind.Goddess });
    while (!fresh.over()) fresh.advanceBy(60_000);
    expect(fresh.result()).toEqual(current.result);
    const replay = fresh.replay();
    expect(replay.rules_version).toBe(RULES_VERSION);
    const { rules_version: version, ...oldFields } = current.replay;
    expect(version).toBe(19);
    const { rules_version: freshVersion, ...freshFields } = replay;
    expect(freshVersion).toBe(RULES_VERSION);
    expect(freshFields).toEqual(oldFields);
    expect(replaySession(replay)).toEqual({ result: fresh.result(), replay });
  });

  it("selects the new kind only in the explicit trial and replays new actual goddess commands", () => {
    const kind = adjutantKindForPreset("nest_composition_trial");
    expect(kind).toBe(BotKind.CompositionGoddess);
    expect(adjutantKindForPreset("default")).toBe(BotKind.Goddess);
    expect(adjutantKindForPreset("ability_slots_trial")).toBe(BotKind.Goddess);
    expect(runFromProfile(firstProfile()).goddess).toBe(BotKind.ApprenticeGoddess);
    const old = new Session({ seed: 1, setup: resolveSetupPreset("jobs_bronze") });
    expect(() => old.setSquadAdjutant(2, { kind })).toThrow(/requires nest_composition/);
    expect(old.getAdjutantSquads()).toEqual([false, false, false, false]);
    const s = new Session({
      seed: 101,
      setup: resolveSetupPreset("nest_composition_trial"),
      playMode: "debug",
    });
    s.setAllSquadAdjutants({ kind });
    while (!s.over()) s.advanceBy(60_000);
    const replay = s.replay();
    expect(replay.rules_version).toBe(RULES_VERSION);
    expect(replay.adjutant_log.filter((x) => x.enabled).map((e) => e.kind)).toEqual(
      Array(4).fill(kind),
    );
    expect(replay.command_sources).toContain("adjutant");
    expect(replaySession(replay)).toEqual({ result: s.result(), replay });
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

it("exposes the ranged candidate only in the explicit accelerated debug trial and replays it (#416)", () => {
  const setup = resolveSetupPreset("ranged_enemy_trial");
  expect(setup.enemy_kinds).toEqual(["normal", "strong", "fast", "ranged"]);
  expect(adjutantKindForPreset("ranged_enemy_trial")).toBe(BotKind.CompositionGoddess);
  expect(runFromProfile(firstProfile()).setup.enemy_kinds ?? []).not.toContain("ranged");
  expect(() => new Session({ seed: 1, setup, playMode: "normal" })).toThrow(/debug play mode/);
  expect(() => new Session({ seed: 1, setup })).toThrow(/debug play mode/);
  expect(
    () => new Session({ seed: 1, setup: resolveSetupPreset("nest_composition_trial") }),
  ).not.toThrow();
  for (const seed of [1, 101]) {
    const s = new Session({ seed, setup, playMode: "debug" });
    s.setAllSquadAdjutants({ kind: BotKind.CompositionGoddess });
    let phase = 0,
      shown = false,
      spawned = false;
    while (!s.over()) {
      const v = s.stepOnce().view;
      phase = Math.max(phase, ...v.nests.map((n) => n.composition?.phase ?? 0));
      shown ||= v.markers.some((m) => (m.kind_counts?.ranged ?? 0) > 0);
      spawned ||= v.enemies.some((e) => e.kind === "ranged");
    }
    expect({ phase, shown, spawned }).toEqual({ phase: 6, shown: true, spawned: true });
    const replay = s.replay();
    expect(replay.rules_version).toBe(RULES_VERSION);
    expect(replaySession(replay)).toEqual({ result: s.result(), replay });
    expect(() => replaySession({ ...replay, play_mode: "normal" })).toThrow(/debug play mode/);
    const { play_mode: mode, ...withoutMode } = replay;
    expect(mode).toBe("debug");
    expect(() => replaySession(withoutMode)).toThrow(/debug play mode/);
  }
});
