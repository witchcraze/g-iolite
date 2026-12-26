import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRunBot } from "@g-iolite/bots";
import {
  EV_COMMAND,
  EV_NEST_DESTROY,
  EV_SPAWN,
  EV_ENEMY_HIT,
  RULES_VERSION,
  defaultContent,
  type Setup,
} from "@g-iolite/core";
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

const names = ["ranged_standoff_trial", "ranged_standoff_cancelled_wave_payout"] as const;
const control = resolveSetupPreset(names[0]),
  trial = resolveSetupPreset(names[1]);
type Purchase = { tick: number; squad: number; node: string; priceCenti: number };
type Measured = {
  seed: number;
  role: "early" | "delayed";
  botName: "skilled_human";
  botSeed: string;
  redirected: number;
  submitted: number;
  inputsSHA: string;
  eventHash: { count: number; sha256: string };
  resultHash: string;
  outcome: {
    won: boolean;
    end_tick: number;
    score: number;
    depth: number;
    nests: number;
    kills: number;
    accepted: number;
    rejected: number;
    tpSpent: number;
    tpPurchases: number;
  };
  ranged: { spawned: number; hitCount: number; rawHit: number; downs: number };
  actual: { ordinaryTP: number; apexTP: number; otherTP: number };
  paidTPCenti: number;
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
    number,
    Purchase | null,
    unknown,
  ][];
};
const measured = JSON.parse(
  readFileSync(
    new URL("../../batch/records/measure-ranged-cancelled-wave-comparison.json", import.meta.url),
    "utf8",
  ),
) as { cases: { config: { setup: Setup } }[]; rows: { control: Measured; candidate: Measured }[] };
const rangedKind = defaultContent().enemies.findIndex((x) => x.name === "ranged");

