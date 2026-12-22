import {
  CommandType,
  MAP_HALF_SIZE,
  NodeName,
  RUN_TICKS,
  defaultSetup,
  resolveTuning,
  runSim,
  squadCount,
  validateSetup,
  type Command,
  type Setup,
  type Unlocked,
} from "@g-iolite/core";
import {
  BotKind,
  defaultFixedScript,
  type FixedScript,
  type ScriptBuy,
  type ScriptMove,
} from "@g-iolite/bots";
import { botSeed, checkSetup, play, playFixed } from "./batch.js";
import { runInWorkerPool } from "./pool.js";
import { distOf, type Dist } from "./summary.js";

export interface SearchConfig {
  /** The setup to search for; the default one when left out. */
  setup?: Setup;
  train_seed_start: number;
  train_seed_count: number;
  search_seed: number;
  budget: number;
}

export interface SearchResult {
  config: SearchConfig;
  best_setup: Setup;
  best_script: FixedScript;
  best_median_score: number;
  best_mean_x100: number;
  evaluated: number;
  best_at_minus_200: number;
  last_200_gain: number;
}

interface FixedCandidate {
  setup: Setup;
  script: FixedScript;
}

interface EvaluatedCandidate {
  cand: FixedCandidate;
  median: number;
  mean: number;
}

const MASK_64 = 0xffffffffffffffffn;

/**
 * SearchRng matches Go's batch/search.go searchRNG (SplitMix64) bit-for-bit.
 * BigInt is permitted in packages/batch (outside core and bots, rule 02 §2).
 */
export class SearchRng {
  private state: bigint;

  constructor(seed: number | bigint) {
    this.state = BigInt(seed) & MASK_64;
  }

  next(): bigint {
    this.state = (this.state + 0x9e3779b97f4a7c15n) & MASK_64;
    let z = this.state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK_64;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK_64;
    return (z ^ (z >> 31n)) & MASK_64;
  }

  intn(n: number): number {
    if (n <= 1) {
      return 0;
    }
    return Number(this.next() % BigInt(n));
  }

  int32Range(lo: number, hi: number): number {
    if (hi <= lo) {
      return lo;
    }
    return lo + Number(this.next() % BigInt(hi - lo + 1));
  }
}

export function validateSearchConfig(cfg: SearchConfig): void {
  if (!Number.isSafeInteger(cfg.train_seed_count) || cfg.train_seed_count <= 0) {
    throw new Error("batch: search: train_seed_count must be positive");
  }
  if (!Number.isSafeInteger(cfg.train_seed_start) || cfg.train_seed_start < 0) {
    throw new Error("batch: search: train_seed_start must be a non-negative safe integer");
  }
  if (!Number.isSafeInteger(cfg.train_seed_start + cfg.train_seed_count - 1)) {
    throw new Error("batch: search: train seed range overflows");
  }
  if (!Number.isSafeInteger(cfg.budget) || cfg.budget <= 0) {
    throw new Error("batch: search: budget must be positive");
  }
  const errors = validateSetup(cfg.setup ?? defaultSetup());
  if (errors.length > 0) {
    throw new Error(`batch: search: ${errors.join("; ")}`);
  }
}

function cloneScript(s: FixedScript): FixedScript {
  return {
    moves: (s.moves ?? []).map((m) => ({
      tick: m.tick,
      squad: m.squad,
      type: m.type,
      point: { x: m.point.x, y: m.point.y },
    })),
    buys: (s.buys ?? []).map((b) =>
      b.job !== undefined
        ? { squad: b.squad, node: b.node, job: b.job }
        : { squad: b.squad, node: b.node },
    ),
  };
}

export function setupFromUnlocked(u: Unlocked): Setup {
  const def = defaultSetup();
  const squadJobs = def.squad_jobs.map((job, q) =>
    u.jobs.includes(job) ? job : u.jobs[q % u.jobs.length]!,
  );
  const start = def.start.map((m) => ({
    squad: m.squad,
    job: u.jobs.includes(m.job) ? m.job : u.jobs[0]!,
  }));
  const abilities = def.abilities
    .filter((ja) => u.jobs.includes(ja.job) && u.abilities.includes(ja.ability))
    .map((ja) => ({ job: ja.job, ability: ja.ability }));
  return {
    unlocked: {
      jobs: u.jobs.slice(),
      abilities: u.abilities.slice(),
    },
    squad_jobs: squadJobs,
    start,
    abilities,
  };
}

