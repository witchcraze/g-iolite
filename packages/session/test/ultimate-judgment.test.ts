import { BotKind } from "@g-iolite/bots";
import { CommandType, EV_ULTIMATE, type Setup } from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import { Session, adjutantKindForPreset, replaySession, resolveSetupPreset } from "../src/index.js";

const trial = resolveSetupPreset("jobs_silver_ultimate");

describe("explicit ultimate goddess (#158)", () => {
  it("requires debug mode AND allowed jobs; preserves the old manual trial name", () => {
    const setup = resolveSetupPreset("jobs_silver_ultimate_goddess");
    const kind = adjutantKindForPreset("jobs_silver_ultimate_goddess");
    expect(setup).toEqual(trial);
    expect(kind).toBe(BotKind.UltimateGoddess);
    expect(adjutantKindForPreset("jobs_silver_ultimate")).toBe(BotKind.Goddess);
    const noSkills = resolveSetupPreset("jobs_silver");
    expect(() => new Session({ seed: 1, setup: noSkills, adjutants: { 1: { kind } } })).toThrow(
      /debug/,
    );
    const normal = new Session({ seed: 1, setup: noSkills });
    expect(() => normal.setSquadAdjutant(1, { kind })).toThrow(/debug/);
    expect(() => normal.setCustomSquadAdjutant(1, { act: () => [] }, { kind })).toThrow(/debug/);
    const debug = new Session({ seed: 1, setup: noSkills, playMode: "debug" });
    expect(() => debug.setSquadAdjutant(1, { kind })).toThrow(/ultimate_jobs/);
    const allowed = new Session({ seed: 1, setup, playMode: "debug" });
    expect(() => allowed.setSquadAdjutant(1, { kind: BotKind.UltimateReactive })).toThrow(
      /single-squad/,
    );
    expect(() => allowed.setSquadAdjutant(1, { kind })).not.toThrow();
  });

  it("uses the same explicit new kind and ownership in the real session replay", () => {
    const setup = resolveSetupPreset("jobs_silver_ultimate_goddess");
    const kind = adjutantKindForPreset("jobs_silver_ultimate_goddess");
    const adjutants = Object.fromEntries(setup.squad_jobs.map((_, i) => [i + 1, { kind }]));
    const session = new Session({ seed: 1, setup, playMode: "debug", adjutants });
    while (!session.over()) session.advanceBy(60_000);
    const record = session.result().record;
    expect(record.ultimates?.length ?? 0).toBeGreaterThan(0);
    expect(record.rejected.filter((r) => r.type === "ultimate")).toEqual([]);
    const replay = session.replay();
    expect(replay.adjutant_log.filter((e) => e.enabled).map((e) => e.kind)).toEqual(
      Array(4).fill(kind),
    );
    expect(replay.commands.filter((c) => c.type === CommandType.Ultimate).length).toBe(
      record.ultimates!.length,
    );
    expect(
      replay.commands.every(
        (c, i) => c.type !== CommandType.Ultimate || replay.command_sources[i] === "adjutant",
      ),
    ).toBe(true);
    expect(replaySession(replay)).toEqual({ replay, result: session.result() });
    // The #156 kind still never activates a skill on the SAME allowed setup.
    const old = new Session({
      seed: 1,
      setup,
      playMode: "debug",
      adjutants: { 1: { kind: BotKind.Goddess } },
    });
    while (!old.over()) old.advanceBy(60_000);
    expect(old.replay().commands.some((c) => c.type === CommandType.Ultimate)).toBe(false);
    expect(replaySession(old.replay()).result).toEqual(old.result());
  }, 20_000);

  it("restarts only the goddess reaction wait when her seat is switched OFF and ON", () => {
    const setup: Setup = {
      ...trial,
      start: trial.squad_jobs.map((job, i) => ({ job, squad: i + 1 })),
      tuning: {
        ...trial.tuning,
        range_percent: 2000,
        guild_durability: 100000,
        adventurer_hp_percent: 1000,
        nest_base_hp: 100000,
        small_nest_hp: 100000,
        terrain_land_count: 0,
        terrain_ridge_count: 0,
      },
    };
    const session = new Session({ seed: 1, setup, playMode: "debug" });
    while (session.tick() < 1000 && !session.view().squads[1]!.ultimate?.ready) session.stepOnce();
    expect(session.view().squads[1]!.ultimate?.ready).toBe(true);
    const kind = BotKind.UltimateGoddess;
    session.setSquadAdjutant(2, { kind });
    for (let i = 0; i < 50; i++) session.stepOnce();
    expect(session.result().record.ultimates ?? []).toEqual([]);
    session.setSquadAdjutant(2, null);
    expect(session.view().squads[1]!.ultimate?.remaining_ticks).toBe(0);
    session.setSquadAdjutant(2, { kind });
    const reset = session.tick();
    for (let i = 0; i < 100; i++) session.stepOnce();
    expect(session.result().record.ultimates ?? []).toEqual([]);
    for (let i = 0; i < 400 && !session.result().record.ultimates?.length; i++) session.stepOnce();
    const first = session.result().record.ultimates?.[0];
    expect(first?.squad).toBe(2);
    expect(first!.tick).toBeGreaterThanOrEqual(reset + 100);
  }, 20_000);

  it("keeps the additional candidate inside the shared budget with twenty ready squads", () => {
    const jobs = Array.from({ length: 20 }, (_, i) => trial.squad_jobs[i % 4]!);
    const setup: Setup = {
      ...trial,
      squad_jobs: jobs,
      start: jobs.map((job, i) => ({ squad: i + 1, job })),
      squad_limit: 1,
      tuning: {
        ...trial.tuning,
        range_percent: 2000,
        guild_durability: 100_000,
        adventurer_hp_percent: 1000,
        nest_base_hp: 100_000,
        small_nest_hp: 100_000,
        terrain_land_count: 0,
        terrain_ridge_count: 0,
        commands_per_min: 1,
      },
    };
    const session = new Session({ seed: 1, setup, playMode: "debug" });
    const kind = BotKind.UltimateGoddessImmediate;
    // Real public ready offers, all actors see the same View. The synthetic
    // test agents propose just their own ultimate, isolating arbitration.
    for (let q = 1; q <= 20; q++)
      session.setCustomSquadAdjutant(
        q,
        {
          act: (v) =>
            v.squads[q - 1]!.ultimate?.ready
              ? [{ tick: v.tick, type: CommandType.Ultimate, squad: q }]
              : [],
        },
        { kind },
      );
    let found = false;
    let reservedForAgent = false;
    while (session.tick() < 2400 && !session.over()) {
      const start = session.view();
      if (start.squads.filter((q) => q.ultimate?.ready).length >= 2) {
        if (!reservedForAgent) {
          // The agent's existing command wins the last remaining slot before
          // the trial candidates, even though all see the same ready View.
          expect(
            session.enqueue({ type: CommandType.Move, squad: 20, point: start.guild }, "agent")
              .queued,
          ).toBe(true);
          const step = session.stepOnce();
          expect(step.events.filter((e) => e.kind === EV_ULTIMATE)).toEqual([]);
          expect(step.view.commands_used).toBe(1);
          expect(step.rejections).toEqual([]);
          expect(session.replay().command_sources.at(-1)).toBe("agent");
          reservedForAgent = true;
          continue;
        }
        const step = session.stepOnce();
        expect(step.events.filter((e) => e.kind === EV_ULTIMATE)).toHaveLength(1);
        expect(step.view.commands_used).toBe(1);
        expect(step.rejections).toEqual([]);
        found = true;
        break;
      }
      session.stepOnce();
    }
    expect(reservedForAgent).toBe(true);
    expect(found).toBe(true);
  }, 20_000);
});
