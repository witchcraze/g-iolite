import { resolveTuning, type Setup } from "@g-iolite/core";
import { BotKind, type BotKindValue } from "@g-iolite/bots";
import {
  checkBudget,
  checkEffects,
  comparePairs,
  confirmGroups,
  confirmSeeds,
  countOptions,
  currentVersions,
  effectRuns,
  growthOf,
  measure,
  selectTop,
  selectionRuns,
  stageCandidates,
  stageSetup,
  stageUnlocked,
  validateDiversityConfig,
  withLoadout,
  type DiversityReport,
  type OnEstimate,
  type OptionCount,
  type OptionPair,
  type SeedCounts,
  type StageReport,
  type TopEntry,
  type Versions,
} from "./diversity.js";
import { isFielded, sameRuns, sumUp, type LoadoutStats, type OptionKind } from "./diversityRun.js";
import type { Loadout } from "./search.js";

export function formatRecord(r: DiversityReport): string {
  return JSON.stringify(r, null, 2) + "\n";
}

export function parseRecord(raw: string): DiversityReport {
  const r = JSON.parse(raw) as DiversityReport;
  if (
    r === null ||
    typeof r !== "object" ||
    (r.format !== 1 && r.format !== 2) ||
    !Array.isArray(r.stages)
  ) {
    throw new Error("diversity: not a record of this format");
  }
  validateDiversityConfig(r.config);
  return r;
}

export interface VersionChange {
  record: Versions;
  now: Versions;
  /** Stages whose tuning hash is no longer the recorded one. */
  content_changed: string[];
}

function versionChange(record: DiversityReport, code: string): VersionChange {
  return {
    record: record.versions,
    now: currentVersions(code),
    content_changed: record.stages
      .filter((s) => resolveTuning(s.setup.tuning).contentHash !== s.content_hash)
      .map((s) => s.name),
  };
}

/**
 * replayRecord plays the recorded top loadouts again on the same seeds with
 * the present code. Nothing is selected again. A record of format 1 is counted
 * as it was made, abilities without effect included, so that the differences
 * come from the code and not from the counting (#223).
 */
export async function replayRecord(
  record: DiversityReport,
  codeVersion: string,
  workers = 1,
  onEstimate?: OnEstimate,
): Promise<DiversityReport> {
  const cfg = record.config;
  const groups = record.stages.flatMap((s) =>
    s.bots.map((b) => ({ bot: b.bot, setup: s.setup, entries: b.top })),
  );
  const withEffects = record.format !== 1;
  let runs = 0;
  for (const e of groups.flatMap((g) => g.entries)) {
    runs += confirmSeeds(cfg);
    if (withEffects && e.abilities.length > 0) {
      // The entry as it is has to be played on the selection seeds, too.
      runs += effectRuns(cfg, e.abilities.length + 1);
    }
  }
  onEstimate?.(checkBudget(cfg, runs, workers));
  const confirmed = await confirmGroups(cfg, groups, workers);
  const tops = withEffects
    ? await checkEffects(
        cfg,
        groups.map((g, i) => ({ ...g, entries: confirmed[i]!.top })),
        workers,
      )
    : confirmed.map((c) => c.top);
  let next = 0;
  const stages = record.stages.map((s): StageReport => ({
    ...s,
    content_hash: resolveTuning(s.setup.tuning).contentHash,
    bots: s.bots.map((b) => {
      const at = next++;
      const top = tops[at]!;
      const u = s.setup.unlocked;
      return {
        bot: b.bot,
        top,
        options: countOptions(u, top),
        // Which candidates stayed out of the top is known only from the record.
        ...(b.pairs === undefined
          ? {}
          : { pairs: b.pairs === null ? null : comparePairs(u, top, confirmed[at]!.scores) }),
      };
    }),
  }));
  return {
    format: record.format,
    versions: currentVersions(codeVersion),
    config: cfg,
    stages,
    growth: growthOf(cfg.bots, stages),
  };
}

const STAT_KEYS = [
  "score_p50",
  "score_p10",
  "kills_p50",
  "nests_p50",
  "apex_p50",
  "kill_rate_x10",
  "won",
  "depth_p50",
] as const;

const LENGTH_KEYS = ["length_p50", "length_p10"] as const;

/** The lengths are absent when the record does not hold them. */
export type StatDiff = Record<(typeof STAT_KEYS)[number], number> &
  Partial<Record<(typeof LENGTH_KEYS)[number], number>>;

export interface GrowthDiff {
  stage: string;
  /** Change of the step from the stage before (0 for the first stage). */
  p50_step: number;
  p10_step: number;
}

