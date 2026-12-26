import { COS_TABLE } from "./trigTable.js";
import { addGamma, initStreamState, mul64Hi32, splitmixMix, type U64 } from "./u64.js";
import type { Vec } from "./command.js";

// Stream ids. Never renumber them: recorded replays depend on them.
export const STREAM_PLACEMENT = 1;
export const STREAM_SPAWN = 2;
export const STREAM_ESCALATION = 3;
export const STREAM_MID_BOSS = 4;
export const STREAM_BOSS = 5;
/** Terrain of the run (prototype-spec §3.5, #150). */
export const STREAM_TERRAIN = 6;
/** Fixed nest profiles and composition draws, separate from the legacy spawn stream. */
export const STREAM_NEST_PROFILE = 7;
export const STREAM_NEST_MIX = 8;
export const STREAM_SITE_STRIKE = 9;

const TWO_32 = 4294967296;

// Rng is the core's deterministic SplitMix64 random number stream.
export class Rng {
  private readonly state: U64;
  private readonly tmp: U64 = { hi: 0, lo: 0 };

  constructor(seed: U64, stream: number) {
    this.state = initStreamState(seed, stream);
  }

  // intn returns a number in [0, n) for 0 < n < 2^31.
  intn(n: number): number {
    addGamma(this.state);
    splitmixMix(this.state.hi, this.state.lo, this.tmp);
    return mul64Hi32(this.tmp.hi, this.tmp.lo, n);
  }

  // percent reports true with probability p/100.
  percent(p: number): boolean {
    return this.intn(100) < p;
  }
}

// Precomputed integer tables for exact 31-bit isqrt (built without Math.sqrt).
const SQRT_SMALL = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let r = 0;
  while ((r + 1) * (r + 1) <= i) r++;
  SQRT_SMALL[i] = r;
}
const SQRT_INIT = new Uint16Array(256);
for (let i = 0; i < 256; i++) {
  const v = i * 256 + 128;
  let r = 0;
  while ((r + 1) * (r + 1) <= v) r++;
  SQRT_INIT[i] = r;
}

// isqrt returns the integer square root of x (rounded down) for 0 <= x <= 2^53 - 1.
// Uses pure integer arithmetic so Math.sqrt is never called (rule 02 §2).
export function isqrt(x: number): number {
  if (x <= 0) {
    return 0;
  }
  if (x < 0x80000000) {
    const u = x | 0;
    if (u < 256) {
      return SQRT_SMALL[u]!;
    }
    const exp = ((31 - Math.clz32(u)) >> 1) - 3;
    const idx = u >>> (exp << 1);
    const g = SQRT_INIT[idx]!;
    const r0 = exp >= 4 ? g << (exp - 4) : g >> (4 - exp);
    let r = (r0 + ((u / r0) | 0)) >> 1;
    if (r * r > u) {
      do {
        r--;
      } while (r * r > u);
    } else {
      while ((r + 1) * (r + 1) <= u) {
        r++;
      }
    }
    return r;
  }
  if (x < TWO_32) {
    const u = x >>> 0;
    const bitLen = 32 - Math.clz32(u);
    let r = 1 << ((bitLen + 1) >>> 1);
    for (;;) {
      const nr = (r + Math.trunc(u / r)) >>> 1;
      if (nr >= r) {
        return r;
      }
      r = nr;
    }
  }
  const hi = Math.floor(x / TWO_32);
  const bitLen = 32 + (32 - Math.clz32(hi));
  let r = 1 << Math.trunc((bitLen + 1) / 2);
  for (;;) {
    const nr = Math.floor((r + Math.floor(x / r)) / 2);
    if (nr >= r) {
      return r;
    }
    r = nr;
  }
}

// compoundCap bounds the multipliers of compound so that multipliers times
// prices/stats stay well within safe integers (< 2^53).
export const COMPOUND_CAP = 1_000_000_000_000;

// compound returns per-mille multipliers 1000, floor(1000*(100+p)/100), ...
// for 0..n steps, capped at cap.
export function compound(p: number, n: number, cap = COMPOUND_CAP): number[] {
  const m = new Array<number>(n + 1);
  m[0] = 1000;
  for (let i = 1; i <= n; i++) {
    m[i] = Math.min(Math.trunc((m[i - 1]! * (100 + p)) / 100), cap);
  }
  return m;
}

export function normDeg(d: number): number {
  let r = d % 360;
  if (r < 0) {
    r += 360;
  }
  return r;
}

export function cosDeg(d: number): number {
  return COS_TABLE[normDeg(d)]!;
}

export function sinDeg(d: number): number {
  return COS_TABLE[normDeg(d - 90)]!;
}

// polar returns origin + r in direction d, each coordinate rounded toward zero.
export function polar(origin: Vec, r: number, d: number): Vec {
  return {
    x: origin.x + Math.trunc((r * cosDeg(d)) / 10000),
    y: origin.y + Math.trunc((r * sinDeg(d)) / 10000),
  };
}

/** The whole degree that points nearest from one place to another (the lowest on a tie). */
export function bearing(from: Vec, to: Vec): number {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  let best = 0;
  let bestDot = 0;
  for (let d = 0; d < 360; d++) {
    const dot = dx * cosDeg(d) + dy * sinDeg(d);
    if (dot > bestDot) {
      best = d;
      bestDot = dot;
    }
  }
  return best;
}

export function angleDiff(a: number, b: number): number {
  let d = normDeg(a - b);
  if (d > 180) {
    d = 360 - d;
  }
  return d;
}

export function dist2(a: Vec, b: Vec): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

export function dist(a: Vec, b: Vec): number {
  return isqrt(dist2(a, b));
}

export function nearer(d2: number, have: boolean, bestD: number): { d: number; ok: boolean } {
  if (have && d2 >= (bestD + 1) * (bestD + 1)) {
    return { d: 0, ok: false };
  }
  const d = isqrt(d2);
  return { d, ok: !have || d < bestD };
}

export function within(a: Vec, b: Vec, r: number): boolean {
  return dist2(a, b) < (r + 1) * (r + 1);
}

// stepToward moves from p toward target by at most speed.
export function stepToward(p: Vec, target: Vec, speed: number): { pos: Vec; reached: boolean } {
  const dx = target.x - p.x;
  const dy = target.y - p.y;
  const d2 = dx * dx + dy * dy;
  const s1 = speed + 1;
  if (d2 < s1 * s1) {
    return { pos: { x: target.x, y: target.y }, reached: true };
  }
  const d = isqrt(d2);
  return {
    pos: {
      x: p.x + Math.trunc((dx * speed) / d),
      y: p.y + Math.trunc((dy * speed) / d),
    },
    reached: false,
  };
}
