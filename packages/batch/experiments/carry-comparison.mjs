// #356. Only Setup.carry_max_targets changes. Observation is added to a
// disposable compiled copy; preserve the ordinary batch path and bot views.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort } from "node:worker_threads";
import process from "node:process";
import console from "node:console";

export const caps = [0, 1, 2, 4, 8, 16];
export const seedGroups = [1, 101];
export const configs = [
  "first-state",
  "members-5",
  "goddess-loot150",
  "goddess-loot600",
  "goddess-loot2400",
];
export const botsFor = (prep) => [
  prep === "first-state" ? "gather" : "gather_mix",
  "reactive",
  "skilled_mix",
  "skilled_human",
  "apprentice_all",
  "goddess_all",
];
export const baseCap = (prep) => (prep.startsWith("goddess-") ? 0 : 8);
export const setupFor = (setup, prep, cap) =>
  cap === baseCap(prep)
    ? setup
    : {
        ...setup,
        tuning: { ...setup.tuning, carry_max_targets: cap },
      };
export const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const caseName = (prep, cap) => prep + "--" + cap;
export const jobCols = [
  "primary_hits",
  "primary_generated",
  "primary_effective",
  "carry_hits",
  "carry_effective",
  "splash_hits",
  "splash_generated",
  "splash_effective",
  "overflow_hits",
  "overflow_at_cap",
  "remaining_damage",
  "nest_hits",
  "nest_effective",
  "heal_requested",
];
export const totalCols = [
  "enemy_hit_effective",
  "burst_hits",
  "burst_generated",
  "burst_effective",
  "spawn_count",
  "spawn_hp",
  "spawn_weight_milli",
  "arrival_hp_loss",
  "apex_drain_hp_loss",
  "nest_hp_loss",
  "apex_hp_loss",
];
export const snapCols = [
  "enemy_count",
  "enemy_hp",
  "guild_hp",
  "depth",
  "living",
  "nominal_attack_per_second",
];

function once(s, from, to) {
  assert.equal(s.split(from).length, 2, "compiled anchor changed: " + from);
  return s.replace(from, to);
}
// #528 adds read-only effective guild loss counters without changing the combat
// rules. The previously recorded sources still use the direct subtraction.
// Match exactly one complete known variant, never a partial/mixed upgrade or
// the persistent-strike branch (which already emits EV_GUILD_HIT).
const legacyGuild = {
  arrival: "this.guildHP -= e.attack * this.tuning.guild_damage_ratio;",
  drain: "this.guildHP -= apexDrain(this.apexStanding, this.overflowing(), this.tuning);",
};
const accountedGuild = {
  arrival: "this.recordGuildIntrusion(Math.min(Math.max(0, this.guildHP), damage));",
  drain: "this.guildApexLoss += Math.min(Math.max(0, this.guildHP), damage);",
};
const accountedArrivalBlock = [
  "const damage = e.attack * this.tuning.guild_damage_ratio;",
  accountedGuild.arrival,
  "this.guildHP -= damage;",
].join("\n                            ");
const accountedDrainBlock = [
  "const damage = apexDrain(this.apexStanding, this.overflowing(), this.tuning);",
  accountedGuild.drain,
  "this.guildHP -= damage;",
].join("\n        ");

export function guildProbeAnchors(raw) {
  const count = (anchor) => raw.split(anchor).length - 1;
  const legacy = Object.values(legacyGuild).map(count);
  const accounted = [
    accountedArrivalBlock,
    accountedDrainBlock,
    ...Object.values(accountedGuild),
  ].map(count);
  const old = legacy.every((n) => n === 1) && accounted.every((n) => n === 0);
  const current = legacy.every((n) => n === 0) && accounted.every((n) => n === 1);
  assert(old || current, "compiled guild probe anchor variant changed or mixed (#528)");
  return { ...(old ? legacyGuild : accountedGuild), legacy: old };
}

