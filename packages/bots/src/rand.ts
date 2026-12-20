import { addGamma, mul64Hi32, seedToU64, splitmixMix, type U64 } from "@g-iolite/core";

/**
 * BotRng is a bot's own random number generator: SplitMix64, seeded from the
 * bot seed only (rule 02 §2 "Bots"). Matches Go's bots/rand.go bit-for-bit.
 */
export class BotRng {
  private readonly state: U64;
  private readonly tmp: U64 = { hi: 0, lo: 0 };

  constructor(seed: U64 | number | bigint | string) {
    this.state = seedToU64(seed);
    // Advance once on initialization (matching Go's newRNG calling r.next()).
    addGamma(this.state);
  }

  /** intn returns a number in [0, n) for 0 < n < 2^31. */
  intn(n: number): number {
    addGamma(this.state);
    splitmixMix(this.state.hi, this.state.lo, this.tmp);
    return mul64Hi32(this.tmp.hi, this.tmp.lo, n);
  }
}
