import { abilityIndex, jobIndex } from "./content/index.js";
import { MAX_SQUADS, recruitNode, tables } from "./params.js";
import { resolveTuning, type Tuning, type TuningOverrides } from "./tuning.js";

export interface Unlocked {
  readonly jobs: readonly string[];
  readonly abilities: readonly string[];
}

export interface Member {
  readonly squad: number;
  readonly job: string;
}

export interface JobAbility {
  readonly job: string;
  readonly ability: string;
}

export interface Setup {
  readonly unlocked: Unlocked;
  /**
   * The first job of each squad, squad 1 first. Its length is the number of
   * squads, 1 to MAX_SQUADS (prototype-spec §4.3, #121).
   */
  readonly squad_jobs: readonly string[];
  /**
   * The most adventurers one squad may hold, starting members included
   * (#121). Omitted means no limit per squad; the whole party is still
   * limited by the recruit node's limit.
   */
  readonly squad_limit?: number;
  readonly start: readonly Member[];
  readonly abilities: readonly JobAbility[];
  readonly no_boss?: boolean;
  readonly tuning?: TuningOverrides;
}

export function defaultSetup(): Setup {
  return {
    unlocked: {
      jobs: tables.jobs.map((j) => j.name),
      abilities: tables.abilities.map((a) => a.name),
    },
    squad_jobs: ["warrior", "archer", "mage", "priest"],
    start: [
      { squad: 1, job: "warrior" },
      { squad: 1, job: "archer" },
    ],
    abilities: [
      { job: "warrior", ability: "brace" },
      { job: "archer", ability: "snipe" },
      { job: "mage", ability: "fireball" },
      { job: "priest", ability: "blessing" },
    ],
  };
}

export function firstPlaySetup(): Setup {
  return {
    unlocked: {
      jobs: ["warrior", "archer"],
      abilities: [],
    },
    squad_jobs: ["warrior", "archer", "warrior", "archer"],
    start: [
      { squad: 1, job: "warrior" },
      { squad: 1, job: "archer" },
    ],
    abilities: [],
  };
}

/**
 * firstStateSetup is the first state before any unlock (#120, #121): one
 * squad, one adventurer per squad, starting with one. Which jobs are open
 * and the first job are 【仮】 until #120 decides them; they follow the first
 * play (§5.2.6) for now.
 */
export function firstStateSetup(): Setup {
  return {
    unlocked: {
      jobs: ["warrior", "archer"],
      abilities: [],
    },
    squad_jobs: ["warrior"],
    squad_limit: 1,
    start: [{ squad: 1, job: "warrior" }],
    abilities: [],
  };
}

/** squadCount is the number of squads a setup has (#121). */
export function squadCount(st: Setup): number {
  return st.squad_jobs.length;
}

export interface ResolvedSetup {
  readonly jobUnlocked: readonly boolean[];
  /** One job index per squad; its length is the number of squads. */
  readonly squadJob: readonly number[];
  /** The most adventurers per squad, or 0 for no limit per squad. */
  readonly squadLimit: number;
  readonly start: readonly Member[];
  readonly abilityOf: readonly number[];
  readonly noBoss: boolean;
  readonly tuning: Tuning;
  readonly contentHash: string;
}

export function resolveSetup(st: Setup): { resolved: ResolvedSetup; errors: string[] } {
  const errs: string[] = [];
  const add = (msg: string): void => {
    errs.push(`core: setup: ${msg}`);
  };

  const jobUnlocked = new Array<boolean>(tables.jobs.length).fill(false);
  const abilityOf = new Array<number>(tables.jobs.length).fill(-1);

  for (const name of st.unlocked.jobs) {
    const j = jobIndex(tables, name);
    if (j < 0) {
      add(`unknown job "${name}"`);
    } else if (jobUnlocked[j]) {
      add(`job "${name}" unlocked twice`);
    } else {
      jobUnlocked[j] = true;
    }
  }

  const abUnlocked = new Array<boolean>(tables.abilities.length).fill(false);
  for (const name of st.unlocked.abilities) {
    const a = abilityIndex(tables, name);
    if (a < 0) {
      add(`unknown ability "${name}"`);
    } else if (abUnlocked[a]) {
      add(`ability "${name}" unlocked twice`);
    } else {
      abUnlocked[a] = true;
    }
  }

  const jobOf = (where: string, name: string): { id: number; ok: boolean } => {
    const j = jobIndex(tables, name);
    if (j < 0) {
      add(`${where}: unknown job "${name}"`);
      return { id: 0, ok: false };
    }
    if (!jobUnlocked[j]) {
      add(`${where}: job "${name}" is not unlocked`);
      return { id: 0, ok: false };
    }
    return { id: j, ok: true };
  };

  const count = st.squad_jobs.length;
  if (count < 1 || count > MAX_SQUADS) {
    add(`squad_jobs has ${count} entries, want 1 to ${MAX_SQUADS}`);
  }
  const squadJob = new Array<number>(Math.min(Math.max(count, 0), MAX_SQUADS)).fill(0);
  for (let q = 0; q < squadJob.length; q++) {
    const { id, ok } = jobOf(`squad ${q + 1}`, st.squad_jobs[q]!);
    if (ok) {
      squadJob[q] = id;
    }
  }

  const limit = recruitNode().limit;
  let squadLimit = 0;
  if (st.squad_limit !== undefined) {
    if (!Number.isSafeInteger(st.squad_limit) || st.squad_limit < 1 || st.squad_limit > limit) {
      add(`squad_limit is ${st.squad_limit}, want an integer from 1 to ${limit}`);
    } else {
      squadLimit = st.squad_limit;
    }
  }
  if (st.start.length === 0 || st.start.length > limit) {
    add(`the starting party has ${st.start.length} adventurers, want 1 to ${limit}`);
  }
  const perSquad = new Array<number>(squadJob.length).fill(0);
  for (let i = 0; i < st.start.length; i++) {
    const m = st.start[i]!;
    if (!Number.isSafeInteger(m.squad) || m.squad < 1 || m.squad > squadJob.length) {
      add(`starting member ${i}: squad ${m.squad}`);
    } else {
      perSquad[m.squad - 1]!++;
    }
    jobOf(`starting member ${i}`, m.job);
  }
  for (let q = 0; q < perSquad.length; q++) {
    if (squadLimit > 0 && perSquad[q]! > squadLimit) {
      add(`squad ${q + 1} starts with ${perSquad[q]} adventurers, over squad_limit ${squadLimit}`);
    }
  }

  for (const ja of st.abilities) {
    const { id: j, ok } = jobOf("abilities", ja.job);
    const a = abilityIndex(tables, ja.ability);
    if (a < 0) {
      add(`unknown ability "${ja.ability}"`);
    } else if (!abUnlocked[a]) {
      add(`ability "${ja.ability}" is not unlocked`);
    } else if (ok && abilityOf[j]! >= 0) {
      add(`job "${ja.job}" has two abilities`);
    } else if (ok) {
      abilityOf[j] = a;
    }
  }

  const resolvedTuning = resolveTuning(st.tuning);
  for (const err of resolvedTuning.errors) {
    errs.push(err);
  }

  return {
    resolved: {
      jobUnlocked,
      squadJob,
      squadLimit,
      start: st.start.map((m) => ({ squad: m.squad, job: m.job })),
      abilityOf,
      noBoss: st.no_boss === true,
      tuning: resolvedTuning.tuning,
      contentHash: resolvedTuning.contentHash,
    },
    errors: errs,
  };
}

export function validateSetup(st: Setup): string[] {
  return resolveSetup(st).errors;
}
