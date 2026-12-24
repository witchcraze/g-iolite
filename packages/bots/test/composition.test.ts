import {
  CommandType,
  defaultSetup,
  newSim,
  type MarkerView,
  type NestView,
  type Setup,
  type Vec,
  type View,
} from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import {
  BotKind,
  DEFAULT_GODDESS,
  GODDESS_KINDS,
  createBot,
  createGoddess,
  type Bot,
} from "../src/index.js";
import { compositionPenalty } from "../src/composition.js";
import { bestTarget, jobSpeed } from "../src/reactive.js";

const TRIAL: Setup = { ...defaultSetup(), nest_composition: true, abilities: [] };
const GROUP = { x: 1000, y: 0 };
const STRONG = { x: 0, y: 1000 };
const GUILD = { x: 0, y: 0 };

function nest(id: number, pos: Vec, profile: "group" | "strong" | "fast"): NestView {
  return {
    id,
    pos,
    small: false,
    open: true,
    opens_at: 0,
    hp: 1000,
    max_hp: 1000,
    composition: {
      profile,
      phase: 1,
      allocation_weight: profile === "group" ? 2 : 1,
      swarm_percent: profile === "group" ? 60 : 20,
      kind_percent:
        profile === "group"
          ? { normal: 85, strong: 5, fast: 10 }
          : profile === "strong"
            ? { normal: 75, strong: 20, fast: 5 }
            : { normal: 65, strong: 5, fast: 30 },
    },
  };
}

function marker(
  n: NestView,
  kind_counts: NonNullable<MarkerView["kind_counts"]>,
  swarm = false,
  weight = 1000,
): MarkerView {
  return {
    tick: 10,
    nest: n.id,
    pos: n.pos,
    swarm,
    count: kind_counts.normal + kind_counts.strong + kind_counts.fast + (kind_counts.ranged ?? 0),
    kind_counts,
    weight,
  };
}

/** Controlled public layout with real-job View stats; no hidden core fields read.
 * Two equal-HP/distance nests, six dense normals vs two strong with equal base HP.
 */
function scene(jobs: readonly string[], more?: Partial<View>): View {
  const setup: Setup = {
    ...TRIAL,
    start: [
      { squad: 1, job: "warrior" },
      { squad: 1, job: "warrior" },
      ...jobs.map((job) => ({ squad: 2, job })),
    ],
  };
  const base = newSim({ seed: 101, setup }).view();
  const group = nest(1, GROUP, "group");
  const strong = nest(2, STRONG, "strong");
  return {
    ...base,
    guild: GUILD,
    guild_durability: 10_000,
    loot: 0,
    tick: 0,
    depth_stopped: false,
    enemies: [],
    apexes: [],
    nests: [group, strong],
    markers: [
      marker(group, { normal: 6, strong: 0, fast: 0 }, true),
      marker(strong, { normal: 0, strong: 2, fast: 0 }),
    ],
    adventurers: base.adventurers.map((a) => ({ ...a, pos: GUILD })),
    squads: base.squads.map((q) => ({ ...q, point: GUILD })),
    ...more,
  };
}

function goddess(aware: boolean): Bot {
  return createGoddess(1, {
    ...DEFAULT_GODDESS,
    squad: 2,
    compositionJudgment: aware,
    reactMinSeconds: 0,
    reactMaxSeconds: 0,
  });
}
function chosen(v: View, aware = true): Vec | undefined {
  return goddess(aware)
    .act(v)
    .find((c) => c.type === CommandType.Run)?.point;
}

