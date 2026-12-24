import { describe, expect, it } from "vitest";
import {
  CommandType,
  EV_ADV_HIT,
  DEFAULT_TUNING,
  NodeName,
  TUNING_KEYS,
  createViewBuffer,
  defaultSetup,
  firstStateSetup,
  defaultTuning,
  newSim,
  resolveTuning,
  runSim,
  tuningHash,
  validateConfig,
  validateSetup,
  validateTuningOverrides,
  type Command,
  type Setup,
  type TuningOverrides,
} from "../src/index.js";

function setupWithTuning(tuning?: TuningOverrides): Setup {
  return {
    ...defaultSetup(),
    ...(tuning !== undefined ? { tuning } : {}),
  };
}

describe("Tuning struct, overrides, validation, and content hash (#31)", () => {
  it("returns an isolated copy from defaultTuning() matching prototype-spec §5.1 defaults", () => {
    const t1 = defaultTuning();
    const t2 = defaultTuning();
    expect(t1).toEqual(DEFAULT_TUNING);
    expect(t1).not.toBe(DEFAULT_TUNING);
    expect(t1).not.toBe(t2);
    expect(Object.keys(t1).length).toBe(TUNING_KEYS.length);
    // Spot-check key prototype-spec §5.1 defaults.
    expect(t1.upgrade_step_percent).toBe(50);
    expect(t1.guild_durability).toBe(10000);
    expect(t1.spawn_per_window).toBe(3000);
    expect(t1.commands_per_min).toBe(30);
    expect(t1.apex_overflow).toBe(3);
  });

  it("omits content_hash and matches baseline bit-for-bit when no overrides differ from defaults", () => {
    expect(resolveTuning(undefined).contentHash).toBe("");
    expect(resolveTuning({}).contentHash).toBe("");
    expect(
      resolveTuning({
        upgrade_step_percent: DEFAULT_TUNING.upgrade_step_percent,
        loot_per_tick: DEFAULT_TUNING.loot_per_tick,
      }).contentHash,
    ).toBe("");

    const baseRes = runSim({ seed: 1, setup: defaultSetup() });
    const emptyOverrideRes = runSim({ seed: 1, setup: setupWithTuning({}) });
    const sameAsDefaultRes = runSim({
      seed: 1,
      setup: setupWithTuning({
        upgrade_step_percent: DEFAULT_TUNING.upgrade_step_percent,
        guild_durability: DEFAULT_TUNING.guild_durability,
      }),
    });

    expect("content_hash" in baseRes).toBe(false);
    expect("content_hash" in emptyOverrideRes).toBe(false);
    expect("content_hash" in sameAsDefaultRes).toBe(false);
    expect(emptyOverrideRes).toEqual(baseRes);
    expect(sameAsDefaultRes).toEqual(baseRes);
  });

  it("changes result and content_hash on override, and is strictly deterministic", () => {
    // Issue #31 example: upgrade step at 40%, 50% (default), and 60% with an upgrade command.
    const cmds: Command[] = [
      { tick: 600, type: CommandType.Buy, squad: 1, node: NodeName.Upgrade },
      { tick: 1200, type: CommandType.Buy, squad: 1, node: NodeName.Upgrade },
    ];

    const res50 = runSim({ seed: 7, setup: defaultSetup() }, cmds);
    const res40a = runSim({ seed: 7, setup: setupWithTuning({ upgrade_step_percent: 40 }) }, cmds);
    const res40b = runSim({ seed: 7, setup: setupWithTuning({ upgrade_step_percent: 40 }) }, cmds);
    const res60 = runSim({ seed: 7, setup: setupWithTuning({ upgrade_step_percent: 60 }) }, cmds);

    expect(res50.content_hash).toBeUndefined();
    expect(res40a.content_hash).toMatch(/^[0-9a-f]{16}$/);
    expect(res60.content_hash).toMatch(/^[0-9a-f]{16}$/);
    expect(res40a.content_hash).not.toBe(res60.content_hash);

    // Same override gives identical result and hashes twice.
    expect(res40b).toEqual(res40a);

    // Overrides actually affect simulation outcomes.
    expect(res40a.hash).not.toBe(res50.hash);
    expect(res60.hash).not.toBe(res50.hash);
    expect(res40a.hash).not.toBe(res60.hash);
  });

  it("computes canonical order-independent content_hash and propagates derived tuning tables", () => {
    const r1 = resolveTuning({
      stat_step_percent: 20,
      spawn_growth_percent: 35,
      splash_max_targets: 2,
      burst_max_targets: 5,
    });
    const r2 = resolveTuning({
      burst_max_targets: 5,
      splash_max_targets: 2,
      spawn_growth_percent: 35,
      stat_step_percent: 20,
    });
    expect(r1.errors).toEqual([]);
    expect(r2.errors).toEqual([]);
    expect(r1.contentHash).toBe(r2.contentHash);
    expect(r1.contentHash).toBe(tuningHash(r1.tuning));

    // Different fields with the same numeric value must produce distinct hashes.
    const hA = resolveTuning({ nest_base_hp: 10000 }).contentHash;
    const hB = resolveTuning({ small_nest_hp: 10000 }).contentHash;
    expect(hA).not.toBe(hB);

    // Derived tables (stat_step_percent, spawn_growth_percent) and scratch buffers
    // (splash_max_targets, burst_max_targets) run cleanly and deterministically.
    const simA = runSim({ seed: 3, setup: setupWithTuning({ stat_step_percent: 20 }) });
    const simB = runSim({ seed: 3, setup: setupWithTuning({ stat_step_percent: 20 }) });
    const simBase = runSim({ seed: 3, setup: defaultSetup() });
    expect(simA).toEqual(simB);
    expect(simA.hash).not.toBe(simBase.hash);
    expect(simA.content_hash).toMatch(/^[0-9a-f]{16}$/);
  });

  it("reflects overridden command_cap and recruit_base_count in View and ViewBuffer", () => {
    const setup = setupWithTuning({ commands_per_min: 12, recruit_base_count: 0 });
    const sim = newSim({ seed: 1, setup });
    const v = sim.view();
    const buf = createViewBuffer();
    const bv = sim.viewInto(buf);

    expect(v.command_cap).toBe(12);
    expect(bv.command_cap).toBe(12);
    // With recruit_base_count=0 and 2 starting adventurers, k=2 => higher recruit cost than default (k=0).
    const baseView = newSim({ seed: 1, setup: defaultSetup() }).view();
    expect(v.recruit_cost).toBeGreaterThan(baseView.recruit_cost);
    expect(bv.recruit_cost).toBe(v.recruit_cost);
  });

  it("rejects unknown fields, non-objects, non-integers, and out-of-range values before the run", () => {
    // Unknown fields (including structural constants that are not overridable).
    const unknownErrs = validateSetup(
      setupWithTuning({
        unknown_field: 123,
        ticks_per_second: 20,
        squad_count: 8,
        map_half_size: 24000,
      } as unknown as TuningOverrides),
    );
    expect(unknownErrs.some((e) => e.includes('unknown field "unknown_field"'))).toBe(true);
    expect(unknownErrs.some((e) => e.includes('unknown field "ticks_per_second"'))).toBe(true);
    expect(unknownErrs.some((e) => e.includes('unknown field "squad_count"'))).toBe(true);
    expect(unknownErrs.some((e) => e.includes('unknown field "map_half_size"'))).toBe(true);

    // Non-object and non-plain-object overrides.
    expect(validateTuningOverrides(null as unknown as TuningOverrides).length).toBeGreaterThan(0);
    expect(validateTuningOverrides([] as unknown as TuningOverrides).length).toBeGreaterThan(0);
    expect(validateTuningOverrides(42 as unknown as TuningOverrides).length).toBeGreaterThan(0);
    expect(validateTuningOverrides(new Map() as unknown as TuningOverrides).length).toBeGreaterThan(
      0,
    );
    expect(validateTuningOverrides(/abc/ as unknown as TuningOverrides).length).toBeGreaterThan(0);

    // Non-integers / non-safe integers.
    const typeErrs = validateTuningOverrides({
      upgrade_step_percent: 50.5,
      guild_durability: Number.NaN,
      loot_per_tick: Number.POSITIVE_INFINITY,
      adventurer_speed_percent: "100" as unknown as number,
      nest_base_hp: Number.MAX_SAFE_INTEGER + 1,
    });
    expect(typeErrs.length).toBe(5);
    for (const err of typeErrs) {
      expect(err).toContain("safe integer");
    }

    // Out-of-range values.
    const rangeErrs = validateTuningOverrides({
      guild_durability: 0,
      adventurer_speed_percent: -5,
      quick_cast_cap: 100,
      splash_max_targets: 0,
      burst_max_targets: 65,
      commands_per_min: 0,
      spawn_per_window: 1_000_001,
    });
    expect(rangeErrs.length).toBe(7);
    for (const err of rangeErrs) {
      expect(err).toContain("must be between");
    }

    // runSim, newSim, and validateConfig all reject invalid overrides cleanly.
    const badCfg = { seed: 1, setup: setupWithTuning({ guild_durability: 0 }) };
    expect(validateConfig(badCfg).length).toBeGreaterThan(0);
    expect(() => newSim(badCfg)).toThrow(/guild_durability/);
    expect(() => runSim(badCfg)).toThrow(/guild_durability/);
  });

  it("rejects cross-field invariant violations with clear errors", () => {
    expect(
      validateTuningOverrides({ min_window_ticks: 120, start_window_ticks: 100 }).some((e) =>
        e.includes("min_window_ticks"),
      ),
    ).toBe(true);
    expect(
      validateTuningOverrides({ window_decide_ahead: 80, first_window_start: 50 }).some((e) =>
        e.includes("first_window_start"),
      ),
    ).toBe(true);
    expect(
      validateTuningOverrides({ window_decide_ahead: 70, min_window_ticks: 60 }).some((e) =>
        e.includes("min_window_ticks"),
      ),
    ).toBe(true);
    expect(
      validateTuningOverrides({ window_step_ticks: 70, min_window_ticks: 60 }).some((e) =>
        e.includes("window_step_ticks"),
      ),
    ).toBe(true);
    expect(
      validateTuningOverrides({ swarm_min: 15, swarm_max: 10 }).some((e) =>
        e.includes("swarm_min"),
      ),
    ).toBe(true);
    expect(
      validateTuningOverrides({ play_half_width: 6000, apex_min_radius: 7000 }).some((e) =>
        e.includes("play_half_width"),
      ),
    ).toBe(true);
    expect(
      validateTuningOverrides({ nest_gap_min: 3000, nest_gap_max: 2000 }).some((e) =>
        e.includes("nest_gap_min"),
      ),
    ).toBe(true);
    expect(
      validateTuningOverrides({ guild_min_x_percent: 50, guild_max_x_percent: 40 }).some((e) =>
        e.includes("guild_min_x_percent"),
      ),
    ).toBe(true);
  });
});

