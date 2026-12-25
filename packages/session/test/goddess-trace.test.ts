import { BotKind } from "@g-iolite/bots";
import { CommandType, defaultSetup, EV_COMMAND, EV_REJECT, NodeName } from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  Session,
  firstProfile,
  normalOriginFromProfile,
  resolveSetupPreset,
  replaySession,
  type GoddessTraceEntry,
} from "../src/index.js";
import { GoddessTrace, GODDESS_TRACE_LIMIT } from "../src/goddessTrace.js";

describe("goddess trace, separate from the simulation inputs", () => {
  it("joins final tick-local indices, including external-before-goddesses, rejects and scope drops", () => {
    const base = defaultSetup();
    const setup = {
      ...base,
      start: base.squad_jobs.map((job, i) => ({ job, squad: i + 1 })),
      tuning: { ...base.tuning, commands_per_min: 2 },
    };
    const session = new Session({ seed: 1, setup, playMode: "debug", traceGoddessDecisions: true });
    const guild = session.view().guild;
    session.setCustomSquadAdjutant(1, {
      act: (v) => [
        { tick: v.tick, squad: 1, type: CommandType.Run, point: guild },
        { tick: v.tick, squad: 3, type: CommandType.Buy, node: NodeName.Deploy },
        { tick: v.tick, squad: 2, type: CommandType.Ultimate },
      ],
    });
    session.setCustomSquadAdjutant(2, {
      act: (v) => [{ tick: v.tick, squad: 2, type: CommandType.Run, point: guild }],
    });
    session.enqueue({ type: CommandType.Move, squad: 3, point: guild }, "agent");
    const first = session.stepOnce();
    const rows = first.goddessDecisions!;
    expect(rows).toHaveLength(4);
    expect(rows).toContainEqual(
      expect.objectContaining({
        tick: 0,
        seat: 1,
        kind: "custom",
        outcome: "accepted",
        index: 1,
        purpose: "unknown",
      }),
    );
    expect(rows).toContainEqual(
      expect.objectContaining({
        tick: 0,
        seat: 2,
        outcome: "rejected",
        index: 2,
        rejection: "command_cap",
      }),
    );
    const scoped = rows.filter((r) => r.outcome === "scope_rejected");
    expect(scoped.map((r) => r.rejection)).toEqual([
      "adjutant_deploy_scope",
      "adjutant_ultimate_scope",
    ]);
    expect(scoped.every((r) => r.index === undefined)).toBe(true);
    const second = session.stepOnce();
    expect(
      second
        .goddessDecisions!.filter((r) => r.outcome === "rejected")
        .map((r) => [r.tick, r.index, r.rejection]),
    ).toEqual([
      [1, 0, "command_cap"],
      [1, 1, "command_cap"],
    ]);
    for (const report of [first, second]) {
      for (const r of report.goddessDecisions!.filter((r) => r.index !== undefined)) {
        expect(report.events).toContainEqual(
          expect.objectContaining({
            tick: r.tick,
            v1: r.index,
            kind: r.outcome === "accepted" ? EV_COMMAND : EV_REJECT,
          }),
        );
      }
    }
    expect(session.replay()).not.toHaveProperty("goddessDecisions");
  });

  it("distinguishes a global ultimate arbitration candidate from a core rejection", () => {
    const trial = resolveSetupPreset("jobs_silver_ultimate");
    const setup = {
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
    const s = new Session({ seed: 1, setup, playMode: "debug", traceGoddessDecisions: true });
    for (let q = 1; q <= 4; q++)
      s.setCustomSquadAdjutant(
        q,
        {
          act: (v) =>
            v.squads[q - 1]!.ultimate?.ready
              ? [{ tick: v.tick, squad: q, type: CommandType.Ultimate }]
              : [],
        },
        { kind: BotKind.UltimateGoddessImmediate },
      );
    let pair = false;
    while (s.tick() < 2400 && !s.over()) {
      const r = s.stepOnce();
      if (r.goddessDecisions!.some((d) => d.outcome === "session_arbitration")) {
        expect(r.goddessDecisions!.filter((d) => d.outcome === "accepted")).toHaveLength(1);
        expect(
          r
            .goddessDecisions!.filter((d) => d.outcome === "session_arbitration")
            .every((d) => d.index === undefined && d.rejection === undefined),
        ).toBe(true);
        expect(r.rejections).toEqual([]);
        pair = true;
        break;
      }
    }
    expect(pair).toBe(true);
  }, 20_000);

  it("deduplicates stable waits; disabling and re-enabling resets the seat", () => {
    const setup = resolveSetupPreset("first_state");
    const session = new Session({
      seed: 1,
      setup,
      playMode: "debug",
      traceGoddessDecisions: true,
      adjutants: { 1: { kind: BotKind.ApprenticeGoddess } },
    });
    const first = session.stepOnce().goddessDecisions!;
    expect(first.some((r) => r.phase === "move" && r.outcome === "waiting")).toBe(true);
    const second = session.stepOnce().goddessDecisions!;
    expect(second.filter((r) => r.phase === "move")).toEqual([]);
    session.setSquadAdjutant(1, null);
    expect(session.stepOnce().goddessDecisions).toEqual([]);
    session.setSquadAdjutant(1, { kind: BotKind.ApprenticeGoddess });
    expect(
      session
        .stepOnce()
        .goddessDecisions!.some((r) => r.phase === "move" && r.outcome === "waiting"),
    ).toBe(true);
  });

  it("deduplicates repeat unsubmitted candidates and resets after a real command or wait", () => {
    const trace = new GoddessTrace();
    const sink = trace.sink(1, "fixture");
    const candidate = (tick: number) => {
      const c = { tick, squad: 1, type: CommandType.Ultimate };
      sink({
        phase: "ultimate",
        purpose: "ultimate_worthwhile",
        tick,
        decidedTick: tick,
        command: c,
      });
      return c;
    };
    candidate(0);
    trace.finishTick([], [], 0);
    candidate(1);
    trace.finishTick([], [], 0);
    expect(trace.drain([])).toEqual([
      expect.objectContaining({ tick: 0, outcome: "bot_arbitration" }),
    ]);
    for (const tick of [2, 3]) {
      const c = candidate(tick);
      trace.returned(1, "fixture", tick, c, c);
      trace.finishTick([], [], 0);
    }
    expect(trace.drain([])).toEqual([
      expect.objectContaining({ tick: 2, outcome: "session_arbitration" }),
    ]);
    const c = candidate(4);
    trace.returned(1, "fixture", 4, c, c);
    trace.finishTick([c], [{ tick: 4, kind: EV_COMMAND, v1: 0, v2: 1, v3: 0 }], 0);
    candidate(5);
    trace.finishTick([], [], 0);
    expect(trace.drain([])).toEqual([
      expect.objectContaining({ tick: 4, outcome: "accepted", index: 0 }),
      expect.objectContaining({ tick: 5, outcome: "bot_arbitration" }),
    ]);
  });

  it("caps catch-up diagnostics, drains each chunk and omits them for ordinary launches", () => {
    const setup = resolveSetupPreset("default");
    const s = new Session({ seed: 1, setup, playMode: "debug", traceGoddessDecisions: true });
    s.setCustomSquadAdjutant(1, {
      act: (v) => [{ tick: v.tick, type: CommandType.Run, squad: 1, point: v.guild }],
    });
    const chunk = s.advanceBy(60_000);
    expect(chunk.ticksAdvanced).toBe(600);
    expect(chunk.goddessDecisions).toHaveLength(GODDESS_TRACE_LIMIT);
    expect(chunk.goddessDecisions!.at(-1)?.tick).toBe(599);
    expect(s.advanceBy(0).goddessDecisions).toEqual([]);
    const ordinary = new Session({
      seed: 1,
      playMode: "normal",
      normalOrigin: normalOriginFromProfile(firstProfile()),
      traceGoddessDecisions: true,
      adjutants: { 1: { kind: BotKind.ApprenticeGoddess } },
    });
    expect(ordinary.stepOnce()).not.toHaveProperty("goddessDecisions");
    expect(ordinary.replay()).not.toHaveProperty("goddessDecisions");
    expect(
      () => new Session({ seed: 1, setup, playMode: "normal", traceGoddessDecisions: true }),
    ).toThrow(/normal origin/);
    const plain = new Session({
      seed: 1,
      setup,
      traceGoddessDecisions: true,
      adjutants: { 1: { kind: BotKind.Goddess } },
    });
    expect(plain.stepOnce()).not.toHaveProperty("goddessDecisions");
    expect(plain.replay()).not.toHaveProperty("goddessDecisions");
  });
});

// The always-on smoke keeps both seed groups for every setup. The Issue's
// full 60-pair verification is the same test, explicitly selectable so
// unrelated PRs do not repeat another minute of isolated balance runs.
const seeds =
  process.env.G_IOLITE_GODDESS_TRACE_FULL === "1"
    ? Array.from({ length: 20 }, (_, i) => (i < 10 ? i + 1 : i + 91))
    : [1, 101];
const cases = [
  ["nest_composition_trial", BotKind.CompositionGoddess],
  ["squads_8_trial", BotKind.ApprenticeGoddess],
  ["jobs_silver_ultimate_goddess", BotKind.UltimateGoddess],
] as const;

describe.each(cases)("%s goddess trace parity", (preset, kind) => {
  it.each(seeds)(
    "seed %i: equal commands, replay and result with or without observation",
    (seed) => {
      const setup = resolveSetupPreset(preset);
      const adjutants = Object.fromEntries(setup.squad_jobs.map((_, i) => [i + 1, { kind }]));
      const cfg = { seed, setup, playMode: "debug" as const, adjutants };
      const run = (diagnostics: boolean) => {
        const s = new Session({ ...cfg, traceGoddessDecisions: diagnostics });
        let count = 0;
        while (!s.over()) {
          const r = s.advanceBy(60_000);
          if (diagnostics) {
            expect(r.goddessDecisions!.length).toBeLessThanOrEqual(GODDESS_TRACE_LIMIT);
            count += r.goddessDecisions!.length;
            for (const d of r.goddessDecisions!.filter(
              (d: GoddessTraceEntry) => d.index !== undefined,
            )) {
              expect(
                r.events.some(
                  (ev) =>
                    ev.tick === d.tick &&
                    ev.v1 === d.index &&
                    (ev.kind === EV_COMMAND || ev.kind === EV_REJECT),
                ),
              ).toBe(true);
            }
          } else expect(r).not.toHaveProperty("goddessDecisions");
        }
        if (diagnostics) expect(count).toBeGreaterThan(0);
        return { result: s.result(), replay: s.replay() };
      };
      const observed = run(true);
      expect(observed).toEqual(run(false));
      // Reconstruct representative endpoints through the real outer replay.
      if (seed === 1 || seed === 101) expect(replaySession(observed.replay)).toEqual(observed);
    },
    30_000,
  );
});
