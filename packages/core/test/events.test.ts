import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  EV_ADV_HIT,
  EV_ADV_HIT_NEST,
  EV_ARRIVE,
  EV_APEX_FORECAST,
  EV_COMMAND,
  EV_DEPTH,
  EV_DOWN,
  EV_ENEMY_HIT,
  EV_FALL,
  EV_KILL,
  EV_NEST_DESTROY,
  EV_NEST_FORECAST,
  EV_NEST_OPEN,
  EV_RECRUIT,
  EV_REJECT,
  EV_REVIVE,
  EV_SPAWN,
  EV_START,
  EV_WIN,
  EV_WINDOW,
  EV_ULTIMATE,
  EV_ULTIMATE_HIT,
  EV_ULTIMATE_HIT_NEST,
  EV_ULTIMATE_HEAL,
  FORMAT_VERSION,
  RULES_VERSION,
  defaultSetup,
  newSim,
  runSim,
  type Command,
  type Config,
  type EventKindValue,
  type Result,
  type TickCheckpoint,
} from "../src/index.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CONFORMANCE_DIR = resolve(HERE, "../../../testdata/conformance");

interface CoreSamplesFile {
  config: Config;
  commands: Command[];
  checkpoints: TickCheckpoint[];
}

interface CoreConformanceCase {
  name: string;
  seed: number;
  config: Config;
  inputs: Command[];
  expected: Result;
}

interface CoreConformanceFile {
  cases: CoreConformanceCase[];
}

function loadGatherSeed1(): { config: Config; inputs: Command[]; checkpoints: TickCheckpoint[] } {
  const samples = JSON.parse(
    readFileSync(resolve(CONFORMANCE_DIR, "samples.json"), "utf-8"),
  ) as CoreSamplesFile;
  const runsData = JSON.parse(
    readFileSync(resolve(CONFORMANCE_DIR, "core-runs.json"), "utf-8"),
  ) as CoreConformanceFile;
  const gatherSeed1 = runsData.cases.find((c) => c.name === "gather" && c.seed === 1);
  if (gatherSeed1 === undefined) {
    throw new Error("gather seed=1 not found in core-runs.json");
  }
  return { config: samples.config, inputs: gatherSeed1.inputs, checkpoints: samples.checkpoints };
}

function drive(cfg: Config, inputs: readonly Command[], sink?: Parameters<typeof newSim>[1]) {
  const sim = newSim(cfg, sink);
  let i = 0;
  while (!sim.over()) {
    const t = sim.tick();
    let j = i;
    while (j < inputs.length && inputs[j]!.tick === t) {
      j++;
    }
    sim.step(i === j ? [] : inputs.slice(i, j));
    i = j;
  }
  return sim;
}

