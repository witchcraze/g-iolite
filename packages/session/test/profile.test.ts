import {
  JobTier,
  firstStateSetup,
  moreMembersSetup,
  moreSquadsSetup,
  runSim,
  type Setup,
} from "@g-iolite/core";
import { stage4JobSetup, stage5AbilitySetup, planRun } from "@g-iolite/core/meta";
import { describe, expect, it } from "vitest";
import {
  Session,
  defaultChart,
  firstProfile,
  isAvailable,
  normalOriginFromProfile,
  openForNextRun,
  readProfile,
  replaySession,
  resolveSetupPreset,
  runFromProfile,
  withGoddess,
  withJobAbility,
  withJobAbilityAt,
  withSquadJob,
  writeProfile,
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
      setup: {
        ...firstStateSetup(),
        territory_rules: "normalized",
        nest_composition_rules: "profiled",
        guild_attack_rules: "persistent",
        economy_rules: "none",
        ability_rules: "lineage_passive",
        apex_kinds: ["fortress", "heavy", "boss"],
        tuning: {
          ...firstStateSetup().tuning,
          start_loot: 0,
          loot_per_tick: 0,
          guild_damage_ratio: 1,
        },
      },
      goddess: "apprentice_goddess",
      adjutants: {},
      assignedAdjutants: {
        1: {
          kind: "profiled_goddess",
          goddess_id: "iolite",
          profile_version: 1,
          capacity_level: 0,
          reaction_level: 0,
        },
      },
    });
  });

  it("brings every open squad before the first pick", () => {
    expect(runFromProfile(saved({ opened: ["squads_2"] })).setup).toEqual({
      ...moreSquadsSetup(2),
      start: [
        { squad: 1, job: "warrior" },
        { squad: 2, job: "warrior" },
      ],
      territory_rules: "normalized",
      nest_composition_rules: "profiled",
      guild_attack_rules: "persistent",
      economy_rules: "none",
      ability_rules: "lineage_passive",
      apex_kinds: ["fortress", "heavy", "boss"],
      tuning: {
        ...moreSquadsSetup(2).tuning,
        spawn_per_window: firstStateSetup().tuning!.spawn_per_window,
        start_loot: 0,
        loot_per_tick: 0,
        guild_damage_ratio: 1,
      },
    });
  });

  it("starts from the formation picked last, with its goddess squads on", () => {
    const profile = saved({
      opened: ["squads_2", "squads_3"],
      formation: { squad_jobs: ["warrior", "warrior"], abilities: [], goddess_squads: [2] },
    });
    const run = runFromProfile(profile);
    // Two of three open squads: what the third one opened stays.
    const three = moreSquadsSetup(3);
    expect(run.setup).toEqual({
      ...three,
      squad_jobs: three.squad_jobs.slice(1),
      start: [
        { squad: 1, job: "warrior" },
        { squad: 2, job: "warrior" },
      ],
      territory_rules: "normalized",
      nest_composition_rules: "profiled",
      guild_attack_rules: "persistent",
      economy_rules: "none",
      ability_rules: "lineage_passive",
      apex_kinds: ["fortress", "heavy", "boss"],
      tuning: {
        ...three.tuning,
        spawn_per_window: firstStateSetup().tuning!.spawn_per_window,
        start_loot: 0,
        loot_per_tick: 0,
        guild_damage_ratio: 1,
      },
    });
    const session = new Session({
      seed: 1,
      setup: run.setup,
      playMode: "normal",
      normalOrigin: normalOriginFromProfile(profile),
      adjutants: run.adjutants,
    });
    session.stepOnce();
    expect(session.replay().adjutant_log).toMatchObject([
      { tick: 0, squad: 2, enabled: true, kind: "profiled_goddess", goddess_id: "iolite" },
    ]);
  });
});

describe("the first profile, and opening items (#168)", () => {
  it("begins with nothing, in a form that can be saved", () => {
    const first = firstProfile();
    expect(readProfile(JSON.stringify(first))).toEqual({ ok: true, value: first });
    expect(first).toMatchObject({ stars: 0, opened: [] });
  });

  it("keeps historical ?setup= plans and verifies ordinary core parity for the same items", () => {
    let profile: SavedProfile = { ...firstProfile(), stars: 3 + 9 + 18 };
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
        const legacy = planRun(profile, {
          squad_jobs: resolveSetupPreset(preset).squad_jobs,
          abilities: [],
          goddess_squads: [],
        });
        expect(legacy.ok).toBe(true);
        if (!legacy.ok) throw new Error("legacy plan rejected");
        expect(end(legacy.value.setup)).toBe(end());
        // Preserve all ten historical comparisons; the ordinary path is a
        // separate fixed smoke check, not a new balance sweep.
        if (seed === 1) {
          const normal = new Session({
            seed,
            playMode: "normal",
            normalOrigin: normalOriginFromProfile(profile),
          });
          while (!normal.over()) normal.stepOnce();
          expect(normal.result()).toEqual(
            runSim({ seed, setup: normal.getSetup() }, normal.replay().commands),
          );
        }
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
      goddess_ids: ["iolite", "iolite"],
    });
  });
});