describe("Starting ともしび and time income (#98)", () => {
  it("starts with start_loot and earns nothing over time by default", () => {
    expect(DEFAULT_TUNING.loot_per_tick).toBe(0);
    const s = newSim({ seed: 1, setup: defaultSetup() });
    expect(s.view().loot).toBe(DEFAULT_TUNING.start_loot);
    const res = runSim({ seed: 1, setup: defaultSetup() });
    expect(res.record.loot_start_centi).toBe(DEFAULT_TUNING.start_loot * 100);
    expect(res.record.loot_time_centi).toBe(0);
  });

  it("records overridden start_loot and loot_per_tick in the result", () => {
    const res = runSim({ seed: 1, setup: setupWithTuning({ start_loot: 0, loot_per_tick: 10 }) });
    expect(res.record.loot_start_centi).toBe(0);
    expect(res.record.loot_time_centi).toBe(10 * res.end_tick);
    expect(res.content_hash).toBeDefined();
    const spent = res.record.loot_spent.reduce((a, sp) => a + sp.loot_centi, 0);
    const earned = res.record.loot_start_centi + res.record.loot_time_centi;
    expect(Math.trunc((earned + res.record.loot_kills_centi - spent) / 100)).toBe(res.loot);
  });
});

describe("Rewards for kills and nests (#133)", () => {
  it("keeps the table's ともしび and 20 points a nest by default", () => {
    expect(DEFAULT_TUNING.kill_loot_percent).toBe(100);
    expect(DEFAULT_TUNING.nest_score).toBe(20);
  });

  it("scales what kills pay, and nothing else, without purchases", () => {
    const base = runSim({ seed: 3, setup: defaultSetup() });
    const res = runSim({ seed: 3, setup: setupWithTuning({ kill_loot_percent: 250 }) });
    expect(base.record.loot_kills_centi).toBeGreaterThan(0);
    expect(base.apex_kills).toBe(0);
    expect(res.record.loot_kills_centi).toBe((base.record.loot_kills_centi * 250) / 100);
    expect(res.kills).toBe(base.kills);
    expect(res.end_tick).toBe(base.end_tick);
  });

  it("scores each nest with nest_score without changing the run", () => {
    // One adventurer walks to the nearest open nest and stays there.
    const run = (nest_score?: number) => {
      const setup = {
        ...firstStateSetup(),
        tuning: {
          small_nest_hp: 1,
          nest_base_hp: 1,
          ...(nest_score !== undefined ? { nest_score } : {}),
        },
      };
      const s = newSim({ seed: 1, setup });
      while (!s.over()) {
        const n = s.view().nests.find((x) => x.open);
        s.step(
          s.view().tick % 100 === 0 && n !== undefined
            ? [{ tick: s.view().tick, type: "move", squad: 1, point: n.pos }]
            : [],
        );
      }
      return s.result();
    };
    const base = run();
    const res = run(50);
    expect(base.nests_destroyed).toBeGreaterThan(0);
    expect(base.score_nests).toBe(base.nests_destroyed * 20);
    expect(res.nests_destroyed).toBe(base.nests_destroyed);
    expect(res.end_tick).toBe(base.end_tick);
    expect(res.score_nests).toBe(res.nests_destroyed * 50);
    expect(res.score).toBe(res.score_kills + res.score_nests + res.score_apex);
  });
});