export interface PairDiff extends Pick<OptionPair, "kind" | "first" | "second" | "sets"> {
  /** Suspected strict upgrades of the pair in the record and now. */
  never_worse: { record: string[]; now: string[] };
}

export interface Comparison {
  versions: VersionChange;
  /** False for a record of format 1, whose counts include abilities without effect. */
  effects_checked: boolean;
  stages: {
    name: string;
    bots: {
      bot: BotKindValue;
      top: { loadout: Loadout; sets: [StatDiff, StatDiff] }[];
      options: OptionCount[];
      /** As BotReport.pairs: null without a pair table, absent when the record is older. */
      pairs?: PairDiff[] | null;
    }[];
  }[];
  growth: { bot: BotKindValue; sets: [GrowthDiff[], GrowthDiff[]] }[];
}

/** Pairs that only one side could compare count as 0 on the other. */
function comparePairTables(record: readonly OptionPair[], now: readonly OptionPair[]): PairDiff[] {
  const same = (a: OptionPair) => (b: OptionPair) =>
    a.kind === b.kind && a.first === b.first && a.second === b.second;
  const all = [...record, ...now.filter((n) => !record.some(same(n)))];
  return all.map((p) => {
    const a = record.find(same(p));
    const b = now.find(same(p));
    const diff = (i: 0 | 1): SeedCounts => {
      const change = (key: keyof SeedCounts): number =>
        (b?.sets[i][key] ?? 0) - (a?.sets[i][key] ?? 0);
      return { higher: change("higher"), equal: change("equal"), lower: change("lower") };
    };
    return {
      kind: p.kind,
      first: p.first,
      second: p.second,
      sets: [diff(0), diff(1)],
      never_worse: { record: a?.never_worse ?? [], now: b?.never_worse ?? [] },
    };
  });
}

/** compareReports lists now minus record; `now` comes from replayRecord. */
export function compareReports(record: DiversityReport, now: DiversityReport): Comparison {
  const stat = (a: LoadoutStats, b: LoadoutStats): StatDiff =>
    Object.fromEntries([
      ...STAT_KEYS.map((k) => [k, b[k] - a[k]]),
      ...LENGTH_KEYS.flatMap((k) =>
        a[k] === undefined || b[k] === undefined ? [] : [[k, b[k] - a[k]]],
      ),
    ]) as StatDiff;
  const growth = (bi: number, i: 0 | 1): GrowthDiff[] => {
    const a = record.growth[bi]!.sets[i];
    const b = now.growth[bi]!.sets[i];
    const step = (g: typeof a, si: number, key: "score_p50" | "score_p10"): number =>
      si === 0 ? 0 : g[si]![key] - g[si - 1]![key];
    return a.map((p, si) => ({
      stage: p.stage,
      p50_step: step(b, si, "score_p50") - step(a, si, "score_p50"),
      p10_step: step(b, si, "score_p10") - step(a, si, "score_p10"),
    }));
  };
  return {
    versions: versionChange(record, now.versions.code),
    effects_checked: record.format !== 1,
    stages: record.stages.map((s, si) => ({
      name: s.name,
      bots: s.bots.map((b, bi) => {
        const n = now.stages[si]!.bots[bi]!;
        return {
          bot: b.bot,
          top: b.top.map((e, ei) => ({
            loadout: { squad_jobs: e.squad_jobs, abilities: e.abilities },
            sets: [stat(e.sets[0], n.top[ei]!.sets[0]), stat(e.sets[1], n.top[ei]!.sets[1])] as [
              StatDiff,
              StatDiff,
            ],
          })),
          options: b.options.map((o, oi) => ({
            kind: o.kind,
            name: o.name,
            counts: [
              n.options[oi]!.counts[0] - o.counts[0],
              n.options[oi]!.counts[1] - o.counts[1],
            ] as [number, number],
            ...(o.no_effect === undefined
              ? {}
              : {
                  no_effect: [
                    n.options[oi]!.no_effect![0] - o.no_effect[0],
                    n.options[oi]!.no_effect![1] - o.no_effect[1],
                  ] as [number, number],
                }),
          })),
          ...(b.pairs === undefined
            ? {}
            : { pairs: b.pairs === null ? null : comparePairTables(b.pairs, n.pairs ?? []) }),
        };
      }),
    })),
    growth: record.growth.map((g, bi) => ({
      bot: g.bot,
      sets: [growth(bi, 0), growth(bi, 1)],
    })),
  };
}

export interface Element {
  kind: OptionKind;
  name: string;
}

