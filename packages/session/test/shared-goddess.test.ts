import { BotKind, resolveRosterGoddess } from "@g-iolite/bots";
import { resolveProfiledAdjutant } from "../src/goddessProfiles.js";
import { CommandType, EV_COMMAND, EV_REJECT, NodeName, type Setup } from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  Session,
  PROFILED_GODDESS_KIND,
  debugGoddessTrialAdjutants,
  firstProfile,
  normalOriginFromProfile,
  replaySession,
  resolveSetupPreset,
  type AdjutantConfig,
  type GoddessTrialName,
  type SessionReplay,
} from "../src/index.js";

const basic = debugGoddessTrialAdjutants("shared_basic", 1)[1]!;
const other = debugGoddessTrialAdjutants("split_basic", 2)[2]!;
const tactical = debugGoddessTrialAdjutants("shared_tactical", 1)[1]!;
function abundant(): Setup {
  const base = resolveSetupPreset("jobs_bronze");
  return {
    ...base,
    start: base.squad_jobs.map((job, i) => ({ job, squad: i + 1 })),
    tuning: { ...base.tuning, start_loot: 100_000, guild_durability: 1_000_000 },
  };
}
function tickTo(s: Session, tick: number) {
  while (s.tick() < tick && !s.over()) s.advanceBy(Math.min(tick - s.tick(), 600) * 100);
  expect(s.tick()).toBe(tick);
}
function count(s: Session, lo = 0, hi = 600) {
  return s.replay().commands.filter((c) => c.tick >= lo && c.tick < hi).length;
}

