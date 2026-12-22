import {
  DEFAULT_TUNING,
  EV_ADV_HIT,
  EV_ADV_HIT_NEST,
  EV_ENEMY_HIT,
  EV_REVIVE,
  MAP_HALF_SIZE,
  type AdventurerView,
  type EnemyView,
  type View,
} from "@g-iolite/core";
import { describe, expect, it } from "vitest";
import { formatGameTime } from "../src/hud.js";
import {
  EV_ADV_HIT_KIND,
  EV_ADV_HIT_NEST_KIND,
  EV_ENEMY_HIT_KIND,
  EV_REVIVE_KIND,
  SnapshotInterpolator,
  TELEPORT_CUT_DISTANCE,
} from "../src/interpolator.js";
import { WORLD_HALF_SIZE } from "../src/camera.js";
import { APEX_RING_GUIDE_RADIUS, NEST_RING_GUIDE_RADIUS } from "../src/renderer.js";

function makeAdv(overrides: Partial<AdventurerView> = {}): AdventurerView {
  return {
    id: 1,
    job: "warrior",
    squad: 0,
    stage: 1,
    pos: { x: 0, y: 0 },
    hp: 100,
    max_hp: 100,
    attack: 10,
    range: 100,
    interval: 10,
    downed: false,
    ...overrides,
  };
}

function makeEnemy(overrides: Partial<EnemyView> = {}): EnemyView {
  return {
    id: 10,
    kind: "normal",
    stage: 1,
    pos: { x: 1000, y: 0 },
    hp: 50,
    max_hp: 50,
    ...overrides,
  };
}

function makeView(overrides: Partial<View> = {}): View {
  const squad = {
    order: "move" as const,
    point: { x: 0, y: 0 },
    job: "warrior",
    members: 1,
    downed: 0,
    upgrade_cost: 10,
  };
  return {
    tick: 0,
    stage: 0,
    loot: 0,
    guild: { x: 0, y: 0 },
    guild_durability: 100,
    nests: [],
    markers: [],
    enemies: [],
    adventurers: [],
    squads: [squad, squad, squad, squad],
    depth: 1,
    depth_gauge: 0,
    depth_need: 60,
    depth_stopped: false,
    apexes: [],
    recruit_cost: 10,
    revive_cost: 15,
    commands_used: 0,
    command_cap: 30,
    kills: 0,
    nests_destroyed: 0,
    ...overrides,
  };
}

