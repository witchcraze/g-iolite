import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { URL } from "node:url";
import { afterEach, beforeEach, expect, test } from "vitest";
import { measurementSource } from "../experiments/measurement-source.mjs";

const fixturePaths = ["src", "single.txt"];
const head = "a".repeat(40);
const tree = "b".repeat(40);
// Exact Git SHA-1 tree/blob objects for the fixture bytes and modes below.
const dirOid = "a6de83beb23e590b2c3e45e44e9ffd4e942f0fc9";
const fileOid = "f73f3093ff865c514c6c51f867e35f693487d0d3";
const values = [head, tree, dirOid, fileOid];
const expected = {
  commit: head,
  tree,
  input_objects: { src: dirOid, "single.txt": fileOid },
};
const manifest = ".cache/fixture/objects.txt";
let cwd;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "measurement-source-"));
  mkdirSync(join(cwd, "src"));
  writeFileSync(join(cwd, "src/a"), "file\n");
  writeFileSync(join(cwd, "src/tool"), "script\n");
  chmodSync(join(cwd, "src/tool"), 0o755);
  symlinkSync("a", join(cwd, "src/link"));
  writeFileSync(join(cwd, "single.txt"), "file\n");
  mkdirSync(join(cwd, ".cache/fixture"), { recursive: true });
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

const options = () => ({ cwd, inputPaths: fixturePaths, manifest });
const put = (ids, name = manifest) => writeFileSync(join(cwd, name), ids.join("\n") + "\n");

function fakeCheckout() {
  // Git worktree with relative gitdir/commondir and a packed branch ref.
  mkdirSync(join(cwd, "common/worktrees/test"), { recursive: true });
  writeFileSync(join(cwd, ".git"), "gitdir: common/worktrees/test\n");
  writeFileSync(join(cwd, "common/worktrees/test/commondir"), "../..\n");
  writeFileSync(join(cwd, "common/worktrees/test/HEAD"), "ref: refs/heads/test\n");
  writeFileSync(join(cwd, "common/packed-refs"), head + " refs/heads/test\n");
}

function child(path, overrides = {}) {
  // Run the real public helper in a separate Node process. PATH forces missing
  // Git even on a host that has it; CI can run the Git-less checks as well.
  const url = new URL("../experiments/measurement-source.mjs", import.meta.url).href;
  const code = `import {measurementSource} from ${JSON.stringify(url)};
    console.log(JSON.stringify(measurementSource(${JSON.stringify({ ...options(), ...overrides })}).sourceObjects()));`;
  return spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    cwd,
    env: { ...process.env, PATH: path },
    encoding: "utf8",
  });
}
function succeeded(result) {
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}
function failed(result, pattern) {
  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(pattern);
}

test("Git-less fixture validates the actual selected inputs and packed worktree HEAD", () => {
  fakeCheckout();
  put(values);
  const missingGit = join(cwd, "missing-bin");
  expect(succeeded(child(missingGit))).toEqual(expected);
  expect(succeeded(child(missingGit))).toEqual(expected);
  writeFileSync(join(cwd, "common/worktrees/test/HEAD"), head + "\n");
  expect(succeeded(child(missingGit))).toEqual(expected);

  writeFileSync(join(cwd, "common/worktrees/test/HEAD"), "c".repeat(40) + "\n");
  failed(child(missingGit), /stale host HEAD/);
  writeFileSync(join(cwd, "common/worktrees/test/HEAD"), head + "\n");
  chmodSync(join(cwd, "src/tool"), 0o644);
  failed(child(missingGit), /dirty\/stale input src/);
  chmodSync(join(cwd, "src/tool"), 0o755);
  writeFileSync(join(cwd, "single.txt"), "changed\n");
  failed(child(missingGit), /dirty\/stale input single.txt/);
  rmSync(join(cwd, "single.txt"));
  failed(child(missingGit), /ENOENT/);
});

