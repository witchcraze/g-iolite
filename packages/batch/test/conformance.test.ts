import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FORMAT_VERSION, type Result } from "@g-iolite/core";
import type { BotKindValue } from "@g-iolite/bots";
import {
  botSeedStr,
  executeSync,
  summarize,
  type BatchConfig,
  type Summary,
} from "../src/index.js";

interface BatchConformanceFile {
  format_version: number;
  config: BatchConfig;
  bot_seeds: {
    bot: BotKindValue;
    bot_seed_base: number;
    bot_seed_str: string;
  }[];
  runs: {
    bot: BotKindValue;
    seed: number;
    bot_seed_str: string;
    commands_per_minute: number[];
    max_commands_per_minute: number;
    cap_rejections: number;
    result: Result;
  }[];
  summary: Summary;
}

const fixturePath = resolve(import.meta.dirname, "../../../testdata/conformance/batch-runs.json");
const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as BatchConformanceFile;

describe("M1 batch conformance fixture (testdata/conformance/batch-runs.json)", () => {
  it("matches format_version and all 64-bit bot seeds bit-for-bit", () => {
    expect(fixture.format_version).toBe(FORMAT_VERSION);
    for (const bs of fixture.bot_seeds) {
      expect(botSeedStr(bs.bot_seed_base, bs.bot)).toBe(bs.bot_seed_str);
    }
  });

  it("matches all 70 runs (7 bots x 10 seeds) and summary bit-for-bit", () => {
    const gotRuns = executeSync(fixture.config);
    expect(gotRuns.length).toBe(fixture.runs.length);

    for (let i = 0; i < fixture.runs.length; i++) {
      const want = fixture.runs[i]!;
      const got = gotRuns[i]!;
      expect(got.bot).toBe(want.bot);
      expect(got.seed).toBe(want.seed);
      expect(got.bot_seed).toBe(want.bot_seed_str);
      expect(got.commands_per_minute).toEqual(want.commands_per_minute);
      expect(got.max_commands_per_minute).toBe(want.max_commands_per_minute);
      expect(got.cap_rejections).toBe(want.cap_rejections);
      expect(got.result).toEqual(want.result);
    }

    const gotSummary = summarize({ config: fixture.config, code_version: "conformance" }, gotRuns);
    expect(gotSummary.bots).toEqual(fixture.summary.bots);
  }, 120_000);
});
