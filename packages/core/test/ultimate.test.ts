import { describe, expect, it } from "vitest";
import {
  CommandType,
  EV_COMMAND,
  EV_ARRIVE,
  EV_ENEMY_HIT,
  EV_KILL,
  EV_NEST_DESTROY,
  EV_REJECT,
  EV_ULTIMATE,
  EV_ULTIMATE_HEAL,
  EV_ULTIMATE_HIT,
  EV_ULTIMATE_HIT_NEST,
  NodeName,
  OrderKind,
  RejectReason,
  createViewBuffer,
  defaultSetup,
  newSim,
  validateSetup,
  type Command,
  type Setup,
  type Sim,
  type Vec,
} from "../src/index.js";
import { ENEMY_NORMAL, APEX_KINDS, tables } from "../src/params.js";

const rows = [
  ["knight", 100, 4, 300],
  ["ranger", 230, 1, 600],
  ["sorcerer", 180, 8, 160],
  ["bishop", 180, 4, 400],
  ["paladin", 120, 6, 400],
  ["bowmaster", 300, 1, 800],
  ["archmage", 240, 12, 200],
  ["saint", 240, 6, 500],
] as const;
const allJobs = [...defaultSetup().unlocked.jobs, ...rows.map((r) => r[0])];

const setup = (
  jobs: readonly string[],
  start: Setup["start"] = jobs.map((job, q) => ({ squad: q + 1, job })),
  extra: Partial<Setup> = {},
): Setup => ({
  unlocked: { jobs: allJobs, abilities: defaultSetup().unlocked.abilities },
  squad_jobs: jobs,
  start,
  abilities: [],
  ultimate_jobs: [...new Set(jobs.filter((job) => rows.some((r) => r[0] === job)))],
  no_boss: true,
  tuning: { start_loot: 10000 },
  ...extra,
});

interface TestTarget {
  id: number;
  hp: number;
  maxHP: number;
  pos: Vec;
}
interface TestAdventurer extends TestTarget {
  attack: number;
  downed: boolean;
  arrived: boolean;
  reviveAt: number;
  cooldown: number;
  healCD: number;
}
interface TestEnemy extends TestTarget {
  tier: number;
  kind: number;
}
interface TestNest extends TestTarget {
  open: boolean;
  destroyed: boolean;
}
interface Internal {
  tickNum: number;
  advs: TestAdventurer[];
  enemies: TestEnemy[];
  nests: TestNest[];
  pending: { nest: number }[];
  nearRange: number;
  cmdUsed: number;
  cmdMinute: number;
  squads: { kind: number; point: Vec }[];
  command(index: number, cmd: Command): void;
  addEnemy(kind: number, stage: number, pos: Vec, weight?: number): number;
}
const inner = (s: Sim) => s as unknown as Internal;
const tech = (s: Sim, squad = 1, extras: Partial<Command> = {}): Command => ({
  tick: s.tick(),
  type: CommandType.Ultimate,
  squad,
  ...extras,
});
const buy = (s: Sim, squad: number, node: string): Command => ({
  tick: s.tick(),
  type: CommandType.Buy,
  squad,
  node,
});
const at = (x: number, y = 0): Vec => ({ x, y });

// Fixed local engagements, using actual catalog rows, Setup validation,
// command validation/execution, event/credit paths, and public View.
function fixed(st: Setup, tick = 600) {
  const events: number[][] = [];
  const s = newSim({ seed: 1, setup: st }, (...e) => events.push(e));
  const c = inner(s);
  c.tickNum = tick;
  c.advs.forEach((a) => {
    a.pos = at(0);
  });
  c.nests.forEach((n) => {
    n.pos = at(4000);
  });
  const enemy = (x: number, hp = 10000, kind = ENEMY_NORMAL, weight = 1000) => {
    const e = c.enemies[c.addEnemy(kind, 0, at(x), weight)]!;
    e.hp = hp;
    e.maxHP = hp;
    return e;
  };
  const command = (cmd: Command, index = 0) => c.command(index, cmd);
  events.length = 0;
  return { s, c, events, enemy, command };
}