describe("profiled Session boundary", () => {
  it("requires explicit debug mode, profile ID/version and proper complete assignments, including replay metadata", () => {
    expect(() => new Session({ seed: 1, adjutants: { 1: basic } })).toThrow(/debug/);
    expect(() => new Session({ seed: 1, playMode: "normal", adjutants: { 1: basic } })).toThrow(
      /normal origin/,
    );
    expect(
      () =>
        new Session({
          seed: 1,
          playMode: "normal",
          normalOrigin: normalOriginFromProfile(firstProfile()),
          adjutants: { 1: basic },
        }),
    ).toThrow(/debug/);
    const s = new Session({ seed: 1, playMode: "debug" });
    for (const cfg of [
      { kind: PROFILED_GODDESS_KIND },
      { ...basic, profile_version: 2 },
      { ...basic, goddess_id: "__proto__" },
      { ...basic, kind: BotKind.Goddess },
    ] as AdjutantConfig[])
      expect(() => s.setSquadAdjutant(1, cfg)).toThrow();
    expect(() =>
      s.setCustomSquadAdjutant(1, { act: () => [] }, { kind: PROFILED_GODDESS_KIND }),
    ).toThrow(/custom/);
    expect(() => s.setProfiledSquadAdjutants({ 1: basic })).toThrow(/every/);
    expect(s.getAdjutantSquads()).toEqual([false, false, false, false]);
    expect(() =>
      s.setProfiledSquadAdjutants({
        1: basic,
        2: basic,
        3: other,
        4: { ...tactical, profile_version: 2 },
      }),
    ).toThrow(/version/);
    expect(s.getAdjutantSquads()).toEqual([false, false, false, false]);
    s.setProfiledSquadAdjutants(debugGoddessTrialAdjutants("split_basic", 4));
    expect(s.getAdjutantSquads()).toEqual([true, true, true, true]);
    const replay = s.replay();
    expect(replay.adjutant_log.map((e) => e.goddess_id)).toEqual([
      "trial_basic_a",
      "trial_basic_b",
      "trial_basic_a",
      "trial_basic_b",
    ]);
    const altered = (field: Partial<SessionReplay["adjutant_log"][number]>) => ({
      ...replay,
      adjutant_log: replay.adjutant_log.map((e, i) => (i === 0 ? { ...e, ...field } : e)),
    });
    expect(() => replaySession(altered({ profile_version: 2 }))).toThrow(/version/);
    expect(() => replaySession(altered({ goddess_id: "unknown" }))).toThrow(/identity/);
    expect(() => replaySession({ ...replay, play_mode: "normal" })).toThrow(/debug/);
    expect(() => replaySession(altered({ enabled: false }))).toThrow(/toggle/);
  });
  it("local intercept is only the explicit standoff debug profile with the unchanged tactical capacity and reaction", () => {
    const candidate = debugGoddessTrialAdjutants("shared_local_intercept", 4);
    const local = resolveProfiledAdjutant(candidate[1]!, "debug")!;
    const control = resolveProfiledAdjutant(tactical, "debug")!;
    const { localIntercept, ...params } = local.params;
    expect(localIntercept).toBe(true);
    expect({ ...local, id: control.id, params }).toEqual(control);
    expect(local.capacity).toBe(6);
    expect([local.params.reactMinSeconds, local.params.reactMaxSeconds]).toEqual([3, 6]);
    expect(() => new Session({ seed: 1, adjutants: candidate })).toThrow(/debug/);
    for (const preset of [
      "ranged_early_trial",
      "default",
      "stage4_bronze_cancelled_wave_payout",
    ] as const) {
      const setup = resolveSetupPreset(preset);
      const s = new Session({ seed: 1, setup, playMode: "debug" });
      expect(() => s.setSquadAdjutant(1, candidate[1]!)).toThrow(/ranged_standoff_trial/);
      expect(() => s.setAllSquadAdjutants(candidate[1]!)).toThrow(/ranged_standoff_trial/);
      expect(() => s.setProfiledSquadAdjutants(candidate)).toThrow(/ranged_standoff_trial/);
      expect(s.getAdjutantSquads()).toEqual([false, false, false, false]);
    }
    const setup = resolveSetupPreset("ranged_standoff_trial");
    const s = new Session({ seed: 1, setup, playMode: "debug", adjutants: candidate });
    expect(s.getAdjutantSquads()).toEqual([true, true, true, true]);
    expect(
      s.replay().adjutant_log.every((e) => e.goddess_id === local.id && e.profile_version === 1),
    ).toBe(true);
    expect(() =>
      replaySession({ ...s.replay(), setup: resolveSetupPreset("ranged_early_trial") }),
    ).toThrow(/ranged_standoff_trial/);
    expect(() => replaySession({ ...s.replay(), play_mode: "normal" })).toThrow();
    s.setAllSquadAdjutants(null);
    s.setProfiledSquadAdjutants(candidate);
    expect(s.getAdjutantSquads()).toEqual([true, true, true, true]);
  });
  it("does not reset the exhausted ID on all-off/on, same-ID seat reassignment; another ID has its own capacity", () => {
    const s = new Session({
      seed: 1,
      setup: abundant(),
      playMode: "debug",
      traceGoddessDecisions: true,
      adjutants: debugGoddessTrialAdjutants("shared_basic", 4),
    });
    tickTo(s, 400);
    expect(count(s)).toBe(6);
    s.setAllSquadAdjutants(null);
    tickTo(s, 410);
    s.setProfiledSquadAdjutants(debugGoddessTrialAdjutants("shared_basic", 4));
    const r = s.stepOnce();
    expect(r.goddessDecisions!.some((d) => d.purpose === "shared_capacity")).toBe(true);
    s.setAllSquadAdjutants(null);
    s.setSquadAdjutant(4, basic);
    tickTo(s, 420);
    expect(count(s)).toBe(6);
    s.setSquadAdjutant(4, other);
    tickTo(s, 550);
    expect(count(s)).toBeGreaterThan(6);
    expect(count(s)).toBeLessThanOrEqual(12);
    s.setSquadAdjutant(4, basic);
    const exhausted = count(s);
    tickTo(s, 600);
    expect(count(s)).toBe(exhausted);
    tickTo(s, 750);
    expect(count(s, 600, 1200)).toBeGreaterThan(0);
    expect(count(s, 600, 1200)).toBeLessThanOrEqual(6);
    // Finish and rebuild the exact toggle/command stream without trace state.
    while (!s.over()) s.advanceBy(60_000);
    expect(replaySession(s.replay())).toEqual({ result: s.result(), replay: s.replay() });
  }, 30_000);
  it("keeps an external command first, then canonical seat commands including mixed legacy/profiled seats", () => {
    const cfg = { seed: 1, setup: abundant(), playMode: "debug" as const, adjutants: { 1: basic } };
    const reference = new Session(cfg);
    while (reference.replay().commands.length === 0 && reference.tick() < 100) reference.stepOnce();
    const t = reference.replay().commands[0]!.tick;
    const s = new Session({ ...cfg, traceGoddessDecisions: true });
    tickTo(s, t);
    s.setCustomSquadAdjutant(2, {
      act: (v) => [{ tick: v.tick, type: CommandType.Run, squad: 2, point: v.guild }],
    });
    s.enqueue({ type: CommandType.Move, squad: 3, point: s.view().guild }, "agent");
    const r = s.stepOnce();
    const rep = s.replay();
    expect(rep.commands.filter((c) => c.tick === t).map((c) => c.squad)).toEqual([3, 1, 2]);
    expect(rep.command_sources.slice(-3)).toEqual(["agent", "adjutant", "adjutant"]);
    expect(r.goddessDecisions).toContainEqual(
      expect.objectContaining({ seat: 1, kind: "trial_basic_a", index: 1, outcome: "accepted" }),
    );
    expect(r.goddessDecisions).toContainEqual(
      expect.objectContaining({ seat: 2, kind: "custom", index: 2, outcome: "accepted" }),
    );
  });
  it("records the actual rejection when an earlier agent deploy competes, not a speculative profile success", () => {
    const base = resolveSetupPreset("jobs_bronze");
    const cfg = { seed: 2, setup: base, playMode: "debug" as const, adjutants: { 2: basic } };
    const ref = new Session(cfg);
    while (ref.replay().commands.length === 0 && ref.tick() < 100) ref.stepOnce();
    const first = ref.replay().commands[0]!;
    expect(first.node).toBe(NodeName.Deploy);
    const s = new Session({ ...cfg, traceGoddessDecisions: true });
    tickTo(s, first.tick);
    s.enqueue({ type: CommandType.Buy, node: NodeName.Deploy, squad: 2 }, "agent");
    const r = s.stepOnce();
    expect(r.events).toContainEqual(expect.objectContaining({ kind: EV_COMMAND, v1: 0 }));
    expect(r.events).toContainEqual(expect.objectContaining({ kind: EV_REJECT, v1: 1 }));
    expect(r.goddessDecisions).toContainEqual(
      expect.objectContaining({
        seat: 2,
        kind: "trial_basic_a",
        outcome: "rejected",
        index: 1,
        rejection: expect.any(String),
      }),
    );
    expect(s.view().squads[1]!.deployed).toBe(true);
  });
});

