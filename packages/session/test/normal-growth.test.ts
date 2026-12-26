import { CommandType, abilityUpgradeNode, runSim, type Setup } from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  createSession,
  defaultChart,
  debugGoddessTrialAdjutants,
  firstProfile,
  isCurrentNormalReplay,
  normalOriginFromProfile,
  openItem,
  replaySession,
  runFromProfile,
  type SavedProfile,
  type SessionReplay,
} from "../src/index.js";

function acquired(...ids: string[]): SavedProfile {
  const chart = defaultChart();
  const needed = new Set(ids);
  for (const id of needed)
    chart.find((row) => row.id === id)!.requires.forEach((need) => needed.add(need));
  return {
    ...firstProfile(),
    opened: chart.filter((row) => needed.has(row.id)).map((row) => row.id),
    formation: {
      squad_jobs: ["knight"],
      abilities: [{ job: "knight", ability: "brace" }],
      goddess_ids: ["iolite"],
      goddess_squads: [],
    },
  };
}

const grown = acquired(
  "job_level_knight_2",
  "ability_level_brace_2",
  "ultimate_level_knight_1",
  "start_loot_up_2",
);
const earlier = acquired("job_knight", "ability_brace", "start_loot_up_2");
const origin = normalOriginFromProfile(grown);
const setup = runFromProfile(grown).setup;
const buy = { type: CommandType.Buy, squad: 1, node: abilityUpgradeNode("brace") };
const config = { seed: 9, playMode: "normal" as const, normalOrigin: origin };

