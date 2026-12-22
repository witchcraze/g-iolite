import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), "../..");

const eslint = new ESLint({ cwd: REPO_ROOT });

async function lintSnippet(relPath: string, code: string) {
  const results = await eslint.lintText(code, { filePath: resolve(REPO_ROOT, relPath) });
  return results[0]?.messages ?? [];
}

describe("ESLint TypeScript determinism rules (rule 02 §2, #32)", () => {
  const targets = ["packages/core/src/__check__.ts", "packages/bots/src/__check__.ts"] as const;

  for (const filePath of targets) {
    it(`rejects banned APIs, non-integer Math, async/await, BigInt, and comparator-less sort in ${filePath}`, async () => {
      const cases: readonly { name: string; code: string; expectedRule: string }[] = [
        {
          name: "Date.now()",
          code: "export const t = Date.now();\n",
          expectedRule: "no-restricted-globals",
        },
        {
          name: "performance.now()",
          code: "export const t = performance.now();\n",
          expectedRule: "no-restricted-globals",
        },
        {
          name: "setTimeout",
          code: "export const id = setTimeout(() => {}, 10);\n",
          expectedRule: "no-restricted-globals",
        },
        {
          name: "globalThis.Date",
          code: "export const t = globalThis.Date.now();\n",
          expectedRule: "no-restricted-properties",
        },
        {
          name: "Math.random()",
          code: "export const r = Math.random();\n",
          expectedRule: "no-restricted-properties",
        },
        {
          name: "Math.sin()",
          code: "export const s = Math.sin(1);\n",
          expectedRule: "no-restricted-syntax",
        },
        {
          name: "Math.sqrt()",
          code: "export const s = Math.sqrt(4);\n",
          expectedRule: "no-restricted-syntax",
        },
        {
          name: "Math.round()",
          code: "export const s = Math.round(1);\n",
          expectedRule: "no-restricted-syntax",
        },
        {
          name: "computed Math access",
          code: 'export const s = Math["sin"](1);\n',
          expectedRule: "no-restricted-syntax",
        },
        {
          name: "Promise",
          code: "export const p = Promise.resolve(1);\n",
          expectedRule: "no-restricted-globals",
        },
        {
          name: "async function",
          code: "export async function f(): Promise<number> { return 1; }\n",
          expectedRule: "no-restricted-syntax",
        },
        {
          name: "top-level await",
          code: "export const v = await 1;\n",
          expectedRule: "no-restricted-syntax",
        },
        {
          name: "BigInt literal",
          code: "export const b = 1n;\n",
          expectedRule: "no-restricted-syntax",
        },
        {
          name: "BigInt()",
          code: "export const b = BigInt(1);\n",
          expectedRule: "no-restricted-syntax",
        },
        {
          name: "sort() without comparator",
          code: "export function f(a: number[]): number[] { return a.sort(); }\n",
          expectedRule: "no-restricted-syntax",
        },
        {
          name: "toSorted() without comparator",
          code: "export function f(a: number[]): number[] { return a.toSorted(); }\n",
          expectedRule: "no-restricted-syntax",
        },
        {
          name: "globalThis.Math",
          code: "export const s = globalThis.Math.sin(1);\n",
          expectedRule: "no-restricted-properties",
        },
        {
          name: "Math destructuring",
          code: "const { sin } = Math;\nexport const s = sin(1);\n",
          expectedRule: "no-restricted-syntax",
        },
        {
          name: "for-await-of",
          code: "for await (const x of []) { void x; }\n",
          expectedRule: "no-restricted-syntax",
        },
      ];

      for (const c of cases) {
        const msgs = await lintSnippet(filePath, c.code);
        const matched = msgs.filter((m) => m.severity === 2 && m.ruleId === c.expectedRule);
        expect(
          matched.length,
          `Expected ${c.expectedRule} error for "${c.name}" in ${filePath}, got: ${JSON.stringify(msgs)}`,
        ).toBeGreaterThan(0);
        expect(matched[0]!.line).toBe(1);
      }
    });

    it(`allows integer-domain Math functions and comparator sort in ${filePath}`, async () => {
      const allowedCode = [
        "export function ok(a: number, b: number, xs: number[]): number[] {",
        "  const v =",
        "    Math.trunc(a) +",
        "    Math.floor(a) +",
        "    Math.ceil(a) +",
        "    Math.abs(a) +",
        "    Math.min(a, b) +",
        "    Math.max(a, b) +",
        "    Math.sign(a) +",
        "    Math.imul(a, b) +",
        "    Math.clz32(a);",
        "  return [...xs, v].sort((x, y) => x - y);",
        "}",
        "",
      ].join("\n");

      const msgs = await lintSnippet(filePath, allowedCode);
      expect(msgs.filter((m) => m.severity === 2)).toEqual([]);
    });
  }

  it("allows BigInt in packages/core/src/u64.ts while still enforcing Math/sort/await bans", async () => {
    const okMsgs = await lintSnippet(
      "packages/core/src/u64.ts",
      "export const x = BigInt(1) + 1n;\n",
    );
    expect(okMsgs.filter((m) => m.severity === 2)).toEqual([]);

    const badMsgs = await lintSnippet(
      "packages/core/src/u64.ts",
      "export const y = Math.sin(1);\n",
    );
    expect(badMsgs.some((m) => m.severity === 2 && m.ruleId === "no-restricted-syntax")).toBe(true);
  });
});

describe("ESLint boundary of packages/core/src/meta (0002 §2, #167)", () => {
  const importRule = async (relPath: string, code: string) =>
    (await lintSnippet(relPath, code)).filter(
      (m) => m.severity === 2 && m.ruleId === "no-restricted-imports",
    );

  it("rejects imports of meta from the simulation, its content, and bots", async () => {
    const cases: readonly (readonly [string, string])[] = [
      ["packages/core/src/sim.ts", 'import { planRun } from "./meta/index.js";\nplanRun;\n'],
      ["packages/core/src/index.ts", 'export * from "./meta/index.js";\n'],
      ["packages/core/src/setup.ts", 'import type { Profile } from "./meta/profile.js";\n'],
      ["packages/core/src/content/check.ts", 'export * from "../meta/chart.js";\n'],
      ["packages/bots/src/goddess.ts", 'export * from "@g-iolite/core/meta";\n'],
    ];
    for (const [file, code] of cases) {
      expect((await importRule(file, code)).length, `${file}: ${code}`).toBeGreaterThan(0);
    }
  });

  it("lets meta import the core and its own files", async () => {
    const code = 'export * from "../setup.js";\nexport * from "./chart.js";\n';
    expect(await importRule("packages/core/src/meta/plan.ts", code)).toEqual([]);
  });
});
