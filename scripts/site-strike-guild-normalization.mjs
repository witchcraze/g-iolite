// #587 fixed one-factor diagnostic; reproduce #583 before considering the overlay.
// Run in a dedicated checkout: only the compiled core file is temporarily patched.
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { Session, resolveSetupPreset, replaySession } from "@g-iolite/session";
import { createRunBot } from "@g-iolite/bots";
import { botSeedStr } from "@g-iolite/batch";
import {
  EV_SITE_STRIKE,
  EV_REVIVE,
  EV_DOWN,
  Role,
  defaultContent,
  defaultSetup,
  newSim,
  EV_NEST_DESTROY,
  EV_ADV_HIT,
  EV_ADV_HIT_NEST,
  EV_ENEMY_HIT,
  EV_ULTIMATE_HEAL,
  RULES_VERSION,
  within,
} from "@g-iolite/core";

const sha = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
import { dirname } from "node:path";
import { fileURLToPath, URL } from "node:url";
import {
  measurementSource,
  SIMULATION_INPUT_PATHS,
} from "../packages/batch/experiments/measurement-source.mjs";
const previousPath = "packages/batch/records/measure-territory-site-strike.json";
const previous = JSON.parse(readFileSync(previousPath, "utf8"));
const old = JSON.parse(
  readFileSync("packages/batch/records/measure-territory-lamp-trial.json", "utf8"),
);
assert.equal(sha(previous.rows), previous.rowsSha256);
assert.equal(
  previous.rowsSha256,
  "d0fb14ca785cfe82d58ee2665113b1f59b14337061aeeebb0bdb2b453284451f",
);
assert.equal(RULES_VERSION, 36);
const fields = defaultContent().enemies;
const byteSha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const setup = resolveSetupPreset("territory_site_strike_trial");
assert.deepEqual(setup, {
  ...resolveSetupPreset("territory_lamp_trial"),
  territory_site_strike_trial: true,
});
const stats = (s) => {
  const r = s.result(),
    v = s.view();
  return {
    tick: v.tick,
    score: r.score,
    depth: r.depth,
    nests: r.nests_destroyed,
    apex: r.apex_kills,
    kills: r.kills,
    downs: r.record.downs,
    arrivals: r.record.arrivals,
    guildHP: v.guild_durability,
    apexLoss: v.guild_damage.apex_loss,
    intrusionLoss: v.guild_damage.intrusion_loss,
    loot: v.loot,
    killTPCenti: r.record.loot_kills_centi,
    spentTPCenti: r.record.loot_spent.reduce((a, b) => a + b.loot_centi, 0),
    commands: r.record.commands_accepted,
    rejected: r.record.rejected.length,
  };
};
function run(role, seed) {
  const s = new Session({ seed, setup, playMode: "debug" });
  const botSeed = botSeedStr(1, role),
    bot = createRunBot(role, setup, botSeed);
  bot.useTerrain?.(s.terrainView());
  const unitTicks = [0, 0, 0, 0],
    windows = [],
    strikes = [0, 0],
    effective = [0, 0],
    categoryWithLamp = [0, 0];
  // Added read-only attribution at the exact emitted-hit boundary, not pre-tick estimates.
  const counts = {
    ordinaryRaw: 0,
    ordinaryEffective: 0,
    ordinaryHits: 0,
    otherRaw: 0,
    otherEffective: 0,
    otherHits: 0,
    guildHitsWithLamp: 0,
    guildEffectiveWithLamp: 0,
    guildHitsWithoutLamp: 0,
    guildEffectiveWithoutLamp: 0,
    ordinaryDowns: 0,
    otherDowns: 0,
    naturalRevives: 0,
    paidRevives: 0,
    afterConquestZeroTicks: 0,
    zeroIntervals: 0,
    ordinaryNearGuildTicks: 0,
    ordinaryEnemyTicks: 0,
  };
  const sim = s.sim;
  const originalSink = sim.eventSink;
  assert.equal(typeof originalSink, "function");
  const attackSource = new Map();
  sim.setEventSink((tick, kind, v1, v2, v3) => {
    if (kind === EV_ENEMY_HIT) {
      const enemy = sim.enemies.find((e) => e.id === v1),
        i = sim.advs.findIndex((a) => a.id === v2);
      assert(enemy && i >= 0);
      const hp = sim.advs[i].hp,
        prior = sim.advDmg[i] - v3;
      assert(prior >= 0 && v3 >= 0);
      const actual = Math.min(v3, Math.max(0, hp - prior));
      const ordinary = enemy.tier === 0 && fields[enemy.kind].role === Role.Normal;
      const key = ordinary ? "ordinary" : "other";
      counts[key + "Raw"] += v3;
      counts[key + "Effective"] += actual;
      counts[key + "Hits"]++;
      if (actual > 0 && hp > prior && hp <= prior + v3) attackSource.set(v2, key);
    } else if (kind === EV_DOWN) {
      const key = attackSource.get(v1);
      // No ordinary attack attribution if a down was caused elsewhere.
      counts[key === "ordinary" ? "ordinaryDowns" : "otherDowns"]++;
      attackSource.delete(v1);
    } else if (kind === EV_REVIVE) {
      counts[v2 === 1 ? "paidRevives" : "naturalRevives"]++;
    }
    originalSink(tick, kind, v1, v2, v3);
  });
  const addedWindows = [];
  let firstExtinction = null,
    firstAllZero = null,
    zeroStart = false;
  const relative = { firstExtinction: [], firstAllZero: [] };
  const traceSnapshot = () => {
    const v = s.view(),
      r = s.result();
    return {
      tick: v.tick,
      score: r.score,
      depth: r.depth,
      nests: r.nests_destroyed,
      apex: r.apex_kills,
      downs: r.record.downs,
      arrivals: r.record.arrivals,
      guildHP: v.guild_durability,
      apexLoss: v.guild_damage.apex_loss,
      intrusionLoss: v.guild_damage.intrusion_loss,
      loot: v.loot,
      spentTPCenti: r.record.loot_spent.reduce((a, b) => a + b.loot_centi, 0),
      unitTicks: [...unitTicks],
      livingAllyTicks: totalAllyTicks,
      outsideGuild1600Ticks: farAllyTicks,
      ...counts,
    };
  };
  const rawHit = [0, 0, 0],
    rawCount = [0, 0, 0];
  let heal = 0,
    maxNoConquestAfterFirst = 0,
    lastConquest = 0,
    postFirst = false,
    zeroLampTicks = 0,
    farAllyTicks = 0,
    totalAllyTicks = 0,
    ticksWithPressure = 0,
    lastPressureHPChange = 0,
    maxNoHPChangeDuringPressure = 0,
    priorGuild = s.view().guild_durability;
  const snapshot = () => ({
    ...stats(s),
    unitTicks: [...unitTicks],
    rawHit: [...rawHit],
    rawCount: [...rawCount],
    site: { ...s.view().site_strikes },
    activeLamps: s.view().territory_lamps.filter((l) => l.hp > 0 && l.radius > 0).length,
    livingAllyTicks: totalAllyTicks,
    outsideGuild1600Ticks: farAllyTicks,
    zeroLampTicks,
    heal,
    ticksWithPressure,
    maxNoConquestAfterFirst,
    maxNoHPChangeDuringPressure,
  });
  while (!s.over()) {
    const v = s.view();
    if ([600, 1800, 3000].includes(v.tick)) {
      windows.push(snapshot());
      addedWindows.push(traceSnapshot());
    }
    attackSource.clear();
    for (const e of v.enemies) {
      if (fields.some((f) => f.name === e.kind && f.role === Role.Normal)) {
        counts.ordinaryEnemyTicks++;
        if (within(v.guild, e.pos, 1600)) counts.ordinaryNearGuildTicks++;
      }
    }
    const lamps = new Map(v.territory_lamps.map((l) => [l.id, { ...l }]));
    const active = () => [...lamps.values()].some((l) => l.hp > 0 && l.radius > 0);
    if (!active()) {
      zeroLampTicks++;
      if (postFirst) {
        counts.afterConquestZeroTicks++;
        if (!zeroStart) {
          counts.zeroIntervals++;
          zeroStart = true;
        }
      }
    } else zeroStart = false;
    if (postFirst)
      maxNoConquestAfterFirst = Math.max(maxNoConquestAfterFirst, v.tick - lastConquest);
    if (v.apexes.some((a) => a.present)) {
      ticksWithPressure++;
      if (priorGuild !== v.guild_durability) lastPressureHPChange = v.tick;
      maxNoHPChangeDuringPressure = Math.max(
        maxNoHPChangeDuringPressure,
        v.tick - lastPressureHPChange,
      );
    } else lastPressureHPChange = v.tick;
    priorGuild = v.guild_durability;
    for (const a of v.adventurers) {
      if (a.downed) continue;
      let n = 0;
      for (const l of lamps.values()) if (l.radius > 0 && within(l.pos, a.pos, l.radius)) n++;
      unitTicks[Math.min(3, n)]++;
      assert.equal(a.territory_power_halves, Math.min(3, n) + 2);
      totalAllyTicks++;
      if (!within(v.guild, a.pos, 1600)) farAllyTicks++;
    }
    for (const c of bot.act(v)) assert(s.enqueue(c, "agent").queued);
    const result = s.stepOnce();
    for (const e of result.events) {
      if (e.kind === EV_NEST_DESTROY) {
        const n = v.nests.find((n) => n.id === e.v1);
        assert(n);
        lamps.set(e.v1, { id: e.v1, pos: n.pos, hp: 400, max_hp: 400, radius: 0 });
        postFirst = true;
        lastConquest = e.tick;
      } else if (e.kind === EV_SITE_STRIKE) {
        const i = e.v2 === 0 ? 0 : 1;
        if (active()) categoryWithLamp[i]++;
        if (i === 0) {
          if (active()) {
            counts.guildHitsWithLamp++;
            counts.guildEffectiveWithLamp += e.v3;
          } else {
            counts.guildHitsWithoutLamp++;
            counts.guildEffectiveWithoutLamp += e.v3;
          }
        }
        strikes[i]++;
        effective[i] += e.v3;
        if (i === 1) {
          const l = lamps.get(e.v2);
          assert(l && l.hp > 0 && l.radius > 0);
          assert(e.v3 > 0 && e.v3 <= l.hp);
          l.hp -= e.v3;
          l.radius = l.hp * 4;
          if (l.hp === 0 && firstExtinction === null) firstExtinction = result.view.tick;
          // After all active lamps have vanished; a same-tick newly created lamp
          // is not active until next tick and does not invalidate this event boundary.
          if (l.hp === 0 && !active() && firstAllZero === null) firstAllZero = result.view.tick;
        }
      } else if (e.kind === EV_ADV_HIT || e.kind === EV_ADV_HIT_NEST || e.kind === EV_ENEMY_HIT) {
        const i = e.kind === EV_ADV_HIT ? 0 : e.kind === EV_ADV_HIT_NEST ? 1 : 2;
        rawHit[i] += e.v3;
        rawCount[i]++;
      } else if (e.kind === EV_ULTIMATE_HEAL) heal += e.v3;
    }
    for (const l of result.view.territory_lamps) {
      assert.equal(l.hp, lamps.get(l.id)?.hp);
      assert(l.radius === l.hp * 4 || (l.radius === 0 && result.view.tick === v.tick));
    }
    assert.equal(result.view.guild_damage.apex_pressure_per_second, 0);
    const tick = result.view.tick;
    for (const [label, anchor] of [
      ["firstExtinction", firstExtinction],
      ["firstAllZero", firstAllZero],
    ]) {
      if (anchor !== null && tick >= anchor && tick - anchor <= 600) {
        const series = relative[label];
        // A terminal tick can retain the pre-step tick; keep the post-step snapshot.
        const point = { elapsed: tick - anchor, ...traceSnapshot() };
        if (series.at(-1)?.elapsed === point.elapsed) series[series.length - 1] = point;
        else series.push(point);
      }
    }
  }
  const replay = s.replay(),
    result = s.result();
  assert.deepEqual(replaySession(replay).result, result);
  const v = s.view();
  assert.equal(v.site_strikes.guild_hits, strikes[0]);
  assert.equal(v.site_strikes.lamp_hits, strikes[1]);
  assert.equal(v.site_strikes.lamp_loss, effective[1]);
  assert.equal(v.guild_damage.apex_loss, effective[0]);
  assert.equal(v.site_strikes.extinguished, v.territory_lamps.filter((l) => l.hp === 0).length);
  const row = {
    role,
    seed,
    botSeed,
    won: result.won,
    ...snapshot(),
    strikes,
    effective,
    categoryWithLamp,
    endHash: result.hash,
    inputSha: sha(replay.commands),
    windows,
    lampsAtEnd: v.territory_lamps.map((l) => [l.id, l.hp, l.radius]),
  };
  assert.equal(counts.guildHitsWithLamp + counts.guildHitsWithoutLamp, strikes[0]);
  assert.equal(counts.guildEffectiveWithLamp + counts.guildEffectiveWithoutLamp, effective[0]);
  assert.equal(counts.ordinaryDowns + counts.otherDowns, row.downs);
  return {
    row,
    added: { absolute: addedWindows, end: traceSnapshot(), firstExtinction, firstAllZero },
    relative,
  };
}

