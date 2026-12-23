import { describe, expect, it } from "vitest";
import {
  CommandType,
  defaultContent,
  newSim,
  strictUpgrades,
  type Command,
  type ContentSet,
  type Setup,
} from "../src/index.js";

// Job and enemy speeds from the content tables (#125, #149, prototype-spec §5.1.2・§5.2.1).

const JOBS = ["warrior", "archer", "mage", "priest"] as const;

function oneOfEach(extra: Partial<Setup> = {}): Setup {
  return {
    unlocked: { jobs: [...JOBS], abilities: [] },
    squad_jobs: [...JOBS],
    squad_limit: 1,
    start: JOBS.map((job, i) => ({ squad: i + 1, job })),
    abilities: [],
    ...extra,
  };
}

// Distance each squad's adventurer walks in the first tick of a run order
// (戦闘なし移動) toward a point on the same y, near enough that no terrain lies between, so the step is exact on x.
function firstStep(setup: Setup): Map<string, number> {
  const s = newSim({ seed: 1, setup });
  const before = s.view();
  const g = before.guild;
  const cmds: Command[] = JOBS.map((_, i) => ({
    tick: 0,
    type: CommandType.Run,
    squad: i + 1,
    point: { x: g.x + 500, y: g.y },
  }));
  s.step(cmds);
  const after = s.view();
  const out = new Map<string, number>();
  for (const a of after.adventurers) {
    const b = before.adventurers.find((x) => x.id === a.id)!;
    expect(a.pos.y).toBe(b.pos.y);
    out.set(a.job, a.pos.x - b.pos.x);
  }
  return out;
}

function speedOf(set: ContentSet, job: string): number {
  return set.jobs.find((j) => j.name === job)!.speed;
}

describe("movement speed by job and enemy kind (#125)", () => {
  it("walks each job at its own table speed", () => {
    const set = defaultContent();
    const moved = firstStep(oneOfEach());
    for (const job of JOBS) {
      expect(moved.get(job), job).toBe(speedOf(set, job));
    }
    // The table differs by job: one speed for every job would bring back #125's problem.
    expect(new Set(JOBS.map((j) => speedOf(set, j))).size).toBeGreaterThan(1);
  });

  it("scales every job by adventurer_speed_percent and never stops a walker", () => {
    const set = defaultContent();
    const doubled = firstStep(oneOfEach({ tuning: { adventurer_speed_percent: 200 } }));
    for (const job of JOBS) {
      expect(doubled.get(job), job).toBe(speedOf(set, job) * 2);
    }
    const tiny = firstStep(oneOfEach({ tuning: { adventurer_speed_percent: 1 } }));
    for (const job of JOBS) {
      expect(tiny.get(job), job).toBe(1);
    }
  });

  it("applies the retreat ability on top of the job speed", () => {
    const set = defaultContent();
    const moved = firstStep(
      oneOfEach({
        unlocked: { jobs: [...JOBS], abilities: ["retreat"] },
        abilities: [{ job: "mage", ability: "retreat" }],
      }),
    );
    expect(moved.get("mage")).toBe(Math.trunc((speedOf(set, "mage") * 150) / 100));
    expect(moved.get("warrior")).toBe(speedOf(set, "warrior"));
  });

  it("lets strong enemies walk slower than normal ones", () => {
    const set = defaultContent();
    const normal = set.enemies.find((e) => e.name === "normal")!;
    const strong = set.enemies.find((e) => e.name === "strong")!;
    expect(normal.speed).toBe(10);
    expect(strong.speed).toBeLessThan(normal.speed);
  });

  it("counts speed in the strict-upgrade check of jobs", () => {
    const set = defaultContent();
    const w = set.jobs.find((j) => j.name === "warrior")!;
    const withJob = (job: ContentSet["jobs"][number]): ContentSet => ({
      ...set,
      jobs: [...set.jobs, job],
    });
    // Faster and the same in every other value: a strict upgrade.
    const faster = withJob({ ...w, name: "fast_warrior", speed: w.speed + 1 });
    expect(strictUpgrades(faster).some((m) => m.includes('"fast_warrior" is as good as'))).toBe(
      true,
    );
    // Sturdier but slower: neither row is as good as the other in every value.
    const slower = withJob({ ...w, name: "slow_warrior", hp: w.hp + 100, speed: w.speed - 1 });
    expect(strictUpgrades(slower)).toEqual([]);
  });
});