describe("Kill score by depth (#99, #107)", () => {
  it("keeps one point a kill by default", () => {
    expect(DEFAULT_TUNING.kill_score_depth_step_percent).toBe(0);
    const res = runSim({ seed: 3, setup: defaultSetup() });
    expect(res.score_kills).toBe(res.kills);
  });

  it("makes kills at deeper depths worth more when set", () => {
    const base = runSim({ seed: 3, setup: defaultSetup() });
    const res = runSim({ seed: 3, setup: setupWithTuning({ kill_score_depth_step_percent: 100 }) });
    // Score is not read by the simulation, so the run itself is the same.
    expect(res.kills).toBe(base.kills);
    expect(res.depth).toBe(base.depth);
    expect(res.depth).toBeGreaterThan(1);
    expect(res.score_kills).toBeGreaterThan(base.score_kills);
    // At most `depth` points a kill with a 100% step.
    expect(res.score_kills).toBeLessThanOrEqual(res.kills * res.depth);
    expect(res.score).toBe(res.score_kills + res.score_nests + res.score_apex);
  });
});

describe("Spawns by depth (#111)", () => {
  it("keeps time-only spawn growth by default", () => {
    expect(DEFAULT_TUNING.spawn_depth_step_percent).toBe(0);
  });

  it("spawns more enemies at deeper depths when set", () => {
    // Step both runs side by side until the first has been past depth 1 for a
    // while, then compare how many enemies were decided so far.
    const base = newSim({ seed: 3, setup: defaultSetup() });
    const more = newSim({ seed: 3, setup: setupWithTuning({ spawn_depth_step_percent: 50 }) });
    let deepFor = 0;
    while (!base.over() && !more.over() && deepFor < 120 * 10) {
      base.step([]);
      more.step([]);
      if (base.view().depth > 1) {
        deepFor++;
      }
    }
    expect(base.view().depth).toBeGreaterThan(1);
    expect(more.result().record.spawn_decided).toBeGreaterThan(base.result().record.spawn_decided);
    expect(more.result().content_hash).toBeDefined();
  });
});