describe("#579 one named standoff plus paid cancellation trial", () => {
  it("retains both existing controls, same seed derivation, and normal/session isolation", () => {
    expect(control).toEqual(measured.cases[0]!.config.setup);
    expect(trial).toEqual({ ...control, cancelled_wave_payout_trial: true });
    expect(resolveSetupPreset("ranged_early_trial")).toEqual({
      ...control,
      ranged_standoff_trial: "early",
    });
    expect(adjutantKindForPreset(names[1])).toBe(adjutantKindForPreset(names[0]));
    for (let q = 1; q <= 4; q++)
      expect(deriveAdjutantSeed(trial, q)).toBe(deriveAdjutantSeed(control, q));
    const mutable = { ...trial },
      s = new Session({ seed: 1, setup: mutable, playMode: "debug" });
    mutable.cancelled_wave_payout_trial = false;
    expect(s.getSetup()).toEqual(trial);
    expect(s.replay().setup).toEqual(trial);
    expect(() => new Session({ seed: 1, setup: trial })).toThrow(/debug play mode/);
    expect(() => new Session({ seed: 1, setup: trial, playMode: "normal" })).toThrow(
      /debug play mode/,
    );
    expect(
      () =>
        new Session({
          seed: 1,
          setup: { ...trial, ranged_standoff_trial: "early" },
          playMode: "debug",
        }),
    ).toThrow(/separate playtest/);
    const normal = runFromProfile(firstProfile()).setup;
    expect(normal.ranged_standoff_trial).toBeUndefined();
    expect(normal.cancelled_wave_payout_trial).toBeUndefined();
    expect(
      () =>
        new Session({
          seed: 1,
          setup: trial,
          playMode: "normal",
          normalOrigin: normalOriginFromProfile(firstProfile()),
        }),
    ).toThrow(/normal plan/);
    expect(
      resolveSetupPreset("stage4_bronze_cancelled_wave_payout").ranged_standoff_trial,
    ).toBeUndefined();
    expect(
      resolveSetupPreset("stage5_slots_1_cancelled_wave_payout").nest_composition,
    ).toBeUndefined();
  });

  for (const row of measured.rows)
    it(`${row.control.role}/${row.control.seed}: matches all measured outcomes/payout/next purchase through the real Session`, () => {
      for (const [name, old] of [
        [names[0], row.control],
        [names[1], row.candidate],
      ] as const) {
        const setup = resolveSetupPreset(name),
          s = new Session({ seed: old.seed, setup, playMode: "debug" });
        const bot = createRunBot(old.botName, setup, old.botSeed);
        bot.useTerrain?.(s.terrainView());
        const ids = new Set<number>(),
          payouts: { nest: number; tick: number; amount: number; nextBuy: Purchase | null }[] = [];
        const digest = createHash("sha256");
        let count = 0,
          redirected = 0,
          submitted = 0,
          hits = 0,
          raw = 0;
        let view = s.view();
        const spend = () => s.result().record.loot_spent.reduce((n, x) => n + x.loot_centi, 0);
        while (!s.over()) {
          let commands = bot.act(view);
          if (old.role === "delayed" && view.tick < 1800)
            commands = commands.map((c) => {
              if (
                (c.type === "move" || c.type === "run") &&
                c.point &&
                (c.point.x !== view.guild.x || c.point.y !== view.guild.y)
              ) {
                redirected++;
                return { ...c, point: { ...view.guild } };
              }
              return c;
            });
          submitted += commands.length;
          const buyQueued = commands.some((c) => c.type === "buy"),
            spentBefore = buyQueued ? spend() : 0;
          for (const c of commands) expect(s.enqueue(c, "agent").queued).toBe(true);
          const step = s.stepOnce();
          const acceptedBuys = step.events.filter(
            (e) => e.kind === EV_COMMAND && commands[e.v1]?.type === "buy",
          );
          // First accepted purchase price from pre-command View is exact even
          // if later purchases share a tick; if single, also check actual spend.
          for (const e of step.events) {
            const { tick, kind, v1, v2, v3 } = e;
            digest.update(JSON.stringify([tick, kind, v1, v2, v3]) + "\n");
            count++;
            if (
              kind === EV_COMMAND &&
              commands[v1]?.type === "buy" &&
              payouts.some((n) => n.nextBuy === null)
            ) {
              const c = commands[v1]!;
              expect(acceptedBuys[0]).toBe(e);
              const quote =
                c.node === "recruit"
                  ? view.recruit_cost
                  : c.node === "deploy"
                    ? view.deploy_cost
                    : c.node === "revive"
                      ? view.revive_cost
                      : view.squads[c.squad - 1]!.upgrade_cost;
              const priceCenti = quote * 100;
              if (acceptedBuys.length === 1) expect(spend() - spentBefore).toBe(priceCenti);
              const purchase = { tick, squad: c.squad, node: c.node!, priceCenti };
              for (const n of payouts) if (n.nextBuy === null) n.nextBuy = purchase;
            }
            if (kind === EV_NEST_DESTROY)
              payouts.push({ nest: v1, tick, amount: v3, nextBuy: null });
            if (kind === EV_SPAWN && v2 >> 8 === rangedKind) ids.add(v1);
            if (kind === EV_ENEMY_HIT && ids.has(v1)) {
              hits++;
              raw += v3;
            }
          }
          view = step.view;
        }
        const r = s.result(),
          rec = r.record,
          replay = s.replay();
        expect({
          won: r.won,
          end_tick: r.end_tick,
          score: r.score,
          depth: r.depth,
          nests: r.nests_destroyed,
          kills: r.kills,
          accepted: rec.commands_accepted,
          rejected: rec.rejected.length,
          tpSpent: spend(),
          tpPurchases: rec.loot_spent.reduce((n, x) => n + x.count, 0),
        }).toEqual(old.outcome);
        expect(rec.loot_nests_centi ?? 0).toBe(old.paidTPCenti);
        expect(payouts).toEqual(
          old.nests.map((n) => ({ nest: n[0], tick: n[1], amount: n[10], nextBuy: n[14] })),
        );
        expect(rec.loot_kills_centi).toBe(
          old.actual.ordinaryTP + old.actual.apexTP + old.actual.otherTP,
        );
        expect({ count, sha256: digest.digest("hex") }).toEqual(old.eventHash);
        expect(createHash("sha256").update(JSON.stringify(replay.commands)).digest("hex")).toBe(
          old.inputsSHA,
        );
        expect([redirected, submitted, ids.size, hits, raw, rec.downs]).toEqual([
          old.redirected,
          old.submitted,
          old.ranged.spawned,
          old.ranged.hitCount,
          old.ranged.rawHit,
          old.ranged.downs,
        ]);
        if (name === names[0]) expect(r.hash).toBe(old.resultHash);
        else expect(r.hash).not.toBe(old.resultHash);
        expect(replay.rules_version).toBe(RULES_VERSION);
        expect(replay.play_mode).toBe("debug");
        expect(replay.setup).toEqual(setup);
        expect(replaySession(replay)).toEqual({ result: r, replay });
        if (name === names[1]) {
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