export function instrument(sim, batch) {
  const guild = guildProbeAnchors(sim);
  const add = (from, next) => {
    sim = once(sim, from, from + "\n" + next);
  };
  // Preserve historical overlay bytes. Recognize only the complete paired
  // post-#582 damage/heal shape, and observe the actual scaled requests.
  const oldHit = "const dmg = hitDamage(a.attack, st, tables.enemies[e.kind].tag);";
  const newHit =
    "const dmg = territoryScale(hitDamage(a.attack, st, tables.enemies[e.kind].tag), power, 2);";
  const oldHeal = "this.healed[t] = this.healed[t] + Math.trunc((a.attack * st.healPct) / 100);";
  const newHeal =
    "this.healed[t] =\n                        this.healed[t] + territoryScale(Math.trunc((a.attack * st.healPct) / 100), power, 2);";
  const count = (anchor) => sim.split(anchor).length - 1;
  const legacy =
    [oldHit, oldHeal].every((a) => count(a) === 1) &&
    [newHit, newHeal].every((a) => count(a) === 0);
  const territory =
    [newHit, newHeal].every((a) => count(a) === 1) &&
    [oldHit, oldHeal].every((a) => count(a) === 0);
  assert(legacy || territory, "compiled combat probe anchor variant changed or mixed (#582)");
  add(
    territory ? newHit : oldHit,
    "sink?.(this.tickNum,101,a.job,dmg,Math.min(dmg,Math.max(0,e.hp-this.enemyDmg[t]))); let measuredCarry = 0;",
  );
  add(
    "this.enemyDmg[next] = this.enemyDmg[next] + part;",
    "measuredCarry++; sink?.(this.tickNum,102,a.job,part,0);",
  );
  sim = once(
    sim,
    "if (st.splashPct > 0) {",
    "if (rest>0) sink?.(this.tickNum,103,a.job,rest,Number(measuredCarry===this.tuning.carry_max_targets));\n                if (st.splashPct > 0) {",
  );
  sim = once(
    sim,
    "this.enemyDmg[idx] = this.enemyDmg[idx] + splashDmg;",
    "sink?.(this.tickNum,104,a.job,splashDmg,Math.min(splashDmg,Math.max(0,this.enemies[idx].hp-this.enemyDmg[idx])));\n                        this.enemyDmg[idx] = this.enemyDmg[idx] + splashDmg;",
  );
  sim = once(
    sim,
    "this.nestDmg[nt] = this.nestDmg[nt] + dmg;",
    "sink?.(this.tickNum,105,a.job,Math.min(dmg,Math.max(0,this.nests[nt].hp-this.nestDmg[nt])),0);\n                this.nestDmg[nt] = this.nestDmg[nt] + dmg;",
  );
  add(
    territory ? newHeal : oldHeal,
    territory
      ? "sink?.(this.tickNum,106,a.job,territoryScale(Math.trunc((a.attack*st.healPct)/100),power,2),0);"
      : "sink?.(this.tickNum,106,a.job,Math.trunc((a.attack*st.healPct)/100),0);",
  );
  sim = once(
    sim,
    "e.hp -= this.enemyDmg[i];",
    "const measuredLoss=Math.min(Math.max(0,e.hp),this.enemyDmg[i]); this.eventSink?.(this.tickNum,107,measuredLoss,Number(e.tier>0),0);\n            e.hp -= this.enemyDmg[i];",
  );
  sim = once(
    sim,
    "this.enemies[this.burstPicked[j]].hp -= b.dmg;",
    "const measuredTarget=this.enemies[this.burstPicked[j]]; this.eventSink?.(this.tickNum,108,b.dmg,Math.min(Math.max(0,measuredTarget.hp),b.dmg),Number(measuredTarget.tier>0));\n                measuredTarget.hp -= b.dmg;",
  );
  add("this.rec.spawned++;", "this.eventSink?.(this.tickNum,109,hp,weight,0);");
  sim = once(
    sim,
    "e.hp = this.apexHP(a.kind, a.tier);",
    "const measuredOldHp=e.hp; e.hp = this.apexHP(a.kind, a.tier); this.eventSink?.(this.tickNum,110,e.hp-measuredOldHp,0,0);",
  );
  if (guild.legacy) {
    // Keep the legacy overlay bytes exactly as recorded.
    sim = once(
      sim,
      guild.arrival,
      "this.eventSink?.(this.tickNum,111,Math.min(Math.max(0,this.guildHP),e.attack*this.tuning.guild_damage_ratio),0,0);\n                        this.guildHP -= e.attack * this.tuning.guild_damage_ratio;",
    );
    sim = once(
      sim,
      guild.drain,
      "this.eventSink?.(this.tickNum,112,Math.min(Math.max(0,this.guildHP),apexDrain(this.apexStanding,this.overflowing(),this.tuning)),0,0);\n        this.guildHP -= apexDrain(this.apexStanding, this.overflowing(), this.tuning);",
    );
  } else {
    // 'damage' has already been computed in the verified block. Observe the
    // effective loss before the existing counter and unchanged raw subtraction.
    sim = once(
      sim,
      guild.arrival,
      "this.eventSink?.(this.tickNum,111,Math.min(Math.max(0,this.guildHP),damage),0,0);\n                            " +
        guild.arrival,
    );
    sim = once(
      sim,
      guild.drain,
      "this.eventSink?.(this.tickNum,112,Math.min(Math.max(0,this.guildHP),damage),0,0);\n        " +
        guild.drain,
    );
  }
  sim = once(
    sim,
    "n.hp -= this.nestDmg[i];",
    "this.eventSink?.(this.tickNum,113,Math.min(Math.max(0,n.hp),this.nestDmg[i]),0,0);\n            n.hp -= this.nestDmg[i];",
  );

  // Same isolated batch play hook used for #357; no production export change.
  batch = once(
    batch,
    "function playBotWithInputs(kind, setup, bot, runSeed, bSeedStr, observe) {",
    "function playBotWithInputs(kind, setup, bot, runSeed, bSeedStr, observe, eventSink) {",
  );
  batch = once(
    batch,
    "const s = newSim({ seed: runSeed, setup });",
    "const s = newSim({ seed: runSeed, setup }, eventSink);",
  );
  batch = once(
    batch,
    "export function play(kind, setup, runSeed, bSeed, observe) {",
    "export function play(kind, setup, runSeed, bSeed, observe, eventSink) {",
  );
  batch = once(
    batch,
    "return playBotWithInputs(kind, setup, bot, runSeed, u64ToDecimal(seedU64), observe);",
    "return playBotWithInputs(kind, setup, bot, runSeed, u64ToDecimal(seedU64), observe, eventSink);",
  );
  return { sim, batch };
}

