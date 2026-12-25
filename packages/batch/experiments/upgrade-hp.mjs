// #434: isolate current-HP treatment on TP upgrade, not max HP/stage/cost.
// Only disposable compiled copies receive candidate code or extra observation.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import process from "node:process";
import console from "node:console";
import { RULES_VERSION, EV_DOWN, EV_REVIVE, resolveTuning, validateSetup } from "@g-iolite/core";
import { botSeed, distOf, parseConfigJson, play as normal } from "../dist/index.js";
import { measurementSource, SIMULATION_INPUT_PATHS } from "./measurement-source.mjs";

const script = "packages/batch/experiments/upgrade-hp.mjs";
const cache = resolve(".cache/434");
const data = (p) => readFileSync(p, "utf8");
const sha = (s) => createHash("sha256").update(s).digest("hex");
const source = measurementSource({
  inputPaths: [...SIMULATION_INPUT_PATHS, "packages/batch/experiments/measurement-source.mjs"],
  manifest: ".cache/434/source-objects.txt",
});
const variant = ["full", "half_extra", "ratio"];
const healModes = ["heal_on", "heal_off"];
const bots = ["gather_mix", "reactive", "skilled_human", "apprentice_all"];
const groups = [1, 101];
const prep = parseConfigJson(data("packages/batch/configs/stage4-bronze.json")).setup;
assert.deepEqual(prep.squad_jobs, ["warrior", "archer", "mage", "priest"]);
assert.equal(prep.ultimate_jobs, undefined);
assert.equal(prep.tuning.upgrade_growth_percent, 50);
// Reactive only operates its first two squads. Swap the two roles in its
// preparation, so its on/off comparison actually tests a healing member.
const earlyPriest = { ...prep, squad_jobs: ["warrior", "priest", "mage", "archer"] };
const prepFor = (bot) => (bot === "reactive" ? earlyPriest : prep);
for (const setup of [prep, earlyPriest]) assert.deepEqual(validateSetup(setup), []);