describe("ultimate trial permissions and lifecycle (#156)", () => {
  it("rejects invalid permissions, while omitted and empty lists are equivalent in core", () => {
    const st = setup(["knight"]);
    for (const list of [["warrior"], ["unknown"], ["knight", "knight"], ["ranger"]]) {
      const unlocked = list[0] === "ranger" ? ["knight"] : allJobs;
      expect(
        validateSetup({ ...st, unlocked: { jobs: unlocked, abilities: [] }, ultimate_jobs: list }),
      ).not.toEqual([]);
    }
    expect(validateSetup({ ...st, ultimate_jobs: 123 as unknown as string[] })).not.toEqual([]);
    const { ultimate_jobs: allowed, ...noTech } = st;
    expect(allowed).toEqual(["knight"]);
    const a = newSim({ seed: 1, setup: noTech });
    const b = newSim({ seed: 1, setup: { ...noTech, ultimate_jobs: [] } });
    expect(a.view()).toEqual(b.view());
    expect(a.result()).toEqual(b.result());
    expect(a.checkpoints()).toEqual(b.checkpoints());
    expect(a.view().squads[0]!.ultimate).toBeUndefined();
    a.step([tech(a)]);
    expect(a.result().record.rejected[0]?.reason).toBe(RejectReason.UltimateLocked);
    expect(a.result().record.commands_accepted).toBe(0);
  });

  it("starts CD on first deployment even with off-job starting members, never on reinforcements or revival", () => {
    const st = setup(["knight", "ranger"], [{ squad: 1, job: "warrior" }]);
    const { s, c, command, enemy } = fixed(st, 599);
    expect(s.view().squads.map((q) => q.ultimate)).toEqual([
      {
        job: "knight",
        remaining_ticks: 1,
        ready: false,
        reason: RejectReason.UltimateCooldown,
        target_count: 0,
        effective_total: 0,
      },
      {
        job: "ranger",
        remaining_ticks: 600,
        ready: false,
        reason: RejectReason.Undeployed,
        target_count: 0,
        effective_total: 0,
      },
    ]);
    command(tech(s, 1));
    command(tech(s, 2));
    c.tickNum = 600;
    expect(s.view().squads[0]!.ultimate?.reason).toBe(RejectReason.UltimateNoCaster);
    command(tech(s, 1));
    command(buy(s, 2, NodeName.Deploy));
    expect(s.view().squads[1]!.ultimate?.remaining_ticks).toBe(600);
    command(buy(s, 1, NodeName.Recruit));
    c.advs[1]!.pos = at(0);
    c.advs[2]!.pos = at(0);
    enemy(10);
    expect(s.view().squads[0]!.ultimate?.ready).toBe(true);
    command(tech(s, 1));
    expect(s.result().record.ultimates?.[0]?.tick).toBe(600);
    c.advs[2]!.downed = true;
    c.advs[2]!.hp = 0;
    c.tickNum = 900;
    command(buy(s, 1, NodeName.Revive));
    expect(s.view().squads[0]!.ultimate?.remaining_ticks).toBe(300);
    c.advs[2]!.downed = true;
    c.advs[2]!.hp = 0;
    c.tickNum = 1200;
    expect(s.view().squads[0]!.ultimate?.reason).toBe(RejectReason.UltimateNoCaster);
    command(buy(s, 1, NodeName.Revive));
    expect(s.view().squads[0]!.ultimate?.remaining_ticks).toBe(0);
    expect(s.view().squads[0]!.ultimate?.ready).toBe(true);
    expect(s.view().squads[1]!.ultimate?.remaining_ticks).toBe(0);
    expect(s.result().record.rejected.map((r) => r.reason)).toEqual([
      RejectReason.UltimateCooldown,
      RejectReason.Undeployed,
      RejectReason.UltimateNoCaster,
    ]);
  });

  it("validates payloads and rejection order, checks exact shared cap and next minute", () => {
    const { s, c, command, enemy, events } = fixed(
      setup(["knight", "warrior"], undefined, { tuning: { commands_per_min: 30 } }),
    );
    const t = enemy(10);
    command(tech(s, 99, { node: "" }));
    command(tech(s, 1, { point: at(0) }));
    command(tech(s, 1, { node: "" }));
    command(tech(s, 2));
    expect(s.result().record.rejected.map((r) => r.reason)).toEqual([
      RejectReason.UnknownSquad,
      RejectReason.UltimateInvalidPayload,
      RejectReason.UltimateInvalidPayload,
      RejectReason.UltimateLocked,
    ]);
    expect(s.result().record.commands_accepted).toBe(0);
    expect(s.view().squads[0]!.ultimate?.remaining_ticks).toBe(0);
    expect(t.hp).toBe(10000);
    expect(events.filter((e) => e[1] === EV_ULTIMATE)).toHaveLength(0);
    expect(events.filter((e) => e[1] === EV_REJECT)).toHaveLength(4);
    c.cmdMinute = 1;
    c.cmdUsed = 29;
    command(tech(s));
    expect(s.view().commands_used).toBe(30);
    expect(s.result().record.commands_accepted).toBe(1);
    command({ tick: s.tick(), type: CommandType.Move, squad: 2, point: at(0) });
    command(tech(s)); // cooldown before cap
    expect(
      s
        .result()
        .record.rejected.slice(-2)
        .map((x) => x.reason),
    ).toEqual([RejectReason.CommandCap, RejectReason.UltimateCooldown]);
    c.tickNum = 1200;
    expect(s.view().squads[0]!.ultimate?.ready).toBe(true);
    command(tech(s));
    expect(s.view().commands_used).toBe(1);
    expect(s.result().record.ultimates).toHaveLength(2);
  });

  it("keeps the forbidden empty node in the recorded input and reproduces rejection", () => {
    const st = setup(["knight"]);
    const s = newSim({ seed: 1, setup: st });
    s.step([tech(s, 1, { node: "" })]);
    expect(s.inputs()).toEqual([{ tick: 0, type: CommandType.Ultimate, squad: 1, node: "" }]);
    expect(s.result().record.rejected[0]?.reason).toBe(RejectReason.UltimateInvalidPayload);
    const replay = newSim({ seed: 1, setup: st });
    replay.step(s.replay().commands);
    expect(replay.result()).toEqual(s.result());
  });

  it("does not use a running, unarrived caster but permits arrived or fight order with normal CD", () => {
    const { s, c, enemy, command } = fixed(setup(["knight"]));
    const a = c.advs[0]!;
    c.squads[0]!.kind = OrderKind.Run;
    a.arrived = false;
    expect(s.view().squads[0]!.ultimate?.reason).toBe(RejectReason.UltimateNoCaster);
    command(tech(s));
    expect(s.result().record.rejected[0]?.reason).toBe(RejectReason.UltimateNoCaster);
    a.arrived = true;
    a.cooldown = 55;
    a.healCD = 33;
    expect(s.view().squads[0]!.ultimate?.reason).toBe(RejectReason.UltimateNoTarget);
    command(tech(s));
    enemy(20);
    expect(s.view().squads[0]!.ultimate?.ready).toBe(true);
    command(tech(s));
    expect(a.cooldown).toBe(55);
    expect(a.healCD).toBe(33);
    expect(s.result().record.ultimates).toHaveLength(1);
  });

  it("clears reused ViewBuffer opt-in fields, preserves disabled rules and distinct trial hashes", () => {
    const st = setup(["bowmaster", "knight"]);
    const trial = newSim({ seed: 1, setup: st });
    const noTech = newSim({ seed: 1, setup: { ...st, ultimate_jobs: [] } });
    const buffer = createViewBuffer();
    expect(trial.viewInto(buffer)).toEqual(trial.view());
    expect(trial.view().squads[0]!.ultimate).toBeDefined();
    expect(trial.result().hash).not.toBe(noTech.result().hash);
    expect(noTech.viewInto(buffer)).toEqual(noTech.view());
    expect(buffer.view.squads.every((x) => !Object.hasOwn(x, "ultimate"))).toBe(true);
    const reversed = newSim({ seed: 1, setup: { ...st, ultimate_jobs: ["knight", "bowmaster"] } });
    expect(reversed.result().hash).toBe(trial.result().hash);
  });
});

