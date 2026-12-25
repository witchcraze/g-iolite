import {
  CommandType,
  defaultSetup,
  newSim,
  within,
  type Command,
  type EnemyView,
  type Vec,
  type View,
} from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  APPRENTICE_GODDESS,
  createProfiledGoddess,
  SharedGoddessPlanner,
  type GoddessDecision,
  type GoddessProfile,
} from "../src/index.js";
import { LocalInterceptPlanner } from "../src/localIntercept.js";

const HOME = { x: 0, y: 0 };
const POINT = { x: 80, y: 0 }; // core within uses floor distance
const ENEMY: EnemyView = {
  id: 50,
  kind: "ranged",
  stage: 1,
  owner: 0,
  pos: { x: 680, y: 0 },
  hp: 100,
  max_hp: 100,
};
const OWNED = [1, 2, 3, 4];
const profile: GoddessProfile = {
  id: "trial-local",
  version: 1,
  capacity: 6,
  params: { ...APPRENTICE_GODDESS, compositionJudgment: true, localIntercept: true },
  ultimate: "situational",
  coordinate: true,
};
function scene(): View {
  const base = defaultSetup();
  const jobs = ["warrior", "archer", "mage", "priest"] as const;
  const s = newSim({
    seed: 1,
    setup: {
      ...base,
      unlocked: { ...base.unlocked, jobs: [...jobs] },
      squad_jobs: [...jobs],
      start: jobs.map((job, i) => ({ squad: i + 1, job })),
    },
  }).view();
  return {
    ...s,
    tick: 0,
    guild: HOME,
    loot: 0,
    enemies: [ENEMY],
    apexes: [],
    markers: [],
    nests: [
      { id: 1, pos: { x: 1000, y: 0 }, hp: 5, max_hp: 5, open: true, opens_at: 0, small: false },
    ],
    squads: s.squads.map((q) => ({ ...q, point: HOME, order: "move" })),
    adventurers: s.adventurers.map((a) => ({
      ...a,
      pos: HOME,
      attack: 100,
      range: [200, 600, 400, 200][a.squad - 1]!,
    })),
  };
}
function at(v: View, tick: number): View {
  return { ...v, tick };
}
function ordered(v: View, point: Vec, body = point): View {
  return {
    ...v,
    squads: v.squads.map((q, i) => (i === 1 ? { ...q, point, order: "move" } : q)),
    adventurers: v.adventurers.map((a) => (a.squad === 2 ? { ...a, pos: body } : a)),
  };
}
function move(tick: number, point: Vec): Command {
  return { tick, squad: 2, type: CommandType.Move, point };
}
function prime(p: LocalInterceptPlanner, v = scene()) {
  expect(p.update(v, OWNED, 6, [])).toBeUndefined();
  const d = p.update(at(v, 1), OWNED, 6, []);
  expect(d).toEqual({
    seat: 2,
    enemy: ENEMY.id,
    action: "move",
    point: POINT,
    purpose: "local_intercept",
  });
  return d!;
}
describe("fixed local intercept coordination", () => {
  it("first integer in-range point and deterministic shortest seat/ID, with exact historical geometry", () => {
    const p = new LocalInterceptPlanner();
    prime(p);
    expect(within(POINT, ENEMY.pos, 600)).toBe(true);
    expect(within({ x: POINT.x - 1, y: 0 }, ENEMY.pos, 600)).toBe(false);
    const v = scene(),
      tie = {
        ...v,
        enemies: [{ ...ENEMY, id: 51 }, ENEMY],
        adventurers: v.adventurers.map((a) => (a.squad === 1 ? { ...a, range: 600 } : a)),
      };
    const q = new LocalInterceptPlanner();
    q.update(tie, OWNED, 6, []);
    expect(q.update(at(tie, 1), OWNED, 6, [])).toMatchObject({ seat: 1, enemy: 50 });
    for (const [home, enemy, point] of [
      [
        { x: -3456, y: 1209 },
        { x: -3032, y: 1738 },
        { x: -3407, y: 1270 },
      ],
      [
        { x: -2673, y: -577 },
        { x: -3100, y: -1100 },
        { x: -2720, y: -635 },
      ],
    ] as const) {
      const actual = {
        ...v,
        guild: home,
        enemies: [{ ...ENEMY, pos: enemy }],
        squads: v.squads.map((s) => ({ ...s, point: home })),
        adventurers: v.adventurers.map((a) => ({ ...a, pos: home })),
      };
      const planner = new LocalInterceptPlanner();
      planner.update(actual, OWNED, 6, []);
      expect(planner.update(at(actual, 1), OWNED, 6, [])).toMatchObject({ seat: 2, point });
    }
  });
  it("requires consecutive public stop, ordinary ranged, out-of-range, a second living holder and actual HOME", () => {
    const v = scene();
    const noChoice = (first: View, next: View, owned = OWNED, capacity = 6) => {
      const p = new LocalInterceptPlanner();
      expect(p.update(first, owned, capacity, [])).toBeUndefined();
      expect(p.update(at(next, 1), owned, capacity, [])).toBeUndefined();
    };
    noChoice(v, { ...v, enemies: [{ ...ENEMY, pos: { x: 681, y: 0 } }] });
    for (const enemies of [
      [{ ...ENEMY, owner: 3 }],
      [{ ...ENEMY, kind: "normal" }],
      [{ ...ENEMY, pos: { x: 590, y: 0 } }],
      [{ ...ENEMY, pos: { x: 901, y: 0 } }],
    ]) {
      noChoice({ ...v, enemies }, { ...v, enemies });
    }
    noChoice(v, v, [2]);
    noChoice(v, v, OWNED, 0);
    const lost = { ...v, adventurers: v.adventurers.map((a) => ({ ...a, downed: a.squad !== 2 })) };
    noChoice(lost, lost);
    const away = ordered(v, HOME, { x: 1, y: 0 });
    noChoice(away, away);
    const p = new LocalInterceptPlanner();
    p.update(v, OWNED, 6, []);
    expect(p.update(at(v, 3), OWNED, 6, [])).toBeUndefined();
    expect(p.update(at(v, 4), OWNED, 6, [move(4, HOME)])).toBeUndefined();
  });
  it("aborts a pending condition invalidated without consuming/retrying the same ranged ID", () => {
    const v = scene();
    const cases: [View, readonly number[], number][] = [
      [v, OWNED, 0],
      [{ ...v, enemies: [] }, OWNED, 6],
      [{ ...v, enemies: [{ ...ENEMY, pos: { x: 681, y: 0 } }] }, OWNED, 6],
      [v, [1, 3, 4], 6],
    ];
    for (const [changed, owned, cap] of cases) {
      const p = new LocalInterceptPlanner();
      prime(p, v);
      expect(p.update(at(changed, 2), owned, cap, [])).toBeUndefined();
      if (changed.enemies.length > 0) expect(p.update(at(v, 3), OWNED, 6, [])).toBeUndefined();
    }
    const p = new LocalInterceptPlanner();
    prime(p, v);
    p.commit(move(1, POINT), false);
    expect(p.update(at(v, 2), OWNED, 6, [])).toBeUndefined();
    const rejected = new LocalInterceptPlanner();
    prime(rejected, v);
    rejected.commit(move(1, POINT), true);
    expect(rejected.update(at(v, 2), OWNED, 6, [])).toBeUndefined();
    expect(rejected.update(at(v, 3), OWNED, 6, [])).toBeUndefined();
  });
  it.each(["gone", "moved", "guard", "time"] as const)(
    "one accepted departure, fixed %s return decision without chase or privilege",
    (why) => {
      const p = new LocalInterceptPlanner(),
        v = scene();
      prime(p, v);
      p.commit(move(1, POINT), true);
      let there = ordered(v, POINT);
      expect(p.update(at(there, 2), OWNED, 6, [])).toEqual({ seat: 2, enemy: 50, action: "hold" });
      let tick = 3;
      if (why === "gone") there = { ...there, enemies: [] };
      else if (why === "moved")
        there = { ...there, enemies: [{ ...ENEMY, pos: { x: 681, y: 0 } }] };
      else if (why === "guard")
        there = {
          ...there,
          adventurers: there.adventurers.map((a) => ({ ...a, downed: a.squad !== 2 })),
        };
      else {
        for (; tick < 101; tick++)
          expect(p.update(at(there, tick), OWNED, 6, [])).toMatchObject({ action: "hold" });
      }
      const back = {
        seat: 2,
        enemy: 50,
        action: "move",
        point: HOME,
        purpose: "local_return_" + why,
      };
      expect(p.update(at(there, tick), OWNED, 0, [])).toEqual(back);
      expect(p.update(at(there, tick + 1), OWNED, 1, [])).toEqual(back);
      p.commit(move(tick + 1, HOME), true);
      expect(p.update(at(ordered(there, HOME, POINT), tick + 2), OWNED, 6, [])).toMatchObject({
        action: "hold",
      });
      expect(p.update(at(ordered(there, HOME), tick + 3), OWNED, 6, [])).toBeUndefined();
    },
  );
  it("never retries refused return or controls a seat after OFF/gap", () => {
    const v = scene(),
      there = ordered(v, POINT);
    for (const mod of ["off", "gap", "rejected"] as const) {
      const p = new LocalInterceptPlanner();
      prime(p, v);
      p.commit(move(1, POINT), true);
      expect(p.update(at(there, 2), OWNED, 6, [])).toMatchObject({ action: "hold" });
      if (mod === "off") expect(p.update(at(there, 3), [1, 3, 4], 6, [])).toBeUndefined();
      else if (mod === "gap") expect(p.update(at(there, 4), OWNED, 6, [])).toBeUndefined();
      else {
        const gone = { ...there, enemies: [] };
        expect(p.update(at(gone, 3), OWNED, 6, [])).toMatchObject({ action: "move", point: HOME });
        p.commit(move(3, HOME), true);
        expect(p.update(at(gone, 4), OWNED, 6, [])).toBeUndefined();
      }
    }
  });
  it.each([6, 1])(
    "actual seat bot reaction and shared admission cap %i; other seats cannot start new raids",
    (capacity) => {
      const p = new SharedGoddessPlanner(),
        trace: GoddessDecision[] = [];
      const selectedProfile = { ...profile, capacity };
      const seats = OWNED.map((squad) => ({
        squad,
        profile: selectedProfile,
        bot: createProfiledGoddess(squad + 10, selectedProfile, squad, (d) => trace.push(d)),
      }));
      let v = scene(),
        first: number | undefined,
        last: number | undefined;
      const commands: Command[] = [];
      for (let tick = 0; tick < 700; tick++) {
        v = at(v, tick);
        const plan = p.plan(v, seats, 0);
        const ordinary = plan.commands.map((x) => x.command);
        p.commit(plan, new Set(ordinary));
        for (const c of ordinary) {
          expect(c.squad).toBe(2);
          expect(c.type).toBe(CommandType.Move);
          commands.push(c);
          if (first === undefined) {
            expect(c.point).toEqual(POINT);
            first = tick;
            expect(tick).toBeGreaterThanOrEqual(31);
            expect(tick).toBeLessThanOrEqual(61);
            v = { ...ordered(v, POINT), enemies: [] };
          } else {
            expect(c.point).toEqual(HOME);
            last = tick;
            v = ordered(v, HOME);
          }
        }
        if (last !== undefined) break;
      }
      expect(first).toBeDefined();
      expect(last).toBeDefined();
      expect(commands).toHaveLength(2);
      expect(trace.some((x) => x.purpose === "local_intercept")).toBe(true);
      expect(trace.some((x) => x.purpose === "local_return_gone")).toBe(true);
      expect(trace.some((x) => x.purpose === "local_hold")).toBe(true);
      const returnDecision = trace.find((x) => x.purpose === "local_return_gone")!;
      expect("decidedTick" in returnDecision).toBe(true);
      if ("decidedTick" in returnDecision) {
        expect(returnDecision.tick - returnDecision.decidedTick).toBeGreaterThanOrEqual(30);
        expect(returnDecision.tick - returnDecision.decidedTick).toBeLessThanOrEqual(60);
      }
      if (capacity === 1) {
        expect(last).toBeGreaterThanOrEqual(630);
        expect(trace.some((x) => x.purpose === "shared_capacity")).toBe(true);
      } else {
        expect(last! - first!).toBeGreaterThanOrEqual(31);
        expect(last! - first!).toBeLessThanOrEqual(61);
      }
    },
  );
});
