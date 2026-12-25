import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  defaultSetup,
  firstStateSetup,
  newSim,
  RejectReason,
  RUN_TICKS,
  type Setup,
} from "@g-iolite/core";
import { runCli } from "../src/cli.js";
import { verifyReplay } from "../src/replay.js";
import { checkSetup } from "../src/batch.js";

function finished(seed: number, setup: Setup) {
  const sim = newSim({ seed, setup });
  sim.step([
    { tick: 0, type: "buy", squad: 1, node: "upgrade" },
    { tick: 0, type: "buy", squad: 1, node: "unknown" },
    { tick: 0, type: "run", squad: 1, point: { x: 0, y: 1 } },
  ]);
  while (!sim.over()) sim.step();
  const replay = sim.replay();
  return {
    result: sim.result(),
    replay: {
      ...replay,
      play_mode: "debug",
      command_sources: ["player", "player", "adjutant"],
      adjutant_log: [],
    },
  };
}

describe("finished replay verification", () => {
  for (const setup of [defaultSetup, firstStateSetup]) {
    for (let seed = 1; seed <= 10; seed++) {
      it(`${setup.name} seed ${seed}: all result fields and checkpoints match`, () => {
        const { replay, result } = finished(seed, setup());
        const { report, commands } = verifyReplay(JSON.parse(JSON.stringify(replay)));
        expect(report).toEqual({
          status: "match",
          expected_hash: replay.hash,
          actual_hash: replay.hash,
          differences: [],
          result,
        });
        expect(commands).toEqual(replay.commands);
        expect(result.record.rejected.some((r) => r.node === "unknown")).toBe(true);
      });
    }
  }

  it("accepts explicit guild attack trial setup and rejects invalid flags (#463)", () => {
    const setup = { ...defaultSetup(), nest_composition: true, guild_attack_trial: true };
    expect(() => checkSetup(setup, "trial")).not.toThrow();
    expect(() => checkSetup({ ...setup, guild_attack_trial: "true" }, "trial")).toThrow(
      /guild_attack_trial/,
    );
    expect(() => checkSetup({ ...setup, nest_composition: false }, "trial")).toThrow(
      /requires nest_composition/,
    );
  });

  it("preserves explicit empty-node ultimate rejection when verifying a debug replay", () => {
    const base = defaultSetup();
    const setup: Setup = {
      ...base,
      unlocked: { ...base.unlocked, jobs: [...base.unlocked.jobs, "knight"] },
      squad_jobs: ["knight", ...base.squad_jobs.slice(1)],
      start: [{ squad: 1, job: "knight" }],
      ultimate_jobs: ["knight"],
    };
    expect(() => checkSetup(setup, "trial")).not.toThrow();
    expect(() => checkSetup({ ...setup, ultimate_jobs: ["warrior"] }, "trial")).toThrow(
      /ultimate_jobs/,
    );
    const sim = newSim({ seed: 1, setup });
    sim.step([{ tick: 0, type: "ultimate", squad: 1, node: "" }]);
    while (!sim.over()) sim.step();
    const replay = sim.replay();
    expect(replay.commands[0]!.node).toBe("");
    expect(sim.result().record.rejected[0]!.reason).toBe(RejectReason.UltimateInvalidPayload);
    const verified = verifyReplay(JSON.parse(JSON.stringify({ ...replay, play_mode: "debug" })));
    expect(verified.report).toMatchObject({ status: "match", result: sim.result() });
    expect(verified.commands).toEqual(replay.commands);
    const stripped = verifyReplay({
      ...replay,
      commands: [{ tick: 0, type: "ultimate", squad: 1 }],
    });
    expect(stripped.report.status).toBe("mismatch");
  });

  it("distinguishes unchanged/mismatching/unsupported and malformed logs", async () => {
    const { replay, result } = finished(1, firstStateSetup());
    const flipped = (s: string) => `${s[0] === "0" ? "1" : "0"}${s.slice(1)}`;
    const dir = mkdtempSync(join(tmpdir(), "g-iolite-replay-"));
    const path = join(dir, "replay.json");
    const verifyCli = async (data: unknown, ...flags: string[]) => {
      writeFileSync(path, JSON.stringify(data));
      let stdout = "";
      let stderr = "";
      const exit = await runCli(["replay", "-input", path, ...flags], {
        stdout: (s) => {
          stdout += s;
        },
        stderr: (s) => {
          stderr += s;
        },
      });
      return { exit, stdout, stderr };
    };
    try {
      const ok = await verifyCli(replay);
      expect(ok.exit).toBe(0);
      expect(ok.stderr).toBe("");
      expect(JSON.parse(ok.stdout)).toMatchObject({ status: "match", result });
      expect((await verifyCli(replay, "-breakdown")).stdout).toContain("verification: match");
      for (const key of ["format_version", "rules_version"] as const) {
        const wrong = await verifyCli({ ...replay, [key]: replay[key] + 1, commands: null });
        expect(wrong.exit).toBe(1);
        expect(JSON.parse(wrong.stdout)).toEqual({
          status: "unverified",
          reason: key,
          recorded: replay[key] + 1,
          expected: replay[key],
        });
        const details = await verifyCli({ ...replay, [key]: replay[key] + 1 }, "-breakdown");
        expect(details.stdout).toContain("verification: unverified");
        expect(details.stdout).not.toContain("verification: mismatch");
      }
      const wrong = await verifyCli({ ...replay, hash: flipped(replay.hash) });
      expect(wrong.exit).toBe(1);
      expect(JSON.parse(wrong.stdout)).toMatchObject({
        status: "mismatch",
        actual_hash: result.hash,
      });
      const checkpoint = await verifyCli({
        ...replay,
        checkpoints: replay.checkpoints.map((c, i) =>
          i === 0 ? { ...c, hash: flipped(c.hash) } : c,
        ),
      });
      expect(JSON.parse(checkpoint.stdout)).toMatchObject({
        status: "mismatch",
        differences: ["checkpoint differs at tick 0"],
      });
      expect(checkpoint.exit).toBe(1);
      const content = await verifyCli({ ...replay, content_hash: flipped(replay.content_hash!) });
      expect(content.exit).toBe(1);
      expect(JSON.parse(content.stdout)).toMatchObject({
        status: "mismatch",
        differences: ["content_hash differs"],
      });
      // Commands after an early defeat are otherwise ignored by a headless run.
      expect(result.end_tick).toBeLessThan(RUN_TICKS);
      const extra = await verifyCli({
        ...replay,
        commands: [
          ...replay.commands,
          { tick: result.end_tick + 1, type: "buy", squad: 1, node: "upgrade" },
        ],
      });
      expect(extra.exit).toBe(1);
      expect(JSON.parse(extra.stdout)).toMatchObject({
        status: "mismatch",
        differences: ["unconsumed commands: 1"],
      });
      for (const invalid of [
        { ...replay, seed: -1 },
        { ...replay, setup: null },
        { ...replay, setup: {} },
        { ...replay, commands: [{ ...replay.commands[0], tick: 0.5 }] },
        { ...replay, commands: [{ ...replay.commands[0], tick: 1 }, replay.commands[0]] },
        { ...replay, checkpoints: [] },
      ]) {
        const rejected = await verifyCli(invalid);
        expect(rejected.exit).toBe(1);
        expect(rejected.stdout).toBe("");
        expect(rejected.stderr).toContain("unverified");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
