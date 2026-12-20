import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CommandType,
  ERR_INPUT_ORDER,
  defaultSetup,
  isqrt,
  polar,
  createViewBuffer,
  newSim,
  runSim,
  seedToU64,
  stepToward,
  validateSetup,
  type Setup,
} from "../src/index.js";
import { FNV_OFFSET_HI, FNV_OFFSET_LO, fnvInt, hex64 } from "../src/u64.js";

const HERE = dirname(fileURLToPath(import.meta.url));

describe("core math, u64, setup validation, and package boundaries", () => {
  it("computes exact integer square roots", () => {
    expect(isqrt(-5)).toBe(0);
    expect(isqrt(0)).toBe(0);
    expect(isqrt(1)).toBe(1);
    expect(isqrt(2)).toBe(1);
    expect(isqrt(4)).toBe(2);
    expect(isqrt(15)).toBe(3);
    expect(isqrt(16)).toBe(4);
    expect(isqrt(2000 * 2000)).toBe(2000);
    expect(isqrt(2000 * 2000 - 1)).toBe(1999);
    // Exhaustive check of 0..256 and every 31-bit perfect square boundary (k in 1..46340)
    for (let u = 0; u <= 256; u++) {
      const r = isqrt(u);
      expect(r * r).toBeLessThanOrEqual(u);
      expect((r + 1) * (r + 1)).toBeGreaterThan(u);
    }
    for (let k = 1; k <= 46340; k++) {
      const sq = k * k;
      expect(isqrt(sq - 1)).toBe(k - 1);
      expect(isqrt(sq)).toBe(k);
      if (sq + 1 < 0x80000000) {
        expect(isqrt(sq + 1)).toBe(k);
      }
    }
    expect(isqrt(0x7fffffff)).toBe(46340);
    expect(isqrt(0x80000000)).toBe(46340);
    // Large safe integer near 2^52
    const root = 67108863;
    expect(isqrt(root * root)).toBe(root);
    expect(isqrt(root * root - 1)).toBe(root - 1);
  });

  it("truncates polar and stepToward toward zero for negative coordinates", () => {
    expect(polar({ x: 0, y: 0 }, 1000, 180)).toEqual({ x: -1000, y: 0 });
    expect(polar({ x: 0, y: 0 }, 1000, 270)).toEqual({ x: 0, y: -1000 });
    const s = stepToward({ x: 100, y: 100 }, { x: 0, y: 0 }, 14);
    expect(s.reached).toBe(false);
    expect(s.pos.x).toBe(91);
    expect(s.pos.y).toBe(91);
  });

  it("matches FNV-1a 64-bit on negative integers (two's complement int64)", () => {
    const h = { hi: FNV_OFFSET_HI, lo: FNV_OFFSET_LO };
    fnvInt(h, -1);
    // Reference: FNV-1a 64-bit over 8 bytes of 0xff:
    let ref = 0xcbf29ce484222325n;
    const prime = 0x100000001b3n;
    const mask = 0xffffffffffffffffn;
    for (let i = 0; i < 8; i++) {
      ref = ((ref ^ 0xffn) * prime) & mask;
    }
    expect(hex64(h)).toBe(ref.toString(16).padStart(16, "0"));
  });

  it("converts seeds across safe integers and 64-bit strings", () => {
    expect(seedToU64(1)).toEqual({ hi: 0, lo: 1 });
    expect(seedToU64("18446744073709551615")).toEqual({ hi: 0xffffffff, lo: 0xffffffff });
    expect(() => seedToU64(-1)).toThrow(RangeError);
  });

  it("validates setups and rejects out-of-order inputs", () => {
    expect(validateSetup(defaultSetup())).toEqual([]);
    const bad: Setup = {
      unlocked: { jobs: ["warrior"], abilities: [] },
      squad_jobs: ["warrior", "archer", "warrior", "warrior"],
      start: [],
      abilities: [],
    };
    const errs = validateSetup(bad);
    expect(errs.length).toBeGreaterThanOrEqual(2);

    expect(() =>
      runSim({ seed: 1 }, [
        { tick: 10, type: CommandType.Move, squad: 1, point: { x: 0, y: 0 } },
        { tick: 5, type: CommandType.Move, squad: 1, point: { x: 0, y: 0 } },
      ]),
    ).toThrow(ERR_INPUT_ORDER);
  });

  it("copies Config.seed by value so caller mutation cannot alter Result.seed", () => {
    const cfg = { seed: 42 };
    const sim = newSim(cfg);
    cfg.seed = 999;
    expect(sim.result().seed).toBe(42);
  });

  it("keeps @g-iolite/core free of runtime dependencies (rule 02 §1)", () => {
    const pkg = JSON.parse(readFileSync(resolve(HERE, "../package.json"), "utf-8")) as {
      dependencies?: Record<string, string>;
    };
    expect(pkg.dependencies ?? {}).toEqual({});
  });

  it("viewInto matches view() across state transitions and shrinking arrays", () => {
    const sim = newSim({ seed: 1 });
    const buf = createViewBuffer();
    for (let t = 0; t < 4000 && !sim.over(); t++) {
      if (t % 200 === 0) {
        const expected = sim.view();
        const actual = sim.viewInto(buf);
        expect(JSON.parse(JSON.stringify(actual))).toEqual(JSON.parse(JSON.stringify(expected)));
      }
      sim.step();
    }
  });
});
