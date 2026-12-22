import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

interface PackageRule {
  /** Workspace packages allowed for runtime imports and package.json dependencies. */
  readonly allowedWorkspaceDeps: readonly string[];
  /** Additional workspace packages allowed only via type-only imports (`import type` / `export type`). */
  readonly allowedTypeOnlyWorkspaceDeps?: readonly string[];
  /** Whether non-test code may import Node.js built-in modules (`node:*` or bare names). */
  readonly allowNodeBuiltins: boolean;
  /** Whether non-test code may import third-party packages. */
  readonly allowThirdParty: boolean;
  /** The only third-party packages allowed when `allowThirdParty` is false. */
  readonly approvedThirdPartyDeps?: readonly string[];
}

/**
 * Single source of truth for workspace package import directions.
 * Mirrors docs/architecture/0002-implementation-architecture.md §2
 * and .agents/rules/02-simulation-core.md §1–§2.
 */
const WORKSPACE_PACKAGE_RULES: Readonly<Record<string, PackageRule>> = {
  core: {
    allowedWorkspaceDeps: [],
    allowNodeBuiltins: false,
    allowThirdParty: false,
  },
  bots: {
    allowedWorkspaceDeps: ["@g-iolite/core"],
    allowNodeBuiltins: false,
    allowThirdParty: false,
  },
  batch: {
    allowedWorkspaceDeps: ["@g-iolite/core", "@g-iolite/bots"],
    allowNodeBuiltins: true,
    allowThirdParty: true,
  },
  session: {
    allowedWorkspaceDeps: ["@g-iolite/core", "@g-iolite/bots"],
    allowNodeBuiltins: false,
    allowThirdParty: false,
  },
  web: {
    allowedWorkspaceDeps: ["@g-iolite/session"],
    allowedTypeOnlyWorkspaceDeps: ["@g-iolite/core"],
    allowNodeBuiltins: false,
    allowThirdParty: true,
  },
  server: {
    allowedWorkspaceDeps: ["@g-iolite/core"],
    allowNodeBuiltins: true,
    allowThirdParty: false,
    // The approved DB, Valkey, and OIDC packages (0002 §2, table in 0001).
    approvedThirdPartyDeps: ["mysql2", "openid-client", "redis"],
  },
};

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const NODE_BUILTINS = new Set<string>(
  builtinModules.flatMap((mod) => {
    const bare = mod.startsWith("node:") ? mod.slice("node:".length) : mod;
    return [bare, bare.split("/")[0] ?? bare];
  }),
);

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
const SKIPPED_PACKAGE_DIRS = new Set(["node_modules", "dist", "test", "tests", "configs"]);

interface ExtractedImport {
  readonly kind: "literal" | "non-literal-dynamic";
  readonly specifier: string;
  readonly line: number;
  readonly isTypeOnly: boolean;
}

interface PackageJsonShape {
  readonly name?: string;
  readonly dependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
  readonly optionalDependencies?: Record<string, string>;
}

function isNodeBuiltin(specifier: string): boolean {
  if (specifier.startsWith("node:")) {
    return true;
  }
  const rootName = specifier.split("/")[0] ?? specifier;
  return NODE_BUILTINS.has(specifier) || NODE_BUILTINS.has(rootName);
}

function isRelativeSpecifier(specifier: string): boolean {
  return (
    specifier === "." ||
    specifier === ".." ||
    specifier.startsWith("./") ||
    specifier.startsWith("../")
  );
}

function isThirdPartyAllowed(rule: PackageRule, pkgName: string): boolean {
  return rule.allowThirdParty || (rule.approvedThirdPartyDeps?.includes(pkgName) ?? false);
}

function extractPackageName(specifier: string): string {
  if (specifier.startsWith("@")) {
    const parts = specifier.split("/");
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier;
  }
  return specifier.split("/")[0] ?? specifier;
}

function isTestFile(fileName: string): boolean {
  return /\.(test|spec)\.[cm]?[jt]sx?$/.test(fileName);
}

