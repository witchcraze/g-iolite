// #357: isolated measurements of pressure at the guild and target engagements.
// This script only copies and instruments compiled packages under .cache/357.
// It never changes production sources, defaults, dist files, or bot inputs.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import console from "node:console";
import { performance } from "node:perf_hooks";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

export const CONFIGS = [
  "first-state",
  "members-5",
  "goddess-loot150",
  "goddess-loot600",
  "goddess-loot2400",
];
export const VARIANTS = [
  "base",
  "guild-hp-half",
  "reach-half",
  "reach-double",
  "arrival-double",
  "enemy-hit-double",
  "nest-hp-double",
  "apex-hp-double",
];
export const botsFor = (name) => [
  name === "first-state" ? "gather" : "gather_mix",
  "reactive",
  "skilled_mix",
  "skilled_human",
  "apprentice_all",
  "goddess_all",
];
export const seedGroups = [1, 101];
export const root = process.cwd();
export const srcPaths = [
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
];
export const sha = (s) => createHash("sha256").update(s).digest("hex");
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const gitOid = (type, bytes) =>
  createHash("sha1")
    .update(type + " " + bytes.length + "\0")
    .update(bytes)
    .digest("hex");
const sourceFile = ".cache/357/source-objects.txt";
const refs = ["HEAD", "HEAD^{tree}", ...srcPaths.map((p) => "HEAD:" + p)];
export const hostCommand =
  'test -z "$(git status --porcelain -- ' +
  srcPaths.join(" ") +
  ')" && mkdir -p .cache/357 && git rev-parse ' +
  refs.join(" ") +
  " > " +
  sourceFile;