describe("withGoddess (#269)", () => {
  it("switches one squad of the next run, and keeps the rest", () => {
    const two = saved({ stars: 150, opened: ["squads_2"] });
    const on = withGoddess(two, 2, true);
    expect(on).toEqual({
      ...two,
      formation: {
        squad_jobs: ["warrior", "warrior"],
        abilities: [],
        goddess_squads: [2],
        goddess_ids: ["iolite", "iolite"],
      },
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

describe("jobs and abilities chosen in formation (#270)", () => {
  const opened = [
    "squads_2",
    "squads_3",
    "squads_4",
    "squad_limit_up_1",
    "squad_limit_up_2",
    "job_archer",
    "ability_brace",
    "ability_snipe",
  ];
  const profile = saved({ opened });

  it("derives abilities by lineage and never saves equipment", () => {
    const selected = withGoddess(profile, 2, true);
    expect(withJobAbility(selected, "warrior", "snipe")).toBe(selected);
    const picked = withSquadJob(withSquadJob(selected, 1, "archer"), 2, "archer");
    expect(picked.formation).toEqual({
      squad_jobs: ["archer", "archer", "warrior", "warrior"],
      goddess_ids: ["iolite", "iolite", "iolite", "iolite"],
      goddess_squads: [2],
      abilities: [],
    });
    expect(runFromProfile(picked).setup.abilities).toEqual([
      { job: "warrior", ability: "brace" },
      { job: "archer", ability: "snipe" },
    ]);
  });
  it("cannot select a locked job or ability or edit an absent squad", () => {
    expect(withSquadJob(profile, 1, "mage")).toBe(profile);
    expect(withSquadJob(profile, 5, "warrior")).toBe(profile);
    expect(withJobAbility(profile, "mage", "brace")).toBe(profile);
    expect(withJobAbility(profile, "warrior", "fireball")).toBe(profile);
  });

  const picked = withSquadJob(profile, 1, "archer");
  const direct: Setup = {
    ...moreMembersSetup(3),
    unlocked: { jobs: ["warrior", "archer"], abilities: ["brace", "snipe"] },
    squad_jobs: ["archer", "warrior", "warrior", "warrior"],
    start: ["archer", "warrior", "warrior", "warrior"].flatMap((job, i) =>
      Array.from({ length: 3 }, () => ({ squad: i + 1, job })),
    ),
    abilities: [
      { job: "warrior", ability: "brace" },
      { job: "archer", ability: "snipe" },
    ],
    territory_rules: "normalized",
    nest_composition_rules: "profiled",
    guild_attack_rules: "persistent",
    economy_rules: "none",
    ability_rules: "lineage_passive",
    apex_kinds: ["fortress", "heavy", "boss"],
    tuning: {
      ...moreMembersSetup(3).tuning,
      spawn_per_window: firstStateSetup().tuning!.spawn_per_window,
      start_loot: 0,
      loot_per_tick: 0,
      guild_damage_ratio: 1,
    },
  };
  it.each(Array.from({ length: 10 }, (_, i) => i + 1))(
    "matches a directly prepared run at seed %i",
    (seed) => {
      const setup = runFromProfile(picked).setup;
      expect(setup).toEqual(direct);
      const session = new Session({
        seed,
        setup,
        playMode: "normal",
        normalOrigin: normalOriginFromProfile(picked),
      });
      while (!session.over()) session.stepOnce();
      expect(session.result()).toEqual(runSim({ seed, setup: direct }, session.replay().commands));
    },
  );
});

describe("ordinary upper job unlock and stage-4 trial parity (#173)", () => {
  it.each([
    ["stage4_bronze", JobTier.Bronze],
    ["stage4_silver", JobTier.Silver],
    ["stage4_gold", JobTier.Gold],
  ] as const)(
    "selects %s from the ordinary chart with no debug combat permissions",
    (preset, tier) => {
      const setup = resolveSetupPreset(preset);
      expect(setup).toEqual(stage4JobSetup(tier));
      expect(setup.ultimate_jobs).toBeUndefined();
      expect(setup.ability_slots).toBeUndefined();
      const session = new Session({ seed: 1, setup });
      expect(() => new Session({ seed: 1, setup, playMode: "normal" })).toThrow(/normal origin/);
      expect(session.view().squads.map((q) => q.job)).toEqual(setup.squad_jobs);
      // All four purchased jobs really appear, not just the initial one.
      for (let squad = 2; squad <= 4; squad++) {
        expect(session.enqueue({ type: "buy", squad, node: "deploy" }).queued).toBe(true);
        session.stepOnce();
      }
      expect(session.view().adventurers.map((a) => a.job)).toEqual(setup.squad_jobs);
      while (!session.over()) session.stepOnce();
      // Historical technique-free normal wire data remains reproducible, but
      // the raw setup cannot start a new ordinary Session.
      const replay = { ...JSON.parse(JSON.stringify(session.replay())), play_mode: "normal" };
      expect(replay.setup).toEqual(setup);
      expect(replaySession(replay)).toEqual({ replay, result: session.result() });
    },
  );

  it("round trips a normally purchased upper job and never imports trial fields from a save", () => {
    let profile: SavedProfile = {
      ...firstProfile(),
      stars: 20000,
      opened: ["squads_2", "squads_3", "squads_4", "squad_limit_up_1", "squad_limit_up_2"],
    };
    expect(withSquadJob(profile, 1, "paladin")).toBe(profile);
    expect(openForNextRun(profile, "job_paladin")).toBe(profile);
    for (const id of ["job_knight", "job_paladin", "ability_brace"])
      profile = openForNextRun(profile, id);
    profile = withJobAbility(withSquadJob(profile, 1, "paladin"), "paladin", "brace");
    const text = JSON.stringify({
      ...profile,
      ultimate_jobs: ["paladin"],
      ability_slots: { paladin: 3 },
      nest_composition: true,
      formation: {
        ...profile.formation,
        ultimate_jobs: ["paladin"],
        ability_slots: { paladin: 3 },
      },
    });
    const restored = readProfile(text);
    expect(restored).toEqual({ ok: true, value: profile });
    if (!restored.ok) throw new Error("profile read failed");
    const run = runFromProfile(restored.value);
    expect(run.setup).toMatchObject({
      squad_jobs: ["paladin", "warrior", "warrior", "warrior"],
      start: ["paladin", "warrior", "warrior", "warrior"].flatMap((job, i) =>
        Array.from({ length: 3 }, () => ({ squad: i + 1, job })),
      ),
      abilities: ["warrior", "knight", "paladin"].map((job) => ({ job, ability: "brace" })),
    });
    expect(run.setup.unlocked.jobs).toEqual(["warrior", "knight", "paladin"]);
    expect(run.setup.ultimate_jobs).toEqual(["paladin"]);
    expect(run.setup.ability_slots).toBeUndefined();
    expect(run.setup.nest_composition).toBeUndefined();
    expect(
      new Session({
        seed: 1,
        setup: run.setup,
        playMode: "normal",
        normalOrigin: normalOriginFromProfile(restored.value),
      }).view().squads[0]!.ultimate,
    ).toMatchObject({ job: "paladin", ready: false, remaining_ticks: 600 });
  });
});

describe("ordinary lineage slots (#174)", () => {
  it.each(["normal", "debug"] as const)(
    "preserves multi-slot %s commands and partial results with the diagnostic flag on or off (#174/#451)",
    (playMode) => {
      const comparison = resolveSetupPreset("stage5_slots_3");
      const profile: SavedProfile = {
        ...firstProfile(),
        opened: defaultChart()
          .filter(isAvailable)
          .map((item) => item.id),
        formation: {
          squad_jobs: comparison.squad_jobs,
          abilities: [],
          goddess_squads: [1, 2, 3, 4],
          goddess_ids: ["iolite", "iolite", "iolite", "iolite"],
        },
      };
      const normal = runFromProfile(profile);
      const config =
        playMode === "normal"
          ? {
              seed: 1,
              playMode,
              setup: normal.setup,
              adjutants: normal.adjutants,
              normalOrigin: normalOriginFromProfile(profile),
            }
          : {
              seed: 1,
              playMode,
              setup: comparison,
              adjutants: { 1: { kind: "ultimate_goddess" as const } },
            };
      const run = (trace: boolean) => {
        const session = new Session({ ...config, traceGoddessDecisions: trace });
        let observed = 0;
        while (!session.over() && session.tick() < 1200) {
          const report = session.advanceBy(60_000);
          if (playMode === "debug" && trace) {
            observed += report.goddessDecisions?.length ?? 0;
          } else expect(report).not.toHaveProperty("goddessDecisions");
        }
        if (playMode === "debug" && trace) expect(observed).toBeGreaterThan(0);
        const replay = session.replay();
        expect(replay.setup.ability_slots?.paladin).toBe(playMode === "debug" ? 3 : undefined);
        expect(replay.commands.length).toBeGreaterThan(0);
        expect(replay).not.toHaveProperty("goddessDecisions");
        if (playMode === "normal") expect(replay.normal_origin).toEqual(config.normalOrigin);
        else expect(replay).not.toHaveProperty("normal_origin");
        return { replay, result: session.result() };
      };
      expect(run(true)).toEqual(run(false));
    },
  );

  it.each([1, 2, 3] as const)(
    "names the same stage-5 slots-%i comparison in debug presets",
    (cap) => {
      expect(resolveSetupPreset(`stage5_slots_${cap}`)).toEqual(stage5AbilitySetup(cap));
    },
  );

  const base = () =>
    saved({
      stars: 50000,
      opened: ["squads_2", "squads_3", "squads_4", "squad_limit_up_1", "squad_limit_up_2"],
    });

  it("refuses removed slots and equipment, keeps owned lineage abilities and exact origin", () => {
    let profile = base();
    for (const id of [
      "job_knight",
      "job_paladin",
      "job_archer",
      "ability_brace",
      "ability_charge",
      "ability_snipe",
    ])
      profile = openForNextRun(profile, id);
    profile = withSquadJob(profile, 1, "paladin");
    expect(withJobAbility(profile, "paladin", "snipe")).toBe(profile);
    expect(withJobAbilityAt(profile, "paladin", 2, "brace")).toBe(profile);
    expect(openForNextRun(profile, "ability_slots_warrior_2")).toBe(profile);
    expect(openForNextRun(profile, "ability_slots_warrior_3")).toBe(profile);
    expect(readProfile(writeProfile(profile))).toEqual({ ok: true, value: profile });
    expect(runFromProfile(profile).setup.abilities).toEqual([
      { job: "warrior", ability: "brace" },
      { job: "archer", ability: "snipe" },
      { job: "knight", ability: "brace" },
      { job: "paladin", ability: "brace" },
      { job: "paladin", ability: "charge" },
    ]);
    const cfg = {
      seed: 2,
      playMode: "normal" as const,
      setup: runFromProfile(profile).setup,
      normalOrigin: normalOriginFromProfile(profile),
    };
    const session = new Session(cfg);
    while (!session.over()) session.stepOnce();
    const replay = session.replay();
    expect(replay.normal_origin).toEqual(cfg.normalOrigin);
    expect(replaySession(replay)).toEqual({ replay, result: session.result() });
    expect(
      () =>
        new Session({ ...cfg, setup: { ...cfg.setup, ability_slots: { paladin: 2, knight: 3 } } }),
    ).toThrow(/differs from normal plan/);
    expect(() => replaySession({ ...replay, normal_origin: undefined })).toThrow(/normal origin/);
  });

  it("requires normal origin even with all Bronze selected and preserves old headless and debug trials", () => {
    let profile = base();
    profile = openForNextRun(profile, "job_knight");
    const { setup } = runFromProfile(profile);
    expect(setup.ability_slots).toBeUndefined();
    expect(setup.ultimate_jobs).toBeUndefined();
    expect(() => new Session({ seed: 1, setup, playMode: "normal" })).toThrow(/normal origin/);
    const legacy = resolveSetupPreset("stage4_bronze");
    expect(() => new Session({ seed: 1, setup: legacy })).not.toThrow();
    expect(() => new Session({ seed: 1, setup: legacy, playMode: "debug" })).not.toThrow();
    expect(() => new Session({ seed: 1, setup })).toThrow(/normal origin/);
    expect(() => new Session({ seed: 1, setup, playMode: "debug" })).toThrow(/normal origin/);
    const session = new Session({
      seed: 1,
      setup,
      playMode: "normal",
      normalOrigin: normalOriginFromProfile(profile),
    });
    while (!session.over()) session.stepOnce();
    const replay = session.replay();
    expect(replay.normal_origin).toEqual(normalOriginFromProfile(profile));
    expect(replaySession(replay)).toEqual({ replay, result: session.result() });
    expect(() => replaySession({ ...replay, normal_origin: undefined })).toThrow(/normal origin/);
  });
});
