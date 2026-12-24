// #356: rebuild the latest compact record, with complete cohort/pilot checks.
// The ordinary #358 balance API validates and compares the batch Run fields.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import console from "node:console";
import { buildBalanceReport, parseBalanceRuns } from "../dist/balance.js";
import { botSeedStr, distOf, formatRunsJsonl } from "../dist/index.js";
import { defaultContent, RULES_VERSION } from "@g-iolite/core";
import {
  baseCap,
  botsFor,
  caps,
  configs,
  jobCols,
  seedGroups,
  sha,
  snapCols,
  totalCols,
  setupFor,
  caseName,
  instrument,
} from "./carry-comparison.mjs";
import { sourceObjects, hostCommand } from "./base-pressure.mjs";
const read = (f) => JSON.parse(readFileSync(f, "utf8"));
const S = ".cache/356";
const script = "packages/batch/experiments/carry-comparison.mjs";
const summaryScript = "packages/batch/experiments/carry-comparison-summary.mjs";
const provenanceScript = "packages/batch/experiments/base-pressure.mjs";
const loadScript = "packages/batch/experiments/carry-load.mjs";
const loadWorker = "packages/batch/experiments/carry-load-worker.mjs";
const scriptSha = (p) => sha(readFileSync(p));
const d = (vals) => {
  const s = distOf(vals);
  return s.n ? [s.n, s.p10, s.p50, s.p90] : [0, null, null, null];
};
const ratio = (num, den) => (den > 0 ? Math.round((1000 * num) / den) : null);
const sum = (rows, i) => rows.reduce((n, j) => n + j[i], 0);
const pair = (v) => [
  ...d(v),
  v.filter((n) => n > 0).length,
  v.filter((n) => n === 0).length,
  v.filter((n) => n < 0).length,
];
const kept = (xs) => xs.filter((x) => x !== null);
const jobsTotal = (r, i) => sum(r.byJob, i);
const generated = (r) => jobsTotal(r, 1) + jobsTotal(r, 6) + r.totals[2];
const effective = (r) => r.totals[0] + r.totals[3];
const waste = (r) => ratio(generated(r) - effective(r), generated(r));
const ticks = (r) => r.run.result.end_tick + (r.run.result.won ? 0 : 1);
const perSecond = (n, r) => Math.round((10 * n) / Math.max(1, ticks(r)));
const names = (m) => m.job_names;

