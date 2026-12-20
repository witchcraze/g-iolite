// 64-bit unsigned integer helpers built from pairs of 32-bit unsigned integers
// (uint32 hi/lo) for SplitMix64, Mul64 high bits, and FNV-1a 64-bit hashing.
// Per .agents/rules/02-simulation-core.md §2, BigInt is used ONLY in one-time
// boundary conversions (seedToU64, u64ToDecimal) and never in per-tick code.

export interface U64 {
  hi: number;
  lo: number;
}

const TWO_32 = 4294967296;
const MASK_32_BIG = 0xffffffffn;

// SplitMix64 constants:
// 0x9E3779B97F4A7C15
const SM_GAMMA_HI = 0x9e3779b9;
const SM_GAMMA_LO = 0x7f4a7c15;
// 0xBF58476D1CE4E5B9
const SM_MUL1_HI = 0xbf58476d;
const SM_MUL1_LO = 0x1ce4e5b9;
// 0x94D049BB133111EB
const SM_MUL2_HI = 0x94d049bb;
const SM_MUL2_LO = 0x133111eb;
// 0xD1B54A32D192ED03 (stream mixing multiplier)
const STREAM_MUL_HI = 0xd1b54a32;
const STREAM_MUL_LO = 0xd192ed03;

// FNV-1a 64-bit offset basis: 14695981039346656037 = 0xcbf29ce484222325
export const FNV_OFFSET_HI = 0xcbf29ce4;
export const FNV_OFFSET_LO = 0x84222325;

// seedToU64 converts a non-negative integer seed (number, bigint, string, or
// U64) into a uint64 hi/lo pair. One-time boundary conversion at run setup.
export function seedToU64(seed: U64 | number | bigint | string): U64 {
  if (typeof seed === "object" && seed !== null) {
    return { hi: seed.hi >>> 0, lo: seed.lo >>> 0 };
  }
  if (typeof seed === "number") {
    if (Number.isSafeInteger(seed) && seed >= 0) {
      return {
        hi: Math.floor(seed / TWO_32) >>> 0,
        lo: seed >>> 0,
      };
    }
    throw new RangeError(`core: seed must be a non-negative safe integer, got ${seed}`);
  }
  const b = BigInt(seed);
  if (b < 0n || b > 0xffffffffffffffffn) {
    throw new RangeError(`core: seed must fit in uint64, got ${seed}`);
  }
  return {
    hi: Number((b >> 32n) & MASK_32_BIG) >>> 0,
    lo: Number(b & MASK_32_BIG) >>> 0,
  };
}

// u64ToDecimal formats a uint64 hi/lo pair as an exact unsigned decimal string.
// One-time boundary conversion (never called per tick).
export function u64ToDecimal(h: U64): string {
  return ((BigInt(h.hi >>> 0) << 32n) | BigInt(h.lo >>> 0)).toString(10);
}

// mul64Mut multiplies (aHi, aLo) by (bHi, bLo) modulo 2^64 and writes into out.
function mul64Into(aHi: number, aLo: number, bHi: number, bLo: number, out: U64): void {
  const a0 = aLo & 0xffff;
  const a1 = aLo >>> 16;
  const b0 = bLo & 0xffff;
  const b1 = bLo >>> 16;

  const p00 = a0 * b0;
  const p01 = a0 * b1;
  const p10 = a1 * b0;
  const p11 = a1 * b1;

  const mid = (p00 >>> 16) + (p01 & 0xffff) + (p10 & 0xffff);
  out.lo = ((p00 & 0xffff) | ((mid & 0xffff) << 16)) >>> 0;
  out.hi =
    (p11 +
      (p01 >>> 16) +
      (p10 >>> 16) +
      (mid >>> 16) +
      Math.imul(aHi, bLo) +
      Math.imul(aLo, bHi)) >>>
    0;
}

// splitmixMix runs SplitMix64 mixing on (hi, lo), writing the mixed output into out.
export function splitmixMix(hi: number, lo: number, out: U64): void {
  // x = (x ^ (x >> 30)) * 0xBF58476D1CE4E5B9
  let xHi = (hi ^ (hi >>> 30)) >>> 0;
  let xLo = (lo ^ ((hi << 2) | (lo >>> 30))) >>> 0;
  mul64Into(xHi, xLo, SM_MUL1_HI, SM_MUL1_LO, out);

  // x = (x ^ (x >> 27)) * 0x94D049BB133111EB
  xHi = (out.hi ^ (out.hi >>> 27)) >>> 0;
  xLo = (out.lo ^ ((out.hi << 5) | (out.lo >>> 27))) >>> 0;
  mul64Into(xHi, xLo, SM_MUL2_HI, SM_MUL2_LO, out);

  // x ^ (x >> 31)
  out.lo = (out.lo ^ ((out.hi << 1) | (out.lo >>> 31))) >>> 0;
  out.hi = (out.hi ^ (out.hi >>> 31)) >>> 0;
}