describe("composition-aware trial goddess (#415)", () => {
  it("uses the actual living job mix, with the old goddess unmodified", () => {
    const warriors = scene(["warrior", "warrior"]);
    const mixed = scene(["warrior", "mage"]);
    const bothMage = scene(["mage", "mage"]);
    expect(chosen(warriors, false)).toEqual(GROUP);
    expect(chosen(mixed, false)).toEqual(GROUP);
    expect(chosen(warriors)).toEqual(STRONG);
    expect(chosen(mixed)).toEqual(GROUP);
    expect(chosen(bothMage)).toEqual(GROUP);
    // Prepared job is not a proxy for the surviving people.
    const pretend = {
      ...warriors,
      squads: warriors.squads.map((s, i) => (i === 1 ? { ...s, job: "mage" } : s)),
    };
    expect(chosen(pretend)).toEqual(STRONG);
    const downedMage = {
      ...mixed,
      adventurers: mixed.adventurers.map((a) =>
        a.squad === 2 && a.job === "mage" ? { ...a, downed: true } : a,
      ),
    };
    expect(compositionPenalty(downedMage, 2)!(mixed.nests[0]!)).toBeGreaterThan(
      compositionPenalty(mixed, 2)!(mixed.nests[0]!),
    );
  });

  it("uses actual waves over a conflicting tendency; sequential enemies are not splash targets", () => {
    const v = scene(["mage", "mage"]);
    const [group, strong] = v.nests;
    const swapped = {
      ...v,
      markers: [
        marker(group!, { normal: 0, strong: 2, fast: 0 }),
        marker(strong!, { normal: 6, strong: 0, fast: 0 }, true),
      ],
    };
    expect(chosen(swapped)).toEqual(STRONG);
    const sequential = {
      ...v,
      markers: [
        marker(group!, { normal: 0, strong: 2, fast: 0 }),
        ...Array.from({ length: 6 }, () =>
          marker(strong!, { normal: 1, strong: 0, fast: 0 }, false),
        ),
      ],
    };
    const mixed = scene(["warrior", "warrior"], { nests: v.nests, markers: sequential.markers });
    expect(chosen(mixed, false)).toEqual(GROUP);
    // Both have zero crowd mismatch; serial normal targets are not a fake swarm.
    expect(compositionPenalty(mixed, 2)!(strong!)).toBe(0);
    // Marker weights describe each real enemy, not extra head count.
    const base = scene(["warrior", "warrior"]);
    const moreWeight = {
      ...base,
      markers: [
        marker(group!, { normal: 1, strong: 0, fast: 0 }),
        marker(group!, { normal: 0, strong: 0, fast: 1 }, false, 10_000),
      ],
    };
    expect(compositionPenalty(moreWeight, 2)!(group!)).toBeGreaterThan(
      compositionPenalty(
        { ...moreWeight, markers: moreWeight.markers.map((m) => ({ ...m, weight: 1000 })) },
        2,
      )!(group!),
    );
  });

  it("uses range/speed for a fast threat, and current tendency is weaker than an announced wave", () => {
    const f = nest(1, { x: 980, y: 0 }, "fast");
    const s = nest(2, STRONG, "strong");
    const waves = [
      marker(f, { normal: 0, strong: 0, fast: 6 }),
      marker(s, { normal: 0, strong: 2, fast: 0 }),
    ];
    const warrior = scene(["warrior", "warrior"], { nests: [f, s], markers: waves });
    const archer = scene(["archer", "archer"], { nests: [f, s], markers: waves });
    expect(compositionPenalty(warrior, 2)!(f)).toBeGreaterThan(compositionPenalty(archer, 2)!(f));
    expect(compositionPenalty({ ...warrior, markers: [] }, 2)!(f)).toBeLessThan(
      compositionPenalty(warrior, 2)!(f),
    );
    expect(chosen(warrior)).toEqual(STRONG);
    expect(chosen(archer)).toEqual(f.pos);
  });

  it("does not override distance, the old swarm limit, closed nests, or Hikui priority", () => {
    const v = scene(["mage", "mage"]);
    const [g, s] = v.nests;
    const far = { ...g!, pos: { x: 1300, y: 0 } };
    expect(chosen({ ...v, nests: [far, s!] })).toEqual(STRONG);
    expect(
      chosen({
        ...v,
        markers: [marker(g!, { normal: 7, strong: 0, fast: 0 }, true), ...v.markers.slice(1)],
      }),
    ).toEqual(STRONG);
    expect(chosen({ ...v, nests: [{ ...g!, open: false }, s!] })).toEqual(STRONG);
    const apex = {
      id: 17,
      kind: "fortress",
      tier: 1,
      pos: { x: 100, y: 0 },
      appears_at: 0,
      present: true,
      hp: 100,
      max_hp: 100,
    };
    const enemy = {
      id: apex.id,
      kind: apex.kind,
      stage: 0,
      pos: apex.pos,
      hp: apex.hp,
      max_hp: apex.max_hp,
    };
    expect(chosen({ ...v, apexes: [apex], enemies: [enemy] })).toEqual(apex.pos);
    expect(chosen({ ...v, depth_stopped: true, apexes: [apex], enemies: [enemy] })).toEqual(
      apex.pos,
    );
  });

  it("keeps the guard crisis, rejected move recovery and command cap above the new ranking", () => {
    const v = scene(["warrior", "warrior"]);
    const threat = { id: 99, kind: "strong", stage: 0, pos: GUILD, hp: 100_000, max_hp: 100_000 };
    expect(chosen({ ...v, enemies: [threat] })).toBeUndefined();
    expect(goddess(true).act({ ...v, commands_used: v.command_cap })).toEqual([]);
    const bot = goddess(true);
    const raid = bot.act(v);
    expect(raid).toEqual([{ tick: 0, type: CommandType.Run, squad: 2, point: STRONG }]);
    const danger = {
      ...v,
      tick: 1,
      enemies: [threat],
      squads: v.squads.map((q, i) => (i === 1 ? { ...q, point: STRONG } : q)),
      adventurers: v.adventurers.map((a) => (a.squad === 2 ? { ...a, pos: STRONG } : a)),
    };
    expect(bot.act(danger)).toEqual([{ tick: 1, type: CommandType.Run, squad: 2, point: GUILD }]);
  });

  it("has no composition effect on normal public Views and exposes the new kind only explicitly", () => {
    const old = scene(["mage", "mage"]);
    const plain = {
      ...old,
      nests: old.nests.map((n) => {
        const copy = { ...n };
        delete copy.composition;
        return copy;
      }),
      markers: old.markers.map((m) => {
        const copy = { ...m };
        delete copy.kind_counts;
        delete copy.weight;
        return copy;
      }),
    };
    expect(compositionPenalty(plain, 2)).toBeUndefined();
    expect(chosen(plain)).toEqual(chosen(plain, false));
    expect(GODDESS_KINDS).not.toContain(BotKind.CompositionGoddess);
    expect(() => createBot(BotKind.CompositionGoddess, defaultSetup(), 1)).toThrow(
      /requires nest_composition/,
    );
    expect(createBot(BotKind.CompositionGoddess, TRIAL, 1)).toBeDefined();
    // Explicit old target timing remains identical with no scorer.
    const speed = Math.min(
      ...plain.adventurers.filter((a) => a.squad === 2).map((a) => jobSpeed(a.job)),
    );
    const attack = plain.adventurers
      .filter((a) => a.squad === 2)
      .reduce((sum, a) => sum + a.attack, 0);
    expect(bestTarget(plain, GUILD, 2, attack, 40, true, speed)).toEqual({ nest: 1, enemy: 0 });
  });
});

