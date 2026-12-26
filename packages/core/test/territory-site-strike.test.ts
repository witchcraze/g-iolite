import { describe, expect, it } from "vitest";
import {
  defaultSetup,
  newSim,
  validateSetup,
  createViewBuffer,
  EV_SITE_STRIKE,
  Rng,
  type Setup,
  type Vec,
  type ApexRecord,
} from "../src/index.js";
import { ENEMY_FORTRESS } from "../src/params.js";
import { STREAM_SITE_STRIKE } from "../src/num.js";
import { seedToU64 } from "../src/u64.js";
import type { TerritoryLamp } from "../src/territory.js";

const base: Setup = {
  ...defaultSetup(),
  territory_lamp_trial: true,
  no_boss: true,
  tuning: {
    terrain_land_count: 0,
    spawn_per_window: 0,
    apex_drain_per_second: 4,
    apex_overflow: 3,
  },
};
const setup: Setup = { ...base, territory_site_strike_trial: true };
type Enemy = { id: number; hp: number; cooldown: number; tier: number; apexRec: number; pos: Vec };
type Internal = {
  tickNum: number;
  guildHP: number;
  territoryLamps: TerritoryLamp[];
  apexStanding: number;
  enemies: Enemy[];
  rec: { apexes: ApexRecord[] };
  rngSpawn: Rng;
  addEnemy(kind: number, stage: number, pos: Vec): number;
  siteStrike(): void;
  apexPressure(): void;
};
function fixture(s = setup, seed = 1) {
  const hits: number[][] = [];
  const sim = newSim({ seed, setup: s }, (...ev) => {
    if (ev[1] === EV_SITE_STRIKE) hits.push(ev);
  });
  const c = sim as unknown as Internal,
    g = sim.view().guild;
  const add = (appears: number) => {
    const e = c.enemies[c.addEnemy(ENEMY_FORTRESS, 0, { x: g.x + 5000, y: g.y + 100 })]!;
    e.tier = 1;
    e.apexRec = c.rec.apexes.length;
    c.rec.apexes.push({
      tier: 1,
      kind: "fortress",
      forecast_tick: appears,
      appear_tick: appears,
      kill_tick: -1,
    });
    c.apexStanding++;
    return e;
  };
  const lamp = (id: number, hp = 400, activeAt = 0) => {
    const l = { id, pos: { ...g }, hp, maxHP: 400, activeAt };
    c.territoryLamps.push(l);
    return l;
  };
  return { sim, c, hits, add, lamp };
}
describe("Hikui single site strike trial (#583)", () => {
  it("is strictly opt-in and requires the territory candidate", () => {
    expect(validateSetup({ ...setup, territory_lamp_trial: false })).toContain(
      "core: setup: territory_site_strike_trial requires territory_lamp_trial",
    );
    expect(
      validateSetup({ ...setup, territory_site_strike_trial: "true" as unknown as boolean }),
    ).toContain("core: setup: territory_site_strike_trial must be true or false");
    expect(validateSetup({ ...setup, guild_attack_trial: true })).toContain(
      "core: setup: territory_lamp_trial is a separate playtest",
    );
    const a = newSim({ seed: 1, setup: base });
    const b = newSim({ seed: 1, setup: { ...base, territory_site_strike_trial: false } });
    expect(a.view()).toEqual(b.view());
    expect(a.stateHashHex()).toBe(b.stateHashHex());
  });
  it("actual tick path waits one second, no global drain, no lamp means guild only, independent ordinary CD", () => {
    const f = fixture();
    const e = f.add(0);
    e.cooldown = 100;
    const hp = f.sim.view().guild_durability;
    for (let i = 0; i < 10; i++) f.sim.step();
    expect(f.sim.view().guild_durability).toBe(hp);
    f.sim.step();
    expect(f.hits).toEqual([[10, EV_SITE_STRIKE, e.id, 0, 16]]);
    expect(f.sim.view().guild_durability).toBe(hp - 16);
    expect(e.cooldown).toBe(89);
    expect(f.sim.view().guild_damage).toMatchObject({ apex_pressure_per_second: 0, apex_loss: 16 });
    expect(f.sim.view().site_strikes).toEqual({
      guild_hits: 1,
      lamp_hits: 0,
      lamp_loss: 0,
      extinguished: 0,
      last_hit_tick: 10,
    });
    const b = createViewBuffer();
    expect(f.sim.viewInto(b).site_strikes).toEqual(f.sim.view().site_strikes);
    expect(newSim({ seed: 1, setup: base }).viewInto(b).site_strikes).toBeUndefined();
    expect(newSim({ seed: 1, setup: base }).view().site_strikes).toBeUndefined();
  });
  it("canonical target order, own RNG frequency, zero HP and future lamps excluded; attacks only the selected site", () => {
    const f = fixture(setup, 101),
      e = f.add(0);
    const second = f.lamp(9),
      first = f.lamp(2),
      gone = f.lamp(1, 0),
      future = f.lamp(3, 400, 10000);
    const rng = new Rng(seedToU64(101), STREAM_SITE_STRIKE);
    const guild = f.c.guildHP;
    let guildHits = 0,
      lampHits = 0;
    for (let t = 10; t <= 200; t += 10) {
      const lamps = [first, second].filter((l) => l.hp > 0);
      const selected =
        lamps.length > 0 && rng.intn(4) !== 0 ? lamps[rng.intn(lamps.length)]! : undefined;
      const old = selected?.hp ?? f.c.guildHP;
      f.c.tickNum = t;
      f.c.siteStrike();
      expect(f.hits.at(-1)).toEqual([
        t,
        EV_SITE_STRIKE,
        e.id,
        selected?.id ?? 0,
        Math.min(old, 16),
      ]);
      if (selected) {
        lampHits++;
        expect(selected.hp).toBe(old - Math.min(old, 16));
      } else {
        guildHits++;
        expect(f.c.guildHP).toBe(old - 16);
      }
    }
    expect(lampHits).toBeGreaterThan(guildHits);
    expect(f.c.guildHP).toBe(guild - 16 * guildHits);
    expect(future.hp).toBe(400);
    expect(gone.hp).toBe(0);
    expect(f.sim.view().territory_lamps?.find((l) => l.id === 2)?.radius).toBe(first.hp * 4);
    // Unrelated spawn stream has not consumed a draw.
    const untouched = fixture(setup, 101);
    expect(f.c.rngSpawn.intn(10000)).toBe(untouched.c.rngSpawn.intn(10000));
  });
  it("same-tick attackers update live sites sequentially, overflow strength, no overkill or resurrection", () => {
    const f = fixture(setup, 101);
    const a = f.add(0),
      b = f.add(0),
      c = f.add(0);
    const l = f.lamp(15, 1),
      before = f.c.guildHP;
    f.c.tickNum = 10;
    f.c.siteStrike();
    expect(f.hits.map((ev) => ev[2])).toEqual([a.id, b.id, c.id]);
    expect(f.hits.filter((ev) => ev[3] === 15)).toHaveLength(1);
    expect(f.hits.find((ev) => ev[3] === 15)?.[4]).toBe(1);
    expect(f.c.guildHP).toBe(before - 2 * 48);
    expect(l.hp).toBe(0);
    expect(f.sim.view().territory_lamps?.[0]?.radius).toBe(0);
    expect(f.sim.view().site_strikes).toMatchObject({
      lamp_hits: 1,
      lamp_loss: 1,
      extinguished: 1,
      guild_hits: 2,
    });
    // Killed attackers, even if injected before stable removal, cannot fire.
    a.hp = b.hp = c.hp = 0;
    f.c.tickNum = 20;
    f.c.siteStrike();
    expect(f.hits).toHaveLength(3);
    expect(l.hp).toBe(0);
  });
});

