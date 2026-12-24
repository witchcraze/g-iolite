// #357: aggregate only complete isolated measurements. Raw rows and full
// common reports stay in .cache; the one committed record keeps decision data.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import console from "node:console";
import { resolveTuning, depthTables, atTier, compound, MAX_DEPTH } from "@g-iolite/core";
import { defaultContent } from "@g-iolite/core/content";
import { botSeedStr, formatRunsJsonl } from "../dist/index.js";
import { buildBalanceReport, parseBalanceRuns, formatBalanceReport } from "../dist/balance.js";
import {
  CONFIGS,
  VARIANTS,
  botsFor,
  seedGroups,
  sourceObjects,
  srcPaths,
  hostCommand,
  sha,
  groupFilename,
  SNAPSHOT_COLS,
  instrument,
  tuningChanges,
} from "./base-pressure.mjs";

const here = process.argv[2] ?? "full";
assert(["pilot", "full"].includes(here), "usage: base-pressure-summary.mjs [pilot|full]");
const pilot = here === "pilot";
const dir = join(".cache/357", here);
const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const m = read(join(dir, "manifest.json"));
const script = "packages/batch/experiments/base-pressure.mjs";
const summary = "packages/batch/experiments/base-pressure-summary.mjs";
const replayScript = "packages/batch/experiments/base-pressure-replay.mjs";
const gitBlob = (path) => {
  const bytes = readFileSync(path);
  return createHash("sha1")
    .update("blob " + bytes.length + "\0")
    .update(bytes)
    .digest("hex");
};
const dist = (values, p = 50) => {
  if (!values.length) return null;
  const s = values.slice().sort((a, b) => a - b);
  return s[Math.ceil((s.length * p) / 100) - 1];
};
const signed = (values) => [
  values.length,
  dist(values, 10),
  dist(values),
  dist(values, 90),
  values.filter((x) => x > 0).length,
  values.filter((x) => x === 0).length,
  values.filter((x) => x < 0).length,
];
const pct = (x, y) => (y === 0 ? 0 : Math.round((x * 1000) / y));
const roundRate = (damage, ticks) => (ticks <= 0 ? null : Math.round((damage * 10) / ticks));
const seeds = seedGroups.flatMap((first) =>
  Array.from({ length: m.seed_count }, (_, i) => first + i),
);
function verifyManifest(manifest, mode) {
  assert(manifest.finished, "measurement incomplete");
  assert.equal(manifest.mode, mode);
  assert.equal(manifest.seed_count, mode === "pilot" ? 1 : 100);
  assert.deepEqual(manifest.seed_groups, seedGroups);
  assert.equal(manifest.groups.length, CONFIGS.length * VARIANTS.length * 6);
  assert.equal(manifest.baseline_checks, CONFIGS.length * 6 * 2);
  assert.deepEqual(Object.keys(manifest.configs), CONFIGS);
  assert.deepEqual(Object.keys(manifest.variants), VARIANTS);
  assert.deepEqual(manifest.snapshotCols, SNAPSHOT_COLS);
  assert.deepEqual(
    {
      commit: manifest.source.commit,
      tree: manifest.source.tree,
      input_objects: manifest.source.input_objects,
    },
    sourceObjects(),
  );
  assert.equal(manifest.source.script_sha256, sha(readFileSync(script)));
  assert.equal(manifest.source.tables, sha(JSON.stringify(defaultContent())));
  assert.equal(manifest.source.raw_sim_sha256, sha(readFileSync("packages/core/dist/sim.js")));
  assert.equal(manifest.source.raw_batch_sha256, sha(readFileSync("packages/batch/dist/batch.js")));
  const rawSim = readFileSync("packages/core/dist/sim.js", "utf8");
  const rawBatch = readFileSync("packages/batch/dist/batch.js", "utf8");
  for (const variant of VARIANTS) {
    const overlay = instrument(rawSim, rawBatch, variant);
    assert.equal(manifest.variants[variant].sim_sha256, sha(overlay.sim));
    assert.equal(manifest.variants[variant].batch_sha256, sha(overlay.batch));
    for (const prep of CONFIGS) {
      const resolved = resolveTuning(manifest.configs[prep].setup.tuning);
      assert.deepEqual(resolved.errors, []);
      assert.deepEqual(resolved.tuning, manifest.configs[prep].base_tuning);
      assert.deepEqual(
        manifest.variants[variant].tuning[prep],
        tuningChanges(resolved.tuning, variant),
      );
    }
  }
  const groups = new Map(manifest.groups.map((g) => [g.file, g]));
  assert.equal(groups.size, manifest.groups.length);
  for (const prep of CONFIGS) {
    assert.deepEqual(manifest.configs[prep].bots, botsFor(prep));
    for (const variant of VARIANTS)
      for (const bot of botsFor(prep)) {
        const file = groupFilename(prep, variant, bot),
          g = groups.get(file);
        assert(g && g.prep === prep && g.variant === variant && g.bot === bot);
        assert.equal(g.runs, manifest.seed_count * 2);
      }
  }
  return groups;
}
const groups = verifyManifest(m, here);
let repeat, repeatGroups;
if (!pilot) {
  repeat = read(".cache/357/pilot/manifest.json");
  repeatGroups = verifyManifest(repeat, "pilot");
  assert.deepEqual(repeat.source, m.source);
  assert.deepEqual(repeat.configs, m.configs);
  for (const v of VARIANTS) {
    const { elapsed_s: t1, ...a } = repeat.variants[v];
    const { elapsed_s: t2, ...b } = m.variants[v];
    assert(t1 >= 0 && t2 >= 0);
    assert.deepEqual(a, b);
  }
}
let repeatChecks = 0,
  checkedRows = 0;
