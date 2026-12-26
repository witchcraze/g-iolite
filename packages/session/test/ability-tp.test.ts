import { describe, expect, it } from "vitest";
import {
  abilityUpgradeNode,
  CommandType,
  NodeName,
  defaultSetup,
  type Setup,
} from "@g-iolite/core";
import {
  createSession,
  debugGoddessTrialAdjutants,
  firstProfile,
  normalOriginFromProfile,
  replaySession,
  resolveSetupPreset,
  SESSION_REJECT_ADJUTANT_ABILITY_SCOPE,
  type SessionReplay,
} from "../src/index.js";

const buy = (squad: number, ability = "snipe") => ({
  type: CommandType.Buy,
  squad,
  node: abilityUpgradeNode(ability),
});
const starter = () => ({
  ...defaultSetup(),
  squad_jobs: ["archer", "archer"],
  start: [
    { squad: 1, job: "archer" },
    { squad: 2, job: "archer" },
  ],
  abilities: [{ job: "archer", ability: "snipe" }],
  ability_levels: { snipe: 3 },
  ability_tp_trial: true,
  tuning: { start_loot: 100, spawn_per_window: 3, loot_per_tick: 0 },
});

describe("debug-only ability TP command boundary (#477)", () => {
  it("requires debug even for raw false and isolates previous MP-only trial", () => {
    const plain = defaultSetup();
    for (const ability_tp_trial of [false, true]) {
      expect(() => createSession({ seed: 1, setup: { ...plain, ability_tp_trial } })).toThrow(
        /ability_tp_trial requires debug/,
      );
      expect(() =>
        createSession({
          seed: 1,
          setup: { ...plain, ability_tp_trial },
          playMode: "normal",
          normalOrigin: normalOriginFromProfile(firstProfile()),
        }),
      ).toThrow(/ability_tp_trial requires debug/);
    }
    expect(() =>
      createSession({
        seed: 1,
        setup: { ...starter(), ability_tp_trial: "true" as unknown as boolean },
        playMode: "debug",
      }),
    ).toThrow(/ability_tp_trial must be true or false/);
    expect(resolveSetupPreset("ability_growth_trial").ability_tp_trial).toBeUndefined();
    expect(resolveSetupPreset("ability_tp_trial").ability_tp_trial).toBe(true);
    const old = createSession({
      seed: 1,
      setup: resolveSetupPreset("ability_growth_trial"),
      playMode: "debug",
    });
    old.enqueue(buy(1));
    const report = old.stepOnce();
    expect(report.rejections).toContainEqual(expect.objectContaining({ reason: "unknown_node" }));
    expect(old.view().squads[0]!.ability_upgrades).toBeUndefined();
    const normal = createSession({
      seed: 1,
      playMode: "normal",
      normalOrigin: normalOriginFromProfile(firstProfile()),
    });
    normal.enqueue(buy(1));
    expect(normal.stepOnce().rejections).toContainEqual(
      expect.objectContaining({ reason: "economy_disabled" }),
    );
  });

  it("honors current player ownership and legacy/custom adjutant squad scope", () => {
    const s = createSession({
      seed: 1,
      setup: starter(),
      playMode: "debug",
      traceGoddessDecisions: true,
    });
    s.setCustomSquadAdjutant(1, {
      act: (v) => [
        { ...buy(2), tick: v.tick },
        { ...buy(1), tick: v.tick },
      ],
    });
    expect(s.enqueue(buy(1))).toMatchObject({ queued: false, rejectedReason: "adjutant_active" });
    expect(s.enqueue(buy(2)).queued).toBe(true);
    const report = s.stepOnce();
    expect(report.rejections).toContainEqual(
      expect.objectContaining({ reason: SESSION_REJECT_ADJUTANT_ABILITY_SCOPE, squad: 2 }),
    );
    expect(report.goddessDecisions).toContainEqual(
      expect.objectContaining({
        outcome: "scope_rejected",
        rejection: SESSION_REJECT_ADJUTANT_ABILITY_SCOPE,
      }),
    );
    expect(s.view().squads.map((q) => q.ability_upgrades?.[0]?.level)).toEqual([1, 1]);
    expect(s.result().record.commands_accepted).toBe(2);
    expect(s.replay().commands).toHaveLength(2);
  });

  it("captures the debug flag, ordered TP purchases and input replay without normal origin", () => {
    const setup: Setup = starter();
    const s = createSession({ seed: 1, setup, playMode: "debug" });
    for (const c of [
      buy(1),
      buy(1),
      buy(2),
      { type: CommandType.Buy, squad: 1, node: NodeName.Upgrade },
    ])
      s.enqueue(c);
    const report = s.stepOnce();
    expect(report.rejections).toEqual([]);
    const first = s.view().squads[0]!.ability_upgrades![0]!;
    expect(first).toMatchObject({ level: 2, cap: 4, next_cost: 36 });
    while (!s.over()) s.advanceBy(60_000);
    const replay = s.replay();
    expect(replay.play_mode).toBe("debug");
    expect(replay.setup.ability_tp_trial).toBe(true);
    expect(replay).not.toHaveProperty("normal_origin");
    expect(replaySession(JSON.parse(JSON.stringify(replay)) as SessionReplay)).toEqual({
      replay,
      result: s.result(),
    });
    expect(() => replaySession({ ...replay, play_mode: "normal" })).toThrow();
  });
});

describe("explicit ability TP goddess profile trial (#478)", () => {
  const configs = debugGoddessTrialAdjutants("shared_ability_tp", 2);
  it("requires trial preparation and debug mode through single, bulk and replay validation", () => {
    const plain = { ...starter(), ability_tp_trial: undefined };
    const s = createSession({ seed: 1, setup: plain, playMode: "debug" });
    expect(() => s.setSquadAdjutant(1, configs[1]!)).toThrow(/ability_tp_trial/);
    expect(() => s.setAllSquadAdjutants(configs[1]!)).toThrow(/ability_tp_trial/);
    const mixed = { ...debugGoddessTrialAdjutants("shared_basic", 2), 2: configs[2]! };
    expect(() => s.setProfiledSquadAdjutants(mixed)).toThrow(/ability_tp_trial/);
    expect(s.getAdjutantSquads()).toEqual([false, false]);
    expect(() => createSession({ seed: 1, setup: starter(), adjutants: configs })).toThrow(/debug/);
    const trial = createSession({
      seed: 1,
      setup: starter(),
      playMode: "debug",
      adjutants: configs,
    });
    const invalid = { ...trial.replay(), setup: plain };
    expect(() => replaySession(invalid)).toThrow(/ability_tp_trial/);
  });

  it("reconstructs the new identity deterministically under existing shared capacity and keeps cheapest control", () => {
    const setup = starter();
    for (const name of ["shared_basic", "shared_ability_tp"] as const) {
      const s = createSession({
        seed: 1,
        setup,
        playMode: "debug",
        adjutants: debugGoddessTrialAdjutants(name, 2),
        traceGoddessDecisions: true,
      });
      expect(s.enqueue(buy(1)).queued).toBe(false);
      while (!s.over()) s.advanceBy(60_000);
      const replay = s.replay();
      const counts = new Map<number, number>();
      for (const c of replay.commands) {
        const minute = Math.trunc(c.tick / 600);
        counts.set(minute, (counts.get(minute) ?? 0) + 1);
      }
      expect(Math.max(0, ...counts.values())).toBeLessThanOrEqual(6);
      if (name === "shared_basic")
        expect(replay.commands.some((c) => c.node?.startsWith("ability_upgrade:"))).toBe(false);
      expect(replaySession(replay).result).toEqual(s.result());
    }
  });
});
