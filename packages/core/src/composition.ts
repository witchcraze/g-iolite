import type { Rng } from "./num.js";
import {
  ENEMY_FAST,
  ENEMY_NORMAL,
  ENEMY_RANGED,
  ENEMY_STRONG,
  TICKS_PER_SECOND,
} from "./params.js";

/** Fixed nest tendencies in the opt-in #413 trial (not production balance). */
export type NestProfile = "group" | "strong" | "fast";
export type CompositionPhase = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** Percentages for a tendency, or actual head counts for a planned spawn. */
export interface EnemyKindAmounts {
  normal: number;
  strong: number;
  fast: number;
  /** Absent for all legacy trials; explicit zero in the new candidate trial. */
  ranged?: number;
}

export interface NestComposition {
  profile: NestProfile;
  phase: CompositionPhase;
  allocation_weight: number;
  swarm_percent: number;
  kind_percent: EnemyKindAmounts;
}

interface Candidate {
  readonly weight: number;
  readonly swarm: number;
  readonly rates: readonly (readonly [strong: number, fast: number])[];
}
const CANDIDATES: Readonly<Record<NestProfile, Candidate>> = {
  group: {
    weight: 2,
    swarm: 60,
    rates: [
      [0, 10],
      [5, 10],
      [10, 10],
      [15, 10],
    ],
  },
  strong: {
    weight: 1,
    swarm: 20,
    rates: [
      [10, 0],
      [20, 5],
      [35, 5],
      [50, 5],
    ],
  },
  fast: {
    weight: 1,
    swarm: 20,
    rates: [
      [0, 30],
      [5, 30],
      [10, 35],
      [15, 40],
    ],
  },
};

/** Profile selection at forecast: the two initial non-small nests introduce
 * different allowed threats before supplementary nests draw with replacement.
 */
export function chooseProfile(
  rng: Rng,
  nestID: number,
  small: boolean,
  initial: boolean,
  previous: NestProfile | undefined,
  strongAllowed: boolean,
  fastAllowed: boolean,
): NestProfile {
  if (small) return "group";
  const special: NestProfile[] = [];
  if (strongAllowed) special.push("strong");
  if (fastAllowed) special.push("fast");
  if (initial && nestID <= 3) {
    const remaining = special.filter((p) => p !== previous);
    return remaining.length === 0 ? "group" : remaining[rng.intn(remaining.length)]!;
  }
  const allowed: NestProfile[] = ["group", ...special];
  return allowed[rng.intn(allowed.length)]!;
}

/** Called only when a new window has room to decide at least one enemy. */
export function advancePhase(
  current: CompositionPhase,
  depth: number,
  objectives: number,
  rangedAllowed = false,
  exposedRangedPhase: CompositionPhase = 0,
): CompositionPhase {
  if (current === 0 && depth >= 4 && objectives >= 1) return 1;
  if (current === 1 && depth >= 7 && objectives >= 2) return 2;
  if (current === 2 && depth >= 10 && objectives >= 3) return 3;
  if (rangedAllowed) {
    if (current === 3 && depth >= 13 && objectives >= 4) return 4;
    if (current === 4 && depth >= 16 && objectives >= 5 && exposedRangedPhase >= 4) return 5;
    if (current === 5 && depth >= 19 && objectives >= 6 && exposedRangedPhase >= 5) return 6;
  }
  return current;
}

/** Ordinary mode has an introductory all-normal wave, followed by the
 * existing rates, one step per nonempty decision. Time keeps the pressure
 * moving even without conquests; rapid conquest can reveal the next step.
 * These prototype boundaries are provisional, not tied to MP purchases. */
export function advanceNormalPhase(
  current: CompositionPhase,
  windowStart: number,
  depth: number,
  objectives: number,
  firstNonempty: boolean,
): CompositionPhase {
  if (firstNonempty || current >= 4) return current;
  const seconds = [45, 120, 240, 360][current]!;
  const deeper = depth >= 4 + 3 * current && objectives >= current + 1;
  return deeper || windowStart >= seconds * TICKS_PER_SECOND
    ? ((current + 1) as CompositionPhase)
    : current;
}

function kindRates(
  profile: NestProfile,
  phase: CompositionPhase,
  ordinary: boolean,
): readonly [number, number] {
  if (ordinary && phase === 0) return [0, 0];
  return CANDIDATES[profile].rates[Math.min(ordinary ? phase - 1 : phase, 3)]!;
}

/** New phases retain the three fixed tendencies and replace only normal weight. */
function rangedRate(phase: CompositionPhase, allowed: boolean, early = false): number {
  return allowed ? (phase === 4 ? 5 : phase === 5 ? 10 : phase === 6 ? 20 : early ? 5 : 0) : 0;
}

export function writeComposition(
  out: NestComposition,
  profile: NestProfile,
  phase: CompositionPhase,
  strongAllowed: boolean,
  fastAllowed: boolean,
  rangedAllowed = false,
  earlyRanged = false,
  ordinary = false,
): void {
  const candidate = CANDIDATES[profile];
  const [strong, fast] = kindRates(profile, phase, ordinary);
  out.profile = profile;
  out.phase = phase;
  out.allocation_weight = candidate.weight;
  out.swarm_percent = candidate.swarm;
  out.kind_percent.strong = strongAllowed ? strong : 0;
  out.kind_percent.fast = fastAllowed ? fast : 0;
  const ranged = rangedRate(phase, rangedAllowed, earlyRanged);
  if (rangedAllowed) out.kind_percent.ranged = ranged;
  else delete out.kind_percent.ranged;
  out.kind_percent.normal = 100 - out.kind_percent.strong - out.kind_percent.fast - ranged;
}

export function emptyComposition(): NestComposition {
  return {
    profile: "group",
    phase: 0,
    allocation_weight: 0,
    swarm_percent: 0,
    kind_percent: { normal: 0, strong: 0, fast: 0 },
  };
}

export function profileWeight(profile: NestProfile): number {
  return CANDIDATES[profile].weight;
}
export function profileSwarm(profile: NestProfile): number {
  return CANDIDATES[profile].swarm;
}

export function pickKind(
  rng: Rng,
  profile: NestProfile,
  phase: CompositionPhase,
  strongAllowed: boolean,
  fastAllowed: boolean,
  rangedAllowed = false,
  earlyRanged = false,
  ordinary = false,
): number {
  const [strong, fast] = kindRates(profile, phase, ordinary);
  const s = strongAllowed ? strong : 0;
  const f = fastAllowed ? fast : 0;
  const draw = rng.intn(100);
  // Same one draw, same legacy thresholds; new kinds replace only normal.
  if (draw < s) return ENEMY_STRONG;
  if (draw < s + f) return ENEMY_FAST;
  return draw < s + f + rangedRate(phase, rangedAllowed, earlyRanged) ? ENEMY_RANGED : ENEMY_NORMAL;
}
