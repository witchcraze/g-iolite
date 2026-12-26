import type { Result } from "../result.js";
import { abilityRankRequirement, defaultChart, isAvailable, type Chart } from "./chart.js";

/**
 * What a player keeps between runs, as far as the chart needs it. save.ts adds
 * the rest of the saved form (0002 §4.4).
 */
export interface Profile {
  /** 星章 left to spend. */
  readonly stars: number;
  /** IDs of the opened chart items. Their order has no meaning. */
  readonly opened: readonly string[];
  /** Already purchased in schema 1/2, before rank became a requirement.
   * Never grants a new item and is not proof of purchases for a server.
   */
  readonly legacy_abilities?: readonly string[];
}

/** Why a meta function refused. Seen from outside: never rename. */
export const MetaReason = {
  BadProfile: "bad_profile",
  NewerVersion: "newer_version",
  UnknownItem: "unknown_item",
  AlreadyOpen: "already_open",
  NotAvailable: "not_available",
  MissingRequirement: "missing_requirement",
  NotEnoughStars: "not_enough_stars",
  SquadCount: "squad_count",
  LockedSquad: "locked_squad",
  LockedJob: "locked_job",
  LockedAbility: "locked_ability",
  LockedGoddess: "locked_goddess",
  AbilitySlots: "ability_slots",
  RepeatedSquad: "repeated_squad",
} as const;

export type MetaReasonValue = (typeof MetaReason)[keyof typeof MetaReason];

export interface MetaError {
  readonly reason: MetaReasonValue;
  /** For logs and tests; screens word the reason themselves. */
  readonly detail: string;
}

export type MetaResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: readonly MetaError[] };

export function refuse(reason: MetaReasonValue, detail: string): MetaResult<never> {
  return { ok: false, errors: [{ reason, detail }] };
}

export function newProfile(): Profile {
  return { stars: 0, opened: [] };
}

/** Lists the problems of a profile. Takes unknown data, since saved profiles may be damaged. */
export function checkProfile(profile: unknown, chart: Chart = defaultChart()): MetaError[] {
  const errs: MetaError[] = [];
  const add = (detail: string): void => {
    errs.push({ reason: MetaReason.BadProfile, detail });
  };
  if (typeof profile !== "object" || profile === null) {
    add("the profile is not an object");
    return errs;
  }
  const {
    stars,
    opened,
    legacy_abilities: legacy,
  } = profile as {
    stars?: unknown;
    opened?: unknown;
    legacy_abilities?: unknown;
  };
  if (!Number.isSafeInteger(stars) || (stars as number) < 0) {
    add(`stars is ${String(stars)}, want an integer of 0 or more`);
  }
  if (!Array.isArray(opened)) {
    add("opened is not a list");
    return errs;
  }
  const list = opened as readonly unknown[];
  const exemptions: string[] = [];
  if (legacy !== undefined) {
    if (!Array.isArray(legacy)) {
      add("legacy_abilities is not a list");
    } else {
      for (const id of legacy as readonly unknown[]) {
        const it = chart.find((c) => c.id === id);
        const rank = typeof id === "string" ? abilityRankRequirement(id) : undefined;
        if (
          typeof id !== "string" ||
          it?.effect.kind !== "ability" ||
          !list.includes(id) ||
          rank === undefined ||
          !it.requires.includes(rank) ||
          list.includes(rank) ||
          exemptions.includes(id)
        ) {
          add("invalid legacy ability exception");
        } else {
          exemptions.push(id);
        }
      }
    }
  }
  for (let i = 0; i < list.length; i++) {
    const id = list[i];
    const it = chart.find((c) => c.id === id);
    if (it === undefined) {
      add(`unknown item "${String(id)}"`);
      continue;
    }
    if (list.indexOf(id) !== i) {
      add(`item "${it.id}" is opened twice`);
      continue;
    }
    if (!isAvailable(it)) {
      add(`item "${it.id}" is not available yet`);
    }
    for (const need of it.requires) {
      if (
        !list.includes(need) &&
        !(exemptions.includes(it.id) && need === abilityRankRequirement(it.id))
      ) {
        add(`item "${it.id}" is open without "${need}"`);
      }
    }
  }
  return errs;
}

/** Pays for one item and opens it. The given profile is not changed. */
export function openItem<P extends Profile>(
  profile: P,
  id: string,
  chart: Chart = defaultChart(),
): MetaResult<P> {
  const bad = checkProfile(profile, chart);
  if (bad.length > 0) {
    return { ok: false, errors: bad };
  }
  const it = chart.find((c) => c.id === id);
  if (it === undefined) {
    return refuse(MetaReason.UnknownItem, `unknown item "${id}"`);
  }
  if (profile.opened.includes(id)) {
    return refuse(MetaReason.AlreadyOpen, `item "${id}" is already open`);
  }
  if (!isAvailable(it)) {
    return refuse(MetaReason.NotAvailable, `item "${id}" is not available yet`);
  }
  const missing = it.requires.filter((need) => !profile.opened.includes(need));
  if (missing.length > 0) {
    return refuse(MetaReason.MissingRequirement, `item "${id}" needs ${missing.join(", ")}`);
  }
  if (profile.stars < it.price) {
    return refuse(
      MetaReason.NotEnoughStars,
      `item "${id}" costs ${it.price}, the profile has ${profile.stars}`,
    );
  }
  // Chart order, so the same set of items is the same profile.
  const opened = chart.filter((c) => c.id === id || profile.opened.includes(c.id)).map((c) => c.id);
  const legacy = profile.legacy_abilities?.filter(
    (ability) => !opened.includes(abilityRankRequirement(ability)!),
  );
  return {
    ok: true,
    value: {
      ...profile,
      stars: profile.stars - it.price,
      opened,
      ...(profile.legacy_abilities !== undefined
        ? { legacy_abilities: legacy !== undefined && legacy.length > 0 ? legacy : undefined }
        : {}),
    },
  };
}

/** 【仮】 Points of a run's score for one 星章 (prototype-spec §4.5). */
export const SCORE_PER_STAR = 10;

/** The fields of a result that 星章 come from. */
export type ScoredResult = Pick<Result, "score" | "score_nests" | "score_apex">;

/** 星章 of one run and where they came from; the three parts add up to the total. */
export interface RunStars {
  readonly total: number;
  readonly kills: number;
  readonly nests: number;
  readonly apexes: number;
  /** Ordinary completed-run minimum shortfall, absent for historical rewards. */
  readonly completion_bonus?: number;
}

/** 星章 earned by a finished run: one for every SCORE_PER_STAR points of its score. */
export function starsForRun(result: ScoredResult): RunStars {
  const total = Math.trunc(result.score / SCORE_PER_STAR);
  const nests = Math.trunc(result.score_nests / SCORE_PER_STAR);
  const apexes = Math.trunc(result.score_apex / SCORE_PER_STAR);
  // The rest, so what the three roundings drop is not lost.
  return { total, kills: total - nests - apexes, nests, apexes };
}

/**
 * Adds what a finished run earned. The given profile is not changed. Stops at
 * the largest number that checkProfile takes, or the save could not be read again.
 */
export function applyRunResult<P extends Profile>(profile: P, result: ScoredResult): P {
  const stars = Math.min(profile.stars + starsForRun(result).total, Number.MAX_SAFE_INTEGER);
  return { ...profile, stars };
}
