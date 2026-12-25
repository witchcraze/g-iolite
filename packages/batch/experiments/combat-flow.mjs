// #502. Diagnostic only: all extra events/methods exist in a disposable compiled
// copy, never in production core, View, replay/hash, or bot input.
import assert from "node:assert/strict";
import { cpSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import process from "node:process";
import console from "node:console";
import { JobTier } from "@g-iolite/core/content";
import { stage4JobSetup, stage5AbilitySetup } from "@g-iolite/core/meta";
import { measurementSource, SIMULATION_INPUT_PATHS } from "./measurement-source.mjs";
import { createRunBot } from "@g-iolite/bots";
import { botSeed, play } from "../dist/index.js";
import { encounter } from "./squad-matchups.mjs";
import { guildProbeAnchors, instrument, sha } from "./carry-comparison.mjs";
import {
  runSim,
  EV_ARRIVE,
  EV_GUILD_HIT,
  EV_KILL,
  EV_ULTIMATE_HEAL,
  EV_ULTIMATE_HIT,
  EV_ULTIMATE_HIT_NEST,
  TICKS_PER_SECOND as TPS,
} from "@g-iolite/core";

// 101..113 belong to #356. 114/115 retain #372 meanings, additional probes
// distinguish the HP on application (not raw requested damage/heal).
export const FLOW_PROBE = {
  departed: 114,
  heal: 115,
  damaged: 116,
  recruited: 117,
  upgraded: 118,
  revived: 119,
  techniqueTarget: 120,
};

function once(source, anchor, replacement) {
  assert.equal(source.split(anchor).length, 2, "compiled #502 anchor changed: " + anchor);
  return source.replace(anchor, replacement);
}

/** Reuse #356 verbatim, adding only previously missing accounting fields.
 * Normal arrivals enter the old branch and are removed. Persistent trial
 * contact emits EV_ARRIVE too but does NOT lose remaining enemy HP.
 */
export function instrumentFlow(rawSim, rawBatch) {
  const guild = guildProbeAnchors(rawSim);
  let sim = instrument(rawSim, rawBatch).sim;
  const before = (anchor, statement) => {
    sim = once(sim, anchor, statement + "\n" + anchor);
  };
  const after = (anchor, statement) => {
    sim = once(sim, anchor, anchor + "\n" + statement);
  };
  before(guild.arrival, "this.eventSink?.(this.tickNum,114,e.id,e.hp,e.weight);");
  before(
    "a.hp = Math.min(a.maxHP, a.hp + this.healed[i]);",
    "this.eventSink?.(this.tickNum,115,a.id,Math.min(a.maxHP-a.hp,this.healed[i]),0);",
  );
  before(
    "a.hp -= this.advDmg[i];",
    "this.eventSink?.(this.tickNum,116,this.advDmg[i],Math.min(Math.max(0,a.hp),this.advDmg[i]),0);",
  );
  after("this.advs.push(adv);", "this.eventSink?.(this.tickNum,117,adv.hp,0,0);");
  after("a.hp += a.maxHP - oldHP;", "this.eventSink?.(this.tickNum,118,a.maxHP-oldHP,0,0);");
  assert.equal(sim.split("a.hp = a.maxHP;").length, 3, "recovery HP assignment changed");
  sim = sim.replaceAll(
    "a.hp = a.maxHP;",
    "this.eventSink?.(this.tickNum,119,a.maxHP-a.hp,0,0); a.hp = a.maxHP;",
  );
  after(
    "const v = t.target;",
    "if(t.kind!==EV_ULTIMATE_HEAL) this.eventSink?.(this.tickNum,120,t.amount,Number(t.amount===v.hp),t.kind);",
  );
  // The original #372 fixture technique, isolated from ordinary simulation.
  // Synthetic encounters use their known fixture HP, not the ordinary spawn ledger.
  before(
    "addEnemy(kind, stage, pos, weight = 1000) {",
    `fixtureEnemy(pos, hp, attack) {
    const idx=this.addEnemy(ENEMY_NORMAL,1,pos);
    const enemy=this.enemies[idx];
    enemy.hp=enemy.maxHP=hp; enemy.attack=attack; enemy.nest=1;
    return enemy.id;
  }
  combatFlowStock() {
    const live=this.advs.filter(a=>!a.downed);
    const ready=live.filter(a=>this.fights(a));
    const nominal=(units, interval)=>units.reduce((sum,u)=>sum+Math.trunc(u.attack*TICKS_PER_SECOND/Math.max(1,interval(u))),0);
    const near=(p,q,r)=>{const dx=p.x-q.x,dy=p.y-q.y;return dx*dx+dy*dy<(r+1)*(r+1)};
    return {
      allyHp:live.reduce((n,a)=>n+a.hp,0), allyMaxHp:this.advs.reduce((n,a)=>n+a.maxHP,0),
      living:live.length, downed:this.advs.length-live.length, canFight:ready.length,
      allyEnemyRange:ready.filter(a=>this.enemies.some(e=>near(a.pos,e.pos,a.viewRng))).length,
      allyNominal:nominal(live,a=>a.viewInterval),
      enemyHp:this.enemies.reduce((n,e)=>n+e.hp,0), enemyCount:this.enemies.length,
      enemyWeight:this.enemies.reduce((n,e)=>n+e.weight,0),
      enemyNominal:nominal(this.enemies,e=>tables.enemies[e.kind].interval),
      enemyNearGuildHp:this.enemies.reduce((n,e)=>n+(near(e.pos,this.guild,600)?e.hp:0),0),
      guildHp:Math.max(0,this.guildHP),
      tpCenti:this.loot,
      tpSpentCenti:this.rec.loot_spent.reduce((n,x)=>n+x.loot_centi,0),
      tpPurchases:this.rec.loot_spent.reduce((n,x)=>n+x.count,0)
    };
  }`,
  );
  return sim;
}

export function combatStock(sim, v) {
  return {
    ...sim.combatFlowStock(),
    tick: v.tick,
    depth: v.depth,
    tp: v.loot,
    deployed: v.squads.filter((q) => q.deployed).length,
    unDeployed: v.squads.filter((q) => !q.deployed).length,
    preparedAllDown: v.squads.filter((q) => q.deployed && q.members === q.downed).length,
    scheduledCount: v.markers.reduce((n, m) => n + m.count, 0),
    // A marker's optional weight is metadata, not a multiplication of HP.
    // No next-wave HP prediction is attempted from a stage that has not spawned.
  };
}

const empty = () => ({
  generated: 0,
  normalRemoved: 0,
  burstGenerated: 0,
  burstRemoved: 0,
  techniqueRemoved: 0,
  techniqueLethal: 0,
  techniqueHits: 0,
  nestRemoved: 0,
  spawnCount: 0,
  spawnHp: 0,
  spawnWeight: 0,
  apexDelta: 0,
  departedCount: 0,
  departedHp: 0,
  contacts: 0,
  kills: 0,
  allyRawDamage: 0,
  allyDamage: 0,
  healRequested: 0,
  heal: 0,
  techniqueHeal: 0,
  recruitHp: 0,
  upgradeHp: 0,
  reviveHp: 0,
  guildArrivals: 0,
  guildDrain: 0,
  guildPersistent: 0,
});
export const FLOW_COLUMNS = Object.keys(empty());
export const rate = (n, ticks) => (ticks > 0 ? (n * TPS) / ticks : null);
export const ratio = (n, denominator) => (denominator > 0 ? n / denominator : null);

/** Exact event arithmetic. A constructor may emit recruit/spawn events; call
 * open() after taking the initial stock to avoid counting the initial stock twice.
 * A failed window stays visible as a signed residual; never turn it into a kill.
 */
export function flowAccumulator() {
  let first = null,
    totals = empty();
  function event(_tick, kind, a, b, c) {
    if (first === null) return;
    switch (kind) {
      case 101:
      case 104:
        totals.generated += b;
        break;
      case 106:
        totals.healRequested += b;
        break;
      case 107:
        totals.normalRemoved += a;
        break;
      case 108:
        totals.burstGenerated += a;
        totals.burstRemoved += b;
        break;
      case 109:
        totals.spawnCount++;
        totals.spawnHp += a;
        totals.spawnWeight += b;
        break;
      case 110:
        totals.apexDelta += a;
        break;
      case 111:
        totals.guildArrivals += a;
        break;
      case 112:
        totals.guildDrain += a;
        break;
      case 113:
        totals.nestRemoved += a;
        break;
      case 114:
        totals.departedCount++;
        totals.departedHp += b;
        break;
      case 115:
        totals.heal += b;
        break;
      case 116:
        totals.allyRawDamage += a;
        totals.allyDamage += b;
        break;
      case 117:
        totals.recruitHp += a;
        break;
      case 118:
        totals.upgradeHp += a;
        break;
      case 119:
        totals.reviveHp += a;
        break;
      case 120:
        totals.techniqueHits++;
        totals.techniqueLethal += b;
        break;
      case EV_ARRIVE:
        totals.contacts++;
        break;
      case EV_KILL:
        totals.kills++;
        break;
      case EV_ULTIMATE_HIT:
        totals.techniqueRemoved += c;
        break;
      case EV_ULTIMATE_HIT_NEST:
        totals.nestRemoved += c;
        break;
      case EV_ULTIMATE_HEAL:
        totals.techniqueHeal += c;
        break;
      case EV_GUILD_HIT:
        totals.guildPersistent += c;
        break;
      default:
        break;
    }
  }
  function open(stock) {
    first = stock;
    totals = empty();
  }
  function close(stock, ticks) {
    assert(first !== null && Number.isSafeInteger(ticks) && ticks > 0);
    const f = totals,
      start = first;
    const removed = f.normalRemoved + f.burstRemoved + f.techniqueRemoved;
    const restored = f.heal + f.techniqueHeal + f.recruitHp + f.upgradeHp + f.reviveHp;
    const guildLoss = f.guildArrivals + f.guildDrain + f.guildPersistent;
    const row = {
      startTick: start.tick,
      end: stock,
      ticks,
      flow: f,
      enemyHpResidual:
        stock.enemyHp - (start.enemyHp + f.spawnHp + f.apexDelta - removed - f.departedHp),
      enemyCountResidual:
        stock.enemyCount - (start.enemyCount + f.spawnCount - f.kills - f.departedCount),
      allyHpResidual: stock.allyHp - (start.allyHp + restored - f.allyDamage),
      guildResidual: start.guildHp - stock.guildHp - guildLoss,
      // Diagnostic rates only. A zero incoming/requested/nominal denominator
      // does not mean equality, infinite strength, or wasted capacity.
      rates: {
        spawnHp: rate(f.spawnHp, ticks),
        enemyRemoved: rate(removed, ticks),
        allyDamage: rate(f.allyDamage, ticks),
        allyHeal: rate(f.heal + f.techniqueHeal, ticks),
        guildLoss: rate(guildLoss, ticks),
        basicDamageUse: ratio(f.normalRemoved + f.burstRemoved, f.generated + f.burstGenerated),
        healUse: ratio(f.heal, f.healRequested),
        enemyRemovalVsInflow: ratio(removed, f.spawnHp + f.apexDelta),
        allyNominalGrowthPerSecond: rate(stock.allyNominal - start.allyNominal, ticks),
        enemyNominalGrowthPerSecond: rate(stock.enemyNominal - start.enemyNominal, ticks),
        allyNominalRelativeGrowth: ratio(stock.allyNominal - start.allyNominal, start.allyNominal),
        enemyNominalRelativeGrowth: ratio(
          stock.enemyNominal - start.enemyNominal,
          start.enemyNominal,
        ),
      },
    };
    open(stock);
    return row;
  }
  return { event, open, close };
}

// Disposable core copy. #372's encounter is a fixed experiment, not a claim
// that the same stationary targets or one-dimensional power exist in a run.
export async function makeFlowProbe(tmp, decorate = (source) => source) {
  const coreDir = join(tmp, "core");
  cpSync("packages/core/dist", join(coreDir, "dist"), { recursive: true });
  cpSync("packages/core/package.json", join(coreDir, "package.json"));
  const path = join(coreDir, "dist/sim.js");
  const raw = readFileSync(path, "utf8");
  const patched = decorate(
    instrumentFlow(raw, readFileSync("packages/batch/dist/batch.js", "utf8")),
  );
  writeFileSync(path, patched);
  return {
    core: await import(pathToFileURL(join(coreDir, "dist/index.js")).href),
    raw: sha(raw),
    overlay: sha(patched),
  };
}

export function fixedReferences(core) {
  const rows = [];
  for (const seed of [1, 101])
    for (const job of ["blade", "splash", "aid"])
      for (const exposure of ["single", "packed"]) {
        let rawDamage = 0,
          actualDamage = 0;
        const metrics = encounter(core, seed, [job], [exposure], 8, [0], (_t, k, a, b) => {
          if (k === FLOW_PROBE.damaged) {
            rawDamage += a;
            actualDamage += b;
          }
        });
        rows.push({ seed, job, exposure, rawDamage, actualDamage, ...metrics });
      }
  return rows;
}

export function observeRunFlow(
  core,
  setup,
  role,
  seed,
  replay = true,
  checkBatch = false,
  observe,
) {
  const cfg = { seed, setup };
  const skilled = setup.ultimate_jobs?.length ? "ultimate_skilled_human" : "skilled_human";
  const name = role === "delayed" || role === "early" ? skilled : "gather_mix";
  const bot = role === "idle" ? null : createRunBot(name, setup, botSeed(1, name));
  const accumulator = flowAccumulator();
  const sim = core.newSim(
    cfg,
    observe?.event
      ? (...args) => {
          accumulator.event(...args);
          observe.event(...args);
        }
      : accumulator.event,
  );
  bot?.useTerrain?.(sim.terrainView());
  const buffer = core.createViewBuffer();
  let v = sim.viewInto(buffer);
  const initial = combatStock(sim, v);
  accumulator.open(initial);
  let submitted = 0,
    redirected = 0,
    steps = 0,
    windowSteps = 0;
  const windows = [];
  while (!sim.over()) {
    let commands = bot?.act(v) ?? [];
    // Same skilled policy, seed and actual command cap; redirect outward orders
    // (not buys) for the first 3 minutes. Feedback differs, so not identical inputs.
    if (role === "delayed" && v.tick < 3 * 60 * TPS)
      commands = commands.map((c) => {
        if (
          (c.type === "move" || c.type === "run") &&
          c.point &&
          (c.point.x !== v.guild.x || c.point.y !== v.guild.y)
        ) {
          redirected++;
          return { ...c, point: { ...v.guild } };
        }
        return c;
      });
    submitted += commands.length;
    sim.step(commands);
    steps++;
    windowSteps++;
    v = sim.viewInto(buffer);
    observe?.view?.(v);
    if (sim.over() || steps % (60 * TPS) === 0) {
      windows.push(accumulator.close(combatStock(sim, v), windowSteps));
      windowSteps = 0;
    }
  }
  const result = sim.result();
  observe?.finish?.(result);
  if (replay)
    assert.deepEqual(
      (observe?.replay ?? runSim)(cfg, sim.inputs()),
      result,
      "observation changed replay",
    );
  if (checkBatch) {
    assert(
      role === "early" || role === "defense",
      "batch equality applies to unmodified policies only",
    );
    const reference = play(name, setup, seed, botSeed(1, name));
    assert.deepEqual(sim.inputs(), reference.inputs, "observation changed batch policy inputs");
    assert.deepEqual(result, reference.run.result, "observation changed batch policy Result");
  }
  return {
    seed,
    role,
    initial,
    windows,
    steps,
    submitted,
    redirected,
    result: {
      hash: result.hash,
      won: result.won,
      end_tick: result.end_tick,
      depth: result.depth,
      score: result.score,
      nests: result.nests_destroyed,
      kills: result.kills,
      accepted: result.record.commands_accepted,
      rejected: result.record.rejected.length,
      tpSpent: result.record.loot_spent.reduce((n, x) => n + x.loot_centi, 0),
      tpPurchases: result.record.loot_spent.reduce((n, x) => n + x.count, 0),
    },
  };
}

const preparations = () => [
  { id: "bronze-stage4", setup: stage4JobSetup(JobTier.Bronze) },
  { id: "gold-stage5-one-slot", setup: stage5AbilitySetup(1) },
];
const modes = ["normal", "front-renewal"];
const roles = ["idle", "defense", "early", "delayed"];
const groups = [1, 101];
const minutes = [1, 3, 5, 7, 10, 15];
const tickMinute = 60 * TPS;
const setupMode = (s, mode) =>
  mode === "normal"
    ? s
    : { ...s, nest_composition: true, guild_attack_trial: true, front_renewal_trial: true };
const median = (values) => {
  const a = values.filter((x) => x !== null && x !== undefined).sort((a, b) => a - b);
  return a.length ? (a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2 : null;
};
const round = (x) => (x === null ? null : Math.round(x * 100) / 100);
const atMinute = (r, m) => {
  const tick = m * tickMinute;
  // A fall at this exact boundary is not a living observation. A completed
  // 15-minute victory is included. Partial windows belong to endpoint totals.
  return !r.result.won && r.result.end_tick <= tick
    ? undefined
    : r.windows.find((w) => w.end.tick === tick && w.ticks === tickMinute);
};
const stockCols = [
  "depth",
  "tpCenti",
  "tpSpentCenti",
  "tpPurchases",
  "living",
  "downed",
  "deployed",
  "unDeployed",
  "preparedAllDown",
  "canFight",
  "allyEnemyRange",
  "allyHp",
  "allyMaxHp",
  "allyNominal",
  "enemyCount",
  "enemyWeight",
  "enemyHp",
  "enemyNominal",
  "enemyNearGuildHp",
  "scheduledCount",
  "guildHp",
];
const rateCols = [
  "spawnHp",
  "enemyRemoved",
  "allyDamage",
  "allyHeal",
  "guildLoss",
  "basicDamageUse",
  "healUse",
  "enemyRemovalVsInflow",
  "allyNominalGrowthPerSecond",
  "enemyNominalGrowthPerSecond",
  "allyNominalRelativeGrowth",
  "enemyNominalRelativeGrowth",
];

export function summarize(group) {
  const outcome = [
    "end_tick",
    "score",
    "depth",
    "nests",
    "kills",
    "accepted",
    "rejected",
    "tpSpent",
    "tpPurchases",
  ];
  const stats = group.map((r) =>
    Object.fromEntries(FLOW_COLUMNS.map((k) => [k, r.windows.reduce((n, w) => n + w.flow[k], 0)])),
  );
  const timeline = minutes.map((m) => {
    const present = group.map((r) => atMinute(r, m)).filter(Boolean);
    return {
      minute: m,
      n: present.length,
      stock: stockCols.map((k) => round(median(present.map((w) => w.end[k])))),
      flow: FLOW_COLUMNS.map((k) => round(median(present.map((w) => w.flow[k])))),
      rates: rateCols.map((k) => round(median(present.map((w) => w.rates[k])))),
      rate_n: rateCols.map((k) => present.filter((w) => w.rates[k] !== null).length),
    };
  });
  return {
    runs: group.length,
    wins: group.filter((r) => r.result.won).length,
    outcome_p50: Object.fromEntries(outcome.map((k) => [k, median(group.map((r) => r.result[k]))])),
    total_flow_p50: FLOW_COLUMNS.map((k) => round(median(stats.map((r) => r[k])))),
    timeline,
  };
}

export function pairDelta(a, b) {
  assert.deepEqual(
    a.map((r) => r.seed),
    b.map((r) => r.seed),
  );
  // Scores/ends include every run; stock deltas use only paired survivors.
  return {
    score_delta: median(a.map((r, i) => r.result.score - b[i].result.score)),
    end_tick_delta: median(a.map((r, i) => r.result.end_tick - b[i].result.end_tick)),
    timeline: minutes.map((minute) => {
      const pairs = a
        .map((r, i) => [atMinute(r, minute), atMinute(b[i], minute)])
        .filter(([x, y]) => x && y);
      return [
        minute,
        pairs.length,
        ...["allyNominal", "enemyHp", "guildHp", "tpSpentCenti"].map((k) =>
          round(median(pairs.map(([x, y]) => x.end[k] - y.end[k]))),
        ),
      ];
    }),
  };
}

async function main() {
  const output = process.argv[2];
  assert(
    output && process.argv.length === 3,
    "usage: node packages/batch/experiments/combat-flow.mjs .cache/502/record.json",
  );
  const inputPaths = [
    ...SIMULATION_INPUT_PATHS,
    ...[
      "combat-flow",
      "squad-matchups",
      "carry-comparison",
      "base-pressure",
      "measurement-source",
    ].map((x) => "packages/batch/experiments/" + x + ".mjs"),
  ];
  const provenance = measurementSource({ inputPaths, manifest: ".cache/502/source.txt" });
  const source = provenance.sourceObjects();
  const dir = resolve(".cache/502");
  mkdirSync(dir, { recursive: true });
  const tmp = mkdtempSync(join(dir, "overlay-"));
  try {
    const probe = await makeFlowProbe(tmp);
    const fixed = fixedReferences(probe.core);
    const rows = [];
    for (const prep of preparations())
      for (const mode of modes)
        for (const role of roles)
          for (const group of groups)
            for (const seed of [group, group + 1, group + 2]) {
              const r = observeRunFlow(
                probe.core,
                setupMode(prep.setup, mode),
                role,
                seed,
                true,
                seed === 1 && (role === "early" || role === "defense"),
              );
              for (const w of r.windows)
                assert.deepEqual(
                  [w.enemyHpResidual, w.enemyCountResidual, w.allyHpResidual, w.guildResidual],
                  [0, 0, 0, 0],
                  JSON.stringify({ prep: prep.id, mode, role, seed, tick: w.end.tick }),
                );
              rows.push({ prep: prep.id, mode, group, ...r });
            }
    const select = (prep, mode, role, group) =>
      rows.filter(
        (r) => r.prep === prep && r.mode === mode && r.role === role && r.group === group,
      );
    const summaries = [],
      pairs = [];
    for (const { id: prep } of preparations())
      for (const group of groups) {
        for (const mode of modes) {
          for (const role of roles)
            summaries.push({
              prep,
              mode,
              role,
              group,
              ...summarize(select(prep, mode, role, group)),
            });
          pairs.push({
            prep,
            group,
            mode,
            comparison: "early-minus-delayed",
            ...pairDelta(select(prep, mode, "early", group), select(prep, mode, "delayed", group)),
          });
        }
        for (const role of roles)
          pairs.push({
            prep,
            group,
            role,
            comparison: "front-minus-normal",
            ...pairDelta(
              select(prep, "front-renewal", role, group),
              select(prep, "normal", role, group),
            ),
          });
      }
    const record = {
      purpose:
        "Combat flow and reference capacity, not a total power index or acceptance threshold.",
      interpretation: {
        allyHp:
          "Live deployed HP; allyMaxHp includes downed deployed members, not undeployed preparations.",
        enemyHp:
          "All enemy entities including Hikui and escorts; spawnHP is already weight-scaled, apexDelta is the initial replacement correction.",
        nominal:
          "Attack / actual interval, not effective DPS; includes currently alive units even when not in range.",
        techniqueLethal:
          "Effective technique hit equals remaining target HP, including nests; not proof of overkill.",
        timeline:
          "Completed one-minute windows at listed minute; n excludes falls, rate_n excludes missing denominator. All runs included in endpoint totals.",
        fixed:
          "Stationary reference HP1200 and nominal attack160 per volley, not representative live exposure.",
      },
      source,
      rules: probe.core.RULES_VERSION,
      environment: { node: process.version },
      compiled: { raw: probe.raw, overlay: probe.overlay },
      setups: preparations(),
      modes,
      roles,
      groups,
      minutes,
      runs: rows.length,
      reproduction: {
        host: provenance.hostCommand,
        command: [
          "npm ci",
          "npx tsc -b packages/batch",
          "node packages/batch/experiments/combat-flow.mjs .cache/502/record.json",
        ],
      },
      fixed,
      columns: {
        stock: stockCols,
        flow: FLOW_COLUMNS,
        rates: rateCols,
        paired_timeline: [
          "minute",
          "common_surviving_n",
          "allyNominal_delta",
          "enemyHp_delta",
          "guildHp_delta",
          "tpSpentCenti_delta",
        ],
      },
      summaries,
      pairs,
      checks: {
        replayed: rows.length,
        batch_policy_equivalent: 8,
        all_residuals_zero: true,
        rows_sha256: sha(JSON.stringify(rows)),
      },
    };
    // No raw per-run timeline or replay input is kept in Git. The compact rows
    // below are grouped p50s/denominators; full rows are reproducible via hash.
    writeFileSync(output, JSON.stringify(record) + "\n");
    console.log(JSON.stringify({ runs: rows.length, hash: record.checks.rows_sha256, output }));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// Serialization only: absent windows have no data. Keep explicit n=0 and
// verify omitted arrays contain only missing/zero-availability sentinels.
// This can compact the already completed source measurement without reruns.
export function compactRecord(record) {
  return {
    ...record,
    summaries: record.summaries.map((s) => ({
      ...s,
      timeline: s.timeline.map((w) => {
        if (w.n !== 0) return w;
        assert([...w.stock, ...w.flow, ...w.rates].every((x) => x === null));
        assert(w.rate_n.every((x) => x === 0));
        return { minute: w.minute, n: 0 };
      }),
    })),
    pairs: record.pairs.map((p) => ({
      ...p,
      timeline: p.timeline.map((w) => {
        if (w[1] !== 0) return w;
        assert(w.slice(2).every((x) => x === null));
        return w.slice(0, 2);
      }),
    })),
  };
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === "--compact") {
    assert.equal(process.argv.length, 5, "--compact input-record output-record");
    const input = readFileSync(process.argv[3]);
    const record = compactRecord(JSON.parse(input));
    assert(!record.compaction, "expected original full grouped record");
    record.compaction = {
      omitted: "n=0 timelines contain no measurements, not numeric zero; present rows unchanged.",
      input_sha256: sha(input),
      script_sha256: sha(readFileSync(fileURLToPath(import.meta.url))),
      command:
        "node packages/batch/experiments/combat-flow.mjs --compact .cache/502/record.json .cache/502/compact.json",
    };
    writeFileSync(process.argv[4], JSON.stringify(record) + "\n");
  } else await main();
}