function collectNonTestSourceFiles(dir: string): string[] {
  if (!existsSync(dir)) {
    return [];
  }
  const results: string[] = [];
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIPPED_PACKAGE_DIRS.has(entry.name) || entry.name.startsWith(".")) {
        continue;
      }
      results.push(...collectNonTestSourceFiles(fullPath));
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name);
      if (SOURCE_EXTENSIONS.has(ext) && !isTestFile(entry.name)) {
        results.push(fullPath);
      }
    }
  }
  return results;
}

function isImportDeclarationTypeOnly(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause;
  if (!clause) {
    return false;
  }
  if (clause.isTypeOnly) {
    return true;
  }
  if (clause.name) {
    return false;
  }
  const bindings = clause.namedBindings;
  if (bindings && ts.isNamedImports(bindings) && bindings.elements.length > 0) {
    return bindings.elements.every((el) => el.isTypeOnly);
  }
  return false;
}

function isExportDeclarationTypeOnly(node: ts.ExportDeclaration): boolean {
  if (node.isTypeOnly) {
    return true;
  }
  const clause = node.exportClause;
  if (clause && ts.isNamedExports(clause) && clause.elements.length > 0) {
    return clause.elements.every((el) => el.isTypeOnly);
  }
  return false;
}

function getStringLiteralValue(node: ts.Expression | undefined): string | null {
  if (!node) {
    return null;
  }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return null;
}

function extractImportsFromSource(filePath: string, sourceText: string): ExtractedImport[] {
  const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true);
  const imports: ExtractedImport[] = [];

  const record = (
    specifier: string,
    node: ts.Node,
    isTypeOnly: boolean,
    kind: ExtractedImport["kind"] = "literal",
  ): void => {
    const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    imports.push({ kind, specifier, line: line + 1, isTypeOnly });
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const spec = getStringLiteralValue(node.moduleSpecifier);
      if (spec !== null) {
        record(spec, node.moduleSpecifier, isImportDeclarationTypeOnly(node));
      }
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      const spec = getStringLiteralValue(node.moduleSpecifier);
      if (spec !== null) {
        record(spec, node.moduleSpecifier, isExportDeclarationTypeOnly(node));
      }
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      const spec = getStringLiteralValue(node.moduleReference.expression);
      if (spec !== null) {
        record(spec, node.moduleReference.expression, node.isTypeOnly);
      }
    } else if (ts.isCallExpression(node)) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require";
      if (isDynamicImport || isRequire) {
        const spec = getStringLiteralValue(node.arguments[0]);
        if (spec !== null) {
          record(spec, node.arguments[0] ?? node, false);
        } else {
          record(node.getText(sourceFile), node, false, "non-literal-dynamic");
        }
      }
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      record(node.argument.literal.text, node.argument.literal, true);
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return imports;
}

