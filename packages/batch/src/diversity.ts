import { createHash } from "node:crypto";
import {
  RULES_VERSION,
  defaultContent,
  defaultSetup,
  resolveTuning,
  validateSetup,
  type Setup,
  type TuningOverrides,
  type Unlocked,
} from "@g-iolite/core";
import { createRunBot, type BotKindValue } from "@g-iolite/bots";
import {
  fieldedPart,
  isFielded,
  runBlocks,
  sameRuns,
  sumUp,
  type LoadoutStats,
  type OptionKind,
  type RunBlock,
  type RunStats,
} from "./diversityRun.js";
import { SearchRng, randomLoadout, setupFromUnlocked, type Loadout } from "./search.js";
import { distOf } from "./summary.js";

export interface SeedRange {
  seed_start: number;
  seed_count: number;
}

/** A stage of unlocks. A list left out of `unlocked` means everything in the content tables. */
export interface StageConfig {
  name: string;
  unlocked?: Partial<Unlocked>;
  /** Number of squads (#121); 4 when left out. */
  squads?: number;
  squad_limit?: number;
  /** Starting members; the default setup's when left out. One without a job takes its squad's. */
  start?: { squad: number; job?: string }[];
  /** Kinds that may appear (#160); all when left out. */
  enemy_kinds?: string[];
  apex_kinds?: string[];
  tuning?: TuningOverrides;
}

export interface DiversityConfig {
  stages: StageConfig[];
  bots: BotKindValue[];
  bot_seed: number;
  candidates: number;
  candidate_seed: number;
  top: number;
  select: SeedRange;
  confirm: [SeedRange, SeedRange];
  budget_minutes: number;
  /** Expected time of one run, for the estimate made before starting. */
  run_ms: number;
}

const DEFAULTS = {
  bot_seed: 1,
  candidates: 200,
  candidate_seed: 1,
  top: 10,
  select: { seed_start: 100001, seed_count: 20 },
  confirm: [
    { seed_start: 1, seed_count: 100 },
    { seed_start: 101, seed_count: 100 },
  ] as [SeedRange, SeedRange],
  budget_minutes: 60,
  run_ms: 200,
};

function fail(msg: string): never {
  throw new Error(`diversity: config: ${msg}`);
}

function asObject(v: unknown, where: string, keys: readonly string[]): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    fail(`${where}: expected a JSON object`);
  }
  for (const key of Object.keys(v)) {
    if (!keys.includes(key)) {
      fail(`${where}: unknown field "${key}"`);
    }
  }
  return v as Record<string, unknown>;
}

function checkInt(v: unknown, where: string, min: number): void {
  if (!Number.isSafeInteger(v) || (v as number) < min) {
    fail(`${where} must be an integer of at least ${min}`);
  }
}

export function parseDiversityConfig(raw: string): DiversityConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`diversity: config: ${err instanceof Error ? err.message : String(err)}`, {
      cause: err,
    });
  }
  const obj = asObject(parsed, "top level", ["stages", "bots", ...Object.keys(DEFAULTS)]);
  const cfg = { ...structuredClone(DEFAULTS), ...obj } as unknown as DiversityConfig;
  validateDiversityConfig(cfg);
  return cfg;
}