function has(l: Loadout, e: Element): boolean {
  return e.kind === "job"
    ? l.squad_jobs.includes(e.name)
    : l.abilities.some((a) => a.ability === e.name);
}

/**
 * replaceElement swaps an element for a new one of the same kind. A new job
 * takes the old one's squads, starting places and ability; the old job stays
 * unlocked, so the two sides differ in what the loadout uses, not in what is open.
 */
export function replaceElement(setup: Setup, kind: OptionKind, from: string, to: string): Setup {
  const swap = (name: string): string => (name === from ? to : name);
  const add = (names: readonly string[]): string[] =>
    names.includes(to) ? names.slice() : [...names, to];
  if (kind === "ability") {
    return {
      ...setup,
      unlocked: { ...setup.unlocked, abilities: add(setup.unlocked.abilities) },
      abilities: setup.abilities.map((a) => ({ job: a.job, ability: swap(a.ability) })),
    };
  }
  const own = setup.abilities.find((a) => a.job === from);
  return {
    ...setup,
    unlocked: { ...setup.unlocked, jobs: add(setup.unlocked.jobs) },
    squad_jobs: setup.squad_jobs.map(swap),
    start: setup.start.map((m) => ({ squad: m.squad, job: swap(m.job) })),
    abilities: own === undefined ? setup.abilities : [...setup.abilities, { ...own, job: to }],
  };
}

/** At most this many recorded loadouts per existing element (prototype-spec §6.3). */
export const REPLACE_LOADOUTS = 50;
/** The replacement check plays the reactive bot (prototype-spec §6.3). */
const REPLACE_BOT = BotKind.Reactive;

export interface Replacement {
  kind: OptionKind;
  /** The new element, put in the place of `existing`. */
  added: string;
  existing: string;
  /** Loadouts compared, and those left out because one side was not fielded. */
  pairs: number;
  unused: number;
  /** Loadouts left out because the ability had no effect on one side (#223). */
  no_effect: number;
  /** Pairs in which the new element's median score was higher / equal / lower. */
  better: number;
  equal: number;
  worse: number;
  /** The new element was at least as good in every pair: a suspected strict upgrade. */
  never_worse: boolean;
}

export interface Addition {
  versions: VersionChange;
  stages: {
    name: string;
    added: Element[];
    /** Candidates that hold a new element: the only ones played. */
    candidates: number;
    bots: {
      bot: BotKindValue;
      /** Best of the new candidates, played with the present code. */
      top: TopEntry[];
      /** The recorded entries with their recorded numbers. */
      recorded: TopEntry[];
    }[];
  }[];
  replacements: Replacement[];
}