const groupCache = new Map();
function loadGroup(prep, variant, bot) {
  const name = groupFilename(prep, variant, bot);
  if (groupCache.has(name)) return groupCache.get(name);
  const g = groups.get(name),
    raw = readFileSync(join(dir, name), "utf8");
  assert.equal(sha(raw), g.sha256, name + " hash");
  const rows = JSON.parse(raw);
  assert.deepEqual(
    rows.map((x) => x.run.seed),
    seeds,
    name + " seeds",
  );
  const resolved = resolveTuning({
    ...m.configs[prep].setup.tuning,
    ...m.variants[variant].tuning[prep],
  });
  assert.deepEqual(resolved.errors, []);
  const depthTab = depthTables(resolved.tuning),
    stat = compound(resolved.tuning.stat_step_percent, MAX_DEPTH);
  const enemyRows = defaultContent().enemies;
  for (const row of rows) {
    assert.equal(row.run.bot, bot);
    assert.equal(row.run.bot_seed, botSeedStr(1, bot));
    const p = row.pressure,
      r = row.run.result;
    assert.equal(p.arrivals, r.record.arrivals);
    assert.equal(p.initial_hp, p.final_hp + p.arrive_raw + p.drain_raw);
    assert.equal(p.initial_hp - Math.max(0, p.final_hp), p.arrive_effective + p.drain_effective);
    assert.equal(p.downs, r.record.downs);
    assert.equal(p.initial_hp, resolved.tuning.guild_durability);
    assert.equal(r.content_hash ?? "", resolved.contentHash);
    assert.equal(
      p.total_spent,
      r.record.loot_spent.reduce((n, x) => n + x.loot_centi, 0),
    );
    assert.equal(p.snaps.length, row.run.attack_per_minute.length);
    assert.equal(p.snaps.length, Math.trunc((r.end_tick - (r.won ? 1 : 0)) / 600) + 1);
    let previous = null;
    for (const [i, snapshot] of p.snaps.entries()) {
      const [tick, hp, arrivals, arrival, drain, peak] = snapshot;
      assert.equal(tick, i * 600);
      assert(tick <= r.end_tick && hp > 0 && hp + arrival + drain === p.initial_hp);
      if (previous)
        assert(
          arrival >= previous[3] &&
            drain >= previous[4] &&
            arrivals >= previous[2] &&
            peak >= previous[5],
        );
      previous = snapshot;
    }
    assert(p.skipped_sum <= p.eligible_sum && p.eligible_sum <= p.inside_sum);
    assert(
      p.peak_wave300 <= p.peak_wave600 &&
        p.peak_wave600 <= p.peak_all600 &&
        p.max_arrivals_tick <= p.arrivals,
    );
    assert(p.siege_seconds25 <= p.siege_seconds10 && p.siege_seconds10 <= p.samples);
    for (const t of row.targets) {
      // Nest opening precedes depth updates on its tick; verify HP separately
      // from the probe. Hikui HP and rewards derive from the recorded tier.
      let expectedHp, rewardScore, rewardLoot;
      if (t.kind === "small_nest" || t.kind === "nest") {
        const depthBeforeOpen = Math.min(
          MAX_DEPTH,
          r.record.depth_ticks.filter((tick) => tick < t.opened).length,
        );
        expectedHp =
          t.kind === "small_nest"
            ? resolved.tuning.small_nest_hp
            : Math.trunc((resolved.tuning.nest_base_hp * stat[depthBeforeOpen]) / 1000);
        rewardScore = resolved.tuning.nest_score;
        rewardLoot = 0;
      } else {
        const kind = enemyRows.find((e) => e.name === t.kind);
        assert(kind);
        expectedHp = Math.max(
          1,
          atTier(depthTab, t.tier, kind.hp) * (variant === "apex-hp-double" ? 2 : 1),
        );
        rewardScore = atTier(depthTab, t.tier, resolved.tuning.apex_score);
        rewardLoot = atTier(depthTab, t.tier, resolved.tuning.apex_loot * 100);
      }
      assert.equal(t.hp, expectedHp);
      assert.equal(t.reward_score, t.kill ? rewardScore : 0);
      assert.equal(t.reward_loot_centi, t.kill ? rewardLoot : 0);
      assert.equal(t.remaining + t.effective, t.hp);
      assert.equal(t.first === null, t.effective === 0);
      assert.equal(t.kill !== null, t.remaining === 0);
      if (t.first) assert(t.first.tick >= t.opened && t.first.tick <= r.end_tick);
      if (t.kill) assert(t.kill.tick >= t.first.tick && t.kill.tick <= r.end_tick);
    }
    assert.equal(
      row.targets.reduce((n, t) => n + t.reward_score, 0),
      r.score_nests + r.score_apex,
    );
    assert.equal(
      row.targets.filter((t) => t.kill && ["small_nest", "nest"].includes(t.kind)).length,
      r.nests_destroyed,
    );
    assert.equal(
      row.targets.filter((t) => t.kill && !["small_nest", "nest"].includes(t.kind)).length,
      r.apex_kills,
    );
  }
  if (repeat) {
    const bytes = readFileSync(join(".cache/357/pilot", name), "utf8");
    assert.equal(sha(bytes), repeatGroups.get(name).sha256);
    const sample = JSON.parse(bytes);
    assert.deepEqual(
      sample.map((x) => x.run.seed),
      seedGroups,
    );
    for (const row of sample) {
      assert.deepEqual(
        row,
        rows.find((x) => x.run.seed === row.run.seed),
        name + " pilot reproduction",
      );
      repeatChecks++;
    }
  }
  checkedRows += rows.length;
  groupCache.set(name, rows);
  return rows;
}