const BASE_SIM = "packages/core/dist/sim.js";
const BASE_BATCH = "packages/batch/dist/batch.js";
function once(s, from, to) {
  assert.equal(s.split(from).length, 2, "compiled anchor changed: " + from);
  return s.replace(from, to);
}
async function overlay(dir, mode, heal) {
  const path = (p) => join(dir, "node_modules/@g-iolite", p);
  for (const p of ["core", "bots", "batch"]) {
    mkdirSync(path(p), { recursive: true });
    cpSync("packages/" + p + "/dist", join(path(p), "dist"), { recursive: true });
    cpSync("packages/" + p + "/package.json", join(path(p), "package.json"));
  }
  const simFile = path("core/dist/sim.js");
  const batchFile = path("batch/dist/batch.js");
  const original = data(simFile);
  let sim = original;
  const change = (from, to) => (sim = once(sim, from, to));
  change(
    "const oldHP = a.maxHP;",
    "const oldHP = a.maxHP; this.eventSink?.(this.tickNum,101,a.id,oldHP,a.hp);",
  );
  const formula = {
    full: "a.hp += a.maxHP - oldHP;",
    // floor(old health × new/old), including current health. The tested
    // range must have an exact safe integer product; do not silently round.
    ratio:
      "const product=a.hp*(a.maxHP-oldHP); if(!Number.isSafeInteger(product))throw Error('unsafe ratio'); a.hp += Math.trunc(product/oldHP);",
    // Halfway between ratio and full-delta, keeping full HP full.
    half_extra:
      "const product=a.hp*(a.maxHP-oldHP); if(!Number.isSafeInteger(product))throw Error('unsafe ratio'); const part=Math.trunc(product/oldHP); a.hp += part + Math.trunc((a.maxHP-oldHP-part)/2);",
  };
  change(
    "a.hp += a.maxHP - oldHP;\n                    }",
    formula[mode] +
      "\n                    }\n                    this.eventSink?.(this.tickNum,102,a.id,a.maxHP,a.hp);",
  );
  if (heal === "heal_off") {
    change(
      "if (st.healPct > 0 && a.healCD === 0) {",
      "if (false && st.healPct > 0 && a.healCD === 0) {",
    );
  }
  // Record healing at application, not merely its planned amount. Also
  // observe effective incoming damage, and distinguish guild losses.
  change(
    "a.hp -= this.advDmg[i];",
    "if(this.advDmg[i]>0)sink?.(this.tickNum,103,a.id,Math.min(a.hp,this.advDmg[i]),a.maxHP);\n            a.hp -= this.advDmg[i];",
  );
  change(
    "a.hp = Math.min(a.maxHP, a.hp + this.healed[i]);",
    "sink?.(this.tickNum,104,a.id,Math.min(a.maxHP-a.hp,this.healed[i]),a.maxHP);\n                a.hp = Math.min(a.maxHP, a.hp + this.healed[i]);",
  );
  change(
    "this.guildHP -= e.attack * this.tuning.guild_damage_ratio;",
    "this.eventSink?.(this.tickNum,105,Math.min(Math.max(0,this.guildHP),e.attack*this.tuning.guild_damage_ratio),0,0);\n                        this.guildHP -= e.attack * this.tuning.guild_damage_ratio;",
  );
  change(
    "this.guildHP -= apexDrain(this.apexStanding, this.overflowing(), this.tuning);",
    "this.eventSink?.(this.tickNum,106,Math.min(Math.max(0,this.guildHP),apexDrain(this.apexStanding,this.overflowing(),this.tuning)),0,0);\n        this.guildHP -= apexDrain(this.apexStanding, this.overflowing(), this.tuning);",
  );
  const originalBatch = data(batchFile);
  let batch = originalBatch;
  // The same ordinary batch play path, adding only an observation sink.
  for (const [from, to] of [
    [
      "function playBotWithInputs(kind, setup, bot, runSeed, bSeedStr, observe) {",
      "function playBotWithInputs(kind, setup, bot, runSeed, bSeedStr, observe, eventSink) {",
    ],
    [
      "const s = newSim({ seed: runSeed, setup });",
      "const s = newSim({ seed: runSeed, setup }, eventSink);",
    ],
    [
      "export function play(kind, setup, runSeed, bSeed, observe) {",
      "export function play(kind, setup, runSeed, bSeed, observe, eventSink) {",
    ],
    [
      "return playBotWithInputs(kind, setup, bot, runSeed, u64ToDecimal(seedU64), observe);",
      "return playBotWithInputs(kind, setup, bot, runSeed, u64ToDecimal(seedU64), observe, eventSink);",
    ],
  ]) {
    batch = once(batch, from, to);
  }
  writeFileSync(simFile, sim);
  writeFileSync(batchFile, batch);
  return {
    core: await import(pathToFileURL(path("core/dist/index.js")).href),
    batch: await import(pathToFileURL(path("batch/dist/index.js")).href),
    hashes: { sim: [sha(original), sha(sim)], batch: [sha(originalBatch), sha(batch)] },
  };
}
function ratioHp(oldMax, oldHp, newMax) {
  assert(Number.isSafeInteger(oldHp * (newMax - oldMax)));
  return oldHp + Math.trunc((oldHp * (newMax - oldMax)) / oldMax);
}
function expectedHp(mode, oldMax, oldHp, newMax) {
  if (!oldHp) return 0;
  const keep = ratioHp(oldMax, oldHp, newMax);
  const full = oldHp + newMax - oldMax;
  return mode === "full" ? full : mode === "ratio" ? keep : keep + Math.trunc((full - keep) / 2);
}