/** checkAddition plays only what the elements missing from the record bring in (#118). */
export async function checkAddition(
  record: DiversityReport,
  codeVersion: string,
  workers = 1,
  onEstimate?: OnEstimate,
): Promise<Addition> {
  const cfg = record.config;
  const stages = cfg.stages.map((s, si) => {
    const old = record.stages[si]!;
    const u = stageUnlocked(s);
    const added: Element[] = [
      ...u.jobs
        .filter((n) => !old.setup.unlocked.jobs.includes(n))
        .map((name) => ({ kind: "job" as const, name })),
      ...u.abilities
        .filter((n) => !old.setup.unlocked.abilities.includes(n))
        .map((name) => ({ kind: "ability" as const, name })),
    ];
    const cands =
      added.length === 0
        ? []
        : stageCandidates(cfg, s).filter((c) => added.some((e) => has(c.loadout, e)));
    return { old, setup: stageSetup(s), added, cands };
  });
  if (stages.every((s) => s.added.length === 0)) {
    throw new Error("diversity: no job or ability is missing from the record");
  }

  // Every recorded entry once per stage, best ranks first.
  const pool = stages
    .flatMap((s, si) =>
      s.old.bots.flatMap((b, bi) => b.top.map((entry, rank) => ({ s, si, bi, rank, entry }))),
    )
    .sort((a, b) => a.rank - b.rank || a.si - b.si || a.bi - b.bi)
    .filter(
      (p, i, all) =>
        all.findIndex((o) => o.si === p.si && o.entry.candidate === p.entry.candidate) === i,
    );
  const swaps: {
    r: Replacement;
    before: number;
    after: number;
    /** For an ability: the recorded loadout with neither of the two. */
    without: number | undefined;
    pool: number;
  }[] = [];
  const plays: { bot: BotKindValue; setup: Setup; seeds: typeof cfg.select }[] = [];
  const playOf = new Map<string, number>();
  const push = (setup: Setup): number =>
    plays.push({ bot: REPLACE_BOT, setup, seeds: cfg.select }) - 1;
  const pushOnce = (key: string, setup: Setup): number => {
    const at = playOf.get(key) ?? push(setup);
    playOf.set(key, at);
    return at;
  };
  const replacements: Replacement[] = [];
  const addedAll = new Map(
    stages.flatMap((s) => s.added.map((e) => [`${e.kind}:${e.name}`, e] as const)),
  );
  const recordedJobs = [...new Set(record.stages.flatMap((s) => s.setup.unlocked.jobs))];
  const recordedAbilities = [...new Set(record.stages.flatMap((s) => s.setup.unlocked.abilities))];
  for (const e of addedAll.values()) {
    for (const existing of e.kind === "job" ? recordedJobs : recordedAbilities) {
      const r: Replacement = {
        kind: e.kind,
        added: e.name,
        existing,
        pairs: 0,
        unused: 0,
        no_effect: 0,
        better: 0,
        equal: 0,
        worse: 0,
        never_worse: false,
      };
      replacements.push(r);
      pool
        .map((p, i) => ({ p, i }))
        .filter(
          ({ p }) =>
            p.s.added.some((a) => a.kind === e.kind && a.name === e.name) &&
            has(p.entry, { kind: e.kind, name: existing }),
        )
        .slice(0, REPLACE_LOADOUTS)
        .forEach(({ p, i }) => {
          const setup = withLoadout(p.s.old.setup, p.entry);
          const before = pushOnce(String(i), setup);
          const without =
            e.kind === "ability"
              ? pushOnce(`${i}:${existing}`, {
                  ...setup,
                  abilities: setup.abilities.filter((a) => a.ability !== existing),
                })
              : undefined;
          const after = push(replaceElement(setup, e.kind, existing, e.name));
          swaps.push({ r, before, after, without, pool: i });
        });
    }
  }

  const selectRuns = stages.reduce((n, s) => n + cfg.bots.length * selectionRuns(cfg, s.cands), 0);
  onEstimate?.(checkBudget(cfg, selectRuns + plays.length * cfg.select.seed_count, workers));

  const groups = stages.flatMap((s) => cfg.bots.map((bot) => ({ ...s, bot })));
  const runs = await measure(
    cfg,
    [
      ...plays,
      ...groups.flatMap((g) =>
        g.cands.map((c) => ({
          bot: g.bot,
          setup: withLoadout(g.setup, c.loadout),
          seeds: cfg.select,
        })),
      ),
    ],
    workers,
  );

  const stats = runs.map(sumUp);

  for (const { r, before, after, without, pool: pi } of swaps) {
    const a = stats[before]!;
    const b = stats[after]!;
    const swapped = plays[after]!.setup;
    if (
      !isFielded(pool[pi]!.entry, a, r.kind, r.existing) ||
      !isFielded(swapped, b, r.kind, r.added)
    ) {
      r.unused++;
      continue;
    }
    if (
      without !== undefined &&
      [before, after].some((at) => sameRuns(runs[at]!, runs[without]!))
    ) {
      r.no_effect++;
      continue;
    }
    r.pairs++;
    if (b.score_p50 > a.score_p50) {
      r.better++;
    } else if (b.score_p50 === a.score_p50) {
      r.equal++;
    } else {
      r.worse++;
    }
  }
  for (const r of replacements) {
    r.never_worse = r.pairs > 0 && r.worse === 0;
  }

  let at = plays.length;
  const selected = groups.map((g) => {
    const start = at;
    at += g.cands.length;
    const entries = selectTop(g.cands, stats.slice(start, at), cfg.top);
    // Only some of the stage's candidates are here, so the place is looked up.
    const base = entries.map(
      (e) => runs[start + g.cands.findIndex((c) => c.candidate === e.candidate)]!,
    );
    return { bot: g.bot, setup: g.setup, entries, base };
  });
  const confirmed = await confirmGroups(cfg, selected, workers);
  const tops = await checkEffects(
    cfg,
    selected.map((g, i) => ({ ...g, entries: confirmed[i]!.top })),
    workers,
  );
  return {
    versions: versionChange(record, codeVersion),
    stages: stages.map((s, si) => ({
      name: s.old.name,
      added: s.added,
      candidates: s.cands.length,
      bots: cfg.bots.map((bot, bi) => ({
        bot,
        top: tops[si * cfg.bots.length + bi]!,
        recorded: s.old.bots[bi]!.top,
      })),
    })),
    replacements,
  };
}