function load(mode, selected) {
  const dir = join(S, mode === "confirm" ? mode + "-" + selected.join("-") : mode);
  const m = read(join(dir, "manifest.json"));
  assert.equal(m.mode, mode);
  assert(m.finished);
  const source = sourceObjects();
  for (const [k, v] of Object.entries(source)) assert.deepEqual(m.source[k], v);
  assert.equal(m.scripts.measure, scriptSha(script));
  assert.equal(m.scripts.provenance, scriptSha(provenanceScript));
  assert.equal(m.probe.raw_sim_sha256, scriptSha("packages/core/dist/sim.js"));
  assert.equal(m.probe.raw_batch_sha256, scriptSha("packages/batch/dist/batch.js"));
  assert.equal(m.source.runtime, process.version);
  assert.equal(m.source.rules, RULES_VERSION);
  assert.equal(m.source.tables, sha(JSON.stringify(defaultContent())));
  assert.deepEqual(
    m.job_names,
    defaultContent().jobs.map((j) => j.name),
  );
  const patched = instrument(
    readFileSync("packages/core/dist/sim.js", "utf8"),
    readFileSync("packages/batch/dist/batch.js", "utf8"),
  );
  assert.equal(m.probe.sim_sha256, sha(patched.sim));
  assert.equal(m.probe.batch_sha256, sha(patched.batch));
  assert.deepEqual(m.seed_groups, seedGroups);
  assert.deepEqual(m.jobCols, jobCols);
  assert.deepEqual(m.totalCols, totalCols);
  assert.deepEqual(m.snapCols, snapCols);
  assert.equal(m.seed_count, mode === "pilot" ? 1 : mode === "explore" ? 10 : 100);
  const expected = configs.flatMap((prep) =>
    (mode === "confirm" ? (baseCap(prep) === 8 ? [8] : [0, ...selected]) : caps).map((cap) => ({
      prep,
      cap,
    })),
  );
  assert.equal(m.cases.length, expected.length);
  const expectedSeeds = seedGroups.flatMap((start) =>
    Array.from({ length: m.seed_count }, (_, i) => start + i),
  );
  const data = new Map();
  let probes = 0;
  for (const [i, { prep, cap, setup, file, sha256, runs }] of m.cases.entries()) {
    assert.deepEqual({ prep, cap }, expected[i]);
    assert.equal(file, caseName(prep, cap) + ".json");
    const cfg = m.configs[prep];
    assert.deepEqual(cfg.bots, botsFor(prep));
    assert.deepEqual(cfg.setup, read("packages/batch/configs/" + prep + ".json").setup);
    assert.deepEqual(setup, setupFor(cfg.setup, prep, cap));
    const bytes = readFileSync(join(dir, file));
    assert.equal(sha(bytes), sha256);
    const rows = JSON.parse(bytes);
    assert.equal(rows.length, runs);
    assert.equal(runs, expectedSeeds.length * cfg.bots.length);
    let at = 0;
    for (const bot of cfg.bots)
      for (const seed of expectedSeeds) {
        const r = rows[at++];
        assert.equal(r.run.bot, bot);
        assert.equal(r.run.seed, seed);
        assert.equal(r.run.bot_seed, botSeedStr(1, bot));
        assert.equal(r.byJob.length, names(m).length);
        assert(r.byJob.every((j) => j.length === jobCols.length));
        assert.equal(r.totals.length, totalCols.length);
        assert.equal(r.snapshots.length, r.run.attack_per_minute.length);
        assert(r.snapshots.every((s) => s.length === snapCols.length));
        assert.equal(jobsTotal(r, 2) + jobsTotal(r, 4) + jobsTotal(r, 7), r.totals[0]);
        assert.equal(jobsTotal(r, 12), r.totals[9]);
        assert.equal(jobsTotal(r, 1), jobsTotal(r, 2) + jobsTotal(r, 4) + jobsTotal(r, 10));
        assert.equal(r.totals[4], r.run.result.record.spawned);
        assert(generated(r) >= effective(r));
        assert(r.snapshots.flat().every((n) => Number.isSafeInteger(n) && n >= 0));
        if (cap === 0) assert.equal(jobsTotal(r, 3) + jobsTotal(r, 4), 0);
        probes++;
      }
    data.set(caseName(prep, cap), { setup, rows, file, sha256 });
  }
  assert.equal(m.parity_checks, m.cases.length * 6 * 2);
  return { m, data, dir, probes };
}
function overlap(small, large) {
  let checked = 0;
  for (const [key, g] of large.data) {
    const x = small.data.get(key);
    assert(x);
    const values = new Map(x.rows.map((r) => [r.run.bot + ":" + r.run.seed, r]));
    for (const r of g.rows) {
      const old = values.get(r.run.bot + ":" + r.run.seed);
      if (old) {
        assert.deepEqual(old, r, "different probe result across runs: " + key);
        checked++;
      }
    }
  }
  assert.equal(checked, large.data.size * 6 * 2 * small.m.seed_count);
  return checked;
}
function cohort(x, prep, cap, first) {
  const g = x.data.get(caseName(prep, cap)),
    rows = g.rows.filter((r) => r.run.seed >= first && r.run.seed < first + x.m.seed_count);
  const header = {
    code_version: x.m.source.commit,
    config: {
      setup: g.setup,
      bots: botsFor(prep),
      seed_start: first,
      seed_count: x.m.seed_count,
      bot_seed: 1,
    },
  };
  const input = parseBalanceRuns(
    formatRunsJsonl(
      header,
      rows.map((r) => r.run),
    ),
  );
  return { g, rows, input };
}
// Pre-step observations: exclude exact-boundary losses (even though the
// preceding View is available) in survivor comparisons. No terminal View.
export function survivingSnapshot(r, minute) {
  return r.run.result.end_tick > minute * 600 ? r.snapshots[minute] : undefined;
}
function metrics(m, rows) {
  const played = rows.map((r) => r.run.result),
    fn = (f) => d(rows.map(f));
  const attack = Object.fromEntries(
    names(m).map((j, i) => {
      const col = (k) =>
        sum(
          rows.map((r) => r.byJob[i]),
          k,
        );
      const attacks = col(0);
      const active = rows.filter((r) => r.byJob[i].some((v) => v > 0));
      return [
        j,
        {
          active_runs: active.length,
          primary_hits: col(0),
          primary_generated: col(1),
          primary_effective: col(2),
          carry_hits: col(3),
          carry_effective: col(4),
          splash_hits: col(5),
          splash_generated: col(6),
          splash_effective: col(7),
          overflow_hits: col(8),
          overflow_at_cap: col(9),
          waste_permille: ratio(col(10), col(1)),
          carry_effective_per_1000_primary: ratio(col(4), col(1)),
          carry_hits_per_1000_primary_hits: ratio(col(3), attacks),
          nest_hits: col(11),
          nest_effective: col(12),
          heal_requested: col(13),
        },
      ];
    }),
  );
  const targets = Object.fromEntries(
    ["fortress", "heavy", "boss"].map((kind) => {
      const appeared = played.flatMap((r) =>
        r.record.apexes.filter((a) => a.kind === kind && a.appear_tick >= 0),
      );
      const killed = appeared.filter((a) => a.kill_tick >= 0);
      return [
        kind,
        {
          appeared: appeared.length,
          killed: killed.length,
          appear_to_kill_ticks: d(killed.map((a) => a.kill_tick - a.appear_tick)),
        },
      ];
    }),
  );
  const snapshots = [1, 2, 3, 5, 8, 12, 14].map((minute) => {
    const ss = rows.map((r) => survivingSnapshot(r, minute)).filter(Boolean);
    return [minute, ss.length, ...snapCols.map((_, i) => d(ss.map((s) => s[i]))[2])];
  });
  return {
    won: played.filter((r) => r.won).length,
    fell_tick: d(played.filter((r) => !r.won).map((r) => r.fell_tick)),
    kills: fn((r) => r.run.result.kills),
    spawned: fn((r) => r.totals[4]),
    spawn_hp_per_second: fn((r) => perSecond(r.totals[5], r)),
    effective_enemy_hp_per_second: fn((r) => perSecond(effective(r), r)),
    effective_enemy_hp_over_spawn_hp_permille: d(
      kept(rows.map((r) => ratio(effective(r), r.totals[5]))),
    ),
    primary_hits_per_second: fn((r) => perSecond(jobsTotal(r, 0), r)),
    primary_waste_permille: d(kept(rows.map((r) => ratio(jobsTotal(r, 10), jobsTotal(r, 1))))),
    all_damage_waste_permille: d(kept(rows.map(waste))),
    carry_hits: fn((r) => jobsTotal(r, 3)),
    carry_hp_per_second: fn((r) => perSecond(jobsTotal(r, 4), r)),
    overflow_at_cap_hits: fn((r) => jobsTotal(r, 9)),
    enemy_arrivals: fn((r) => r.run.result.record.arrivals),
    downs: fn((r) => r.run.result.record.downs),
    arrival_hp_loss: fn((r) => r.totals[7]),
    apex_drain_hp_loss: fn((r) => r.totals[8]),
    nest_hp_loss: fn((r) => r.totals[9]),
    apex_hp_loss: fn((r) => r.totals[10]),
    nest_kills: fn((r) => r.run.result.nests_destroyed),
    apex_types: targets,
    snapshots,
    by_job: attack,
  };
}
function topScores(rows, bots, seeds) {
  const counts = Object.fromEntries(bots.map((b) => [b, 0]));
  let ties = 0;
  for (const seed of seeds) {
    const rs = rows.filter((r) => r.run.seed === seed);
    assert.equal(rs.length, bots.length);
    const max = Math.max(...rs.map((r) => r.run.result.score)),
      top = rs.filter((r) => r.run.result.score === max);
    if (top.length > 1) ties++;
    for (const r of top) counts[r.run.bot]++;
  }
  return { counts, ties };
}
const compactDist = (v) => (v.n ? [v.n, v.p10, v.p50, v.p90] : [0, null, null, null]);
const compactPair = (v) => [...compactDist(v.delta), v.up, v.equal, v.down];
function makeCases(x) {
  const cases = [];
  for (const { prep, cap } of x.m.cases)
    for (const first of seedGroups) {
      const candidate = cohort(x, prep, cap, first),
        baseline = cohort(x, prep, baseCap(prep), first);
      const bots = botsFor(prep);
      const fullReport = buildBalanceReport(
        baseline.input,
        bots[0],
        cap === baseCap(prep) ? undefined : candidate.input,
      );
      const common = fullReport.candidate ?? fullReport.baseline;
      const commonFile = caseName(prep, cap) + "--" + first + "--common.json";
      const reportBytes = JSON.stringify(fullReport);
      writeFileSync(join(x.dir, commonFile), reportBytes);
      const one = (rows, bot) => rows.filter((r) => r.run.bot === bot);
      const pairs =
        cap === baseCap(prep)
          ? undefined
          : fullReport.candidate_pairs.map((p) => {
              const a = one(baseline.rows, p.right_bot),
                b = one(candidate.rows, p.right_bot);
              const delta = (f) => pair(a.map((r, i) => f(b[i]) - f(r)));
              const scoreGap = (rows, ref) =>
                rows.map((r, i) => r.run.result.score - ref[i].run.result.score);
              const guard = one(candidate.rows, bots[0]),
                oldGuard = one(baseline.rows, bots[0]);
              for (let i = 0; i < a.length; i++) assert.equal(a[i].run.seed, b[i].run.seed);
              const g0 = scoreGap(a, oldGuard),
                g1 = scoreGap(b, guard);
              return {
                bot: p.right_bot,
                score_delta: compactPair(p.differences.score),
                length_delta: compactPair(p.differences.length_tick),
                depth_delta: compactPair(p.differences.depth),
                hikui_kills_delta: compactPair(p.differences.hikui_kills),
                kills_delta: delta((r) => r.run.result.kills),
                guard_score_margin_change: pair(g1.map((v, i) => v - g0[i])),
                enemy_hp_survivor_pairs: [1, 2, 3, 5, 8, 12, 14].map((minute) => {
                  const both = a.flatMap((r, i) => {
                    const lo = survivingSnapshot(r, minute),
                      hi = survivingSnapshot(b[i], minute);
                    return lo && hi ? [hi[1] - lo[1]] : [];
                  });
                  return [minute, ...pair(both)];
                }),
                examples: p.score_delta_examples,
              };
            });
      const within = common.strategy_pairs.map((p) => ({
        bot: p.right_bot,
        score_margin: compactPair(p.differences.score),
        length_margin: compactPair(p.differences.length_tick),
      }));
      cases.push({
        name: caseName(prep, cap) + "--" + first,
        role: cap === baseCap(prep) ? "baseline" : "candidate",
        source: "base",
        config: {
          prep,
          carry_max_targets: cap,
          bots,
          seed_start: first,
          seed_count: x.m.seed_count,
          bot_seed: 1,
        },
        sample_count: candidate.rows.length,
        bot_seeds: Object.fromEntries(common.bots.map((b) => [b.bot, b.bot_seed])),
        reproduction: "node " + script + " replay 1 " + prep + " " + cap + " <bot> <seed>",
        evidence: {
          file: candidate.g.file,
          sha256: candidate.g.sha256,
          common_report_file: commonFile,
          common_report_sha256: sha(reportBytes),
        },
        metrics: common.bots.map((b) => ({
          bot: b.bot,
          common: Object.fromEntries(
            Object.entries(b.metrics).map(([k, v]) => [k, compactDist(v)]),
          ),
          ...metrics(x.m, one(candidate.rows, b.bot)),
          score_examples: b.score_examples,
        })),
        guard_comparison: within,
        top_score_seeds: topScores(
          candidate.rows,
          bots,
          Array.from({ length: x.m.seed_count }, (_, i) => first + i),
        ),
        ...(pairs ? { pairs } : {}),
      });
    }
  return cases;
}
const explorationCols = [
  "bot",
  "score_p10",
  "score_p50",
  "score_p90",
  "length_p50",
  "depth_p50",
  "hikui_kills_p50",
  "kills_p50",
  "waste_permille_p50",
  "carry_hits_p50",
  "overflow_at_cap_hits_p50",
  "effective_enemy_hp_per_second_p50",
];
const commonCols = [
  "score",
  "length_tick",
  "depth",
  "hikui_kills",
  "quiet_tick",
  "max_commands_per_minute",
];
const metricCols = [
  "fell_tick",
  "kills",
  "spawned",
  "spawn_hp_per_second",
  "effective_enemy_hp_per_second",
  "effective_enemy_hp_over_spawn_hp_permille",
  "primary_hits_per_second",
  "primary_waste_permille",
  "all_damage_waste_permille",
  "carry_hits",
  "carry_hp_per_second",
  "overflow_at_cap_hits",
  "enemy_arrivals",
  "downs",
  "arrival_hp_loss",
  "apex_drain_hp_loss",
  "nest_hp_loss",
  "apex_hp_loss",
  "nest_kills",
];
const jobSummaryCols = [
  "active_runs",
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
  "waste_permille",
  "carry_effective_per_1000_primary",
  "carry_hits_per_1000_primary_hits",
  "nest_hits",
  "nest_effective",
  "heal_requested",
];
const pairSummaryCols = [
  "score_delta",
  "length_delta",
  "depth_delta",
  "hikui_kills_delta",
  "kills_delta",
  "guard_score_margin_change",
];
function compactConfirmed(c) {
  const { metrics, guard_comparison, pairs, ...rest } = c;
  for (const b of metrics) {
    assert(commonCols.every((k) => Array.isArray(b.common[k])));
    assert(metricCols.every((k) => Array.isArray(b[k])));
    for (const v of Object.values(b.by_job))
      assert(jobSummaryCols.every((k) => Object.hasOwn(v, k)));
  }
  if (pairs) for (const p of pairs) assert(pairSummaryCols.every((k) => Array.isArray(p[k])));
  return {
    ...rest,
    metrics: metrics.map((b) => [
      b.bot,
      b.won,
      ...commonCols.map((k) => b.common[k]),
      ...metricCols.map((k) => b[k]),
    ]),
    job_metrics: metrics.flatMap((b) =>
      Object.entries(b.by_job)
        .filter(([, v]) => v.active_runs > 0)
        .map(([job, v]) => [b.bot, job, ...jobSummaryCols.map((k) => v[k])]),
    ),
    targets: metrics.flatMap((b) =>
      Object.entries(b.apex_types)
        .filter(([, v]) => v.appeared > 0)
        .map(([kind, v]) => [b.bot, kind, v.appeared, v.killed, ...v.appear_to_kill_ticks]),
    ),
    snapshots: metrics.flatMap((b) => b.snapshots.map((v) => [b.bot, ...v])),
    examples: metrics
      .map((b) => b.score_examples.median)
      .map((e, i) => [
        metrics[i].bot,
        e.seed,
        e.bot_seed,
        e.score,
        e.end_tick,
        e.won,
        e.depth,
        e.hash,
      ]),
    guard_comparison: guard_comparison.map((p) => [p.bot, p.score_margin, p.length_margin]),
    ...(pairs
      ? {
          pairs: pairs.map((p) => [p.bot, ...pairSummaryCols.map((k) => p[k])]),
          paired_snapshots: pairs.flatMap((p) =>
            p.enemy_hp_survivor_pairs.map((v) => [p.bot, ...v]),
          ),
          pair_examples: pairs.flatMap((p) =>
            Object.entries(p.examples).map(([direction, { left, right }]) => [
              p.bot,
              direction,
              left.seed,
              left.bot_seed,
              left.score,
              right.score,
              left.end_tick,
              right.end_tick,
              left.hash,
              right.hash,
            ]),
          ),
        }
      : {}),
  };
}
function explorationSummary(c) {
  return {
    name: c.name,
    role: c.role,
    source: c.source,
    config: c.config,
    sample_count: c.sample_count,
    bot_seeds: c.bot_seeds,
    reproduction: c.reproduction,
    evidence: c.evidence,
    metrics: c.metrics.map((b) => [
      b.bot,
      b.common.score[1],
      b.common.score[2],
      b.common.score[3],
      b.common.length_tick[2],
      b.common.depth[2],
      b.common.hikui_kills[2],
      b.kills[2],
      b.all_damage_waste_permille[2],
      b.carry_hits[2],
      b.overflow_at_cap_hits[2],
      b.effective_enemy_hp_per_second[2],
    ]),
    guard_comparison: c.guard_comparison.map((p) => [p.bot, ...p.score_margin]),
    top_score_seeds: c.top_score_seeds,
    ...(c.pairs
      ? {
          score_delta: c.pairs.map((p) => [p.bot, ...p.score_delta]),
          guard_margin_change: c.pairs.map((p) => [p.bot, ...p.guard_score_margin_change]),
        }
      : {}),
  };
}
function upperComparisons(x, pairs) {
  const reports = [];
  for (const prep of configs)
    for (const first of seedGroups)
      for (const [lo, hi] of pairs) {
        const a = x.data.get(caseName(prep, lo)),
          b = x.data.get(caseName(prep, hi));
        if (!a || !b) continue;
        const inGroup = (r) => r.run.seed >= first && r.run.seed < first + x.m.seed_count;
        const bots = botsFor(prep);
        const rows = bots.map((bot) => {
          const left = a.rows.filter((r) => inGroup(r) && r.run.bot === bot),
            right = b.rows.filter((r) => inGroup(r) && r.run.bot === bot);
          assert.equal(left.length, x.m.seed_count);
          assert.deepEqual(
            left.map((r) => r.run.seed),
            right.map((r) => r.run.seed),
          );
          let sameHash = 0,
            sameRun = 0;
          for (let i = 0; i < left.length; i++) {
            if (left[i].run.result.hash === right[i].run.result.hash) sameHash++;
            if (JSON.stringify(left[i].run) === JSON.stringify(right[i].run)) sameRun++;
          }
          return {
            bot,
            same_hash: sameHash,
            same_run: sameRun,
            score_delta: pair(right.map((r, i) => r.run.result.score - left[i].run.result.score)),
            kills_delta: pair(right.map((r, i) => r.run.result.kills - left[i].run.result.kills)),
            waste_permille_delta: pair(
              right.flatMap((r, i) => {
                const a = waste(left[i]),
                  b = waste(r);
                return a === null || b === null ? [] : [b - a];
              }),
            ),
          };
        });
        reports.push({
          prep,
          seed_start: first,
          seed_count: x.m.seed_count,
          lo,
          hi,
          rows: rows.map((r) => [
            r.bot,
            r.same_hash,
            r.same_run,
            r.score_delta,
            r.kills_delta,
            r.waste_permille_delta,
          ]),
        });
      }
  return reports;
}
function holdoutSummary(confirmed) {
  const reports = [];
  for (const { prep, cap } of confirmed.m.cases) {
    if (cap === baseCap(prep)) continue;
    for (const first of seedGroups) {
      const range = (r) => r.run.seed >= first + 10 && r.run.seed < first + 100;
      const baseline = confirmed.data.get(caseName(prep, baseCap(prep))).rows.filter(range);
      const candidate = confirmed.data.get(caseName(prep, cap)).rows.filter(range);
      const bots = botsFor(prep);
      const bs = baseline.filter((r) => r.run.bot === bots[0]),
        cs = candidate.filter((r) => r.run.bot === bots[0]);
      reports.push({
        prep,
        cap,
        seed_start: first + 10,
        seed_count: 90,
        metrics: bots.map((bot) => {
          const br = baseline.filter((r) => r.run.bot === bot),
            cr = candidate.filter((r) => r.run.bot === bot);
          assert.equal(br.length, 90);
          assert.equal(cr.length, 90);
          assert.deepEqual(
            br.map((r) => r.run.seed),
            cr.map((r) => r.run.seed),
          );
          const delta = cr.map((r, i) => r.run.result.score - br[i].run.result.score);
          const guard = cr.map((r, i) => r.run.result.score - cs[i].run.result.score);
          const guardDelta = guard.map(
            (v, i) => v - (br[i].run.result.score - bs[i].run.result.score),
          );
          return {
            bot,
            baseline_score: d(br.map((r) => r.run.result.score)),
            candidate_score: d(cr.map((r) => r.run.result.score)),
            score_delta: pair(delta),
            guard_margin_change: pair(guardDelta),
            candidate_waste: d(kept(cr.map(waste))),
            candidate_kills: d(cr.map((r) => r.run.result.kills)),
          };
        }),
      });
    }
  }
  return reports;
}
function performanceSummary(confirmed, selected) {
  const f = join(confirmed.dir, "load.json");
  const load = read(f);
  assert.deepEqual(load.source, confirmed.m.source);
  assert.equal(load.confirm_directory, confirmed.dir);
  assert.equal(load.script_sha256, scriptSha(loadScript));
  assert.equal(load.worker_script_sha256, scriptSha(loadWorker));
  const preps = configs.filter((p) => baseCap(p) === 0),
    bots = ["gather_mix", "reactive", "skilled_human"],
    variants = [0, ...selected];
  const key = (r) => [r.prep, r.cap, r.bot, r.seed, r.repeat].join(":");
  const all = new Map(load.rows.map((r) => [key(r), r]));
  assert.equal(all.size, load.rows.length, "duplicate benchmark row");
  assert.equal(load.repeats, 7);
  assert.equal(load.warmups, preps.length * bots.length * variants.length);
  assert.equal(all.size, preps.length * bots.length * variants.length * 2 * load.repeats);
  const resultRows = [];
  for (const prep of preps)
    for (const bot of bots)
      for (const cap of variants) {
        const measured = [],
          baselines = [];
        for (const seed of seedGroups)
          for (let repeat = 0; repeat < load.repeats; repeat++) {
            const r = all.get(key({ prep, cap, bot, seed, repeat }));
            assert(r);
            const base = all.get(key({ prep, cap: 0, bot, seed, repeat }));
            assert(base);
            const actual = confirmed.data
              .get(caseName(prep, cap))
              .rows.find((row) => row.run.bot === bot && row.run.seed === seed);
            assert(actual);
            assert.equal(r.hash, actual.run.result.hash);
            assert.equal(r.steps, ticks(actual));
            assert(
              Number.isFinite(r.node_ms) &&
                r.node_ms > 0 &&
                Number.isSafeInteger(r.node_cpu_us) &&
                r.node_cpu_us > 0 &&
                Number.isFinite(r.browser_ms) &&
                r.browser_ms > 0,
            );
            measured.push(r);
            baselines.push(base);
          }
        // Integer microseconds per 1,000 simulated steps. Pair each repeated
        // measurement to the same seed, engine and round, not to a different run.
        const rate = (r, engine) => Math.round((r[engine + "_ms"] * 1e6) / r.steps);
        const stats = Object.fromEntries(
          ["node", "browser"].map((engine) => [
            engine,
            {
              us_per_1000_ticks: d(measured.map((r) => rate(r, engine))),
              elapsed_ms: d(measured.map((r) => Math.round(r[engine + "_ms"]))),
              ratio_to_base_permille: d(
                measured.map((r, i) => ratio(rate(r, engine), rate(baselines[i], engine))),
              ),
            },
          ]),
        );
        const cpuRate = (r) => Math.round((r.node_cpu_us * 1000) / r.steps);
        stats.node.cpu_us_per_1000_ticks = d(measured.map(cpuRate));
        stats.node.cpu_ratio_to_base_permille = d(
          measured.map((r, i) => ratio(cpuRate(r), cpuRate(baselines[i]))),
        );
        resultRows.push({ prep, cap, bot, ...stats });
      }
  const { rows, ...provenance } = load;
  return {
    ...provenance,
    analysis_count: rows.length,
    sha256: scriptSha(f),
    runs: resultRows,
    row_columns: [
      "prep",
      "cap",
      "bot",
      "seed",
      "repeat",
      "steps",
      "hash",
      "node_ms",
      "node_cpu_us",
      "browser_ms",
    ],
    measurement_rows: rows.map((r) => [
      r.prep,
      r.cap,
      r.bot,
      r.seed,
      r.repeat,
      r.steps,
      r.hash,
      r.node_ms,
      r.node_cpu_us,
      r.browser_ms,
    ]),
    timing_plan:
      "初回3反復は変動が大きかったため、全capをウォームアップし固定7反復・NodeプロセスCPU時間も記録する再測定を先に決めた。初回の時間は正式集計に混ぜず、7反復全件を採用。",
    limitations:
      "実Chromium Web Worker・Nodeで通常のcore/botのみ。viewInto/act/step/resultを連続実行し、描画、Webアプリのsession/timer、端末実機、VFX、イベント送信やメモリ、負荷限界を測っていない。候補で生存tick・局面も変わるためtick正規化でも純粋なcarry探索の単独コストではない。少数の負荷代理の測定であり、時刻は厳密再現されない。",
  };
}
// Measurement records are ignored by Prettier so compact tabular rows can
// stay readable in Git diffs. Limit row length and keep objects indented.
export function formatMeasurementRecord(value, depth = 0) {
  const scalar = (v) => v === null || typeof v !== "object";
  const encoded = JSON.stringify(value);
  assert(encoded !== undefined, "invalid JSON record value");
  if (scalar(value)) return encoded;
  const indent = "  ".repeat(depth),
    next = indent + "  ";
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    if (
      value.some(scalar) &&
      value.every((v) => scalar(v) || (Array.isArray(v) && v.every(scalar))) &&
      encoded.length <= 1200
    )
      return encoded;
    return (
      "[\n" +
      value.map((v) => next + formatMeasurementRecord(v, depth + 1)).join(",\n") +
      "\n" +
      indent +
      "]"
    );
  }
  const entries = Object.entries(value);
  if (entries.length === 0) return "{}";
  return (
    "{\n" +
    entries
      .map(([k, v]) => next + JSON.stringify(k) + ": " + formatMeasurementRecord(v, depth + 1))
      .join(",\n") +
    "\n" +
    indent +
    "}"
  );
}
async function main() {
  const [mode, capArg] = process.argv.slice(2);
  assert(["explore", "assemble"].includes(mode), "summary: explore | assemble <confirm caps>");
  const pilot = load("pilot", []),
    explore = load("explore", []);
  const pilotMatch = overlap(pilot, explore);
  const exploration = makeCases(explore);
  if (mode === "explore") {
    writeFileSync(join(explore.dir, "summary.json"), JSON.stringify(exploration, null, 2) + "\n");
    console.log("pilot overlaps = " + pilotMatch);
    for (const c of exploration)
      console.log(
        c.name +
          " " +
          c.metrics
            .map(
              (b) => b.bot + ":" + b.common.score[2] + "/" + b.all_damage_waste_permille[2] + "‰",
            )
            .join(" "),
      );
    return;
  }
  const selected = capArg?.split(",").map(Number);
  assert(selected?.length && selected.every((c) => caps.includes(c) && c > 0));
  const confirm = load("confirm", selected),
    confirmed = makeCases(confirm);
  const match = overlap(explore, confirm);
  const old = read("packages/batch/records/measure-base-pressure.json");
  assert.deepEqual(
    old.sources.base.input_objects,
    confirm.m.source.input_objects,
    "#357 evidence not equivalent",
  );
  assert.equal(old.sources.base.raw_sim_sha256, confirm.m.probe.raw_sim_sha256);
  assert.equal(old.sources.base.raw_batch_sha256, confirm.m.probe.raw_batch_sha256);
  assert.equal(old.sources.base.tables_sha256, confirm.m.source.tables);
  // The exact #357 common metric order, from its saved column definition. This
  // independently verifies the ordinary baseline metrics against 6,000 old runs.
  const oldColumns = old.columns.common;
  const col = (name) => {
    const i = oldColumns.indexOf(name);
    assert(i >= 0, "old metric missing: " + name);
    return i;
  };
  let baselineChecks = 0;
  for (const c of confirmed.filter((c) => c.role === "baseline")) {
    const o = old.cases.find((o) => o.name === c.config.prep + "--base--" + c.config.seed_start);
    assert(o);
    for (const b of c.metrics) {
      const r = o.metrics.common.find((r) => r[0] === b.bot);
      assert(r);
      for (const [i, p] of [
        [1, "p10"],
        [2, "p50"],
        [3, "p90"],
      ]) {
        assert.equal(b.common.score[i], r[col("score_" + p)]);
        assert.equal(b.common.length_tick[i], r[col("length_tick_" + p)]);
        baselineChecks += 2;
      }
    }
  }
  // #346 used the same core/bots/setups but the older batch analysis. Check
  // only overlapping configurations and bot kinds using that record's exact
  // truncation convention for waste; no prior baseline labels are rewritten.
  const older = read("packages/batch/records/measure-attack-bottleneck.json");
  const prior = older.sources.base;
  assert.equal(prior.original_sim_sha256, confirm.m.probe.raw_sim_sha256);
  for (const [p, oid] of Object.entries(prior.input_objects))
    if (p !== "packages/batch/src") assert.equal(oid, confirm.m.source.input_objects[p]);
  let attackChecks = 0;
  for (const c of confirmed) {
    const { prep, carry_max_targets: cap, seed_start: first } = c.config;
    const variant =
      cap === baseCap(prep)
        ? "base"
        : cap === 8 && prep.startsWith("goddess-")
          ? "carry-toggle"
          : null;
    if (!variant) continue;
    const o = older.cases.find((o) => o.name === prep + "--" + variant + "--" + first);
    assert(o);
    const rows = cohort(confirm, prep, cap, first).rows;
    const col = (name) => {
      const i = older.aggregate_columns.indexOf(name);
      assert(i >= 0);
      return i;
    };
    for (const { bot, aggregate: a } of o.metrics) {
      const rs = rows.filter((r) => r.run.bot === bot);
      assert.equal(rs.length, 100);
      const median = (f) => distOf(rs.map(f)).p50;
      const comparisons = [
        ["score_p10", distOf(rs.map((r) => r.run.result.score)).p10],
        ["score_p50", median((r) => r.run.result.score)],
        ["kills_p50", median((r) => r.run.result.kills)],
        ["spawned_p50", median((r) => r.totals[4])],
        ["end_tick_p50", median((r) => r.run.result.end_tick)],
        ["depth_p50", median((r) => r.run.result.depth)],
        ["apex_p50", median((r) => r.run.result.apex_kills)],
        ["won", rs.filter((r) => r.run.result.won).length],
        [
          "waste_percent_x10_p50",
          median((r) =>
            generated(r) ? Math.trunc((1000 * (generated(r) - effective(r))) / generated(r)) : 0,
          ),
        ],
      ];
      for (const [name, v] of comparisons) {
        assert.equal(v, a[col(name)], "#346 overlap " + c.name + " " + bot + " " + name);
        attackChecks++;
      }
    }
  }
  const record = {
    measurement_format: 1,
    purpose: "余剰攻撃ダメージ配分の適用範囲・上限 (#356)",
    measured_at: confirm.m.finished,
    scope:
      "検証のみ。既存の全職のcarry経路と調整値だけを比較、初期/段準備の既定cap8、#110比較用Setupの既定cap0は不変。#110の全開放比較準備と将来の通常開放チャートは別。",
    sources: {
      base: confirm.m.source,
      previous_346: {
        ...prior,
        comparison:
          "same core/bots/configs and raw compiled sim; older batch analysis input differs. Nine aggregate values per overlapping cohort/bot checked against fresh results using its own waste rounding.",
      },
      previous_357: {
        ...old.sources.base,
        comparison:
          "same input objects; prior baseline common score/length quantiles independently checked",
      },
    },
    analysis: {
      script,
      script_sha256: scriptSha(script),
      summary_script: summaryScript,
      summary_sha256: scriptSha(summaryScript),
      provenance_script: provenanceScript,
      provenance_sha256: scriptSha(provenanceScript),
      probe: confirm.m.probe,
      load_script: loadScript,
      load_script_sha256: scriptSha(loadScript),
      load_worker: loadWorker,
      load_worker_sha256: scriptSha(loadWorker),
    },
    preparations: confirm.m.configs,
    selected_caps: selected,
    selection: {
      screening: "同じ5準備・6戦略・両10seed群でcap0/1/2/4/8/16を事前固定して探索。",
      confirmation:
        selected.join(",") === "1,4,8"
          ? "最小非ゼロcap1と飽和に近いcap4を候補、#346の既存上限8を参照比較として、比較用TP150/600/2400のみ全100×2群で再確認。初期/段の既定8は維持。16と8の探索hash、4と8の差を下に記録。値の合格閾値は設定しない。"
          : "指定された上限を確認。採用値と合格閾値は未確定。",
    },
    reproduction: {
      host: hostCommand,
      commands: [
        "docker compose run --rm node npm ci",
        "docker compose run --rm node npx tsc -b",
        "docker compose run --rm node node --test packages/batch/experiments/carry-comparison-summary.check.mjs",
        "docker compose run --rm node node " + script + " pilot 7",
        "docker compose run --rm node node " + script + " explore 7",
        "docker compose run --rm node node " + summaryScript + " explore",
        "docker compose run --rm node node " + script + " confirm 7 " + capArg,
        "docker compose run --rm e2e node " + loadScript + " " + capArg,
        "docker compose run --rm node node " + summaryScript + " assemble " + capArg,
      ],
    },
    verification: {
      pilot_runs: pilot.probes,
      exploration_runs: explore.probes,
      confirmation_runs: confirm.probes,
      normal_run_checks: pilot.m.parity_checks + explore.m.parity_checks + confirm.m.parity_checks,
      pilot_exploration_equal: pilotMatch,
      exploration_confirmation_equal: match,
      previous_357_baseline_common_checks: baselineChecks,
      previous_346_overlap_checks: attackChecks,
      phases: [pilot, explore, confirm].map((x) => ({
        mode: x.m.mode,
        started: x.m.started,
        finished: x.m.finished,
        workers: x.m.workers,
        manifest_sha256: scriptSha(join(x.dir, "manifest.json")),
      })),
    },
    columns: {
      distribution: ["n", "p10", "p50", "p90"],
      paired: ["n", "p10", "p50", "p90", "positive", "equal", "negative"],
      snapshots: ["minute", "surviving_count", ...snapCols.map((s) => s + "_p50")],
      exploration: explorationCols,
      exploration_pair: ["bot", "n", "p10", "p50", "p90", "positive", "equal", "negative"],
      confirmation_metrics: ["bot", "won", ...commonCols, ...metricCols],
      confirmation_job_metrics: ["bot", "job", ...jobSummaryCols],
      confirmation_targets: [
        "bot",
        "kind",
        "appeared",
        "killed",
        "n",
        "appear_to_kill_p10",
        "appear_to_kill_p50",
        "appear_to_kill_p90",
      ],
      confirmation_snapshots: [
        "bot",
        "minute",
        "surviving_count",
        ...snapCols.map((s) => s + "_p50"),
      ],
      confirmation_examples: [
        "bot",
        "seed",
        "bot_seed",
        "score",
        "end_tick",
        "won",
        "depth",
        "hash",
      ],
      confirmation_pair_examples: [
        "bot",
        "direction",
        "seed",
        "bot_seed",
        "base_score",
        "candidate_score",
        "base_end_tick",
        "candidate_end_tick",
        "base_hash",
        "candidate_hash",
      ],
      confirmation_guard: ["bot", "score_margin_pair", "length_margin_pair"],
      confirmation_pairs: ["bot", ...pairSummaryCols],
      confirmation_paired_snapshots: [
        "bot",
        "minute",
        "n",
        "enemy_hp_delta_p10",
        "enemy_hp_delta_p50",
        "enemy_hp_delta_p90",
        "positive",
        "equal",
        "negative",
      ],
      upper: [
        "bot",
        "same_hash",
        "same_run",
        "score_delta_pair",
        "kills_delta_pair",
        "waste_permille_delta_pair",
      ],
    },
    metric_notes: [
      "分布は#358の最近順位、tickは0.1秒、陥落時刻は陥落ランのみ。全ランの長さは勝利も含む。比は千分率（分母0は除外）、per-secondは実処理tick数で割る。正の差は自動的な改善ではない。",
      "primary_generatedのみ主打撃として数え、carryを生成量に二重加算しない。primary_effectiveとcarry_effectiveとsplash_effectiveは同tickの既予約HP減少を控除した有効値。burstは別計、巣HPは敵HPから除外。全攻撃余剰率=(primary+splash+burstの生成−有効HP減少)/生成。",
      "spawn_hpは実体に加え重み（圧縮敵）と灯喰いのtier調整を含むHP流入。敵HP減少/HP流入はHPの一部が到達で除去されるため撃破率ではない。到達HP損失と灯喰い継続損失は残HP0までに切る。",
      "overflow_at_capは打撃に余りがありcap回分を使い切った回数。さらに敵が射程内にいたとは限らない（追加探索なし）。職別は同じ混成部隊の観測合計、同職の単独対戦や完全上位互換の立証ではない。heal_requestedは回復予定値、実回復量ではない。職別行のない職は全観測0、対象型の行がない場合は出現0。",
      "前処理Viewによる固定分境界の生存比較はend_tick>境界だけ。分境界ちょうどで陥落したランは除外。両方生存した同seedに限る差も示す。後半に残る母数は条件で異なる。",
      "灯喰いの出現時刻→撃破時刻は撃破された対象のみ、未撃破/未出現は分母から分けて数える。攻撃が始まる時刻や同じ対象の純粋な攻略時間ではない。#357の詳細を参照。",
      "top_score_seedsは同seedの最高点戦略（同点は全て加算）、職/能力の多様性そのものではない。守るだけと判断戦略の同seed得点/時間差を併記。",
      "探索は各群先頭10 seed、確認群に探索seedを含む。確認の事前探索外の残り90seedでも代表的な結論を確認する。",
      "負荷のCPU時間はNodeプロセスのuser+system（V8補助処理含む）。ブラウザは実時間のみで、同一seed/反復の基準比を示す。μs/1000tickは実tick数で正規化。",
      "上限間のsame_hashは結果の状態hash一致、same_runはcontent_hashを含む通常batch Run全体の一致。異なる調整値はcontent_hashを意図的に変えるので状態hash一致でも同一Setupや完全なReplay互換とは扱わない。",
    ],
    exploration: exploration.map(explorationSummary),
    exploration_upper_comparison: upperComparisons(explore, [
      [1, 8],
      [2, 8],
      [4, 8],
      [8, 16],
    ]),
    confirmed_upper_comparison: upperComparisons(confirm, [
      [1, 4],
      [4, 8],
      [1, 8],
    ]),
    holdout: holdoutSummary(confirm),
    performance: performanceSummary(confirm, selected),
    cases: confirmed.map(compactConfirmed),
    playtest: { status: "not_run", observations: [], decision: "pending" },
    conclusion: [],
    limitations: [],
  };
  writeFileSync(
    join(confirm.dir, "summary-readable.json"),
    JSON.stringify(confirmed, null, 2) + "\n",
  );
  writeFileSync(join(confirm.dir, "record.json"), formatMeasurementRecord(record) + "\n");
  console.log(JSON.stringify(record.verification));
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
