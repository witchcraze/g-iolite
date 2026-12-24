// #357: cheaply replay a representative single experiment row. The same
// isolated probe/overlay as the formal runner is used; no source/dist changes.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import process from "node:process";
import { parseConfigJson } from "../dist/index.js";
import {
  CONFIGS,
  VARIANTS,
  botsFor,
  sourceObjects,
  sha,
  instrument,
  tuningChanges,
  observeRun,
} from "./base-pressure.mjs";

const [prep, variant, bot, seedText] = process.argv.slice(2);
const seed = Number(seedText);
assert(
  CONFIGS.includes(prep) &&
    VARIANTS.includes(variant) &&
    botsFor(prep).includes(bot) &&
    seedText !== undefined &&
    /^\d+$/.test(seedText) &&
    Number.isSafeInteger(seed) &&
    process.argv.length === 6,
  "usage: base-pressure-replay.mjs <prep> <variant> <bot> <seed>",
);
const source = sourceObjects();
const rawSim = readFileSync("packages/core/dist/sim.js", "utf8");
const rawBatch = readFileSync("packages/batch/dist/batch.js", "utf8");
const overlay = instrument(rawSim, rawBatch, variant);
const cfg = parseConfigJson(readFileSync(`packages/batch/configs/${prep}.json`, "utf8"));
const out = resolve(".cache/357/replay");
mkdirSync(out, { recursive: true });
const dir = mkdtempSync(join(out, "isolated-"));
try {
  for (const p of ["core", "bots", "batch"]) {
    const target = join(dir, "node_modules/@g-iolite", p);
    mkdirSync(target, { recursive: true });
    cpSync(`packages/${p}/dist`, join(target, "dist"), { recursive: true });
    cpSync(`packages/${p}/package.json`, join(target, "package.json"));
  }
  const corePath = join(dir, "node_modules/@g-iolite/core/dist");
  const batchPath = join(dir, "node_modules/@g-iolite/batch/dist");
  writeFileSync(join(corePath, "sim.js"), overlay.sim);
  writeFileSync(join(batchPath, "batch.js"), overlay.batch);
  const core = await import(pathToFileURL(join(corePath, "index.js")).href);
  const { play, botSeed } = await import(pathToFileURL(join(batchPath, "index.js")).href);
  const base = core.resolveTuning(cfg.setup.tuning);
  assert.deepEqual(base.errors, []);
  const setup = {
    ...cfg.setup,
    tuning: { ...cfg.setup.tuning, ...tuningChanges(base.tuning, variant) },
  };
  const resolved = core.resolveTuning(setup.tuning);
  assert.deepEqual(resolved.errors, []);
  const row = observeRun(play, botSeed, core, { setup, bot, seed }, resolved.tuning);
  process.stdout.write(
    JSON.stringify({
      prep,
      variant,
      source,
      sim_sha256: sha(overlay.sim),
      batch_sha256: sha(overlay.batch),
      setup,
      observer_script_sha256: sha(readFileSync("packages/batch/experiments/base-pressure.mjs")),
      row,
    }) + "\n",
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
