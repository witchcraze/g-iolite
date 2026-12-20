import js from "@eslint/js";
import eslintConfigPrettier from "eslint-config-prettier";
import tseslint from "typescript-eslint";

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
      // Rule 02 §2: forbidden globals in core non-test code (expanded further in #32).
      "no-restricted-globals": [
        "error",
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
      ],
      "no-restricted-properties": [
        "error",
        {
          object: "Math",
          property: "random",
          message: "Use the core's seeded SplitMix64 RNG instead of Math.random (rule 02 §2).",
        },
      ],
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
        {
          selector: "Identifier[name='BigInt']",
          message:
            "Do not use BigInt in per-tick simulation code; use u64.ts boundary helpers only (rule 02 §2).",
        },
        {
          selector: "Literal[bigint]",
          message:
            "Do not use BigInt literals in per-tick simulation code; use u64.ts boundary helpers only (rule 02 §2).",
        },
      ],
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
  eslintConfigPrettier,
);
