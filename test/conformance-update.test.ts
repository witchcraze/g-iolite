import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  FORMAT_VERSION,
  RULES_VERSION,
  defaultSetup,
  firstPlaySetup,
  runSim,
} from "@g-iolite/core";
import {
  buildCoreRunsData,
  updateConformanceDir,
  type CoreConformanceFile,
  type CoreSamplesFile,
} from "../scripts/update-conformance.js";

function makeMinimalCoreRuns(rulesVersion: number): CoreConformanceFile {
  const seed1Result = runSim({ seed: 1 }, []);
  return {
    format_version: FORMAT_VERSION,
    rules_version: rulesVersion,
    cases: [
      {
        name: "empty",
        seed: 1,
        config: { seed: 1 },
        inputs: [],
        expected: seed1Result,
      },
      {
        name: "gather",
        seed: 1,
        config: { seed: 1 },
        inputs: [],
        expected: seed1Result,
      },
    ],
  };
}

describe("conformance regeneration rules_version guard (0002 §3.5, #29)", () => {
  it("refuses to overwrite when an existing entry changes without bumping RULES_VERSION", () => {
    const file = makeMinimalCoreRuns(RULES_VERSION);
    file.cases[0] = {
      ...file.cases[0]!,
      expected: {
        ...file.cases[0]!.expected!,
        score: file.cases[0]!.expected!.score + 1,
      },
    };

    expect(() => buildCoreRunsData(file, RULES_VERSION)).toThrow(/bump RULES_VERSION/);
  });

  it("refuses to downgrade rules_version", () => {
    const file = makeMinimalCoreRuns(RULES_VERSION + 1);
    expect(() => buildCoreRunsData(file, RULES_VERSION)).toThrow(/cannot downgrade rules_version/);
  });

  it("rewrites files with the new version when RULES_VERSION is bumped", () => {
    const file = makeMinimalCoreRuns(RULES_VERSION);
    file.cases[0] = {
      ...file.cases[0]!,
      expected: {
        ...file.cases[0]!.expected!,
        score: file.cases[0]!.expected!.score + 1,
      },
    };

    const next = buildCoreRunsData(file, RULES_VERSION + 1);
    expect(next.rules_version).toBe(RULES_VERSION + 1);
    expect(next.cases[0]!.expected).toEqual(runSim({ seed: 1 }, []));
  });

  it("allows adding a new seed and regenerating without bumping RULES_VERSION when existing entries are unchanged", () => {
    const file = makeMinimalCoreRuns(RULES_VERSION);
    file.cases.push({
      name: "empty",
      seed: 99,
      config: { seed: 99 },
      inputs: [],
    });

    const next = buildCoreRunsData(file, RULES_VERSION);
    expect(next.rules_version).toBe(RULES_VERSION);
    expect(next.cases).toHaveLength(3);
    expect(next.cases[2]!.expected).toEqual(runSim({ seed: 99 }, []));
  });

  it("writes core-runs.json and samples.json atomically via updateConformanceDir", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "g-iolite-conformance-"));
    try {
      const coreRuns = makeMinimalCoreRuns(RULES_VERSION);
      coreRuns.cases.push({
        name: "empty",
        seed: 77,
        config: { seed: 77 },
        inputs: [],
      });

      const samples: CoreSamplesFile = {
        format_version: FORMAT_VERSION,
        rules_version: RULES_VERSION,
        default_setup: defaultSetup(),
        first_play_setup: firstPlaySetup(),
        config: { seed: 1 },
        commands: [],
        views: [],
        checkpoints: [],
        result: coreRuns.cases[0]!.expected!,
      };

      writeFileSync(path.join(dir, "core-runs.json"), JSON.stringify(coreRuns, null, 2));
      writeFileSync(path.join(dir, "samples.json"), JSON.stringify(samples, null, 2));

      // Same version fails because samples.json checkpoints/views do not match real run,
      // and core-runs.json must NOT be modified on failure.
      expect(() =>
        updateConformanceDir(dir, { currentRulesVersion: RULES_VERSION, includeBatch: false }),
      ).toThrow(/bump RULES_VERSION/);
      const untouchedCore = JSON.parse(
        readFileSync(path.join(dir, "core-runs.json"), "utf8"),
      ) as CoreConformanceFile;
      expect(untouchedCore.cases[2]!.expected).toBeUndefined();

      // Bumping version succeeds and writes both files with the new version.
      updateConformanceDir(dir, {
        currentRulesVersion: RULES_VERSION + 1,
        includeBatch: false,
      });
      const updatedCore = JSON.parse(
        readFileSync(path.join(dir, "core-runs.json"), "utf8"),
      ) as CoreConformanceFile;
      const updatedSamples = JSON.parse(
        readFileSync(path.join(dir, "samples.json"), "utf8"),
      ) as CoreSamplesFile;
      expect(updatedCore.rules_version).toBe(RULES_VERSION + 1);
      expect(updatedCore.cases[2]!.expected).toEqual(runSim({ seed: 77 }, []));
      expect(updatedSamples.rules_version).toBe(RULES_VERSION + 1);
      expect(updatedSamples.checkpoints.length).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
