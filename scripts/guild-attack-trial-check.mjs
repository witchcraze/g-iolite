// #463: small same-seed actual-core smoke; no new performance values.
// performance.now() measures wall-clock elapsed time, not process CPU time.
// Timing fields are not part of the deterministic digest.
// After the normal workspace build, run from repo root:
//   node scripts/guild-attack-trial-check.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import console from "node:console";
import { botSeedStr } from "@g-iolite/batch";
import { createRunBot } from "@g-iolite/bots";
import {
  createViewBuffer,
  defaultContent,
  DEFAULT_TUNING,
  EV_ARRIVE,
  EV_GUILD_HIT,
  EV_KILL,
  EV_SPAWN,
  newSim,
  RULES_VERSION,
  RUN_TICKS,
  runSim,
  TICKS_PER_SECOND,
} from "@g-iolite/core";
import { resolveSetupPreset } from "@g-iolite/session";

const groups = [
  [1, 2, 3, 4, 5],
  [101, 102, 103, 104, 105],
];
const roles = ["gather_mix", "skilled_human", "apprentice_all"];
const control = resolveSetupPreset("nest_composition_trial");
const trial = resolveSetupPreset("guild_attack_trial");
assert.deepEqual(trial, { ...control, guild_attack_trial: true });
const fast = defaultContent().enemies.findIndex((e) => e.name === "fast");
const sha = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const med = (a) => [...a].sort((a, b) => a - b)[Math.floor(a.length / 2)];

function one(seed, role, on) {
  const setup = on ? trial : control;
  const botSeed = botSeedStr(1, role);
  const bot = createRunBot(role, setup, botSeed);
  const arrived = new Set(),
    fastIds = new Set(),
    hitIds = new Set();
  const current = { arrival: false, hit: 0 };
  let effective = 0,
    hits = 0,
    fastHits = 0,
    fastContacts = 0,
    postContactKills = 0,
    peakRetained = 0,
    repeatHits = 0;
  const sim = newSim({ seed, setup }, (tick, event, id, v2, v3) => {
    if (event === EV_SPAWN && v2 >> 8 === fast) fastIds.add(id);
    if (event === EV_ARRIVE) {
      assert(!arrived.has(id));
      arrived.add(id);
      current.arrival = true;
      if (fastIds.has(id)) fastContacts++;
    } else if (event === EV_GUILD_HIT) {
      assert(on && arrived.has(id) && v3 >= 0 && v3 <= v2);
      current.hit += v3;
      hits++;
      if (fastIds.has(id)) fastHits++;
      if (hitIds.has(id)) repeatHits++;
      hitIds.add(id);
    } else if (event === EV_KILL && arrived.has(id)) postContactKills++;
  });
  bot.useTerrain?.(sim.terrainView());
  const buf = createViewBuffer();
  const start = performance.now();
  let steps = 0;
  while (!sim.over()) {
    const v = sim.viewInto(buf);
    const before = v.guild_durability;
    const tick = v.tick;
    current.arrival = false;
    current.hit = 0;
    sim.step(bot.act(v));
    steps++;
    if (current.arrival || current.hit > 0) {
      const after = sim.viewInto(buf);
      const standing = after.apexes.filter((a) => a.present).length;
      const pressure =
        tick % TICKS_PER_SECOND === 0
          ? standing *
            DEFAULT_TUNING.apex_drain_per_second *
            (after.depth_stopped ? DEFAULT_TUNING.apex_overflow_drain_mult : 1)
          : 0;
      const lost = Math.max(0, before - pressure) - Math.max(0, after.guild_durability);
      assert(lost >= 0);
      if (on) assert.equal(lost, current.hit);
      effective += lost;
    }
    if (on) peakRetained = Math.max(peakRetained, arrived.size - postContactKills);
  }
  const elapsed = performance.now() - start;
  const result = sim.result(),
    inputs = sim.inputs();
  assert.equal(result.record.arrivals, arrived.size);
  assert(result.won ? result.end_tick === RUN_TICKS : result.fell_tick >= 0);
  assert.deepEqual(runSim({ seed, setup }, inputs), result);
  return {
    seed,
    role,
    on,
    botSeed,
    score: result.score,
    end: result.end_tick,
    depth: result.depth,
    nests: result.nests_destroyed,
    contacts: arrived.size,
    fastContacts,
    hits: on ? hits : arrived.size,
    fastHits: on ? fastHits : fastContacts,
    effective,
    postContactKills,
    peakRetained,
    repeatHits,
    downs: result.record.downs,
    capped: result.record.spawn_capped ?? 0,
    rawHash: sha({ result, inputs }),
    wallUsPerStep: Math.round((elapsed * 1000) / steps),
  };
}
const rows = [];
for (const on of [false, true])
  for (const group of groups)
    for (const role of roles) {
      const cases = group.map((seed) => one(seed, role, on));
      rows.push(...cases);
      const counts = Object.fromEntries(
        [
          "contacts",
          "fastContacts",
          "hits",
          "fastHits",
          "effective",
          "postContactKills",
          "repeatHits",
          "downs",
          "capped",
        ].map((k) => [k, cases.reduce((n, x) => n + x[k], 0)]),
      );
      console.log(
        JSON.stringify({
          role,
          on,
          seedStart: group[0],
          n: cases.length,
          score: med(cases.map((x) => x.score)),
          end: med(cases.map((x) => x.end)),
          depth: med(cases.map((x) => x.depth)),
          nests: med(cases.map((x) => x.nests)),
          ...counts,
          peakRetained: Math.max(...cases.map((x) => x.peakRetained)),
          wallUsPerStep: med(cases.map((x) => x.wallUsPerStep)),
        }),
      );
    }
console.log(
  JSON.stringify({
    rules: RULES_VERSION,
    runs: rows.length,
    source: "same assigned bot seed per preparation",
    rawSha: sha(
      rows.map((row) =>
        Object.fromEntries(Object.entries(row).filter(([key]) => key !== "wallUsPerStep")),
      ),
    ),
  }),
);
