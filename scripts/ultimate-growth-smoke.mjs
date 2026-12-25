// #466: bounded same-seed technique MP trial; no production values adopted.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { CommandType, RULES_VERSION, createViewBuffer, newSim } from "@g-iolite/core";
import {
  APPRENTICE_GODDESS,
  BotKind,
  createRunBot,
  createUltimateGoddess,
  goddessSeeds,
  withGoddesses,
} from "@g-iolite/bots";
import { ultimateForJob } from "../packages/core/dist/ultimate.js";
import { resolveSetupPreset } from "@g-iolite/session";
import { botSeed, botSeedStr } from "@g-iolite/batch";
import { verifyReplay } from "../packages/batch/dist/replay.js";
import process from "node:process";

const base = resolveSetupPreset("jobs_gold_ultimate");
const jobs = base.squad_jobs;
const max = Object.fromEntries(jobs.map((job) => [job, 3]));
const hash = (x) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const cohort = [1, 101];
const bots = [BotKind.UltimateSkilledHuman, BotKind.ApprenticeAll];
const cases = [];
const started = Date.now();
for (const start of cohort) {
  for (const kind of bots) {
    for (const level of [0, 3]) {
      const setup = level === 0 ? base : { ...base, ultimate_levels: max };
      const seed = botSeed(1, kind);
      const samples = [];
      for (let runSeed = start; runSeed < start + 5; runSeed++) {
        // The stock ultimate_goddess_all uses DEFAULT_GODDESS, not apprentice.
        const seeds = goddessSeeds(seed, jobs.length);
        const bot =
          kind === BotKind.ApprenticeAll
            ? withGoddesses(
                null,
                jobs.map((_, i) => ({
                  squad: i + 1,
                  bot: createUltimateGoddess(
                    seeds[i],
                    { ...APPRENTICE_GODDESS, squad: i + 1 },
                    "situational",
                  ),
                })),
                true,
              )
            : createRunBot(kind, setup, seed);
        const sim = newSim({ seed: runSeed, setup });
        bot.useTerrain?.(sim.terrainView());
        const view = createViewBuffer();
        while (!sim.over()) sim.step(bot.act(sim.viewInto(view)));
        const result = sim.result();
        const replay = sim.replay();
        const verified = verifyReplay(replay).report;
        assert.equal(verified.status, "match");
        assert.deepEqual(verified.result, result);
        const technique = Object.fromEntries(
          jobs.map((j) => [
            j,
            {
              role: ultimateForJob(j).kind,
              casts: 0,
              targets: 0,
              effective_total: 0,
              rejected: {},
            },
          ]),
        );
        for (const u of result.record.ultimates ?? []) {
          const row = technique[u.job];
          row.casts++;
          row.targets += u.target_count;
          row.effective_total += u.effective_total;
        }
        for (const r of result.record.rejected) {
          if (r.type !== CommandType.Ultimate) continue;
          const input = replay.commands.filter((c) => c.tick === r.tick)[r.index];
          assert.equal(input.type, CommandType.Ultimate);
          const row = technique[jobs[input.squad - 1]];
          row.rejected[r.reason] = (row.rejected[r.reason] ?? 0) + 1;
        }
        assert.equal(
          replay.commands.filter((c) => c.type === CommandType.Ultimate).length,
          Object.values(technique).reduce(
            (n, row) => n + row.casts + Object.values(row.rejected).reduce((a, b) => a + b, 0),
            0,
          ),
        );
        samples.push({
          seed: runSeed,
          score: result.score,
          won: result.won,
          end_tick: result.end_tick,
          depth: result.depth,
          commands_accepted: result.record.commands_accepted,
          total_rejected: result.record.rejected.length,
          techniques: technique,
          result_hash: result.hash,
          replay_sha256: hash(replay),
        });
      }
      cases.push({
        seed_start: start,
        seed_count: 5,
        bot: kind,
        bot_seed_base: 1,
        effective_bot_seed: botSeedStr(1, kind),
        setup,
        level,
        samples,
      });
    }
  }
}
assert.equal(
  cases.reduce((n, c) => n + c.samples.length, 0),
  40,
);
process.stdout.write(JSON.stringify({ rules: RULES_VERSION, cases }, null, 2) + "\n");
process.stderr.write(`40 runs + 40 full replay matches in ${Date.now() - started} ms\n`);
