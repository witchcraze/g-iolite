// #409: source provenance for new experiments, independent of any experiment run.
// The Git-object/checkout checks come from base-pressure.mjs (#357). Historical
// scripts keep their original bytes, including their own manifest format/paths.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { join, resolve, posix } from "node:path";
import process from "node:process";

export const SIMULATION_INPUT_PATHS = Object.freeze([
  "packages/core/src",
  "packages/bots/src",
  "packages/batch/src",
  "packages/batch/configs",
  "package-lock.json",
  "package.json",
  "tsconfig.json",
  "tsconfig.base.json",
  ...["core", "bots", "batch"].flatMap((p) => [
    `packages/${p}/package.json`,
    `packages/${p}/tsconfig.json`,
  ]),
]);

// Same five preset inputs as #53 and #134; callers add any other input their
// measurement depends on (including the measurement/analysis script hashes).
export const SESSION_PRESET_INPUT_PATHS = Object.freeze([
  "packages/session/src/presets.ts",
  "packages/session/src/index.ts",
  "packages/session/src/session.ts",
  "packages/session/package.json",
  "packages/session/tsconfig.json",
]);

const oidPattern = /^[a-f0-9]{40}$/;
const gitOid = (type, bytes) =>
  createHash("sha1")
    .update(type + " " + bytes.length + "\0")
    .update(bytes)
    .digest("hex");

function checkoutHead(root) {
  let dir = resolve(root, ".git");
  if (!lstatSync(dir).isDirectory()) {
    const m = /^gitdir: (.+)$/.exec(readFileSync(dir, "utf8").trim());
    assert(m, "unsupported Git worktree");
    dir = resolve(root, m[1]);
  }
  const common = existsSync(join(dir, "commondir"))
    ? resolve(dir, readFileSync(join(dir, "commondir"), "utf8").trim())
    : dir;
  const head = readFileSync(join(dir, "HEAD"), "utf8").trim();
  if (oidPattern.test(head)) return head;
  const ref = /^ref: (refs\/heads\/.+)$/.exec(head)?.[1];
  assert(ref && !ref.includes(".."), "unsupported Git HEAD");
  for (const d of [dir, common]) {
    if (existsSync(join(d, ref))) return readFileSync(join(d, ref), "utf8").trim();
    const packed = join(d, "packed-refs");
    if (existsSync(packed)) {
      for (const line of readFileSync(packed, "utf8").split("\n")) {
        const [oid, name] = line.split(" ");
        if (name === ref) return oid;
      }
    }
  }
  throw Error("cannot resolve checkout HEAD");
}

function workingObject(path) {
  const st = lstatSync(path);
  if (st.isDirectory()) {
    const nodes = readdirSync(path).map((name) => ({ name, ...workingObject(join(path, name)) }));
    nodes.sort((a, b) =>
      Buffer.compare(
        Buffer.from(a.name + (a.mode === "40000" ? "/" : "")),
        Buffer.from(b.name + (b.mode === "40000" ? "/" : "")),
      ),
    );
    const bytes = Buffer.concat(
      nodes.flatMap((n) => [Buffer.from(n.mode + " " + n.name + "\0"), Buffer.from(n.oid, "hex")]),
    );
    return { mode: "40000", oid: gitOid("tree", bytes) };
  }
  if (st.isSymbolicLink())
    return { mode: "120000", oid: gitOid("blob", Buffer.from(readlinkSync(path))) };
  assert(st.isFile(), "invalid source input " + path);
  return { mode: st.mode & 0o111 ? "100755" : "100644", oid: gitOid("blob", readFileSync(path)) };
}

// Only repository-relative literal paths, so these can be both Git paths and
// shell command arguments. The caller chooses a distinct ignored manifest.
function checkedPath(path) {
  assert(
    typeof path === "string" &&
      path.split("/").every((p) => /^[a-zA-Z0-9._-]+$/.test(p) && p !== "." && p !== ".."),
    "expected repository-relative literal path",
  );
  return path;
}
const quote = (path) => "'" + path + "'";
const splitIds = (s) => s.trim().split(/\s+/);

/**
 * Run from the checkout root (hostCommand likewise). Returns the legacy
 * {commit, tree, input_objects} mapping, with all input paths in caller order.
 * Does not read or alter dist, run any measurement, or write a manifest.
 */
export function measurementSource({ inputPaths, manifest, cwd = process.cwd() }) {
  const paths = inputPaths.map(checkedPath);
  assert(paths.length > 0 && new Set(paths).size === paths.length, "missing/duplicate input paths");
  const sourceFile = checkedPath(manifest);
  assert(
    paths.every((p) => sourceFile !== p && !sourceFile.startsWith(p + "/")),
    "manifest overlaps source input",
  );
  const refs = ["HEAD", "HEAD^{tree}", ...paths.map((p) => "HEAD:" + p)];
  const hostCommand =
    'status="$(git status --porcelain -- ' +
    paths.map(quote).join(" ") +
    ')" && test -z "$status" && mkdir -p -- ' +
    quote(posix.dirname(sourceFile)) +
    " && git rev-parse " +
    refs.map(quote).join(" ") +
    " > " +
    quote(sourceFile);
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

  function sourceObjects() {
    let hasGit = true;
    try {
      git("--version");
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
      hasGit = false;
    }
    const file = join(cwd, sourceFile);
    const host = existsSync(file) ? splitIds(readFileSync(file, "utf8")) : undefined;
    let values;
    if (hasGit) {
      assert.equal(git("status", "--porcelain", "--", ...paths), "", "dirty simulation inputs");
      values = splitIds(git("rev-parse", ...refs));
      if (host) assert.deepEqual(host, values, "stale host provenance");
    } else {
      assert(host, "run host provenance command: " + hostCommand);
      values = host;
    }
    assert.equal(values.length, refs.length, "wrong host provenance length");
    assert(
      values.every((s) => oidPattern.test(s)),
      "invalid source object SHA",
    );
    // Verify the checkout anchor and actual input bytes/tree objects in both
    // environments. Without Git the full tree SHA is reported by the host;
    // only the chosen input objects and HEAD are independently checked here.
    assert.equal(checkoutHead(cwd), values[0], "stale host HEAD");
    for (const [i, path] of paths.entries())
      assert.equal(workingObject(join(cwd, path)).oid, values[i + 2], "dirty/stale input " + path);
    return {
      commit: values[0],
      tree: values[1],
      input_objects: Object.fromEntries(paths.map((p, i) => [p, values[i + 2]])),
    };
  }

  return { hostCommand, sourceObjects };
}