describe("all eight techniques use the actual role, reach, cap and multiplier", () => {
  it.each(rows.flatMap((row) => [0, 3].map((level) => [...row, level] as const)))(
    "%s: fixed engagement cap/role and exact damage or recovery (%s/%s/%s, level %s)",
    (job, radius, cap, pct, level) => {
      const heal = job === "bishop" || job === "saint";
      const extras = heal ? Array.from({ length: 8 }, () => ({ squad: 2, job: "warrior" })) : [];
      const { s, c, enemy, command, events } = fixed(
        setup([job, "warrior"], [{ squad: 1, job }, ...extras], {
          ...(level > 0 ? { ultimate_levels: { [job]: level } } : {}),
        }),
      );
      const a = c.advs[0]!;
      const amount = Math.trunc((a.attack * Math.trunc((pct * (100 + 10 * level)) / 100)) / 100);
      const targets: TestTarget[] = [];
      if (heal) {
        c.advs.slice(1).forEach((t, i) => {
          t.pos = at(i + 1);
          t.maxHP = 10000;
          t.hp = 100;
          targets.push(t);
        });
        c.advs.at(-1)!.pos = at(radius + 1);
        a.maxHP = 10000;
        a.hp = 100;
        targets.unshift(a); // self is a valid heal target
      } else {
        for (let i = 0; i < cap + 2; i++) targets.push(enemy(i + 1));
        targets.push(enemy(radius + 1));
      }
      const before = s.view();
      expect(before.squads[0]!.ultimate).toMatchObject({
        ready: true,
        target_count: cap,
        effective_total: cap * amount,
      });
      expect(s.viewInto(createViewBuffer())).toEqual(before);
      const loot = s.result().loot;
      command(tech(s));
      expect(s.result().record.ultimates).toEqual([
        { tick: 600, squad: 1, job, target_count: cap, effective_total: cap * amount },
      ]);
      expect(s.result().loot).toBe(loot);
      expect(s.result().record.commands_accepted).toBe(1);
      expect(events.find((e) => e[1] === EV_ULTIMATE)).toEqual([
        600,
        EV_ULTIMATE,
        1,
        tables.jobs.findIndex((j) => j.name === job),
        cap,
      ]);
      expect(
        events.filter((e) => e[1] === (heal ? EV_ULTIMATE_HEAL : EV_ULTIMATE_HIT)),
      ).toHaveLength(cap);
      expect(events.at(-1)?.[1]).toBe(EV_COMMAND);
      expect(targets.slice(0, cap).map((t) => t.hp)).toEqual(
        Array(cap).fill(heal ? 100 + amount : 10000 - amount),
      );
      expect(targets.slice(cap).map((t) => t.hp)).toEqual(
        Array(targets.length - cap).fill(heal ? 100 : 10000),
      );
      command(tech(s));
      expect(s.result().record.rejected.at(-1)?.reason).toBe(RejectReason.UltimateCooldown);
    },
  );

  it("uses only same-job living casters in reach of each selected target, with real-position radius scaling and no carry", () => {
    const st = setup(
      ["knight"],
      [
        { squad: 1, job: "knight" },
        { squad: 1, job: "knight" },
        { squad: 1, job: "ranger" },
        { squad: 1, job: "knight" },
      ],
      { tuning: { range_percent: 200, carry_max_targets: 8 } },
    );
    const { s, c, enemy, command } = fixed(st);
    c.advs[1]!.pos = at(400);
    c.advs[2]!.pos = at(0);
    c.advs[3]!.pos = at(0);
    c.advs[3]!.downed = true;
    c.squads[0]!.point = at(9000);
    const a = enemy(-200),
      overlap = enemy(200),
      b = enemy(600),
      outside = enemy(601);
    const corner = enemy(200);
    corner.pos = at(200, 200); // inside broad rectangle, outside both actual circles
    const damage = c.advs[0]!.attack * 3;
    expect(s.view().squads[0]!.ultimate?.target_count).toBe(3);
    command(tech(s));
    expect([a.hp, overlap.hp, b.hp, outside.hp, corner.hp]).toEqual([
      10000 - damage,
      10000 - 2 * damage,
      10000 - damage,
      10000,
      10000,
    ]);
  });

  it("ranks all three standing Hikui types in the same max-HP priority group, before an open nest and normal enemies", () => {
    const { s, c, enemy, command } = fixed(setup(["ranger"]));
    const n = c.nests[0]!;
    n.pos = at(1);
    n.hp = 50000;
    n.maxHP = 50000;
    const common = enemy(1, 50000);
    const special = APEX_KINDS.map((k, i) => {
      const e = enemy(40 + i, 10000 + i * 1000, k);
      e.tier = 1;
      return e;
    });
    const top = special[2]!;
    command(tech(s));
    expect(top.hp).toBe(top.maxHP - c.advs[0]!.attack * 6);
    expect(special.slice(0, 2).every((e) => e.hp === e.maxHP)).toBe(true);
    expect(common.hp).toBe(50000);
    expect(n.hp).toBe(50000);
  });

  it("picks stable nearest ID on tied scores; ignores dormant nest", () => {
    const { s, c, enemy, command } = fixed(setup(["ranger"]));
    const n = c.nests[0]!;
    n.pos = at(1);
    n.open = false;
    n.hp = 10000;
    const a = enemy(20);
    const b = enemy(-20);
    command(tech(s));
    expect(a.hp).toBe(10000 - c.advs[0]!.attack * 6);
    expect(b.hp).toBe(10000);
    expect(n.hp).toBe(10000);
  });

  it("credits a killed weighted enemy once, without carry/splash/burst; remaining same-tick target disappears", () => {
    const st = setup(["ranger", "ranger"], undefined, {
      abilities: [{ job: "ranger", ability: "snipe" }],
    });
    const { s, c, enemy, command, events } = fixed(st);
    const e = enemy(10, 1, ENEMY_NORMAL, 2000);
    command(tech(s, 1));
    command(tech(s, 2), 1);
    const rec = s.result().record;
    expect(s.result().kills).toBe(1);
    expect(c.enemies).not.toContain(e);
    expect(rec.loot_kills_centi).toBe(tables.enemies[ENEMY_NORMAL]!.loot! * 200);
    expect(rec.ultimates?.map((u) => u.effective_total)).toEqual([1]);
    expect(rec.rejected.at(-1)?.reason).toBe(RejectReason.UltimateNoTarget);
    expect(events.filter((x) => x[1] === EV_KILL)).toHaveLength(1);
    expect(events.filter((x) => x[1] === EV_ULTIMATE_HIT)).toEqual([
      [600, EV_ULTIMATE_HIT, 1, e.id, 1],
    ]);
    expect(events.findIndex((x) => x[1] === EV_KILL)).toBeGreaterThan(
      events.findIndex((x) => x[1] === EV_ULTIMATE_HIT),
    );
  });

  it("destroys an open nest once, cancels pending wave and does not hit nearby other target", () => {
    const { s, c, enemy, command, events } = fixed(setup(["ranger", "ranger"]));
    const n = c.nests[0]!;
    n.pos = at(10);
    n.hp = 1;
    c.pending.push({ nest: n.id });
    const e = enemy(20, 10000);
    command(tech(s, 1));
    expect(n.destroyed).toBe(true);
    expect(n.open).toBe(false);
    expect(c.pending.some((p) => p.nest === n.id)).toBe(false);
    expect(s.result().nests_destroyed).toBe(1);
    expect(e.hp).toBe(10000);
    expect(events.filter((x) => x[1] === EV_NEST_DESTROY)).toHaveLength(1);
    expect(events.filter((x) => x[1] === EV_ULTIMATE_HIT_NEST)).toEqual([
      [600, EV_ULTIMATE_HIT_NEST, 1, n.id, 1],
    ]);
    command(tech(s, 2), 1);
    expect(s.result().nests_destroyed).toBe(1);
    expect(e.hp).toBe(10000 - c.advs[1]!.attack * 6);
  });

  it("does not carry an overkill or add equipped burst/splash/ordinary tag multipliers", () => {
    const st = setup(["bowmaster"], undefined, {
      abilities: [
        { job: "bowmaster", ability: "burst" },
        { job: "bowmaster", ability: "fireball" },
      ],
      ability_slots: { bowmaster: 2 },
      tuning: { carry_max_targets: 8 },
    });
    const { s, c, enemy, command } = fixed(st);
    const n = c.nests[0]!;
    n.pos = at(10);
    n.hp = 10000;
    const a = enemy(1, 10000),
      b = enemy(2, 10000);
    command(tech(s));
    expect(n.hp).toBe(10000 - c.advs[0]!.attack * 8); // existing bonus vs nest not added
    expect([a.hp, b.hp]).toEqual([10000, 10000]);
    c.tickNum = 1200;
    n.pos = at(10000);
    a.hp = 1;
    a.maxHP = 20000;
    command(tech(s));
    expect(c.enemies).not.toContain(a);
    expect(b.hp).toBe(10000); // no carry/burst/splash
  });

  it("reselects a still-injured ally after the preceding healer, excludes downed and full allies", () => {
    const { s, c, command, events } = fixed(
      setup(
        ["bishop", "bishop", "warrior"],
        [
          { squad: 1, job: "bishop" },
          { squad: 2, job: "bishop" },
          { squad: 3, job: "warrior" },
          { squad: 3, job: "warrior" },
        ],
      ),
    );
    const ally = c.advs[2]!;
    ally.hp = 100;
    const down = c.advs[3]!;
    down.hp = 0;
    down.downed = true;
    const per = c.advs[0]!.attack * 4;
    command(tech(s, 1));
    expect(ally.hp).toBe(100 + per);
    command(tech(s, 2), 1);
    expect(ally.hp).toBe(100 + 2 * per);
    expect(down.hp).toBe(0);
    expect(events.filter((x) => x[1] === EV_ULTIMATE_HEAL).map((x) => x[3])).toEqual([
      ally.id,
      ally.id,
    ]);
    expect(s.result().record.ultimates).toHaveLength(2);
  });
});

