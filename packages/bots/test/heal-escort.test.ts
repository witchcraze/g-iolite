import {
  CommandType,
  defaultSetup,
  newSim,
  type View,
  type Vec,
  type NestView,
} from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import { createGoddess, resolveRosterGoddess, type GoddessBudget } from "../src/index.js";

const HOME = { x: 0, y: 0 },
  TARGET = { x: 1000, y: 0 },
  OTHER = { x: -800, y: 0 };
const n = (id: number, p: Vec): NestView => ({
  id,
  pos: p,
  hp: 500,
  max_hp: 500,
  open: true,
  opens_at: 0,
  small: false,
});
const jobs = ["warrior", "archer", "mage", "bishop"];
function scene(): View {
  const base = defaultSetup();
  const setup = {
    ...base,
    unlocked: { ...base.unlocked, jobs: [...base.unlocked.jobs, "bishop"] },
    squad_jobs: jobs,
    abilities: [],
    start: jobs.flatMap((job, i) => [
      { job, squad: i + 1 },
      { job, squad: i + 1 },
    ]),
  };
  const v = newSim({ seed: 1, setup }).view();
  return {
    ...v,
    tick: 0,
    loot: 0,
    guild: HOME,
    depth_stopped: false,
    nests: [n(1, TARGET), n(2, OTHER)],
    apexes: [],
    markers: [],
    enemies: [{ id: 901, kind: "normal", stage: 1, pos: { x: 900, y: 0 }, hp: 100, max_hp: 100 }],
    adventurers: v.adventurers.map((a) => ({
      ...a,
      pos: a.squad === 2 ? { x: 920, y: 0 } : HOME,
      hp: a.squad === 2 ? 400 : 1000,
      max_hp: 1000,
      attack: a.squad === 4 ? 50 : 1000,
    })),
    squads: v.squads.map((q, i) => ({
      ...q,
      point: i === 1 ? TARGET : HOME,
      order: i === 1 ? "run" : "move",
    })),
  };
}
const profile = resolveRosterGoddess("aquamarine", 1, { capacity: 0, reaction: 0 }).profile;
function bot(on = true) {
  return createGoddess(5, {
    ...profile.params,
    squad: 4,
    reactMinSeconds: 1,
    reactMaxSeconds: 1,
    ...(on ? { healEscort: true } : {}),
  });
}
const budget = (
  commands = 1,
  ownedSeats: readonly number[] = [2, 4],
  plannedPoints = new Map<number, Vec>(),
): GoddessBudget => ({
  commands,
  loot: 0,
  capacityReason: "shared_capacity",
  ownedSeats,
  plannedPoints,
});
const at = (v: View, tick: number): View => ({ ...v, tick });
function ownOrdered(v: View, point: Vec, order: "move" | "run"): View {
  return { ...v, squads: v.squads.map((q, i) => (i === 3 ? { ...q, point, order } : q)) };
}
function peerHome(v: View): View {
  return { ...v, squads: v.squads.map((q, i) => (i === 1 ? { ...q, point: HOME } : q)) };
}
const go = { tick: 10, type: CommandType.Move, squad: 4, point: TARGET };

