import { describe, expect, it } from "vitest";
import {
  CommandType,
  EV_ADV_HIT,
  defaultContent,
  firstStateSetup,
  lineageAbilityRows,
  newSim,
  runSim,
  createViewBuffer,
  validateSetup,
  type Setup,
  type Sim,
  type Vec,
} from "../src/index.js";
import type { AdvStats } from "../src/effects.js";
import { ENEMY_FAST, ENEMY_NORMAL } from "../src/params.js";

const all = defaultContent();
const jobs = all.jobs.map(({ name }) => name);
const abilities = all.abilities.map(({ name }) => name);
function prep(
  selected: readonly string[],
  opened: readonly string[],
  unlockedJobs: readonly string[] = selected,
  extra: Partial<Setup> = {},
): Setup {
  return {
    ...firstStateSetup(),
    territory_rules: "normalized",
    economy_rules: "none",
    ability_rules: "lineage_passive",
    unlocked: { jobs: unlockedJobs, abilities: opened },
    squad_jobs: selected,
    start: selected.map((job, i) => ({ squad: i + 1, job })),
    squad_limit: 1,
    abilities: lineageAbilityRows(unlockedJobs, opened),
    no_boss: true,
    tuning: {
      terrain_land_count: 0,
      spawn_per_window: 0,
      range_percent: 100,
      aggro_range: 100,
      adventurer_hp_percent: 100,
      adventurer_speed_percent: 100,
    },
    ...extra,
  };
}
interface Inner {
  advs: {
    pos: Vec;
    hp: number;
    maxHP: number;
    attack: number;
    stage: number;
    cooldown: number;
    healCD: number;
    arrived: boolean;
  }[];
  st: AdvStats[];
  nearRange: number;
  topAdvSpeed: number;
  addEnemy(kind: number, stage: number, pos: Vec): number;
  computeStats(): void;
  buildAliveCache(): void;
  targetFor(px: number, py: number, r: number, hx: number, hy: number, leash: number): number;
}
const inner = (sim: Sim) => sim as unknown as Inner;