test("Git-less manifests are purpose-specific, required, ordered and checked", () => {
  fakeCheckout();
  put(values);
  const missingGit = join(cwd, "missing-bin");
  const other = ".cache/fixture/other.txt";
  failed(child(missingGit, { manifest: other }), /run host provenance command/);
  put([head, tree, fileOid], other);
  expect(succeeded(child(missingGit, { manifest: other, inputPaths: ["single.txt"] }))).toEqual({
    commit: head,
    tree,
    input_objects: { "single.txt": fileOid },
  });
  put([head, tree, fileOid, dirOid]);
  failed(child(missingGit), /dirty\/stale input src/);
  put([head, tree, dirOid]);
  failed(child(missingGit), /wrong host provenance length/);
  put([head, "not-a-sha", dirOid, fileOid]);
  failed(child(missingGit), /invalid source object SHA/);
});

test("Git-present command path rejects dirty status, stale host, and changed actual inputs", () => {
  // A tiny command fixture lets the slim Node CI container test this branch
  // too. The real Git host integration is tested separately below.
  fakeCheckout();
  const bin = join(cwd, "fixture-bin");
  mkdirSync(bin);
  const fake = join(bin, "git");
  writeFileSync(
    fake,
    `#!/bin/sh
case "$1" in
  --version) printf '%s\\n' 'git fixture';;
  status) if [ -f dirty ]; then printf '%s\\n' ' M src/a'; fi;;
  rev-parse) printf '%s\\n' ${values.join(" ")};;
  *) exit 2;;
esac
`,
    { mode: 0o755 },
  );
  expect(succeeded(child(bin))).toEqual(expected);
  put(values);
  expect(succeeded(child(bin))).toEqual(expected);
  put([head, "c".repeat(40), dirOid, fileOid]);
  failed(child(bin), /stale host provenance/);
  put(values);
  writeFileSync(join(cwd, "dirty"), "");
  failed(child(bin), /dirty simulation inputs/);
  rmSync(join(cwd, "dirty"));
  writeFileSync(join(cwd, "single.txt"), "changed\n");
  failed(child(bin), /dirty\/stale input single.txt/);
});

const realGit = spawnSync("git", ["--version"], { encoding: "utf8" }).status === 0;
test.skipIf(!realGit)(
  "real Git host generation and Git-less lookup agree on the same objects",
  () => {
    const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    git("init", "-q");
    git("config", "core.filemode", "true");
    git("add", "--", ...fixturePaths);
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qm",
      "inputs",
    );
    const [commit, treeHash, dirHash, fileHash] = git(
      "rev-parse",
      "HEAD",
      "HEAD^{tree}",
      "HEAD:src",
      "HEAD:single.txt",
    ).split(/\s+/);
    expect([dirHash, fileHash]).toEqual([dirOid, fileOid]);
    const source = measurementSource(options());
    execFileSync("/bin/sh", ["-c", source.hostCommand], { cwd });
    const result = {
      commit,
      tree: treeHash,
      input_objects: { src: dirHash, "single.txt": fileHash },
    };
    expect(source.sourceObjects()).toEqual(result);
    expect(succeeded(child(join(cwd, "missing-bin")))).toEqual(result);
    writeFileSync(join(cwd, "src/a"), "modified");
    expect(() => source.sourceObjects()).toThrow(/dirty simulation inputs/);
    expect(spawnSync("/bin/sh", ["-c", source.hostCommand], { cwd }).status).not.toBe(0);
  },
);

test("invalid or overlapping manifest and duplicate inputs fail before reading", () => {
  expect(() => measurementSource({ ...options(), inputPaths: ["src", "src"] })).toThrow(
    /missing\/duplicate input paths/,
  );
  expect(() => measurementSource({ ...options(), manifest: "src/out.txt" })).toThrow(
    /manifest overlaps source input/,
  );
  expect(() => measurementSource({ ...options(), inputPaths: ["../outside"] })).toThrow(
    /repository-relative literal path/,
  );
});