/**
 * searchBase is the setup every candidate shares. The search picks the squads'
 * jobs and the abilities, starting from the default ones; everything else is
 * a condition of the runs and stays as it is in the setup searched for.
 */
function searchBase(st: Setup): Setup {
  const loadout = setupFromUnlocked(st.unlocked);
  return structuredClone({
    ...st,
    squad_jobs: loadout.squad_jobs.slice(0, squadCount(st)),
    abilities: loadout.abilities,
  });
}

/**
 * conditionDiff names the conditions of a run (everything in a setup but the
 * loadout a search picks) in which two setups differ.
 */
export function conditionDiff(a: Setup, b: Setup): string[] {
  const sorted = (l: readonly string[] | undefined): string | undefined =>
    l && [...l].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)).join(",");
  // Spread first, so a field added to Setup later is compared too.
  const conditions = (st: Setup): Record<string, unknown> => ({
    ...st,
    squad_jobs: squadCount(st),
    abilities: undefined,
    unlocked: [sorted(st.unlocked.jobs), sorted(st.unlocked.abilities)],
    start: st.start.map((m) => [m.squad, m.job]),
    enemy_kinds: sorted(st.enemy_kinds),
    apex_kinds: sorted(st.apex_kinds),
    no_boss: st.no_boss === true,
    tuning: resolveTuning(st.tuning).contentHash,
  });
  const ca = conditions(a);
  const cb = conditions(b);
  return Object.keys({ ...ca, ...cb })
    .filter((key) => JSON.stringify(ca[key]) !== JSON.stringify(cb[key]))
    .map((key) => (key === "squad_jobs" ? "number of squads" : key));
}

function initialCandidates(base: Setup): FixedCandidate[] {
  const cands: FixedCandidate[] = [
    { setup: structuredClone(base), script: defaultFixedScript() },
    {
      setup: structuredClone(base),
      script: {
        moves: [],
        buys: [
          { squad: 1, node: NodeName.Recruit },
          { squad: 1, node: NodeName.Upgrade },
          { squad: 1, node: NodeName.Recruit },
          { squad: 1, node: NodeName.Upgrade },
        ],
      },
    },
    {
      setup: structuredClone(base),
      script: {
        moves: [],
        buys: [
          { squad: 1, node: NodeName.Recruit },
          { squad: 2, node: NodeName.Recruit },
          { squad: 3, node: NodeName.Recruit },
          { squad: 4, node: NodeName.Recruit },
          { squad: 1, node: NodeName.Upgrade },
          { squad: 2, node: NodeName.Upgrade },
          { squad: 3, node: NodeName.Upgrade },
          { squad: 4, node: NodeName.Upgrade },
          { squad: 3, node: NodeName.Upgrade },
          { squad: 4, node: NodeName.Upgrade },
        ],
      },
    },
  ];
  if (base.unlocked.jobs.includes("mage")) {
    cands.push({
      setup: structuredClone(base),
      script: {
        moves: [],
        buys: [
          { squad: 1, node: NodeName.Recruit },
          { squad: 1, node: NodeName.Upgrade },
          { squad: 1, node: NodeName.Recruit },
          { squad: 1, node: NodeName.JobChange, job: "mage" },
          { squad: 3, node: NodeName.Recruit },
          { squad: 3, node: NodeName.Upgrade },
          { squad: 4, node: NodeName.Recruit },
          { squad: 4, node: NodeName.Upgrade },
        ],
      },
    });
  }
  return cands;
}

