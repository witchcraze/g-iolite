// #53 initial 12-job progression/mixed-tier smoke. No core/bot/content changes.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import console from "node:console";
import {
  RULES_VERSION,
  checkContent,
  defaultContent,
  strictUpgrades,
  validateSetup,
} from "@g-iolite/core";
import { botSeed, distOf, formatRunsJsonl, play } from "../dist/index.js";
import { buildBalanceReport, parseBalanceRuns } from "../dist/balance.js";
import { hostCommand, sourceObjects, sha } from "./base-pressure.mjs";

const out = ".cache/53";
const scriptPath = "packages/batch/experiments/job-tier-progression.mjs";
const previousRecord = "packages/batch/records/measure-job-tier-matchups.json";
const sessionPaths = [
  "packages/session/src/presets.ts",
  "packages/session/src/index.ts",
  "packages/session/src/session.ts",
  "packages/session/package.json",
  "packages/session/tsconfig.json",
];
const sessionHost =
  'test -z "$(git status --porcelain -- ' +
  sessionPaths.join(" ") +
  ')" && git rev-parse ' +
  sessionPaths.map((p) => "HEAD:" + p).join(" ") +
  " > " +
  out +
  "/session-objects.txt";
const host = hostCommand + " && mkdir -p " + out + " && " + sessionHost;
const bots = ["gather_mix", "skilled_human", "goddess_all"];
const groups = [1, 101];
const botBase = 1;
const sampleInterval = 10; // 1 second
const away = 300; // world units; only a position proxy, not a measured engagement
const txt = (p) => readFileSync(p, "utf8");
const json = (p) => JSON.parse(txt(p));
const write = (p, v) => writeFileSync(p, JSON.stringify(v, null, 2) + "\n");
const preset = ["jobs_bronze", "jobs_silver", "jobs_gold"];
const roleNames = ["warrior", "archer", "mage", "priest"];
// Export the named setups at the repository root (outside the batch package).
// The batch package receives ordinary serialized Setup inputs, not session code.
const exportCommand =
  "docker compose run --rm node node --input-type=module -e " +
  '\'import {resolveSetupPreset} from "@g-iolite/session"; console.log(JSON.stringify(Object.fromEntries(' +
  JSON.stringify(preset) +
  ".map(name => [name, resolveSetupPreset(name)]))))' > " +
  out +
  "/trial-setups.json";
const exported = json(join(out, "trial-setups.json"));
assert.deepEqual(Object.keys(exported).sort(), [...preset].sort());
const setups = preset.map((name) => ({ name, setup: exported[name], replaced: null }));
const gold = setups[2].setup;
for (const [lower, tier] of [
  [setups[0].setup, "bronze"],
  [setups[1].setup, "silver"],
]) {
  for (let q = 0; q < 4; q++) {
    const from = gold.squad_jobs[q],
      to = lower.squad_jobs[q];
    const jobs = [...gold.squad_jobs];
    jobs[q] = to;
    setups.push({
      name: "gold_" + roleNames[q] + "_" + tier,
      setup: {
        ...gold,
        unlocked: { ...gold.unlocked, jobs: [...new Set([...gold.unlocked.jobs, to])] },
        squad_jobs: jobs,
        // #390's special start: Gold warrior and archer both belong to squad 1.
        // Keep the start consistent with the single lineage being substituted.
        start: gold.start.map((member) => ({
          ...member,
          job: member.job === from ? to : member.job,
        })),
      },
      replaced: { squad: q + 1, from, to },
    });
  }
}
assert.equal(setups.length, 11);
for (const c of setups) assert.deepEqual(validateSetup(c.setup), []);
assert.deepEqual(checkContent(defaultContent()), []);
assert.deepEqual(strictUpgrades(defaultContent()), []);
// Confirm the real trial presets and table, rather than quietly changing input
// during analysis. #390 used the old rule 14; these are inputs, not old results.
const prior = json(previousRecord);
assert.deepEqual(defaultContent().jobs.slice(0, 4), prior.base_jobs);
assert.deepEqual(defaultContent().jobs.slice(4), prior.candidate_table);
for (const row of prior.full_run_context.filter((r) => r.seed === 1 && r.kind === "gather_mix"))
  assert.deepEqual(setups[row.tier - 1].setup, row.setup);