// As in #346, verify host Git provenance in a Git-less container against both
// the checkout's actual HEAD and the corresponding Git objects of its inputs.
function checkoutHead() {
  let dir = resolve(".git");
  if (!lstatSync(dir).isDirectory()) {
    const m = /^gitdir: (.+)$/.exec(readFileSync(dir, "utf8").trim());
    assert(m, "unsupported Git worktree");
    dir = resolve(dir, m[1]);
  }
  const common = existsSync(join(dir, "commondir"))
    ? resolve(dir, readFileSync(join(dir, "commondir"), "utf8").trim())
    : dir;
  const head = readFileSync(join(dir, "HEAD"), "utf8").trim();
  if (/^[a-f0-9]{40}$/.test(head)) return head;
  const ref = /^ref: (refs\/heads\/.+)$/.exec(head)?.[1];
  assert(ref && !ref.includes(".."));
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
export function sourceObjects() {
  let hasGit = true;
  try {
    git("--version");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    hasGit = false;
  }
  const host = existsSync(sourceFile)
    ? readFileSync(sourceFile, "utf8").trim().split(/\s+/)
    : undefined;
  let values;
  if (hasGit) {
    assert.equal(git("status", "--porcelain", "--", ...srcPaths), "", "dirty simulation inputs");
    values = git("rev-parse", ...refs).split(/\s+/);
    if (host) assert.deepEqual(host, values, "stale host provenance");
  } else {
    assert(host, "run host provenance command: " + hostCommand);
    values = host;
    assert.equal(checkoutHead(), values[0], "stale host HEAD");
    for (const [i, p] of srcPaths.entries())
      assert.equal(workingObject(p).oid, values[i + 2], "dirty/stale input " + p);
  }
  assert.equal(values.length, refs.length);
  assert(values.every((s) => /^[a-f0-9]{40}$/.test(s)));
  return {
    commit: values[0],
    tree: values[1],
    input_objects: Object.fromEntries(srcPaths.map((p, i) => [p, values[i + 2]])),
  };
}

function replaceOnce(s, from, to) {
  assert.equal(s.split(from).length, 2, "compiled anchor changed: " + from);
  return s.replace(from, to);
}

// Custom event numbers only go to the isolated observer, never to the hash.
// The event is emitted immediately before/after the specific state operation.
const Probe = Object.freeze({
  Spend: 101,
  NestOpen: 102,
  ApexOpen: 103,
  NestDamage: 104,
  ApexDamage: 105,
  NestReward: 106,
  ApexReward: 107,
  Arrive: 108,
  Drain: 109,
  NearHit: 110,
  SampleWave: 111,
  SampleAll: 112,
  SampleReady: 113,
});
export function instrument(rawSim, rawBatch, variant) {
  let sim = rawSim;
  const add = (from, next) => {
    sim = replaceOnce(sim, from, from + "\n" + next);
  };
  add("sp.loot_centi += cost;", "this.eventSink?.(this.tickNum, 101, cost, 0, 0);");
  add("n.hp = n.maxHP;", "this.eventSink?.(this.tickNum, 102, n.id, Number(n.small), n.maxHP);");
  add(
    "this.rec.apexes[a.rec].appear_tick = this.tickNum;",
    "this.eventSink?.(this.tickNum, 103, e.id, e.tier, e.maxHP);",
  );
  sim = replaceOnce(
    sim,
    "n.hp -= this.nestDmg[i];",
    "this.eventSink?.(this.tickNum, 104, n.id, n.hp, this.nestDmg[i]);\n            n.hp -= this.nestDmg[i];",
  );
  sim = replaceOnce(
    sim,
    "e.hp -= this.enemyDmg[i];",
    "if (e.tier > 0 && this.enemyDmg[i] > 0) this.eventSink?.(this.tickNum, 105, e.id, e.hp, this.enemyDmg[i]);\n            e.hp -= this.enemyDmg[i];",
  );
  sim = replaceOnce(
    sim,
    "this.enemies[this.burstPicked[j]].hp -= b.dmg;",
    "const measuredTarget = this.enemies[this.burstPicked[j]];\n                if (measuredTarget.tier > 0) this.eventSink?.(this.tickNum, 105, measuredTarget.id, measuredTarget.hp, b.dmg);\n                measuredTarget.hp -= b.dmg;",
  );
  sim = replaceOnce(
    sim,
    "this.gain(shareOfNeed(this.depthTab, this.depth, this.tuning.depth_nest_permille));",
    "const measuredNestGauge = this.gauge;\n        this.gain(shareOfNeed(this.depthTab, this.depth, this.tuning.depth_nest_permille));\n        this.eventSink?.(this.tickNum, 106, nestID, this.gauge-measuredNestGauge, this.tuning.nest_score);",
  );
  sim = replaceOnce(
    sim,
    "this.gain(shareOfNeed(this.depthTab, this.depth, this.tuning.depth_apex_permille));",
    "const measuredApexGauge = this.gauge;\n            this.gain(shareOfNeed(this.depthTab, this.depth, this.tuning.depth_apex_permille));\n            this.eventSink?.(this.tickNum, 107, e.id, this.gauge-measuredApexGauge, atTier(this.depthTab, e.tier, this.tuning.apex_score));",
  );
  sim = replaceOnce(
    sim,
    "this.guildHP -= e.attack * this.tuning.guild_damage_ratio;",
    "const measuredArrival = e.attack * this.tuning.guild_damage_ratio;\n                        this.eventSink?.(this.tickNum, 108, measuredArrival, Math.min(Math.max(this.guildHP,0),measuredArrival), e.weight);\n                        this.guildHP -= measuredArrival;",
  );
  sim = replaceOnce(
    sim,
    "this.guildHP -= apexDrain(this.apexStanding, this.overflowing(), this.tuning);",
    "const measuredDrain = apexDrain(this.apexStanding, this.overflowing(), this.tuning);\n        this.eventSink?.(this.tickNum, 109, measuredDrain, Math.min(Math.max(this.guildHP,0),measuredDrain), this.apexStanding);\n        this.guildHP -= measuredDrain;",
  );
  // Wave enemies attacking adventurers inside the fixed 600-world-unit radius.
  // Enemy-target code and cooldown remain identical unless the one named variant is selected.
  if (variant === "enemy-hit-double") {
    sim = replaceOnce(
      sim,
      "const dmg = Math.trunc((e.attack * this.takenPM[t]) / 1000);",
      "const dmg = 2 * Math.trunc((e.attack * this.takenPM[t]) / 1000);",
    );
  }
  add(
    "this.advDmg[t] = this.advDmg[t] + dmg;",
    `if (sink && e.nest !== 0) {
            const dx = e.pos.x - this.guild.x, dy = e.pos.y - this.guild.y;
            if (dx*dx+dy*dy < 601*601) sink(this.tickNum, 110, dmg, 0, 0);
          }`,
  );
  // Sample at exactly one-second intervals after attacks, before pressure and
  // arrivals. Fixed radii 300/600 are descriptive map distances, not hitboxes.
  add(
    "this.attack();",
    `if (this.eventSink && this.tickNum % TICKS_PER_SECOND === 0) {
          let wave600=0, hp600=0, weight600=0, all600=0, wave300=0;
          let inside=0, eligible=0, skipped=0;
          const r = this.tuning.guild_reach_range;
          const lim=(r+1)*(r+1);
          for (const e of this.enemies) {
            const dx=e.pos.x-this.guild.x, dy=e.pos.y-this.guild.y, d2=dx*dx+dy*dy;
            if (d2 < 601*601) all600++;
            if (e.nest===0) continue;
            if (d2 < 601*601) { wave600++; hp600+=e.hp; weight600+=e.weight; }
            if (d2 < 301*301) wave300++;
            if (Math.abs(dx)<=r && Math.abs(dy)<=r && d2<lim) {
              inside++;
              if (e.stride===0) { eligible++; if (!this.mayArrive) skipped++; }
            }
          }
          this.eventSink(this.tickNum,111,wave600,hp600,weight600);
          this.eventSink(this.tickNum,112,all600,wave300,inside);
          this.eventSink(this.tickNum,113,eligible,skipped,0);
        }`,
  );
  if (variant === "apex-hp-double") {
    sim = replaceOnce(
      sim,
      "return Math.max(1, atTier(this.depthTab, tier, tables.enemies[kind].hp));",
      "return Math.max(1, 2 * atTier(this.depthTab, tier, tables.enemies[kind].hp));",
    );
  }
  // Use the existing batch play path, collecting exactly its normal Run.
  // The extra event sink parameter is added only in this copied compiled file.
  let batch = replaceOnce(
    rawBatch,
    "function playBotWithInputs(kind, setup, bot, runSeed, bSeedStr, observe) {",
    "function playBotWithInputs(kind, setup, bot, runSeed, bSeedStr, observe, eventSink) {",
  );
  batch = replaceOnce(
    batch,
    "const s = newSim({ seed: runSeed, setup });",
    "const s = newSim({ seed: runSeed, setup }, eventSink);",
  );
  batch = replaceOnce(
    batch,
    "export function play(kind, setup, runSeed, bSeed, observe) {",
    "export function play(kind, setup, runSeed, bSeed, observe, eventSink) {",
  );
  batch = replaceOnce(
    batch,
    "return playBotWithInputs(kind, setup, bot, runSeed, u64ToDecimal(seedU64), observe);",
    "return playBotWithInputs(kind, setup, bot, runSeed, u64ToDecimal(seedU64), observe, eventSink);",
  );
  return { sim, batch };
}

export function tuningChanges(t, variant) {
  if (variant === "guild-hp-half")
    return { guild_durability: Math.max(1, Math.trunc(t.guild_durability / 2)) };
  if (variant === "reach-half")
    return { guild_reach_range: Math.max(1, Math.trunc(t.guild_reach_range / 2)) };
  if (variant === "reach-double") return { guild_reach_range: t.guild_reach_range * 2 };
  if (variant === "arrival-double") return { guild_damage_ratio: t.guild_damage_ratio * 2 };
  if (variant === "nest-hp-double")
    return { small_nest_hp: t.small_nest_hp * 2, nest_base_hp: t.nest_base_hp * 2 };
  return {};
}

const snapshotCols = [
  "tick",
  "guild_hp",
  "arrivals",
  "arrive_effective",
  "drain_effective",
  "peak_wave600",
];
export const SNAPSHOT_COLS = snapshotCols;

// Event/observation aggregation for one actual batch play. No values read here
// are passed to the bot. Views are only read synchronously within the tick.
export function observeRun(play, botSeed, ev, { setup, bot, seed }, tuning) {
  const targets = new Map();
  const snaps = [];
  let view,
    beforeDowns = 0,
    beforeDamage = 0,
    rawAllyDamage = 0,
    downs = 0,
    spent = 0,
    guildHp = tuning.guild_durability,
    fallHp = null,
    arrivals = 0,
    arrivalWeight = 0,
    arriveRaw = 0,
    arriveEffective = 0,
    drainRaw = 0,
    drainEffective = 0,
    nearHits = 0,
    nearDamage = 0,
    samples = 0,
    waveSum = 0,
    waveHpSum = 0,
    weightSum = 0,
    peakWave = 0,
    peakWaveHp = 0,
    peakWeight = 0,
    peakAll = 0,
    peakWave300 = 0,
    insideSum = 0,
    eligibleSum = 0,
    skippedSum = 0,
    siege10 = null,
    siege25 = null,
    siegeSeconds10 = 0,
    siegeSeconds25 = 0,
    lastArrivalTick = -1,
    arrivalsThisTick = 0,
    maxArrivalsTick = 0;
  const party = () => {
    let active = 0,
      nominal = 0;
    assert(view, "attack before first view");
    for (const a of view.adventurers)
      if (!a.downed) {
        active++;
        nominal += Math.trunc((a.attack * 10) / a.interval);
      }
    return { active, nominal, spent };
  };
  const open = (kind, id, tick, hp, tier = 0) => {
    const key = kind + ":" + id;
    assert(!targets.has(key));
    targets.set(key, {
      kind,
      id,
      tier,
      opened: tick,
      hp,
      remaining: hp,
      first: null,
      kill: null,
      effective: 0,
      depth_gain: 0,
      reward_score: 0,
      reward_loot_centi: 0,
    });
  };
  const damage = (kind, id, tick, before, dmg) => {
    const t = targets.get(kind + ":" + id);
    assert(t, "damage to unknown target");
    const actual = Math.min(Math.max(before, 0), dmg);
    assert.equal(t.remaining, Math.max(before, 0), "target HP discontinuity");
    if (actual > 0 && t.first === null)
      t.first = {
        tick,
        ...party(),
        guild_hp: view.guild_durability,
        downs_before: beforeDowns,
        ally_damage_before: beforeDamage,
      };
    t.effective += actual;
    t.remaining -= actual;
  };
  const kill = (kind, id, tick, gauge, score) => {
    const t = targets.get(kind + ":" + id);
    assert(t?.first && t.kill === null && t.remaining === 0, "invalid target kill");
    t.kill = {
      tick,
      ...party(),
      downs: downs - t.first.downs_before,
      ally_damage: rawAllyDamage - t.first.ally_damage_before,
      guild_loss: t.first.guild_hp - guildHp,
    };
    t.depth_gain = gauge;
    t.reward_score = score;
  };
  const onEvent = (tick, k, a, b, c) => {
    switch (k) {
      case ev.EV_DOWN:
        downs++;
        break;
      case ev.EV_ENEMY_HIT:
        rawAllyDamage += c;
        break;
      case ev.EV_FALL:
        fallHp = b;
        break;
      case ev.EV_KILL: {
        const t = targets.get("apex:" + a);
        if (t) t.reward_loot_centi = b;
        break;
      }
      case Probe.Spend:
        spent += a;
        break;
      case Probe.NestOpen:
        open(a === 0 ? "bad" : "nest", a, tick, c);
        targets.get("nest:" + a).small = Boolean(b);
        break;
      case Probe.ApexOpen:
        open("apex", a, tick, c, b);
        break;
      case Probe.NestDamage:
        damage("nest", a, tick, b, c);
        break;
      case Probe.ApexDamage:
        damage("apex", a, tick, b, c);
        break;
      case Probe.NestReward:
        kill("nest", a, tick, b, c);
        break;
      case Probe.ApexReward:
        kill("apex", a, tick, b, c);
        break;
      case Probe.Arrive:
        arrivals++;
        arrivalWeight += c;
        arriveRaw += a;
        arriveEffective += b;
        guildHp -= a;
        if (tick !== lastArrivalTick) {
          lastArrivalTick = tick;
          arrivalsThisTick = 0;
        }
        maxArrivalsTick = Math.max(maxArrivalsTick, ++arrivalsThisTick);
        break;
      case Probe.Drain:
        drainRaw += a;
        drainEffective += b;
        guildHp -= a;
        break;
      case Probe.NearHit:
        nearHits++;
        nearDamage += a;
        break;
      case Probe.SampleWave:
        samples++;
        waveSum += a;
        waveHpSum += b;
        weightSum += c;
        peakWave = Math.max(peakWave, a);
        peakWaveHp = Math.max(peakWaveHp, b);
        peakWeight = Math.max(peakWeight, c);
        if (a >= 10) {
          siegeSeconds10++;
          siege10 ??= {
            tick,
            hp: guildHp,
            arrive_effective: arriveEffective,
            drain_effective: drainEffective,
          };
        }
        if (a >= 25) {
          siegeSeconds25++;
          siege25 ??= {
            tick,
            hp: guildHp,
            arrive_effective: arriveEffective,
            drain_effective: drainEffective,
          };
        }
        break;
      case Probe.SampleAll:
        peakAll = Math.max(peakAll, a);
        peakWave300 = Math.max(peakWave300, b);
        insideSum += c;
        break;
      case Probe.SampleReady:
        eligibleSum += a;
        skippedSum += b;
        break;
    }
  };
  const observe = (v) => {
    view = v;
    assert.equal(v.guild_durability, guildHp, "guild pressure attribution");
    beforeDowns = downs;
    beforeDamage = rawAllyDamage;
    if (v.tick % 600 === 0)
      snaps.push([v.tick, guildHp, arrivals, arriveEffective, drainEffective, peakWave]);
  };
  const { run } = play(bot, setup, seed, botSeed(1, bot), observe, onEvent);
  const r = run.result;
  assert.equal(arrivals, r.record.arrivals);
  assert.equal(downs, r.record.downs);
  assert.equal(
    spent,
    r.record.loot_spent.reduce((s, n) => s + n.loot_centi, 0),
  );
  assert.equal(guildHp, tuning.guild_durability - arriveRaw - drainRaw);
  assert.equal(arriveEffective + drainEffective, tuning.guild_durability - Math.max(guildHp, 0));
  assert.equal(fallHp, r.won ? null : guildHp);
  assert.equal(samples, Math.trunc((r.end_tick - (r.won ? 1 : 0)) / 10) + 1);
  const targetRows = [...targets.values()];
  const nests = targetRows.filter((x) => x.kind === "nest"),
    apexes = targetRows.filter((x) => x.kind === "apex");
  assert.equal(nests.filter((x) => x.kill).length, r.nests_destroyed);
  assert.equal(apexes.filter((x) => x.kill).length, r.apex_kills);
  assert.equal(apexes.length, r.record.apexes.filter((x) => x.appear_tick >= 0).length);
  for (const t of nests) {
    const n = r.record.nests_destroyed.find((x) => x.nest === t.id);
    assert.equal(t.kill?.tick ?? null, n?.tick ?? null);
    t.kind = t.small ? "small_nest" : "nest";
    delete t.small;
  }
  for (const t of apexes) {
    const a = r.record.apexes.find((x) => x.tier === t.tier);
    assert(a);
    t.kind = a.kind;
    assert.equal(t.opened, a.appear_tick);
    assert.equal(t.kill?.tick ?? -1, a.kill_tick);
  }
  assert.equal(
    targetRows.reduce((s, t) => s + t.reward_score, 0),
    r.score_nests + r.score_apex,
  );
  for (const t of targetRows) {
    assert.equal(t.hp - t.remaining, t.effective);
    if (t.kill)
      assert(t.first.tick >= t.opened && t.kill.tick >= t.first.tick && t.kill.tick <= r.end_tick);
    if (t.first) {
      delete t.first.downs_before;
      delete t.first.ally_damage_before;
    }
  }
  return {
    run,
    pressure: {
      initial_hp: tuning.guild_durability,
      final_hp: guildHp,
      arrivals,
      arrival_weight: arrivalWeight,
      arrive_raw: arriveRaw,
      arrive_effective: arriveEffective,
      drain_raw: drainRaw,
      drain_effective: drainEffective,
      max_arrivals_tick: maxArrivalsTick,
      near_hits: nearHits,
      near_damage: nearDamage,
      samples,
      wave_sum: waveSum,
      wave_hp_sum: waveHpSum,
      wave_weight_sum: weightSum,
      peak_wave600: peakWave,
      peak_wave_hp600: peakWaveHp,
      peak_weight600: peakWeight,
      peak_all600: peakAll,
      peak_wave300: peakWave300,
      inside_sum: insideSum,
      eligible_sum: eligibleSum,
      skipped_sum: skippedSum,
      siege10,
      siege25,
      siege_seconds10: siegeSeconds10,
      siege_seconds25: siegeSeconds25,
      total_spent: spent,
      downs,
      ally_damage: rawAllyDamage,
      snaps,
    },
    targets: targetRows,
  };
}

async function worker() {
  const core = await import("@g-iolite/core");
  const { play, botSeed } = await import("./node_modules/@g-iolite/batch/dist/index.js");
  parentPort.on("message", (job) => {
    try {
      const t = core.resolveTuning(job.setup.tuning);
      assert.deepEqual(t.errors, []);
      parentPort.postMessage({
        id: job.id,
        seed: job.seed,
        value: observeRun(play, botSeed, core, job, t.tuning),
      });
    } catch (e) {
      parentPort.postMessage({ id: job.id, seed: job.seed, error: e.stack ?? String(e) });
    }
  });
}

export function groupFilename(prep, variant, bot) {
  return `${prep}--${variant}--${bot}.json`;
}

async function main() {
  const mode = process.argv[2];
  assert(["pilot", "full"].includes(mode), "usage: base-pressure.mjs pilot|full [workers]");
  const pilot = mode === "pilot",
    workers = Number(process.argv[3] ?? 7);
  assert(Number.isInteger(workers) && workers >= 1 && workers <= 16);
  const core = await import("@g-iolite/core");
  const { defaultContent } = await import("@g-iolite/core/content");
  const { parseConfigJson, play, botSeed } = await import("../dist/index.js");
  const dir = resolve(".cache/357", mode);
  mkdirSync(dir, { recursive: true });
  assert(
    !existsSync(join(dir, "manifest.json")),
    "existing measurement; use a fresh output directory or preserve it before rerun",
  );
  const work = mkdtempSync(join(dir, "isolated-"));
  const rawSim = readFileSync("packages/core/dist/sim.js", "utf8"),
    rawBatch = readFileSync("packages/batch/dist/batch.js", "utf8");
  const manifest = {
    mode,
    seed_count: pilot ? 1 : 100,
    seed_groups: seedGroups,
    workers,
    started: new Date().toISOString(),
    source: {
      kind: "main",
      ...sourceObjects(),
      rules: core.RULES_VERSION,
      tables: sha(JSON.stringify(defaultContent())),
      runtime: process.version,
      script_sha256: sha(readFileSync(fileURLToPath(import.meta.url))),
      raw_sim_sha256: sha(rawSim),
      raw_batch_sha256: sha(rawBatch),
    },
    snapshotCols,
    configs: {},
    variants: {},
    groups: [],
    baseline_checks: 0,
  };
  for (const name of CONFIGS) {
    const cfg = parseConfigJson(readFileSync(`packages/batch/configs/${name}.json`, "utf8"));
    const t = core.resolveTuning(cfg.setup.tuning);
    assert.deepEqual(t.errors, []);
    manifest.configs[name] = { setup: cfg.setup, bots: botsFor(name), base_tuning: t.tuning };
  }
  try {
    for (const variant of VARIANTS) {
      const vdir = join(work, variant);
      mkdirSync(join(vdir, "node_modules/@g-iolite"), { recursive: true });
      for (const p of ["core", "bots", "batch"]) {
        const target = join(vdir, "node_modules/@g-iolite", p);
        mkdirSync(target, { recursive: true });
        cpSync(join(root, "packages", p, "dist"), join(target, "dist"), { recursive: true });
        cpSync(join(root, "packages", p, "package.json"), join(target, "package.json"));
      }
      const measured = instrument(rawSim, rawBatch, variant);
      writeFileSync(join(vdir, "node_modules/@g-iolite/core/dist/sim.js"), measured.sim);
      writeFileSync(join(vdir, "node_modules/@g-iolite/batch/dist/batch.js"), measured.batch);
      manifest.variants[variant] = {
        sim_sha256: sha(measured.sim),
        batch_sha256: sha(measured.batch),
        tuning: Object.fromEntries(
          CONFIGS.map((name) => [name, tuningChanges(manifest.configs[name].base_tuning, variant)]),
        ),
      };
      const entry = join(vdir, "worker.mjs");
      cpSync(fileURLToPath(import.meta.url), entry);
      const groups = CONFIGS.flatMap((prep) => {
        const cfg = manifest.configs[prep];
        const setup = {
          ...cfg.setup,
          tuning: { ...cfg.setup.tuning, ...manifest.variants[variant].tuning[prep] },
        };
        return cfg.bots.map((bot) => ({ prep, variant, bot, setup, rows: [] }));
      });
      const seeds = seedGroups.flatMap((first) =>
        Array.from({ length: manifest.seed_count }, (_, i) => first + i),
      );
      const jobs = groups.flatMap((g, id) =>
        seeds.map((seed) => ({ id, seed, setup: g.setup, bot: g.bot })),
      );
      let at = 0,
        done = 0;
      const start = performance.now();
      await new Promise((ok, fail) => {
        const pool = Array.from(
          { length: Math.min(workers, jobs.length) },
          () => new Worker(entry, { workerData: true }),
        );
        let stopped = false;
        const stop = async (error) => {
          if (stopped) return;
          stopped = true;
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
            try {
              const g = groups[r.id];
              assert.equal(r.value.run.seed, r.seed);
              assert.equal(r.value.run.bot, g.bot);
              g.rows.push(r.value);
              done++;
              if (g.rows.length === seeds.length) {
                g.rows.sort((a, b) => a.run.seed - b.run.seed);
                assert.deepEqual(
                  g.rows.map((r) => r.run.seed),
                  seeds,
                );
                if (variant === "base") {
                  for (const seed of seedGroups) {
                    const candidate = g.rows.find((r) => r.run.seed === seed).run;
                    const normal = play(g.bot, g.setup, seed, botSeed(1, g.bot)).run;
                    assert.deepEqual(candidate, normal, "instrumented batch Run differs");
                    manifest.baseline_checks++;
                  }
                }
                const file = groupFilename(g.prep, g.variant, g.bot),
                  bytes = JSON.stringify(g.rows);
                writeFileSync(join(dir, file), bytes);
                manifest.groups.push({
                  prep: g.prep,
                  variant: g.variant,
                  bot: g.bot,
                  file,
                  sha256: sha(bytes),
                  runs: g.rows.length,
                });
                g.rows.length = 0;
                console.log(
                  JSON.stringify({
                    variant,
                    prep: g.prep,
                    bot: g.bot,
                    done,
                    total: jobs.length,
                    elapsed_s: Math.round((performance.now() - start) / 1000),
                  }),
                );
              }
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
      manifest.variants[variant].elapsed_s = (performance.now() - start) / 1000;
      writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
      rmSync(vdir, { recursive: true, force: true });
    }
    assert.equal(manifest.groups.length, CONFIGS.length * VARIANTS.length * 6);
    assert.equal(manifest.baseline_checks, CONFIGS.length * 6 * seedGroups.length);
    assert.deepEqual(sourceObjects(), {
      commit: manifest.source.commit,
      tree: manifest.source.tree,
      input_objects: manifest.source.input_objects,
    });
    manifest.finished = new Date().toISOString();
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
if (isMainThread && resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) await main();
else if (workerData === true) await worker();
