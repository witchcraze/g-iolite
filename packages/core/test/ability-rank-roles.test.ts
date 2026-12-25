import { describe, expect, it } from "vitest";
import { OrderKind, Tag, newSim, type OrderKindValue, type Vec } from "../src/index.js";
import { hitDamage, type AdvStats } from "../src/effects.js";

/** Fixed local situations through actual Sim stat composition. The same base
 * archer freely equips each ability; this tests a role affordance, not a win
 * or total-balance claim. Actual hit/slow/range coverage is in snipe.test.ts.
 */
function stats(ability: string, state: "holding" | "order" | "running" = "holding"): AdvStats {
  const sim = newSim({
    seed: 1,
    setup: {
      unlocked: { jobs: ["archer"], abilities: [ability] },
      squad_jobs: ["archer"],
      start: [{ squad: 1, job: "archer" }],
      abilities: [{ job: "archer", ability }],
      no_boss: true,
      tuning: { spawn_per_window: 0 },
    },
  });
  const g = sim.view().guild;
  const core = sim as unknown as {
    st: AdvStats[];
    advs: { arrived: boolean; stage: number; pos: Vec }[];
    squads: { kind: OrderKindValue; point: Vec }[];
    orderTick: number[];
    computeStats(): void;
  };
  core.advs[0]!.stage = 3;
  core.advs[0]!.arrived = state === "holding";
  core.squads[0]!.point = state === "holding" ? g : { x: g.x + 100, y: g.y };
  if (state === "order") core.orderTick[0] = 0;
  if (state === "running") core.squads[0]!.kind = OrderKind.Run;
  core.computeStats();
  return core.st[0]!;
}

describe("rank acquisition changes available roles, not ability effects (#453)", () => {
  it("warrior lineage: hold damage, divert nearby enemies, or accelerate a new order", () => {
    const brace = stats("brace");
    expect(brace.takenPM).toBeLessThan(stats("taunt").takenPM);
    expect(brace.takenPM).toBeLessThan(stats("charge").takenPM);
    expect(stats("taunt").tauntR).toBeGreaterThan(stats("brace").tauntR);
    expect(stats("taunt").tauntR).toBeGreaterThan(stats("charge").tauntR);
    expect(stats("charge", "order").speed).toBeGreaterThan(stats("brace", "order").speed);
    expect(stats("charge", "order").speed).toBeGreaterThan(stats("taunt", "order").speed);
  });
  it("archer lineage: elite damage, slow on hit, or range at the guild", () => {
    expect(hitDamage(100, stats("snipe"), Tag.Boss)).toBeGreaterThan(
      hitDamage(100, stats("pin"), Tag.Boss),
    );
    expect(hitDamage(100, stats("snipe"), Tag.Boss)).toBeGreaterThan(
      hitDamage(100, stats("high_ground"), Tag.Boss),
    );
    expect(stats("pin").slowPct).toBeGreaterThan(stats("snipe").slowPct);
    expect(stats("pin").slowPct).toBeGreaterThan(stats("high_ground").slowPct);
    expect(stats("high_ground").rng).toBeGreaterThan(stats("snipe").rng);
    expect(stats("high_ground").rng).toBeGreaterThan(stats("pin").rng);
  });
  it("mage lineage: splash on hit, shorter interval at a raised stage, or kill burst", () => {
    expect(stats("fireball").splashPct).toBeGreaterThan(stats("quick_cast").splashPct);
    expect(stats("fireball").splashPct).toBeGreaterThan(stats("burst").splashPct);
    expect(stats("quick_cast").interval).toBeLessThan(stats("fireball").interval);
    expect(stats("quick_cast").interval).toBeLessThan(stats("burst").interval);
    expect(stats("burst").burstPct).toBeGreaterThan(stats("fireball").burstPct);
    expect(stats("burst").burstPct).toBeGreaterThan(stats("quick_cast").burstPct);
  });
  it("priest lineage: ally guard aura, healing, or sustained retreat movement", () => {
    expect(stats("blessing").auraPct).toBeGreaterThan(stats("heal").auraPct);
    expect(stats("blessing").auraPct).toBeGreaterThan(stats("retreat").auraPct);
    expect(stats("heal").healPct).toBeGreaterThan(stats("blessing").healPct);
    expect(stats("heal").healPct).toBeGreaterThan(stats("retreat").healPct);
    expect(stats("retreat", "running").speed).toBeGreaterThan(stats("blessing", "running").speed);
    expect(stats("retreat", "running").speed).toBeGreaterThan(stats("heal", "running").speed);
  });
});
