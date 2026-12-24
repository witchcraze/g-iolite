// #346: measurement only. Compile first; all candidate code and probes live in
// fresh disposable copies of the workspace packages, never their source/dist.
import assert from "node:assert/strict";
import process from "node:process";
import console from "node:console";
import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
const root = process.cwd();
const hash = (s) => createHash("sha256").update(s).digest("hex");
const configs = [
  "goddess-loot150",
  "goddess-loot600",
  "goddess-loot2400",
  "first-state",
  "members-5",
];
const variants = [
  "base",
  "interval-same-dps",
  "interval-more-dps",
  "carry-toggle",
  "splash-cap",
  "splash-budget",
  "splash-radius",
];
const cols = [
  "spawn",
  "kills",
  "attacks",
  "nest_attacks",
  "carry_hits",
  "splash_hits",
  "burst_hits",
  "raw_damage",
  "effective_damage",
  "spawn_hp",
  "spawn_weight",
  "arrivals",
];
const snapshotCols = ["enemies", "hp", "guild_hp", "alive", "nominal_aps", "depth"];
const fresh = () => Array(cols.length).fill(0);
function replaceOnce(s, from, to) {
  assert.equal(s.split(from).length, 2, "unexpected compiled source anchor: " + from);
  return s.replace(from, to);
}
function instrument(s) {
  const add = (from, next) => {
    s = replaceOnce(s, from, from + "\n" + next);
  };
  // Custom observer events only, outside event hash and bot views.
  add(
    "const dmg = hitDamage(a.attack, st, tables.enemies[e.kind].tag);",
    "sink?.(this.tickNum, 101, dmg, 0, 0);",
  );
  add(
    "this.enemyDmg[next] = this.enemyDmg[next] + part;",
    "sink?.(this.tickNum, 102, part, 0, 0);",
  );
  add(
    "this.enemyDmg[idx] = this.enemyDmg[idx] + splashDmg;",
    "sink?.(this.tickNum, 103, splashDmg, 0, 0);",
  );
  s = replaceOnce(
    s,
    "e.hp -= this.enemyDmg[i];",
    "if (this.enemyDmg[i] > 0) this.eventSink?.(this.tickNum, 105, Math.min(Math.max(e.hp, 0), this.enemyDmg[i]), 0, 0);\n            e.hp -= this.enemyDmg[i];",
  );
  s = replaceOnce(
    s,
    "this.enemies[this.burstPicked[j]].hp -= b.dmg;",
    "const hit = this.enemies[this.burstPicked[j]];\n                this.eventSink?.(this.tickNum, 104, b.dmg, Math.min(Math.max(hit.hp, 0), b.dmg), 0);\n                hit.hp -= b.dmg;",
  );
  add("this.rec.spawned++;", "this.eventSink?.(this.tickNum, 106, hp, weight, 0);");
  // addEnemy initially gives tier-1 HP; include the excess HP from tier adjustment.
  s = replaceOnce(
    s,
    "e.hp = this.apexHP(a.kind, a.tier);",
    "const measuredOldHp = e.hp;\n            e.hp = this.apexHP(a.kind, a.tier);\n            this.eventSink?.(this.tickNum, 107, e.hp - measuredOldHp, 0, 0);",
  );
  return s;
}
function candidate(content, variant) {
  const changes = [];
  if (variant.startsWith("interval-")) {
    // Only attack-focused jobs. Keep priest unchanged so healing is not confounded.
    for (const [name, attack, interval, nextAttack, nextInterval] of [
      ["warrior", 90, 10, 45, 5],
      ["archer", 75, 10, 38, 5],
      ["mage", 80, 11, 44, 6],
    ]) {
      const start = content.indexOf('name: "' + name + '"');
      assert(start >= 0);
      const end = content.indexOf("effects:", start);
      let block = content.slice(start, end);
      block = replaceOnce(block, "interval: " + interval + ",", "interval: " + nextInterval + ",");
      const a = variant === "interval-same-dps" ? nextAttack : attack;
      block = replaceOnce(block, "attack: " + attack + ",", "attack: " + a + ",");
      content = content.slice(0, start) + block + content.slice(end);
      changes.push({ job: name, attack: [attack, a], interval: [interval, nextInterval] });
    }
  }
  if (variant === "splash-budget" || variant === "splash-radius") {
    for (const [amount, next] of [
      [40, 20],
      [45, 22],
    ]) {
      const from = "eff(EffectKind.Splash, { amount: " + amount + ", radius: 50 })";
      const to =
        "eff(EffectKind.Splash, { amount: " +
        (variant === "splash-budget" ? next : amount) +
        ", radius: " +
        (variant === "splash-radius" ? 100 : 50) +
        " })";
      content = replaceOnce(content, from, to);
      changes.push({
        splash_amount: [amount, variant === "splash-budget" ? next : amount],
        radius: [50, variant === "splash-radius" ? 100 : 50],
      });
    }
  }
  return { content, changes };
}
function setupFor(setup, variant) {
  const tuning = { ...setup.tuning };
  if (variant === "carry-toggle")
    tuning.carry_max_targets = (tuning.carry_max_targets ?? 0) === 0 ? 8 : 0;
  if (variant === "splash-cap" || variant === "splash-budget") tuning.splash_max_targets = 8;
  return { ...setup, tuning };
}
async function worker() {
  const { newSim, createViewBuffer, EV_SPAWN, EV_KILL, EV_ADV_HIT_NEST, EV_ARRIVE } =
    await import("@g-iolite/core");
  const { createRunBot } = await import("@g-iolite/bots");
  const { botSeed } = await import("./node_modules/@g-iolite/batch/dist/index.js");
  parentPort.on("message", ({ setup, bot, seed, id }) => {
    try {
      const start = performance.now(),
        minutes = [],
        snaps = [];
      const sim = newSim({ seed, setup }, (tick, k, v1, v2) => {
        // Never retain event objects or expose observation to the bot.
        if (k < 101 && k !== EV_SPAWN && k !== EV_KILL && k !== EV_ADV_HIT_NEST && k !== EV_ARRIVE)
          return;
        let idx = Math.trunc(tick / 600);
        const a = (minutes[idx] ??= fresh());
        switch (k) {
          case EV_SPAWN:
            a[0]++;
            break;
          case EV_KILL:
            a[1]++;
            break;
          case EV_ADV_HIT_NEST:
            a[3]++;
            break;
          case EV_ARRIVE:
            a[11]++;
            break;
          case 101:
            a[2]++;
            a[7] += v1;
            break;
          case 102:
            a[4]++;
            break;
          case 103:
            a[5]++;
            a[7] += v1;
            break;
          case 104:
            a[6]++;
            a[7] += v1;
            a[8] += v2;
            break;
          case 105:
            a[8] += v1;
            break;
          case 106:
            a[9] += v1;
            a[10] += v2;
            break;
          case 107:
            a[9] += v1;
            break;
        }
      });
      const driver = createRunBot(bot, setup, botSeed(1, bot));
      driver.useTerrain?.(sim.terrainView());
      const b = createViewBuffer();
      const sample = (v) => {
        let hp = 0,
          alive = 0,
          aps = 0;
        for (const e of v.enemies) hp += e.hp;
        for (const a of v.adventurers)
          if (!a.downed) {
            alive++;
            aps += Math.trunc((a.attack * 10) / a.interval);
          }
        return [v.enemies.length, hp, v.guild_durability, alive, aps, v.depth];
      };
      while (!sim.over()) {
        const v = sim.viewInto(b);
        if (v.tick % 600 === 0) snaps[v.tick / 600] = sample(v);
        sim.step(driver.act(v));
      }
      const r = sim.result(),
        end = sim.viewInto(b);
      if (end.tick % 600 === 0) snaps[end.tick / 600] = sample(end);
      const total = fresh();
      for (const a of minutes) if (a) for (let i = 0; i < cols.length; i++) total[i] += a[i];
      assert.equal(total[0], r.record.spawned);
      assert.equal(total[1], r.kills);
      assert.equal(total[11], r.record.arrivals);
      assert(total[7] >= total[8], "effective damage exceeds generated damage");
      parentPort.postMessage({
        id,
        seed,
        score: r.score,
        hash: r.hash,
        end: r.end_tick,
        fell: r.fell_tick,
        depth: r.depth,
        won: r.won,
        apex: r.apex_kills,
        cap: r.record.spawn_capped ?? 0,
        total,
        minutes,
        snaps,
        ms: performance.now() - start,
      });
    } catch (error) {
      parentPort.postMessage({ error: String(error), id, seed });
    }
  });
}
async function main() {
  const { parseConfigJson, play, botSeed } = await import("../dist/index.js");
  const { defaultContent } = await import("@g-iolite/core/content");
  const pilot = process.argv[2] === "pilot";
  assert(pilot || process.argv[2] === "full", "usage: attack-bottleneck.mjs pilot|full [workers]");
  const workers = Number(process.argv[3] ?? 7);
  assert(Number.isInteger(workers) && workers >= 1 && workers <= 16);
  const out = resolve(".cache/346", pilot ? "pilot" : "full");
  mkdirSync(out, { recursive: true });
  const dir = mkdtempSync(join(out, "isolated-"));
  const manifest = {
    cols,
    snapshotCols,
    configs: {},
    variants: {},
    seed_count: pilot ? 1 : 100,
    started: new Date().toISOString(),
    runtime: process.version,
  };
  const groups = [];
  for (const c of configs) {
    const cfg = parseConfigJson(
      readFileSync(join(root, "packages/batch/configs", c + ".json"), "utf8"),
    );
    manifest.configs[c] = cfg.setup;
    const bots = [
      c === "first-state" ? "gather" : "gather_mix",
      "reactive",
      "skilled_mix",
      "skilled_human",
      "apprentice_all",
    ];
    for (const variant of variants) {
      if (!c.startsWith("goddess-") && variant.startsWith("splash-")) continue; // warrior-only, no splash
      for (const bot of bots)
        groups.push({ name: c, variant, bot, setup: setupFor(cfg.setup, variant), runs: [] });
    }
  }
  try {
    for (const variant of variants) {
      const vdir = join(dir, variant);
      mkdirSync(join(vdir, "node_modules/@g-iolite"), { recursive: true });
      for (const p of ["core", "bots", "batch"]) {
        const target = join(vdir, "node_modules/@g-iolite", p);
        mkdirSync(target, { recursive: true });
        cpSync(join(root, "packages", p, "dist"), join(target, "dist"), { recursive: true });
        cpSync(join(root, "packages", p, "package.json"), join(target, "package.json"));
      }
      const coreDir = join(vdir, "node_modules/@g-iolite/core/dist");
      const simFile = join(coreDir, "sim.js"),
        contentFile = join(coreDir, "content/default.js");
      const rawSim = readFileSync(simFile, "utf8"),
        rawContent = readFileSync(contentFile, "utf8");
      const changed = candidate(rawContent, variant);
      const measuredSim = instrument(rawSim);
      writeFileSync(simFile, measuredSim);
      writeFileSync(contentFile, changed.content);
      manifest.variants[variant] = {
        base_sim_sha256: hash(rawSim),
        measured_sim_sha256: hash(measuredSim),
        base_content_sha256: hash(rawContent),
        candidate_content_sha256: hash(changed.content),
        changes: changed.changes,
      };
      writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
      const entry = join(vdir, "worker.mjs");
      cpSync(fileURLToPath(import.meta.url), entry);
      const subset = groups.filter((g) => g.variant === variant);
      const jobs = subset.flatMap((g, id) =>
        [1, 101].flatMap((first) =>
          Array.from({ length: pilot ? 1 : 100 }, (_, i) => ({
            id,
            seed: first + i,
            setup: g.setup,
            bot: g.bot,
          })),
        ),
      );
      let at = 0,
        done = 0;
      const start = performance.now();
      await new Promise((ok, fail) => {
        const pool = Array.from(
          { length: Math.min(workers, jobs.length) },
          () => new Worker(entry, { workerData: true }),
        );
        let failed = false;
        const stop = async (error) => {
          if (failed) return;
          failed = true;
          await Promise.all(pool.map((w) => w.terminate()));
          if (error) fail(error);
          else ok();
        };
        for (const w of pool) {
          const next = () => {
            if (at < jobs.length) w.postMessage(jobs[at++]);
          };
          w.on("message", (r) => {
            if (r.error) {
              void stop(Error(JSON.stringify(r)));
              return;
            }
            const g = subset[r.id];
            g.runs.push(r);
            done++;
            if (g.runs.length === (pilot ? 2 : 200)) {
              g.runs.sort((a, b) => a.seed - b.seed);
              const base = join(out, g.name + "--" + g.variant + "--" + g.bot + ".json");
              writeFileSync(base, JSON.stringify(g.runs));
              console.log(
                JSON.stringify({
                  variant,
                  done,
                  total: jobs.length,
                  group: g.name,
                  bot: g.bot,
                  elapsed_s: Math.round((performance.now() - start) / 1000),
                }),
              );
            }
            if (done === jobs.length) void stop();
            else next();
          });
          w.on("error", (e) => void stop(e));
          next();
        }
      });
      if (variant === "base") {
        // Verify observer-only copy matches normal batch entry point on both seed groups for every setup/bot.
        let checks = 0;
        for (const g of subset)
          for (const seed of [1, 101]) {
            const a = g.runs.find((r) => r.seed === seed),
              b = play(g.bot, g.setup, seed, botSeed(1, g.bot)).run.result;
            assert.deepEqual(
              [a.hash, a.score, a.end, a.fell, a.depth, a.won, a.total[1], a.total[0]],
              [b.hash, b.score, b.end_tick, b.fell_tick, b.depth, b.won, b.kills, b.record.spawned],
            );
            checks++;
          }
        manifest.baseline_equivalence_checks = checks;
      }
      manifest.variants[variant].elapsed_s = (performance.now() - start) / 1000;
      writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    }
    manifest.finished = new Date().toISOString();
    manifest.default_tables_sha256 = hash(JSON.stringify(defaultContent()));
    writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
if (isMainThread) await main();
else if (workerData === true) await worker();