describe("SnapshotInterpolator", () => {
  it("interpolates adventurer and enemy positions by ID across a 100ms tick", () => {
    const interp = new SnapshotInterpolator(100);
    const v0 = makeView({
      tick: 0,
      adventurers: [makeAdv({ id: 1, pos: { x: 0, y: 0 } })],
      enemies: [makeEnemy({ id: 10, pos: { x: 1000, y: 500 } })],
    });
    const v1 = makeView({
      tick: 1,
      adventurers: [makeAdv({ id: 1, pos: { x: 100, y: 200 } })],
      enemies: [makeEnemy({ id: 10, pos: { x: 900, y: 400 } })],
    });

    interp.pushSnapshot(v0, [], 1000, 0);
    expect(interp.alphaAt(1000)).toBe(1);

    interp.pushSnapshot(v1, [], 1100, 1);
    expect(interp.alphaAt(1100)).toBe(0);
    expect(interp.alphaAt(1150)).toBeCloseTo(0.5);
    expect(interp.alphaAt(1250)).toBe(1);

    const pt = { x: 0, y: 0 };
    interp.adventurerPosition(v1.adventurers[0]!, 0.5, pt);
    expect(pt).toEqual({ x: 50, y: 100 });

    interp.enemyPosition(v1.enemies[0]!, 0.25, pt);
    expect(pt).toEqual({ x: 975, y: 475 });
  });

  it("cuts interpolation when an adventurer revives (event or downed->alive transition)", () => {
    const interp = new SnapshotInterpolator(100);
    const v0 = makeView({
      tick: 10,
      adventurers: [
        makeAdv({ id: 1, pos: { x: 5000, y: 0 }, downed: true }),
        makeAdv({ id: 2, pos: { x: 100, y: 0 }, downed: false }),
      ],
    });
    const v1 = makeView({
      tick: 11,
      adventurers: [
        makeAdv({ id: 1, pos: { x: 0, y: 0 }, downed: false }),
        makeAdv({ id: 2, pos: { x: 200, y: 0 }, downed: false }),
      ],
    });

    interp.pushSnapshot(v0, [], 1000, 0);
    interp.pushSnapshot(v1, [{ tick: 11, kind: 10, v1: 1, v2: 0, v3: 0 }], 1100, 1);

    const pt = { x: 0, y: 0 };
    // Revived adventurer snaps to guild instead of sliding across map
    interp.adventurerPosition(v1.adventurers[0]!, 0.5, pt);
    expect(pt).toEqual({ x: 0, y: 0 });

    // Non-revived adventurer still interpolates normally
    interp.adventurerPosition(v1.adventurers[1]!, 0.5, pt);
    expect(pt).toEqual({ x: 150, y: 0 });
  });

  it("cuts interpolation on teleport distance jumps and multi-tick catch-up", () => {
    const interp = new SnapshotInterpolator(100);
    const v0 = makeView({
      tick: 0,
      enemies: [makeEnemy({ id: 10, pos: { x: 0, y: 0 } })],
    });
    const v1 = makeView({
      tick: 1,
      enemies: [makeEnemy({ id: 10, pos: { x: TELEPORT_CUT_DISTANCE + 500, y: 0 } })],
    });

    interp.pushSnapshot(v0, [], 1000, 0);
    interp.pushSnapshot(v1, [], 1100, 1);

    const pt = { x: 0, y: 0 };
    interp.enemyPosition(v1.enemies[0]!, 0.5, pt);
    expect(pt).toEqual({ x: TELEPORT_CUT_DISTANCE + 500, y: 0 });

    // Multi-tick catch-up forces alpha = 1 (snap)
    const v2 = makeView({
      tick: 6,
      enemies: [makeEnemy({ id: 10, pos: { x: TELEPORT_CUT_DISTANCE + 600, y: 0 } })],
    });
    interp.pushSnapshot(v2, [], 1600, 5);
    expect(interp.alphaAt(1600)).toBe(1);
    interp.enemyPosition(v2.enemies[0]!, 0.1, pt);
    expect(pt).toEqual({ x: TELEPORT_CUT_DISTANCE + 600, y: 0 });
  });

  it("moves between ticks in less time when they come faster (#132)", () => {
    const interp = new SnapshotInterpolator(100);
    interp.pushSnapshot(makeView({ tick: 0 }), [], 1000, 0);
    interp.pushSnapshot(makeView({ tick: 1 }), [], 1100, 1);
    expect(interp.alphaAt(1110)).toBeCloseTo(0.1);
    interp.setSpeed(4);
    expect(interp.alphaAt(1110)).toBeCloseTo(0.4);
    interp.setSpeed(1);
    expect(interp.alphaAt(1110)).toBeCloseTo(0.1);
  });

  it("records and expires hit pulses from presentation events", () => {
    const interp = new SnapshotInterpolator(100);
    const v1 = makeView({
      tick: 1,
      adventurers: [makeAdv({ id: 1, pos: { x: 10, y: 20 } })],
      enemies: [makeEnemy({ id: 10, pos: { x: 100, y: 200 } })],
    });
    interp.pushSnapshot(v1, [{ tick: 1, kind: 18, v1: 1, v2: 10, v3: 25 }], 1000, 1);

    const active = interp.activeHitPulses(1050);
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({
      kind: "adv_enemy",
      fromX: 10,
      fromY: 20,
      toX: 100,
      toY: 200,
    });

    expect(interp.activeHitPulses(1200)).toHaveLength(0);
  });
});

describe("formatGameTime", () => {
  it("formats simulation ticks as MM:SS.t", () => {
    expect(formatGameTime(0)).toBe("00:00.0");
    expect(formatGameTime(15)).toBe("00:01.5");
    expect(formatGameTime(600)).toBe("01:00.0");
    expect(formatGameTime(9000)).toBe("15:00.0");
  });
});

describe("web constants parity with @g-iolite/core", () => {
  it("matches core event kinds, map bounds, and default guide ring radii", () => {
    expect(EV_REVIVE_KIND).toBe(EV_REVIVE);
    expect(EV_ADV_HIT_KIND).toBe(EV_ADV_HIT);
    expect(EV_ADV_HIT_NEST_KIND).toBe(EV_ADV_HIT_NEST);
    expect(EV_ENEMY_HIT_KIND).toBe(EV_ENEMY_HIT);
    expect(WORLD_HALF_SIZE).toBe(MAP_HALF_SIZE);
    expect(NEST_RING_GUIDE_RADIUS).toBe(DEFAULT_TUNING.nest_ring_radius);
    expect(APEX_RING_GUIDE_RADIUS).toBe(DEFAULT_TUNING.apex_radius);
  });
});
