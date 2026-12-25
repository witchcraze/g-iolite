// From the repository root after the workspace build. Save the result for each
// revision; supply the old result on the candidate to verify the ID set change.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import console from "node:console";
import process from "node:process";
import { resolve } from "node:path";

const baseline = process.argv[2];
const env = { ...process.env };
delete env.WEB_E2E_CI_GROUP;
const cli = resolve("node_modules/@playwright/test/cli.js");
function collect(group) {
  return spawnSync(process.execPath, [cli, "test", "--list", "--reporter=json"], {
    cwd: "packages/web",
    env: group ? { ...env, WEB_E2E_CI_GROUP: group } : env,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
}
function list(group) {
  const r = collect(group);
  assert.equal(r.status, 0, r.stderr || r.stdout || r.error?.message);
  const report = JSON.parse(r.stdout);
  assert.deepEqual(report.errors, []);
  const files = {};
  function walk(suite) {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        // Keep Playwright's exact test ID and its project/file identity.
        const id = JSON.stringify([spec.id, test.projectId, spec.file]);
        assert.ok(spec.id && test.projectId !== undefined && spec.file);
        (files[spec.file] ??= []).push(id);
      }
    }
    for (const child of suite.suites ?? []) walk(child);
  }
  for (const suite of report.suites) walk(suite);
  const ids = Object.values(files).flat().sort();
  assert.equal(new Set(ids).size, ids.length, "duplicate discovered ID");
  assert.ok(ids.length > 0, "empty group");
  return { ids, files };
}
const all = list(),
  first = list("deploy-formation"),
  second = list("debug-mode-phone-save"),
  other = list("other");
assert.deepEqual(
  [...first.ids, ...second.ids, ...other.ids].sort(),
  all.ids,
  "three groups must partition all IDs",
);
const expected1 = ["deploy", "formation"];
const expected2 = ["debug-mode", "phone", "save"];
assert.deepEqual(Object.keys(first.files).sort(), expected1.map((f) => f + ".e2e.ts").sort());
assert.deepEqual(Object.keys(second.files).sort(), expected2.map((f) => f + ".e2e.ts").sort());
const explicit = new Set([...expected1, ...expected2].map((f) => f + ".e2e.ts"));
assert.deepEqual(
  Object.keys(other.files).sort(),
  Object.keys(all.files)
    .filter((f) => !explicit.has(f))
    .sort(),
);
if (baseline) {
  // The source revision's independent old checker must have covered all IDs.
  const old = JSON.parse(readFileSync(baseline, "utf8"));
  assert.deepEqual([...old.first, ...old.other].sort(), old.all, "old groups must partition IDs");
  assert.deepEqual(old.all, all.ids, "all E2E IDs changed since baseline");
}
// Old group names must not silently select part/all of the new suite.
for (const group of ["deploy-run-phone-save", "unknown-ci-group"]) {
  const rejected = collect(group);
  assert.notEqual(rejected.status, 0, "unknown group accepted");
  assert.match(rejected.stderr + rejected.stdout, new RegExp(`Unknown WEB_E2E_CI_GROUP: ${group}`));
}
const counts = (group) =>
  Object.fromEntries(
    Object.entries(group.files)
      .sort()
      .map(([file, ids]) => [file, ids.length]),
  );
console.log(
  JSON.stringify({
    all: all.ids,
    first: first.ids,
    second: second.ids,
    other: other.ids,
    summary: {
      total: all.ids.length,
      group1: first.ids.length,
      group2: second.ids.length,
      group3: other.ids.length,
      intersection: 0,
      unknownRejected: true,
      files1: counts(first),
      files2: counts(second),
      files3: counts(other),
      idSha256: createHash("sha256").update(JSON.stringify(all.ids)).digest("hex"),
    },
  }),
);
