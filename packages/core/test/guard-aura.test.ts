import { describe, expect, it } from "vitest";
import {
  Condition,
  EffectKind,
  Tag,
  newSim,
  type Ability,
  type Job,
  type Setup,
} from "../src/index.js";
import { tables } from "../src/params.js";

const JOBS = ["saint", "warrior", "mage", "priest"] as const;

interface CoreStats {
  advs: { pos: { x: number; y: number }; downed: boolean; arrived: boolean }[];
  advMoved: boolean[];
  takenPM: number[];
  st: { healPct: number; healR: number; takenPM: number }[];
  computeStats(onlyMoved?: boolean): void;
}

// Use the real catalog, validated Setup, and the same combat stats calculation
// that supplies attack()'s incoming damage multiplier. Fix positions inside
// the test so movement, enemy spawning, and random terrain cannot hide a bug.
function fixture(blessing: boolean, priestBlessing = false, brace = false, rangePercent = 100) {
  const abilities: Setup["abilities"] = [
    ...(blessing ? [{ job: "saint", ability: "blessing" }] : []),
    ...(priestBlessing ? [{ job: "priest", ability: "blessing" }] : []),
    ...(brace ? [{ job: "warrior", ability: "brace" }] : []),
  ];
  const setup: Setup = {
    unlocked: { jobs: [...JOBS], abilities: ["blessing", "brace"] },
    squad_jobs: [...JOBS],
    start: JOBS.map((job, i) => ({ job, squad: i + 1 })),
    abilities,
    squad_limit: 1,
    tuning: { range_percent: rangePercent },
  };
  const s = newSim({ seed: 1, setup });
  const g = s.view().guild;
  const core = s as unknown as CoreStats;
  const place = (i: number, x: number) => {
    core.advs[i]!.pos = { x: g.x + x, y: g.y };
  };
  place(0, 0);
  place(3, 500);
  return { core, place };
}

describe("GuardAura recipient-specific maximum (#420)", () => {
  it("keeps the saint's own broad protection with no blessing", () => {
    const { core, place } = fixture(false);
    place(1, 160);
    place(2, 100);
    core.computeStats();
    expect(core.takenPM).toEqual([1000, 850, 850, 1000]);
    expect(core.st[0]!.healPct).toBe(160);
    expect(core.st[0]!.healR).toBe(210);
  });

  it.each([
    [100, 800, 850],
    [150, 800, 850],
    [151, 850, 850],
    [160, 850, 850],
    [180, 850, 850],
    [181, 1000, 1000],
  ])("applies only valid effects at distance %i with blessing", (distance, warrior, mage) => {
    const { core, place } = fixture(true);
    place(1, distance);
    place(2, distance);
    core.computeStats();
    expect(core.takenPM).toEqual([1000, warrior, mage, 1000]);
    expect(core.st[0]!.healPct).toBe(160);
    expect(core.st[0]!.healR).toBe(210);
  });

  it("takes the maximum across living sources, not a sum, and excludes the source itself", () => {
    const { core, place } = fixture(true, true);
    place(1, 160);
    place(2, 100);
    place(3, 120);
    core.computeStats();
    // Warrior: 15% from saint, 20% from priest. Mage/priest: 15% from saint.
    expect(core.takenPM).toEqual([1000, 800, 850, 850]);
    core.advs[3]!.downed = true;
    core.computeStats();
    expect(core.takenPM.slice(0, 3)).toEqual([1000, 850, 850]);
    core.advs[0]!.downed = true;
    core.computeStats();
    expect(core.takenPM.slice(1, 3)).toEqual([1000, 1000]);
  });

  it("preserves a receiver's own damage reduction and other effects", () => {
    const { core, place } = fixture(true, false, true);
    place(0, 100);
    place(1, 0);
    place(2, 0);
    core.advs[1]!.arrived = true;
    core.computeStats();
    expect(core.st[1]!.takenPM).toBe(500);
    expect(core.takenPM).toEqual([1000, 400, 850, 1000]);
  });

  it.each([15, 20])(
    "keeps a later, broader candidate (%i%%) behind a stronger/equal primary",
    (amount) => {
      // Test the reverse content order and ties: neither can discard a candidate
      // solely by amount. These test-only data do not add a job or ability.
      const jobs = tables.jobs as Job[];
      const abilities = tables.abilities as Ability[];
      const ji = jobs.findIndex((j) => j.name === "saint");
      const ai = abilities.findIndex((a) => a.name === "blessing");
      const job = jobs[ji]!;
      const ability = abilities[ai]!;
      jobs[ji] = {
        ...job,
        effects: job.effects.map((e) =>
          e.kind === EffectKind.GuardAura ? { ...e, tag: Tag.Warrior, amount: 20, radius: 150 } : e,
        ),
      };
      abilities[ai] = {
        ...ability,
        effects: ability.effects.map((e) => ({
          ...e,
          tag: Tag.Warrior | Tag.Mage,
          amount,
          radius: 180,
        })),
      };
      try {
        const { core, place } = fixture(true);
        place(1, 100);
        place(2, 160);
        core.computeStats();
        expect(core.takenPM).toEqual([1000, 800, 1000 - amount * 10, 1000]);
      } finally {
        jobs[ji] = job;
        abilities[ai] = ability;
      }
    },
  );

  it("does not reuse an inactive effect from the stats buffer after a condition changes", () => {
    // Test-only conditional version of the existing ability; all production
    // auras currently have Always. Restore the catalog on assertion failure.
    const abilities = tables.abilities as Ability[];
    const idx = abilities.findIndex((a) => a.name === "blessing");
    const old = abilities[idx]!;
    abilities[idx] = {
      ...old,
      effects: old.effects.map((e) => ({ ...e, cond: Condition.Holding })),
    };
    try {
      const { core, place } = fixture(true);
      place(1, 100);
      place(2, 100);
      core.advs[0]!.arrived = true;
      core.computeStats();
      expect(core.takenPM).toEqual([1000, 800, 850, 1000]);
      place(0, 10);
      core.advs[0]!.arrived = false;
      core.advMoved = [true, false, false, false];
      core.computeStats(true);
      expect(core.takenPM).toEqual([1000, 850, 850, 1000]);
      place(0, 0);
      core.advs[0]!.arrived = true;
      core.computeStats(true);
      expect(core.takenPM).toEqual([1000, 800, 850, 1000]);
    } finally {
      abilities[idx] = old;
    }
  });

  it("scales each aura radius and updates protection after movement", () => {
    const { core, place } = fixture(true, false, false, 50);
    place(1, 80); // 75 < 80 <= 90
    place(2, 90);
    core.computeStats();
    expect(core.takenPM).toEqual([1000, 850, 850, 1000]);
    expect(core.st[0]!.healR).toBe(105);

    // The real second stats pass recomputes only adventurers that moved.
    place(1, 75);
    place(2, 91);
    core.advMoved = [false, true, true, false];
    core.computeStats(true);
    expect(core.takenPM).toEqual([1000, 800, 1000, 1000]);

    // A moved emitter must update even stationary recipients.
    place(0, 10);
    core.advMoved = [true, false, false, false];
    core.computeStats(true);
    expect(core.takenPM).toEqual([1000, 800, 850, 1000]);
  });
});