export function observeRun(play, botSeed, jobs, setup, bot, seed) {
  const byJob = jobs.map(() => Array(jobCols.length).fill(0));
  const totals = Array(totalCols.length).fill(0),
    snapshots = [];
  const eventSink = (_tick, kind, a, b, c) => {
    if (kind < 101) return;
    if (kind <= 106) {
      const j = byJob[a];
      assert(j, "unknown job");
      switch (kind) {
        case 101:
          j[0]++;
          j[1] += b;
          j[2] += c;
          break;
        case 102:
          j[3]++;
          j[4] += b;
          break;
        case 103:
          j[8]++;
          j[9] += c;
          j[10] += b;
          break;
        case 104:
          j[5]++;
          j[6] += b;
          j[7] += c;
          break;
        case 105:
          j[11]++;
          j[12] += b;
          break;
        case 106:
          j[13] += b;
          break;
      }
      return;
    }
    switch (kind) {
      case 107:
        totals[0] += a;
        if (b) totals[10] += a;
        break;
      case 108:
        totals[1]++;
        totals[2] += a;
        totals[3] += b;
        if (c) totals[10] += b;
        break;
      case 109:
        totals[4]++;
        totals[5] += a;
        totals[6] += b;
        break;
      case 110:
        totals[5] += a;
        break;
      case 111:
        totals[7] += a;
        break;
      case 112:
        totals[8] += a;
        break;
      case 113:
        totals[9] += a;
        break;
      default:
        throw Error("unknown probe");
    }
  };
  const result = play(
    bot,
    setup,
    seed,
    botSeed(1, bot),
    (v) => {
      if (v.tick % 600 !== 0) return;
      let hp = 0,
        living = 0,
        nominal = 0;
      for (const e of v.enemies) hp += e.hp;
      for (const a of v.adventurers)
        if (!a.downed) {
          living++;
          nominal += Math.trunc((a.attack * 10) / a.interval);
        }
      snapshots.push([v.enemies.length, hp, v.guild_durability, v.depth, living, nominal]);
    },
    eventSink,
  );
  const sum = (i) => byJob.reduce((s, j) => s + j[i], 0);
  assert.equal(sum(2) + sum(4) + sum(7), totals[0], "pre-application damage accounting");
  assert.equal(sum(12), totals[9], "nest damage accounting");
  assert.equal(sum(1), sum(2) + sum(4) + sum(10), "primary damage accounting");
  assert.equal(totals[4], result.run.result.record.spawned);
  assert(totals[2] >= totals[3]);
  for (const n of [...byJob.flat(), ...totals, ...snapshots.flat()])
    assert(Number.isSafeInteger(n) && n >= 0, "invalid probe value");
  return { run: result.run, byJob, totals, snapshots };
}

