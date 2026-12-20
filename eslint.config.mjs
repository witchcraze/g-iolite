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
];

const DETERMINISM_RESTRICTED_SYNTAX = [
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
          ],
        },
      ],
    },
  },
  {
    // Rule 02 §2: BigInt is permitted only in u64.ts boundary conversions (seed parsing / hash formatting).
    files: ["packages/core/src/u64.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "FunctionDeclaration[async=true]",
          message: "Core simulation code must be synchronous (rule 02 §2).",
        },
        {
          selector: "FunctionExpression[async=true]",
          message: "Core simulation code must be synchronous (rule 02 §2).",
        },
        {
          selector: "ArrowFunctionExpression[async=true]",
          message: "Core simulation code must be synchronous (rule 02 §2).",
        },
      ],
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
