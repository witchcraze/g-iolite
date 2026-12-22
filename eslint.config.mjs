import js from "@eslint/js";
import eslintConfigPrettier from "eslint-config-prettier";
import tseslint from "typescript-eslint";

const DETERMINISM_FORBIDDEN_GLOBALS = [
  "Date",
  "performance",
  "setTimeout",
  "setInterval",
  "setImmediate",
  "clearTimeout",
  "clearInterval",
  "clearImmediate",
  "queueMicrotask",
  "requestAnimationFrame",
  "crypto",
  "Promise",
  "Worker",
  "SharedArrayBuffer",
  "Atomics",
  "BigInt64Array",
  "BigUint64Array",
  "process",
  "console",
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "window",
  "document",
  "localStorage",
  "sessionStorage",
  "indexedDB",
];

const DETERMINISM_RESTRICTED_PROPERTIES = [
  {
    object: "Math",
    property: "random",
    message: "Use a project-owned seeded SplitMix64 RNG instead of Math.random (rule 02 §2).",
  },
  {
    object: "globalThis",
    property: "Math",
    message:
      "Call allowed integer-domain Math functions directly instead of globalThis.Math (rule 02 §2).",
  },
  {
    object: "self",
    property: "Math",
    message:
      "Call allowed integer-domain Math functions directly instead of self.Math (rule 02 §2).",
  },
  ...DETERMINISM_FORBIDDEN_GLOBALS.flatMap((name) => [
    {
      object: "globalThis",
      property: name,
      message: `globalThis.${name} is forbidden in deterministic core/bot code (rule 02 §2).`,
    },
    {
      object: "self",
      property: name,
      message: `self.${name} is forbidden in deterministic core/bot code (rule 02 §2).`,
    },
  ]),
];

// Determinism syntax rules that apply to ALL non-test files in core (including u64.ts) and bots.
const DETERMINISM_CORE_SYNTAX = [
  {
    selector: "FunctionDeclaration[async=true]",
    message: "Core and bot simulation code must be synchronous (rule 02 §2).",
  },
  {
    selector: "FunctionExpression[async=true]",
    message: "Core and bot simulation code must be synchronous (rule 02 §2).",
  },
  {
    selector: "ArrowFunctionExpression[async=true]",
    message: "Core and bot simulation code must be synchronous (rule 02 §2).",
  },
  {
    selector: "AwaitExpression",
    message: "Core and bot simulation code must not use await (rule 02 §2).",
  },
  {
    selector: "ForOfStatement[await=true]",
    message: "Core and bot simulation code must not use for-await-of (rule 02 §2).",
  },
  {
    selector:
      "MemberExpression[object.name='Math'][computed=false]:not([property.name=/^(trunc|floor|ceil|abs|min|max|sign|imul|clz32)$/])",
    message:
      "Only integer-domain Math functions (trunc, floor, ceil, abs, min, max, sign, imul, clz32) are allowed in core/bots (rule 02 §2).",
  },
  {
    selector: "MemberExpression[object.name='Math'][computed=true]",
    message:
      "Computed Math[...] access is forbidden in core/bots; call an allowed integer-domain Math function directly (rule 02 §2).",
  },
  {
    selector: "VariableDeclarator[init.name='Math']",
    message:
      "Do not alias or destructure Math in core/bots; call allowed integer-domain Math functions directly (rule 02 §2).",
  },
  {
    selector:
      "CallExpression[callee.type='MemberExpression'][callee.property.name='sort'][arguments.length=0]",
    message: "Never call .sort() without an explicit comparator in core/bots (rule 02 §2).",
  },
  {
    selector:
      "CallExpression[callee.type='MemberExpression'][callee.property.name='toSorted'][arguments.length=0]",
    message: "Never call .toSorted() without an explicit comparator in core/bots (rule 02 §2).",
  },
];

// Per-tick BigInt ban (allowed only in packages/core/src/u64.ts boundary conversions).
const DETERMINISM_BIGINT_SYNTAX = [
  {
    selector: "Identifier[name='BigInt']",
    message:
      "Do not use BigInt in per-tick simulation/bot code; use core u64.ts boundary helpers only (rule 02 §2).",
  },
  {
    selector: "Literal[bigint]",
    message:
      "Do not use BigInt literals in per-tick simulation/bot code; use core u64.ts boundary helpers only (rule 02 §2).",
  },
];

const DETERMINISM_RESTRICTED_SYNTAX = [...DETERMINISM_CORE_SYNTAX, ...DETERMINISM_BIGINT_SYNTAX];

// 0002 §2 & §3.1: the simulation does not know the unlock chart. Only
// packages/core/src/meta/ itself (which imports "./x.js") and other packages read it.
const META_IMPORT_PATTERN = {
  regex: "^\\.\\.?/(?:.*/)?meta(?:/|$)",
  message:
    "The simulation (packages/core/src outside meta/) must not import packages/core/src/meta (docs/architecture/0002 §2).",
};

export default tseslint.config(
  {
    ignores: ["**/dist/**", "**/node_modules/**", ".cache/**"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["packages/core/src/**/*.ts"],
    ignores: ["packages/core/src/**/*.test.ts"],
    rules: {
      // Rule 02 §1 & §2: packages/core non-test code must not import Node built-ins or external packages.
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^(?!\\./|\\.\\./)",
              message:
                "packages/core non-test code must not import Node built-ins or third-party packages (rule 02 §1).",
            },
            {
              regex: "^\\.\\./\\.\\./",
              message:
                "packages/core non-test code must not import outside packages/core/src (rule 02 §1).",
            },
            META_IMPORT_PATTERN,
          ],
        },
      ],
      "no-restricted-globals": ["error", ...DETERMINISM_FORBIDDEN_GLOBALS],
      "no-restricted-properties": ["error", ...DETERMINISM_RESTRICTED_PROPERTIES],
      "no-restricted-syntax": ["error", ...DETERMINISM_RESTRICTED_SYNTAX],
    },
  },
  {
    // Top-level files in packages/core/src/ must not traverse up with "../".
    files: ["packages/core/src/*.ts"],
    ignores: ["packages/core/src/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^(?!\\./)",
              message:
                "Top-level files in packages/core/src must only import relative paths within packages/core/src (rule 02 §1).",
            },
            META_IMPORT_PATTERN,
          ],
        },
      ],
    },
  },
  {
    // Rule 02 §2: BigInt is permitted only in u64.ts boundary conversions (seed parsing / hash formatting).
    files: ["packages/core/src/u64.ts"],
    rules: {
      "no-restricted-syntax": ["error", ...DETERMINISM_CORE_SYNTAX],
    },
  },
  {
    files: ["packages/bots/src/**/*.ts"],
    ignores: ["packages/bots/src/**/*.test.ts"],
    rules: {
      // Rule 02 §1 & §2: packages/bots non-test code may import only @g-iolite/core and relative files.
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^(?!\\./|@g-iolite/core(?:/content)?$)",
              message:
                "packages/bots non-test code may only import @g-iolite/core or local files (rule 02 §1).",
            },
          ],
        },
      ],
      "no-restricted-globals": ["error", ...DETERMINISM_FORBIDDEN_GLOBALS],
      "no-restricted-properties": ["error", ...DETERMINISM_RESTRICTED_PROPERTIES],
      "no-restricted-syntax": ["error", ...DETERMINISM_RESTRICTED_SYNTAX],
    },
  },
  eslintConfigPrettier,
);