const columns = {
  common: [
    "bot",
    "runs",
    "won",
    "score_p10",
    "score_p50",
    "score_p90",
    "length_tick_p10",
    "length_tick_p50",
    "length_tick_p90",
    "depth_p50",
    "hikui_kills_p50",
    "quiet_tick_p50",
    "max_commands_per_minute_p50",
    "cap_rejections",
  ],
  pressure: [
    "bot",
    "arrivals_p50",
    "arrivals_p90",
    "zero_arrivals_n",
    "arrival_weight_milli_p50",
    "max_arrivals_tick_p90",
    "arrive_raw_p50",
    "arrive_raw_p90",
    "arrival_overkill_p90",
    "drain_raw_p50",
    "arrive_effective_permille_p50",
    "arrive_effective_permille_p90",
    "drain_effective_permille_p50",
    "arrive_effective_dps_p50",
    "drain_effective_dps_p50",
    "near_wave_hits_p50",
    "near_wave_raw_damage_p50",
    "peak_wave600_p10",
    "peak_wave600_p50",
    "peak_wave600_p90",
    "peak_wave300_p50",
    "peak_all600_p50",
    "peak_wave_hp600_p50",
    "peak_weight_milli600_p50",
    "mean_wave600_p50",
    "mean_wave_hp600_p50",
    "wave_sampled_runs",
    "eligible_per_wave_sample_permille_p50",
    "inside_per_sample_p50",
    "wave_samples_total",
    "inside_samples_total",
    "eligible_samples_total",
    "skipped_eligible_sample_total",
    "siege10_n",
    "siege10_fell_n",
    "siege10_fell_delay_p10",
    "siege10_fell_delay_p50",
    "siege10_fell_delay_p90",
    "siege10_won_n",
    "siege10_followup_tick_p50",
    "siege10_sampled_seconds_above_p50",
    "siege10_after_sample_fraction_permille_p50",
    "siege10_hp_permille_at_start_p50",
    "siege10_positive_duration_n",
    "siege10_arrive_dps_after_p50",
    "siege10_drain_dps_after_p50",
    "siege25_n",
    "siege25_fell_n",
    "siege25_fell_delay_p50",
    "siege25_won_n",
    "siege25_followup_tick_p50",
    "siege25_sampled_seconds_above_p50",
    "total_spent_centi_p50",
    "downs_p50",
    "ally_damage_raw_p50",
  ],
  target_light: [
    "bot",
    "type",
    "opened",
    "hit",
    "killed",
    "hit_unfinished",
    "open_to_hit_tick_p50",
    "open_to_kill_tick_p50",
    "hit_to_kill_tick_p50",
    "hit_to_kill_tick_p90",
  ],
  target_detail: [
    "bot",
    "type",
    "opened",
    "hit",
    "killed",
    "hit_unfinished",
    "initial_hp_p50",
    "open_to_hit_tick_p50",
    "open_to_kill_tick_p50",
    "hit_to_kill_tick_p10",
    "hit_to_kill_tick_p50",
    "hit_to_kill_tick_p90",
    "hit_censored_exposure_tick_p50",
    "first_spent_centi_p50",
    "first_nominal_aps_p50",
    "first_alive_p50",
    "kill_spent_centi_p50",
    "kill_nominal_aps_p50",
    "kill_alive_p50",
    "engagement_downs_p50",
    "engagement_ally_damage_raw_p50",
    "engagement_guild_loss_p50",
    "reward_score_p50",
    "reward_loot_centi_p50",
    "reward_depth_centi_p50",
  ],
  // One row per compared bot; each cell is [n,p10,p50,p90,+,=,-].
  paired: [
    "bot",
    "score",
    "length_tick",
    "peak_wave600",
    "arrive_effective_permille",
    "drain_effective_permille",
  ],
  strategy: [
    "right_bot",
    "score_n_p10_p50_p90_up_equal_down",
    "length_n_p10_p50_p90_up_equal_down",
  ],
  minutes: [
    "bot",
    "minute_start",
    "n_pre_step",
    "hp_permille_p50",
    "arrive_cumulative_permille_p50",
    "drain_cumulative_permille_p50",
    "wave_peak_so_far_p50",
  ],
  paired_minutes: [
    "bot",
    "minute_start",
    "n_both_pre_step",
    "hp_permille_delta_p50",
    "wave_peak_so_far_delta_p50",
  ],
  top: ["bot", "top_score_seeds_including_ties"],
};
const metrics = ["score", "length_tick"];
const types = ["small_nest", "nest", "fortress", "heavy", "boss"];
const detailed = new Set(["base", "nest-hp-double", "apex-hp-double"]);
function pairFields(f) {
  return [f.delta.n, f.delta.p10, f.delta.p50, f.delta.p90, f.up, f.equal, f.down];
}
const arrPct = (x) => pct(x.pressure.arrive_effective, x.pressure.initial_hp);
const drainPct = (x) => pct(x.pressure.drain_effective, x.pressure.initial_hp);
function pressureRow(bot, rows) {
  const pm = (f, p = 50) => dist(rows.map(f), p);
  const p = (k, q = 50) => pm((x) => x.pressure[k], q);
  const selected = (key) => rows.filter((x) => x.pressure[key] !== null);
  const s10 = selected("siege10"),
    s25 = selected("siege25");
  const falls = (ss) => ss.filter((x) => !x.run.result.won);
  const duration = (x, key) => x.run.result.end_tick - x.pressure[key].tick;
  const n10 = falls(s10),
    n25 = falls(s25);
  const delay = (ss, key, q) =>
    dist(
      ss.map((x) => duration(x, key)),
      q,
    );
  const after = (key) =>
    dist(
      s10
        .map((x) => roundRate(x.pressure[key] - x.pressure.siege10[key], duration(x, "siege10")))
        .filter((v) => v !== null),
    );
  return [
    bot,
    p("arrivals"),
    p("arrivals", 90),
    rows.filter((x) => x.pressure.arrivals === 0).length,
    p("arrival_weight"),
    p("max_arrivals_tick", 90),
    p("arrive_raw"),
    p("arrive_raw", 90),
    pm((x) => x.pressure.arrive_raw - x.pressure.arrive_effective, 90),
    p("drain_raw"),
    pm(arrPct),
    pm(arrPct, 90),
    pm(drainPct),
    pm((x) => roundRate(x.pressure.arrive_effective, x.run.result.end_tick) || 0),
    pm((x) => roundRate(x.pressure.drain_effective, x.run.result.end_tick) || 0),
    p("near_hits"),
    p("near_damage"),
    p("peak_wave600", 10),
    p("peak_wave600"),
    p("peak_wave600", 90),
    p("peak_wave300"),
    p("peak_all600"),
    p("peak_wave_hp600"),
    p("peak_weight600"),
    pm((x) => Math.round(x.pressure.wave_sum / x.pressure.samples)),
    pm((x) => Math.round(x.pressure.wave_hp_sum / x.pressure.samples)),
    rows.filter((x) => x.pressure.wave_sum > 0).length,
    dist(
      rows
        .filter((x) => x.pressure.wave_sum > 0)
        .map((x) => pct(x.pressure.eligible_sum, x.pressure.wave_sum)),
    ),
    pm((x) => Math.round(x.pressure.inside_sum / x.pressure.samples)),
    rows.reduce((s, x) => s + x.pressure.wave_sum, 0),
    rows.reduce((s, x) => s + x.pressure.inside_sum, 0),
    rows.reduce((s, x) => s + x.pressure.eligible_sum, 0),
    rows.reduce((s, x) => s + x.pressure.skipped_sum, 0),
    s10.length,
    n10.length,
    delay(n10, "siege10", 10),
    delay(n10, "siege10"),
    delay(n10, "siege10", 90),
    s10.length - n10.length,
    delay(s10, "siege10"),
    dist(s10.map((x) => x.pressure.siege_seconds10)),
    dist(
      s10.map((x) =>
        pct(x.pressure.siege_seconds10, x.pressure.samples - x.pressure.siege10.tick / 10),
      ),
    ),
    dist(s10.map((x) => pct(x.pressure.siege10.hp, x.pressure.initial_hp))),
    s10.filter((x) => duration(x, "siege10") > 0).length,
    after("arrive_effective"),
    after("drain_effective"),
    s25.length,
    n25.length,
    delay(n25, "siege25"),
    s25.length - n25.length,
    delay(s25, "siege25"),
    dist(s25.map((x) => x.pressure.siege_seconds25)),
    p("total_spent"),
    p("downs"),
    p("ally_damage"),
  ];
}
function targetRows(bot, rows, detail) {
  const t = rows.flatMap((x) =>
    x.targets.map((target) => ({ ...target, end: x.run.result.end_tick })),
  );
  const out = [];
  for (const type of types) {
    const all = t.filter((x) => x.kind === type);
    if (!all.length) continue;
    const hit = all.filter((x) => x.first),
      killed = all.filter((x) => x.kill),
      unfinished = hit.filter((x) => !x.kill);
    const hitDelay = dist(hit.map((x) => x.first.tick - x.opened));
    const killDelay = dist(killed.map((x) => x.kill.tick - x.opened));
    const fight = (q) =>
      dist(
        killed.map((x) => x.kill.tick - x.first.tick),
        q,
      );
    if (!detail) {
      out.push([
        bot,
        type,
        all.length,
        hit.length,
        killed.length,
        unfinished.length,
        hitDelay,
        killDelay,
        fight(),
        fight(90),
      ]);
      continue;
    }
    out.push([
      bot,
      type,
      all.length,
      hit.length,
      killed.length,
      unfinished.length,
      dist(all.map((x) => x.hp)),
      hitDelay,
      killDelay,
      fight(10),
      fight(),
      fight(90),
      dist(unfinished.map((x) => x.end - x.first.tick)),
      dist(hit.map((x) => x.first.spent)),
      dist(hit.map((x) => x.first.nominal)),
      dist(hit.map((x) => x.first.active)),
      dist(killed.map((x) => x.kill.spent)),
      dist(killed.map((x) => x.kill.nominal)),
      dist(killed.map((x) => x.kill.active)),
      dist(killed.map((x) => x.kill.downs)),
      dist(killed.map((x) => x.kill.ally_damage)),
      dist(killed.map((x) => x.kill.guild_loss)),
      dist(killed.map((x) => x.reward_score)),
      dist(killed.map((x) => x.reward_loot_centi)),
      dist(killed.map((x) => x.depth_gain)),
    ]);
  }
  return out;
}
function minuteRows(bot, rows) {
  const result = [bot, [], [], [], [], [], []];
  for (let i = 0; i < 15; i++) {
    const vals = rows.flatMap((x) =>
      x.pressure.snaps[i] === undefined ? [] : [{ p: x.pressure, s: x.pressure.snaps[i] }],
    );
    if (!vals.length) break;
    result[1].push(i);
    result[2].push(vals.length);
    result[3].push(dist(vals.map((x) => pct(x.s[1], x.p.initial_hp))));
    result[4].push(dist(vals.map((x) => pct(x.s[3], x.p.initial_hp))));
    result[5].push(dist(vals.map((x) => pct(x.s[4], x.p.initial_hp))));
    result[6].push(dist(vals.map((x) => x.s[5])));
  }
  return result;
}
function pairedMinutes(bot, left, right) {
  const result = [bot, [], [], [], []];
  assert.equal(left.length, right.length);
  for (let i = 0; i < 15; i++) {
    const pairs = right.flatMap((r, j) => {
      const l = left[j];
      assert.equal(l.run.seed, r.run.seed);
      const a = l.pressure.snaps[i],
        b = r.pressure.snaps[i];
      return !a || !b
        ? []
        : [
            {
              hp: pct(b[1], r.pressure.initial_hp) - pct(a[1], l.pressure.initial_hp),
              peak: b[5] - a[5],
            },
          ];
    });
    if (!pairs.length) break;
    result[1].push(i);
    result[2].push(pairs.length);
    result[3].push(dist(pairs.map((x) => x.hp)));
    result[4].push(dist(pairs.map((x) => x.peak)));
  }
  return result;
}
function cfgFor(prep, variant, first) {
  const c = m.configs[prep],
    overrides = m.variants[variant].tuning[prep];
  return {
    bots: c.bots,
    seed_start: first,
    seed_count: m.seed_count,
    bot_seed: 1,
    setup: { ...c.setup, tuning: { ...c.setup.tuning, ...overrides } },
  };
}
function inputFor(prep, variant, first, rows) {
  // Use the usual balance input validator in memory. For an isolated source
  // overlay the SHA in that temporary header is only the *base* commit;
  // explicitly label the actual experiment code before producing the report.
  // No raw production-code-labelled file of a changed-code experiment is kept.
  const h = { config: cfgFor(prep, variant, first), code_version: m.source.commit };
  const input = parseBalanceRuns(
    formatRunsJsonl(
      h,
      rows.map((x) => x.run),
    ),
  );
  if (["apex-hp-double", "enemy-hit-double"].includes(variant))
    input.header.code_version = `experiment on ${m.source.commit}: ${variant}, sim SHA256 ${m.variants[variant].sim_sha256}`;
  return input;
}
function sourceFor(variant) {
  return ["apex-hp-double", "enemy-hit-double"].includes(variant) ? variant : "base";
}
function example(x) {
  const p = x.pressure,
    r = x.run.result;
  const firstTarget = x.targets
    .filter((t) => t.kill)
    .sort((a, b) => a.kill.tick - b.kill.tick || a.id - b.id)[0];
  return {
    seed: x.run.seed,
    bot: x.run.bot,
    hash: r.hash,
    content_hash: r.content_hash ?? null,
    score: r.score,
    end_tick: r.end_tick,
    won: r.won,
    depth: r.depth,
    apex_kills: r.apex_kills,
    peak_wave600: p.peak_wave600,
    arrive_effective: p.arrive_effective,
    drain_effective: p.drain_effective,
    siege10: p.siege10?.tick ?? null,
    first_killed_target:
      firstTarget === undefined
        ? null
        : {
            kind: firstTarget.kind,
            id: firstTarget.id,
            tier: firstTarget.tier,
            initial_hp: firstTarget.hp,
            opened: firstTarget.opened,
            first_hit: firstTarget.first.tick,
            killed: firstTarget.kill.tick,
            reward_score: firstTarget.reward_score,
            reward_loot_centi: firstTarget.reward_loot_centi,
          },
  };
}