function checkWorkspaceImports(rootDir: string): string[] {
  const packagesDir = path.join(rootDir, "packages");
  const violations: string[] = [];

  if (!existsSync(packagesDir)) {
    return [`Missing packages/ directory under ${rootDir}`];
  }

  const packageDirs = readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const workspacePackageNames = new Set<string>(
    Object.keys(WORKSPACE_PACKAGE_RULES).map((dir) => `@g-iolite/${dir}`),
  );
  const pkgJsonByDir = new Map<string, PackageJsonShape>();

  for (const dirName of packageDirs) {
    const pkgJsonPath = path.join(packagesDir, dirName, "package.json");
    if (existsSync(pkgJsonPath)) {
      const parsed = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as PackageJsonShape;
      pkgJsonByDir.set(dirName, parsed);
      if (parsed.name) {
        workspacePackageNames.add(parsed.name);
      }
    }
  }

  for (const dirName of packageDirs) {
    const rule = WORKSPACE_PACKAGE_RULES[dirName];
    if (!rule) {
      violations.push(
        `packages/${dirName}: workspace package is not listed in WORKSPACE_PACKAGE_RULES; add a row to docs/architecture/0002-implementation-architecture.md §2 and test/workspace-imports.test.ts (rule 02 §1).`,
      );
      continue;
    }

    const pkgDir = path.join(packagesDir, dirName);
    const pkgJson = pkgJsonByDir.get(dirName);
    const ownPkgName = pkgJson?.name ?? `@g-iolite/${dirName}`;

    // 1. Check package.json runtime dependency declarations.
    if (pkgJson) {
      const relPkgJson = path.posix.join("packages", dirName, "package.json");
      const depSections: readonly (readonly [string, Record<string, string> | undefined])[] = [
        ["dependencies", pkgJson.dependencies],
        ["peerDependencies", pkgJson.peerDependencies],
        ["optionalDependencies", pkgJson.optionalDependencies],
      ];

      for (const [sectionName, deps] of depSections) {
        if (!deps) {
          continue;
        }
        for (const depName of Object.keys(deps).sort((a, b) => a.localeCompare(b))) {
          if (isNodeBuiltin(depName)) {
            if (!rule.allowNodeBuiltins) {
              violations.push(
                `${relPkgJson} (${sectionName}): forbidden Node built-in dependency "${depName}" in packages/${dirName} (rule 02 §1–§2).`,
              );
            }
          } else if (workspacePackageNames.has(depName) || depName.startsWith("@g-iolite/")) {
            const allowed =
              rule.allowedWorkspaceDeps.includes(depName) ||
              (rule.allowedTypeOnlyWorkspaceDeps?.includes(depName) ?? false);
            if (depName === ownPkgName || !allowed) {
              violations.push(
                `${relPkgJson} (${sectionName}): forbidden workspace dependency "${depName}" in packages/${dirName} (not allowed by docs/architecture/0002-implementation-architecture.md §2).`,
              );
            }
          } else if (!isThirdPartyAllowed(rule, depName)) {
            violations.push(
              `${relPkgJson} (${sectionName}): forbidden third-party dependency "${depName}" in packages/${dirName} (rule 02 §1).`,
            );
          }
        }
      }
    }

    // 2. Check all non-test source files under packages/<dir>/ (skipping test/, dist/, configs/).
    const srcDir = path.join(pkgDir, "src");
    const sourceFiles = collectNonTestSourceFiles(pkgDir);

    for (const absFile of sourceFiles) {
      const relFile = path.relative(rootDir, absFile).split(path.sep).join("/");
      const sourceText = readFileSync(absFile, "utf8");
      const imports = extractImportsFromSource(absFile, sourceText);
      const isUnderSrc = !path.relative(srcDir, absFile).startsWith("..");

      for (const imp of imports) {
        const { kind, specifier, line, isTypeOnly } = imp;

        if (kind === "non-literal-dynamic") {
          if (!rule.allowNodeBuiltins || !rule.allowThirdParty) {
            violations.push(
              `${relFile}:${line}: forbidden non-literal dynamic import/require "${specifier}" in packages/${dirName} (rule 02 §1–§2).`,
            );
          }
          continue;
        }

        if (isRelativeSpecifier(specifier)) {
          const resolved = path.resolve(path.dirname(absFile), specifier);
          const boundaryDir = isUnderSrc ? srcDir : pkgDir;
          const boundaryLabel = isUnderSrc ? `packages/${dirName}/src` : `packages/${dirName}`;
          const relToBoundary = path.relative(boundaryDir, resolved);
          if (relToBoundary.startsWith("..") || path.isAbsolute(relToBoundary)) {
            violations.push(
              `${relFile}:${line}: forbidden relative import "${specifier}" escapes ${boundaryLabel} (rule 02 §1).`,
            );
          }
          continue;
        }

        if (isNodeBuiltin(specifier)) {
          if (!rule.allowNodeBuiltins) {
            violations.push(
              `${relFile}:${line}: forbidden Node built-in import "${specifier}" in packages/${dirName} (rule 02 §1–§2).`,
            );
          }
          continue;
        }

        const pkgName = extractPackageName(specifier);
        if (workspacePackageNames.has(pkgName) || pkgName.startsWith("@g-iolite/")) {
          const allowedRuntime = rule.allowedWorkspaceDeps.includes(pkgName);
          const allowedTypeOnly = rule.allowedTypeOnlyWorkspaceDeps?.includes(pkgName) ?? false;

          if (pkgName === ownPkgName) {
            violations.push(
              `${relFile}:${line}: forbidden self-package import "${specifier}" in packages/${dirName}; use relative imports within src/ (rule 02 §1).`,
            );
          } else if (!allowedRuntime && !(isTypeOnly && allowedTypeOnly)) {
            const hint =
              allowedTypeOnly && !isTypeOnly
                ? "only type-only imports are allowed by"
                : "not allowed by";
            violations.push(
              `${relFile}:${line}: forbidden workspace import "${specifier}" in packages/${dirName} (${hint} docs/architecture/0002-implementation-architecture.md §2).`,
            );
          }
          continue;
        }

        if (!isThirdPartyAllowed(rule, pkgName)) {
          violations.push(
            `${relFile}:${line}: forbidden third-party import "${specifier}" in packages/${dirName} (rule 02 §1).`,
          );
        }
      }
    }
  }

  return violations;
}