describe("canonical lineage-passive foundation (#599)", () => {
  it("requires exact all-eligible rows, not equipment slots or another trial", () => {
    const setup = prep(["warrior", "knight", "archmage", "saint"], abilities, jobs);
    expect(validateSetup(setup)).toEqual([]);
    const rows = setup.abilities;
    const sparse = [...rows];
    delete sparse[0];
    for (const invalid of [
      rows.slice(1),
      [rows[0]!, ...rows.slice(0, -1)],
      [{ job: "warrior", ability: "fireball" }, ...rows.slice(1)],
      [{ job: "warrior", ability: "taunt" }, ...rows.slice(1)],
      [{ job: "unknown", ability: "brace" }, ...rows.slice(1)],
      [...rows].reverse(),
      sparse,
    ]) {
      expect(validateSetup({ ...setup, abilities: invalid })).toContain(
        "core: setup: ability_rules requires exact lineage-passive ability rows in content order",
      );
    }
    expect(
      validateSetup({
        ...setup,
        unlocked: { jobs, abilities: abilities.filter((a) => a !== "brace") },
      }),
    ).not.toEqual([]);
    for (const patch of [
      { ability_rules: false },
      { ability_rules: "other" },
      { economy_rules: undefined },
      { territory_rules: undefined },
      { ability_slots: {} },
      { ability_slots: { knight: 2 } },
      { ability_tp_trial: false },
      { ability_tp_trial: true },
      { territory_lamp_trial: true },
      { nest_composition: true },
    ]) {
      expect(validateSetup({ ...setup, ...patch } as Setup)).not.toEqual([]);
    }
    const sim = newSim({ seed: 1, setup });
    expect(sim.view()).toMatchObject({
      ability_rules: "lineage_passive",
      economy_rules: "none",
      loot: 0,
    });
    expect(sim.replay().setup).toEqual(setup);
    const buffer = createViewBuffer();
    expect(sim.viewInto(buffer).ability_rules).toBe("lineage_passive");
    expect(
      newSim({ seed: 1, setup: firstStateSetup() }).viewInto(buffer).ability_rules,
    ).toBeUndefined();
  });
  it("activates inherited abilities and MP effects without purchased equipment capacity", () => {
    const s = newSim({
      seed: 1,
      setup: prep(
        ["warrior", "knight", "paladin", "archmage"],
        ["brace", "taunt", "charge", "fireball", "burst", "quick_cast"],
        jobs,
        { ability_levels: { brace: 3, fireball: 3 } },
      ),
    });
    const c = inner(s);
    c.advs.forEach((a) => {
      a.arrived = true;
    });
    c.computeStats();
    expect(c.st.slice(0, 3).map((x) => x.takenPM)).toEqual([470, 470, 470]);
    expect(c.st.slice(0, 3).map((x) => x.tauntR)).toEqual([0, 300, 350]);
    expect(c.st[3]!.splashPct).toBe(70 + 51);
    expect(c.st[3]!.burstPct).toBe(30);
    expect(c.st[3]!.interval).toBe(10);
    expect(s.view().adventurers.map((a) => a.stage)).toEqual([1, 1, 1, 1]);
    expect(s.view().squads.every((q) => q.ability_upgrades === undefined)).toBe(true);
  });
  it("QuickCast decreases the stage-1 preview and real attack cooldown once; legacy and cap are intact", () => {
    const cast = (owned: readonly string[], passive = true, cap = 25) => {
      const setup = prep(["sorcerer"], owned, ["mage", "sorcerer"], {
        tuning: { ...prep(["sorcerer"], owned).tuning, quick_cast_cap: cap },
      });
      const used = passive ? setup : { ...setup, ability_rules: undefined };
      const hits: number[] = [];
      const sim = newSim({ seed: 1, setup: used }, (tick, kind) => {
        if (kind === EV_ADV_HIT) hits.push(tick);
      });
      const c = inner(sim),
        guild = sim.view().guild;
      c.addEnemy(ENEMY_NORMAL, 0, { x: guild.x + 100, y: guild.y });
      const preview = sim.view().adventurers[0]!.interval;
      sim.step();
      return {
        preview,
        actual: c.st[0]!.interval,
        cooldown: c.advs[0]!.cooldown,
        hits,
        stage: c.advs[0]!.stage,
      };
    };
    expect(cast([])).toEqual({ preview: 11, actual: 11, cooldown: 11, hits: [0], stage: 1 });
    expect(cast(["quick_cast"])).toEqual({
      preview: 10,
      actual: 10,
      cooldown: 10,
      hits: [0],
      stage: 1,
    });
    expect(cast(["quick_cast"], false)).toEqual(cast([]));
    expect(cast(["quick_cast"], true, 0)).toEqual(cast([]));
  });
  it("priest-line healing adds real HP at stage 1, MP growth contributes and legacy max remains", () => {
    const heal = (owned: readonly string[], mp = 0, passive = true) => {
      const setup = prep(
        ["bishop", "warrior"],
        owned,
        ["bishop", "priest", "warrior"],
        mp ? { ability_levels: { heal: mp } } : {},
      );
      const used = passive ? setup : { ...setup, ability_rules: undefined };
      const sim = newSim({ seed: 1, setup: used }),
        c = inner(sim);
      const patient = c.advs[1]!;
      patient.hp -= 300;
      const before = patient.hp;
      sim.step();
      return { effective: patient.hp - before, pct: c.st[0]!.healPct, radius: c.st[0]!.healR };
    };
    expect(heal([])).toEqual({ effective: 65, pct: 130, radius: 180 });
    expect(heal(["heal"])).toEqual({ effective: 85, pct: 170, radius: 180 });
    expect(heal(["heal"], 3)).toEqual({ effective: 88, pct: 176, radius: 180 });
    expect(heal(["heal"], 3, false)).toEqual(heal([]));
  });
  it("warrior-line taunt extends innate radius, changes actual target and bounds future proximity", () => {
    const target = (owned: readonly string[], mp = 0, passive = true) => {
      const setup = prep(
        ["paladin", "warrior"],
        owned,
        ["warrior", "knight", "paladin"],
        mp ? { ability_levels: { taunt: mp } } : {},
      );
      const used = passive
        ? setup
        : { ...setup, ability_rules: undefined, abilities: [{ job: "paladin", ability: "taunt" }] };
      const sim = newSim({ seed: 1, setup: used }),
        c = inner(sim),
        g = sim.view().guild;
      c.advs[0]!.pos = { ...g };
      c.advs[1]!.pos = { x: g.x + 300, y: g.y };
      c.computeStats();
      c.buildAliveCache();
      return {
        picked: c.targetFor(g.x + 250, g.y, 100, g.x + 250, g.y, 0),
        radius: c.st[0]!.tauntR,
        bound: c.nearRange,
      };
    };
    expect(target([])).toEqual({ picked: 1, radius: 200, bound: 300 });
    expect(target(["taunt"])).toEqual({ picked: 0, radius: 350, bound: 350 });
    expect(target(["taunt"], 3)).toEqual({ picked: 0, radius: 372, bound: 372 });
    expect(target(["taunt"], 3, false)).toEqual(target([]));
  });
  it("uses only reachable jobs and applicable initial MP effects for enemy stride", () => {
    const base = prep(["warrior"], ["brace"], ["warrior", "paladin", "bowmaster"], {
      no_boss: false,
      tuning: { ...firstStateSetup().tuning, aggro_range: 100, range_percent: 100 },
    });
    const opened = ["brace", "charge", "taunt", "high_ground"];
    const irrelevant: Setup = {
      ...base,
      unlocked: { ...base.unlocked, abilities: opened },
      abilities: lineageAbilityRows(base.unlocked.jobs, opened),
      ability_levels: { charge: 3, taunt: 3, high_ground: 3 },
    };
    const a = newSim({ seed: 1, setup: base }),
      b = newSim({ seed: 1, setup: irrelevant });
    expect([inner(a).nearRange, inner(a).topAdvSpeed]).toEqual([
      inner(b).nearRange,
      inner(b).topAdvSpeed,
    ]);
    for (let tick = 0; tick < 300 && !a.over(); tick++) {
      a.step();
      b.step();
      expect(a.view()).toEqual(b.view());
    }
    expect(a.result()).toEqual({ ...b.result(), hash: a.result().hash });
    expect(a.result().hash).not.toBe(b.result().hash);
  });
  it("retains no-TP movement, an actual technique, and canonical fixed replay identity", () => {
    const setup = prep(["ranger"], ["snipe", "pin"], ["archer", "ranger"], {
      ultimate_jobs: ["ranger"],
      ability_levels: { snipe: 2 },
    });
    const sim = newSim({ seed: 1, setup });
    sim.step([{ tick: 0, type: CommandType.Move, squad: 1, point: sim.view().guild }]);
    let moved = false;
    while (!sim.over()) {
      const view = sim.view();
      if (!moved && view.tick >= 600) {
        const nest = view.nests.find((n) => n.open);
        if (nest !== undefined) {
          moved = true;
          sim.step([{ tick: view.tick, type: CommandType.Move, squad: 1, point: nest.pos }]);
          continue;
        }
      }
      if (view.squads[0]!.ultimate?.ready) {
        sim.step([{ tick: view.tick, type: CommandType.Ultimate, squad: 1 }]);
      } else sim.step();
    }
    const replay = sim.replay(),
      result = sim.result();
    expect(result).toMatchObject({
      ability_rules: "lineage_passive",
      economy_rules: "none",
      loot: 0,
      score: 20,
      end_tick: 9000,
      hash: "624e886a8cc1ce57",
    });
    expect(result.record.ultimates).toEqual([
      { tick: 633, squad: 1, job: "ranger", target_count: 1, effective_total: 600 },
    ]);
    expect(result.record.loot_spent.every((x) => x.count === 0)).toBe(true);
    expect(replay.setup).toEqual(setup);
    expect(runSim({ seed: replay.seed, setup: replay.setup }, replay.commands)).toEqual(result);
  });
});