function randomBuy(rng: SearchRng, base: Setup): ScriptBuy {
  const u = base.unlocked;
  const sq = 1 + rng.intn(squadCount(base));
  const r = rng.intn(10);
  if (r < 4) {
    return { squad: sq, node: NodeName.Recruit };
  }
  if (r < 9 || u.jobs.length < 2) {
    return { squad: sq, node: NodeName.Upgrade };
  }
  return { squad: sq, node: NodeName.JobChange, job: u.jobs[rng.intn(u.jobs.length)]! };
}

function randomMove(rng: SearchRng, base: Setup): ScriptMove {
  const type = rng.intn(3) === 0 ? CommandType.Move : CommandType.Run;
  const point =
    rng.intn(3) === 0
      ? { x: 0, y: 0 }
      : { x: rng.int32Range(-10000, 10000), y: rng.int32Range(-10000, 10000) };
  return {
    tick: rng.int32Range(300, RUN_TICKS - 300),
    squad: 1 + rng.intn(squadCount(base)),
    type,
    point,
  };
}

export interface Loadout {
  readonly squad_jobs: Setup["squad_jobs"];
  readonly abilities: Setup["abilities"];
}

/** randomLoadout draws the setup part of a candidate; the diversity check (#117) shares it. */
export function randomLoadout(rng: SearchRng, u: Unlocked): Loadout {
  const squadJobs: [string, string, string, string] = [
    u.jobs[rng.intn(u.jobs.length)]!,
    u.jobs[rng.intn(u.jobs.length)]!,
    u.jobs[rng.intn(u.jobs.length)]!,
    u.jobs[rng.intn(u.jobs.length)]!,
  ];
  const abilities: { job: string; ability: string }[] = [];
  if (u.abilities.length > 0) {
    for (const job of u.jobs) {
      if (rng.intn(10) < 9) {
        const ab = u.abilities[rng.intn(u.abilities.length)]!;
        abilities.push({ job, ability: ab });
      }
    }
  }
  return { squad_jobs: squadJobs, abilities };
}