describe("fixed-target intrinsic-heal escort trial", () => {
  it("changes an existing raid decision only in the candidate, after reaction, without another seat's command", () => {
    const v = scene(),
      control = bot(false),
      candidate = bot();
    expect(control.actWithBudget(v, budget())).toEqual([]);
    expect(candidate.actWithBudget(v, budget())).toEqual([]);
    expect(candidate.actWithBudget(at(v, 9), budget())).toEqual([]);
    expect(candidate.actWithBudget(at(v, 10), budget())).toEqual([go]);
    expect(control.actWithBudget(at(v, 10), budget())).toEqual([
      { tick: 10, type: CommandType.Run, squad: 4, point: OTHER },
    ]);
  });

  it("does not continuously chase or reissue an accepted stable order; returns after actual peer retreat", () => {
    const v = scene(),
      candidate = bot();
    candidate.actWithBudget(v, budget());
    expect(candidate.actWithBudget(at(v, 10), budget())).toEqual([go]);
    const there = ownOrdered(v, TARGET, "move");
    expect(candidate.actWithBudget(at(there, 11), budget())).toEqual([]);
    const healed = {
      ...there,
      adventurers: there.adventurers.map((a) => ({ ...a, hp: a.max_hp })),
    };
    expect(candidate.actWithBudget(at(healed, 30), budget())).toEqual([]);
    const retreated = peerHome(there);
    expect(candidate.actWithBudget(at(retreated, 31), budget())).toEqual([]);
    expect(candidate.actWithBudget(at(retreated, 41), budget())).toEqual([
      { tick: 41, type: CommandType.Run, squad: 4, point: HOME },
    ]);
    // Simulate a rejected return: order must still be recognized; retry only
    // after the normal reaction interval, not an immediate repeated command.
    expect(candidate.actWithBudget(at(retreated, 42), budget())).toEqual([]);
    expect(candidate.actWithBudget(at(retreated, 52), budget())).toEqual([
      { tick: 52, type: CommandType.Run, squad: 4, point: HOME },
    ]);
  });

  it("does not advance a pending decision without shared capacity or retain a rejected departure", () => {
    const v = scene(),
      candidate = bot();
    expect(candidate.actWithBudget(v, budget(0))).toEqual([]);
    expect(candidate.actWithBudget(at(v, 10), budget())).toEqual([]);
    expect(candidate.actWithBudget(at(v, 19), budget())).toEqual([]);
    expect(candidate.actWithBudget(at(v, 20), budget())).toEqual([{ ...go, tick: 20 }]);
    // Actual own order stayed at guild (rejected core submission).
    expect(candidate.actWithBudget(at(v, 21), budget())).toEqual([]);
    expect(candidate.actWithBudget(at(v, 31), budget())).toEqual([{ ...go, tick: 31 }]);
  });

  it("never escorts unconfirmed, another-ID, healthy, absent or dead peers, or abandons guild guard", () => {
    const v = scene();
    const noPressure = { ...v, enemies: [] };
    const nearby = {
      ...v,
      adventurers: v.adventurers.map((a) => (a.squad === 2 ? { ...a, pos: { x: 100, y: 0 } } : a)),
      enemies: [{ ...v.enemies[0]!, pos: { x: 120, y: 0 } }],
    };
    const healthy = { ...v, adventurers: v.adventurers.map((a) => ({ ...a, hp: a.max_hp })) };
    const unsafe = {
      ...v,
      enemies: [
        ...v.enemies,
        { id: 902, kind: "normal", stage: 1, pos: HOME, hp: 20000, max_hp: 20000 },
      ],
    };
    const peerDead = {
      ...v,
      adventurers: v.adventurers.map((a) => (a.squad === 2 ? { ...a, downed: true, hp: 0 } : a)),
      squads: v.squads.map((q, i) => (i === 1 ? { ...q, downed: q.members } : q)),
    };
    const healerDead = {
      ...v,
      adventurers: v.adventurers.map((a) => (a.squad === 4 ? { ...a, downed: true, hp: 0 } : a)),
      squads: v.squads.map((q, i) => (i === 3 ? { ...q, downed: q.members } : q)),
    };
    const unset = {
      ...v,
      squads: v.squads.map((q, i) => (i === 3 ? { ...q, members: 0, deployed: false } : q)),
      adventurers: v.adventurers.filter((a) => a.squad !== 4),
    };
    const noGuard = {
      ...v,
      squads: v.squads.map((q, i) => (i === 0 || i === 2 ? { ...q, point: { x: 2000, y: 0 } } : q)),
    };
    const closed = { ...v, nests: v.nests.map((n) => (n.id === 1 ? { ...n, open: false } : n)) };
    const cases: [View, GoddessBudget][] = [
      [v, budget(1, [4])],
      [peerHome(v), budget(1, [2, 4], new Map([[2, TARGET]]))],
      [v, budget(1, [2, 4], new Map([[2, OTHER]]))],
      [noPressure, budget()],
      [healthy, budget()],
      [nearby, budget()],
      [unsafe, budget()],
      [peerDead, budget()],
      [healerDead, budget()],
      [unset, budget()],
      [noGuard, budget()],
      [closed, budget()],
    ];
    for (const [view, b] of cases) {
      const candidate = bot();
      expect(candidate.actWithBudget(view, b).every((c) => c.type !== CommandType.Move)).toBe(true);
      expect(
        candidate.actWithBudget(at(view, 10), b).every((c) => c.type !== CommandType.Move),
      ).toBe(true);
    }
  });

  it("revalidates the reaction wait if target or same-ID assignment disappears", () => {
    const v = scene(),
      candidate = bot();
    candidate.actWithBudget(v, budget());
    expect(
      candidate.actWithBudget(at(v, 10), budget(1, [4])).every((c) => c.type !== CommandType.Move),
    ).toBe(true);
    // Re-enabled support starts a new nonzero delay rather than submitting stale.
    expect(candidate.actWithBudget(at(v, 11), budget())).toEqual([]);
    expect(candidate.actWithBudget(at(v, 21), budget())).toEqual([{ ...go, tick: 21 }]);
  });
  it("returns rather than chasing a vanished nest, losing the other holder, or losing same-ID control", () => {
    const v = scene();
    const cases: [(v: View) => View, GoddessBudget][] = [
      [(v) => ({ ...v, nests: v.nests.filter((x) => x.id !== 1) }), budget()],
      [
        (v) => ({
          ...v,
          squads: v.squads.map((q, i) =>
            i === 0 || i === 2 ? { ...q, point: { x: 2000, y: 0 } } : q,
          ),
        }),
        budget(),
      ],
      [(v) => v, budget(1, [4])],
    ];
    for (const [change, b] of cases) {
      const candidate = bot();
      candidate.actWithBudget(v, budget());
      expect(candidate.actWithBudget(at(v, 10), budget())).toEqual([go]);
      const lost = change(ownOrdered(v, TARGET, "move"));
      expect(candidate.actWithBudget(at(lost, 11), b)).toEqual([]);
      expect(candidate.actWithBudget(at(lost, 21), b)).toEqual([
        { tick: 21, type: CommandType.Run, squad: 4, point: HOME },
      ]);
    }
  });
});
