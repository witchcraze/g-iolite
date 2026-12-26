// #592: fixed isolated composition comparison, not a product setup or balance adoption.
// Dedicated clean build only; never install this temporary validation overlay in the game.
import assert from "node:assert/strict";
import process from "node:process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath, URL } from "node:url";
import { Session, resolveSetupPreset, replaySession } from "@g-iolite/session";
import { createRunBot } from "@g-iolite/bots";
import { botSeedStr } from "@g-iolite/batch";
import {
  EV_SPAWN,
  EV_ADV_HIT_NEST,
  EV_ENEMY_HIT,
  EV_DOWN,
  EV_REVIVE,
  EV_NEST_DESTROY,
  EV_SITE_STRIKE,
  Role,
  defaultContent,
  defaultSetup,
  newSim,
  validateSetup,
  RULES_VERSION,
  within,
} from "@g-iolite/core";
import { runTerritorySiteTrial } from "./territory-site-strike-trial.mjs";
import {
  measurementSource,
  SIMULATION_INPUT_PATHS,
  SESSION_PRESET_INPUT_PATHS,
} from "../packages/batch/experiments/measurement-source.mjs";

const fixedPath = "scripts/normalized-nest-composition.mjs";
const recordPath = "packages/batch/records/measure-site-strike-guild-normalized-trial.json";
const old = JSON.parse(readFileSync(recordPath, "utf8"));
const bytesSha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const sha = (x) => bytesSha(JSON.stringify(x));
assert.equal(sha(old.rows), old.rowsSha256);
assert.equal(RULES_VERSION, 37);
const base = resolveSetupPreset("territory_site_strike_guild_normalized");
const control = { ...base, tuning: { ...base.tuning, strong_max_percent: 0 } };
const candidate = { ...control, nest_composition: true };
const roles = ["hold_roads", "skilled_human"],
  seeds = [1, 101];
const profileNames = ["legacy", "group", "strong", "fast"];
const kindNames = ["normal", "strong", "fast"];
const { enemies: fields, jobs } = defaultContent();
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const zeroKinds = () => Object.fromEntries(kindNames.map((k) => [k, 0]));
const validationError = "core: setup: territory_lamp_trial is a separate playtest";
const combinations = [
  { ...candidate, territory_site_strike_guild_normalized: undefined },
  {
    ...candidate,
    territory_site_strike_trial: undefined,
    territory_site_strike_guild_normalized: undefined,
  },
  { ...candidate, guild_attack_trial: true },
  { ...candidate, nest_reward_trial: true },
  { ...candidate, front_renewal_trial: true, guild_attack_trial: true },
  { ...candidate, cancelled_wave_payout_trial: true },
  { ...candidate, ability_tp_trial: true },
  {
    ...candidate,
    enemy_kinds: ["normal", "strong", "fast", "ranged"],
    ranged_standoff_trial: "standoff",
  },
];
function validation(patched) {
  assert.deepEqual(validateSetup(base), []);
  assert.deepEqual(validateSetup(control), []);
  assert.deepEqual(validateSetup(defaultSetup()), []);
  if (patched) assert.deepEqual(validateSetup(candidate), []);
  else assert(validateSetup(candidate).includes(validationError));
  for (const x of combinations) assert(validateSetup(x).includes(validationError));
  // Same normal core setup, seed, 100 empty ticks; an exact fixture, not a balance run.
  const n = newSim({ seed: 1, setup: defaultSetup() });
  for (let i = 0; i < 100; i++) n.step([]);
  return n.result().hash;
}
function gate() {
  const rows = [];
  for (const prior of old.rows.map((x) => x.candidate)) {
    const row = runTerritorySiteTrial(base, prior.role, prior.seed);
    assert.equal(row.endHash, prior.endHash);
    assert.equal(row.inputSha, prior.inputSha);
    const { endHash, ...rest } = row;
    void endHash;
    assert.equal(sha(rest), prior.oldFieldsExcludingEndHashSha256);
    rows.push({
      role: row.role,
      seed: row.seed,
      endHash: row.endHash,
      inputSha: row.inputSha,
      oldFieldsSha256: sha(rest),
    });
  }
  assert.equal(rows.length, 4);
  return rows;
}