const compiledPath = fileURLToPath(new URL("../packages/core/dist/sim.js", import.meta.url));
const baselineNeedle = "const effective = Math.min(this.guildHP, damage);";
const candidateNeedle = "const effective = Math.min(this.guildHP, damage / 4);";
const script = fileURLToPath(import.meta.url);
function fixed(normalized) {
  const base = {
    ...defaultSetup(),
    territory_lamp_trial: true,
    territory_site_strike_trial: true,
    no_boss: true,
    tuning: {
      terrain_land_count: 0,
      spawn_per_window: 0,
      apex_drain_per_second: 4,
      apex_overflow: 3,
    },
  };
  const fixture = (seed = 101) => {
    const hits = [];
    const sim = newSim({ seed, setup: base }, (...ev) => {
      if (ev[1] === EV_SITE_STRIKE) hits.push(ev);
    });
    const g = sim.view().guild;
    const add = () => {
      const k = fields.findIndex((f) => f.name === "fortress");
      assert(k >= 0);
      const e = sim.enemies[sim.addEnemy(k, 0, { x: g.x + 5000, y: g.y + 100 })];
      assert(e);
      e.tier = 1;
      e.apexRec = sim.rec.apexes.length;
      sim.rec.apexes.push({
        tier: 1,
        kind: "fortress",
        forecast_tick: 0,
        appear_tick: 0,
        kill_tick: -1,
      });
      sim.apexStanding++;
      return e;
    };
    return { sim, g, add, hits };
  };
  const f = fixture(1),
    one = f.add();
  one.cooldown = 100;
  const hp = f.sim.view().guild_durability;
  for (let i = 0; i < 10; i++) f.sim.step();
  assert.equal(f.sim.view().guild_durability, hp);
  f.sim.step();
  assert.deepEqual(f.hits, [[10, EV_SITE_STRIKE, one.id, 0, normalized ? 4 : 16]]);
  assert.equal(f.sim.view().guild_durability, hp - (normalized ? 4 : 16));
  assert.equal(one.cooldown, 89);
  assert.equal(f.sim.view().guild_damage.apex_pressure_per_second, 0);
  const q = fixture(),
    enemies = [q.add(), q.add(), q.add()];
  q.sim.territoryLamps.push({ id: 15, pos: q.g, hp: 1, maxHP: 400, activeAt: 0 });
  q.sim.tickNum = 10;
  const before = q.sim.guildHP;
  q.sim.siteStrike();
  assert.deepEqual(
    q.hits.map((e) => e[2]),
    enemies.map((e) => e.id),
  );
  assert.equal(q.hits.filter((e) => e[3] === 15).length, 1);
  assert.equal(q.hits.find((e) => e[3] === 15)[4], 1);
  assert.equal(q.sim.guildHP, before - 2 * (normalized ? 12 : 48));
  assert.equal(q.sim.territoryLamps[0].hp, 0);
  const l = fixture(),
    lEnemy = l.add();
  l.sim.territoryLamps.push({ id: 9, pos: l.g, hp: 400, maxHP: 400, activeAt: 0 });
  l.sim.tickNum = 10;
  l.sim.siteStrike();
  assert.deepEqual(l.hits, [[10, EV_SITE_STRIKE, lEnemy.id, 9, 16]]);
  assert.equal(l.sim.territoryLamps[0].hp, 384);
  const c = fixture(1);
  c.add();
  c.sim.guildHP = 3;
  c.sim.tickNum = 10;
  c.sim.siteStrike();
  assert.equal(c.sim.guildHP, 0);
  assert.equal(c.hits[0][4], 3);
  return { single: f.hits, overflow: q.hits, lamp: l.hits, clamp: c.hits };
}
function worker(normalized) {
  const rows = [];
  const boundaries = fixed(normalized);
  for (const role of old.roles) for (const seed of old.seeds) rows.push(run(role, seed));
  console.log(JSON.stringify({ rows, boundaries }));
}
if (process.argv[2] === "--worker") {
  assert(["control", "normalized"].includes(process.argv[3]));
  worker(process.argv[3] === "normalized");
} else {
  const out = process.argv[2];
  assert(out?.startsWith(".cache/587/") && !out.split("/").includes(".."));
  const source = measurementSource({
    inputPaths: [
      ...SIMULATION_INPUT_PATHS,
      "packages/session/src",
      "packages/session/package.json",
      "packages/session/tsconfig.json",
      "packages/batch/experiments/measurement-source.mjs",
      previousPath,
      "packages/batch/records/measure-territory-lamp-trial.json",
      "scripts/site-strike-guild-normalization.mjs",
    ],
    manifest: ".cache/587/source-objects.txt",
  }).sourceObjects();
  assert.equal(
    fileURLToPath(import.meta.resolve("@g-iolite/core")),
    fileURLToPath(new URL("../packages/core/dist/index.js", import.meta.url)),
  );
  const original = readFileSync(compiledPath, "utf8");
  const start = original.indexOf("    siteStrike() {"),
    end = original.indexOf("    apexPressure() {", start);
  assert(start >= 0 && end > start);
  const section = original.slice(start, end);
  assert.equal(section.split(baselineNeedle).length, 2);
  assert(!section.includes(candidateNeedle));
  const patched =
    original.slice(0, start) +
    section.replace(baselineNeedle, candidateNeedle) +
    original.slice(end);
  const execute = (arm) =>
    JSON.parse(
      execFileSync(process.execPath, [script, "--worker", arm], {
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
      }),
    );
  const control = execute("control");
  assert.deepEqual(
    control.rows.map((x) => x.row),
    previous.rows,
    "#583 complete rows must reproduce first",
  );
  let normalized;
  try {
    writeFileSync(compiledPath, patched);
    assert.equal(readFileSync(compiledPath, "utf8"), patched);
    normalized = execute("normalized");
  } finally {
    writeFileSync(compiledPath, original);
    assert.equal(readFileSync(compiledPath, "utf8"), original);
  }
  const delta = (from, to) =>
    Object.fromEntries(
      Object.keys(to)
        .filter((key) => key !== "tick" && key !== "elapsed")
        .map((key) => [
          key,
          Array.isArray(to[key]) ? to[key].map((v, i) => v - from[key][i]) : to[key] - from[key],
        ]),
    );
  const compact = control.rows.map((a, i) => {
    const b = normalized.rows[i];
    assert.equal(a.row.seed, b.row.seed);
    assert.equal(a.row.role, b.row.role);
    const relative = {};
    for (const label of ["firstExtinction", "firstAllZero"]) {
      const x = a.relative[label],
        y = b.relative[label];
      if (!x.length || !y.length) {
        relative[label] = null;
        continue;
      }
      const common = Math.min(x.at(-1).elapsed, y.at(-1).elapsed);
      const ax = x.find((v) => v.elapsed === common),
        by = y.find((v) => v.elapsed === common);
      assert(ax && by);
      relative[label] = { elapsed: common, control: delta(x[0], ax), normalized: delta(y[0], by) };
    }
    return {
      control: { oldFields: a.row, added: a.added },
      normalized: { oldFields: b.row, added: b.added },
      relative,
    };
  });
  const record = {
    purpose: "isolated guild-only hit normalization; no adopted values",
    rules_version: RULES_VERSION,
    node: process.version,
    source,
    previousPath,
    previousRowsSha: previous.rowsSha256,
    controlRowsExact: 4,
    replayExact: 8,
    overlay: {
      path: "packages/core/dist/sim.js",
      before: baselineNeedle,
      after: candidateNeedle,
      originalSha: byteSha(original),
      patchedSha: byteSha(patched),
      restoredSha: byteSha(readFileSync(compiledPath, "utf8")),
    },
    reproduction: [
      "dedicated checkout of source.commit with npm ci and npx tsc -b packages/session packages/batch",
      "mkdir -p .cache/587 && node scripts/site-strike-guild-normalization.mjs .cache/587/record.json",
    ],
    notes: [
      "No product change or new flag; both own replays use the arm-specific compiled core in separate process; old control exact. Attack observer sees raw after defenses and per-target prior damage, clamps overkill before simultaneous applied HP reduction; classification is ordinary tier0 Role.Normal vs others. This is effective HP applied before subsequent heal, not net HP. Relative windows start from post-event view and compare common elapsed duration through 600ticks; first all-zero is first event with active set exhausted, not later final-extinction necessarily. No-value-search, human play and formal adoption pending.",
    ],
    fixed: { control: control.boundaries, normalized: normalized.boundaries },
    rows: compact,
    rowsSha256: sha(compact),
  };
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(record) + "\n");
  for (const r of compact)
    console.log(
      JSON.stringify({
        role: r.control.oldFields.role,
        seed: r.control.oldFields.seed,
        control: r.control.added.end,
        normalized: r.normalized.added.end,
        relative: r.relative,
      }),
    );
  console.log("ROWS SHA", record.rowsSha256);
}