function withTempWorkspace(
  files: Readonly<Record<string, string>>,
  fn: (rootDir: string) => void,
): void {
  const dir = mkdtempSync(path.join(tmpdir(), "g-iolite-imports-"));
  try {
    for (const [relPath, content] of Object.entries(files)) {
      const fullPath = path.join(dir, relPath);
      mkdirSync(path.dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, content, "utf8");
    }
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("workspace package import boundaries (0002 §2, rule 02 §1–§2)", () => {
  it("covers every workspace package in the repository, packages/server included", () => {
    const dirs = readdirSync(path.join(REPO_ROOT, "packages"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    expect(dirs.toSorted()).toEqual(Object.keys(WORKSPACE_PACKAGE_RULES).toSorted());
  });

  it("passes on all workspace packages in the repository", () => {
    const violations = checkWorkspaceImports(REPO_ROOT);
    expect(violations).toEqual([]);
  });

  it("rejects forbidden workspace import directions with file and import location", () => {
    withTempWorkspace(
      {
        "packages/core/package.json": JSON.stringify({ name: "@g-iolite/core" }),
        "packages/core/src/bad.ts":
          'import { makeBot } from "@g-iolite/bots";\nexport const x = makeBot;\n',
        "packages/bots/package.json": JSON.stringify({
          name: "@g-iolite/bots",
          dependencies: { "@g-iolite/core": "*", "@g-iolite/batch": "*" },
        }),
        "packages/bots/src/bad.ts":
          'import { runBatch } from "@g-iolite/batch";\nexport const y = runBatch;\n',
      },
      (rootDir) => {
        const violations = checkWorkspaceImports(rootDir);
        expect(violations).toEqual(
          expect.arrayContaining([
            expect.stringMatching(/packages\/core\/src\/bad\.ts:1:.*"@g-iolite\/bots"/),
            expect.stringMatching(
              /packages\/bots\/package\.json \(dependencies\):.*"@g-iolite\/batch"/,
            ),
            expect.stringMatching(/packages\/bots\/src\/bad\.ts:1:.*"@g-iolite\/batch"/),
          ]),
        );
      },
    );
  });

  it("rejects Node built-in modules (node:* and bare names) and third-party imports in core and bots", () => {
    withTempWorkspace(
      {
        "packages/core/package.json": JSON.stringify({
          name: "@g-iolite/core",
          dependencies: { lodash: "^4.0.0" },
        }),
        "packages/core/src/bad.ts": [
          'import fs from "fs";',
          'import { readFile } from "fs/promises";',
          'import { uniq } from "lodash";',
          "export const v = [fs, readFile, uniq];",
        ].join("\n"),
        "packages/bots/package.json": JSON.stringify({
          name: "@g-iolite/bots",
          dependencies: { "@g-iolite/core": "*" },
        }),
        "packages/bots/src/bad.ts": [
          'import { readFileSync } from "node:fs";',
          'export { join } from "path";',
          "export const f = readFileSync;",
        ].join("\n"),
      },
      (rootDir) => {
        const violations = checkWorkspaceImports(rootDir);
        expect(violations).toEqual(
          expect.arrayContaining([
            expect.stringMatching(/packages\/core\/package\.json \(dependencies\):.*"lodash"/),
            expect.stringMatching(/packages\/core\/src\/bad\.ts:1:.*"fs"/),
            expect.stringMatching(/packages\/core\/src\/bad\.ts:2:.*"fs\/promises"/),
            expect.stringMatching(/packages\/core\/src\/bad\.ts:3:.*"lodash"/),
            expect.stringMatching(/packages\/bots\/src\/bad\.ts:1:.*"node:fs"/),
            expect.stringMatching(/packages\/bots\/src\/bad\.ts:2:.*"path"/),
          ]),
        );
      },
    );
  });

  it("rejects non-literal dynamic import/require and non-test files outside src/", () => {
    withTempWorkspace(
      {
        "packages/core/package.json": JSON.stringify({ name: "@g-iolite/core" }),
        "packages/core/src/dyn.ts": "export function load(m: string) { return import(m); }\n",
        "packages/bots/package.json": JSON.stringify({
          name: "@g-iolite/bots",
          dependencies: { "@g-iolite/core": "*" },
        }),
        "packages/bots/helper.ts":
          'import { readFileSync } from "node:fs";\nexport { readFileSync };\n',
      },
      (rootDir) => {
        const violations = checkWorkspaceImports(rootDir);
        expect(violations).toEqual(
          expect.arrayContaining([
            expect.stringMatching(/packages\/core\/src\/dyn\.ts:1:.*import\(m\)/),
            expect.stringMatching(/packages\/bots\/helper\.ts:1:.*"node:fs"/),
          ]),
        );
      },
    );
  });

  it("rejects relative imports escaping package src/ and unlisted workspace packages", () => {
    withTempWorkspace(
      {
        "packages/core/package.json": JSON.stringify({ name: "@g-iolite/core" }),
        "packages/core/src/escape.ts":
          'import { x } from "../../bots/src/index.js";\nexport { x };\n',
        "packages/unknown/package.json": JSON.stringify({ name: "@g-iolite/unknown" }),
        "packages/unknown/src/index.ts": "export const ok = 1;\n",
      },
      (rootDir) => {
        const violations = checkWorkspaceImports(rootDir);
        expect(violations).toEqual(
          expect.arrayContaining([
            expect.stringMatching(
              /packages\/core\/src\/escape\.ts:1:.*"\.\.\/\.\.\/bots\/src\/index\.js"/,
            ),
            expect.stringMatching(/packages\/unknown:.*add a row/i),
          ]),
        );
      },
    );
  });

  it("allows server only core, Node built-ins, and approved third-party packages", () => {
    withTempWorkspace(
      {
        "packages/server/package.json": JSON.stringify({
          name: "@g-iolite/server",
          dependencies: { "@g-iolite/core": "*", express: "^5.0.0" },
        }),
        "packages/server/src/ok.ts": [
          'import { createServer } from "node:http";',
          'import { checkProfile } from "@g-iolite/core/meta";',
          "export const ok = [createServer, checkProfile];",
        ].join("\n"),
        "packages/server/src/bad.ts": [
          'import express from "express";',
          'import { Session } from "@g-iolite/session";',
          "export const bad = [express, Session];",
        ].join("\n"),
      },
      (rootDir) => {
        const violations = checkWorkspaceImports(rootDir);
        expect(violations).toHaveLength(3);
        expect(violations).toEqual(
          expect.arrayContaining([
            expect.stringMatching(/packages\/server\/package\.json \(dependencies\):.*"express"/),
            expect.stringMatching(/packages\/server\/src\/bad\.ts:1:.*"express"/),
            expect.stringMatching(/packages\/server\/src\/bad\.ts:2:.*"@g-iolite\/session"/),
          ]),
        );
      },
    );
  });

  it("allows type-only @g-iolite/core imports in web while rejecting runtime imports", () => {
    withTempWorkspace(
      {
        "packages/web/package.json": JSON.stringify({
          name: "@g-iolite/web",
          dependencies: { "@g-iolite/session": "*", "@g-iolite/core": "*" },
        }),
        "packages/web/src/ok.ts":
          'import type { View } from "@g-iolite/core";\nexport type V = View;\n',
        "packages/web/src/bad.ts": 'import { Sim } from "@g-iolite/core";\nexport const s = Sim;\n',
      },
      (rootDir) => {
        const violations = checkWorkspaceImports(rootDir);
        expect(violations).toHaveLength(1);
        expect(violations[0]).toMatch(/packages\/web\/src\/bad\.ts:1:.*"@g-iolite\/core"/);
      },
    );
  });
});