function provenance() {
  const base = sourceObjects();
  const session = txt(out + "/session-objects.txt")
    .trim()
    .split(/\s+/);
  assert.equal(session.length, sessionPaths.length, "run host provenance command: " + host);
  for (const [i, path] of sessionPaths.entries()) {
    const bytes = readFileSync(path);
    const oid = createHash("sha1")
      .update("blob " + bytes.length + "\0")
      .update(bytes)
      .digest("hex");
    assert.equal(oid, session[i], "dirty/stale session input " + path);
    base.input_objects[path] = oid;
  }
  return {
    kind: "main",
    ...base,
    rules: RULES_VERSION,
    runtime: process.version,
    tables_sha256: sha(JSON.stringify(defaultContent())),
    prior_390_record_sha256: sha(txt(previousRecord)),
  };
}
const cfgFor = (c, group, count) => ({
  bots,
  seed_start: group,
  seed_count: count,
  bot_seed: botBase,
  setup: c.setup,
});
function observeRole(c, kind, seed) {
  const { setup } = c,
    jobs = setup.squad_jobs;
  const slots = jobs.map(() => ({
    first_deploy: null,
    max_members: 0,
    slot_alive_samples: 0,
    job_alive_samples: 0,
    slot_away_samples: 0,
    moves: 0,
  }));
  let samples = 0;
  const { run, inputs } = play(kind, setup, seed, botSeed(botBase, kind), (v) => {
    for (const [q, s] of v.squads.entries()) {
      const row = slots[q];
      row.max_members = Math.max(row.max_members, s.members);
      if (s.deployed && row.first_deploy === null) row.first_deploy = v.tick;
    }
    if (v.tick % sampleInterval !== 0) return;
    samples++;
    for (const [q, job] of jobs.entries()) {
      const row = slots[q];
      const alive = v.adventurers.filter((a) => !a.downed && a.job === job);
      const inSlot = alive.filter((a) => a.squad === q + 1);
      row.job_alive_samples += Number(alive.length > 0);
      row.slot_alive_samples += Number(inSlot.length > 0);
      row.slot_away_samples += Number(
        inSlot.some((a) => (a.pos.x - v.guild.x) ** 2 + (a.pos.y - v.guild.y) ** 2 > away ** 2),
      );
    }
  });
  const refused = new Set(run.result.record.rejected.map((r) => r.tick + ":" + r.index));
  let index = 0;
  for (const [i, cmd] of inputs.entries()) {
    index = i > 0 && inputs[i - 1].tick === cmd.tick ? index + 1 : 0;
    if (cmd.type !== "buy" && !refused.has(cmd.tick + ":" + index)) slots[cmd.squad - 1].moves++;
  }
  return { run, activity: { samples, slots }, inputs_sha256: sha(JSON.stringify(inputs)) };
}

