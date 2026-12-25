import {
  BotKind,
  resolveRosterGoddess,
  GODDESS_ROSTER_VERSION,
  goddessRoster,
} from "@g-iolite/bots";
import { EV_COMMAND, EV_REJECT, type Setup } from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  Session,
  debugRosterAdjutants,
  debugGoddessTrialAdjutants,
  firstProfile,
  normalOriginFromProfile,
  replaySession,
  resolveSetupPreset,
  type AdjutantConfig,
  type SessionReplay,
} from "../src/index.js";
function assignments(
  id: string,
  n = 4,
  capacity = 0,
  reaction = 0,
): Readonly<Record<number, AdjutantConfig>> {
  return debugRosterAdjutants({ id, growth: { capacity, reaction } }, n);
}
const mica = assignments("mica", 4, 1, 2)[1]!;
const base = resolveSetupPreset("stage7_goddess_trial");
describe("#154 roster identity/growth Session boundary", () => {
  it("requires explicit debug, version, both allowed levels; legacy kinds and #318 IDs cannot consume growth", () => {
    for (const playMode of [undefined, "normal"] as const)
      expect(() => new Session({ seed: 1, playMode, adjutants: { 1: mica } })).toThrow();
    expect(
      () =>
        new Session({
          seed: 1,
          playMode: "normal",
          normalOrigin: normalOriginFromProfile(firstProfile()),
          adjutants: { 1: mica },
        }),
    ).toThrow();
    const s = new Session({ seed: 1, playMode: "debug", setup: base });
    const invalid: AdjutantConfig[] = [
      { ...mica, profile_version: 2 },
      { ...mica, capacity_level: 4 },
      { ...mica, reaction_level: -1 },
      { kind: mica.kind, goddess_id: "mica", profile_version: 1 },
      { ...mica, goddess_id: "constructor" },
      { ...mica, kind: BotKind.ApprenticeGoddess },
      {
        ...debugGoddessTrialAdjutants("shared_basic", 1)[1]!,
        capacity_level: 0,
        reaction_level: 0,
      },
    ];
    for (const cfg of invalid) expect(() => s.setSquadAdjutant(1, cfg)).toThrow();
    expect(s.getAdjutantSquads()).toEqual([false, false, false, false]);
    s.setSquadAdjutant(1, mica);
    expect(s.replay().adjutant_log[0]).toMatchObject({
      goddess_id: "mica",
      profile_version: 1,
      capacity_level: 1,
      reaction_level: 2,
    });
  });
  it("same ID cannot change either level across seats or after all-off; mixed batch validation is atomic", () => {
    const s = new Session({ seed: 1, setup: base, playMode: "debug" });
    const invalid = { 1: mica, 2: { ...mica, reaction_level: 3 }, 3: mica, 4: mica };
    expect(() => s.setProfiledSquadAdjutants(invalid)).toThrow(/during a run/);
    expect(s.getAdjutantSquads()).toEqual([false, false, false, false]);
    expect(s.replay().adjutant_log).toEqual([]);
    s.setProfiledSquadAdjutants(assignments("mica", 4, 1, 2));
    expect(() => s.setSquadAdjutant(2, { ...mica, capacity_level: 2 })).toThrow(/during a run/);
    expect(() => s.setAllSquadAdjutants({ ...mica, reaction_level: 1 })).toThrow(/during a run/);
    s.setAllSquadAdjutants(null);
    expect(() => s.setSquadAdjutant(4, { ...mica, reaction_level: 1 })).toThrow(/during a run/);
    s.setSquadAdjutant(4, mica);
    s.setSquadAdjutant(3, assignments("garnet", 4, 3, 0)[3]!);
    expect(s.replay().adjutant_log.at(-1)).toMatchObject({
      goddess_id: "garnet",
      capacity_level: 3,
      reaction_level: 0,
    });
    const replay = s.replay();
    const change = (field: Partial<SessionReplay["adjutant_log"][number]>) => ({
      ...replay,
      adjutant_log: replay.adjutant_log.map((e, i) => (i === 0 ? { ...e, ...field } : e)),
    });
    for (const field of [
      { reaction_level: 4 },
      { capacity_level: -1 },
      { profile_version: 99 },
      { enabled: false },
      { kind: BotKind.Goddess },
    ])
      expect(() => replaySession(change(field))).toThrow();
    expect(() => replaySession({ ...replay, play_mode: "normal" })).toThrow();
    expect(() => replaySession(change({ reaction_level: 3 }))).toThrow(/during a run/);
  });
});
const full = process.env.G_IOLITE_GODDESS_ROSTER_FULL === "1";
const seeds = full ? [1, 101] : [1];
interface Case {
  readonly name: string;
  readonly setup: Setup;
  readonly adjutants: Readonly<Record<number, AdjutantConfig>>;
}
const cases: Case[] = [
  ...goddessRoster().map((entry) => ({
    name: entry.id,
    setup: base,
    adjutants: assignments(entry.id),
  })),
  { name: "iolite-capacity3", setup: base, adjutants: assignments("iolite", 4, 3, 0) },
  { name: "iolite-reaction3", setup: base, adjutants: assignments("iolite", 4, 0, 3) },
  {
    name: "mica-8",
    setup: resolveSetupPreset("squads_8_trial"),
    adjutants: assignments("mica", 8, 3, 0),
  },
  {
    name: "mica-20",
    setup: resolveSetupPreset("squads_20_trial"),
    adjutants: assignments("mica", 20, 3, 0),
  },
  {
    name: "mixed-mica-fluorite-aquamarine",
    setup: base,
    adjutants: {
      1: assignments("mica")[1]!,
      2: assignments("mica")[2]!,
      3: assignments("fluorite")[3]!,
      4: assignments("aquamarine")[4]!,
    },
  },
];
describe.each(cases)("$name", ({ name, setup, adjutants }) => {
  it.each(seeds)(
    "seed %i: replay and ID/global limits for actual roster behavior",
    (seed) => {
      const s = new Session({
        seed,
        setup,
        playMode: "debug",
        traceGoddessDecisions: true,
        adjutants,
      });
      let waits = 0;
      let unsubmitted = 0;
      while (!s.over()) {
        const report = s.advanceBy(60_000);
        for (const d of report.goddessDecisions ?? []) {
          if (d.outcome === "waiting" && d.purpose === "shared_capacity") waits++;
          if (d.outcome === "bot_arbitration" || d.outcome === "session_arbitration") unsubmitted++;
          expect(d.outcome).not.toBe("scope_rejected");
          if (d.index !== undefined)
            expect(
              report.events.some(
                (e) =>
                  e.tick === d.tick &&
                  e.v1 === d.index &&
                  (e.kind === EV_COMMAND || e.kind === EV_REJECT),
              ),
            ).toBe(true);
        }
      }
      const replay = s.replay(),
        result = s.result();
      expect(
        replay.adjutant_log
          .filter((e) => e.enabled)
          .every(
            (e) =>
              e.goddess_id !== undefined &&
              e.profile_version === 1 &&
              e.capacity_level !== undefined &&
              e.reaction_level !== undefined,
          ),
      ).toBe(true);
      const capacities = new Map<string, number>();
      const counts = new Map<string, number>();
      const acceptedByMinute = new Map<number, number>();
      const rejected = new Set(result.record.rejected.map((r) => `${r.tick}:${r.index}`));
      let lastTick = -1,
        index = 0;
      for (let i = 0; i < replay.commands.length; i++) {
        const c = replay.commands[i]!;
        expect(replay.command_sources[i]).toBe("adjutant");
        const config = adjutants[c.squad]!;
        const id = config.goddess_id!;
        if (!capacities.has(id))
          capacities.set(
            id,
            resolveRosterGoddess(id, GODDESS_ROSTER_VERSION, {
              capacity: config.capacity_level!,
              reaction: config.reaction_level!,
            }).profile.capacity,
          );
        const minute = Math.trunc(c.tick / 600);
        const key = `${id}:${minute}`;
        const count = (counts.get(key) ?? 0) + 1;
        counts.set(key, count);
        expect(count).toBeLessThanOrEqual(capacities.get(id)!);
        if (c.tick !== lastTick) {
          lastTick = c.tick;
          index = 0;
        }
        if (!rejected.has(`${c.tick}:${index}`))
          acceptedByMinute.set(minute, (acceptedByMinute.get(minute) ?? 0) + 1);
        index++;
      }
      expect(Math.max(0, ...acceptedByMinute.values())).toBeLessThanOrEqual(30);
      expect(result.record.rejected.some((r) => r.reason === "command_cap")).toBe(false);
      expect(replay.commands.length).toBe(
        result.record.commands_accepted + result.record.rejected.length,
      );
      expect(replaySession(replay)).toEqual({ result, replay });
      if (full)
        console.log(
          "ROSTER_TRIAL",
          JSON.stringify({
            name,
            seed,
            score: result.score,
            end: result.end_tick,
            depth: result.depth,
            deployed: s.view().squads.filter((q) => q.deployed).length,
            attempted: replay.commands.length,
            accepted: result.record.commands_accepted,
            rejected: result.record.rejected.length,
            waits,
            unsubmitted,
            nests: result.nests_destroyed,
            techniques: result.record.ultimates?.length ?? 0,
            techniqueEffective:
              result.record.ultimates?.reduce((v, u) => v + u.effective_total, 0) ?? 0,
            spent: result.record.loot_spent.reduce((v, p) => v + p.loot_centi, 0),
          }),
        );
    },
    30_000,
  );
});