// Fixture-only damage/downed status injection; commands still use actual
// public validation, price, upgrade, revival and step paths. No hidden
// state is injected into a bot run or supplied to any bot.
function fixed(core, mode, heal, seed) {
  const events = [];
  const sim = core.newSim(
    {
      seed,
      setup: {
        ...earlyPriest,
        start: [
          { squad: 1, job: "warrior" },
          { squad: 1, job: "warrior" },
          { squad: 2, job: "priest" },
        ],
      },
    },
    (...e) => events.push(e),
  );
  const states = () =>
    sim.view().adventurers.map((a) => [a.id, a.hp, a.max_hp, a.stage, a.attack, a.downed]);
  const act = (node) => {
    const prev = sim.result().record;
    sim.step([{ tick: sim.tick(), type: "buy", squad: 1, node }]);
    const now = sim.result().record;
    assert.equal(now.commands_accepted, prev.commands_accepted + 1);
    assert.equal(now.rejected.length, prev.rejected.length);
    return (
      now.loot_spent.find((x) => x.node === node).loot_centi -
      prev.loot_spent.find((x) => x.node === node).loot_centi
    );
  };
  // One severely injured warrior, one full, priest close enough to heal.
  sim.advs[0].hp = Math.trunc(sim.advs[0].maxHP / 10);
  const woundedBefore = states();
  let before = woundedBefore;
  const upgradeCost = act("upgrade");
  const after = states();
  const up = events.filter((e) => e[1] === 102);
  assert.equal(up.length, 2);
  for (const [, , id, max, hp] of up) {
    const a = before[id - 1];
    assert.equal(hp, expectedHp(mode, a[2], a[1], max));
    assert.equal(Math.trunc((a[2] * 150) / 100), max);
    assert.equal(after[id - 1][3], a[3] + 1);
    assert.equal(after[id - 1][4], Math.trunc((a[4] * 150) / 100));
  }
  const immediate = up.map((e) => e.slice(2));
  const healed = events.filter((e) => e[1] === 104).map((e) => e.slice(2));
  assert.equal(healed.length, heal === "heal_on" ? 1 : 0);
  assert.equal(after[0][1] - immediate[0][2], healed[0]?.[1] ?? 0);
  // Entire warrior squad down; upgrading changes max HP/attack only.
  for (const a of sim.advs.filter((a) => a.squad === 1)) {
    a.hp = 0;
    a.downed = true;
    a.reviveAt = sim.tick() + 50;
  }
  before = states();
  events.length = 0;
  const downUpgradeCost = act("upgrade");
  const downAfter = states();
  assert.equal(downAfter.filter((a) => a[5]).length, 2);
  for (const e of events.filter((e) => e[1] === 102)) assert.equal(e[4], 0);
  assert.equal(downAfter[0][2], Math.trunc((before[0][2] * 150) / 100));
  const reviveCost = act("revive");
  const paidAfter = states();
  assert.equal(paidAfter.filter((a) => a[5]).length, 1);
  const revived = paidAfter.find((a) => (a[0] === 1 || a[0] === 2) && !a[5]);
  assert(revived && revived[1] === revived[2]);
  assert(events.some((e) => e[1] === EV_REVIVE && e[3] === 1));
  return {
    seed,
    mode,
    heal,
    injured_before: woundedBefore,
    immediate,
    healed,
    after,
    upgradeCost,
    down_before: before,
    down_after: downAfter,
    downUpgradeCost,
    paid_after: paidAfter,
    reviveCost,
  };
}