describe("guild-only site strike normalization (#590)", () => {
  const normalized = { ...setup, territory_site_strike_guild_normalized: true };
  it("only the true flag changes the candidate identity; requires both trial prerequisites", () => {
    expect(
      validateSetup({
        ...setup,
        territory_site_strike_trial: false,
        territory_site_strike_guild_normalized: true,
      }),
    ).toContain(
      "core: setup: territory_site_strike_guild_normalized requires territory_site_strike_trial",
    );
    expect(validateSetup({ ...normalized, territory_lamp_trial: false })).toContain(
      "core: setup: territory_site_strike_trial requires territory_lamp_trial",
    );
    expect(
      validateSetup({
        ...normalized,
        territory_site_strike_guild_normalized: "true" as unknown as boolean,
      }),
    ).toContain("core: setup: territory_site_strike_guild_normalized must be true or false");
    expect(validateSetup({ ...normalized, nest_composition: true })).toContain(
      "core: setup: territory_lamp_trial is a separate playtest",
    );
    const a = fixture(setup),
      b = fixture({ ...setup, territory_site_strike_guild_normalized: false }),
      c = fixture(normalized);
    expect(a.sim.stateHashHex()).toBe(b.sim.stateHashHex());
    expect(a.sim.stateHashHex()).not.toBe(c.sim.stateHashHex());
    expect(a.sim.view()).toEqual(b.sim.view());
  });
  it("real tick boundary normalizes only guild hit with no active lamp; keeps ordinary cooldown and global drain absent", () => {
    const f = fixture(normalized, 1),
      e = f.add(0);
    e.cooldown = 100;
    const hp = f.c.guildHP;
    for (let i = 0; i < 10; i++) f.sim.step();
    expect(f.c.guildHP).toBe(hp);
    f.sim.step();
    expect(f.hits).toEqual([[10, EV_SITE_STRIKE, e.id, 0, 4]]);
    expect(e.cooldown).toBe(89);
    expect(f.sim.view().guild_damage).toMatchObject({ apex_pressure_per_second: 0, apex_loss: 4 });
  });
  it("same RNG/site order and lamp damage; only guild hit strength is one quarter even with active lamps", () => {
    const a = fixture(setup, 101),
      b = fixture(normalized, 101);
    for (const f of [a, b]) {
      f.add(0);
      f.lamp(9);
      f.lamp(2);
      f.lamp(1, 0);
      f.lamp(3, 400, 10000);
      for (let t = 10; t <= 200; t += 10) {
        f.c.tickNum = t;
        f.c.siteStrike();
      }
    }
    expect(b.hits).toEqual(
      a.hits.map(([t, k, e, site, damage]) => [t, k, e, site, site === 0 ? damage! / 4 : damage]),
    );
    expect(a.hits.some((e) => e[3] === 0)).toBe(true);
    expect(a.hits.some((e) => e[3] !== 0)).toBe(true);
    expect(b.sim.view().territory_lamps).toEqual(a.sim.view().territory_lamps);
    expect(b.c.rngSpawn.intn(10000)).toBe(a.c.rngSpawn.intn(10000));
  });
  it("overcrowded same-tick extinction still takes full lamp damage and next hit uses the normalized guild value, lethal clamp exact", () => {
    const f = fixture(normalized, 101);
    const enemies = [f.add(0), f.add(0), f.add(0)];
    const l = f.lamp(15, 1),
      hp = f.c.guildHP;
    f.c.tickNum = 10;
    f.c.siteStrike();
    expect(f.hits.map((e) => e[2])).toEqual(enemies.map((e) => e.id));
    expect(f.hits.filter((e) => e[3] === 15)).toHaveLength(1);
    expect(f.hits.find((e) => e[3] === 15)?.[4]).toBe(1);
    expect(f.c.guildHP).toBe(hp - 24);
    expect(l.hp).toBe(0);
    for (const e of enemies) e.hp = 0;
    f.c.tickNum = 20;
    f.c.siteStrike();
    expect(f.hits).toHaveLength(3);
    const last = fixture(normalized, 1),
      e = last.add(0);
    last.c.guildHP = 3;
    last.c.tickNum = 10;
    last.c.siteStrike();
    expect(last.c.guildHP).toBe(0);
    expect(last.hits).toEqual([[10, EV_SITE_STRIKE, e.id, 0, 3]]);
  });
});
