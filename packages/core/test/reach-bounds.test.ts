import { describe, expect, it } from "vitest";
import {
  CommandType,
  Condition,
  EffectKind,
  EV_ADV_HIT,
  NodeName,
  Tag,
  checkContent,
  defaultSetup,
  newSim,
  type Ability,
  type Command,
  type Effect,
  type Job,
  type Setup,
  type Sim,
  type Vec,
} from "../src/index.js";
import { tables } from "../src/params.js";

interface Reach {
  readonly nearRange: number;
  readonly topAdvSpeed: number;
}
const bounds = (sim: Sim) => {
  const s = sim as unknown as Reach;
  return { range: s.nearRange, speed: s.topAdvSpeed };
};
const effect = (kind: Effect["kind"], opts: Partial<Omit<Effect, "kind">> = {}): Effect => ({
  kind,
  cond: Condition.Always,
  tag: Tag.None,
  amount: 0,
  radius: 0,
  ticks: 0,
  ...opts,
});
// Only in this isolated test module. Synthetic high tiers avoid collisions
// when actual upper jobs are added.
const bronze = ["warrior", "archer", "mage", "priest"].map((name) =>
  tables.jobs.find((j) => j.name === name)!,
);
const upper = [101, 102].flatMap((tier) =>
  bronze.map((job) => ({
    ...job,
    tier,
    name: "probe_" + tier + "_" + job.name,
    range: job.range + tier - 60,
    speed: job.speed + tier - 90,
  })),
);
const longJob: Job = {
  ...bronze[0]!,
  name: "probe_long_job",
  tier: 103,
  range: 360,
  speed: 40,
  effects: [
    effect(EffectKind.Range, { cond: Condition.AtGuild, amount: 100 }),
    effect(EffectKind.Speed, { cond: Condition.OrderStart, amount: 100 }),
    effect(EffectKind.Splash, { amount: 40, radius: 70 }),
    effect(EffectKind.Taunt, { radius: 600 }),
  ],
};
const extraAbility: Ability = {
  name: "probe_long_ability",
  effects: [
    effect(EffectKind.Range, { cond: Condition.Holding, amount: 600 }),
    effect(EffectKind.Speed, { cond: Condition.Holding, amount: 200 }),
    effect(EffectKind.KillBurst, { cond: Condition.Holding, amount: 30, radius: 300 }),
  ],
};

function withContent<T>(jobs: readonly Job[], abilities: readonly Ability[], fn: () => T): T {
  // Append test rows, maintaining existing IDs; restore even if an assertion fails.
  const j = tables.jobs as Job[];
  const a = tables.abilities as Ability[];
  const jn = j.length;
  const an = a.length;
  j.push(...jobs);
  a.push(...abilities);
  try {
    expect(checkContent(tables)).toEqual([]);
    return fn();
  } finally {
    j.length = jn;
    a.length = an;
  }
}

function fixedRun(seed: number, setup: Setup, move: boolean) {
  const events: number[][] = [];
  const s = newSim({ seed, setup }, (...e) => events.push(e));
  const reach = bounds(s);
  const initial = s.view();
  const guild = initial.guild;
  const target = initial.nests[0]!.pos;
  const buy = (squad: number, node: string): Command => ({
    tick: s.tick(),
    type: CommandType.Buy,
    squad,
    node,
  });
  while (!s.over()) {
    const t = s.tick();
    const cmds: Command[] = [];
    if (t === 0)
      cmds.push(
        buy(2, NodeName.Deploy),
        buy(3, NodeName.Deploy),
        buy(4, NodeName.Deploy),
        buy(1, NodeName.Upgrade),
      );
    if (t % 600 === 0 && t > 0) cmds.push(buy(1, NodeName.Upgrade), buy(2, NodeName.Upgrade));
    if (move && t % 400 === 30)
      cmds.push({
        tick: t,
        type: CommandType.Run,
        squad: 2,
        point: Math.trunc(t / 400) % 2 === 0 ? target : guild,
      });
    s.step(cmds);
  }
  return { reach, result: s.result(), inputs: s.inputs(), checkpoints: s.checkpoints(), events };
}

