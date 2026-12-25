// From the repository root after the workspace build. Save the result for each
// revision; supply the old result on the candidate to verify the ID set change.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import console from "node:console";
import process from "node:process";
import { resolve } from "node:path";

const group1 = process.argv[2] ?? "deploy-run-phone-save";
const baseline = process.argv[3];
const env = { ...process.env };
delete env.WEB_E2E_CI_GROUP;
const cli = resolve("node_modules/@playwright/test/cli.js");
function list(group) {
  const r = spawnSync(process.execPath, [cli, "test", "--list", "--reporter=json"], {
    cwd: "packages/web",
    env: group ? { ...env, WEB_E2E_CI_GROUP: group } : env,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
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
  first = list(group1),
  other = list("other");
assert.deepEqual([...first.ids, ...other.ids].sort(), all.ids, "groups must partition all IDs");
const expected = group1 === "deploy-run" ? ["deploy", "run"] : ["deploy", "phone", "run", "save"];
assert.deepEqual(Object.keys(first.files).sort(), expected.map((f) => f + ".e2e.ts").sort());
if (baseline) {
  const old = JSON.parse(readFileSync(baseline, "utf8"));
  assert.deepEqual(old.all, all.ids, "all E2E IDs changed since baseline");
  const moved = new Set([...first.ids].filter((id) => !old.first.includes(id)));
  assert.deepEqual(
    [...moved].sort(),
    [...first.files["phone.e2e.ts"], ...first.files["save.e2e.ts"]].sort(),
  );
  assert.deepEqual([...old.first, ...moved].sort(), first.ids);
  assert.deepEqual(
    old.other.filter((id) => !moved.has(id)),
    other.ids,
  );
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
    other: other.ids,
    summary: {
      total: all.ids.length,
      group1: first.ids.length,
      group2: other.ids.length,
      intersection: 0,
      files1: counts(first),
      files2: counts(other),
      idSha256: createHash("sha256").update(JSON.stringify(all.ids)).digest("hex"),
    },
  }),
);
