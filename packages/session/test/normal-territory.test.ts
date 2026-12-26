import { createRunBot } from "@g-iolite/bots";
import { EV_NEST_DESTROY, EV_SITE_STRIKE, validateSetup, type Setup } from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  Session,
  firstProfile,
  isCurrentNormalReplay,
  normalOriginFromProfile,
  readProfile,
  replaySession,
  resolveSetupPreset,
  runFromProfile,
  writeProfile,
} from "../src/index.js";

// Existing schema-2 ownership migrated by the normal save reader, not a debug setup.
const migrated = readProfile(
  JSON.stringify({
    schema_version: 2,
    stars: 37,
    opened: [
      "squads_2",
      "squads_3",
      "squads_4",
      "squad_limit_up_1",
      "start_loot_up_1",
      "squad_limit_up_2",
      "income_up_1",
      "job_archer",
      "job_mage",
      "job_priest",
    ],
    formation: {
      squad_jobs: ["warrior", "archer", "mage", "priest"],
      abilities: [],
      goddess_squads: [],
    },
  }),
);
if (!migrated.ok) throw new Error(JSON.stringify(migrated.errors));
const profile = migrated.value;
const setup = runFromProfile(profile).setup;
const origin = normalOriginFromProfile(profile);
const control = resolveSetupPreset("territory_site_strike_guild_normalized");

describe("ordinary territory rules (#593)", () => {
  it("starts from the first profile; keeps acquisition, debug, and legacy rules separate", () => {
    const first = new Session({
      seed: 1,
      playMode: "normal",
      normalOrigin: normalOriginFromProfile(firstProfile()),
    });
    expect(first.getSetup().territory_rules).toBe("normalized");
    expect(first.view().territory_lamps).toEqual([]);
    expect(first.view().site_strikes).toMatchObject({ guild_hits: 0, lamp_hits: 0 });
    expect(first.view().guild_damage?.apex_pressure_per_second).toBe(0);
    expect(readProfile(writeProfile(profile))).toEqual({ ok: true, value: profile });
    expect(profile.stars).toBe(37);
    expect(validateSetup(setup)).toEqual([]);
    expect(validateSetup({ ...setup, territory_rules: "unknown" } as unknown as Setup)).not.toEqual(
      [],
    );
    for (const extra of [
      { territory_lamp_trial: false },
      { territory_site_strike_trial: true },
      { territory_site_strike_guild_normalized: true },
      { nest_composition: true },
      { guild_attack_trial: true },
      { nest_reward_trial: true },
      { cancelled_wave_payout_trial: true },
      { front_renewal_trial: true },
      { ranged_standoff_trial: "early" as const },
    ]) {
      expect(validateSetup({ ...setup, ...extra })).not.toEqual([]);
      expect(
        () =>
          new Session({
            seed: 1,
            playMode: "normal",
            normalOrigin: origin,
            setup: { ...setup, ...extra },
          }),
      ).toThrow(/normal plan/);
    }
    const { territory_rules, ...legacy } = setup;
    expect(territory_rules).toBe("normalized");
    expect(
      () => new Session({ seed: 1, playMode: "normal", normalOrigin: origin, setup: legacy }),
    ).toThrow(/normal plan/);
    expect(
      () => new Session({ seed: 1, playMode: "normal", normalOrigin: origin, setup: control }),
    ).toThrow(/normal plan/);
    expect(isCurrentNormalReplay(first.replay())).toBe(true);
    expect(isCurrentNormalReplay({ ...first.replay(), setup: legacy })).toBe(false);
  });

  it.each([
    ["hold_roads", "5387359062050785550", 1, 2667, 1308, 5, "c0e58e368de9cfe0"],
    ["hold_roads", "5387359062050785550", 101, 2730, 1285, 4, "6008ab23eafd72ef"],
    ["skilled_human", "11008297452310979733", 1, 5288, 49218, 8, "c16b435b77c96846"],
    ["skilled_human", "11008297452310979733", 101, 4330, 5096, 5, "8fd33f883dcc766e"],
  ] as const)(
    "matches the named normalized battle for %s (bot seed %s) at run seed %i, with real normal provenance",
    (kind, botSeed, seed, tick, score, nests, hash) => {
      const { territory_rules, ...legacy } = setup;
      expect(territory_rules).toBe("normalized");
      expect(control).toEqual({
        ...legacy,
        territory_lamp_trial: true,
        territory_site_strike_trial: true,
        territory_site_strike_guild_normalized: true,
      });
      const s = new Session({ seed, playMode: "normal", normalOrigin: origin, setup });
      const d = new Session({ seed, playMode: "debug", setup: control });
      const bot = createRunBot(kind, setup, botSeed);
      bot.useTerrain?.(s.terrainView());
      let conquered = 0,
        lampHits = 0,
        guildHits = 0;
      while (!s.over()) {
        for (const cmd of bot.act(s.view())) {
          expect(s.enqueue(cmd, "agent")).toEqual(d.enqueue(cmd, "agent"));
        }
        const a = s.stepOnce(),
          b = d.stepOnce();
        expect(a.events).toEqual(b.events);
        for (const e of a.events) {
          if (e.kind === EV_NEST_DESTROY) conquered++;
          if (e.kind === EV_SITE_STRIKE && e.v2 > 0) lampHits++;
          if (e.kind === EV_SITE_STRIKE && e.v2 === 0) guildHits++;
        }
      }
      expect(d.over()).toBe(true);
      expect(s.view()).toEqual(d.view());
      expect(s.result()).toEqual({ ...d.result(), hash });
      expect(s.result()).toMatchObject({ end_tick: tick, score, nests_destroyed: nests, hash });
      expect(conquered).toBe(nests);
      expect(lampHits).toBeGreaterThan(0);
      expect(guildHits).toBeGreaterThan(0);
      expect(s.view().site_strikes?.extinguished).toBe(nests);
      for (const session of [s, d]) {
        expect(replaySession(session.replay())).toEqual({
          replay: session.replay(),
          result: session.result(),
        });
      }
    },
  );
});