function narrowSetup(abilities: readonly string[] = []): Setup {
  return {
    ...defaultSetup(),
    unlocked: { jobs: ["warrior", longJob.name], abilities: [...abilities] },
    squad_jobs: ["warrior"],
    squad_limit: 2,
    start: [{ squad: 1, job: "warrior" }],
    abilities: [],
    tuning: { start_loot: 600 },
  };
}

describe("reachable adventurer bounds (#391)", () => {
  it("unused upper rows do not change the same seed, commands, full result, events, or checkpoints", () => {
    const base: Setup = {
      ...defaultSetup(),
      unlocked: { jobs: bronze.map((j) => j.name), abilities: ["charge", "high_ground", "burst"] },
      squad_jobs: bronze.map((j) => j.name),
      start: [{ squad: 1, job: "warrior" }],
      abilities: [],
      tuning: { start_loot: 600 },
    };
    const cases = [
      { seed: 1, move: false },
      { seed: 1, move: true },
      { seed: 101, move: false },
      { seed: 101, move: true },
    ];
    const baseline = cases.map(({ seed, move }) => fixedRun(seed, base, move));
    withContent(upper, [], () => {
      // Even if unlocked, the unused rows cannot enter these squads.
      const expanded = {
        ...base,
        unlocked: { ...base.unlocked, jobs: [...base.unlocked.jobs, ...upper.map((j) => j.name)] },
      };
      for (const [i, { seed, move }] of cases.entries()) {
        expect(fixedRun(seed, base, move)).toEqual(baseline[i]);
        expect(fixedRun(seed, expanded, move)).toEqual(baseline[i]);
      }
    });
  }, 20_000);

  it("counts empty prepared slots and special mixed starts, even without any unlocked abilities", () => {
    withContent([longJob], [], () => {
      const base = narrowSetup();
      const unused = newSim({ seed: 1, setup: base });
      const prepared = newSim({
        seed: 1,
        setup: { ...base, squad_jobs: ["warrior", longJob.name] },
      });
      const mixed = newSim({
        seed: 1,
        setup: { ...base, start: [...base.start, { squad: 1, job: longJob.name }] },
      });
      // Taunt exceeds this job's base+conditional range+splash; speed counts OrderStart bonus.
      expect(bounds(unused)).toEqual({ range: 300, speed: 14 });
      expect(prepared.view().squads[1]!.deployed).toBe(false);
      expect(bounds(prepared)).toEqual({ range: 600, speed: 80 });
      expect(bounds(mixed)).toEqual(bounds(prepared));
      prepared.step([{ tick: 0, type: CommandType.Buy, squad: 2, node: NodeName.Deploy }]);
      expect(prepared.view().adventurers.find((a) => a.squad === 2)?.job).toBe(longJob.name);
      expect(bounds(prepared)).toEqual(bounds(mixed));
    });
  });

  it("considers unlocked, not locked or equipped-only, abilities plus no-ability case", () => {
    withContent([longJob], [extraAbility], () => {
      const base = {
        ...narrowSetup(["charge", "high_ground", "burst"]),
        squad_jobs: ["warrior", longJob.name],
      };
      const locked = newSim({ seed: 1, setup: base });
      // High-ground + base conditional range + splash now exceeds taunt.
      expect(bounds(locked)).toEqual({ range: 630, speed: 120 });
      const unlocked = {
        ...base,
        unlocked: { ...base.unlocked, abilities: [...base.unlocked.abilities, extraAbility.name] },
      };
      const unequipped = newSim({ seed: 1, setup: unlocked });
      const equipped = newSim({
        seed: 1,
        setup: { ...unlocked, abilities: [{ job: longJob.name, ability: extraAbility.name }] },
      });
      // The newly unlocked kill burst gives a wider surrounding radius than the job splash.
      expect(bounds(unequipped)).toEqual({ range: 1360, speed: 160 });
      expect(bounds(equipped)).toEqual(bounds(unequipped));
    });
  });

  it("adds several unlocked positive contributions and retains the largest secondary radius", () => {
    withContent([longJob], [extraAbility], () => {
      const setup: Setup = {
        ...narrowSetup(["charge", "high_ground", "burst", extraAbility.name]),
        squad_jobs: ["warrior", longJob.name],
        ability_slots: { [longJob.name]: 3 },
      };
      // 360+100+600+100 range, maximum 300 radius; 100+100+200+100% speed.
      expect(bounds(newSim({ seed: 1, setup }))).toEqual({ range: 1460, speed: 200 });
      const equipped = {
        ...setup,
        abilities: ["charge", "high_ground", extraAbility.name].map((ability) => ({
          job: longJob.name,
          ability,
        })),
      };
      expect(bounds(newSim({ seed: 1, setup: equipped }))).toEqual(
        bounds(newSim({ seed: 1, setup })),
      );
      // The unused long job does not affect the bounds.
      expect(bounds(newSim({ seed: 1, setup: { ...setup, squad_jobs: ["warrior"] } }))).toEqual(
        bounds(newSim({ seed: 1, setup: narrowSetup(setup.unlocked.abilities) })),
      );
    });
  });

  it("far walkers leave their stride before a long-range/fast deployed or mixed-start job can reach them", () => {
    withContent([longJob], [], () => {
      const base = narrowSetup(["high_ground", "charge", "burst", "pin"]);
      const cases: readonly Setup[] = [
        {
          ...base,
          squad_jobs: ["warrior", longJob.name],
          abilities: [{ job: longJob.name, ability: "charge" }],
        },
        {
          ...base,
          start: [...base.start, { squad: 1, job: longJob.name }],
          abilities: [{ job: longJob.name, ability: "high_ground" }],
        },
      ];
      for (const [index, setup] of cases.entries()) {
        let attacks = 0;
        let longId = 0;
        const sim = newSim(
          { seed: 1, setup: { ...setup, tuning: { ...setup.tuning, guild_durability: 100000 } } },
          (_tick, kind, v1) => {
            if (kind === EV_ADV_HIT && v1 === longId) attacks++;
          },
        );
        const inside = sim as unknown as Reach & {
          readonly enemies: readonly { pos: Vec; stride: number }[];
          readonly st: readonly {
            rng: number;
            speed: number;
            splashR: number;
            burstR: number;
            tauntR: number;
          }[];
        };
        const g = sim.view().guild;
        let coarse = 0;
        let longTicks = 0;
        for (let k = 0; k < 2500 && !sim.over(); k++) {
          const cmds: Command[] = [];
          if (k === 200 && index === 0)
            cmds.push({ tick: k, type: CommandType.Buy, squad: 2, node: NodeName.Deploy });
          if (k % 400 === 250)
            cmds.push({
              tick: k,
              type: CommandType.Run,
              squad: index === 0 ? 2 : 1,
              point: { x: g.x + (Math.trunc(k / 400) % 2 === 0 ? 3500 : 0), y: g.y },
            });
          sim.step(cmds);
          const v = sim.view();
          const active = v.adventurers.filter((a) => !a.downed);
          const idx = v.adventurers.findIndex((a) => a.job === longJob.name);
          if (idx >= 0) {
            longId = v.adventurers[idx]!.id;
            const st = inside.st[idx]!;
            expect(st.rng + Math.max(st.splashR, st.burstR)).toBeLessThanOrEqual(inside.nearRange);
            expect(st.tauntR).toBeLessThanOrEqual(inside.nearRange);
            expect(st.speed).toBeLessThanOrEqual(inside.topAdvSpeed);
            longTicks++;
          }
          for (const enemy of inside.enemies) {
            if (enemy.stride === 0) continue;
            coarse++;
            for (const p of [g, ...active.map((a) => a.pos)]) {
              const d2 = (p.x - enemy.pos.x) ** 2 + (p.y - enemy.pos.y) ** 2;
              if (d2 <= inside.nearRange ** 2)
                expect.fail("case " + index + " tick " + k + ": stride inside reachable range");
            }
          }
        }
        expect(longTicks).toBeGreaterThan(100);
        expect(attacks).toBeGreaterThan(0);
        expect(coarse).toBeGreaterThan(100);
      }
    });
  }, 20_000);
});
