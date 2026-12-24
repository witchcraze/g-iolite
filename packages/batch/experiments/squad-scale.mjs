// #374 isolated capacity measurement. No production file is written.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createServer } from "node:http";
import { cpus, platform, arch } from "node:os";
import process from "node:process";
import { chromium } from "playwright";
import { build } from "vite";
import { distOf, play, botSeed, parseConfigJson, formatRunsJsonl } from "../dist/index.js";
import { buildBalanceReport, parseBalanceRuns } from "../dist/balance.js";
import { RULES_VERSION, defaultSetup } from "@g-iolite/core";
import { hostCommand, sourceObjects } from "./base-pressure.mjs";
import { sha } from "./carry-comparison.mjs";
import { simulate as original } from "./squad-scale-worker.mjs";

const root = "packages/batch/",
  output = resolve(".cache/374"),
  worker = root + "experiments/squad-scale-worker.mjs";
const sizes = [4, 8, 12, 20],
  seeds = [1, 2, 101, 102, 103, 104],
  repeats = 3;
const cases = [
  ...sizes.flatMap((q) => [20, 40].map((m) => ({ q, m, seeds }))),
  ...[8, 20].map((q) => ({ q, m: 80, seeds: [1, 101] })),
];
function setupOf(q, m) {
  // all warriors isolate total starting attack, HP and speed; no purchases.
  return {
    ...defaultSetup(),
    abilities: [],
    squad_jobs: Array(q).fill("warrior"),
    squad_limit: Math.ceil(m / q),
    start: Array.from({ length: m }, (_, i) => ({ squad: (i % q) + 1, job: "warrior" })),
    tuning: {
      ...parseConfigJson(readFileSync(root + "configs/goddess-loot150.json", "utf8")).setup.tuning,
    },
  };
}
function copyPatch(dir, cap) {
  const packageDir = join(dir, "node_modules/@g-iolite/core");
  mkdirSync(packageDir, { recursive: true });
  cpSync("packages/core/dist", join(packageDir, "dist"), { recursive: true });
  cpSync("packages/core/package.json", join(packageDir, "package.json"));
  const modify = (rel, from, to) => {
    const path = join(packageDir, "dist", rel),
      raw = readFileSync(path, "utf8");
    assert.equal(raw.split(from).length, 2);
    const changed = raw.replace(from, to);
    writeFileSync(path, changed);
    return { path: rel, from, to, raw_sha256: sha(raw), patched_sha256: sha(changed) };
  };
  const patches = [
    modify("tuning.js", "MAX_SQUADS = 4;", "MAX_SQUADS = 20;"),
    modify(
      "sim.js",
      "sqMembersScratch = new Int32Array(4);",
      "sqMembersScratch = new Int32Array(20);",
    ),
    modify(
      "sim.js",
      "sqDownedScratch = new Int32Array(4);",
      "sqDownedScratch = new Int32Array(20);",
    ),
  ];
  if (cap === 80)
    patches.push(
      modify(
        "content/default.js",
        "cost: 30, growth: 12, limit: 40",
        "cost: 30, growth: 12, limit: 80",
      ),
    );
  const entry = join(dir, "worker.mjs");
  cpSync(worker, entry);
  return { entry, patches };
}
const observation = (r) => {
  const m = r.metrics,
    n = m.samples;
  const percent = (a, b) => (b ? Math.round((1000 * a) / b) : null);
  return {
    score: r.result.score,
    length: r.steps,
    kills: r.result.kills,
    nests_destroyed: r.result.nests_destroyed,
    downs: r.result.record.downs,
    arrivals: r.result.record.arrivals,
    commands: r.result.record.commands_accepted,
    mean_squads_away: m.awaySum / n,
    mean_squads_moving: m.movingSum / n,
    mean_squads_down: m.downSum / n,
    travel_sample_units_per_member: m.moveSum / r.result.adventurers,
    nest_targeted_permille: percent(m.targetedNests, m.openNests),
    near_nest_permille: percent(m.coveredNests, m.openNests),
    near_marker_permille: percent(m.coveredMarkers, m.marked),
    peak_enemies: m.maxEnemies,
    mean_enemies: m.enemySum / n,
    observations: n,
    open_nest_samples: m.openNests,
    marker_samples: m.marked,
  };
};
async function main() {
  mkdirSync(output, { recursive: true });
  const tmp = mkdtempSync(join(output, "isolated-")),
    src = sourceObjects();
  let browser, server;
  try {
    const copies = {};
    for (const cap of [40, 80]) {
      const c = copyPatch(join(tmp, "cap" + cap), cap);
      c.simulate = (await import(pathToFileURL(c.entry).href)).simulate;
      const b = await build({
        configFile: false,
        logLevel: "warn",
        build: {
          write: false,
          minify: false,
          target: "esnext",
          lib: { entry: c.entry, formats: ["es"] },
        },
      });
      const chunks = (Array.isArray(b) ? b : [b])
        .flatMap((o) => o.output)
        .filter((o) => o.type === "chunk");
      assert.equal(chunks.length, 1);
      c.bundle = chunks[0].code;
      copies[cap] = c;
    }
    server = createServer((req, res) => {
      const m = /^\/worker-(40|80)\.js$/.exec(req.url);
      if (m) {
        res.setHeader("content-type", "text/javascript");
        res.end(copies[m[1]].bundle);
      } else if (req.url === "/") {
        res.setHeader("content-type", "text/html");
        res.end("<!doctype html><title>isolated squad scale</title>");
      } else {
        res.statusCode = 404;
        res.end();
      }
    });
    await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
    const exe = process.argv[2];
    assert(process.argv.length <= 3);
    browser = await chromium.launch(
      exe ? { executablePath: exe, args: ["--no-sandbox", "--disable-dev-shm-usage"] } : {},
    );
    const page = await browser.newPage();
    await page.goto("http://127.0.0.1:" + server.address().port + "/");
    await page.evaluate(() => {
      globalThis.scaleWorkers = Object.fromEntries(
        [40, 80].map((cap) => [
          cap,
          new globalThis.Worker("/worker-" + cap + ".js", { type: "module" }),
        ]),
      );
    });
    const workerRun = (cap, input) =>
      page.evaluate(
        ({ cap, input }) =>
          new Promise((ok, fail) => {
            const w = globalThis.scaleWorkers[cap];
            w.onmessage = ({ data }) => (data.error ? fail(Error(data.error)) : ok(data));
            w.onerror = (e) => fail(Error(e.message));
            w.postMessage({ input, observe: false });
          }),
        { cap, input },
      );
    const baselines = [];
    // Existing #358 entry separately: these are normal bot runs, not fixtures.
    for (const seed of [1, 101]) {
      const cfg = parseConfigJson(readFileSync(root + "configs/goddess-loot150.json", "utf8"));
      const run = play("reactive", cfg.setup, seed, botSeed(1, "reactive")).run;
      const raw = formatRunsJsonl(
        {
          config: { ...cfg, bots: ["reactive"], seed_start: seed, seed_count: 1 },
          code_version: src.commit,
        },
        [run],
      );
      writeFileSync(join(output, "control-" + seed + ".jsonl"), raw);
      baselines.push({
        seed,
        hash: run.result.hash,
        raw_sha256: sha(raw),
        balance_sha256: sha(JSON.stringify(buildBalanceReport(parseBalanceRuns(raw), "reactive"))),
      });
    }
    const pilot = [];
    for (const q of [4, 8, 12, 20]) {
      const input = { seed: 1, setup: setupOf(q, 20) };
      if (q === 4)
        assert.deepEqual(original(input, true).result, copies[40].simulate(input, true).result);
      else assert.throws(() => original(input), /squad_jobs/);
      pilot.push({ q, hash: copies[40].simulate(input, true).result.hash });
    }
    assert.throws(() => copies[40].simulate({ seed: 1, setup: setupOf(8, 80) }), /starting party/);
    const records = [],
      tasks = [];
    for (const c of cases) {
      const cap = c.m === 80 ? 80 : 40,
        sim = copies[cap].simulate;
      for (const seed of c.seeds) {
        const input = { seed, setup: setupOf(c.q, c.m) },
          r = sim(input, true),
          r2 = sim(input, true);
        assert.deepEqual(r.result, r2.result);
        assert.deepEqual(r.metrics, r2.metrics);
        if (c.q === 4) assert.deepEqual(original(input, true).result, r.result);
        const obs = observation(r);
        tasks.push({ ...c, cap, seed, input, expected: r.result });
        records.push({ q: c.q, m: c.m, seed, hash: r.result.hash, result: r.result, metrics: obs });
      }
    }
    // Warm both runtimes and every size. Keep timings out of deterministic raw digest.
    const load = [];
    for (const c of cases) {
      const t = tasks.find((t) => t.q === c.q && t.m === c.m && t.seed === 1);
      const a = copies[t.cap].simulate(t.input),
        b = await workerRun(t.cap, t.input);
      assert.deepEqual(a.result, t.expected);
      assert.deepEqual(b.result, t.expected);
    }
    for (let rep = 0; rep < repeats; rep++) {
      for (let i = 0; i < tasks.length; i++) {
        const t = tasks[rep % 2 ? tasks.length - i - 1 : i];
        const nodeRun = () => {
          const before = process.cpuUsage(),
            a = copies[t.cap].simulate(t.input),
            cpu = process.cpuUsage(before);
          return { ...a, cpuUs: cpu.user + cpu.system };
        };
        let a, b;
        if (rep % 2) {
          b = await workerRun(t.cap, t.input);
          a = nodeRun();
        } else {
          a = nodeRun();
          b = await workerRun(t.cap, t.input);
        }
        assert.deepEqual(a.result, t.expected);
        assert.deepEqual(b.result, t.expected);
        assert.equal(a.steps, b.steps);
        load.push({
          q: t.q,
          m: t.m,
          seed: t.seed,
          rep,
          steps: a.steps,
          node_us_tick: (a.ms * 1000) / a.steps,
          node_cpu_us_tick: a.cpuUs / a.steps,
          worker_us_tick: (b.ms * 1000) / b.steps,
        });
      }
    }
    const metricNames = Object.keys(records[0].metrics);
    const compact = (xs, name) => {
      const d = distOf(
        xs
          .map((x) => x[name])
          .filter((x) => x !== null)
          .map((x) => Math.round(x * 100) / 100),
      );
      return [d.n, d.min, d.p10, d.p50, d.p90, d.max];
    };
    const groupOf = (c, group) => {
      const rows = records.filter(
        (r) => r.q === c.q && r.m === c.m && (group === 1 ? r.seed < 100 : r.seed >= 100),
      );
      const timed = load.filter(
        (r) => r.q === c.q && r.m === c.m && (group === 1 ? r.seed < 100 : r.seed >= 100),
      );
      return {
        seed_group: group,
        seeds: rows.map((r) => r.seed),
        sample_count: rows.length,
        metrics: metricNames.map((k) =>
          compact(
            rows.map((r) => r.metrics),
            k,
          ),
        ),
        load_samples: timed.length,
        load: ["node_us_tick", "node_cpu_us_tick", "worker_us_tick"].map((k) => compact(timed, k)),
      };
    };
    const pairedCols = [
      "commands",
      "nest_targeted_permille",
      "near_nest_permille",
      "near_marker_permille",
      "mean_squads_down",
      "mean_squads_away",
      "travel_sample_units_per_member",
      "length",
      "score",
    ];
    const paired = cases
      .filter((c) => c.m !== 80 && c.q !== 4)
      .map((c) => ({
        name: c.q + "s-" + c.m + "m",
        against: "4s-" + c.m + "m",
        groups: [1, 101].map((group) => {
          const sameSeeds = records.filter(
            (r) => r.q === c.q && r.m === c.m && (group === 1 ? r.seed < 100 : r.seed >= 100),
          );
          const ds = sameSeeds.map((r) => {
            const base = records.find((b) => b.q === 4 && b.m === r.m && b.seed === r.seed);
            assert(base);
            return Object.fromEntries(
              pairedCols.map((k) => [
                k,
                r.metrics[k] === null || base.metrics[k] === null
                  ? null
                  : r.metrics[k] - base.metrics[k],
              ]),
            );
          });
          return { seed_group: group, metrics: pairedCols.map((k) => compact(ds, k)) };
        }),
      }));
    const raw = JSON.stringify(records) + "\n",
      loadRaw = JSON.stringify(load) + "\n";
    const report = {
      measurement_format: 1,
      purpose: "#374: 部隊数と総人数を分けた隔離容量・地理的配置の予備検証",
      measured_at: new Date().toISOString(),
      sources: {
        base: { kind: "main", ...src, rules: RULES_VERSION, runtime: process.version },
        experiment40: {
          kind: "experiment",
          base: "base",
          patches: copies[40].patches,
          bundle_sha256: sha(copies[40].bundle),
        },
        experiment80: {
          kind: "experiment",
          base: "base",
          patches: copies[80].patches,
          bundle_sha256: sha(copies[80].bundle),
        },
      },
      analysis: {
        scripts: Object.fromEntries(
          [
            worker,
            root + "experiments/squad-scale.mjs",
            root + "experiments/base-pressure.mjs",
            root + "experiments/carry-comparison.mjs",
          ].map((p) => [p, sha(readFileSync(p))]),
        ),
      },
      reproduction: {
        host: hostCommand,
        commands: [
          "docker compose run --rm node npm ci",
          "docker compose run --rm node npx tsc -b",
          "docker compose run --rm e2e node packages/batch/experiments/squad-scale.mjs",
        ],
        notes:
          "base.commitのfresh checkoutに同版の実験2スクリプトをコピー。Git出所取得後にビルド・測定。raw_sha256、casesのmetrics、controlを照合。負荷時間とbundle_sha256（一時ディレクトリ名が生成コードのコメントに入るため計測時の証跡）は再現一致の対象外。代替Chromiumは最後に実行パス引数を渡す。",
      },
      config: {
        seeds,
        repeats,
        setup:
          "goddess-loot150 tuningのまま全員戦士段1、追加能力/購入なし。全員ラン開始時に無料配備する技術fixture（正式TP出撃とは異なる）。同一総人数では戦闘上の定数同一。各部隊の人数はID順均等割り当て。第1部隊を守備とするため総40人で守備人数10/5/4/2（4/8/12/20部隊）となり攻守配分も同時に変化。",
        policy:
          "1番はギルド。公開済みの開いた巣をID順に並べ、他部隊を順番に繰り返し割当。2秒毎に1つ変更命令（最大30/分）、死亡中は飛ばす。目的地の再割当以外の判断はしない。",
        same_total:
          "20/40人を4/8/12/20部隊で比較。80人は8/20部隊の技術ストレスのみ（両群先頭1seed）。",
      },
      environment: {
        node: process.version,
        browser: browser.version(),
        browser_executable: exe ? "explicit alternative Chromium" : "Playwright pinned",
        ...(exe && { browser_executable_sha256: sha(readFileSync(exe)) }),
        platform: platform(),
        arch: arch(),
        cpu: cpus()[0]?.model,
        logical_cpus: cpus().length,
      },
      control: baselines,
      pilot,
      verification: {
        all_rows: records.length,
        duplicate_observed_rows: records.length,
        worker_and_node_load_pairs: load.length,
        production_parity: 12,
        raw_sha256: sha(raw),
        load_sha256: sha(loadRaw),
      },
      distribution_cols: ["n", "min", "p10", "p50", "p90", "max"],
      metric_cols: metricNames,
      paired_cols: pairedCols,
      comparisons: paired,
      load_cols: ["node_us_per_tick", "node_cpu_us_per_tick", "real_chromium_worker_us_per_tick"],
      metric_notes:
        "全ランの結果と毎秒のView標本。移動距離は連続標本の生存者座標間直線距離合計/人数（経路実距離ではなく標本間の復活・再出現で過大になる場合もある）、移動中は目的地から100超、離れている部隊はギルド600超に生存者。全滅部隊は生存者0。巣/出現予告の300以内に生存者がいる率と巣への注文率は別（実際の討伐成功や経路遮断とは異なる）。敵数は標本内。n=0の分布は既存distOf規約。時間はウォームアップ後のnewSim初期化・命令判断・viewInto/step・result生成を含むラン全体の時間/ticks（償却値、純粋なstep単体コストではない）。Worker外転送/描画なし。n/seed群を区別。同seed比較は右（候補）−左（4部隊同総人数）、速度/得点差を合否にしない。",
      cases: cases.map((c) => ({
        name: c.q + "s-" + c.m + "m",
        source: c.m === 80 ? "experiment80" : "experiment40",
        role: c.q === 4 ? "baseline" : "candidate",
        config: { squads: c.q, members: c.m },
        sample_count: c.seeds.length,
        groups: [groupOf(c, 1), groupOf(c, 101)],
      })),
      playtest: {
        status: "not_run",
        observations: [],
        decision: "pending",
        questions: [
          "20部隊の一覧で目的の部隊に少ない操作で命令できるか。",
          "多方面の判断が増えすぎないか。",
        ],
      },
      limitations:
        "現行マップ標準地形・現行敵/成長・固定命令、購入なし。実試遊、UI描画/Web Workerメッセージ負荷、実スマホ、女神共有枠、ラン中出撃、実際の職/敵相性未検証。時間はこのクラウドCPUの条件のみ。総人数40→80では強さも変わる。同人数固定でも第1部隊の守備人数が変わるため、純粋な部隊数の因果効果は分離できていない。得点を合否閾値にせず、操作の面白さも証明しない。",
    };
    writeFileSync(join(output, "rows.json"), raw);
    writeFileSync(join(output, "load.json"), loadRaw);
    writeFileSync(join(output, "measurement.json"), JSON.stringify(report, null, 2) + "\n");
  } finally {
    await browser?.close();
    server?.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}
await main();