export function addGamma(state: U64): void {
  const lo = (state.lo + SM_GAMMA_LO) >>> 0;
  const carry = lo < state.lo >>> 0 ? 1 : 0;
  state.lo = lo;
  state.hi = (state.hi + SM_GAMMA_HI + carry) >>> 0;
}

// initStreamState reproduces Go's newStream(seed, stream):
//   state = seed ^ splitmix(stream * 0xD1B54A32D192ED03)
//   next()
export function initStreamState(seed: U64, stream: number): U64 {
  const prod: U64 = { hi: 0, lo: 0 };
  mul64Into(0, stream >>> 0, STREAM_MUL_HI, STREAM_MUL_LO, prod);
  addGamma(prod);
  const mixed: U64 = { hi: 0, lo: 0 };
  splitmixMix(prod.hi, prod.lo, mixed);

  const state: U64 = {
    hi: (seed.hi ^ mixed.hi) >>> 0,
    lo: (seed.lo ^ mixed.lo) >>> 0,
  };
  // Advance once (matching Go's r.next() in newStream).
  addGamma(state);
  return state;
}

// mul64Hi32 returns the upper 32 bits of the 128-bit product (aHi:aLo) * n,
// matching Go's `hi, _ := bits.Mul64(x, uint64(n))` for 0 < n < 2^31.
export function mul64Hi32(aHi: number, aLo: number, n: number): number {
  const a0 = aLo & 0xffff;
  const a1 = aLo >>> 16;
  const low0 = a0 * n;
  const low1 = a1 * n + Math.floor(low0 / 65536);
  const carryFromLo = Math.floor(low1 / 65536);

  const h0 = aHi & 0xffff;
  const h1 = aHi >>> 16;
  const high0 = h0 * n + (carryFromLo & 0xffff);
  const high1 = h1 * n + (carryFromLo >>> 16) + Math.floor(high0 / 65536);
  return Math.floor(high1 / 65536);
}

// fnvByte updates a 64-bit FNV-1a hash with one byte (0..255).
// Since fnvPrime = 0x100000001b3 = 2^40 + 435:
//   h * 2^40 mod 2^64 adds (hLo << 8) to hHi;
//   h * 435 uses safe-integer multiplication on hLo (< 2^32 * 435 < 2^53).
export function fnvByte(h: U64, b: number): void {
  const lo = (h.lo ^ (b & 0xff)) >>> 0;
  const hi = h.hi >>> 0;
  const prodLo = lo * 435;
  const newLo = prodLo >>> 0;
  const carry = Math.floor(prodLo / TWO_32);
  const newHi = (Math.imul(hi, 435) + carry + ((lo << 8) >>> 0)) >>> 0;
  h.lo = newLo;
  h.hi = newHi;
}

// fnvInt folds a signed safe integer as 8 little-endian two's-complement bytes,
// matching Go's fnvInt(h, int64(v)).
export function fnvInt(h: U64, v: number): void {
  let lo: number;
  let hi: number;
  if (v >= 0) {
    lo = v >>> 0;
    hi = Math.floor(v / TWO_32) >>> 0;
  } else {
    const absV = -v;
    const rem = absV % TWO_32;
    lo = rem === 0 ? 0 : (TWO_32 - rem) >>> 0;
    const borrow = lo === 0 ? 0 : 1;
    hi = (TWO_32 - Math.floor(absV / TWO_32) - borrow) >>> 0;
  }
  fnvByte(h, lo & 0xff);
  fnvByte(h, (lo >>> 8) & 0xff);
  fnvByte(h, (lo >>> 16) & 0xff);
  fnvByte(h, (lo >>> 24) & 0xff);
  fnvByte(h, hi & 0xff);
  fnvByte(h, (hi >>> 8) & 0xff);
  fnvByte(h, (hi >>> 16) & 0xff);
  fnvByte(h, (hi >>> 24) & 0xff);
}

// fnvString folds an ASCII string byte-by-byte into the FNV-1a hash.
export function fnvString(h: U64, str: string): void {
  for (let i = 0; i < str.length; i++) {
    fnvByte(h, str.charCodeAt(i) & 0xff);
  }
}

export function hex64(h: U64): string {
  return (h.hi >>> 0).toString(16).padStart(8, "0") + (h.lo >>> 0).toString(16).padStart(8, "0");
}
