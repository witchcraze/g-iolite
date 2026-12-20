import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  FORMAT_VERSION,
  RULES_VERSION,
  defaultSetup,
  firstPlaySetup,
  newSim,
  runSim,
  type Command,
  type Config,
  type Result,
  type Setup,
  type View,
} from "../src/index.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CONFORMANCE_DIR = resolve(HERE, "../../../testdata/conformance");

interface CoreConformanceCase {
  name: string;
  seed: number;
  config: Config;
  inputs: Command[];
  expected: Result;
}

interface CoreConformanceFile {
  format_version: number;
  rules_version: number;
  cases: CoreConformanceCase[];
}

interface TickCheckpoint {
  tick: number;
  hash: string;
}

interface RawView extends Omit<View, "markers" | "nests" | "enemies" | "adventurers"> {
  markers: View["markers"] | null;
  nests: View["nests"] | null;
  enemies: View["enemies"] | null;
  adventurers: View["adventurers"] | null;
}

interface CoreSamplesFile {
  format_version: number;
  rules_version: number;
  default_setup: Setup;
  first_play_setup: Setup;
  config: Config;
  commands: Command[];
  views: RawView[];
  checkpoints: TickCheckpoint[];
  result: Result;
}

function normalizeView(v: RawView): View {
  return {
    ...v,
    nests: v.nests ?? [],
    markers: v.markers ?? [],
    enemies: v.enemies ?? [],
    adventurers: v.adventurers ?? [],
  };
}

describe("M1 core conformance fixtures", () => {
  const runsData = JSON.parse(
    readFileSync(resolve(CONFORMANCE_DIR, "core-runs.json"), "utf-8"),
  ) as CoreConformanceFile;

  it("matches format_version, rules_version, and contains all baseline cases", () => {
    expect(runsData.format_version).toBe(FORMAT_VERSION);
    expect(
      runsData.rules_version,
      `core-runs.json rules_version (${runsData.rules_version}) does not match core RULES_VERSION (${RULES_VERSION}); run "npm run conformance:update" after an intentional version bump`,
    ).toBe(RULES_VERSION);
    expect(runsData.cases.length).toBeGreaterThanOrEqual(60);
  });

  for (const c of runsData.cases) {
    it(`matches expected result bit-for-bit: ${c.name} seed=${c.seed}`, () => {
      const got = runSim(c.config, c.inputs);
      expect(
        got,
        `core-runs.json mismatch at rules_version=${RULES_VERSION} (${c.name} seed=${c.seed}): if this rule change is intentional, bump RULES_VERSION in packages/core/src/result.ts and run "npm run conformance:update"`,
      ).toEqual(c.expected);
    });
  }

  it("matches samples.json rules_version, setups, checkpoints, views, and final result", () => {
    const samples = JSON.parse(
      readFileSync(resolve(CONFORMANCE_DIR, "samples.json"), "utf-8"),
    ) as CoreSamplesFile;

    expect(samples.format_version).toBe(FORMAT_VERSION);
    expect(
      samples.rules_version,
      `samples.json rules_version (${samples.rules_version}) does not match core RULES_VERSION (${RULES_VERSION}); run "npm run conformance:update" after an intentional version bump`,
    ).toBe(RULES_VERSION);
    expect(defaultSetup()).toEqual(samples.default_setup);
    expect(firstPlaySetup()).toEqual(samples.first_play_setup);

    // Build inputs from core-runs.json ("gather" seed 1) matching buildCoreSamples in Go.
    const gatherSeed1 = runsData.cases.find((c) => c.name === "gather" && c.seed === 1);
    expect(gatherSeed1).toBeDefined();
    const inputs = gatherSeed1!.inputs;

    const sim = newSim(samples.config);
    const views: View[] = [];
    const checkpoints: TickCheckpoint[] = [];
    let recordedForecast = false;
    let recordedBoss = false;
    let idx = 0;

    while (!sim.over()) {
      const v = sim.view();
      if (v.tick === 0 || v.tick === 3600) {
        views.push(v);
      } else if (!recordedForecast && v.boss !== undefined && !v.boss.present) {
        views.push(v);
        recordedForecast = true;
      } else if (!recordedBoss && v.boss !== undefined && v.boss.present) {
        views.push(v);
        recordedBoss = true;
      }
      if (v.tick % 600 === 0) {
        checkpoints.push({ tick: v.tick, hash: sim.stateHashHex() });
      }
      const start = idx;
      while (idx < inputs.length && inputs[idx]!.tick === v.tick) {
        idx++;
      }
      sim.step(start === idx ? [] : inputs.slice(start, idx));
    }

    const res = sim.result();
    checkpoints.push({ tick: res.end_tick, hash: res.hash });

    const mismatchMsg = `samples.json mismatch at rules_version=${RULES_VERSION}: if this rule change is intentional, bump RULES_VERSION in packages/core/src/result.ts and run "npm run conformance:update"`;
    expect(checkpoints, mismatchMsg).toEqual(samples.checkpoints);
    expect(views, mismatchMsg).toEqual(samples.views.map(normalizeView));
    expect(res, mismatchMsg).toEqual(samples.result);

    // Replaying recorded sim.inputs() reproduces the exact same result.
    const replayed = runSim(samples.config, sim.inputs());
    expect(replayed).toEqual(res);
  });
});