export function validateDiversityConfig(cfg: DiversityConfig): void {
  if (!Array.isArray(cfg.stages) || cfg.stages.length === 0) {
    fail("no stages");
  }
  if (!Array.isArray(cfg.bots) || cfg.bots.length === 0) {
    fail("no bots");
  }
  if (new Set(cfg.bots).size !== cfg.bots.length) {
    fail("a bot is listed twice");
  }
  checkInt(cfg.bot_seed, "bot_seed", 0);
  checkInt(cfg.candidates, "candidates", 1);
  checkInt(cfg.candidate_seed, "candidate_seed", 0);
  checkInt(cfg.top, "top", 1);
  checkInt(cfg.budget_minutes, "budget_minutes", 1);
  checkInt(cfg.run_ms, "run_ms", 1);

  if (!Array.isArray(cfg.confirm) || cfg.confirm.length !== 2) {
    fail("confirm must be two seed ranges");
  }
  const ranges = [cfg.select, ...cfg.confirm].map((r, i) => {
    const where = i === 0 ? "select" : `confirm ${i}`;
    asObject(r, where, ["seed_start", "seed_count"]);
    checkInt(r.seed_start, `${where}: seed_start`, 0);
    checkInt(r.seed_count, `${where}: seed_count`, 1);
    checkInt(r.seed_start + r.seed_count - 1, `${where}: last seed`, 0);
    return r;
  });
  for (let i = 0; i < ranges.length; i++) {
    for (let j = i + 1; j < ranges.length; j++) {
      const a = ranges[i]!;
      const b = ranges[j]!;
      if (
        a.seed_start < b.seed_start + b.seed_count &&
        b.seed_start < a.seed_start + a.seed_count
      ) {
        fail("the select and confirm seed ranges overlap");
      }
    }
  }

  const names = new Set<string>();
  for (const s of cfg.stages) {
    asObject(s, "stage", [
      "name",
      "unlocked",
      "squads",
      "squad_limit",
      "start",
      "enemy_kinds",
      "apex_kinds",
      "tuning",
    ]);
    if (typeof s.name !== "string" || s.name === "" || names.has(s.name)) {
      fail("every stage needs a name of its own");
    }
    names.add(s.name);
    if (s.unlocked !== undefined) {
      asObject(s.unlocked, `stage ${s.name}: unlocked`, ["jobs", "abilities"]);
    }
    const u = stageUnlocked(s);
    if (u.jobs.length === 0) {
      fail(`stage ${s.name}: no jobs`);
    }
    if (s.squads !== undefined) {
      checkInt(s.squads, `stage ${s.name}: squads`, 1);
    }
    if (s.start !== undefined && !Array.isArray(s.start)) {
      fail(`stage ${s.name}: start must be a list`);
    }
    for (const m of s.start ?? []) {
      asObject(m, `stage ${s.name}: start`, ["squad", "job"]);
    }
    const shared = stageSetup(s);
    const base = withLoadout(shared, shared);
    const errors = validateSetup(base);
    if (errors.length > 0) {
      fail(`stage ${s.name}: ${errors.join("; ")}`);
    }
    if (cfg.candidates < Math.max(u.jobs.length, u.abilities.length)) {
      fail(`stage ${s.name}: too few candidates to include every job and ability`);
    }
    for (const bot of cfg.bots) {
      createRunBot(bot, base, 0);
    }
  }
}

export function stageUnlocked(s: StageConfig): Unlocked {
  const all = defaultSetup().unlocked;
  return {
    jobs: s.unlocked?.jobs ?? all.jobs,
    abilities: s.unlocked?.abilities ?? all.abilities,
  };
}

/**
 * stageSetup is the setup every candidate of the stage shares; loadouts
 * replace jobs and abilities. A starting member whose job follows its squad
 * has the job "" here, and withLoadout fills it in.
 */
export function stageSetup(s: StageConfig): Setup {
  const st = setupFromUnlocked(stageUnlocked(s));
  const jobs = stageUnlocked(s).jobs;
  const squads = s.squads ?? st.squad_jobs.length;
  return {
    ...st,
    squad_jobs: Array.from({ length: squads }, (_, q) => st.squad_jobs[q] ?? jobs[0]!),
    ...(s.squad_limit === undefined ? {} : { squad_limit: s.squad_limit }),
    ...(s.start === undefined
      ? {}
      : { start: s.start.map((m) => ({ squad: m.squad, job: m.job ?? "" })) }),
    ...(s.enemy_kinds === undefined ? {} : { enemy_kinds: s.enemy_kinds }),
    ...(s.apex_kinds === undefined ? {} : { apex_kinds: s.apex_kinds }),
    ...(s.tuning === undefined ? {} : { tuning: s.tuning }),
  };
}

/** withLoadout copies only the two fields, so a record entry can be passed as it is. */
export function withLoadout(base: Setup, l: Loadout): Setup {
  return {
    ...base,
    squad_jobs: l.squad_jobs,
    abilities: l.abilities,
    start: base.start.map((m) =>
      m.job === "" ? { squad: m.squad, job: l.squad_jobs[m.squad - 1] ?? "" } : m,
    ),
  };
}