describe("ordinary growth entitlement boundary (#486)", () => {
  it("derives all three maps from profile, including TP permission, and reconstructs the exact command replay", () => {
    const s = createSession(config);
    expect(s.getSetup()).toEqual(setup);
    expect(s.getSetup()).toMatchObject({
      territory_rules: "normalized",
      job_levels: { knight: 2 },
      ability_levels: { brace: 2 },
      ability_tp_trial: true,
      ultimate_levels: { knight: 1 },
    });
    expect(createSession({ ...config, setup }).getSetup()).toEqual(setup);
    expect(() =>
      s.setSquadAdjutant(1, debugGoddessTrialAdjutants("shared_ability_tp", 1)[1]!),
    ).toThrow(/normal profile/);
    expect(s.view().squads[0]?.ability_upgrades?.[0]).toMatchObject({ level: 0, cap: 3 });
    s.enqueue(buy);
    expect(s.stepOnce().rejections).toEqual([]);
    expect(s.view().squads[0]?.ability_upgrades?.[0]?.level).toBe(1);
    while (!s.over()) s.advanceBy(60_000);
    const replay = s.replay();
    expect(replay.normal_growth_schema_version).toBe(1);
    expect(replay.normal_origin?.growth_schema_version).toBe(1);
    expect(isCurrentNormalReplay(replay)).toBe(true);
    expect(replaySession(JSON.parse(JSON.stringify(replay)) as SessionReplay)).toEqual({
      replay,
      result: s.result(),
    });
    expect(runSim({ seed: replay.seed, setup: replay.setup }, replay.commands)).toEqual(s.result());
    expect(() => replaySession({ ...replay, normal_growth_schema_version: undefined })).toThrow(
      /marker/,
    );
    expect(() =>
      replaySession({ ...replay, normal_origin: { ...origin, growth_schema_version: undefined } }),
    ).toThrow(/growth schema/);
    expect(() => replaySession({ ...replay, play_mode: "debug" })).toThrow(/normal play mode/);
    expect(() =>
      replaySession({ ...replay, setup: { ...setup, ability_levels: { brace: 3 } } }),
    ).toThrow(/normal plan/);
  });

  it("rejects forged raw maps, false/empty/zero values, extra trial fields and unowned purchases", () => {
    const previous = normalOriginFromProfile(earlier);
    const { territory_rules: _, ...base } = runFromProfile(earlier).setup;
    void _;
    const rawCases: ReadonlyArray<Partial<Setup>> = [
      { job_levels: {} },
      { job_levels: { knight: 0 } },
      { job_levels: { knight: 1 } },
      { ability_levels: {} },
      { ability_levels: { brace: 0 } },
      { ability_levels: { brace: 2 } },
      { ability_tp_trial: false },
      { ability_tp_trial: true },
      { ultimate_levels: {} },
      { ultimate_levels: { knight: 0 } },
      { ultimate_levels: { knight: 1 } },
    ];
    for (const raw of rawCases) {
      expect(() =>
        createSession({ ...config, normalOrigin: previous, setup: { ...base, ...raw } }),
      ).toThrow(/normal plan/);
      expect(() => createSession({ seed: 9, setup: { ...base, ...raw } })).toThrow(
        /requires debug/,
      );
    }
    expect(() =>
      createSession({
        ...config,
        setup: { ...setup, ability_levels: new Date() as unknown as Setup["ability_levels"] },
      }),
    ).toThrow(/normal plan/);
    expect(() =>
      createSession({ ...config, setup: { ...setup, guild_attack_trial: true } as Setup }),
    ).toThrow(/normal plan/);
    expect(() =>
      createSession({
        ...config,
        normalOrigin: {
          ...origin,
          opened: origin.opened.filter((id) => id !== "job_level_knight_1"),
        },
      }),
    ).toThrow(/invalid normal origin/);
    expect(() =>
      createSession({ ...config, normalOrigin: { ...origin, growth_schema_version: undefined } }),
    ).toThrow(/growth schema/);
    expect(() => createSession({ ...config, playMode: "debug" })).toThrow(/normal play mode/);
    // The current normal origin permits only its canonical growth fields;
    // #495's unrelated reward trial is still debug-only (even explicit false).
    for (const nest_reward_trial of [true, false]) {
      expect(() => createSession({ ...config, setup: { ...setup, nest_reward_trial } })).toThrow(
        /normal plan/,
      );
    }
    expect(createSession(config).getSetup().nest_reward_trial).toBeUndefined();
    const noGrowth = createSession({ ...config, normalOrigin: previous });
    noGrowth.enqueue(buy);
    expect(noGrowth.stepOnce().rejections).toContainEqual(
      expect.objectContaining({ reason: "unknown_node" }),
    );
  });

  it("purchased technique growth affects an actual normal fixed cast before HP saturation", () => {
    const p = {
      ...acquired("job_archmage", "start_loot_up_1", "income_up_1", "squad_limit_up_3"),
      stars: 5500,
      formation: {
        squad_jobs: ["archmage"],
        abilities: [],
        goddess_ids: ["iolite"] as const,
        goddess_squads: [],
      },
    };
    const paid = openItem(p, "ultimate_level_archmage_1");
    if (!paid.ok) throw new Error(JSON.stringify(paid.errors));
    const sessions = [p, paid.value].map((profile) =>
      createSession({
        seed: 6,
        playMode: "normal",
        normalOrigin: normalOriginFromProfile(profile),
      }),
    );
    expect(sessions[0]!.getSetup().ultimate_levels).toBeUndefined();
    expect(sessions[1]!.getSetup().ultimate_levels).toEqual({ archmage: 1 });
    for (const s of sessions) while (s.tick() < 605 && !s.over()) s.stepOnce();
    const offers = sessions.map((s) => s.view().squads[0]!.ultimate!);
    expect(offers).toEqual([
      { job: "archmage", ready: true, remaining_ticks: 0, target_count: 8, effective_total: 1740 },
      { job: "archmage", ready: true, remaining_ticks: 0, target_count: 8, effective_total: 1894 },
    ]);
    for (const s of sessions) {
      expect(s.enqueue({ type: CommandType.Ultimate, squad: 1 }).queued).toBe(true);
      expect(s.stepOnce().rejections).toEqual([]);
    }
    expect(sessions.map((s) => s.result().record.ultimates?.[0]?.effective_total)).toEqual([
      1740, 1894,
    ]);
    expect(sessions.map((s) => s.result().record.ultimates?.[0]?.target_count)).toEqual([8, 8]);
    expect(sessions.map((s) => s.view().squads[0]!.ultimate?.remaining_ticks)).toEqual([599, 599]);
  });

  it("preserves old roster replay metadata without granting new MP entitlement or accepting new purchased IDs", () => {
    const normalOrigin = normalOriginFromProfile(earlier);
    const session = createSession({ ...config, normalOrigin });
    while (!session.over()) session.advanceBy(60_000);
    const current = session.replay();
    const { normal_growth_schema_version: _, normal_origin: _origin, ...rest } = current;
    const { growth_schema_version: _growth, ...oldOrigin } = normalOrigin;
    void _;
    void _origin;
    void _growth;
    const forged: SessionReplay = { ...rest, normal_origin: oldOrigin };
    expect(isCurrentNormalReplay(forged)).toBe(false);
    expect(() => replaySession(forged)).toThrow(/normal plan/);
    const { territory_rules: _territory, ...legacySetup } = current.setup;
    void _territory;
    const historical = createSession({ seed: config.seed, playMode: "debug", setup: legacySetup });
    while (!historical.over()) historical.advanceBy(60_000);
    const old: SessionReplay = {
      ...historical.replay(),
      play_mode: "normal",
      normal_ability_schema_version: 3,
      normal_goddess_schema_version: 1,
      normal_origin: oldOrigin,
    };
    expect(isCurrentNormalReplay(old)).toBe(false);
    expect(replaySession(old)).toEqual({ replay: old, result: historical.result() });
    expect(isCurrentNormalReplay({ ...current, rules_version: 37 })).toBe(false);
    expect(() => replaySession({ ...current, rules_version: 37 })).toThrow(/rules version 37/);
    expect(isCurrentNormalReplay(replaySession(old).replay)).toBe(false);
    expect(() => createSession({ ...config, normalOrigin: oldOrigin })).toThrow(/growth schema/);
    expect(() =>
      replaySession({ ...old, normal_origin: { ...oldOrigin, opened: origin.opened } }),
    ).toThrow(/historical V4 ownership/);
    expect(isCurrentNormalReplay({ ...old, play_mode: "debug" })).toBe(false);
  });
});
