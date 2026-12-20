import { abilityIndex, jobIndex } from "./content/index.js";
import { SQUAD_COUNT, recruitNode, tables } from "./params.js";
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
  readonly squad_jobs: readonly [string, string, string, string];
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

export interface ResolvedSetup {
  readonly jobUnlocked: readonly boolean[];
  readonly squadJob: readonly [number, number, number, number];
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

  const squadJob: [number, number, number, number] = [0, 0, 0, 0];
  if (st.squad_jobs.length !== SQUAD_COUNT) {
    add(`squad_jobs has ${st.squad_jobs.length} entries, want ${SQUAD_COUNT}`);
  }
  for (let q = 0; q < Math.min(st.squad_jobs.length, SQUAD_COUNT); q++) {
    const { id, ok } = jobOf(`squad ${q + 1}`, st.squad_jobs[q]!);
    if (ok) {
      squadJob[q] = id;
    }
  }

  const limit = recruitNode().limit;
  if (st.start.length === 0 || st.start.length > limit) {
    add(`the starting party has ${st.start.length} adventurers, want 1 to ${limit}`);
  }
  for (let i = 0; i < st.start.length; i++) {
    const m = st.start[i]!;
    if (m.squad < 1 || m.squad > SQUAD_COUNT) {
      add(`starting member ${i}: squad ${m.squad}`);
    }
    jobOf(`starting member ${i}`, m.job);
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