/**
 * makeCandidates builds the stage's loadouts (prototype-spec §6.3): first
 * enough to put every job in every squad and every ability on every job once,
 * then random ones from the seed. No loadout repeats; when fewer than `count`
 * exist, all of them are returned.
 */
export function makeCandidates(
  u: Unlocked,
  squads: number,
  count: number,
  seed: number,
): Loadout[] {
  const nj = u.jobs.length;
  const na = u.abilities.length;
  const all = nj ** squads * (na + 1) ** nj;
  const out: Loadout[] = [];
  const seen = new Set<string>();
  const add = (l: Loadout): void => {
    const key = JSON.stringify([l.squad_jobs, l.abilities]);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(l);
    }
  };

  if (all <= count) {
    for (let i = 0; i < all; i++) {
      let rest = i;
      const digit = (base: number): number => {
        const d = rest % base;
        rest = Math.trunc(rest / base);
        return d;
      };
      const jobs = Array.from({ length: squads }, () => u.jobs[digit(nj)]!);
      const abilities: { job: string; ability: string }[] = [];
      for (const job of u.jobs) {
        const a = digit(na + 1);
        if (a > 0) {
          abilities.push({ job, ability: u.abilities[a - 1]! });
        }
      }
      add({ squad_jobs: jobs, abilities });
    }
    return out;
  }

  for (let i = 0; i < Math.min(count, Math.max(nj, na)); i++) {
    const jobs = Array.from({ length: squads }, (_, q) => u.jobs[(i + q) % nj]!);
    add({
      squad_jobs: jobs,
      abilities:
        na === 0 ? [] : u.jobs.map((job, j) => ({ job, ability: u.abilities[(i + j) % na]! })),
    });
  }
  const rng = new SearchRng(seed);
  while (out.length < count) {
    const l = randomLoadout(rng, u);
    add({ ...l, squad_jobs: l.squad_jobs.slice(0, squads) });
  }
  return out;
}

export function stageCandidates(
  cfg: DiversityConfig,
  s: StageConfig,
): { candidate: number; loadout: Loadout }[] {
  const squads = stageSetup(s).squad_jobs.length;
  return makeCandidates(stageUnlocked(s), squads, cfg.candidates, cfg.candidate_seed).map(
    (loadout, candidate) => ({ candidate, loadout }),
  );
}

export interface TopEntry extends Loadout {
  /** Index in the stage's candidates. */
  candidate: number;
  select_p50: number;
  select_p10: number;
  /** One per confirm seed range. */
  sets: [LoadoutStats, LoadoutStats];
  /**
   * Fielded abilities without which every selection seed ends with the same
   * numbers (#223). Absent in records of format 1.
   */
  no_effect?: Loadout["abilities"];
}

export interface OptionCount {
  kind: OptionKind;
  name: string;
  /**
   * Top entries that fielded the option, per confirm seed range. An ability
   * without effect does not count, except in records of format 1.
   */
  counts: [number, number];
  /** For abilities: top entries that fielded it without effect. Absent in records of format 1. */
  no_effect?: [number, number];
}

/** Seeds on which the first option of a pair scored higher / equal / lower than the second. */
export interface SeedCounts {
  higher: number;
  equal: number;
  lower: number;
}

/** Two options compared seed by seed between top entries that differ in nothing else (#222). */
export interface OptionPair {
  kind: OptionKind;
  first: string;
  second: string;
  /** Pairs of top entries behind the counts. */
  loadouts: number;
  /** One per confirm seed range, summed over those pairs of entries. */
  sets: [SeedCounts, SeedCounts];
  /**
   * Options at least as good on every seed of both ranges: suspected strict
   * upgrades. Both options when every seed scored the same.
   */
  never_worse: string[];
}

export interface BotReport {
  bot: BotKindValue;
  top: TopEntry[];
  options: OptionCount[];
  /**
   * Null when some candidate stayed out of the top entries, so that the
   * option counts can tell the options apart. Absent in records older than #222.
   */
  pairs?: OptionPair[] | null;
}

export interface StageReport {
  name: string;
  /** Hash of the tuning values (Result.content_hash); "" when they are the defaults. */
  content_hash: string;
  setup: Setup;
  candidates: number;
  bots: BotReport[];
}

