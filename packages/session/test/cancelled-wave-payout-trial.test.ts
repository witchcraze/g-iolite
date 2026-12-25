import { readFileSync } from "node:fs";
import { createRunBot } from "@g-iolite/bots";
import { EV_NEST_DESTROY, RULES_VERSION, type Setup } from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  Session,
  adjutantKindForPreset,
  deriveAdjutantSeed,
  firstProfile,
  normalOriginFromProfile,
  replaySession,
  resolveSetupPreset,
  runFromProfile,
} from "../src/index.js";

const names = [
  ["stage4_bronze", "stage4_bronze_cancelled_wave_payout", "bronze-stage4"],
  ["stage5_slots_1", "stage5_slots_1_cancelled_wave_payout", "gold-stage5-one-slot"],
] as const;
const preps = JSON.parse(
  readFileSync(
    new URL("../../batch/records/measure-cancelled-wave-value.json", import.meta.url),
    "utf8",
  ),
) as { preps: { id: string; setup: Setup }[] };
type Measured = {
  outcome: (number | boolean | string)[];
  botName: string;
  botSeed: string;
  paidTPCenti: number;
  perNestPaidTPCenti?: number[];
  nests: [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    { tick: number; squad: number; node: string; priceCenti: number } | null,
    number,
    unknown,
  ][];
};
const measured = JSON.parse(
  readFileSync(
    new URL("../../batch/records/measure-cancelled-wave-payout.json", import.meta.url),
    "utf8",
  ),
) as {
  rows: { prep: string; role: string; seed: number; control: Measured; candidate: Measured }[];
};

describe("#561 named cancelled-wave payout comparisons", () => {
  it("uses the exact measured preparations and existing adjutant seeds; rejects non-debug presence", () => {
    for (const [controlName, candidateName, id] of names) {
      const control = resolveSetupPreset(controlName),
        candidate = resolveSetupPreset(candidateName);
      expect(control).toEqual(preps.preps.find((p) => p.id === id)!.setup);
      expect(candidate).toEqual({ ...control, cancelled_wave_payout_trial: true });
      expect(adjutantKindForPreset(candidateName)).toBe(adjutantKindForPreset(controlName));
      for (let q = 1; q <= control.squad_jobs.length; q++)
        expect(deriveAdjutantSeed(candidate, q)).toBe(deriveAdjutantSeed(control, q));
      for (const flag of [true, false]) {
        const setup = { ...control, cancelled_wave_payout_trial: flag };
        expect(() => new Session({ seed: 1, setup })).toThrow(/debug play mode/);
        expect(() => new Session({ seed: 1, setup, playMode: "normal" })).toThrow(
          /debug play mode/,
        );
      }
      const mutable = { ...candidate };
      const s = new Session({ seed: 1, setup: mutable, playMode: "debug" });
      mutable.cancelled_wave_payout_trial = false;
      expect(s.getSetup()).toEqual(candidate);
      expect(s.replay().setup).toEqual(candidate);
    }
    const normal = runFromProfile(firstProfile()).setup;
    expect(normal.cancelled_wave_payout_trial).toBeUndefined();
    expect(
      () =>
        new Session({
          seed: 1,
          setup: { ...normal, cancelled_wave_payout_trial: true },
          playMode: "normal",
          normalOrigin: normalOriginFromProfile(firstProfile()),
        }),
    ).toThrow(/normal plan/);
  });
  for (const [controlName, candidateName, id] of names)
    it(`${id}: matches measured early seed1 through actual Session and own replay`, () => {
      const prior = measured.rows.find((r) => r.prep === id && r.role === "early" && r.seed === 1)!;
      for (const [name, expected] of [
        [controlName, prior.control],
        [candidateName, prior.candidate],
      ] as const) {
        const setup = resolveSetupPreset(name),
          s = new Session({ seed: 1, setup, playMode: "debug" });
        const bot = createRunBot(
          expected.botName as "skilled_human" | "ultimate_skilled_human",
          setup,
          expected.botSeed,
        );
        bot.useTerrain?.(s.terrainView());
        let view = s.view();
        const payouts: number[][] = [];
        let firstSpend: number | undefined, nextBuyTick: number | undefined;
        const spend = () => s.result().record.loot_spent.reduce((n, x) => n + x.loot_centi, 0);
        while (!s.over()) {
          const commands = bot.act(view);
          for (const c of commands) expect(s.enqueue(c, "agent").queued).toBe(true);
          const step = s.stepOnce();
          for (const event of step.events)
            if (event.kind === EV_NEST_DESTROY) payouts.push([event.v1, event.tick, event.v3]);
          if (payouts.length && firstSpend === undefined) firstSpend = spend();
          else if (
            firstSpend !== undefined &&
            nextBuyTick === undefined &&
            commands.some((c) => c.type === "buy") &&
            spend() > firstSpend
          )
            nextBuyTick = view.tick;
          view = step.view;
        }
        const result = s.result(),
          replay = s.replay(),
          record = result.record;
        const endpoint = [
          result.won,
          result.end_tick,
          result.score,
          result.depth,
          result.nests_destroyed,
          result.kills,
          record.commands_accepted,
          record.rejected.length,
          record.loot_spent.reduce((n, x) => n + x.loot_centi, 0),
          record.loot_spent.reduce((n, x) => n + x.count, 0),
        ];
        expect(endpoint).toEqual(expected.outcome.slice(0, 10));
        expect(record.loot_nests_centi ?? 0).toBe(expected.paidTPCenti);
        expect(payouts).toEqual(expected.nests.map((n) => [n[0], n[1], n[14]]));
        expect(nextBuyTick).toBe(expected.nests[0]![13]!.tick);
        if (name === candidateName) expect(result.hash).not.toBe(expected.outcome[10]);
        else expect(result.hash).toBe(expected.outcome[10]);
        expect(replay.rules_version).toBe(RULES_VERSION);
        expect(replay.play_mode).toBe("debug");
        expect(replaySession(replay)).toEqual({ result, replay });
        if (name === candidateName) {
          expect(() => replaySession({ ...replay, play_mode: "normal" })).toThrow(
            /debug play mode/,
          );
          const unmarked = { ...replay };
          delete unmarked.play_mode;
          expect(() => replaySession(unmarked)).toThrow(/debug play mode/);
        }
        expect(() => replaySession({ ...replay, rules_version: RULES_VERSION - 1 })).toThrow(
          /rules version/,
        );
      }
    }, 30_000);
});