describe("Most enemies at once (#116)", () => {
  it("stays gradual when the cap is full for a long time", () => {
    // Freeze the depth so every enemy keeps its stage-1 strength, then hold a
    // small cap full for six minutes with nobody fighting.
    const frozen = {
      depth_per_second: 0,
      depth_per_kill: 0,
      depth_nest_permille: 0,
      guild_durability: 1_000_000,
    };
    const free = newSim({ seed: 5, setup: setupWithTuning(frozen) });
    const capped = newSim({ seed: 5, setup: setupWithTuning({ ...frozen, max_enemies: 20 }) });
    let freeMaxHP = 0;
    let cappedMaxHP = 0;
    const end = 6 * 60 * 10;
    while (capped.view().tick < end) {
      expect(free.over() || capped.over()).toBe(false);
      free.step([]);
      capped.step([]);
      for (const e of free.view().enemies) {
        freeMaxHP = Math.max(freeMaxHP, e.max_hp);
      }
      for (const e of capped.view().enemies) {
        cappedMaxHP = Math.max(cappedMaxHP, e.max_hp);
      }
    }
    // One enemy stands for at most max_enemy_weight_percent of one enemy.
    expect(cappedMaxHP).toBeGreaterThan(freeMaxHP);
    expect(cappedMaxHP).toBeLessThanOrEqual(
      Math.trunc((freeMaxHP * DEFAULT_TUNING.max_enemy_weight_percent) / 100),
    );
    // Each held-back enemy is counted once: together with the ones that
    // spawned, they are exactly what the uncapped run decided.
    const c = capped.result().record;
    const f = free.result().record;
    expect(c.spawn_capped).toBeGreaterThan(0);
    expect((c.spawn_capped ?? 0) + c.spawn_decided).toBe(f.spawn_decided);
  });

  it("never applies with the default cap in a default run", () => {
    expect(DEFAULT_TUNING.max_enemies).toBe(1500);
    const res = runSim({ seed: 3, setup: defaultSetup() });
    expect(res.record.spawn_capped).toBeUndefined();
  });

  it("keeps ordinary enemies under the cap and spawns fewer, stronger ones", () => {
    const cap = 40;
    // A guild that holds and many nests far off, so enough enemies are on their way at once.
    const lasting = {
      guild_durability: 1_000_000,
      start_open_nests: 6,
      nest_ring_start: 5000,
      nest_ring_step: 0,
    };
    const setup = setupWithTuning({ ...lasting, max_enemies: cap });
    const capped = newSim({ seed: 3, setup });
    const free = newSim({ seed: 3, setup: setupWithTuning(lasting) });
    let most = 0;
    let freeMost = 0;
    while (!capped.over() && capped.view().tick < 6 * 60 * 10) {
      capped.step([]);
      const v = capped.view();
      // Ordinary enemies from spawn windows: not a Hikui, not a Hikui's escort.
      let normal = 0;
      for (const e of v.enemies) {
        if (e.owner === 0) {
          normal++;
        }
      }
      for (const a of v.apexes) {
        if (a.present) {
          normal--;
        }
      }
      most = Math.max(most, normal);
      if (!free.over()) {
        free.step([]);
        freeMost = Math.max(freeMost, free.view().enemies.length);
      }
    }
    expect(freeMost).toBeGreaterThan(cap);
    expect(most).toBeLessThanOrEqual(cap);
    const res = capped.result();
    expect(res.record.spawn_capped).toBeGreaterThan(0);
    expect(res.content_hash).toBeDefined();
  });
});