const cases = [];
mkdirSync(join(dir, "common"), { recursive: true });
for (const prep of CONFIGS) {
  // Only one preparation's full raw groups are held at a time.
  const bots = botsFor(prep),
    prepAll = {};
  for (const variant of VARIANTS)
    prepAll[variant] = bots.map((bot) => loadGroup(prep, variant, bot));
  for (const first of seedGroups) {
    const subset = (v) =>
      prepAll[v].map((rs) =>
        rs.filter((x) => x.run.seed >= first && x.run.seed < first + m.seed_count),
      );
    const baseline = subset("base"),
      bInput = inputFor(prep, "base", first, baseline.flat());
    for (const variant of VARIANTS) {
      const rows = subset(variant);
      const cInput = inputFor(prep, variant, first, rows.flat());
      const report =
        variant === "base"
          ? buildBalanceReport(bInput, bots[0])
          : buildBalanceReport(bInput, bots[0], cInput);
      const one = report.candidate ?? report.baseline;
      const common = one.bots.map((b) => {
        const d = b.metrics;
        return [
          b.bot,
          b.runs,
          b.won,
          d.score.p10,
          d.score.p50,
          d.score.p90,
          d.length_tick.p10,
          d.length_tick.p50,
          d.length_tick.p90,
          d.depth.p50,
          d.hikui_kills.p50,
          d.quiet_tick.p50,
          d.max_commands_per_minute.p50,
          b.cap_rejections,
        ];
      });
      const strategy = one.strategy_pairs.map((p) => [
        p.right_bot,
        pairFields(p.differences.score),
        pairFields(p.differences.length_tick),
      ]);
      const paired =
        variant === "base"
          ? []
          : report.candidate_pairs.map((p, i) => {
              const left = baseline[i],
                right = rows[i];
              assert.equal(left.length, right.length);
              const delta = (f) =>
                signed(
                  right.map((x, j) => {
                    assert.equal(x.run.seed, left[j].run.seed);
                    return f(x) - f(left[j]);
                  }),
                );
              return [
                p.left_bot,
                ...metrics.map((k) => pairFields(p.differences[k])),
                delta((x) => x.pressure.peak_wave600),
                delta(arrPct),
                delta(drainPct),
              ];
            });
      const pressure = rows.map((r, i) => pressureRow(bots[i], r));
      const targets = rows.flatMap((r, i) => targetRows(bots[i], r, detailed.has(variant)));
      const minutes = rows.map((r, i) => minuteRows(bots[i], r));
      const paired_minutes =
        variant === "base" ? [] : rows.map((r, i) => pairedMinutes(bots[i], baseline[i], r));
      const best = bots.map((bot) => [bot, 0]);
      let tied = 0;
      for (let i = 0; i < m.seed_count; i++) {
        const high = Math.max(...rows.map((r) => r[i].run.result.score));
        const winners = rows
          .map((r, j) => (r[i].run.result.score === high ? j : -1))
          .filter((j) => j >= 0);
        if (winners.length > 1) tied++;
        for (const j of winners) best[j][1]++;
      }
      const rich = rows[bots.indexOf("skilled_human")];
      const sort = [...rich].sort(
        (a, b) => a.run.result.score - b.run.result.score || a.run.seed - b.run.seed,
      );
      const examples = {
        ...(variant === "base" || prep === "goddess-loot600"
          ? { median_skilled_human: example(sort[Math.ceil(sort.length / 2) - 1]) }
          : {}),
        peak_wave: example(
          rows
            .flat()
            .sort(
              (a, b) =>
                b.pressure.peak_wave600 - a.pressure.peak_wave600 ||
                a.run.seed - b.run.seed ||
                bots.indexOf(a.run.bot) - bots.indexOf(b.run.bot),
            )[0],
        ),
      };
      if (variant !== "base" && prep === "goddess-loot600") {
        const left = baseline[bots.indexOf("skilled_human")],
          right = rich;
        const pairs = right
          .map((b, i) => ({ a: left[i], b, delta: b.run.result.score - left[i].run.result.score }))
          .sort((x, y) => x.delta - y.delta || x.a.run.seed - y.a.run.seed);
        examples.skilled_human_low_delta = {
          base: example(pairs[0].a),
          candidate: example(pairs[0].b),
        };
        examples.skilled_human_high_delta = {
          base: example(pairs.at(-1).a),
          candidate: example(pairs.at(-1).b),
        };
      }
      const commonFile = `${prep}--${variant}--${first}.json`;
      const bytes = JSON.stringify(report, null, 2) + "\n";
      writeFileSync(join(dir, "common", commonFile), bytes);
      if (prep === "goddess-loot600" && variant === "base")
        writeFileSync(
          join(dir, "common", `${prep}--${variant}--${first}.txt`),
          formatBalanceReport(report),
        );
      // Table contract checked so a newly added column cannot shift older values.
      for (const [name, data] of Object.entries({
        common,
        pressure,
        targets,
        minutes,
        strategy,
        paired,
        paired_minutes,
        top: best,
      })) {
        const cols =
          name === "targets"
            ? columns[detailed.has(variant) ? "target_detail" : "target_light"]
            : columns[name];
        for (const line of data) assert.equal(line.length, cols.length, name + " column count");
      }
      cases.push({
        name: `${prep}--${variant}--${first}`,
        role: variant === "base" ? "baseline" : "candidate",
        source: sourceFor(variant),
        config: {
          setup_ref: prep,
          tuning_overrides: m.variants[variant].tuning[prep],
          variant,
          bots,
          seed_start: first,
          seed_count: m.seed_count,
          bot_seed: 1,
        },
        sample_count: m.seed_count * bots.length,
        bot_seeds: Object.fromEntries(bots.map((b) => [b, botSeedStr(1, b)])),
        evidence: Object.fromEntries(
          bots.map((b) => [b, groups.get(groupFilename(prep, variant, b)).sha256]),
        ),
        common_report: {
          file: commonFile,
          sha256: sha(bytes),
          changed_conditions: report.changed_conditions ?? [],
        },
        metrics: {
          common,
          pressure,
          minutes,
          targets_kind: detailed.has(variant) ? "target_detail" : "target_light",
          targets,
          strategy,
          paired,
          paired_minutes,
          top: best,
          tied_top_seeds: tied,
        },
        examples,
      });
    }
  }
  groupCache.clear();
}
assert.equal(checkedRows, CONFIGS.length * VARIANTS.length * 6 * 2 * m.seed_count);
if (!pilot) assert.equal(repeatChecks, CONFIGS.length * VARIANTS.length * 6 * 2);