async function worker() {
  const { play, botSeed } = await import("./node_modules/@g-iolite/batch/dist/index.js");
  const { defaultContent } = await import("@g-iolite/core/content");
  const jobs = defaultContent().jobs.map((j) => j.name);
  parentPort.on("message", ({ id, setup, bot, seed }) => {
    try {
      parentPort.postMessage({ id, value: observeRun(play, botSeed, jobs, setup, bot, seed) });
    } catch (e) {
      parentPort.postMessage({ id, error: e.stack ?? String(e) });
    }
  });
}

async function pool(entry, jobs, workers, receive) {
  let at = 0,
    done = 0;
  await new Promise((ok, fail) => {
    const ws = Array.from({ length: Math.min(workers, jobs.length) }, () => new Worker(entry));
    let stopped = false;
    const stop = async (error) => {
      if (stopped) return;
      stopped = true;
      await Promise.all(ws.map((w) => w.terminate()));
      if (error) fail(error);
      else ok();
    };
    for (const w of ws) {
      const next = () => {
        if (at < jobs.length) w.postMessage(jobs[at++]);
      };
      w.on("message", (r) => {
        try {
          if (r.error) throw Error(r.error);
          receive(r);
          done++;
          if (done === jobs.length) void stop();
          else next();
        } catch (e) {
          void stop(e);
        }
      });
      w.on("error", (e) => void stop(e));
      next();
    }
  });
}
async function main() {
  const { sourceObjects } = await import("./base-pressure.mjs");
  const { play, botSeed, parseConfigJson } = await import("../dist/index.js");
  const { defaultContent } = await import("@g-iolite/core/content");
  const { resolveTuning, RULES_VERSION } = await import("@g-iolite/core");
  const [mode, workerArg, ...rest] = process.argv.slice(2);
  assert(
    ["pilot", "explore", "confirm", "replay"].includes(mode),
    "usage: carry-comparison.mjs pilot|explore|confirm [workers] [confirm caps comma-separated] OR replay 1 <prep> <cap> <bot> <seed>",
  );
  const workers = Number(workerArg ?? 7);
  assert(Number.isInteger(workers) && workers >= 1 && workers <= 16);
  const selected = mode === "confirm" ? rest[0]?.split(",").map(Number) : [];
  if (mode === "confirm")
    assert(
      selected?.length >= 1 &&
        new Set(selected).size === selected.length &&
        selected.every((c) => caps.includes(c) && c > 0),
    );
  const count = mode === "pilot" ? 1 : mode === "explore" ? 10 : 100;
  const seeds = seedGroups.flatMap((first) => Array.from({ length: count }, (_, i) => first + i));
  const dir = resolve(".cache/356", mode === "confirm" ? mode + "-" + selected.join("-") : mode);
  mkdirSync(dir, { recursive: true });
  if (mode !== "replay")
    assert(!existsSync(join(dir, "manifest.json")), "preserve prior run before rerun");
  const source = sourceObjects();
  const manifest = {
    mode,
    workers,
    seed_count: count,
    seed_groups: seedGroups,
    started: new Date().toISOString(),
    source: {
      kind: "main",
      ...source,
      rules: RULES_VERSION,
      tables: sha(JSON.stringify(defaultContent())),
      runtime: process.version,
    },
    scripts: {
      measure: sha(readFileSync(fileURLToPath(import.meta.url))),
      provenance: sha(readFileSync("packages/batch/experiments/base-pressure.mjs")),
    },
    job_names: defaultContent().jobs.map((j) => j.name),
    jobCols,
    totalCols,
    snapCols,
    configs: {},
    cases: [],
    parity_checks: 0,
  };
  const isolated = mkdtempSync(join(dir, "isolated-"));
  try {
    for (const p of ["core", "bots", "batch"]) {
      const dest = join(isolated, "node_modules/@g-iolite", p);
      mkdirSync(dest, { recursive: true });
      cpSync("packages/" + p + "/dist", join(dest, "dist"), { recursive: true });
      cpSync("packages/" + p + "/package.json", join(dest, "package.json"));
    }
    const simFile = join(isolated, "node_modules/@g-iolite/core/dist/sim.js"),
      batchFile = join(isolated, "node_modules/@g-iolite/batch/dist/batch.js");
    const rawSim = readFileSync(simFile, "utf8"),
      rawBatch = readFileSync(batchFile, "utf8"),
      changed = instrument(rawSim, rawBatch);
    manifest.probe = {
      raw_sim_sha256: sha(rawSim),
      raw_batch_sha256: sha(rawBatch),
      sim_sha256: sha(changed.sim),
      batch_sha256: sha(changed.batch),
    };
    writeFileSync(simFile, changed.sim);
    writeFileSync(batchFile, changed.batch);
    const entry = join(isolated, "worker.mjs");
    cpSync(fileURLToPath(import.meta.url), entry);
    for (const prep of configs) {
      const cfg = parseConfigJson(readFileSync("packages/batch/configs/" + prep + ".json", "utf8"));
      const resolved = resolveTuning(cfg.setup.tuning);
      assert.deepEqual(resolved.errors, []);
      assert.equal(resolved.tuning.carry_max_targets, baseCap(prep));
      manifest.configs[prep] = { setup: cfg.setup, bots: botsFor(prep), base_cap: baseCap(prep) };
    }
    const tasks =
      mode === "replay"
        ? [{ prep: rest[0], cap: Number(rest[1]), bots: [rest[2]], seeds: [Number(rest[3])] }]
        : configs.flatMap((prep) => {
            const variants =
              mode === "confirm" ? (baseCap(prep) === 8 ? [8] : [0, ...selected]) : caps;
            return variants.map((cap) => ({ prep, cap, bots: botsFor(prep), seeds }));
          });
    const started = Date.now();
    for (const { prep, cap, bots, seeds: caseSeeds } of tasks) {
      assert(
        configs.includes(prep) &&
          caps.includes(cap) &&
          bots.every((b) => botsFor(prep).includes(b)),
      );
      const setup = setupFor(manifest.configs[prep].setup, prep, cap);
      const jobs = bots
        .flatMap((bot) => caseSeeds.map((seed) => ({ setup, bot, seed })))
        .map((j, id) => ({ ...j, id }));
      const rows = Array(jobs.length);
      await pool(entry, jobs, workers, ({ id, value }) => {
        assert(rows[id] === undefined);
        assert.equal(value.run.seed, jobs[id].seed);
        assert.equal(value.run.bot, jobs[id].bot);
        rows[id] = value;
      });
      for (const row of rows) {
        if (mode === "replay" || seedGroups.includes(row.run.seed)) {
          const ordinary = play(row.run.bot, setup, row.run.seed, botSeed(1, row.run.bot)).run;
          assert.deepEqual(row.run, ordinary, "probe must not affect any batch Run field");
          manifest.parity_checks++;
        }
      }
      if (mode === "replay") {
        console.log(JSON.stringify(rows[0]));
        continue;
      }
      const bytes = JSON.stringify(rows),
        file = caseName(prep, cap) + ".json";
      writeFileSync(join(dir, file), bytes);
      manifest.cases.push({ prep, cap, setup, file, sha256: sha(bytes), runs: rows.length });
      console.log(
        JSON.stringify({
          prep,
          cap,
          runs: rows.length,
          elapsed_s: Math.round((Date.now() - started) / 1000),
        }),
      );
      writeFileSync(join(dir, "progress.json"), JSON.stringify(manifest, null, 2) + "\n");
    }
    assert.deepEqual(sourceObjects(), source);
    if (mode !== "replay") {
      manifest.finished = new Date().toISOString();
      writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    }
  } finally {
    rmSync(isolated, { recursive: true, force: true });
  }
}
if (isMainThread) {
  if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) await main();
} else await worker();