function runAll(tag) {
  const count = tag === "pilot" || tag === "boundary-pilot" ? 1 : 10;
  const base = provenance();
  const measured_at = new Date().toISOString();
  const lines = [];
  for (const c of setups)
    for (const group of groups) {
      for (let i = 0; i < count; i++)
        for (const kind of bots) {
          lines.push(JSON.stringify({ case: c.name, group, ...observeRole(c, kind, group + i) }));
        }
    }
  const raw = lines.join("\n") + "\n";
  const dir = join(out, tag);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "raw.jsonl"), raw);
  const meta = {
    measured_at,
    source: base,
    script_sha256: sha(txt(scriptPath)),
    count,
    rows: lines.length,
    raw_sha256: sha(raw),
    setups,
    bots,
    groups,
    bot_seed: botBase,
  };
  write(join(dir, "meta.json"), meta);
  console.log(tag, meta.rows, meta.raw_sha256);
}
const p50 = (vals) => (vals.length ? distOf(vals).p50 : null);
const extent = (d) => [d.min, d.p50, d.max];
function slotSummary(rows, q) {
  const slots = rows.map((r) => r.activity.slots[q]);
  const times = slots.map((s) => s.first_deploy).filter((v) => v !== null);
  return {
    deployed_n: times.length,
    deploy_tick_p50: p50(times),
    slot_alive_n: slots.filter((s) => s.slot_alive_samples > 0).length,
    job_alive_n: slots.filter((s) => s.job_alive_samples > 0).length,
    slot_alive_share_p50_permille: p50(
      slots.map((s, i) => Math.trunc((s.slot_alive_samples * 1000) / rows[i].activity.samples)),
    ),
    slot_away_share_p50_permille: p50(
      slots.map((s, i) => Math.trunc((s.slot_away_samples * 1000) / rows[i].activity.samples)),
    ),
    max_members_p50: p50(slots.map((s) => s.max_members)),
    moves_p50: p50(slots.map((s) => s.moves)),
  };
}
const score = (r) => r.run.result.score;
const outcome = (r) => ({
  seed: r.run.seed,
  score: score(r),
  length: r.run.result.end_tick,
  hikui: r.run.result.apex_kills,
  hash: r.run.result.hash,
});
function pairMix(baseRows, caseRows, replacement, common) {
  const pairs = baseRows.map((a, i) => {
    const b = caseRows[i];
    assert.equal(a.run.seed, b.run.seed);
    return { a, b, delta: score(b) - score(a) };
  });
  const near = pairs.filter(({ a, b }) => score(b) * 100 >= score(a) * 95);
  const q = replacement === null ? null : replacement.squad - 1;
  const ex = (p) => ({
    gold: outcome(p.a),
    candidate: outcome(p.b),
    ...(q !== null && { candidate_replacement_activity: p.b.activity.slots[q] }),
  });
  const ordered = [...pairs].sort((a, b) => a.delta - b.delta || a.a.run.seed - b.a.run.seed);
  return {
    score_delta: extent(common.differences.score.delta),
    score_up_equal_down: [
      common.differences.score.up,
      common.differences.score.equal,
      common.differences.score.down,
    ],
    length_delta_p50: common.differences.length_tick.delta.p50,
    hikui_delta_p50: common.differences.hikui_kills.delta.p50,
    reaches_95pct_n: near.length,
    ...(q !== null && {
      near_with_replacement_job_alive_n: near.filter(
        ({ b }) => b.activity.slots[q].job_alive_samples > 0,
      ).length,
      near_with_replacement_slot_alive_n: near.filter(
        ({ b }) => b.activity.slots[q].slot_alive_samples > 0,
      ).length,
    }),
    lowest_delta: ex(ordered[0]),
    highest_delta: ex(ordered[ordered.length - 1]),
  };
}
function readRun(tag) {
  const meta = json(join(out, tag, "meta.json")),
    raw = txt(join(out, tag, "raw.jsonl"));
  assert.equal(sha(raw), meta.raw_sha256);
  const rows = raw
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(rows.length, meta.rows);
  return { meta, raw, rows };
}
function record() {
  const first = readRun("first"),
    repeat = readRun("repeat"),
    pilot = readRun("pilot");
  assert.equal(first.meta.count, 10);
  assert.deepEqual(first.meta.source, provenance());
  const aggregationSha = sha(txt(scriptPath));
  // The original measurement used the actual session resolver directly.
  // The workspace boundary checker requires the explicit Setup input instead.
  // Keep its exact checkpoint and prove the input/observations are identical.
  // Fresh reproduction uses the same exported Setup and this script.
  const measurementCheckpoint = "cb03c74c7af742ddc512aee031c68b2df11afa5b";
  assert(
    [aggregationSha, "35879bd7593438c697b18ba4cfb99f6a33005706551ca72d2f61f5730d0a8367"].includes(
      first.meta.script_sha256,
    ),
    "unrecognized measurement script",
  );
  assert.deepEqual(first.meta.setups, setups);
  assert.deepEqual(repeat.meta.setups, setups);
  assert.deepEqual(pilot.meta.setups, setups);
  let boundaryVerification;
  if (first.meta.script_sha256 !== aggregationSha) {
    const boundaryPilot = readRun("boundary-pilot");
    assert.equal(boundaryPilot.meta.script_sha256, aggregationSha);
    assert.deepEqual(boundaryPilot.meta.source, first.meta.source);
    assert.deepEqual(boundaryPilot.meta.setups, setups);
    assert.equal(boundaryPilot.meta.count, 1);
    assert.equal(boundaryPilot.raw, pilot.raw, "serialized Setup boundary pilot differs");
    boundaryVerification = {
      rows: boundaryPilot.meta.rows,
      raw_sha256: boundaryPilot.meta.raw_sha256,
      matches_original_pilot: true,
    };
  }
  assert.equal(first.raw, repeat.raw, "repeat raw differs");
  assert.deepEqual(first.meta.source, repeat.meta.source);
  assert.deepEqual(first.meta.source, pilot.meta.source);
  assert.equal(first.meta.script_sha256, repeat.meta.script_sha256);
  assert.equal(first.meta.script_sha256, pilot.meta.script_sha256);
  assert.equal(pilot.meta.count, 1);
  assert.deepEqual(
    first.rows.filter((r) => r.run.seed === r.group),
    pilot.rows,
  );
  const block = (name, group) => first.rows.filter((r) => r.case === name && r.group === group);
  const cases = [],
    comparisons = [];
  for (const group of groups) {
    const baseRows = block("jobs_gold", group);
    const input = (c, rows) =>
      parseBalanceRuns(
        formatRunsJsonl(
          { config: cfgFor(c, group, 10), code_version: first.meta.source.commit },
          rows.map((r) => r.run),
        ),
      );
    const goldInput = input(setups[2], baseRows);
    for (const c of setups) {
      const rows = block(c.name, group),
        ownInput = input(c, rows);
      const report =
        c.name === "jobs_gold"
          ? buildBalanceReport(ownInput, "gather_mix")
          : buildBalanceReport(goldInput, "gather_mix", ownInput);
      const own = report.candidate ?? report.baseline;
      const metrics = own.bots.map((b) => {
        const rs = rows.filter((r) => r.run.bot === b.bot);
        const hikuiFirst = rs
          .map((r) =>
            r.run.result.record.apexes.filter((a) => a.kill_tick >= 0).map((a) => a.kill_tick),
          )
          .filter((ticks) => ticks.length)
          .map((ticks) => Math.min(...ticks));
        return {
          bot: b.bot,
          bot_seed: b.bot_seed,
          sample_count: rs.length,
          score: extent(b.metrics.score),
          length_tick_p50: b.metrics.length_tick.p50,
          won: b.won,
          depth_p50: b.metrics.depth.p50,
          hikui_kills_p50: b.metrics.hikui_kills.p50,
          hikui_reached_n: hikuiFirst.length,
          first_hikui_kill_tick_p50: p50(hikuiFirst),
          nests_p50: p50(rs.map((r) => r.run.result.nests_destroyed)),
          downs_p50: p50(rs.map((r) => r.run.result.record.downs)),
          arrivals_p50: p50(rs.map((r) => r.run.result.record.arrivals)),
          commands_accepted_p50: p50(rs.map((r) => r.run.result.record.commands_accepted)),
          max_commands_per_minute_p50: b.metrics.max_commands_per_minute.p50,
          slots: c.setup.squad_jobs.map((_, q) => slotSummary(rs, q)),
        };
      });
      cases.push({
        name: c.name + "_" + group,
        role: c.name === "jobs_gold" ? "baseline" : "candidate",
        source: "base",
        config: cfgFor(c, group, 10),
        replaced: c.replaced,
        sample_count: rows.length,
        reproduction: "same full run; filter by case and group",
        metrics,
        strategy_vs_gather: own.strategy_pairs.map((p) => ({
          bot: p.right_bot,
          score_delta: extent(p.differences.score.delta),
          score_up_equal_down: [
            p.differences.score.up,
            p.differences.score.equal,
            p.differences.score.down,
          ],
          length_delta_p50: p.differences.length_tick.delta.p50,
          hikui_delta_p50: p.differences.hikui_kills.delta.p50,
        })),
        balance_report_sha256: sha(JSON.stringify(report)),
      });
      if (c.name !== "jobs_gold") {
        comparisons.push({
          baseline: "jobs_gold_" + group,
          candidate: c.name + "_" + group,
          replaced: c.replaced,
          changed_conditions: report.changed_conditions,
          pairs: report.candidate_pairs.map((p) => ({
            bot: p.left_bot,
            ...pairMix(
              baseRows.filter((r) => r.run.bot === p.left_bot),
              rows.filter((r) => r.run.bot === p.right_bot),
              c.replaced,
              p,
            ),
          })),
        });
      }
    }
  }
  const pureLines = groups.flatMap((group) =>
    bots.map((bot) => {
      const metrics = preset.map((name) =>
        cases.find((c) => c.name === name + "_" + group).metrics.find((m) => m.bot === bot),
      );
      return (
        "【群" +
        group +
        " " +
        bot +
        "】B/S/Gのscore p50=" +
        metrics.map((m) => m.score[1]).join("/") +
        "、15分生存n=" +
        metrics.map((m) => m.won).join("/") +
        "、灯喰い撃破ありn=" +
        metrics.map((m) => m.hikui_reached_n).join("/") +
        "（各10ラン）。"
      );
    }),
  );
  const mixed = comparisons.filter((c) => c.replaced !== null);
  const mixtureLines = groups.flatMap((group) =>
    ["skilled_human", "goddess_all"].map((bot) => {
      const list = mixed
        .filter((c) => c.baseline === "jobs_gold_" + group)
        .map((c) => ({ name: c.candidate, pair: c.pairs.find((p) => p.bot === bot) }))
        .sort(
          (a, b) =>
            b.pair.score_delta[1] - a.pair.score_delta[1] ||
            (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
        );
      const highest = list[0],
        lowest = list[list.length - 1];
      const read = ({ name, pair: p }) =>
        name +
        " Δp50=" +
        p.score_delta[1] +
        "、勝/同/負=" +
        p.score_up_equal_down.join("/") +
        "、95%以上=" +
        p.reaches_95pct_n +
        "/10、そのうち入替部隊の生存標本あり=" +
        p.near_with_replacement_slot_alive_n +
        "/10";
      return (
        "【群" +
        group +
        " " +
        bot +
        "】8置換のpaired score差p50の最大/最小例: " +
        read(highest) +
        "；" +
        read(lowest) +
        "。選抜・採否ではない。"
      );
    }),
  );
  const priestLines = groups.map((group) => {
    const c = mixed.find((c) => c.candidate === "gold_priest_silver_" + group);
    return (
      "【群" +
      group +
      " 大司祭→司祭】" +
      c.pairs
        .filter((p) => p.bot !== "gather_mix")
        .map(
          (p) =>
            p.bot +
            " Δp50=" +
            p.score_delta[1] +
            "、勝/同/負=" +
            p.score_up_equal_down.join("/") +
            "、95%以上=" +
            p.reaches_95pct_n +
            "/10、そのうち入替部隊の生存標本あり=" +
            p.near_with_replacement_slot_alive_n +
            "/10",
        )
        .join("；") +
      "。"
    );
  });
  const warriorLines = groups.map((group) => {
    return (
      "【群" +
      group +
      " 聖騎士の入替】skilled_humanのpaired score差p50=" +
      ["bronze", "silver"]
        .map(
          (tier) =>
            mixed
              .find((c) => c.candidate === "gold_warrior_" + tier + "_" + group)
              .pairs.find((p) => p.bot === "skilled_human").score_delta[1],
        )
        .join("/") +
      "（B/S）。"
    );
  });
  const record = {
    measurement_format: 1,
    purpose: "#53: 職階級の成長・低階級混成の初回予備比較（未採否）",
    measured_at: first.meta.measured_at,
    sources: { base: first.meta.source },
    analysis: {
      measurement_script_sha256: first.meta.script_sha256,
      aggregation_script_sha256: aggregationSha,
      exported_setup_sha256: sha(JSON.stringify(exported)),
      ...(aggregationSha !== first.meta.script_sha256 && {
        measurement_script_ref: measurementCheckpoint,
        difference_from_measurement_script:
          "初回計測はsessionの実presetから直接取得。CIのworkspace境界に従い、rootから同SetupをJSONに出してbatchに渡す形へ修正。全11実効Setupとboundary-pilotの66行raw完全一致。record()の結論・出所表記も整備。660行×2の数値自体は初回checkpointの実測。",
      }),
    },
    reproduction: {
      host,
      commands: [
        "docker compose run --rm node npm ci",
        "docker compose run --rm node npx tsc -b",
        exportCommand,
        "docker compose run --rm node node " + scriptPath + " pilot",
        "docker compose run --rm node node " + scriptPath + " first",
        "docker compose run --rm node node " + scriptPath + " repeat",
        "docker compose run --rm node node " + scriptPath + " record",
      ],
      notes:
        "base.commitのfresh checkoutと同版実験スクリプト。raw・reportは.cache/53配下（上書きあり）。実行時のNode版・Git出所を照合。測定後のworkspace境界・結論文修正により、当初の測定スクリプトと最新の再現・集計スクリプトのSHAは区別する。同名presetからexportした実効Setupを入力し、最新スクリプトで再現して同じraw・数値を照合する。当初rawを集計する場合は現行スクリプトでboundary-pilotを実行し照合する。",
    },
    verification: {
      rows: first.meta.rows,
      raw_sha256: first.meta.raw_sha256,
      repeat_rows: repeat.meta.rows,
      repeat_raw_sha256: repeat.meta.raw_sha256,
      repeat_measured_at: repeat.meta.measured_at,
      pilot_rows: pilot.meta.rows,
      pilot_raw_sha256: pilot.meta.raw_sha256,
      pilot_match_full_subset: true,
      ...(boundaryVerification && { boundary_pilot: boundaryVerification }),
      content_checks: [],
      same_tier_strict_upgrades: [],
    },
    metric_notes: {
      general:
        "#358 buildBalanceReport/parseBalanceRuns を通常のbatch Runに適用。scoreとscore_deltaは[min,p50,max]、p50はnearest-rank。各群10seed、全ランを対象、15分生存はwon。hikui_reached_nは1体以上を撃破したラン数、first_hikui_kill_tick_p50は実際に撃破まで届いたランだけ。",
      slots:
        "slotsは準備部隊1〜4順。first_deployはViewで初めてdeployed=trueとなったtick（命令適用直後の次View、初期1部隊は0）。deploy_tick_p50は出撃が観測されたランだけ。10tickごとのViewで準備職本人の生存を観測し、slot_alive_nはその部隊内、job_alive_nは別部隊も含む（初期弓系が部隊1に所属）。生存・遠方標本の比率は各Run全観測標本を母数として千分率、遠方はギルドから距離300超の生存した部隊職（攻撃そのものではない）。movesは受理された移動/run命令数、max_membersは最大所属人数。",
      comparisons:
        "各seedのGoldと同方策で比較。差は候補−Gold。reaches_95pct_nはGoldの95%以上（Goldと同点以上も含む）の件数、合否基準ではない。混成は同系統の1準備枠と該当初期メンバーを一緒に入替。near_with_replacement_job_alive_nはそのうち低階級ジョブに生存標本あり、slot_alive_nは入替部隊で生存した標本あり。極端例はスコア差の最小/最大、同差はseed昇順。",
    },
    cases,
    comparisons,
    conclusion: [
      "【階級の成長】各群・方策別のスコアp50は B→S→G で上昇する一方、勝率は単調ではない。戦況を切り開く成長感と、生存を優先した方策の結果を区別する。",
      ...pureLines,
      "【守るだけの警戒】純Goldのgather_mixは両群で10/10が15分生存し、灯喰い撃破は0/10。攻める人役・女神は点や灯喰い攻略の差がある。生存時刻だけに合わせて全上位職を弱くせず、#53で攻める必要・守備の余裕・失敗のリスクを検討する。",
      "【同資源でも混成候補の利点が消滅していない】低階級置換の分布を純Goldに対する同seed差で読む。防衛の多数は点が近いが、攻撃の判断が変わる局面を重視する。例えば大司祭から司祭への入替は上手い人役の2群で小幅の正の差があり、肉薄seedで実際に置換部隊の生存標本がある。一方女神方策では差が負で、常に得とはいえない。",
      ...priestLines,
      ...warriorLines,
      "戦士系をどの下位階級に替えるかでも2群の勝ち負けが逆転し得る。個々の置換は速度・HP・攻撃・効果をまとめて変えているので、差を1要因の因果と断定しない。以下は各群・各方策での8候補の最高/最低p50を示す。全比較の極端seed・出撃/生存・被害・前線標本をcomparisons/casesに保存し、群を合算して勝率を作らない。",
      ...mixtureLines,
      "【再検証】階級の初期性能は#390表と同じ。価格・既存の能力の装備・必殺技・敵の構成差・女神の階級差/共有操作枠の調整は今回扱わない。ここで#53全体合否や性能・新規規則の採用は決めない。",
    ],
    playtest: {
      status: "not_run",
      observations: [],
      decision: "pending",
      questions: [
        "低階級の速度・役割の違いが実際の派遣判断を変えるか。",
        "守るだけの生存と攻める価値・失敗の危険をどう両立するか。",
      ],
    },
    limitations:
      "試遊用TP600/初期混成2人・現4部隊/現敵のみ、組み合わせはGoldから同系統1枠の交換のみ、能力装備なし。goddess_allは既存の1部隊1女神方策で新階級や複数担当でない。#53の固定手順や反応型・探索による最良編成との比較、価格と開放の順、他TP/段、#161/#184/#155変更後、人間の試遊は未確認。得点・生存のみで採用や#53合否を判断しない。",
  };
  write(join(out, "measure-job-tier-progression.json"), record);
  console.log(record.conclusion.join("\n"));
}

const mode = process.argv[2];
assert(
  ["pilot", "boundary-pilot", "first", "repeat", "record"].includes(mode),
  "pilot | boundary-pilot | first | repeat | record",
);
if (mode === "record") record();
else runAll(mode);