/** Scores of one stage's top entries on one confirm seed range. */
export interface GrowthPoint {
  stage: string;
  /** Medians over the top entries of their median and bottom-10% scores. */
  score_p50: number;
  score_p10: number;
  /** Whether each is higher than in the stage before; absent for the first stage. */
  p50_grew?: boolean;
  p10_grew?: boolean;
  /** Median over the top entries of their median run length; absent in older records (#135). */
  length_p50?: number;
}

export interface Growth {
  bot: BotKindValue;
  sets: [GrowthPoint[], GrowthPoint[]];
}

export interface Versions {
  code: string;
  rules: number;
  /** Hash of the job, ability, node and enemy tables, which content_hash does not cover. */
  tables: string;
}

/** DiversityReport is the check's whole result; written as JSON it is the record (#118). */
export interface DiversityReport {
  /** 1: made before abilities without effect were told apart (#223). */
  format: 1 | 2;
  versions: Versions;
  config: DiversityConfig;
  stages: StageReport[];
  growth: Growth[];
}

export function currentVersions(code: string): Versions {
  const tables = createHash("sha256").update(JSON.stringify(defaultContent())).digest("hex");
  return { code, rules: RULES_VERSION, tables: tables.slice(0, 16) };
}

export interface Estimate {
  runs: number;
  minutes: number;
}

/** Refuses to start when the expected time is over the config's budget (prototype-spec §6.3). */
export function checkBudget(cfg: DiversityConfig, runs: number, workers: number): Estimate {
  const minutes = Math.ceil((runs * cfg.run_ms) / Math.max(1, workers) / 60_000);
  if (minutes > cfg.budget_minutes) {
    throw new Error(
      `diversity: not started: ${runs} runs at ${cfg.run_ms} ms on ${workers} workers would take about ${minutes} minutes, over the budget of ${cfg.budget_minutes}`,
    );
  }
  return { runs, minutes };
}

export type OnEstimate = (e: Estimate) => void;

export function confirmSeeds(cfg: DiversityConfig): number {
  return cfg.confirm[0].seed_count + cfg.confirm[1].seed_count;
}

function block(cfg: DiversityConfig, bot: BotKindValue, setup: Setup, seeds: SeedRange): RunBlock {
  return {
    bot,
    setup,
    bot_seed: cfg.bot_seed,
    seed_start: seeds.seed_start,
    seed_count: seeds.seed_count,
  };
}

export async function measure(
  cfg: DiversityConfig,
  items: readonly { bot: BotKindValue; setup: Setup; seeds: SeedRange }[],
  workers: number,
): Promise<RunStats[][]> {
  return runBlocks(
    items.map((i) => block(cfg, i.bot, i.setup, i.seeds)),
    workers,
  );
}

type Selected = Omit<TopEntry, "sets">;

const usedKey = (l: Loadout, s: LoadoutStats): string => JSON.stringify(fieldedPart(l, s));

/** Whether the top entries hold every loadout that differs in what was used. */
export function allInTop(
  cands: readonly { loadout: Loadout }[],
  stats: readonly LoadoutStats[],
  top: number,
): boolean {
  return new Set(cands.map((c, i) => usedKey(c.loadout, stats[i]!))).size <= top;
}

/**
 * selectTop orders by median, then bottom 10%, then candidate order. Loadouts
 * that differ only in what nobody used play the same runs, so only the first
 * of them is taken.
 */
export function selectTop(
  cands: readonly { candidate: number; loadout: Loadout }[],
  stats: readonly LoadoutStats[],
  top: number,
): Selected[] {
  const order = cands
    .map((c, i) => ({ ...c, s: stats[i]! }))
    .sort(
      (a, b) =>
        b.s.score_p50 - a.s.score_p50 || b.s.score_p10 - a.s.score_p10 || a.candidate - b.candidate,
    );
  const seen = new Set<string>();
  const out: Selected[] = [];
  for (const { candidate, loadout, s } of order) {
    const key = usedKey(loadout, s);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push({
      candidate,
      squad_jobs: loadout.squad_jobs,
      abilities: loadout.abilities,
      select_p50: s.score_p50,
      select_p10: s.score_p10,
    });
    if (out.length === top) {
      break;
    }
  }
  return out;
}

export interface Group<T> {
  bot: BotKindValue;
  setup: Setup;
  entries: readonly T[];
}

