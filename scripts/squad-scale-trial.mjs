// #433 reproducible technical smoke measurement (not a balance or device benchmark).
import { newSim, createViewBuffer, RULES_VERSION } from "@g-iolite/core";
import { createRunBot, BotKind } from "@g-iolite/bots";
import { resolveSetupPreset, Session, replaySession } from "@g-iolite/session";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import process from "node:process";
const phase = process.argv[2],
  oldNames = ["first_state", "squads_4", "members_5", "default"];
const seeds = [
  ...Array.from({ length: 10 }, (_, i) => i + 1),
  ...Array.from({ length: 10 }, (_, i) => i + 101),
];
const hash = (data) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const deterministic = (run) => ({
  max: run.max,
  maxCommands: run.maxCommands,
  deployed: run.deployed,
  end: run.end,
  digest: run.digest,
  hash: run.hash,
});
function one(setup, kind, seed) {
  const sim = newSim({ seed, setup });
  const b = createRunBot(kind, setup, 1);
  b.useTerrain?.(sim.terrainView());
  const buf = createViewBuffer(),
    t = performance.now();
  let max = 0,
    maxCommands = 0,
    deployed = 0,
    heap = 0,
    rss = 0;
  while (!sim.over()) {
    if (sim.tick() % 600 === 0) {
      const mem = process.memoryUsage();
      heap = Math.max(heap, mem.heapUsed);
      rss = Math.max(rss, mem.rss);
    }
    const v = sim.viewInto(buf);
    if (
      v.squads.length !== setup.squad_jobs.length ||
      v.squads.some((q) => !Number.isSafeInteger(q.members) || !Number.isSafeInteger(q.downed))
    )
      throw Error("view length/members");
    max = Math.max(max, v.adventurers.length);
    maxCommands = Math.max(maxCommands, v.commands_used);
    deployed = Math.max(deployed, v.squads.filter((q) => q.deployed).length);
    sim.step(b.act(v));
  }
  const result = sim.result(),
    inputs = sim.inputs();
  return {
    ms: performance.now() - t,
    heap,
    rss,
    max,
    maxCommands,
    deployed,
    end: result.record.end_tick,
    digest: hash({ result, inputs, checkpoints: sim.checkpoints(), view: sim.view() }),
    hash: result.hash,
  };
}
const legacy = [];
for (const name of oldNames)
  for (const kind of [BotKind.Reactive, BotKind.SkilledHuman, BotKind.ApprenticeAll])
    for (const seed of [1, 101]) {
      legacy.push({
        name,
        kind,
        seed,
        ...deterministic(one(resolveSetupPreset(name), kind, seed)),
      });
    }
if (phase === "before") {
  process.stdout.write(JSON.stringify({ version: RULES_VERSION, legacy }) + "\n");
  process.exit(0);
}
const trials = [];
for (const n of [8, 12, 20]) {
  const base = resolveSetupPreset("squads_8_trial");
  const setup = {
    ...base,
    squad_jobs: Array.from({ length: n }, (_, i) => base.squad_jobs[i % 8]),
    tuning: { ...base.tuning, start_loot: n === 8 ? 600 : 2500 },
  };
  for (const kind of [BotKind.Reactive, BotKind.SkilledHuman, BotKind.GoddessAll]) {
    let result = [];
    for (const seed of seeds) {
      const a = one(setup, kind, seed),
        b = one(setup, kind, seed);
      assert.deepEqual(deterministic(a), deterministic(b));
      result.push({ seed, ...a, repeatMs: b.ms });
    }
    const m = (a) => [...a].sort((a, b) => a - b)[Math.floor(a.length / 2)];
    let summary = {
      n,
      kind,
      runCount: result.length,
      hash: hash(result.map((v) => ({ seed: v.seed, ...deterministic(v) }))),
      minDeployed: Math.min(...result.map((v) => v.deployed)),
      maxDeployed: Math.max(...result.map((v) => v.deployed)),
      maxPopulation: Math.max(...result.map((v) => v.max)),
      maxCommands: Math.max(...result.map((v) => v.maxCommands)),
      sampledHeapMiB: Math.round(Math.max(...result.map((v) => v.heap)) / 1048576),
      sampledRssMiB: Math.round(Math.max(...result.map((v) => v.rss)) / 1048576),
      medianMs: m(result.map((v) => v.ms)),
      medianTick: m(result.map((v) => v.end)),
      medianUsTick: m(result.map((v) => (1000 * v.ms) / v.end)),
    };
    trials.push(summary);
  }
}
// Session uses the public replay path, with a goddess assigned every slot.
const sessions = [];
for (const n of [8, 12, 20]) {
  const base = resolveSetupPreset("squads_8_trial");
  const setup = {
    ...base,
    squad_jobs: Array.from({ length: n }, (_, i) => base.squad_jobs[i % 8]),
    tuning: { ...base.tuning, start_loot: n === 8 ? 600 : 2500 },
  };
  const runs = [];
  for (const seed of [1, 101]) {
    const s = new Session({ seed, setup, playMode: "debug" });
    s.setAllSquadAdjutants({ kind: BotKind.Goddess });
    const t = performance.now();
    while (!s.over()) s.advanceBy(60000);
    const rec = s.replay(),
      result = s.result();
    const ms = performance.now() - t;
    assert.deepEqual(replaySession(rec), { result, replay: rec });
    runs.push({
      seed,
      ms,
      end: result.record.end_tick,
      deployed: s.view().squads.filter((q) => q.deployed).length,
      digest: hash({ result, rec }),
    });
  }
  sessions.push({ n, runs });
}
process.stdout.write(JSON.stringify({ version: RULES_VERSION, legacy, trials, sessions }) + "\n");