function randomCandidate(rng: SearchRng, base: Setup): FixedCandidate {
  const loadout = randomLoadout(rng, base.unlocked);
  const buyLen = 8 + rng.intn(9);
  const buys: ScriptBuy[] = [];
  for (let i = 0; i < buyLen; i++) {
    buys.push(randomBuy(rng, base));
  }
  const moveLen = rng.intn(5);
  const moves: ScriptMove[] = [];
  for (let i = 0; i < moveLen; i++) {
    moves.push(randomMove(rng, base));
  }
  return {
    setup: {
      ...structuredClone(base),
      squad_jobs: loadout.squad_jobs.slice(0, squadCount(base)),
      abilities: loadout.abilities,
    },
    script: { moves, buys },
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function mutateCandidate(rng: SearchRng, base: Setup, p: FixedCandidate): FixedCandidate {
  const u = base.unlocked;
  const setup = structuredClone(p.setup);
  const squadJobs = setup.squad_jobs.slice();
  const abilities = setup.abilities.map((a) => ({ job: a.job, ability: a.ability }));
  const moves: {
    tick: number;
    squad: number;
    type: ScriptMove["type"];
    point: { x: number; y: number };
  }[] = (p.script.moves ?? []).map((m) => ({
    tick: m.tick,
    squad: m.squad,
    type: m.type,
    point: { x: m.point.x, y: m.point.y },
  }));
  const buys: ScriptBuy[] = (p.script.buys ?? []).map((b) =>
    b.job !== undefined
      ? { squad: b.squad, node: b.node, job: b.job }
      : { squad: b.squad, node: b.node },
  );

  const ops = 1 + rng.intn(3);
  for (let op = 0; op < ops; op++) {
    switch (rng.intn(6)) {
      case 0: {
        const q = rng.intn(squadJobs.length);
        squadJobs[q] = u.jobs[rng.intn(u.jobs.length)]!;
        break;
      }
      case 1: {
        if (u.abilities.length === 0) {
          continue;
        }
        const job = u.jobs[rng.intn(u.jobs.length)]!;
        const ab = u.abilities[rng.intn(u.abilities.length)]!;
        let replaced = false;
        for (let i = 0; i < abilities.length; i++) {
          if (abilities[i]!.job === job) {
            abilities[i]!.ability = ab;
            replaced = true;
            break;
          }
        }
        if (!replaced) {
          abilities.push({ job, ability: ab });
        }
        break;
      }
      case 2: {
        if (buys.length === 0) {
          buys.push(randomBuy(rng, base));
        } else {
          buys[rng.intn(buys.length)] = randomBuy(rng, base);
        }
        break;
      }
      case 3: {
        if (buys.length < 20 && (buys.length <= 4 || rng.intn(2) === 0)) {
          const pos = rng.intn(buys.length + 1);
          buys.splice(pos, 0, randomBuy(rng, base));
        } else if (buys.length > 4) {
          const pos = rng.intn(buys.length);
          buys.splice(pos, 1);
        }
        break;
      }
      case 4: {
        if (buys.length >= 2) {
          const i = rng.intn(buys.length);
          const j = rng.intn(buys.length);
          const tmp = buys[i]!;
          buys[i] = buys[j]!;
          buys[j] = tmp;
        }
        break;
      }
      case 5: {
        if (moves.length === 0 || (moves.length < 8 && rng.intn(3) === 0)) {
          const rm = randomMove(rng, base);
          moves.push({
            tick: rm.tick,
            squad: rm.squad,
            type: rm.type,
            point: { x: rm.point.x, y: rm.point.y },
          });
        } else if (rng.intn(3) === 0) {
          const pos = rng.intn(moves.length);
          moves.splice(pos, 1);
        } else {
          const m = moves[rng.intn(moves.length)]!;
          m.tick = clamp(m.tick + rng.int32Range(-600, 600), 100, RUN_TICKS - 100);
          m.point.x = clamp(m.point.x + rng.int32Range(-1500, 1500), -MAP_HALF_SIZE, MAP_HALF_SIZE);
          m.point.y = clamp(m.point.y + rng.int32Range(-1500, 1500), -MAP_HALF_SIZE, MAP_HALF_SIZE);
        }
        break;
      }
    }
  }

  return {
    setup: { ...setup, squad_jobs: squadJobs, abilities },
    script: { moves, buys },
  };
}

function betterEval(a: EvaluatedCandidate, b: EvaluatedCandidate): boolean {
  if (a.median !== b.median) {
    return a.median > b.median;
  }
  return a.mean > b.mean;
}

async function evaluateCandidates(
  cands: readonly FixedCandidate[],
  seedStart: number,
  seedCount: number,
  workers: number,
): Promise<EvaluatedCandidate[]> {
  const total = cands.length * seedCount;
  const w = Math.max(1, Math.min(Math.trunc(workers), total));
  let scores: number[];

  if (w <= 1) {
    scores = new Array<number>(total).fill(0);
    for (let idx = 0; idx < total; idx++) {
      const ci = Math.trunc(idx / seedCount);
      const si = idx % seedCount;
      const cand = cands[ci]!;
      const { run } = playFixed(cand.setup, cand.script, seedStart + si);
      scores[idx] = run.result.score;
    }
  } else {
    const chunkCount = Math.min(total, w * 4);
    const baseChunk = Math.trunc(total / chunkCount);
    const rem = total % chunkCount;
    const tasks: {
      kind: "evalCandidates";
      cands: FixedCandidate[];
      seedStart: number;
      seedCount: number;
      startIdx: number;
      endIdx: number;
    }[] = [];
    const candArr = cands.slice();
    let cursor = 0;
    for (let c = 0; c < chunkCount; c++) {
      const size = baseChunk + (c < rem ? 1 : 0);
      tasks.push({
        kind: "evalCandidates",
        cands: candArr,
        seedStart,
        seedCount,
        startIdx: cursor,
        endIdx: cursor + size,
      });
      cursor += size;
    }
    const chunks = await runInWorkerPool<(typeof tasks)[number], number[]>(tasks, w);
    scores = [];
    for (const ch of chunks) {
      for (const sc of ch) {
        scores.push(sc);
      }
    }
  }

  const out: EvaluatedCandidate[] = [];
  for (let ci = 0; ci < cands.length; ci++) {
    const slice = scores.slice(ci * seedCount, (ci + 1) * seedCount);
    const d = distOf(slice);
    let sum = 0;
    for (const v of slice) {
      sum += v;
    }
    out.push({
      cand: cands[ci]!,
      median: d.p50,
      mean: Math.trunc((sum * 100) / slice.length),
    });
  }
  return out;
}

/**
 * searchFixed searches for the best (Setup, FixedScript) pair over the
 * training seed range within cfg.budget evaluations. Deterministic across any
 * worker count >= 1.
 */
export async function searchFixed(cfg: SearchConfig, workers = 1): Promise<SearchResult> {
  validateSearchConfig(cfg);
  const base = searchBase(cfg.setup ?? defaultSetup());
  const rng = new SearchRng(cfg.search_seed);

  const genSize = 20;
  const eliteCount = 4;

  let elites: EvaluatedCandidate[] = [];
  let best: EvaluatedCandidate | undefined;
  let evaluated = 0;
  const checkpointEval = Math.max(cfg.budget - 200, 0);
  let bestAtMinus200 = 0;
  let recordedCheckpoint = false;

  while (evaluated < cfg.budget) {
    const batchN = Math.min(genSize, cfg.budget - evaluated);
    const cands: FixedCandidate[] = [];
    if (evaluated === 0) {
      const seeds = initialCandidates(base);
      for (let i = 0; i < batchN; i++) {
        if (i < seeds.length) {
          cands.push(seeds[i]!);
        } else {
          cands.push(randomCandidate(rng, base));
        }
      }
    } else {
      for (let i = 0; i < batchN; i++) {
        if (i === batchN - 1 && batchN >= 4) {
          cands.push(randomCandidate(rng, base));
        } else {
          const parent = elites[rng.intn(elites.length)]!.cand;
          cands.push(mutateCandidate(rng, base, parent));
        }
      }
    }

    const results = await evaluateCandidates(
      cands,
      cfg.train_seed_start,
      cfg.train_seed_count,
      workers,
    );
    for (const ev of results) {
      evaluated++;
      if (best === undefined || betterEval(ev, best)) {
        best = ev;
      }
      if (!recordedCheckpoint && evaluated >= checkpointEval) {
        bestAtMinus200 = best.median;
        recordedCheckpoint = true;
      }
    }

    const pool = elites.concat(results);
    const indexed = pool.map((ev, idx) => ({ ev, idx }));
    indexed.sort((a, b) => {
      if (betterEval(a.ev, b.ev)) {
        return -1;
      }
      if (betterEval(b.ev, a.ev)) {
        return 1;
      }
      return a.idx - b.idx;
    });
    elites = indexed.slice(0, eliteCount).map((item) => item.ev);
  }

  if (best === undefined) {
    throw new Error("batch: search: no candidates evaluated");
  }
  if (!recordedCheckpoint) {
    bestAtMinus200 = best.median;
  }

  return {
    config: cfg,
    best_setup: structuredClone(best.cand.setup),
    best_script: cloneScript(best.cand.script),
    best_median_score: best.median,
    best_mean_x100: best.mean,
    evaluated,
    best_at_minus_200: bestAtMinus200,
    last_200_gain: best.median - bestAtMinus200,
  };
}

export interface MemorizationConfig {
  source_seed_start: number;
  source_seed_count: number;
  bot_seed: number;
  search_seed: number;
  per_seed_budget: number;
  setup?: Setup;
}

export interface MemorizationResult {
  config: MemorizationConfig;
  source_seeds: number;
  replay_pairs: number;
  orig_score: Dist;
  replay_score: Dist;
  drop_pct_x10: Dist;
  pass: boolean;
}

export async function runMemorization(
  cfg: MemorizationConfig,
  workers = 1,
): Promise<MemorizationResult> {
  if (!Number.isSafeInteger(cfg.source_seed_count) || cfg.source_seed_count < 2) {
    throw new Error("batch: memorization: source_seed_count must be at least 2");
  }
  const setup = cfg.setup ?? defaultSetup();
  checkSetup(setup, "batch: memorization: setup");

  const logs: { seed: number; setup: Setup; inputs: Command[]; score: number }[] = [];

  for (let i = 0; i < cfg.source_seed_count; i++) {
    const s = cfg.source_seed_start + i;
    let bestSetup = setup;
    let bestInputs: Command[] = [];
    let bestScore = -1;

    for (const kind of [BotKind.Reactive, BotKind.ReactiveFull] as const) {
      const { run, inputs } = play(kind, setup, s, botSeed(cfg.bot_seed, kind));
      if (run.result.score > bestScore) {
        bestScore = run.result.score;
        bestSetup = setup;
        bestInputs = inputs;
      }
    }

    if (cfg.per_seed_budget > 0) {
      const derivedSeed =
        (BigInt(cfg.search_seed) ^ ((BigInt(s) * 0x9e3779b97f4a7c15n) & MASK_64)) & MASK_64;
      const sr = await searchFixed(
        {
          setup,
          train_seed_start: s,
          train_seed_count: 1,
          search_seed: Number(derivedSeed & 0x1fffffffffffffn),
          budget: cfg.per_seed_budget,
        },
        workers,
      );
      const { run, inputs } = playFixed(sr.best_setup, sr.best_script, s);
      if (run.result.score > bestScore) {
        bestScore = run.result.score;
        bestSetup = sr.best_setup;
        bestInputs = inputs;
      }
    }

    logs.push({ seed: s, setup: bestSetup, inputs: bestInputs, score: bestScore });
  }

  const pairs: { src: number; dst: number }[] = [];
  for (let i = 0; i < cfg.source_seed_count; i++) {
    for (let j = 0; j < cfg.source_seed_count; j++) {
      if (i !== j) {
        pairs.push({ src: i, dst: j });
      }
    }
  }

  const w = Math.max(1, Math.min(Math.trunc(workers), pairs.length));
  let replayScores: number[];
  if (w <= 1) {
    replayScores = pairs.map((p) => {
      const src = logs[p.src]!;
      const dstSeed = logs[p.dst]!.seed;
      return runSim({ seed: dstSeed, setup: src.setup }, src.inputs).score;
    });
  } else {
    const chunkCount = Math.min(pairs.length, w * 4);
    const baseChunk = Math.trunc(pairs.length / chunkCount);
    const rem = pairs.length % chunkCount;
    const tasks: {
      kind: "memoReplay";
      pairs: { setup: Setup; inputs: Command[]; dstSeed: number }[];
    }[] = [];
    let cursor = 0;
    for (let c = 0; c < chunkCount; c++) {
      const size = baseChunk + (c < rem ? 1 : 0);
      const slice = pairs.slice(cursor, cursor + size).map((p) => ({
        setup: logs[p.src]!.setup,
        inputs: logs[p.src]!.inputs,
        dstSeed: logs[p.dst]!.seed,
      }));
      tasks.push({ kind: "memoReplay", pairs: slice });
      cursor += size;
    }
    const chunks = await runInWorkerPool<(typeof tasks)[number], number[]>(tasks, w);
    replayScores = [];
    for (const ch of chunks) {
      for (const sc of ch) {
        replayScores.push(sc);
      }
    }
  }

  const origVals = new Array<number>(pairs.length);
  const dropVals = new Array<number>(pairs.length).fill(0);
  for (let idx = 0; idx < pairs.length; idx++) {
    const p = pairs[idx]!;
    const orig = logs[p.src]!.score;
    const rep = replayScores[idx]!;
    origVals[idx] = orig;
    if (orig > 0) {
      dropVals[idx] = Math.trunc(((orig - rep) * 1000) / orig);
    }
  }

  const origDist = distOf(origVals);
  const repDist = distOf(replayScores);
  const dropDist = distOf(dropVals);

  return {
    config: cfg,
    source_seeds: cfg.source_seed_count,
    replay_pairs: pairs.length,
    orig_score: origDist,
    replay_score: repDist,
    drop_pct_x10: dropDist,
    pass: origDist.p50 > 0 && repDist.p50 * 100 <= 80 * origDist.p50,
  };
}