/** The score of every seed of each confirm seed range, in seed order. */
export type SeedScores = [number[], number[]];

export interface Confirmed<T> {
  top: (T & { sets: [LoadoutStats, LoadoutStats] })[];
  /** One per entry of `top`. Kept apart so that the record does not hold them. */
  scores: SeedScores[];
}

/** confirmGroups plays every entry of every group on both confirm seed ranges. */
export async function confirmGroups<T extends Loadout>(
  cfg: DiversityConfig,
  groups: readonly Group<T>[],
  workers: number,
): Promise<Confirmed<T>[]> {
  const items = groups.flatMap((g) =>
    g.entries.flatMap((e) =>
      cfg.confirm.map((seeds) => ({ bot: g.bot, setup: withLoadout(g.setup, e), seeds })),
    ),
  );
  const runs = await measure(cfg, items, workers);
  let at = 0;
  return groups.map((g) => {
    const out: Confirmed<T> = { top: [], scores: [] };
    for (const e of g.entries) {
      const a = runs[at++]!;
      const b = runs[at++]!;
      out.top.push({ ...e, sets: [sumUp(a), sumUp(b)] });
      out.scores.push([a.map((r) => r.score), b.map((r) => r.score)]);
    }
    return out;
  });
}

interface Difference {
  kind: OptionKind;
  /** The option of each of the two loadouts. */
  names: [string, string];
}

/**
 * onlyDifference is the one option two entries differ in, or undefined when
 * they differ in more. What nobody used is not compared (#117): a squad has to
 * be used in both, and the ability of a job counts only when both had
 * adventurers of that job. An ability against none is not a pair of options.
 * Two abilities that both had no effect (#223) are no difference: they play the
 * same runs. One that worked against one that did not is compared, because a
 * seed on which it scored lower clears it.
 */
function onlyDifference(a: TopEntry, b: TopEntry, set: 0 | 1): Difference | undefined {
  const usedA = fieldedPart(a, a.sets[set]);
  const usedB = fieldedPart(b, b.sets[set]);
  const diffs: Difference[] = [];
  usedA.squad_jobs.forEach((job, q) => {
    const other = usedB.squad_jobs[q]!;
    if (job !== other) {
      diffs.push({ kind: "job", names: [job, other] });
    }
  });
  const seenB = new Set(b.sets[set].squad_jobs_seen.flat());
  const abilityOf = (l: Loadout, job: string): string =>
    l.abilities.find((x) => x.job === job)?.ability ?? "";
  const worked = (e: TopEntry, job: string): boolean =>
    effectivePart(e, set).abilities.some((x) => x.job === job);
  for (const job of new Set(a.sets[set].squad_jobs_seen.flat())) {
    const names: [string, string] = [abilityOf(a, job), abilityOf(b, job)];
    if (seenB.has(job) && names[0] !== names[1] && (worked(a, job) || worked(b, job))) {
      diffs.push({ kind: "ability", names });
    }
  }
  return diffs.length === 1 && !diffs[0]!.names.includes("") ? diffs[0] : undefined;
}

/**
 * comparePairs compares the options of a stage on the same seeds, between top
 * entries that differ in one option only (#222). Pairs that no two entries
 * could compare are left out.
 */
export function comparePairs(
  u: Unlocked,
  top: readonly TopEntry[],
  scores: readonly SeedScores[],
): OptionPair[] {
  const out: OptionPair[] = [];
  for (const kind of ["job", "ability"] as const) {
    const names = kind === "job" ? u.jobs : u.abilities;
    names.forEach((first, i) => {
      for (const second of names.slice(i + 1)) {
        out.push({
          kind,
          first,
          second,
          loadouts: 0,
          sets: [
            { higher: 0, equal: 0, lower: 0 },
            { higher: 0, equal: 0, lower: 0 },
          ],
          never_worse: [],
        });
      }
    });
  }
  for (let i = 0; i < top.length; i++) {
    for (let j = i + 1; j < top.length; j++) {
      const d = onlyDifference(top[i]!, top[j]!, 0);
      const d1 = onlyDifference(top[i]!, top[j]!, 1);
      if (d === undefined || JSON.stringify(d) !== JSON.stringify(d1)) {
        continue;
      }
      const pair = out.find(
        (p) => p.kind === d.kind && d.names.includes(p.first) && d.names.includes(p.second),
      );
      if (pair === undefined) {
        continue;
      }
      const [x, y] = pair.first === d.names[0] ? [i, j] : [j, i];
      pair.loadouts++;
      for (const set of [0, 1] as const) {
        const other = scores[y]![set];
        scores[x]![set].forEach((score, n) => {
          const key = score > other[n]! ? "higher" : score === other[n]! ? "equal" : "lower";
          pair.sets[set][key]++;
        });
      }
    }
  }
  for (const p of out) {
    if (p.sets.every((s) => s.lower === 0)) {
      p.never_worse.push(p.first);
    }
    if (p.sets.every((s) => s.higher === 0)) {
      p.never_worse.push(p.second);
    }
  }
  return out.filter((p) => p.loadouts > 0);
}

