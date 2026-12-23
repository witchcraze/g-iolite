/** #112: reproducible paired-seed comparison using the three #110 configs. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Worker, isMainThread, parentPort } from "node:worker_threads";
import { createViewBuffer, newSim, type Setup } from "@g-iolite/core";
import {
  BotKind,
  DEFAULT_GODDESS,
  createGoddess,
  createGatherMix,
  createRunBot,
  goddessSeeds,
  withGoddesses,
  type Bot,
} from "@g-iolite/bots";
import { botSeed, parseConfigJson } from "@g-iolite/batch";

const KINDS = [
  BotKind.SkilledHuman,
  BotKind.SkilledMix,
  BotKind.GatherMixGoddess,
  BotKind.GoddessAll,
  BotKind.Reactive,
  "gather_mix_goddess_fast",
  "goddess_all_fast",
] as const;
type Kind = (typeof KINDS)[number];
interface Job {
  id: number;
  group: number;
  seed: number;
  setup: Setup;
  kind: Kind;
}
interface Trial {
  seed: number;
  score: number;
  length: number;
  won: boolean;
  hash: string;
}
interface Group {
  loot: number;
  kind: Kind;
  setup: Setup;
  trials: Trial[];
}

/** The fast comparison changes only reaction time and uses the SAME bot seed
 * as its corresponding default goddess. No changed kind or parameters enter the game. */
function build(kind: Kind, setup: Setup): Bot {
  if (kind === "gather_mix_goddess_fast") {
    const seed = botSeed(1, BotKind.GatherMixGoddess);
    const params = { ...DEFAULT_GODDESS, squad: 1, reactMinSeconds: 1, reactMaxSeconds: 2 };
    return withGoddesses(createGatherMix(), [{ squad: 1, bot: createGoddess(seed, params) }]);
  }
  if (kind === "goddess_all_fast") {
    const seeds = goddessSeeds(botSeed(1, BotKind.GoddessAll), setup.squad_jobs.length);
    return withGoddesses(
      null,
      seeds.map((s, i) => ({
        squad: i + 1,
        bot: createGoddess(s, {
          ...DEFAULT_GODDESS,
          squad: i + 1,
          reactMinSeconds: 1,
          reactMaxSeconds: 2,
        }),
      })),
    );
  }
  return createRunBot(kind, setup, botSeed(1, kind));
}

function play(job: Job): Trial {
  const sim = newSim({ seed: job.seed, setup: job.setup });
  const bot = build(job.kind, job.setup);
  const view = createViewBuffer();
  bot.useTerrain?.(sim.terrainView());
  while (!sim.over()) sim.step(bot.act(sim.viewInto(view)));
  const result = sim.result();
  return {
    seed: job.seed,
    score: result.score,
    length: result.end_tick,
    won: result.won,
    hash: result.hash,
  };
}

function percentile(values: readonly number[], percent: number): number {
  const ordered = [...values].sort((a, b) => a - b);
  return ordered[Math.max(0, Math.ceil((ordered.length * percent) / 100) - 1)]!;
}

interface WorkerReply {
  id: number;
  trial?: Trial;
  error?: string;
}

async function compare(count: number, workers: number, out: string): Promise<void> {
  if (
    !Number.isSafeInteger(count) ||
    count < 1 ||
    !Number.isSafeInteger(workers) ||
    workers < 1 ||
    out === ""
  )
    throw new Error(
      "usage: node scripts/compare-skilled.ts <seeds starting at 1> <workers> <new output directory>",
    );
  mkdirSync(out);
  const groups: Group[] = [];
  for (const loot of [150, 600, 2400]) {
    const cfg = parseConfigJson(
      readFileSync(
        new URL(`../packages/batch/configs/goddess-loot${loot}.json`, import.meta.url),
        "utf8",
      ),
    );
    if (cfg.setup === undefined || cfg.bot_seed !== 1)
      throw new Error("the #110 comparison setup is missing or has changed bot seed");
    for (const kind of KINDS) groups.push({ loot, kind, setup: cfg.setup, trials: [] });
  }
  const jobs = groups.flatMap((g, group) =>
    Array.from({ length: count }, (_, i): Job => ({
      id: group * count + i,
      group,
      seed: i + 1,
      setup: g.setup,
      kind: g.kind,
    })),
  );
  let at = 0;
  let done = 0;
  const start = performance.now();
  console.log(JSON.stringify({ count, workers, runs: jobs.length, bot_seed: 1, first_seed: 1 }));
  await new Promise<void>((resolve, reject) => {
    const pool = Array.from(
      { length: Math.min(jobs.length, workers) },
      () => new Worker(new URL(import.meta.url)),
    );
    let closed = false;
    const fail = (error: Error): void => {
      if (closed) return;
      closed = true;
      void Promise.all(pool.map((w) => w.terminate())).finally(() => reject(error));
    };
    const next = (w: Worker): void => {
      if (!closed && at < jobs.length) w.postMessage(jobs[at++]!);
    };
    for (const w of pool) {
      w.on("message", (msg: WorkerReply) => {
        if (closed) return;
        if (msg.error !== undefined || msg.trial === undefined) {
          fail(new Error(msg.error ?? "worker sent no trial"));
          return;
        }
        const job = jobs[msg.id]!;
        const g = groups[job.group]!;
        g.trials.push(msg.trial);
        done++;
        if (g.trials.length === count) {
          g.trials.sort((a, b) => a.seed - b.seed);
          const p50 = percentile(
            g.trials.map((r) => r.score),
            50,
          );
          writeFileSync(join(out, `${g.loot}-${g.kind}.json`), JSON.stringify(g.trials));
          console.log(
            JSON.stringify({
              done,
              total: jobs.length,
              sec: (performance.now() - start) / 1000,
              loot: g.loot,
              kind: g.kind,
              p50,
            }),
          );
        }
        if (done === jobs.length) {
          closed = true;
          void Promise.all(pool.map((w) => w.terminate())).then(() => resolve(), reject);
        } else {
          next(w);
        }
      });
      w.on("error", fail);
      w.on("exit", (code) => {
        if (!closed) fail(new Error(`worker exited prematurely (${code})`));
      });
      next(w);
    }
  });
  const report = groups.map((g) => {
    const human = groups.find((c) => c.loot === g.loot && c.kind === BotKind.SkilledHuman)!;
    const above = g.trials.filter((r, i) => r.score > human.trials[i]!.score).length;
    const won = g.trials.filter((r) => r.won).length;
    return {
      loot: g.loot,
      kind: g.kind,
      count,
      score_p50: percentile(
        g.trials.map((r) => r.score),
        50,
      ),
      score_p10: percentile(
        g.trials.map((r) => r.score),
        10,
      ),
      length_ticks_p50: percentile(
        g.trials.map((r) => r.length),
        50,
      ),
      above_human: above,
      above_human_percent: (100 * above) / count,
      survived: won,
      survived_percent: (100 * won) / count,
    };
  });
  writeFileSync(join(out, "summary.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report));
}

if (isMainThread) {
  const [count, workers, out = ""] = process.argv.slice(2);
  await compare(Number(count), Number(workers), out);
} else {
  parentPort!.on("message", (job: Job) => {
    try {
      parentPort!.postMessage({ id: job.id, trial: play(job) } satisfies WorkerReply);
    } catch (err) {
      parentPort!.postMessage({
        id: job.id,
        error: err instanceof Error ? (err.stack ?? err.message) : String(err),
      } satisfies WorkerReply);
    }
  });
}