function percent(n, d) {
  return d ? Math.trunc((1000 * n) / d) : 0;
}
function runRow(o, mode, heal, bot, seed, checkBaseline) {
  const setup = prepFor(bot);
  let pending;
  const num = {
    full_member_upgrades: 0,
    wounded_member_upgrades: 0,
    downed_member_upgrades: 0,
    hp_affected_increase_wounded: 0,
    hp_ratio_growth_wounded: 0,
    hp_extra_repair: 0,
    upgrade_extra_permille_sum: 0,
    hp_damage_effective: 0,
    hp_healed_effective: 0,
    heal_applications: 0,
    heal_effect_permille_sum: 0,
    auto_revive: 0,
    paid_revive: 0,
    down_events: 0,
    arrival_loss: 0,
    apex_loss: 0,
    members_sample: 0,
    downed_sample: 0,
    alive_sample: 0,
    severe_sample: 0,
    alive_hp_permille_sum: 0,
    remote_alive: 0,
    deployed_squad_sample: 0,
    all_down_squad_sample: 0,
    healer_alive_sample: 0,
  };
  const event = (_t, k, id, a, b) => {
    if (k === 101) {
      assert.equal(pending, undefined);
      pending = { id, max: a, hp: b };
    } else if (k === 102) {
      assert.equal(pending.id, id);
      const { max, hp } = pending;
      pending = undefined;
      assert.equal(b, expectedHp(mode, max, hp, a));
      assert(a >= max && b <= a && b >= 0);
      if (!hp) num.downed_member_upgrades++;
      else if (hp === max) num.full_member_upgrades++;
      else {
        num.wounded_member_upgrades++;
        num.hp_affected_increase_wounded += b - hp;
        const keep = ratioHp(max, hp, a);
        num.hp_ratio_growth_wounded += keep - hp;
        num.hp_extra_repair += b - keep;
        num.upgrade_extra_permille_sum += percent(b - keep, a);
      }
    } else if (k === 103) num.hp_damage_effective += a;
    else if (k === 104) {
      num.hp_healed_effective += a;
      num.heal_effect_permille_sum += percent(a, b);
      if (a > 0) num.heal_applications++;
    } else if (k === EV_DOWN) num.down_events++;
    else if (k === EV_REVIVE) {
      if (a === 1) num.paid_revive++;
      else num.auto_revive++;
    } else if (k === 105) num.arrival_loss += id;
    else if (k === 106) num.apex_loss += id;
  };
  const watch = (v) => {
    if (v.tick % 10 !== 0) return; // pre-step once per simulation second.
    for (const a of v.adventurers) {
      num.members_sample++;
      if (a.downed) {
        num.downed_sample++;
        continue;
      }
      num.alive_sample++;
      num.alive_hp_permille_sum += percent(a.hp, a.max_hp);
      if (2 * a.hp <= a.max_hp) num.severe_sample++;
      if ((a.pos.x - v.guild.x) ** 2 + (a.pos.y - v.guild.y) ** 2 > 600 ** 2) num.remote_alive++;
      if (a.job === "priest") num.healer_alive_sample++;
    }
    for (const s of v.squads) {
      if (!s.deployed) continue;
      num.deployed_squad_sample++;
      if (s.downed === s.members) num.all_down_squad_sample++;
    }
  };
  const out = o.batch.play(bot, setup, seed, botSeed(1, bot), watch, event);
  if (checkBaseline) assert.deepEqual(out, normal(bot, setup, seed, botSeed(1, bot)));
  assert.equal(pending, undefined);
  assert.equal(num.hp_ratio_growth_wounded + num.hp_extra_repair, num.hp_affected_increase_wounded);
  if (heal === "heal_off") assert.equal(num.hp_healed_effective, 0);
  const res = out.run.result;
  const rec = res.record;
  assert.equal(num.down_events, rec.downs);
  assert(num.arrival_loss + num.apex_loss <= resolveTuning(setup.tuning).tuning.guild_durability);
  if (!res.won)
    assert.equal(
      num.arrival_loss + num.apex_loss,
      resolveTuning(setup.tuning).tuning.guild_durability,
    );
  const count = (node) => rec.loot_spent.find((x) => x.node === node)?.count ?? 0;
  const spend = (node) => rec.loot_spent.find((x) => x.node === node)?.loot_centi ?? 0;
  assert.equal(num.paid_revive, count("revive"));
  return {
    mode,
    heal,
    bot,
    seed,
    bot_seed: out.run.bot_seed,
    score: res.score,
    won: res.won,
    end_tick: res.end_tick,
    depth: res.depth,
    kills: res.kills,
    nests_destroyed: res.nests_destroyed,
    apex_kills: res.apex_kills,
    arrivals: rec.arrivals,
    member_count: res.adventurers,
    upgrade_buy: count("upgrade"),
    upgrade_tp_centi: spend("upgrade"),
    recruit_buy: count("recruit"),
    recruit_tp_centi: spend("recruit"),
    deploy_buy: count("deploy"),
    deploy_tp_centi: spend("deploy"),
    revive_tp_centi: spend("revive"),
    commands_accepted: rec.commands_accepted,
    commands_rejected: rec.rejected.length,
    ...num,
    down_sample_permille: percent(num.downed_sample, num.members_sample),
    all_down_squad_permille: percent(num.all_down_squad_sample, num.deployed_squad_sample),
    severe_alive_permille: percent(num.severe_sample, num.alive_sample),
    alive_hp_permille: Math.trunc(num.alive_hp_permille_sum / num.alive_sample),
    remote_alive_permille: percent(num.remote_alive, num.alive_sample),
    hp_healed_damage_permille: percent(num.hp_healed_effective, num.hp_damage_effective),
    upgrade_wounded_extra_permille: num.wounded_member_upgrades
      ? Math.trunc(num.upgrade_extra_permille_sum / num.wounded_member_upgrades)
      : null,
    result_hash: res.hash,
    run_sha256: sha(JSON.stringify(out.run)),
    inputs_sha256: sha(JSON.stringify(out.inputs)),
  };
}