const hasAbility = (list: Loadout["abilities"], a: Loadout["abilities"][number]): boolean =>
  list.some((x) => x.job === a.job && x.ability === a.ability);

/** effectivePart is fieldedPart without the abilities that had no effect. */
export function effectivePart(e: TopEntry, set: 0 | 1): ReturnType<typeof fieldedPart> {
  const f = fieldedPart(e, e.sets[set]);
  return { ...f, abilities: f.abilities.filter((a) => !hasAbility(e.no_effect ?? [], a)) };
}

/** Runs of the effect check for one entry: one per ability taken away and selection seed. */
export function effectRuns(cfg: DiversityConfig, abilities: number): number {
  return abilities * cfg.select.seed_count;
}

export interface EffectGroup {
  bot: BotKindValue;
  setup: Setup;
  entries: readonly TopEntry[];
  /** The entries' runs on the selection seeds, when they were played already. */
  base?: readonly (readonly RunStats[])[];
}

/**
 * checkEffects plays every entry again without each of its fielded abilities,
 * one at a time, on the selection seeds, and notes those that changed nothing
 * (#223). An entry that fielded no ability is not played.
 */
export async function checkEffects(
  cfg: DiversityConfig,
  groups: readonly EffectGroup[],
  workers: number,
): Promise<TopEntry[][]> {
  const items: { bot: BotKindValue; setup: Setup; seeds: SeedRange }[] = [];
  const plans = groups.map((g) =>
    g.entries.map((entry, i) => {
      const play = (abilities: Loadout["abilities"]): number =>
        items.push({
          bot: g.bot,
          setup: withLoadout(g.setup, { squad_jobs: entry.squad_jobs, abilities }),
          seeds: cfg.select,
        }) - 1;
      const used = entry.sets.map((s) => fieldedPart(entry, s).abilities);
      const fielded = entry.abilities.filter((a) => used.some((u) => hasAbility(u, a)));
      const base = g.base?.[i];
      return {
        entry,
        base,
        baseAt: base === undefined && fielded.length > 0 ? play(entry.abilities) : -1,
        without: fielded.map((ability) => ({
          ability,
          at: play(entry.abilities.filter((a) => a !== ability)),
        })),
      };
    }),
  );
  const runs = await measure(cfg, items, workers);
  return plans.map((g) =>
    g.map(({ entry, base, baseAt, without }) => ({
      ...entry,
      no_effect: without
        .filter((w) => sameRuns(base ?? runs[baseAt]!, runs[w.at]!))
        .map((w) => w.ability),
    })),
  );
}

export function countOptions(u: Unlocked, top: readonly TopEntry[]): OptionCount[] {
  const checked = top.every((e) => e.no_effect !== undefined);
  const count = (kind: OptionKind, name: string): OptionCount => {
    const fielded = (i: 0 | 1): number =>
      top.filter((e) => isFielded(e, e.sets[i], kind, name)).length;
    if (kind === "job" || !checked) {
      return { kind, name, counts: [fielded(0), fielded(1)] };
    }
    const worked = (i: 0 | 1): number =>
      top.filter((e) => effectivePart(e, i).abilities.some((a) => a.ability === name)).length;
    const counts: [number, number] = [worked(0), worked(1)];
    return { kind, name, counts, no_effect: [fielded(0) - counts[0], fielded(1) - counts[1]] };
  };
  return [
    ...u.jobs.map((name) => count("job", name)),
    ...u.abilities.map((name) => count("ability", name)),
  ];
}