describe("rewards, stride reach and real input replay", () => {
  it("only expands the reach bound for an assigned and enabled technique", () => {
    const st = setup(["bowmaster"], undefined, {
      unlocked: { jobs: ["bowmaster", "archmage"], abilities: [] },
      tuning: { range_percent: 2000 },
    });
    const baseline = newSim({ seed: 1, setup: { ...st, ultimate_jobs: [] } });
    const unused = newSim({ seed: 1, setup: { ...st, ultimate_jobs: ["archmage"] } });
    const trial = newSim({ seed: 1, setup: st });
    expect(inner(unused).nearRange).toBe(inner(baseline).nearRange);
    expect(inner(baseline).nearRange).toBeLessThan(6000);
    expect(inner(trial).nearRange).toBe(6000);
  });

  it("commits a real standing Hikui kill through ordinary rewards, and its escort cannot repeat a dead owner", () => {
    const st = setup(["ranger"], undefined, { no_boss: false, tuning: { apex_start_count: 1 } });
    const { s, c, command, events } = fixed(st);
    const boss = c.enemies.find((e) => e.tier > 0)!;
    expect(boss).toBeDefined();
    boss.pos = at(1);
    boss.hp = 1;
    command(tech(s));
    expect(c.enemies).not.toContain(boss);
    expect(s.result()).toMatchObject({ apex_kills: 1, kills: 1 });
    expect(s.result().record.apexes[0]!.kill_tick).toBe(600);
    expect(events.filter((e) => e[1] === EV_KILL)).toHaveLength(1);
  });

  it("removes killed enemies before the same tick combat and arrival phase", () => {
    const { s, c, enemy, events } = fixed(setup(["ranger"]));
    const g = s.view().guild;
    c.advs[0]!.pos = g;
    const e = enemy(0, 1);
    e.pos = g;
    s.step([tech(s)]);
    expect(s.result().record.ultimates?.[0]?.effective_total).toBe(1);
    expect(events.filter((x) => x[1] === EV_KILL && x[2] === e.id)).toHaveLength(1);
    expect(events.some((x) => (x[1] === EV_ENEMY_HIT || x[1] === EV_ARRIVE) && x[2] === e.id)).toBe(
      false,
    );
  });

  it("heals only the remaining missing amount, then a full ally is not selected again", () => {
    const { s, c, command } = fixed(setup(["bishop", "saint", "warrior"]));
    const a = c.advs[2]!;
    a.hp = a.maxHP - 10;
    command(tech(s, 1));
    command(tech(s, 2), 1);
    expect(a.hp).toBe(a.maxHP);
    expect(s.result().record.ultimates?.map((x) => x.effective_total)).toEqual([10]);
    expect(s.result().record.rejected.at(-1)?.reason).toBe(RejectReason.UltimateNoTarget);
  });

  const seeds = [
    ...Array.from({ length: 10 }, (_, i) => i + 1),
    ...Array.from({ length: 10 }, (_, i) => i + 101),
  ];
  const cases = [
    ...seeds.map((seed) => ({ seed, tier: "silver", jobs: rows.slice(0, 4).map((r) => r[0]) })),
    ...seeds.map((seed) => ({ seed, tier: "gold", jobs: rows.slice(4).map((r) => r[0]) })),
  ];
  it.each(cases)("fixed commands, $tier seed $seed replay and buffer parity", ({ seed, jobs }) => {
    const st = setup(
      jobs,
      [
        { squad: 1, job: jobs[0]! },
        { squad: 1, job: jobs[1]! },
      ],
      {
        unlocked: { jobs, abilities: [] },
        tuning: { start_loot: 600 },
      },
    );
    const run = newSim({ seed, setup: st });
    const buf = createViewBuffer();
    while (!run.over()) {
      const t = run.tick();
      let cmds: Command[] = [];
      if (t === 0)
        cmds = [
          tech(run, 1, { node: "" }),
          buy(run, 2, NodeName.Deploy),
          buy(run, 3, NodeName.Deploy),
          buy(run, 4, NodeName.Deploy),
        ];
      if (t % 600 === 0 && t > 0) {
        // Explicit fixed commands intentionally exercise unavailable targets too.
        expect(run.viewInto(buf)).toEqual(run.view());
        cmds = jobs.map((_, i) => tech(run, i + 1));
      }
      run.step(cmds);
    }
    const replay = run.replay();
    const rerun = newSim({ seed, setup: replay.setup }, () => {});
    let i = 0;
    while (!rerun.over()) {
      let j = i;
      while (j < replay.commands.length && replay.commands[j]!.tick === rerun.tick()) j++;
      rerun.step(replay.commands.slice(i, j));
      i = j;
    }
    expect(i).toBe(replay.commands.length);
    expect(rerun.result()).toEqual(run.result());
    expect(rerun.checkpoints()).toEqual(replay.checkpoints);
    expect(rerun.inputs()).toEqual(replay.commands);
  });
});

