import { parentPort } from "node:worker_threads";
import { runSim, type Command, type Setup } from "@g-iolite/core";
import { BotKind, type FixedScript } from "@g-iolite/bots";
import {
  botSeed,
  fixedRunScript,
  fixedRunSetup,
  play,
  playFixed,
  runSetup,
  type BatchConfig,
  type Run,
} from "./batch.js";
import { runBlock, type RunBlock } from "./diversityRun.js";

export type WorkerTask =
  | {
      kind: "batch";
      cfg: BatchConfig;
      startIdx: number;
      endIdx: number;
    }
  | {
      kind: "evalCandidates";
      cands: { setup: Setup; script: FixedScript }[];
      seedStart: number;
      seedCount: number;
      startIdx: number;
      endIdx: number;
    }
  | {
      kind: "memoReplay";
      pairs: { setup: Setup; inputs: Command[]; dstSeed: number }[];
    }
  | {
      kind: "diversity";
      block: RunBlock;
    };

function handleTask(task: WorkerTask): unknown {
  switch (task.kind) {
    case "batch": {
      const { cfg, startIdx, endIdx } = task;
      const st = runSetup(cfg);
      const fSetup = fixedRunSetup(cfg);
      const fScript = fixedRunScript(cfg);
      const useCustomFixed = cfg.fixed_setup !== undefined || cfg.fixed_script !== undefined;
      const botSeeds = cfg.bots.map((k) => botSeed(cfg.bot_seed, k));
      const out: Run[] = [];
      for (let i = startIdx; i < endIdx; i++) {
        const bi = i % cfg.bots.length;
        const kind = cfg.bots[bi]!;
        const seed = cfg.seed_start + Math.trunc(i / cfg.bots.length);
        if (kind === BotKind.Fixed && useCustomFixed) {
          out.push(playFixed(fSetup, fScript, seed).run);
        } else {
          out.push(play(kind, st, seed, botSeeds[bi]!).run);
        }
      }
      return out;
    }
    case "evalCandidates": {
      const { cands, seedStart, seedCount, startIdx, endIdx } = task;
      const scores: number[] = [];
      for (let idx = startIdx; idx < endIdx; idx++) {
        const ci = Math.trunc(idx / seedCount);
        const si = idx % seedCount;
        const cand = cands[ci]!;
        const { run } = playFixed(cand.setup, cand.script, seedStart + si);
        scores.push(run.result.score);
      }
      return scores;
    }
    case "memoReplay": {
      const scores: number[] = [];
      for (const p of task.pairs) {
        const res = runSim({ seed: p.dstSeed, setup: p.setup }, p.inputs);
        scores.push(res.score);
      }
      return scores;
    }
    case "diversity":
      return runBlock(task.block);
  }
}

if (parentPort !== null) {
  parentPort.on("message", (msg: { taskIdx: number; task: WorkerTask }) => {
    try {
      const result = handleTask(msg.task);
      parentPort!.postMessage({ taskIdx: msg.taskIdx, result });
    } catch (err) {
      parentPort!.postMessage({
        taskIdx: msg.taskIdx,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}