export function growthOf(bots: readonly BotKindValue[], stages: readonly StageReport[]): Growth[] {
  return bots.map((bot, bi) => {
    const line = (i: 0 | 1): GrowthPoint[] => {
      const points: GrowthPoint[] = [];
      for (const s of stages) {
        const top = s.bots[bi]!.top;
        const p: GrowthPoint = {
          stage: s.name,
          score_p50: distOf(top.map((e) => e.sets[i].score_p50)).p50,
          score_p10: distOf(top.map((e) => e.sets[i].score_p10)).p50,
        };
        const lengths = top.flatMap((e) => e.sets[i].length_p50 ?? []);
        if (lengths.length > 0) {
          p.length_p50 = distOf(lengths).p50;
        }
        const prev = points.at(-1);
        if (prev !== undefined) {
          p.p50_grew = p.score_p50 > prev.score_p50;
          p.p10_grew = p.score_p10 > prev.score_p10;
        }
        points.push(p);
      }
      return points;
    };
    return { bot, sets: [line(0), line(1)] };
  });
}

/**
 * selectionRuns is the most runs that one bot needs to pick the top of these
 * candidates, confirm it, and check its abilities.
 */
export function selectionRuns(
  cfg: DiversityConfig,
  cands: readonly { loadout: Loadout }[],
): number {
  const abilities = cands.reduce((n, c) => Math.max(n, c.loadout.abilities.length), 0);
  return (
    cands.length * cfg.select.seed_count +
    Math.min(cfg.top, cands.length) * (confirmSeeds(cfg) + effectRuns(cfg, abilities))
  );
}

/** The most runs that the config's whole check needs. */
export function plannedRuns(cfg: DiversityConfig): number {
  return cfg.stages.reduce(
    (n, s) => n + cfg.bots.length * selectionRuns(cfg, stageCandidates(cfg, s)),
    0,
  );
}

export async function runDiversity(
  cfg: DiversityConfig,
  codeVersion: string,
  workers = 1,
  onEstimate?: OnEstimate,
): Promise<DiversityReport> {
  validateDiversityConfig(cfg);
  const stages = cfg.stages.map((s) => ({ setup: stageSetup(s), cands: stageCandidates(cfg, s) }));
  onEstimate?.(checkBudget(cfg, plannedRuns(cfg), workers));

  const groups = stages.flatMap((s) => cfg.bots.map((bot) => ({ ...s, bot })));
  const select = await measure(
    cfg,
    groups.flatMap((g) =>
      g.cands.map((c) => ({
        bot: g.bot,
        setup: withLoadout(g.setup, c.loadout),
        seeds: cfg.select,
      })),
    ),
    workers,
  );
  let at = 0;
  const selected = groups.map((g) => {
    const part = select.slice(at, at + g.cands.length);
    at += g.cands.length;
    const stats = part.map(sumUp);
    const entries = selectTop(g.cands, stats, cfg.top);
    return {
      bot: g.bot,
      setup: g.setup,
      entries,
      all: allInTop(g.cands, stats, cfg.top),
      // A candidate's number is its place in the stage's candidates.
      base: entries.map((e) => part[e.candidate]!),
    };
  });
  const confirmed = await confirmGroups(cfg, selected, workers);
  const tops = await checkEffects(
    cfg,
    selected.map((g, i) => ({ ...g, entries: confirmed[i]!.top })),
    workers,
  );

  const reports = cfg.stages.map((s, si): StageReport => ({
    name: s.name,
    content_hash: resolveTuning(s.tuning).contentHash,
    setup: stages[si]!.setup,
    candidates: stages[si]!.cands.length,
    bots: cfg.bots.map((bot, bi) => {
      const at = si * cfg.bots.length + bi;
      const top = tops[at]!;
      const u = stageUnlocked(s);
      return {
        bot,
        top,
        options: countOptions(u, top),
        pairs: selected[at]!.all ? comparePairs(u, top, confirmed[at]!.scores) : null,
      };
    }),
  }));
  return {
    format: 2,
    versions: currentVersions(codeVersion),
    config: cfg,
    stages: reports,
    growth: growthOf(cfg.bots, reports),
  };
}