function measure(setup, role, seed) {
  const s = new Session({ seed, setup, playMode: "debug" });
  const botSeed = botSeedStr(1, role),
    bot = createRunBot(role, setup, botSeed);
  bot.useTerrain?.(s.terrainView());
  const sim = s.sim,
    originalSink = sim.eventSink;
  assert.equal(typeof originalSink, "function");
  const newEmitted = () =>
    Object.fromEntries(
      kindNames.map((k) => [
        k,
        { heads: 0, baseHP: 0, baseAttack: 0, spawnHP: 0, spawnAttack: 0, weight: 0 },
      ]),
    );
  const newDue = () => ({ heads: 0, knownWeightSum: 0, swarmHeads: 0, kindCounts: zeroKinds() });
  const emitted = newEmitted(),
    emittedByNest = {},
    emittedByProfile = Object.fromEntries(profileNames.map((k) => [k, newEmitted()]));
  const emittedEscorts = newEmitted(),
    emittedOther = newEmitted(),
    spawnedThisStep = [];
  const due = Object.fromEntries(profileNames.map((k) => [k, newDue()])),
    dueByNest = {};
  const accumulate = (target, spawn) => {
    for (const key of Object.keys(spawn)) target[key] += spawn[key];
  };
  const addDue = (target, m) => {
    target.heads += m.count;
    if (m.swarm) target.swarmHeads += m.count;
    target.knownWeightSum += m.count * (m.weight ?? 0);
    if (setup.nest_composition) {
      assert(m.kind_counts && m.weight !== undefined);
      assert.equal(sum(Object.values(m.kind_counts)), m.count);
      for (const k of kindNames) target.kindCounts[k] += m.kind_counts[k];
    }
  };
  const pressure = {
    ordinaryRaw: 0,
    ordinaryEffective: 0,
    ordinaryHits: 0,
    otherEffective: 0,
    ordinaryDowns: 0,
    otherDowns: 0,
    naturalRevives: 0,
    paidRevives: 0,
    ordinaryEnemyTicks: 0,
    ordinaryNearGuildTicks: 0,
    farAllyTicks: 0,
    zeroAfterConquestTicks: 0,
  };
  const attackSource = new Map(),
    profiles = new Map(),
    orders = {},
    attacks = {};
  let maxPhase = 0,
    firstExtinction = null,
    firstAllZero = null,
    conquered = false;
  const lampUnitTicks = [0, 0, 0, 0],
    abs = [],
    relative = { firstExtinction: [], firstAllZero: [] };
  const add = (obj, key, amount = 1) => {
    obj[key] = (obj[key] ?? 0) + amount;
  };
  sim.setEventSink((tick, kind, v1, v2, v3) => {
    if (kind === EV_SPAWN) {
      const field = fields[v2 >> 8];
      if (field?.role === Role.Normal && emitted[field.name]) {
        const e = sim.enemies.find((e) => e.id === v1);
        assert(e && e.nest === 0 && e.owner === 0);
        // Store the object reference and immutable spawn values before any combat.
        // addEnemy emits before the caller assigns nest/owner. Array removal
        // does not invalidate the object, including same-step deaths.
        const values = {
          heads: 1,
          baseHP: field.hp,
          baseAttack: field.attack,
          spawnHP: e.maxHP,
          spawnAttack: e.attack,
          weight: e.weight,
        };
        accumulate(emitted[field.name], values);
        spawnedThisStep.push({ enemy: e, kind: field.name, values });
      }
    } else if (kind === EV_ADV_HIT_NEST) {
      const a = sim.advs.find((a) => a.id === v1),
        nest = profiles.get(v2);
      // Use actual hit source/target; no estimated combat efficiency.
      assert(a && nest);
      const key = jobs[a.job].name + "|" + nest.profile;
      const cell = attacks[key] ?? (attacks[key] = { hits: 0, raw: 0 });
      cell.hits++;
      cell.raw += v3;
    } else if (kind === EV_ENEMY_HIT) {
      const e = sim.enemies.find((e) => e.id === v1),
        i = sim.advs.findIndex((a) => a.id === v2);
      assert(e && i >= 0);
      const hp = sim.advs[i].hp,
        prior = sim.advDmg[i] - v3;
      assert(prior >= 0 && v3 >= 0);
      const effective = Math.min(v3, Math.max(0, hp - prior));
      const ordinary = e.tier === 0 && fields[e.kind].role === Role.Normal;
      if (ordinary) {
        pressure.ordinaryRaw += v3;
        pressure.ordinaryEffective += effective;
        pressure.ordinaryHits++;
      } else pressure.otherEffective += effective;
      if (effective > 0 && hp > prior && hp <= prior + v3) attackSource.set(v2, ordinary);
    } else if (kind === EV_DOWN) {
      pressure[attackSource.get(v1) === true ? "ordinaryDowns" : "otherDowns"]++;
      attackSource.delete(v1);
    } else if (kind === EV_REVIVE) pressure[v2 === 1 ? "paidRevives" : "naturalRevives"]++;
    originalSink(tick, kind, v1, v2, v3);
  });
  const snap = () => {
    const v = s.view(),
      r = s.result();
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
      timeTPCenti: r.record.loot_time_centi,
      spentTPCenti: sum(r.record.loot_spent.map((x) => x.loot_centi)),
      activeLamps: v.territory_lamps.filter((l) => l.hp > 0 && l.radius > 0).length,
      site: { ...v.site_strikes },
      lampUnitTicks: [...lampUnitTicks],
      ...pressure,
      emittedHeads: Object.fromEntries(kindNames.map((k) => [k, emitted[k].heads])),
    };
  };
  while (!s.over()) {
    const v = s.view();
    if ([600, 1800, 3000].includes(v.tick)) abs.push(snap());
    attackSource.clear();
    for (const n of v.nests) {
      const p = n.composition?.profile ?? "legacy";
      assert(profileNames.includes(p));
      const old = profiles.get(n.id);
      if (old) assert.equal(old.profile, p);
      else profiles.set(n.id, { id: n.id, profile: p, firstSeen: v.tick, pos: { ...n.pos } });
      maxPhase = Math.max(maxPhase, n.composition?.phase ?? 0);
    }
    // Marker due as of pre-step view, not proof of emission: a same-tick
    // destruction can cancel one. Actual spawned heads above use EV_SPAWN.
    for (const m of v.markers)
      if (m.tick === v.tick) {
        const profile = profiles.get(m.nest).profile;
        addDue(due[profile], m);
        addDue(dueByNest[m.nest] ?? (dueByNest[m.nest] = newDue()), m);
      }
    for (const e of v.enemies)
      if (kindNames.includes(e.kind)) {
        pressure.ordinaryEnemyTicks++;
        if (within(v.guild, e.pos, 1600)) pressure.ordinaryNearGuildTicks++;
      }
    const lamp = new Map(v.territory_lamps.map((l) => [l.id, { ...l }]));
    const isActive = () => [...lamp.values()].some((l) => l.radius > 0 && l.hp > 0);
    if (conquered && !isActive()) pressure.zeroAfterConquestTicks++;
    for (const a of v.adventurers)
      if (!a.downed) {
        let n = 0;
        for (const l of lamp.values()) if (l.radius > 0 && within(l.pos, a.pos, l.radius)) n++;
        lampUnitTicks[Math.min(3, n)]++;
        assert.equal(a.territory_power_halves, Math.min(3, n) + 2);
        if (!within(v.guild, a.pos, 1600)) pressure.farAllyTicks++;
      }
    for (const c of bot.act(v)) {
      if (c.type === "move") {
        // Only exact command point == current nest center is identified.
        // Other moves, including offsets/defense, are deliberately unmatched.
        const n = v.nests.find((n) => n.pos.x === c.point.x && n.pos.y === c.point.y);
        const jobs = v.adventurers
          .filter((a) => a.squad === c.squad && !a.downed)
          .map((a) => a.job)
          .sort();
        add(orders, (n ? profiles.get(n.id).profile : "unmatched") + "|" + jobs.join("+"));
      }
      assert(s.enqueue(c, "agent").queued);
    }
    const step = s.stepOnce();
    // Resolve the actual emitting origin after addEnemy's caller assigned
    // nest or escort owner. This remains read-only even for dead objects.
    for (const { enemy, kind, values } of spawnedThisStep) {
      assert(!(enemy.nest !== 0 && enemy.owner !== 0));
      if (enemy.nest !== 0) {
        const origin = profiles.get(enemy.nest);
        assert(origin, "ordinary spawn must have a known origin nest");
        const cell = emittedByNest[enemy.nest] ?? (emittedByNest[enemy.nest] = newEmitted());
        accumulate(cell[kind], values);
        accumulate(emittedByProfile[origin.profile][kind], values);
      } else {
        accumulate((enemy.owner !== 0 ? emittedEscorts : emittedOther)[kind], values);
      }
    }
    spawnedThisStep.length = 0;

    for (const e of step.events) {
      if (e.kind === EV_NEST_DESTROY) {
        const n = profiles.get(e.v1);
        assert(n);
        n.destroyedAt = e.tick;
        conquered = true;
        lamp.set(e.v1, { hp: 400, radius: 0 });
      } else if (e.kind === EV_SITE_STRIKE && e.v2 !== 0) {
        const l = lamp.get(e.v2);
        assert(l && l.hp >= e.v3 && l.radius > 0);
        l.hp -= e.v3;
        l.radius = l.hp * 4;
        if (l.hp === 0 && firstExtinction === null) firstExtinction = step.view.tick;
        if (l.hp === 0 && !isActive() && firstAllZero === null) firstAllZero = step.view.tick;
      }
    }
    for (const l of step.view.territory_lamps) assert.equal(l.hp, lamp.get(l.id)?.hp);
    assert.equal(step.view.guild_damage.apex_pressure_per_second, 0);
    for (const [label, anchor] of [
      ["firstExtinction", firstExtinction],
      ["firstAllZero", firstAllZero],
    ]) {
      if (anchor !== null && [0, 300, 600].includes(step.view.tick - anchor)) {
        const arr = relative[label],
          point = { elapsed: step.view.tick - anchor, ...snap() };
        if (arr.at(-1)?.elapsed === point.elapsed) arr[arr.length - 1] = point;
        else arr.push(point);
      }
    }
  }
  const replay = s.replay(),
    r = s.result(),
    v = s.view(),
    rec = r.record;
  assert.deepEqual(replaySession(replay).result, r);
  assert(rec.nests_destroyed.every((n) => n.escalation !== "strong"));
  assert.equal(pressure.ordinaryDowns + pressure.otherDowns, rec.downs);
  assert.equal(
    r.loot,
    Math.trunc(
      (rec.loot_start_centi +
        rec.loot_time_centi +
        rec.loot_kills_centi -
        sum(rec.loot_spent.map((x) => x.loot_centi))) /
        100,
    ),
  );
  for (const k of kindNames)
    for (const key of Object.keys(emitted[k])) {
      const nestTotal = sum(Object.values(emittedByNest).map((c) => c[k][key]));
      assert.equal(nestTotal + emittedEscorts[k][key] + emittedOther[k][key], emitted[k][key]);
      assert.equal(sum(Object.values(emittedByProfile).map((c) => c[k][key])), nestTotal);
      for (const profile of profileNames)
        assert.equal(
          sum(
            Object.entries(emittedByNest)
              .filter(([id]) => profiles.get(Number(id)).profile === profile)
              .map(([, c]) => c[k][key]),
          ),
          emittedByProfile[profile][k][key],
        );
      if (key === "heads")
        assert.equal(
          sum(Object.values(dueByNest).map((c) => c.kindCounts[k])),
          sum(Object.values(due).map((c) => c.kindCounts[k])),
        );
    }
  for (const key of ["heads", "knownWeightSum", "swarmHeads"])
    assert.equal(
      sum(Object.values(dueByNest).map((c) => c[key])),
      sum(Object.values(due).map((c) => c[key])),
    );
  return {
    role,
    seed,
    botSeed,
    flags: setup.nest_composition === true,
    won: r.won,
    endHash: r.hash,
    inputSha: sha(replay.commands),
    end: snap(),
    absolute: abs,
    relative,
    firstExtinction,
    firstAllZero,
    maxPhase,
    profiles: [...profiles.values()],
    due,
    dueByNest,
    emitted,
    emittedByNest,
    emittedByProfile,
    emittedEscorts,
    emittedOther,
    orders,
    attacks,
    nestCredits: rec.nests_destroyed,
    spawnDecided: rec.spawn_decided,
    spawnCapped: rec.spawn_capped ?? 0,
    spawnWindowsWithoutNest: rec.spawn_windows_without_nest,
    commands: rec.commands_accepted,
    rejected: rec.rejected.length,
    lootSpent: rec.loot_spent,
    lampsAtEnd: v.territory_lamps.map((l) => [l.id, l.hp, l.radius]),
  };
}