const base = {
  kind: "main",
  ...m.source,
  tables: m.source.tables.slice(0, 16),
  tables_sha256: m.source.tables,
  observer_sim_sha256: m.variants.base.sim_sha256,
  observer_batch_sha256: m.variants.base.batch_sha256,
};
const sources = { base };
for (const variant of ["enemy-hit-double", "apex-hp-double"])
  sources[variant] = {
    ...base,
    kind: "experiment",
    base_commit: base.commit,
    base_tree: base.tree,
    overlay:
      variant === "enemy-hit-double"
        ? "Only damage already calculated against adventurers is doubled in isolated sim; arrivals and enemy attributes unchanged."
        : "Only actual tier-scaled Hikui HP is doubled in isolated sim; tier multiplier, loot, score, pressure per standing Hikui unchanged.",
    candidate_sim_sha256: m.variants[variant].sim_sha256,
  };
const record = {
  measurement_format: 1,
  purpose: "ギルドへの実効圧力・包囲と、闇だまりおよび灯喰いの実際の攻略時間の要因切り分け（#357）",
  measured_at: m.finished,
  scope: pilot ? "pilot; 受入判定に使用不可" : "formal",
  sources,
  analysis: {
    script,
    script_sha256: m.source.script_sha256,
    script_git_blob: gitBlob(script),
    summary_script: summary,
    summary_sha256: sha(readFileSync(summary)),
    summary_git_blob: gitBlob(summary),
    replay_script: replayScript,
    replay_sha256: sha(readFileSync(replayScript)),
    replay_git_blob: gitBlob(replayScript),
    format:
      "通常batchのRunをそのまま収集し、共通sim balanceの解析APIで同seed比較。観測付きdistは一時コピーのみ。コード候補はbase commit＋隔離sim SHAで表示する。",
  },
  preparations: Object.fromEntries(
    CONFIGS.map((p) => [
      p,
      {
        setup: m.configs[p].setup,
        bots: botsFor(p),
        effective_base_tuning: Object.fromEntries(
          [
            "guild_durability",
            "guild_reach_range",
            "guild_damage_ratio",
            "small_nest_hp",
            "nest_base_hp",
            "apex_drain_per_second",
            "apex_overflow_drain_mult",
            "range_percent",
            "aggro_range",
            "nest_attack_range",
            "apex_hp_step_percent",
            "apex_hp_late_step_percent",
            "apex_hp_soft_tier",
            "carry_max_targets",
            "max_enemies",
          ].map((k) => [k, m.configs[p].base_tuning[k]]),
        ),
      },
    ]),
  ),
  variants: Object.fromEntries(
    VARIANTS.map((v) => [
      v,
      {
        setup_overrides_by_prep: m.variants[v].tuning,
        sim_sha256: m.variants[v].sim_sha256,
        batch_sha256: m.variants[v].batch_sha256,
      },
    ]),
  ),
  reproduction: {
    note: "commitはsources.base.commitを用意し、この記録を導入したコミットからexperimentsの3スクリプト（analysisのblob/SHAと照合）を取得する。fresh checkoutで実行。以前の.cache/357は別に保存。本番の入力ファイルは変更しない。ケースごとのsetup_refにvariantのtuning_overridesだけを適用。全botの実効bot seedはcase参照。",
    host: hostCommand,
    commands: [
      "docker compose run --rm node npm ci",
      "docker compose run --rm node npm run typecheck",
      "docker compose run --rm node node packages/batch/experiments/base-pressure.mjs pilot 4",
      "docker compose run --rm node node packages/batch/experiments/base-pressure.mjs full 7",
      "docker compose run --rm node node packages/batch/experiments/base-pressure-summary.mjs full",
    ],
    single_row:
      "docker compose run --rm node node packages/batch/experiments/base-pressure-replay.mjs <prep> <variant> <bot> <seed> （JSONのrowが元の生ログの同seedと一致することを見る。例えば members-5 base reactive 69）",
    outputs:
      ".cache/357/{pilot,full}/<prep>--<variant>--<bot>.json と manifest.json。共通レポート .cache/357/full/common/<prep>--<variant>--<seed_start>.json。記録は .cache/357/full/record.json。全ケース/ハッシュとpilot一致を検証してから最新1ファイルを更新する。",
  },
  verification: {
    distinct_runs: checkedRows,
    pilot_repeat_checks: repeatChecks,
    normal_batch_equivalence: m.baseline_checks,
    pilot_normal_equivalence: repeat?.baseline_checks ?? 0,
    workers: m.workers,
    pilot_workers: repeat?.workers ?? null,
    source_paths: srcPaths,
    measure_started: m.started,
    measure_finished: m.finished,
    invariant_checks:
      "各Runでギルド残HPと到達・灯喰い圧のraw/effective被害、記録の到達/ダウン/消費TP/各型出現と撃破/撃破点、対象HPの減少、秒サンプル数を照合。基準は通常batch全Run完全一致。集計時にも設定のcontent_hash、観測スナップショットの境界・HP・累積値、候補overlayとtuningの実際の出所、各出現対象の規則から独立算出したHPと撃破報酬（灯喰いHP倍でも報酬固定）を再照合。",
  },
  metric_notes: [
    "共通指標は #358 の解析。score・length_tick は全ラン最近順位p10/50/90、15分残ったwonは別件数。数値の増加は自動で改善ではない。ペアは同seedの右−左で [n,p10,p50,p90,+,=,-]。この記録ではペアの得点・長さと圧力の診断指標を抜粋し、他の共通指標のペア分布・各ボットの点代表例を含む全共通レポートは再生成可能。",
    "ギルド攻撃は巣発生の敵が到達時に一回だけ受ける（guild_damage_ratio×attack）、灯喰いの継続減少は毎秒。rawは過剰減少を含み、effectiveは残HP0で上限。arrival_overkillは到達分のrawとeffectiveの差。同tickに複数到達しても全体の到達処理を行うので最終tickに大きく過剰減少し得る。被害割合は初期HPの千分率・DPSは各ラン全経過tick（10tick=1秒）で割った値の中央値。到達数は0件ランの数とp90、到達由来被害比p90も残す。中央値0で少数の多数到達が隠れないため。撃破前の攻撃など0tickのDPSは0表示。",
    "包囲の代理は実座標でギルド中心から固定半径600の巣由来敵を、毎秒の攻撃処理直後・到達/灯喰い圧処理前に数えたもの。300のピークも参考。描画された位置・個数ではない。weight_milliは圧縮された敵の重み（1000=1体相当）、hpは残HP、all600は護衛や灯喰いも含む。ピーク・平均はラン単位の集計で、時間で重みづけしない。",
    "siege10/25は最初に固定半径600内の巣由来敵が10/25体以上の観測秒。診断上の目安で合否条件ではない。陥落ランだけの遅延分布と打ち切り件数、全該当ランの観測追跡時間を別に残す。包囲目安を満たした標本秒数・初回以降の標本比から一時的か持続的かを補助観察する（個々の回復局面を特定する指標ではない）。圧力の原因を示すため、開始後のeffective DPSは elapsed>0 のランのみ（siege10_positive_duration_n、同tick終了は除外）。",
    "insideは各秒の到達実半径内、eligibleはそのうちstride=0、skippedはその適格敵がmayArrive=falseの標本件数。eligible_per_wave_sample_permilleは巣由来敵の600内標本があったラン（wave_sampled_runs）における標本数の比であり、個体の到達確率ではない。極小の比が中央値の丸めで消えるため、wave/inside/eligible_samples_totalも標本の合計（時間で重みづけ）として併記する。near_wave_hits/raw_damageは固定600内で巣由来敵が冒険者に与えた攻撃の回数/計算ダメージ（過剰分や回復を含む可能性あり）。max_arrivals_tickは実到達の同tick最大数。",
    "minutesは通常batchと同じpre-step viewの毎分0..14:00、観測数nを併記。境界で負けたランの致死処理前Viewを含む。累積被害は初期HP比、ピークは直前観測までの最大値。後半の母数が減るため全ランの推移と見なさない。paired_minutesは同seedで両条件にpre-step Viewがある組だけのHP千分率とそれまでの最大滞留数の差（右−左）。",
    "targets: 開いた小さい巣/通常巣、実際に出現したfortress/heavy/bossを型ごとに集計（未出現の予告は対象外）。接敵/攻略開始は最初の正の有効HP減少（余剰配分・範囲・burstを含む）であり見た目の接触や射程内になった時刻ではない。open→hitは被弾対象だけ、open→kill, hit→killは撃破対象だけ。未被弾や未撃破をゼロ秒としない。hit_censored_exposureは未撃破の観測終了まで。nは対象数で、長く生きるランほど対象が多くなる。",
    "first/killのspentはイベント時点の累積購入TPの1/100単位、nominal_apsとaliveはそのtickの処理前の生存冒険者の名目攻撃/sと数。engagement_downs、ally_damage_raw、guild_lossは最初のダメージtickの開始から撃破イベントまでのパーティ全体の差（特定ターゲット起因としない。撃破後同tickのギルド圧処理は除く）。reward_depthはoverflow等で抑制された分を除く実際の段ゲージ加算（1/100）。巣の将来の稼ぎの効果はnest_loot_bonus、lootの直接報酬0。灯喰いはtierの実報酬。",
    "target_detail列は基準と巣HP/灯喰いHP倍の候補、他候補もtarget_lightで出現・接敵・撃破数と時間を比較。生データは全候補で同じ詳細あり。欠けた型は行なし（0件）、nullは該当母集団なし。",
    "top_score_seedsは各条件の6戦略で同seedの最高得点となった回数（同点は全てに加算し同点seed数も表示）。職・能力の組み合わせの多様性そのものではない。採用時には別途§6.3・規則02の検査を行う。",
  ],
  columns,
  cases,
  playtest: {
    status: "not_run",
    observations: [],
    decision: "採否未判定。実画面・本人の体験は別確認。",
  },
  conclusion: ["このファイルは比較結果。自動でゲームの面白さ・採否を決めない。"],
  limitations: [
    "比較候補の半分・倍は原因分離用であり推奨する本番値ではない。相互作用や未計測の別準備・能力・女神階級まで一般化しない。",
    "両群は既存のバランス調整にも使ったseed。新しい未知holdoutではない。技能層はボット代理で人間操作と同一ではない。",
    "レンダリングの拠点・図柄・群衆の押し出しは実座標と違う。ユーザーの画面印象の数値としては代理観測のみ。人間の実試遊・表示サイズの採否は未判定。",
    "既存の中核・bot・batchは本番変更なし。余剰ダメージ、敵圧、開放・職・女神の規則、ボット・測定対象の変更時に基準を更新し再検証する。全正式判定・職/能力の多様性総当たりはこの検証で代用しない。",
    "Docker利用不可のクラウドNodeで同じスクリプトを直接実行。Composeでの再計測は未実施。",
  ],
};
// Keep a small readable columnar record: numeric table rows stay on one
// line, while metadata and case boundaries are indented. Raw data and full
// common reports remain untracked.
function compactJson(value, depth = 0) {
  const indent = "  ".repeat(depth),
    child = indent + "  ";
  if (Array.isArray(value)) {
    const scalar = (x) => x === null || typeof x !== "object";
    if (
      value.every(scalar) ||
      (value.some(scalar) && value.every((x) => scalar(x) || (Array.isArray(x) && x.every(scalar))))
    )
      return JSON.stringify(value);
    return (
      "[\n" + value.map((x) => child + compactJson(x, depth + 1)).join(",\n") + "\n" + indent + "]"
    );
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value);
    if (!entries.length) return "{}";
    const line = JSON.stringify(value);
    if (line.length <= 320) return line;
    return (
      "{\n" +
      entries
        .map(([k, v]) => child + JSON.stringify(k) + ": " + compactJson(v, depth + 1))
        .join(",\n") +
      "\n" +
      indent +
      "}"
    );
  }
  return JSON.stringify(value);
}
const recordText = compactJson(record) + "\n";
writeFileSync(join(dir, "record.json"), recordText);
console.log(
  JSON.stringify({
    mode: here,
    cases: cases.length,
    distinct_runs: checkedRows,
    repeatChecks,
    record_bytes: Buffer.byteLength(recordText),
  }),
);