describe("Growth by multiplying, and what makes runs short (#133)", () => {
  const upgrade = (tick: number): Command => ({
    tick,
    type: CommandType.Buy,
    node: NodeName.Upgrade,
    squad: 1,
  });
  const solo = (tuning: TuningOverrides): Setup => ({ ...firstStateSetup(), tuning });

  it("multiplies stats and price with each upgrade when set", () => {
    const s = newSim({
      seed: 1,
      setup: solo({
        start_loot: 1000,
        upgrade_step_percent: 0,
        upgrade_growth_percent: 50,
        upgrade_cost_growth_percent: 20,
        adventurer_hp_percent: 40,
      }),
    });
    const seen: number[][] = [];
    for (let i = 0; i < 4; i++) {
      const v = s.view();
      const a = v.adventurers[0]!;
      const { attack, max_hp } = a;
      const before = v.loot;
      s.step([upgrade(v.tick)]);
      // Nothing has been felled yet, so the difference is the price.
      seen.push([attack, max_hp, before - s.view().loot]);
    }
    // Additive prices would be 2, 6, 12, 20.
    expect(seen).toEqual([
      [90, 360, 2],
      [135, 540, 7],
      [202, 810, 17],
      [303, 1215, 34],
    ]);
  });

  it("charges members past the first at upgrade_member_cost_percent (#144)", () => {
    const costs = (members: readonly number[], percent: number | undefined, limit?: number) =>
      newSim({
        seed: 1,
        setup: {
          ...firstStateSetup(),
          squad_jobs: ["warrior", "warrior"],
          squad_limit: limit ?? 10,
          start: members.map((squad) => ({ squad, job: "warrior" })),
          tuning: percent === undefined ? {} : { upgrade_member_cost_percent: percent },
        },
      })
        .view()
        .squads.map((q) => q.upgrade_cost);
    // One member at stage 1 costs 2.
    expect(costs([1, 1, 1, 1, 1, 1], undefined)[0]).toBe(12);
    expect(costs([1, 1, 1, 1, 1, 1], 100)[0]).toBe(12);
    expect(costs([1, 1, 1, 1, 1, 1], 50)[0]).toBe(7);
    expect(costs([1, 1, 1, 1, 1, 1], 0)[0]).toBe(2);
    // A squad under half of the party pays for half of it (#51), at the same rate.
    expect(costs([1, 2, 2, 2, 2, 2], 100)).toEqual([6, 10]);
    expect(costs([1, 2, 2, 2, 2, 2], 50)).toEqual([4, 6]);
  });

  it("lets a recruit join at recruit_stage_percent of the squad's highest stage (#144)", () => {
    const stages = (percent: number): number[][] => {
      const s = newSim({
        seed: 1,
        setup: {
          ...firstStateSetup(),
          squad_jobs: ["warrior", "warrior"],
          squad_limit: 2,
          tuning: {
            start_loot: 10_000,
            upgrade_growth_percent: 50,
            recruit_stage_percent: percent,
          },
        },
      });
      const recruit = (squad: number): Command => ({
        tick: 0,
        type: CommandType.Buy,
        node: squad === 1 ? NodeName.Recruit : NodeName.Deploy,
        squad,
      });
      // Squad 1 reaches stage 5; nobody is in squad 2 yet.
      s.step([upgrade(0), upgrade(0), upgrade(0), upgrade(0), recruit(1), recruit(2)]);
      const before = s.view().adventurers.map((a) => [a.squad, a.stage, a.attack]);
      s.step([upgrade(1)]);
      const second = s.view().adventurers[1]!;
      return [...before, [second.stage, second.attack]];
    };
    expect(stages(0)).toEqual([
      [1, 5, 1366],
      [1, 1, 90],
      [2, 1, 90],
      [2, 202],
    ]);
    expect(stages(100)).toEqual([
      [1, 5, 1366],
      [1, 5, 1366],
      [2, 1, 90],
      [6, 2391],
    ]);
  });

  it("stops the growth of stats, so they stay safe integers past the cap", () => {
    const s = newSim({
      seed: 1,
      setup: solo({
        start_loot: 1_000_000,
        commands_per_min: 1000,
        upgrade_step_percent: 1000,
        upgrade_growth_percent: 400,
        adventurer_hp_percent: 1000,
      }),
    });
    const stats = (): { stage: number; attack: number; max_hp: number } => s.view().adventurers[0]!;
    for (let i = 0; i < 60; i++) {
      s.step([upgrade(i)]);
    }
    const { stage, attack, max_hp } = stats();
    // 400% more each time passes 100,000 times at stage 9; from there only the steps add up.
    expect(stage).toBe(61);
    const steps = (100 + 1000 * (stage - 1)) / 100;
    expect(attack).toBe(90 * steps * 100_000);
    expect(max_hp).toBe(9000 * steps * 100_000);
    expect(Number.isSafeInteger(9000 * steps * 100_000_000)).toBe(true);
  });

  it("passes what a hit has left to the next enemies in range, up to carry_max_targets", () => {
    const run = (carry: number): { most: number; kills: number; within: boolean } => {
      const hits = new Map<number, number>();
      let most = 0;
      let attack = 0;
      let spent = 0;
      let within = true;
      const s = newSim(
        {
          seed: 3,
          setup: solo({
            start_loot: 400,
            upgrade_growth_percent: 100,
            range_percent: 400,
            carry_max_targets: carry,
          }),
        },
        (tick, kind, _adv, _enemy, dmg) => {
          if (kind !== EV_ADV_HIT) return;
          const n = (hits.get(tick) ?? 0) + 1;
          hits.set(tick, n);
          spent = n === 1 ? 0 : spent + dmg;
          most = Math.max(most, n);
          within &&= spent < attack;
        },
      );
      while (!s.over()) {
        const v = s.view();
        attack = v.adventurers[0]!.attack;
        s.step(v.tick % 20 === 0 ? [upgrade(v.tick)] : []);
      }
      return { most, kills: s.result().kills, within };
    };
    const without = run(0);
    const three = run(3);
    expect(without.most).toBe(1);
    expect(three.most).toBe(4);
    expect(three.within).toBe(true);
    expect(three.kills).toBeGreaterThan(without.kills);
  });

  it("scales attack ranges with range_percent", () => {
    const range = (tuning: TuningOverrides): number =>
      newSim({ seed: 1, setup: solo(tuning) }).view().adventurers[0]!.range;
    expect(range({ range_percent: 400 })).toBe(4 * range({}));
  });

  it("announces a Hikui only at every apex_depth_interval-th depth", () => {
    const tiers = (interval: number): number[] =>
      runSim({
        seed: 2,
        setup: solo({
          guild_durability: 1_000_000,
          depth_need: 600,
          depth_need_step_percent: 0,
          apex_overflow: 12,
          apex_depth_interval: interval,
        }),
      }).record.apexes.map((a) => a.tier);
    expect(tiers(1).slice(0, 6)).toEqual([2, 3, 4, 5, 6, 7]);
    expect(tiers(3).slice(0, 3)).toEqual([4, 7, 10]);
  });
});
