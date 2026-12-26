import { describe, expect, it } from "vitest";
import { planNormalRun } from "../src/meta/index.js";
import {
  CommandType,
  NodeName,
  defaultSetup,
  firstStateSetup,
  newSim,
  runSim,
  validateSetup,
  type Command,
  type Setup,
} from "../src/index.js";

/**
 * escalations sends squad 1, upgraded with plenty of ともしび, from nest to
 * nest of 1 HP after 5:00, when the strong kinds may mix in, and returns the
 * escalations of the nests it destroyed.
 */
function escalations(setup: Setup, seed: number): string[] {
  const s = newSim({ seed, setup });
  let target = -1;
  while (!s.over()) {
    const v = s.view();
    const cmds: Command[] = [];
    if (v.tick % 50 === 0 && v.tick < 3000 && v.loot >= v.squads[0]!.upgrade_cost) {
      cmds.push({ tick: v.tick, type: CommandType.Buy, squad: 1, node: NodeName.Upgrade });
    }
    if (v.tick >= 3000 && !v.nests.some((n) => n.id === target && n.open)) {
      const open = v.nests.find((n) => n.open);
      if (open !== undefined) {
        target = open.id;
        cmds.push({ tick: v.tick, type: CommandType.Move, squad: 1, point: open.pos });
      }
    }
    s.step(cmds);
  }
  return s.result().record.nests_destroyed.map((n) => n.escalation);
}

// Enemy kinds and Hikui kinds listed in the run setup (#160).

describe("enemy_kinds and apex_kinds in the setup (#160)", () => {
  it("validates the lists", () => {
    expect(validateSetup(firstStateSetup())).toEqual([]);
    const bad: [Partial<Setup>, RegExp][] = [
      [{ apex_kinds: [] }, /apex_kinds is empty/],
      [{ apex_kinds: ["dragon"] }, /apex_kinds: unknown kind "dragon"/],
      [{ apex_kinds: ["normal"] }, /apex_kinds: unknown kind "normal"/],
      [{ apex_kinds: ["boss", "boss"] }, /apex_kinds: kind "boss" listed twice/],
      [{ enemy_kinds: [] }, /enemy_kinds is empty/],
      [{ apex_kinds: null as unknown as string[] }, /apex_kinds must be a list/],
      [{ enemy_kinds: ["strong"] }, /enemy_kinds must include "normal"/],
      [{ enemy_kinds: ["normal", "fortress"] }, /enemy_kinds: unknown kind "fortress"/],
    ];
    for (const [over, want] of bad) {
      expect(validateSetup({ ...defaultSetup(), ...over }).join("\n")).toMatch(want);
    }
    expect(validateSetup({ ...defaultSetup(), enemy_kinds: ["normal"] })).toEqual([]);
    expect(validateSetup({ ...defaultSetup(), apex_kinds: ["heavy", "boss"] })).toEqual([]);
  });

  it("brings only the listed Hikui kinds, and the first state only the fortress", () => {
    let seen = 0;
    const first = firstStateSetup();
    // Unattended runs end before the depth of the first Hikui, so have one at every depth.
    const setup = { ...first, tuning: { ...first.tuning, apex_depth_interval: 1 } };
    for (let seed = 1; seed <= 20; seed++) {
      const res = runSim({ seed, setup });
      for (const a of res.record.apexes) {
        expect(a.kind, `seed ${seed}`).toBe("fortress");
        seen++;
      }
      const two = runSim({ seed, setup: { ...defaultSetup(), apex_kinds: ["heavy", "boss"] } });
      for (const a of two.record.apexes) {
        expect(["heavy", "boss"], `seed ${seed}`).toContain(a.kind);
      }
    }
    expect(seen).toBeGreaterThan(0);
  });

  it("keeps runs without the lists the same, and puts set lists in the hash and the replay", () => {
    const all = ["fortress", "heavy", "boss"];
    for (const seed of [2, 5]) {
      const plain = runSim({ seed, setup: defaultSetup() });
      // Listing every kind draws the same kinds, so only the hash differs.
      const listed = runSim({ seed, setup: { ...defaultSetup(), apex_kinds: all } });
      expect(listed.record).toEqual(plain.record);
      expect(listed.score).toBe(plain.score);
      expect(listed.hash).not.toBe(plain.hash);
      const normal = runSim({
        seed,
        setup: { ...defaultSetup(), enemy_kinds: ["normal", "strong"] },
      });
      expect(normal.hash).not.toBe(plain.hash);
    }
    const s = newSim({ seed: 3, setup: firstStateSetup() });
    expect(s.replay().setup.apex_kinds).toEqual(["fortress"]);
    expect(runSim({ seed: 3, setup: firstStateSetup() }).hash).toBe(
      runSim({ seed: 3, setup: firstStateSetup() }).hash,
    );
  });

  it("leaves out the strong-kinds escalation when enemy_kinds omits strong", () => {
    const weak: Setup = {
      ...defaultSetup(),
      tuning: { nest_base_hp: 1, small_nest_hp: 1, start_loot: 100000 },
    };
    const all: string[] = [];
    const normal: string[] = [];
    for (const seed of [1, 2, 3]) {
      all.push(...escalations(weak, seed));
      normal.push(...escalations({ ...weak, enemy_kinds: ["normal"] }, seed));
    }
    expect(all).toContain("strong");
    expect(normal.length).toBeGreaterThan(0);
    expect(normal).not.toContain("strong");
  });
});

it("normal permanent progression adds existing Hikui kinds by forecast depth, not bought soldiers (#597)", () => {
  const plan = planNormalRun(
    { stars: 0, opened: [] },
    {
      squad_jobs: ["warrior"],
      abilities: [],
      goddess_squads: [],
    },
  );
  if (!plan.ok) throw new Error(JSON.stringify(plan.errors));
  const setup = plan.value.setup;
  const forecast = (seed: number, setup: Setup) => {
    const sim = newSim({ seed, setup });
    const access = sim as unknown as { announceApex(tier: number, ahead: number): void };
    for (const tier of [4, 7, 10]) access.announceApex(tier, 0);
    return sim.result().record.apexes.map(({ kind }) => kind);
  };
  for (const seed of [1, 101]) {
    const kinds = forecast(seed, setup);
    expect(kinds[0]).toBe("fortress");
    expect(["fortress", "heavy"]).toContain(kinds[1]);
    expect(["fortress", "heavy", "boss"]).toContain(kinds[2]);
    expect(forecast(seed, setup)).toEqual(kinds);
  }
});
