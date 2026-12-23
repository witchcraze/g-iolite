import { describe, expect, it } from "vitest";
import { CommandType, defaultSetup, newSim, type Command, type Setup } from "../src/index.js";
import { cellOf } from "../src/terrain.js";

// Far enemies keep their step for up to 2 seconds (prototype-spec §5.1.2, #200).

interface Walker {
  readonly id: number;
  readonly pos: { readonly x: number; readonly y: number };
  readonly stride: number;
}

interface Insides {
  readonly enemies: readonly Walker[];
  readonly nearRange: number;
  readonly terrain: { readonly cells: ArrayLike<number> };
}

/** One adventurer in each squad, all of them running back and forth across the map. */
const RUNNERS: Setup = {
  ...defaultSetup(),
  start: [1, 2, 3, 4].map((squad) => ({ squad, job: defaultSetup().squad_jobs[squad - 1]! })),
};

function runnerCommands(tick: number, g: { x: number; y: number }): Command[] {
  if (tick % 400 !== 0) return [];
  const flip = (tick / 400) % 2 === 0 ? 1 : -1;
  return [1, 2, 3, 4].map((squad) => ({
    tick,
    type: CommandType.Run,
    squad,
    point: {
      x: g.x + flip * (squad < 3 ? 3500 : -3500),
      y: g.y + flip * (squad % 2 === 0 ? 3500 : -3500),
    },
  }));
}

describe("coarse walk of far enemies (#200)", () => {
  it("looks again before an adventurer or the guild can come into reach", () => {
    let coarse = 0;
    let all = 0;
    for (let seed = 1; seed <= 4; seed++) {
      const sim = newSim({ seed, setup: RUNNERS });
      const inside = sim as unknown as Insides;
      const g = sim.view().guild;
      for (let k = 0; k < 4000 && !sim.over(); k++) {
        sim.step(runnerCommands(k, g));
        const v = sim.view();
        const others = [g, ...v.adventurers.filter((a) => !a.downed).map((a) => a.pos)];
        for (const e of inside.enemies) {
          all++;
          if (e.stride === 0) continue;
          coarse++;
          for (const p of others) {
            const d2 = (p.x - e.pos.x) ** 2 + (p.y - e.pos.y) ** 2;
            if (d2 <= inside.nearRange ** 2) {
              expect.fail(`seed ${seed} tick ${k}: enemy ${e.id} on a stride is within reach`);
            }
          }
        }
      }
    }
    // Most enemies on the map are far walkers, which is what makes this worth it.
    expect(coarse * 2).toBeGreaterThan(all);
  });

  it("looks again at once when an adventurer gets up where it fell", () => {
    let raised = 0;
    for (let seed = 1; seed <= 10; seed++) {
      // The guild holds, so the runs last until someone has fallen.
      const tuning = { start_loot: 1_000_000, guild_durability: 1_000_000 };
      const setup: Setup = { ...RUNNERS, tuning };
      const sim = newSim({ seed, setup });
      const inside = sim as unknown as Insides;
      const g = sim.view().guild;
      const reached = (p: { x: number; y: number }): boolean =>
        inside.enemies.some(
          (e) =>
            e.stride > 0 && (p.x - e.pos.x) ** 2 + (p.y - e.pos.y) ** 2 <= inside.nearRange ** 2,
        );
      for (let k = 0; k < 4000 && !sim.over(); k++) {
        const cmds = runnerCommands(k, g);
        // Buy the revival only when a far walker is passing the fallen one.
        const fallen = sim.view().adventurers.find((a) => a.downed && reached(a.pos));
        if (fallen !== undefined) {
          raised++;
          cmds.push({ tick: k, type: CommandType.Buy, squad: fallen.squad, node: "revive" });
        }
        sim.step(cmds);
        for (const a of sim.view().adventurers) {
          if (!a.downed && reached(a.pos)) {
            expect.fail(`seed ${seed} tick ${k}: an enemy walks past adventurer ${a.id}`);
          }
        }
      }
    }
    expect(raised).toBeGreaterThan(0);
  });

  it("moves a far enemy every tick, by the same step", () => {
    const sim = newSim({ seed: 3, setup: defaultSetup() });
    const inside = sim as unknown as Insides;
    let checked = 0;
    for (let k = 0; k < 1500 && !sim.over(); k++) {
      const before = new Map(
        inside.enemies.filter((e) => e.stride > 0).map((e) => [e.id, { ...e.pos }]),
      );
      sim.step([]);
      for (const e of inside.enemies) {
        const b = before.get(e.id);
        if (b === undefined || e.stride === 0) continue;
        checked++;
        // No jumps: at most a normal enemy's speed on each axis (§5.1.4).
        expect(Math.abs(e.pos.x - b.x)).toBeLessThanOrEqual(10);
        expect(Math.abs(e.pos.y - b.y)).toBeLessThanOrEqual(10);
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it("stays on its kind of ground while it keeps its step", () => {
    let checked = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const sim = newSim({ seed, setup: defaultSetup() });
      const inside = sim as unknown as Insides;
      const ground = (p: { x: number; y: number }): number =>
        inside.terrain.cells[cellOf(p.x, p.y)]!;
      for (let k = 0; k < 3000 && !sim.over(); k++) {
        const before = new Map(
          inside.enemies.filter((e) => e.stride > 0).map((e) => [e.id, ground(e.pos)]),
        );
        sim.step([]);
        for (const e of inside.enemies) {
          const g = before.get(e.id);
          if (g === undefined) continue;
          checked++;
          if (ground(e.pos) !== g) {
            expect.fail(`seed ${seed} tick ${k}: enemy ${e.id} changed ground on a stride`);
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it("does not depend on the abilities a setup picks, only on what they do (#223)", () => {
    // Without orders the warrior stands at the guild all run, so charge does nothing.
    const base: Setup = {
      unlocked: { jobs: ["warrior"], abilities: ["charge"] },
      squad_jobs: ["warrior"],
      squad_limit: 1,
      start: [{ squad: 1, job: "warrior" }],
      abilities: [],
    };
    // Everywhere every enemy has been: the least difference in the walk shows.
    const run = (setup: Setup): readonly number[] => {
      const sim = newSim({ seed: 5, setup });
      const out: number[] = [];
      while (!sim.over()) {
        sim.step([]);
        for (const e of sim.view().enemies) out.push(e.pos.x, e.pos.y);
      }
      return out;
    };
    expect(run({ ...base, abilities: [{ job: "warrior", ability: "charge" }] })).toEqual(run(base));
  });
});