const compiled = fileURLToPath(new URL("../packages/core/dist/setup.js", import.meta.url));
const needle =
  /if \(st\.territory_lamp_trial === true\s*&&\s*\(st\.nest_composition === true\s*\|\|/g;
const repl = (match) =>
  match.replace(
    "st.nest_composition === true",
    "(st.nest_composition === true && !(st.territory_site_strike_trial === true && st.territory_site_strike_guild_normalized === true))",
  );
if (process.argv[2] === "--worker") {
  const arm = process.argv[3];
  assert(["unpatched", "patched-gate", "patched-measure"].includes(arm));
  const patched = arm !== "unpatched";
  const fixture = validation(patched),
    rows = arm === "patched-measure" ? [] : gate();
  const measured = [];
  if (arm === "patched-measure")
    for (const role of roles)
      for (const seed of seeds)
        for (const setup of [control, candidate]) measured.push(measure(setup, role, seed));
  writeFileSync(process.argv[4], JSON.stringify({ fixture, rows, measured }) + "\n");
} else {
  assert.equal(process.argv.length, 3);
  const cache = ".cache/592";
  mkdirSync(cache, { recursive: true });
  const provenance = measurementSource({
    inputPaths: [
      ...SIMULATION_INPUT_PATHS,
      ...SESSION_PRESET_INPUT_PATHS,
      "packages/session/src",
      fixedPath,
      "scripts/territory-site-strike-trial.mjs",
      recordPath,
      "packages/batch/experiments/measurement-source.mjs",
    ],
    manifest: cache + "/source-objects.txt",
  });
  const source = provenance.sourceObjects();
  const original = readFileSync(compiled),
    text = original.toString("utf8");
  assert.equal([...text.matchAll(needle)].length, 1);
  const patched = text.replace(needle, repl);
  assert.notEqual(text, patched);
  const worker = (arm) => {
    const path = cache + "/" + arm + ".json";
    execFileSync(process.execPath, [fixedPath, "--worker", arm, path], { stdio: "inherit" });
    return JSON.parse(readFileSync(path, "utf8"));
  };
  const a = worker("unpatched");
  let b, c;
  try {
    writeFileSync(compiled, patched);
    b = worker("patched-gate");
    assert.equal(a.fixture, b.fixture);
    assert.deepEqual(a.rows, b.rows);
    assert.equal(b.measured.length, 0);
    c = worker("patched-measure");
  } finally {
    writeFileSync(compiled, original);
    assert.equal(bytesSha(readFileSync(compiled)), bytesSha(original));
  }
  assert.equal(a.fixture, b.fixture);
  assert.deepEqual(a.rows, b.rows);
  assert.equal(a.measured.length, 0);
  assert.equal(c.measured.length, 8);
  const record = {
    purpose: "#592 isolated normalized territory site-strike plus nest composition; no adoption",
    source: { ...source, rules: RULES_VERSION, node: process.version },
    reproduction: [
      "npm ci && npx tsc -b packages/session packages/batch",
      "node scripts/normalized-nest-composition.mjs .cache/592/record.json",
    ],
    oldRecordPath: recordPath,
    oldRowsSha256: old.rowsSha256,
    overlay: {
      path: "packages/core/dist/setup.js",
      originalSha256: bytesSha(original),
      patchedSha256: bytesSha(patched),
      scope:
        "one territory-lamp validation clause, exception only for both site-strike + normalized flags; all other incompatible flags still rejected",
    },
    gate: { ownReplayExact: 8, normalFixtureHash: a.fixture, rows: a.rows },
    setups: { control, candidate },
    comparisonOwnReplayExact: 8,
    rows: c.measured,
    rowsSha256: sha(c.measured),
    notes: [
      "Both main arms use strong_max_percent=0 to freeze escalation choices; #590 base with original tuning is only a separate artifact reproduction gate. No comparison against #590 as a treatment.",
      "Composition includes profile assignment, allocation, swarm and kind change, subsequent rngSpawn consumption order and policy responses. Same seed/control legal preparation does not fix individual enemies, positions or exposures.",
      "Due markers are pre-step forecasts only: earlier-cancelled reservations are absent, and same-tick cancellation is possible. spawnDecided is the separate global scheduling count; knownWeightSum only counts markers whose weights are publicly exposed (legacy count zero, not a true zero mass); EV_SPAWN captures actual ordinary units and their immutable spawn values; nest/owner is read from each retained object after the step, including same-tick deaths. Nest/profile emissions, escorts and others reconcile to the actual aggregate. Base masses exclude weight/stage; spawn masses include them.",
      "Move orders are submitted exact-center proxies (unmatched includes offsets and defense), actual nest attacks are raw un-clamped by job/profile; neither proves improved dispatch decisions. Ordinary effective HP removal clamped per exact hit before healing; base raw terminal HP may overkill.",
      "Absolute elapsed comparisons in alive windows only, relative extinction windows compare elapsed after different event times and not equal state. No human play or formal balance adoption.",
    ],
  };
  writeFileSync(process.argv[2], JSON.stringify(record) + "\n");
}
