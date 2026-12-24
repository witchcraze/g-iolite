// #346: capture source provenance, then aggregate completed isolated measurements.
// Does not run or modify the game. Never publishes partial results as complete.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { RULES_VERSION } from "@g-iolite/core";
import { defaultContent } from "@g-iolite/core/content";
import { botSeedStr } from "../dist/index.js";

const dir = ".cache/346/full";
const workerScript = "packages/batch/experiments/attack-bottleneck.mjs";
const summaryScript = "packages/batch/experiments/attack-bottleneck-summary.mjs";
const sha = (data) => createHash("sha256").update(data).digest("hex");
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const paths = [
  "packages/core/src",
  "packages/bots/src",
  "packages/batch/src",
  "packages/batch/configs",
  "package-lock.json",
  "package.json",
  "tsconfig.json",
  ...["core", "bots", "batch"].map((k) => "packages/" + k + "/package.json"),
  ...["core", "bots", "batch"].map((k) => "packages/" + k + "/tsconfig.json"),
];
const sourceFile = join(dir, "source-objects.txt");
const refs = ["HEAD", "HEAD^{tree}", ...paths.map((p) => "HEAD:" + p)];
// node:26-bookworm-slim need not have git. Collect Git provenance on the host
// and pass the identities via the mounted workspace in that environment.
const gitCommand =
  'test -z "$(git status --porcelain -- ' +
  paths.join(" ") +
  ')" && mkdir -p ' +
  dir +
  " && git rev-parse " +
  refs.join(" ") +
  " > " +
  sourceFile;