const stage = process.argv[2];
assert(stage === "pilot" || stage === "full");
mkdirSync(cache, { recursive: true });
const proven = source.sourceObjects();
const before = [sha(data(BASE_SIM)), sha(data(BASE_BATCH))];
const runCount = stage === "pilot" ? 1 : 10;
const runs = [];
const fixtures = [];
const overlays = {};
for (const mode of variant) {
  for (const heal of healModes) {
    const tmp = mkdtempSync(join(cache, "isolate-"));
    try {
      const o = await overlay(tmp, mode, heal);
      overlays[mode + "_" + heal] = o.hashes;
      for (const seed of groups) fixtures.push(fixed(o.core, mode, heal, seed));
      for (const bot of bots) {
        for (const first of groups) {
          for (let seed = first; seed < first + runCount; seed++) {
            runs.push(
              runRow(
                o,
                mode,
                heal,
                bot,
                seed,
                mode === "full" && heal === "heal_on" && groups.includes(seed),
              ),
            );
          }
        }
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
}
assert.deepEqual([sha(data(BASE_SIM)), sha(data(BASE_BATCH))], before);
const toLines = (xs) => xs.map((x) => JSON.stringify(x) + "\n").join("");
const raw = toLines(runs);
writeFileSync(join(cache, stage + ".jsonl"), raw);
const fixtureRaw = JSON.stringify(fixtures);
const meta = {
  source: proven,
  script_sha256: sha(data(script)),
  overlays,
  fixture_sha256: sha(fixtureRaw),
};
if (stage === "pilot") {
  writeFileSync(join(cache, "pilot-meta.json"), JSON.stringify(meta));
  console.log("pilot:", runs.length, sha(raw), "fixed:", fixtures.length);
} else {
  assert.equal(runs.length, 480);
  assert.deepEqual(meta, JSON.parse(data(join(cache, "pilot-meta.json"))));
  const pilotRaw = data(join(cache, "pilot.jsonl"));
  assert.equal(
    toLines(runs.filter((r) => groups.includes(r.seed))),
    pilotRaw,
    "independent pilot mismatch",
  );
  for (const f of fixtures) {
    const base = fixtures.find(
      (x) => x.mode === "full" && x.heal === "heal_on" && x.seed === f.seed,
    );
    for (const k of ["upgradeCost", "downUpgradeCost", "reviveCost", "down_after", "paid_after"])
      assert.deepEqual(f[k], base[k]);
  }
  // In the observed all-gather control no one was injured. Confirm that
  // the candidate/observer makes no other behavioral change in this case.
  for (const r of runs.filter((x) => x.bot === "gather_mix")) {
    const base = runs.find(
      (x) => x.mode === "full" && x.heal === "heal_on" && x.bot === r.bot && x.seed === r.seed,
    );
    assert.equal(
      r.wounded_member_upgrades + r.downed_member_upgrades + r.hp_healed_effective + r.down_events,
      0,
    );
    assert.equal(r.run_sha256, base.run_sha256);
    assert.equal(r.inputs_sha256, base.inputs_sha256);
  }
  // All matched comparisons share bot seed, prep and run seed.
  const sourceId = (mode, heal) => mode + "_" + heal;
  const p50Keys = [
    "score",
    "end_tick",
    "depth",
    "kills",
    "nests_destroyed",
    "apex_kills",
    "arrivals",
    "down_events",
    "down_sample_permille",
    "all_down_squad_permille",
    "severe_alive_permille",
    "alive_hp_permille",
    "remote_alive_permille",
    "upgrade_buy",
    "upgrade_tp_centi",
    "hp_affected_increase_wounded",
    "hp_extra_repair",
    "upgrade_wounded_extra_permille",
    "hp_healed_effective",
    "hp_healed_damage_permille",
    "auto_revive",
    "paid_revive",
    "recruit_buy",
    "deploy_buy",
    "arrival_loss",
    "apex_loss",
  ];
  const totalKeys = [
    "wounded_member_upgrades",
    "full_member_upgrades",
    "downed_member_upgrades",
    "hp_extra_repair",
    "hp_ratio_growth_wounded",
    "hp_damage_effective",
    "hp_healed_effective",
    "heal_applications",
    "healer_alive_sample",
    "auto_revive",
    "paid_revive",
    "down_events",
    "upgrade_tp_centi",
    "recruit_tp_centi",
    "deploy_tp_centi",
    "revive_tp_centi",
    "commands_accepted",
    "commands_rejected",
  ];
  const select = (mode, heal, bot, first) =>
    runs.filter(
      (r) =>
        r.mode === mode &&
        r.heal === heal &&
        r.bot === bot &&
        r.seed >= first &&
        r.seed < first + 10,
    );
  const p50 = (rs, k) => {
    const vals = rs.map((r) => r[k]).filter((v) => v !== null);
    return vals.length ? distOf(vals).p50 : null;
  };
  const sum = (rs, k) => rs.reduce((s, r) => s + r[k], 0);
  const cases = [];
  for (const mode of variant)
    for (const heal of healModes)
      for (const bot of bots)
        for (const first of groups) {
          const rs = select(mode, heal, bot, first);
          assert.equal(rs.length, 10);
          cases.push({
            name: [mode, heal, bot, first].join("_"),
            role: mode === "full" && heal === "heal_on" ? "baseline" : "candidate",
            source: sourceId(mode, heal),
            config: {
              setup: bot === "reactive" ? "priest_second" : "stage4_bronze",
              bot,
              bot_seed_base: 1,
              bot_seed: rs[0].bot_seed,
              seed_start: first,
              seed_count: 10,
            },
            sample_count: rs.length,
            reproduction: "full.jsonl: select config",
            metrics: {
              p50: p50Keys.map((k) => p50(rs, k)),
              score_end_p10_p90: ["score", "end_tick"].map((k) => [
                distOf(rs.map((r) => r[k])).p10,
                distOf(rs.map((r) => r[k])).p90,
              ]),
              totals: totalKeys.map((k) => sum(rs, k)),
              wins: rs.filter((r) => r.won).length,
              runs_with_wounded_upgrade: rs.filter((r) => r.wounded_member_upgrades > 0).length,
              runs_with_effective_heal: rs.filter((r) => r.hp_healed_effective > 0).length,
            },
            raw_rows_sha256: sha(toLines(rs)),
          });
        }
  const compareKeys = [
    "score",
    "end_tick",
    "down_events",
    "down_sample_permille",
    "severe_alive_permille",
    "hp_healed_effective",
    "hp_extra_repair",
    "nests_destroyed",
    "apex_kills",
    "upgrade_tp_centi",
  ];
  const pair = (a, b, k) => {
    let higher = 0,
      unchanged = 0;
    const diffs = a.map((r, i) => {
      assert.equal(r.seed, b[i].seed);
      assert.equal(r.bot_seed, b[i].bot_seed);
      const d = r[k] - b[i][k];
      if (d > 0) higher++;
      if (d === 0) unchanged++;
      return d;
    });
    return [distOf(diffs).p50, higher, unchanged, diffs.length - higher - unchanged];
  };
  const comparisons = [];
  for (const bot of bots)
    for (const first of groups) {
      for (const heal of healModes)
        for (const mode of ["half_extra", "ratio"])
          comparisons.push({
            bot,
            seed_start: first,
            baseline: sourceId("full", heal),
            candidate: sourceId(mode, heal),
            metrics: compareKeys.map((k) =>
              pair(select(mode, heal, bot, first), select("full", heal, bot, first), k),
            ),
          });
      // Marginal benefit of the ordinary heal action, same formation/role stats.
      for (const mode of variant)
        comparisons.push({
          bot,
          seed_start: first,
          baseline: sourceId(mode, "heal_off"),
          candidate: sourceId(mode, "heal_on"),
          metrics: compareKeys.map((k) =>
            pair(select(mode, "heal_on", bot, first), select(mode, "heal_off", bot, first), k),
          ),
        });
    }
  const sources = {
    base: {
      kind: "main",
      ...proven,
      rules: RULES_VERSION,
      runtime: process.version,
      compiled_sha256: { sim: before[0], batch: before[1] },
    },
  };
  for (const [id, hashes] of Object.entries(overlays))
    sources[id] = {
      kind: "experiment",
      base: "base",
      compiled_sha256_before_after: hashes,
    };
  const record = {
    measurement_format: 1,
    purpose: "基本TP強化時のHP回復と通常回復相互作用 #434",
    measured_at: new Date().toISOString(),
    sources,
    analysis: { script, script_sha256: meta.script_sha256 },
    setups: { stage4_bronze: prep, priest_second: earlyPriest },
    reproduction: {
      preparation:
        "Checkout sources.base.commit, then copy the experiment script (verify analysis.script_sha256) from the record's commit. Build fresh.",
      host: source.hostCommand,
      commands: [
        "docker compose run --rm node npm ci",
        "docker compose run --rm node npx tsc -b packages/core packages/bots packages/batch",
        "docker compose run --rm node node " + script + " pilot",
        "docker compose run --rm node node " + script + " full",
        "docker compose run --rm node sha256sum .cache/434/pilot.jsonl .cache/434/full.jsonl",
      ],
      pilot_rows: 48,
      pilot_sha256: sha(pilotRaw),
      full_rows: runs.length,
      full_sha256: sha(raw),
      baseline_full_run_and_inputs_equal: 8,
      pilot_rows_equal_to_full: 48,
      guard_uninjured_rows_with_same_run_and_inputs: 120,
      fixed_cases: fixtures.length,
      fixed_sha256: meta.fixture_sha256,
    },
    fixed: fixtures,
    columns: {
      p50: p50Keys,
      score_end_p10_p90: ["score", "end_tick"],
      totals: totalKeys,
      paired: compareKeys,
      each_pair: ["candidate_minus_baseline_p50", "increase", "unchanged", "decrease"],
    },
    cases,
    comparisons,
    metric_notes: {
      formulation:
        "full: add all maxHP increase; ratio: keep current health fraction (floor); half_extra: half of extra over ratio. Healthy stays full and downed stays 0. Costs/stage/maxHP/attack unchanged. heal_off switches ordinary healing execution only, preserving priest job/attack/range and preparation. No ultimates or ability equipment.",
      hp: "Effective ordinary heal after incoming damage and cap, and effective incoming loss before healing; not planned amounts. Healing/damage ratio can exceed 100% when max HP grows. hp_extra_repair is increment beyond ratio growth for wounded living members, not creation of additional maxHP. upgrade_wounded_extra_permille is per-run mean of additional repair relative to new maxHP, null when no wounded upgrades. Distribution p50 excludes null; report counts.",
      sampling:
        "Every 10 ticks pre-step; downed member / all-member samples; all-down squad / deployed squad samples; severe is alive <= half maxHP; remote is alive >600 coordinate units from guild. All permille denominators differ by exposure; not a final-state statistic. Guild arrival/drain losses cap at remaining guild HP.",
      pairing:
        "Pair by exact run and bot seed within bot+group; p50 uses existing distOf rank. Reactive preparation puts priest in second squad; all modes use identical preparation for a given bot. Do not compare its score directly to other bots as an isolated skill measure.",
      spend:
        "TP spend in centi-units; no changed cost. Observed accepted purchases, not optimized marginal TP value.",
    },
    conclusion: {
      recommendation:
        "現行の最大HP増分加算を当面維持。負傷中の強化による即時修復は大きいが、現行でも回復役の効果は確認できた。割合維持は攻め方策の一部で点・戦線を悪化させ、中間候補も一貫した改善は示さない。正式採否ではなく再検証待ち。",
      evidence:
        "固定ケースと同seedのpaired比較、回復ON/OFFの初期編成と価格を揃えた比較を参照。守備のみの条件では負傷・回復・ダウンがなく、全480ランで陥落かつ有料復活のbot選択ゼロ。防衛圧や最適投資の判定には使わない。",
    },
    limitations: [
      "Existing cheapest-purchase policies do not value future healing, reserve TP, paid revive, or TP ability enhancement. Their observed choices are not optimal purchase recommendations.",
      "These two small seed groups are representative probes, not a final balance sweep. Arithmetic/interaction fixed cases use manually injected health/downed state only, not naturally generated battles.",
      "Ordinary heal is disabled in the isolated condition, not the whole priest role. No MP abilities, TP ability strength or ultimate support measured; rerun after #148/#164/#318/#374 or changed enemy/defense growth.",
      "No human playtest; perceived growth and rescue timing are unresolved, no production rule selection.",
    ],
    playtest: { status: "not_run" },
  };
  // Store a readable top-level section per line and one line per case or
  // pair, without expanding every numeric array item to a separate line.
  const compact =
    "{\n" +
    Object.entries(record)
      .map(
        ([key, value]) =>
          "  " +
          JSON.stringify(key) +
          ": " +
          (["cases", "comparisons", "fixed"].includes(key)
            ? "[\n    " + value.map((entry) => JSON.stringify(entry)).join(",\n    ") + "\n  ]"
            : JSON.stringify(value)),
      )
      .join(",\n") +
    "\n}\n";
  writeFileSync(join(cache, "record.json"), compact);
  console.log("full:", runs.length, sha(raw), "record:", sha(data(join(cache, "record.json"))));
}