// The full explicit evaluation uses both groups of five seeds. CI always
// checks representative endpoints in the same setups (not skipped tests).
const full = process.env.G_IOLITE_SHARED_GODDESS_FULL === "1";
const seeds = full ? [1, 2, 3, 4, 5, 101, 102, 103, 104, 105] : [1, 101];
const candidates = [
  [4, "shared_basic"],
  [4, "split_basic"],
  [4, "shared_tactical"],
  [8, "shared_basic"],
  [20, "shared_basic"],
] as const;
function trialSetup(n: number): Setup {
  if (n === 4) {
    const base = resolveSetupPreset("jobs_silver_ultimate_goddess");
    return { ...base, nest_composition: true };
  }
  return resolveSetupPreset(n === 8 ? "squads_8_trial" : "squads_20_trial");
}
describe.each(candidates)("%i squads / %s", (n, trial: GoddessTrialName) => {
  it.each(seeds)(
    "seed %i: bounded final submissions, complete deterministic replay",
    (seed) => {
      const setup = trialSetup(n);
      const adjutants = debugGoddessTrialAdjutants(trial, n);
      const s = new Session({
        seed,
        setup,
        playMode: "debug",
        traceGoddessDecisions: true,
        adjutants,
      });
      let waits = 0;
      let tracedAccepted = 0;
      let tracedRejected = 0;
      let unused = 0;
      while (!s.over()) {
        const report = s.advanceBy(60_000);
        for (const d of report.goddessDecisions ?? []) {
          if (d.purpose === "shared_capacity" && d.outcome === "waiting") waits++;
          if (d.outcome === "accepted") tracedAccepted++;
          if (d.outcome === "rejected") tracedRejected++;
          if (d.outcome === "bot_arbitration" || d.outcome === "session_arbitration") unused++;
          if (d.index !== undefined)
            expect(
              report.events.some(
                (e) =>
                  e.tick === d.tick &&
                  e.v1 === d.index &&
                  (e.kind === EV_COMMAND || e.kind === EV_REJECT),
              ),
            ).toBe(true);
          expect(d.outcome).not.toBe("scope_rejected");
        }
      }
      const replay = s.replay();
      const result = s.result();
      const counts = new Map<string, number>();
      for (let i = 0; i < replay.commands.length; i++) {
        const c = replay.commands[i]!;
        expect(replay.command_sources[i]).toBe("adjutant");
        const id = adjutants[c.squad]!.goddess_id;
        expect(id).toBeDefined();
        const key = `${id}:${Math.trunc(c.tick / 600)}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      expect(Math.max(0, ...counts.values())).toBeLessThanOrEqual(6);
      expect(replay.commands.length).toBe(
        result.record.commands_accepted + result.record.rejected.length,
      );
      expect(result.record.rejected.some((r) => r.reason === "command_cap")).toBe(false);
      expect(replaySession(replay)).toEqual({ result, replay });
      if (full)
        console.log(
          "SHARED_GODDESS",
          JSON.stringify({
            n,
            trial,
            seed,
            score: result.score,
            depth: result.depth,
            end: result.end_tick,
            attempted: replay.commands.length,
            accepted: result.record.commands_accepted,
            rejected: result.record.rejected.length,
            waitTransitions: waits,
            tracedAccepted,
            tracedRejected,
            unsubmittedTransitions: unused,
            deployed: s.view().squads.filter((q) => q.deployed).length,
            spent: result.record.loot_spent.reduce((v, p) => v + p.loot_centi, 0),
            techniques: result.record.ultimates?.length ?? 0,
            techniqueEffective:
              result.record.ultimates?.reduce((v, u) => v + u.effective_total, 0) ?? 0,
            nests: result.nests_destroyed,
          }),
        );
    },
    30_000,
  );
});

describe("#512 escort twin debug identities", () => {
  it("keeps equal Aqua v1 budget and profile apart from explicit escort decision; ordinary IDs remain guarded", () => {
    const cfgA = debugGoddessTrialAdjutants("shared_escort_control", 1)[1]!;
    const cfgB = debugGoddessTrialAdjutants("shared_escort", 1)[1]!;
    expect(cfgA.goddess_id).not.toBe(cfgB.goddess_id);
    expect(() => new Session({ seed: 1, adjutants: { 1: cfgB } })).toThrow(/debug/);
    expect(
      () =>
        new Session({
          seed: 1,
          playMode: "normal",
          normalOrigin: normalOriginFromProfile(firstProfile()),
          adjutants: { 1: cfgB },
        }),
    ).toThrow();
    const base = resolveProfiledAdjutant(cfgA, "debug")!;
    const trial = resolveProfiledAdjutant(cfgB, "debug")!;
    const aqua = resolveRosterGoddess("aquamarine", 1, { capacity: 0, reaction: 0 }).profile;
    expect(base).toEqual({ ...aqua, id: cfgA.goddess_id });
    expect(trial).toEqual({
      ...base,
      id: cfgB.goddess_id,
      params: { ...base.params, healEscort: true },
    });
    expect(aqua.params.healEscort).toBeUndefined();
  });
  it.each(["shared_escort_control", "shared_escort"] as const)(
    "replays the explicit trial %s under shared capacity",
    (name) => {
      const base = resolveSetupPreset("jobs_silver_ultimate_goddess");
      const setup = {
        ...base,
        start: base.squad_jobs.map((job, i) => ({ job, squad: i + 1 })),
        tuning: { ...base.tuning, guild_durability: 500 },
      };
      const session = new Session({
        seed: 1,
        setup,
        playMode: "debug",
        adjutants: debugGoddessTrialAdjutants(name, 4),
      });
      while (!session.over()) session.advanceBy(60_000);
      const replay = session.replay(),
        result = session.result();
      expect(replaySession(replay)).toEqual({ replay, result });
      expect(replay.adjutant_log.map((a) => a.goddess_id)).toEqual(
        Array(4).fill(debugGoddessTrialAdjutants(name, 1)[1]!.goddess_id),
      );
      const counts = new Map<number, number>();
      for (const c of replay.commands) {
        const m = Math.trunc(c.tick / 600);
        counts.set(m, (counts.get(m) ?? 0) + 1);
      }
      expect([...counts.values()].every((n) => n <= 10)).toBe(true);
    },
  );
});

describe("#522 multifront twin debug identities", () => {
  it("freezes equal Mica v1 capacity, reaction and only the new judgment flag; normal rejects trial IDs", () => {
    const cfgA = debugGoddessTrialAdjutants("shared_multifront_control", 1)[1]!;
    const cfgB = debugGoddessTrialAdjutants("shared_multifront", 1)[1]!;
    const a = resolveProfiledAdjutant(cfgA, "debug")!,
      b = resolveProfiledAdjutant(cfgB, "debug")!;
    const mica = resolveRosterGoddess("mica", 1, { capacity: 0, reaction: 0 }).profile;
    expect(a).toEqual({ ...mica, id: cfgA.goddess_id });
    expect(b).toEqual({
      ...a,
      id: cfgB.goddess_id,
      params: { ...a.params, disperseCoveredNests: true },
    });
    expect(mica.params.disperseCoveredNests).toBeUndefined();
    for (const cfg of [cfgA, cfgB]) {
      expect(() => new Session({ seed: 1, adjutants: { 1: cfg } })).toThrow(/debug/);
      expect(
        () =>
          new Session({
            seed: 1,
            playMode: "normal",
            normalOrigin: normalOriginFromProfile(firstProfile()),
            adjutants: { 1: cfg },
          }),
      ).toThrow();
    }
  });
  it.each(["shared_multifront_control", "shared_multifront"] as const)(
    "replays %s with per-ID 14 shared submissions",
    (name) => {
      const base = resolveSetupPreset("nest_composition_trial");
      const setup = {
        ...base,
        squad_limit: 1,
        start: base.squad_jobs.map((job, i) => ({ job, squad: i + 1 })),
        tuning: { ...base.tuning, guild_durability: 500 },
      };
      const session = new Session({
        seed: 1,
        setup,
        playMode: "debug",
        adjutants: debugGoddessTrialAdjutants(name, 4),
      });
      while (!session.over()) session.advanceBy(60_000);
      const replay = session.replay(),
        result = session.result();
      expect(replaySession(replay)).toEqual({ replay, result });
      expect(replay.adjutant_log.map((a) => a.goddess_id)).toEqual(
        Array(4).fill(debugGoddessTrialAdjutants(name, 1)[1]!.goddess_id),
      );
      const minutes = new Map<number, number>();
      for (const cmd of replay.commands) {
        const m = Math.trunc(cmd.tick / 600);
        minutes.set(m, (minutes.get(m) ?? 0) + 1);
      }
      expect([...minutes.values()].every((n) => n <= 14)).toBe(true);
    },
  );
});