it("reads announced ranged enemies instead of their profile, without changing legacy scoring (#416)", () => {
  const archer = scene(["archer", "archer"]);
  const warrior = scene(["warrior", "warrior"]);
  for (const base of [archer, warrior]) {
    const [a, b] = base.nests;
    const legacy = {
      ...base,
      markers: [
        marker(a!, { normal: 0, strong: 2, fast: 0 }),
        marker(b!, { normal: 0, strong: 2, fast: 0 }),
      ],
    };
    const trial = {
      ...legacy,
      markers: [
        marker(a!, { normal: 0, strong: 0, fast: 0, ranged: 2 }),
        marker(b!, { normal: 0, strong: 2, fast: 0, ranged: 0 }),
      ],
    };
    const score = compositionPenalty(trial, 2)!;
    expect(score(b!)).toBe(compositionPenalty(legacy, 2)!(b!));
    if (base === archer)
      expect(score(a!)).toBeLessThan(
        compositionPenalty({ ...trial, adventurers: warrior.adventurers }, 2)!(a!),
      );
    else expect(chosen(trial, false)).toEqual(chosen(legacy, false));
  }
});

it("prefers the ranged-threat lane only with a suitable living squad among equally safe candidates (#416)", () => {
  const lanes = (jobs: string[]) => {
    const v = scene(jobs),
      [a, b] = v.nests;
    return {
      ...v,
      markers: [
        marker(a!, { normal: 0, strong: 0, fast: 0, ranged: 2 }),
        marker(b!, { normal: 2, strong: 0, fast: 0, ranged: 0 }, true),
        marker(b!, { normal: 0, strong: 2, fast: 0, ranged: 0 }),
      ],
    };
  };
  const bow = lanes(["archer", "archer"]),
    blade = lanes(["warrior", "warrior"]);
  expect(chosen(bow, false)).toEqual(GROUP);
  expect(chosen(blade, false)).toEqual(GROUP);
  expect(chosen(bow)).toEqual(GROUP);
  expect(chosen(blade)).toEqual(STRONG);
});
