import { describe, expect, it } from "vitest";
import { EV_ADV_HIT, EV_ADV_HIT_NEST, newSim, type Setup, type Vec } from "../src/index.js";
import { tables } from "../src/params.js";

interface FixtureCore {
  addEnemy(kind: number, stage: number, pos: Vec): number;
  enemies: { id: number; hp: number; slowPct: number; nextEscort: number }[];
  nests: { pos: Vec; hp: number }[];
}

// The actual validated setup, content, combat and event/data path. Position one
// fixed target nearby to make the hit independent of terrain and spawn RNG.
function fixture(ability: string | null, target: string, distance = 120) {
  const setup: Setup = {
    unlocked: { jobs: ["archer"], abilities: ["snipe", "pin", "high_ground"] },
    squad_jobs: ["archer"],
    start: [{ squad: 1, job: "archer" }],
    abilities: ability === null ? [] : [{ job: "archer", ability }],
    no_boss: true,
    tuning: { spawn_per_window: 0 },
  };
  const hits: number[] = [];
  const hitTargets: number[] = [];
  const sim = newSim({ seed: 1, setup }, (_tick, kind, _a, _target, damage) => {
    if (kind === EV_ADV_HIT_NEST || kind === EV_ADV_HIT) {
      hits.push(damage);
      hitTargets.push(_target);
    }
  });
  const core = sim as unknown as FixtureCore;
  const g = sim.view().guild;
  const pos = { x: g.x + distance, y: g.y };
  if (target === "nest") {
    const nest = core.nests[0]!;
    nest.pos = pos;
    const hp = nest.hp;
    sim.step();
    return { hits, damage: hp - nest.hp, hash: sim.stateHashHex(), slow: 0 };
  }
  const index = tables.enemies.findIndex((e) => e.name === target);
  const row = core.addEnemy(index, 0, pos);
  const enemy = core.enemies[row]!;
  const hp = enemy.hp;
  // Keep the one-target fixture isolated from the first-tick escort spawn.
  enemy.nextEscort = 1;
  sim.step();
  expect(hitTargets.every((id) => id === enemy.id)).toBe(true);
  return { hits, damage: hp - enemy.hp, hash: sim.stateHashHex(), slow: enemy.slowPct };
}

describe("Snipe against every Hikui type (#205)", () => {
  it.each(["nest", "fortress", "heavy", "boss"])("doubles damage against %s", (target) => {
    const plain = fixture(null, target);
    const snipe = fixture("snipe", target);
    expect(plain.hits).toEqual([75]);
    expect(plain.damage).toBe(75);
    expect(snipe.hits).toEqual([150]);
    expect(snipe.damage).toBe(150);
    expect(fixture("snipe", target)).toEqual(snipe);
  });

  it.each(["normal", "strong", "fast", "ranged"])("does not boost %s", (target) => {
    const plain = fixture(null, target);
    const snipe = fixture("snipe", target);
    expect(plain.hits).toEqual([75]);
    expect(snipe.hits).toEqual(plain.hits);
    expect(snipe.damage).toBe(plain.damage);
  });

  it("leaves real situations where Pin or High Ground is better", () => {
    // Pin stops an ordinary moving enemy from reaching the outpost as quickly.
    expect(fixture("pin", "fast").slow).toBe(50);
    expect(fixture("snipe", "fast").slow).toBe(0);
    // At the outpost, only High Ground reaches the target 200 units away.
    expect(fixture("high_ground", "fortress", 200).hits).toEqual([75]);
    expect(fixture("snipe", "fortress", 200).hits).toEqual([]);
    // On an in-range elite, Snipe is the strongest of these three.
    expect(fixture("pin", "boss").damage).toBe(75);
    expect(fixture("high_ground", "boss").damage).toBe(75);
    expect(fixture("snipe", "boss").damage).toBe(150);
  });
});