// A Git-less container can verify the fresh host command against the checkout
// rather than trusting an old ignored file. Fail closed on unsupported layout.
function checkoutHead() {
  let gitDir = resolve(".git");
  if (!lstatSync(gitDir).isDirectory()) {
    const pointer = /^gitdir: (.+)$/.exec(readFileSync(gitDir, "utf8").trim());
    assert(pointer, "unsupported .git pointer");
    gitDir = resolve(pointer[1]);
  }
  const commonFile = join(gitDir, "commondir");
  const common = existsSync(commonFile)
    ? resolve(gitDir, readFileSync(commonFile, "utf8").trim())
    : gitDir;
  const head = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
  if (/^[0-9a-f]{40}$/.test(head)) return head;
  const ref = /^ref: (refs\/heads\/.+)$/.exec(head)?.[1];
  assert(ref && !ref.includes(".."), "unsupported symbolic HEAD");
  for (const root of [gitDir, common]) {
    const loose = join(root, ref);
    if (existsSync(loose)) return readFileSync(loose, "utf8").trim();
    const packed = join(root, "packed-refs");
    if (existsSync(packed)) {
      for (const line of readFileSync(packed, "utf8").split("\n")) {
        const [oid, name] = line.split(" ");
        if (name === ref) return oid;
      }
    }
  }
  throw Error("cannot verify HEAD; use an accessible Git checkout");
}
function workingObject(path) {
  const st = lstatSync(path);
  const oid = (type, bytes) =>
    createHash("sha1")
      .update(type + " " + bytes.length + "\0")
      .update(bytes)
      .digest("hex");
  if (st.isDirectory()) {
    const entries = readdirSync(path).map((name) => ({ name, ...workingObject(join(path, name)) }));
    entries.sort((a, b) =>
      Buffer.compare(
        Buffer.from(a.name + (a.mode === "40000" ? "/" : "")),
        Buffer.from(b.name + (b.mode === "40000" ? "/" : "")),
      ),
    );
    const bytes = Buffer.concat(
      entries.flatMap((e) => [
        Buffer.from(e.mode + " " + e.name + "\0"),
        Buffer.from(e.oid, "hex"),
      ]),
    );
    return { mode: "40000", oid: oid("tree", bytes) };
  }
  if (st.isSymbolicLink())
    return { mode: "120000", oid: oid("blob", Buffer.from(readlinkSync(path))) };
  assert(st.isFile(), "unsupported source input: " + path);
  return { mode: st.mode & 0o111 ? "100755" : "100644", oid: oid("blob", readFileSync(path)) };
}
function sourceObjects() {
  const fromHost = existsSync(sourceFile)
    ? readFileSync(sourceFile, "utf8").trim().split(/\s+/)
    : undefined;
  let hasGit = true;
  try {
    git("--version");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    hasGit = false;
  }
  let lines;
  if (hasGit) {
    assert.equal(git("status", "--porcelain", "--", ...paths), "", "dirty base sources");
    lines = git("rev-parse", ...refs).split(/\s+/);
    if (fromHost)
      assert.deepEqual(fromHost, lines, "stale host Git provenance; rerun the host command");
  } else {
    assert(fromHost, "Git unavailable; run the host provenance command");
    lines = fromHost;
    assert.equal(checkoutHead(), lines[0], "stale host Git HEAD; rerun the host command");
    for (const [i, path] of paths.entries())
      assert.equal(workingObject(path).oid, lines[i + 2], "dirty/stale source input: " + path);
  }
  assert.equal(lines.length, refs.length);
  assert(lines.every((s) => /^[0-9a-f]{40}$/.test(s)));
  return {
    commit: lines[0],
    tree: lines[1],
    input_objects: Object.fromEntries(paths.map((p, i) => [p, lines[i + 2]])),
  };
}
const capture = () => {
  mkdirSync(dir, { recursive: true });
  const bytes = readFileSync(workerScript);
  const source = {
    kind: "main",
    ...sourceObjects(),
    rules: RULES_VERSION,
    tables: sha(JSON.stringify(defaultContent())).slice(0, 16),
    runtime: process.version,
    observer_script: workerScript,
    observer_script_sha256: sha(bytes),
    observer_script_git_blob: createHash("sha1")
      .update("blob " + bytes.length + "\0")
      .update(bytes)
      .digest("hex"),
    captured_at: new Date().toISOString(),
  };
  writeFileSync(join(dir, "provenance.json"), JSON.stringify(source, null, 2) + "\n");
};
const median = (a, p = 50) => {
  if (!a.length) return null;
  const sorted = a.slice().sort((x, y) => x - y);
  return sorted[Math.max(0, Math.ceil((sorted.length * p) / 100) - 1)];
};
const aggregateCols = [
  "runs",
  "won",
  "score_p10",
  "score_p50",
  "kills_p50",
  "spawned_p50",
  "end_tick_p50",
  "fell_n",
  "fell_tick_p50",
  "depth_p50",
  "apex_p50",
  "spawn_capped_p50",
  "arrivals_p50",
  "attacks_per_min_p50",
  "enemy_primary_attacks_per_min_p50",
  "nest_attacks_per_min_p50",
  "enemy_hits_per_min_p50",
  "carry_hits_per_min_p50",
  "splash_hits_per_min_p50",
  "burst_hits_per_min_p50",
  "spawn_per_min_p50",
  "kill_per_min_p50",
  "spawn_hp_per_min_p50",
  "raw_enemy_damage_per_min_p50",
  "effective_enemy_damage_per_min_p50",
  "waste_enemy_damage_per_min_p50",
  "waste_percent_x10_p50",
  "enemy_hits_per_primary_x100_p50",
  "arrivals_per_min_p50",
  "observed_worker_ms_p50",
];
const minuteCols = [
  "minute",
  "completed_n",
  "spawned_p50",
  "kills_p50",
  "attacks_p50",
  "enemy_primary_attacks_p50",
  "nest_attacks_p50",
  "enemy_hits_p50",
  "carry_hits_p50",
  "splash_hits_p50",
  "burst_hits_p50",
  "raw_damage_p50",
  "effective_damage_p50",
  "waste_damage_p50",
  "spawn_hp_p50",
  "spawn_weight_permille_p50",
  "arrivals_p50",
  "enemies_end_p50",
  "enemy_hp_end_p50",
  "guild_hp_end_p50",
  "alive_adv_end_p50",
  "nominal_aps_end_p50",
  "depth_end_p50",
];
const pairedCols = [
  "common_n",
  "score_delta_p50",
  "score_higher",
  "score_equal",
  "score_lower",
  "kills_delta_p50",
  "end_tick_delta_p50",
  "depth_delta_p50",
  "arrivals_delta_p50",
  "effective_damage_per_min_delta_p50",
];
const pairedMinuteCols = [
  "minute",
  "both_complete_n",
  "spawned_delta_p50",
  "kills_delta_p50",
  "effective_damage_delta_p50",
  "waste_damage_delta_p50",
  "enemy_hp_end_delta_p50",
  "guild_hp_end_delta_p50",
  "arrivals_delta_p50",
];
const hit = (a) => a[2] + a[4] + a[5] + a[6];
const attacks = (a) => a[2] + a[3];
const waste = (a) => a[7] - a[8];
const rate = (r, f) => Math.trunc((f(r.total) * 600) / r.end);
const fields = (a) => [
  a[0],
  a[1],
  attacks(a),
  a[2],
  a[3],
  hit(a),
  a[4],
  a[5],
  a[6],
  a[7],
  a[8],
  waste(a),
  a[9],
  a[10],
  a[11],
];
const zeros = Array(12).fill(0);
function resultWithoutWallTime(r) {
  const data = { ...r };
  delete data.ms;
  return data;
}
// end_tick is the tick of the terminal event. A fall at the exact boundary
// has a terminal (dead) View, not a surviving end-of-minute observation.
// The successful 15:00 finish is the only inclusive endpoint.
function completeAt(r, minute) {
  const tick = minute * 600;
  return r.snaps[minute] && (r.end > tick || (r.won && r.end === tick));
}
function row(a, base) {
  const m = (fn, p = 50) => median(a.map(fn), p);
  const fell = a.filter((r) => r.fell >= 0 && !r.won);
  const aggregate = [
    a.length,
    a.filter((r) => r.won).length,
    m((r) => r.score, 10),
    m((r) => r.score),
    m((r) => r.total[1]),
    m((r) => r.total[0]),
    m((r) => r.end),
    fell.length,
    median(fell.map((r) => r.fell)),
    m((r) => r.depth),
    m((r) => r.apex),
    m((r) => r.cap),
    m((r) => r.total[11]),
    m((r) => rate(r, attacks)),
    m((r) => rate(r, (x) => x[2])),
    m((r) => rate(r, (x) => x[3])),
    m((r) => rate(r, hit)),
    m((r) => rate(r, (x) => x[4])),
    m((r) => rate(r, (x) => x[5])),
    m((r) => rate(r, (x) => x[6])),
    m((r) => rate(r, (x) => x[0])),
    m((r) => rate(r, (x) => x[1])),
    m((r) => rate(r, (x) => x[9])),
    m((r) => rate(r, (x) => x[7])),
    m((r) => rate(r, (x) => x[8])),
    m((r) => rate(r, waste)),
    m((r) => (r.total[7] ? Math.trunc((waste(r.total) * 1000) / r.total[7]) : 0)),
    m((r) => (r.total[2] ? Math.trunc((hit(r.total) * 100) / r.total[2]) : 0)),
    m((r) => rate(r, (x) => x[11])),
    m((r) => Math.round(r.ms)),
  ];
  assert.equal(aggregate.length, aggregateCols.length);
  const minutes = [],
    pairedMinutes = [];
  for (let i = 0; i < 15; i++) {
    const active = a.filter((r) => completeAt(r, i + 1));
    if (active.length) {
      const values = active.map((r) => [...fields(r.minutes[i] ?? zeros), ...r.snaps[i + 1]]);
      minutes.push([
        i + 1,
        active.length,
        ...values[0].map((_, k) => median(values.map((v) => v[k]))),
      ]);
      assert.equal(minutes.at(-1).length, minuteCols.length);
    }
    if (base) {
      const paired = a
        .map((r, idx) => [r, base[idx]])
        .filter(([x, y]) => completeAt(x, i + 1) && completeAt(y, i + 1));
      const diff = (f) => median(paired.map(([x, y]) => f(x) - f(y)));
      if (paired.length)
        pairedMinutes.push([
          i + 1,
          paired.length,
          diff((r) => (r.minutes[i] ?? zeros)[0]),
          diff((r) => (r.minutes[i] ?? zeros)[1]),
          diff((r) => (r.minutes[i] ?? zeros)[8]),
          diff((r) => waste(r.minutes[i] ?? zeros)),
          diff((r) => r.snaps[i + 1][1]),
          diff((r) => r.snaps[i + 1][2]),
          diff((r) => (r.minutes[i] ?? zeros)[11]),
        ]);
    }
  }
  let paired = null;
  if (base) {
    assert.deepEqual(
      a.map((x) => x.seed),
      base.map((x) => x.seed),
    );
    const dif = a.map((r, i) => r.score - base[i].score);
    const d = (f) => median(a.map((r, i) => f(r) - f(base[i])));
    paired = [
      a.length,
      median(dif),
      dif.filter((x) => x > 0).length,
      dif.filter((x) => x === 0).length,
      dif.filter((x) => x < 0).length,
      d((r) => r.total[1]),
      d((r) => r.end),
      d((r) => r.depth),
      d((r) => r.total[11]),
      d((r) => rate(r, (x) => x[8])),
    ];
    assert.equal(paired.length, pairedCols.length);
  }
  // Omit elapsed wall time from deterministically reproducible digest.
  const evidence_sha256 = sha(JSON.stringify(a.map(resultWithoutWallTime)));
  return { aggregate, minutes, paired, paired_minutes: pairedMinutes, evidence_sha256 };
}
function assemble() {
  const mf = read(join(dir, "manifest.json")),
    baseSource = read(join(dir, "provenance.json"));
  assert(mf.finished && mf.seed_count === 100, "full measurement incomplete");
  assert(
    Date.parse(baseSource.captured_at) <= Date.parse(mf.finished),
    "source capture is newer than the measurement; run it again",
  );
  assert.equal(
    sha(readFileSync("packages/core/dist/sim.js")),
    mf.variants.base.base_sim_sha256,
    "base compiled sim changed",
  );
  assert.equal(
    sha(readFileSync("packages/core/dist/content/default.js")),
    mf.variants.base.base_content_sha256,
    "base compiled content changed",
  );
  assert.equal(mf.baseline_equivalence_checks, 50);
  const workerBytes = readFileSync(workerScript);
  const reproductionSha = sha(workerBytes);
  let importRelocation;
  if (reproductionSha !== baseSource.observer_script_sha256) {
    // The historical measurement identity is kept. Only equivalent relative
    // paths to the same batch export targets are accepted as a reproduction.
    const text = workerBytes.toString("utf8");
    const previous = text
      .replace(
        'await import("./node_modules/@g-iolite/batch/dist/index.js")',
        'await import("@g-iolite/batch")',
      )
      .replace('await import("../dist/index.js")', 'await import("@g-iolite/batch")');
    assert.equal(
      sha(previous),
      baseSource.observer_script_sha256,
      "measurement script changed beyond verified import relocation; rerun",
    );
    importRelocation = {
      measured_script_sha256: baseSource.observer_script_sha256,
      measured_script_git_blob: baseSource.observer_script_git_blob,
      reproduction_script_sha256: reproductionSha,
      reproduction_script_git_blob: createHash("sha1")
        .update("blob " + workerBytes.length + "\0")
        .update(workerBytes)
        .digest("hex"),
      reason:
        "Only the two batch self-package imports were changed to the same relative dist/index.js targets. Reversing those two substitutions matches the measured script SHA; all 290 repeat runs must also match.",
    };
  }
  assert.equal(mf.default_tables_sha256.slice(0, 16), baseSource.tables);
  assert.equal(mf.runtime, baseSource.runtime);
  assert.deepEqual(sourceObjects().input_objects, baseSource.input_objects, "base input changed");
  const pilotDir = ".cache/346/pilot";
  const repeatManifest = read(join(pilotDir, "manifest.json"));
  assert(
    repeatManifest.finished && repeatManifest.seed_count === 1,
    "repeat smoke measurement incomplete",
  );
  assert.equal(repeatManifest.default_tables_sha256, mf.default_tables_sha256);
  assert.deepEqual(repeatManifest.configs, mf.configs);
  for (const [name, v] of Object.entries(mf.variants)) {
    assert.equal(repeatManifest.variants[name].measured_sim_sha256, v.measured_sim_sha256);
    assert.equal(
      repeatManifest.variants[name].candidate_content_sha256,
      v.candidate_content_sha256,
    );
  }
  let repeatChecks = 0;
  const sources = { base: { ...baseSource } };
  Object.assign(sources.base, {
    observer_sim_sha256: mf.variants.base.measured_sim_sha256,
    original_sim_sha256: mf.variants.base.base_sim_sha256,
    original_content_sha256: mf.variants.base.base_content_sha256,
    baseline_equivalence_checks: 50,
  });
  for (const [name, v] of Object.entries(mf.variants)) {
    if (name === "base") continue;
    if (v.changes.length) {
      sources[name] = {
        ...baseSource,
        kind: "experiment",
        base_commit: baseSource.commit,
        base_tree: baseSource.tree,
        overlay:
          "The commit/tree identifies the unmodified base; the experiment script deterministically creates the overlay in a disposable dist copy.",
        candidate_content_sha256: v.candidate_content_sha256,
        observer_sim_sha256: v.measured_sim_sha256,
        content_changes: v.changes,
      };
    }
  }
  const cases = [];
  const expected = new Set();
  const variants = Object.keys(mf.variants);
  assert.equal(variants.length, 7);
  for (const [config, setup] of Object.entries(mf.configs)) {
    const bots = [
      config === "first-state" ? "gather" : "gather_mix",
      "reactive",
      "skilled_mix",
      "skilled_human",
      "apprentice_all",
    ];
    for (const variant of variants) {
      if (!config.startsWith("goddess-") && variant.startsWith("splash-")) continue;
      const actual = { ...setup, tuning: { ...setup.tuning } };
      if (variant === "carry-toggle")
        actual.tuning.carry_max_targets = (actual.tuning.carry_max_targets ?? 0) === 0 ? 8 : 0;
      if (variant === "splash-cap" || variant === "splash-budget")
        actual.tuning.splash_max_targets = 8;
      const sets = bots.map((bot) => {
        const name = config + "--" + variant + "--" + bot + ".json";
        expected.add(name);
        const r = read(join(dir, name)),
          b = variant === "base" ? null : read(join(dir, config + "--base--" + bot + ".json"));
        assert.deepEqual(
          r.map((x) => x.seed),
          Array.from({ length: 200 }, (_, i) => i + 1),
        );
        if (b)
          assert.deepEqual(
            b.map((x) => x.seed),
            r.map((x) => x.seed),
          );
        const repeat = read(join(pilotDir, name));
        assert.deepEqual(
          repeat.map((r) => r.seed),
          [1, 101],
        );
        for (const sample of repeat) {
          assert.deepEqual(
            resultWithoutWallTime(sample),
            resultWithoutWallTime(r.find((x) => x.seed === sample.seed)),
            name + " repeat seed " + sample.seed,
          );
          repeatChecks++;
        }
        return { bot, r, b };
      });
      for (const first of [1, 101]) {
        const select = (r) => r.filter((x) => x.seed >= first && x.seed < first + 100);
        const metrics = sets.map(({ bot, r, b }) => ({ bot, ...row(select(r), b && select(b)) }));
        cases.push({
          name: config + "--" + variant + "--" + first,
          role: variant === "base" ? "baseline" : "candidate",
          source: sources[variant] ? variant : "base",
          variant,
          baseline: config + "--base--" + first,
          config: { setup: actual, bots, seed_start: first, seed_count: 100, bot_seed: 1 },
          bot_seeds: Object.fromEntries(bots.map((k) => [k, botSeedStr(1, k)])),
          sample_count: 500,
          reproduction: [
            "docker compose run --rm node node packages/batch/experiments/attack-bottleneck.mjs full 7",
            "docker compose run --rm node node packages/batch/experiments/attack-bottleneck-summary.mjs assemble",
          ],
          metrics,
        });
      }
    }
  }
  const files = readdirSync(dir).filter((x) => x.endsWith(".json") && x.includes("--"));
  assert.equal(expected.size, 145);
  assert.equal(repeatChecks, 290);
  assert.equal(files.length, expected.size);
  assert(files.every((x) => expected.has(x)));
  assert.equal(cases.length, 58);
  assert.equal(
    cases.reduce((n, x) => n + x.sample_count, 0),
    29000,
  );
  const record = {
    measurement_format: 1,
    purpose: "攻撃間隔・余剰ダメージ配分・範囲攻撃対象数/半径の律速切り分け (#346)",
    measured_at: mf.finished,
    sources,
    variants: mf.variants,
    aggregation: {
      script: summaryScript,
      sha256: sha(readFileSync(summaryScript)),
      ...(importRelocation ? { observer_import_relocation: importRelocation } : {}),
    },
    independent_repeat_checks: repeatChecks,
    reproduction: [
      gitCommand,
      "docker compose run --rm node npm ci",
      "docker compose run --rm node npm run typecheck",
      "docker compose run --rm node node packages/batch/experiments/attack-bottleneck-summary.mjs capture",
      "docker compose run --rm node node packages/batch/experiments/attack-bottleneck.mjs full 7",
      "docker compose run --rm node node packages/batch/experiments/attack-bottleneck.mjs pilot 7",
      gitCommand,
      "docker compose run --rm node node packages/batch/experiments/attack-bottleneck-summary.mjs assemble",
    ],
    aggregate_columns: aggregateCols,
    minute_columns: minuteCols,
    paired_columns: pairedCols,
    paired_minute_columns: pairedMinuteCols,
    cases,
    metric_notes: [
      "分布は最近順位法。minuteのイベント数は完全に終えた600tick（60秒）の区間、endはその末尾のView。陥落組を除いたnを記録。end_tickが分境界と一致した陥落はその末尾の死亡Viewを含めず除外し、境界一致の勝利（15分終了）は含める。paired_minutesも同じ条件で基準と候補が共に完了した同一seedだけ。全ラン率は個々の総数×600÷end_tickの切り捨て中央値。10 tick = 1秒。",
      "attacksは敵への主打撃と巣への攻撃の合計、enemy_primary_attacksとnest_attacksに分けても記録。enemy_hitsは敵への主・carry・splash・burst打撃の合計（同じ敵への複数命中を含む）。raw_damageは敵への主・splash・burstの生成ダメージ（carryは主打撃の余剰再配分なので二重計上しない）。effective_damageは残存HPで頭打ちにした適用ダメージ、wasteはraw-effective。巣ダメージと回復は含まない。",
      "spawnは実物の敵（灯喰い含む）、spawn_weightは圧縮前相当の重み（1000=1体。spawn_cappedは別個体として出なかった数（重みへの組み込み・完全省略の両方））。spawn_hpは出現時HP、灯喰いtier補正込み。enemies/HPは時点の生存敵（灯喰い含む）。ギルド到達で消えたHPもあるため出現HPとダメージ差をそのまま残存HPとみなさない。",
      "nominal_apsは生存冒険者Viewのattack×10÷intervalの和（命中、休止、範囲、回復等を考慮しない近似）。interval-same-dpsは戦士/弓/魔法の基礎DPSを丸め誤差範囲に揃え、司祭は回復の交絡を避けて固定。splash-budgetは最大追加対象数×割合の上限を近似一致させるが実際の命中数・総ダメージは同じとは限らない。",
      "observed_worker_msは同一環境の観測付き試行の実時間近似、JIT/CPU並列負荷も含む。性能保証ではない。evidence_sha256はwall timeを除いた種別・結果hash・観測データ。",
    ],
    conclusion: "（集計後、比較結果を記入）",
    limitations: [
      "実験候補であり採用値ではない。量的比較は指定2群、5準備・5botのみ。実プレイヤー・長期の多様性、他のシード・開放状態への一般化は未検証。",
      "first-stateとmembers-5は戦士のみでsplash比較は構造上非適用。その他のAoE（burst等）の対象数・個別アビリティ、敵の攻撃や治療は変更していない。",
      "観測版は同一seedの通常 batch と50対の結果hash等を照合済み。全145条件の両群先頭を独立したpilotで再実行し、290対の結果hashと全観測値を一致確認。候補の規則版はbaseの14であり、候補が本番の14互換である意味ではない。",
    ],
  };
  // Readable metadata, compact case rows instead of huge per-run logs.
  const { cases: rows, ...rest } = record;
  const header = JSON.stringify(rest, null, 2).slice(0, -2);
  writeFileSync(
    join(dir, "record.json"),
    header +
      ',\n  "cases": [\n' +
      rows.map((r) => "    " + JSON.stringify(r)).join(",\n") +
      "\n  ]\n}\n",
  );
}
if (process.argv[2] === "capture") capture();
else if (process.argv[2] === "assemble") assemble();
else throw new Error("usage: attack-bottleneck-summary.mjs capture|assemble");
