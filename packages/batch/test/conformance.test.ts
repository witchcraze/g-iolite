import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FORMAT_VERSION, RULES_VERSION, type Result } from "@g-iolite/core";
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
  rules_version: number;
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
  // Written before the growth section (#122); only `bots` is compared.
  summary: Omit<Summary, "growth">;
}

const fixturePath = resolve(import.meta.dirname, "../../../testdata/conformance/batch-runs.json");
const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as BatchConformanceFile;

describe("M1 batch conformance fixture (testdata/conformance/batch-runs.json)", () => {
  it("matches format_version, rules_version, and all 64-bit bot seeds bit-for-bit", () => {
    expect(fixture.format_version).toBe(FORMAT_VERSION);
    expect(
      fixture.rules_version,
      `batch-runs.json rules_version (${fixture.rules_version}) does not match core RULES_VERSION (${RULES_VERSION}); run "npm run conformance:update" after an intentional version bump`,
    ).toBe(RULES_VERSION);
    for (const bs of fixture.bot_seeds) {
      expect(botSeedStr(bs.bot_seed_base, bs.bot)).toBe(bs.bot_seed_str);
    }
  });

  it("matches all runs and summary bit-for-bit", () => {
    const gotRuns = executeSync(fixture.config);
    expect(gotRuns.length).toBe(fixture.runs.length);

    for (let i = 0; i < fixture.runs.length; i++) {
      const want = fixture.runs[i]!;
      const got = gotRuns[i]!;
      const msg = `batch-runs.json mismatch at rules_version=${RULES_VERSION} (${want.bot} seed=${want.seed}): if this rule change is intentional, bump RULES_VERSION in packages/core/src/result.ts and run "npm run conformance:update"`;
      expect(got.bot, msg).toBe(want.bot);
      expect(got.seed, msg).toBe(want.seed);
      expect(got.bot_seed, msg).toBe(want.bot_seed_str);
      expect(got.commands_per_minute, msg).toEqual(want.commands_per_minute);
      expect(got.max_commands_per_minute, msg).toBe(want.max_commands_per_minute);
      expect(got.cap_rejections, msg).toBe(want.cap_rejections);
      expect(got.result, msg).toEqual(want.result);
    }

    const gotSummary = summarize({ config: fixture.config, code_version: "conformance" }, gotRuns);
    expect(
      gotSummary.bots,
      `batch-runs.json summary mismatch at rules_version=${RULES_VERSION}: if this rule change is intentional, bump RULES_VERSION in packages/core/src/result.ts and run "npm run conformance:update"`,
    ).toEqual(fixture.summary.bots);
  }, 120_000);
});