describe("individual technique MP trial identity (#466)", () => {
  it("preserves absent and zero inputs, rejects invalid job or raw values", () => {
    const base = setup(["knight", "paladin"]);
    const a = newSim({ seed: 1, setup: base });
    const b = newSim({ seed: 1, setup: { ...base, ultimate_levels: { knight: 0, paladin: 0 } } });
    for (let i = 0; i < 50; i++) {
      a.step([]);
      b.step([]);
    }
    expect(b.view()).toEqual(a.view());
    expect(b.result()).toEqual(a.result());
    expect(b.replay()).toEqual(a.replay());
    for (const bad of [
      null,
      [],
      { knight: 4 },
      { warrior: 0 },
      { ranger: 0 },
      Object.create({ knight: 1 }),
    ]) {
      expect(validateSetup({ ...base, ultimate_levels: bad } as Setup)).not.toEqual([]);
    }
  });

  it("uses the improved caster attack once, with individual technique growth and unchanged CD", () => {
    const { s, c, enemy, command } = fixed(
      setup(
        ["knight", "paladin"],
        [
          { squad: 1, job: "knight" },
          { squad: 1, job: "knight" },
          { squad: 2, job: "paladin" },
        ],
        { job_levels: { knight: 2 }, ultimate_levels: { knight: 3 } },
      ),
    );
    const a = c.advs[0]!;
    const b = c.advs[1]!;
    const paladin = c.advs[2]!;
    expect(a.attack).toBe(121);
    expect(b.attack).toBe(121);
    expect(paladin.attack).toBe(148);
    const target = enemy(10);
    const knightEffect = Math.trunc(((a.attack + b.attack) * 390) / 100);
    expect(s.view().squads[0]!.ultimate?.effective_total).toBe(knightEffect);
    const pEffect = Math.trunc((paladin.attack * 400) / 100);
    expect(s.view().squads[1]!.ultimate?.effective_total).toBe(pEffect);
    command(tech(s, 1));
    expect(target.hp).toBe(10000 - knightEffect);
    expect(s.view().squads[0]!.ultimate?.remaining_ticks).toBe(600);
    command(tech(s, 2));
    expect(target.hp).toBe(10000 - knightEffect - pEffect);
  });

  it("keeps grown effects capped by remaining health and missing healing", () => {
    const { s, c, command, enemy } = fixed(
      setup(["knight", "saint", "warrior"], undefined, {
        ultimate_levels: { knight: 3, saint: 3 },
      }),
    );
    const t = enemy(10, 7);
    c.advs[2]!.hp = c.advs[2]!.maxHP - 9;
    expect(s.view().squads[0]!.ultimate?.effective_total).toBe(7);
    expect(s.view().squads[1]!.ultimate?.effective_total).toBe(9);
    command(tech(s, 1));
    command(tech(s, 2));
    expect(t.hp).toBe(0);
    expect(c.advs[2]!.hp).toBe(c.advs[2]!.maxHP);
    expect(s.result().record.ultimates?.map((u) => u.effective_total)).toEqual([7, 9]);
  });

  it("normalizes growth record order/zeros and hashes individual purchases", () => {
    const base = setup(["knight", "paladin"]);
    const a = newSim({ seed: 3, setup: { ...base, ultimate_levels: { knight: 3, paladin: 1 } } });
    const b = newSim({ seed: 3, setup: { ...base, ultimate_levels: { paladin: 1, knight: 3 } } });
    const c = newSim({ seed: 3, setup: { ...base, ultimate_levels: { knight: 3, paladin: 0 } } });
    expect(b.replay()).toEqual(a.replay());
    expect(c.stateHashHex()).not.toBe(a.stateHashHex());
    expect(c.replay().setup.ultimate_levels).toEqual({ knight: 3 });
  });
});