describe("ordinary effective ability growth (#604)", () => {
  it("QuickCast paid levels reach four real cooldowns, not four labels", () => {
    const actual = [0, 1, 2, 3].map((level) => {
      const setup = prep(["sorcerer"], ["quick_cast"], ["mage", "sorcerer"], {
        ability_levels: { quick_cast: level },
        tuning: { ...prep(["sorcerer"], []).tuning, quick_cast_cap: 30 },
      });
      const hits: number[] = [];
      const sim = newSim({ seed: 1, setup }, (tick, kind) => {
        if (kind === EV_ADV_HIT) hits.push(tick);
      });
      const c = inner(sim),
        guild = sim.view().guild;
      c.addEnemy(ENEMY_NORMAL, 0, { x: guild.x + 100, y: guild.y });
      const preview = sim.view().adventurers[0]!.interval;
      sim.step();
      expect(hits).toEqual([0]);
      expect(c.st[0]!.interval).toBe(preview);
      expect(c.advs[0]!.cooldown).toBe(preview);
      return preview;
    });
    expect(actual).toEqual([10, 9, 8, 7]);
  });

  it("Pin paid levels slow a struck fast enemy by distinct actual movement distances", () => {
    const movement = [0, 1, 2, 3].map((level) => {
      const setup = prep(["ranger"], ["pin"], ["archer", "ranger"], {
        ability_levels: { pin: level },
      });
      const sim = newSim({ seed: 1, setup }),
        guild = sim.view().guild;
      inner(sim).addEnemy(ENEMY_FAST, 0, { x: guild.x + 150, y: guild.y });
      sim.step();
      const before = sim.view().enemies[0]!.pos;
      sim.step();
      const after = sim.view().enemies[0]!.pos;
      expect(after.y).toBe(before.y);
      return before.x - after.x;
    });
    expect(movement).toEqual([9, 8, 7, 6]);
  });

  it("Retreat improves the real Saint run movement at every paid level", () => {
    const movement = [0, 1, 2, 3].map((level) => {
      const setup = prep(["saint"], ["retreat"], ["priest", "bishop", "saint"], {
        ability_levels: { retreat: level },
        tuning: { ...prep(["saint"], []).tuning, adventurer_speed_percent: 200 },
      });
      const sim = newSim({ seed: 1, setup }),
        before = sim.view().adventurers[0]!.pos;
      sim.step([
        { tick: 0, type: CommandType.Run, squad: 1, point: { x: before.x + 500, y: before.y } },
      ]);
      const after = sim.view().adventurers[0]!.pos;
      expect(after.y).toBe(before.y);
      return after.x - before.x;
    });
    expect(movement).toEqual([39, 40, 41, 42]);
  });

  it("new normal technique levels increase actual cast damage before target saturation", () => {
    const actual = [3, 4, 5, 6].map((level) => {
      const setup = prep(["ranger"], [], ["archer", "ranger"], {
        ultimate_jobs: ["ranger"],
        ultimate_levels: { ranger: level },
      });
      const sim = newSim({ seed: 1, setup }),
        guild = sim.view().guild;
      const c = sim as unknown as Inner & {
        tickNum: number;
        enemies: { hp: number; maxHP: number }[];
      };
      c.tickNum = 600;
      const index = c.addEnemy(ENEMY_NORMAL, 0, { x: guild.x + 100, y: guild.y });
      c.enemies[index]!.hp = c.enemies[index]!.maxHP = 100000;
      const offer = sim.view().squads[0]!.ultimate!;
      expect(offer.ready).toBe(true);
      sim.step([{ tick: 600, type: CommandType.Ultimate, squad: 1 }]);
      const hit = sim.result().record.ultimates?.[0];
      expect(hit?.effective_total).toBe(offer.effective_total);
      return hit?.effective_total;
    });
    expect(actual).toEqual([780, 840, 900, 960]);
  });
});