describe("presentation event sink and minute checkpoints (#63)", () => {
  it("keeps existing EV_* numbers unchanged and appends presentation-only event kinds without collisions", () => {
    const ordered: (EventKindValue | undefined)[] = [
      EV_START,
      EV_NEST_FORECAST,
      EV_NEST_OPEN,
      EV_WINDOW,
      EV_SPAWN,
      EV_RECRUIT,
      EV_COMMAND,
      EV_REJECT,
      EV_DOWN,
      EV_REVIVE,
      EV_KILL,
      EV_NEST_DESTROY,
      EV_ARRIVE,
      EV_FALL,
      undefined, // 15 was the in-run job change (#267); no event may reuse it
      EV_APEX_FORECAST,
      EV_WIN,
      EV_ADV_HIT,
      EV_ADV_HIT_NEST,
      EV_ENEMY_HIT,
      EV_DEPTH,
      EV_ULTIMATE,
      EV_ULTIMATE_HIT,
      EV_ULTIMATE_HIT_NEST,
      EV_ULTIMATE_HEAL,
    ];
    for (let i = 0; i < ordered.length; i++) {
      expect(ordered[i]).toBe(i === 14 ? undefined : i + 1);
    }
  });

  it("produces identical result, hash, and checkpoints with and without an EventSink", () => {
    const { config, inputs, checkpoints } = loadGatherSeed1();

    const simNoSink = drive(config, inputs);
    const events: Array<[number, EventKindValue, number, number, number]> = [];
    const simWithSink = drive(config, inputs, (tick, kind, v1, v2, v3) => {
      events.push([tick, kind, v1, v2, v3]);
    });

    const resNoSink = simNoSink.result();
    const resWithSink = simWithSink.result();
    expect(resWithSink).toEqual(resNoSink);
    expect(simWithSink.checkpoints()).toEqual(simNoSink.checkpoints());
    expect(simWithSink.checkpoints()).toEqual(checkpoints);

    expect(events.length).toBeGreaterThan(0);
    expect(events[0]![0]).toBe(0);
    expect(events[0]![1]).toBe(EV_START);

    const seenKinds = new Set(events.map((e) => e[1]));
    expect(seenKinds.has(EV_ADV_HIT)).toBe(true);
    expect(seenKinds.has(EV_ENEMY_HIT)).toBe(true);
    expect(seenKinds.has(EV_KILL)).toBe(true);
    expect(seenKinds.has(EV_FALL) || seenKinds.has(EV_WIN)).toBe(true);

    for (const [tick, kind, v1, v2, v3] of events) {
      expect(tick).toBeGreaterThanOrEqual(0);
      if (kind === EV_ADV_HIT || kind === EV_ADV_HIT_NEST || kind === EV_ENEMY_HIT) {
        expect(v1).toBeGreaterThan(0);
        expect(v2).toBeGreaterThan(0);
        expect(v3).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it("emits EV_SPAWN once per enemy and does not tell which enemies detour (#204)", () => {
    interface SpawnedEnemy {
      id: number;
      kind: number;
      stage: number;
      detour: boolean;
    }
    const spawns: Array<{ tick: number; id: number; v2: number; v3: number }> = [];
    const sim = newSim({ seed: 1, setup: defaultSetup() }, (tick, kind, v1, v2, v3) => {
      if (kind === EV_SPAWN) {
        spawns.push({ tick, id: v1, v2, v3 });
      }
    });
    // Enemies as the core holds them after the tick they spawned in: the detour is
    // not in the View, so this reads the Sim state to know which ones detour.
    const enemies = (sim as unknown as { enemies: SpawnedEnemy[] }).enemies;
    const detours = new Map<number, boolean>();
    const wrong: string[] = [];
    while (!sim.over()) {
      const from = spawns.length;
      sim.step([]);
      for (const s of spawns.slice(from)) {
        const e = enemies.find((x) => x.id === s.id);
        if (e === undefined) continue; // Reached the guild or fell in the same tick.
        detours.set(e.id, e.detour);
        // Exactly what the comment on EV_SPAWN says, the same with and without a detour.
        if (s.v2 !== ((e.kind << 8) | e.stage) || s.v3 !== 0) {
          wrong.push(`enemy ${e.id} at tick ${s.tick}: v2=${s.v2} v3=${s.v3} detour=${e.detour}`);
        }
      }
    }

    // One event for each enemy, in the order of their ids.
    expect(spawns.map((s) => s.id)).toEqual(
      Array.from({ length: sim.result().record.spawned }, (_, i) => i + 1),
    );
    expect(wrong).toEqual([]);
    // The run has both sorts, so the checks above cover an enemy that detours.
    expect(new Set(detours.values())).toEqual(new Set([true, false]));
  });

  it("emits EV_ADV_HIT_NEST when adventurers strike a nest and supports setEventSink toggling", () => {
    const runsData = JSON.parse(
      readFileSync(resolve(CONFORMANCE_DIR, "core-runs.json"), "utf-8"),
    ) as CoreConformanceFile;
    // An attack case whose adventurers destroy a nest (which case depends on the terrain, #150).
    const nestCase = runsData.cases.find(
      (c) => c.name === "attack" && c.expected.record.nests_destroyed.length > 0,
    );
    expect(nestCase).toBeDefined();

    const sim = newSim(nestCase!.config);
    let nestHits = 0;
    let totalEventsWhileAttached = 0;
    let i = 0;
    while (!sim.over()) {
      const t = sim.tick();
      if (t === 100) {
        sim.setEventSink((_tick, kind) => {
          totalEventsWhileAttached++;
          if (kind === EV_ADV_HIT_NEST) {
            nestHits++;
          }
        });
      } else if (t === 5000) {
        sim.setEventSink(undefined);
      }
      let j = i;
      while (j < nestCase!.inputs.length && nestCase!.inputs[j]!.tick === t) {
        j++;
      }
      sim.step(i === j ? [] : nestCase!.inputs.slice(i, j));
      i = j;
    }

    expect(totalEventsWhileAttached).toBeGreaterThan(0);
    expect(nestHits).toBeGreaterThan(0);
    expect(sim.result()).toEqual(runSim(nestCase!.config, nestCase!.inputs));
  });

  it("builds a self-contained replay with minute checkpoints that reproduces the exact result", () => {
    const { config, inputs, checkpoints } = loadGatherSeed1();
    const sim = drive(config, inputs);
    const res = sim.result();
    const replay = sim.replay();

    expect(replay.format_version).toBe(FORMAT_VERSION);
    expect(replay.rules_version).toBe(RULES_VERSION);
    expect(replay.seed).toBe(config.seed);
    expect(replay.hash).toBe(res.hash);
    expect(replay.content_hash).toBeUndefined();
    expect(replay.checkpoints).toEqual(checkpoints);

    const replayed = runSim({ seed: replay.seed, setup: replay.setup }, replay.commands);
    expect(replayed).toEqual(res);

    // Mutating returned copies does not affect sim state.
    const cpCopy = sim.checkpoints();
    cpCopy.push({ tick: 99999, hash: "0000000000000000" });
    expect(sim.checkpoints()).toEqual(checkpoints);
    // The recorded inputs may go past the tick the guild fell; those never run.
    const applied = inputs.filter((c) => c.tick <= res.end_tick).length;
    expect(replay.commands.length).toBe(applied);
    replay.commands.push({ tick: 0, type: "move", squad: 1, point: { x: 0, y: 0 } });
    expect(sim.replay().commands.length).toBe(applied);
  });

  it("preserves no_boss and tuning overrides in replay().setup for lossless round-trips", () => {
    const cfg: Config = {
      seed: 1,
      setup: {
        ...defaultSetup(),
        no_boss: true,
        tuning: { apex_forecast_ticks: 10, apex_start_count: 2 },
      },
    };
    const sim = drive(cfg, []);
    const res = sim.result();
    const replay = sim.replay();

    expect(replay.setup.no_boss).toBe(true);
    expect(replay.setup.tuning).toEqual({ apex_forecast_ticks: 10, apex_start_count: 2 });
    expect(replay.content_hash).toBe(res.content_hash);

    const replayed = runSim({ seed: replay.seed, setup: replay.setup }, replay.commands);
    expect(replayed).toEqual(res);
  });
});
