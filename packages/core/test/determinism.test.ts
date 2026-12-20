import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createViewBuffer, newSim, type Command, type Config, type Result } from "../src/index.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CONFORMANCE_DIR = resolve(HERE, "../../../testdata/conformance");

interface CoreConformanceCase {
  name: string;
  seed: number;
  config: Config;
  inputs: Command[];
  expected: Result;
}

interface CoreConformanceFile {
  format_version: number;
  rules_version: number;
  cases: CoreConformanceCase[];
}

interface NonSafeIntegerHit {
  readonly path: string;
  readonly value: number;
}

/**
 * Recursively walks `value` without allocating path strings on the happy path.
 * Returns the first non-safe-integer number found (with its field path), or null.
 */
function findNonSafeInteger(value: unknown): NonSafeIntegerHit | null {
  const stack: (string | number)[] = [];

  const formatPath = (): string => {
    let out = "";
    for (let i = 0; i < stack.length; i++) {
      const seg = stack[i]!;
      if (typeof seg === "number") {
        out += `[${seg}]`;
      } else {
        out += out.length === 0 ? seg : `.${seg}`;
      }
    }
    return out;
  };

  const walk = (v: unknown): NonSafeIntegerHit | null => {
    if (typeof v === "number") {
      return Number.isSafeInteger(v) ? null : { path: formatPath(), value: v };
    }
    if (v === null || typeof v !== "object") {
      return null;
    }
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) {
        const elem = v[i];
        if (typeof elem === "number") {
          if (!Number.isSafeInteger(elem)) {
            stack.push(i);
            const hit = { path: formatPath(), value: elem };
            stack.pop();
            return hit;
          }
        } else if (elem !== null && typeof elem === "object") {
          stack.push(i);
          const hit = walk(elem);
          stack.pop();
          if (hit !== null) {
            return hit;
          }
        }
      }
      return null;
    }
    if (ArrayBuffer.isView(v)) {
      if (v instanceof Float64Array || v instanceof Float32Array) {
        for (let i = 0; i < v.length; i++) {
          const elem = v[i]!;
          if (!Number.isSafeInteger(elem)) {
            stack.push(i);
            const hit = { path: formatPath(), value: elem };
            stack.pop();
            return hit;
          }
        }
      }
      // Int8/Uint8/Int16/Uint16/Int32/Uint32 typed arrays only store safe integers by construction.
      return null;
    }
    const obj = v as Record<string, unknown>;
    for (const key in obj) {
      if (!Object.prototype.hasOwnProperty.call(obj, key)) {
        continue;
      }
      const prop = obj[key];
      if (typeof prop === "number") {
        if (!Number.isSafeInteger(prop)) {
          stack.push(key);
          const hit = { path: formatPath(), value: prop };
          stack.pop();
          return hit;
        }
      } else if (prop !== null && typeof prop === "object") {
        stack.push(key);
        const hit = walk(prop);
        stack.pop();
        if (hit !== null) {
          return hit;
        }
      }
    }
    return null;
  };

  return walk(value);
}

function assertSafeIntegers(
  label: string,
  tick: number,
  rootName: "state" | "view" | "result",
  value: unknown,
): void {
  const hit = findNonSafeInteger(value);
  if (hit !== null) {
    const field = hit.path ? `${rootName}.${hit.path}` : rootName;
    throw new Error(
      `${label} tick=${tick} ${field}: non-safe-integer number ${String(hit.value)} (rule 02 §2)`,
    );
  }
}

describe("core safe-integer determinism check (rule 02 §2, #32)", () => {
  it("reports tick and field path when a non-integer or out-of-range number appears", () => {
    expect(() =>
      assertSafeIntegers("synthetic", 42, "state", {
        guildHP: 100,
        advs: [{ id: 1, hp: 12.5 }],
      }),
    ).toThrow(/synthetic tick=42 state\.advs\[0\]\.hp: non-safe-integer number 12\.5/);

    expect(() =>
      assertSafeIntegers("synthetic", 99, "view", {
        tick: 99,
        loot: Number.MAX_SAFE_INTEGER + 2,
      }),
    ).toThrow(/synthetic tick=99 view\.loot: non-safe-integer number/);

    expect(() =>
      assertSafeIntegers("synthetic", 10, "state", {
        aliveTauntLim: new Float64Array([100, 1.25]),
      }),
    ).toThrow(/synthetic tick=10 state\.aliveTauntLim\[1\]: non-safe-integer number 1\.25/);
  });

  const runsData = JSON.parse(
    readFileSync(resolve(CONFORMANCE_DIR, "core-runs.json"), "utf-8"),
  ) as CoreConformanceFile;

  it("keeps every number in Sim state, View, and Result a safe integer on every tick across all conformance runs", () => {
    const viewBuf = createViewBuffer();

    for (const c of runsData.cases) {
      const label = `${c.name} seed=${c.seed}`;
      const sim = newSim(c.config);
      let idx = 0;

      while (!sim.over()) {
        const view = sim.viewInto(viewBuf);
        const tick = view.tick;
        assertSafeIntegers(label, tick, "state", sim);
        assertSafeIntegers(label, tick, "view", view);

        const start = idx;
        while (idx < c.inputs.length && c.inputs[idx]!.tick === tick) {
          idx++;
        }
        sim.step(start === idx ? [] : c.inputs.slice(start, idx));
      }

      const finalResult = sim.result();
      assertSafeIntegers(label, finalResult.end_tick, "state", sim);
      assertSafeIntegers(label, finalResult.end_tick, "result", finalResult);
    }
  }, 60_000);
});
