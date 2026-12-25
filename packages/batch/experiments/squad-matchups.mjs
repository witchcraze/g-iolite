// #372: controlled deployment encounters, not ordinary 15-minute bot runs.
// Only the disposable compiled core gets a wave-source method and read-only probes.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import process from "node:process";
import { defaultContent } from "@g-iolite/core/content";
import {
  defaultSetup,
  EV_KILL,
  EV_ENEMY_HIT,
  RULES_VERSION,
  RUN_TICKS,
  TICKS_PER_SECOND as TPS,
} from "@g-iolite/core";
import { botSeed, distOf, formatRunsJsonl, parseConfigJson, play } from "../dist/index.js";
import { buildBalanceReport, parseBalanceRuns } from "../dist/balance.js";
import { hostCommand, sourceObjects } from "./base-pressure.mjs";
import { instrument, sha } from "./carry-comparison.mjs";

const repo = "packages/batch/";
const dir = resolve(".cache/372");
const warm = 80,
  horizon = 400;
const seeds = [1, 2, 3, 4, 101, 102, 103, 104];
const jobs = { blade: "warrior", bow: "archer", splash: "mage", aid: "priest" };
const profiles = {
  single: [1200],
  pack: Array(20).fill(60),
  mixed: [600, ...Array(10).fill(60)],
};
// 1200 total HP and 160 total nominal enemy damage per volley per lane.
// Each squad always has two stage-1 starting units: a warrior + the named job.
const shape = {
  single: ["single", 0, false],
  packed: ["pack", 0, false],
  dispersed: ["pack", 0, true],
  trickle: ["pack", 5, false],
  mixed: ["mixed", 0, false],
};
const setupFor = (partners, cap) => ({
  ...defaultSetup(),
  squad_jobs: partners.map(() => "warrior"),
  squad_limit: 2,
  start: partners.flatMap((p, i) => ["warrior", jobs[p]].map((job) => ({ squad: i + 1, job }))),
  abilities: [],
  no_boss: true,
  tuning: {
    carry_max_targets: cap,
    terrain_land_count: 0,
    first_window_start: RUN_TICKS,
    small_nest_radius: 2500,
    start_open_nests: 1,
    max_open_nests: 1,
    depth_per_second: 0,
    depth_per_kill: 0,
  },
});

const textAt = (path) => readFileSync(path, "utf8");
function once(s, a, b) {
  assert.equal(s.split(a).length, 2, "compiled anchor changed: " + a);
  return s.replace(a, b);
}
async function makeProbe(tmp) {
  const coreDir = join(tmp, "core");
  cpSync("packages/core/dist", join(coreDir, "dist"), { recursive: true });
  cpSync("packages/core/package.json", join(coreDir, "package.json"));
  const path = join(coreDir, "dist/sim.js");
  const raw = textAt(path);
  let patched = instrument(raw, textAt("packages/batch/dist/batch.js")).sim;
  patched = once(
    patched,
    "    addEnemy(kind, stage, pos, weight = 1000) {",
    `    fixtureEnemy(pos, hp, attack) {
        const idx = this.addEnemy(ENEMY_NORMAL, 1, pos);
        const enemy = this.enemies[idx];
        enemy.hp = enemy.maxHP = hp;
        enemy.attack = attack;
        enemy.nest = 1;
        return enemy.id;
    }
    addEnemy(kind, stage, pos, weight = 1000) {`,
  );
  patched = once(
    patched,
    "this.rec.arrivals++;",
    "this.eventSink?.(this.tickNum,114,e.id,e.hp,0); this.rec.arrivals++;",
  );
  patched = once(
    patched,
    "a.hp = Math.min(a.maxHP, a.hp + this.healed[i]);",
    "this.eventSink?.(this.tickNum,115,a.id,Math.min(a.maxHP - a.hp,this.healed[i]),0); a.hp = Math.min(a.maxHP, a.hp + this.healed[i]);",
  );
  writeFileSync(path, patched);
  return {
    core: await import(pathToFileURL(join(coreDir, "dist/index.js")).href),
    raw: sha(raw),
    probe: sha(patched),
  };
}
function layout(seed, guild, lane) {
  // Four mirror/rotation patterns. Both dispatches of a seed use the very same wave.
  const side = (lane === 0 ? 1 : -1) * (seed % 2 ? 1 : -1);
  const vertical = seed % 4 < 2;
  return (f, t) => ({
    x: guild.x + (vertical ? t : f) * side,
    y: guild.y + (vertical ? f : t) * side,
  });
}
function wavePlan(profile, seed, lane, place) {
  const [kind, gap, spread] = shape[profile];
  const list = profiles[kind],
    n = list.length;
  return list.map((hp, i) => {
    const slot = (i * 7 + seed) % n;
    const across = n === 1 ? 0 : Math.trunc(((2 * slot - (n - 1)) * (spread ? 150 : 12)) / (n - 1));
    return {
      tick: warm + i * gap,
      lane,
      hp,
      attack: (hp * 2) / 15,
      pos: place(620 + ((seed * 11 + i * 3) % 17), across),
    };
  });
}

export function encounter(core, seed, partners, kinds, cap, posts, onEvent) {
  assert.equal(partners.length, kinds.length);
  assert.deepEqual(
    [...posts].sort((a, b) => a - b),
    partners.map((_, i) => i),
  );
  const deathTick = [],
    lanes = new Map();
  let firstHit = null,
    arrivals = 0;
  let generated = 0,
    main = 0,
    carry = 0,
    splash = 0,
    splashGen = 0,
    effective = 0,
    heal = 0,
    incoming = 0,
    leakedHp = 0;
  const s = core.newSim({ seed, setup: setupFor(partners, cap) }, (tick, kind, a, b, c) => {
    onEvent?.(tick, kind, a, b, c);
    if (kind === 101) {
      generated += b;
      main += c;
    }
    if (kind === 102) carry += b;
    if (kind === 104) {
      splashGen += b;
      splash += c;
    }
    if (kind === 107) effective += a;
    if (kind === 114) {
      leakedHp += b;
      assert(lanes.has(a));
      arrivals++;
    }
    if (kind === 115) heal += b;
    if (kind === EV_ENEMY_HIT) incoming += c;
    if (kind === EV_KILL) {
      assert(lanes.has(a));
      deathTick.push([lanes.get(a), tick]);
    }
    if (kind === 108) throw Error("unexpected kill-burst in unequipped encounter");
  });
  const initial = s.view();
  const funcs = kinds.map((_, i) => layout(seed, initial.guild, i));
  const schedule = kinds
    .flatMap((k, i) => wavePlan(k, seed, i, funcs[i]))
    .sort((a, b) => a.tick - b.tick);
  for (let i = 0; i < kinds.length; i++) {
    const items = schedule.filter((x) => x.lane === i);
    assert.equal(
      items.reduce((n, x) => n + x.hp, 0),
      1200,
    );
    assert.equal(
      items.reduce((n, x) => n + x.attack, 0),
      160,
    );
  }
  const cmds = posts.map((lane, i) => ({
    type: "move",
    squad: i + 1,
    tick: 0,
    point: funcs[lane](450, 0),
  }));
  let at = 0,
    elapsed = 0,
    queueTicks = 0;
  for (let t = 0; t < warm + horizon && !s.over(); t++) {
    if (t === warm) {
      const v = s.view();
      assert.equal(v.enemies.length, 0);
      for (const a of v.adventurers)
        assert.deepEqual(a.pos, cmds[a.squad - 1].point, "not stationed");
    }
    while (at < schedule.length && schedule[at].tick === t) {
      const f = schedule[at++];
      assert(Number.isSafeInteger(f.attack));
      lanes.set(s.fixtureEnemy(f.pos, f.hp, f.attack), f.lane);
    }
    const prev = effective;
    s.step(t === 0 ? cmds : []);
    if (t < warm) continue;
    const view = s.view();
    if (effective > prev && firstHit === null) firstHit = t - warm;
    queueTicks += view.enemies.length;
    elapsed = t - warm + 1;
    if (at === schedule.length && view.enemies.length === 0) break;
  }
  const end = s.view(),
    r = s.result();
  assert.equal(r.record.rejected.length, 0);
  assert.equal(r.record.commands_accepted, cmds.length);
  assert.equal(r.record.spawned, at);
  assert.equal(at, schedule.length);
  assert.equal(r.nests_destroyed, 0);
  assert.equal(r.depth, 1);
  assert.equal(r.apex_kills, 0);
  assert.equal(r.record.arrivals, arrivals);
  assert.equal(r.kills, deathTick.length);
  assert.equal(main + carry + splash, effective);
  const residual = end.enemies.reduce((n, e) => n + e.hp, 0);
  assert.equal(effective + leakedHp + residual, 1200 * kinds.length);
  assert.equal(at, r.kills + arrivals + end.enemies.length);
  const last = deathTick.at(-1)?.[1];
  const clear = r.kills === at ? last - warm + 1 : null;
  return {
    seed,
    hash: r.hash,
    first_hit_tick: firstHit,
    clear_ticks: clear,
    lane_clear: kinds.map((_, i) => {
      const ys = deathTick.filter((x) => x[0] === i);
      return ys.length === schedule.filter((x) => x.lane === i).length
        ? ys.at(-1)[1] - warm + 1
        : null;
    }),
    elapsed_ticks: elapsed,
    kills: r.kills,
    leaks: r.record.arrivals,
    residual,
    queued_enemy_ticks: queueTicks,
    generated: generated + splashGen,
    effective,
    main,
    carry,
    splash,
    healed: heal,
    incoming,
    downs: r.record.downs,
    guild_loss: initial.guild_durability - end.guild_durability,
    dps: Math.round((effective * TPS) / elapsed),
    kills_per_10s: Math.round((r.kills * TPS * 10) / elapsed),
    waste_permille:
      generated + splashGen === 0
        ? null
        : Math.round(1000 * (1 - effective / (generated + splashGen))),
  };
}
const metricCols = [
  "clear_n",
  "clear_p50_ticks",
  "min_clear_ticks",
  "max_clear_ticks",
  "kills",
  "leaks",
  "queue_enemy_ticks",
  "effective_dps",
  "kills_per_10s",
  "waste_permille",
  "carry_hp",
  "splash_hp",
  "healed_hp",
  "enemy_hits_raw_hp",
  "downs",
  "guild_loss",
];
function summary(rows) {
  const p = (k) => {
    const a = rows.map((r) => r[k]).filter((x) => x !== null);
    return a.length ? distOf(a).p50 : null;
  };
  const clears = rows.map((r) => r.clear_ticks).filter((x) => x !== null);
  return [
    clears.length,
    p("clear_ticks"),
    clears.length ? Math.min(...clears) : null,
    clears.length ? Math.max(...clears) : null,
    ...[
      "kills",
      "leaks",
      "queued_enemy_ticks",
      "dps",
      "kills_per_10s",
      "waste_permille",
      "carry",
      "splash",
      "healed",
      "incoming",
      "downs",
      "guild_loss",
    ].map(p),
  ];
}
async function mainFn() {
  assert.deepEqual(process.argv.slice(2), [], "run without arguments at repository root");
  mkdirSync(dir, { recursive: true });
  const tmp = mkdtempSync(join(dir, "isolated-"));
  try {
    const { core, raw, probe } = await makeProbe(tmp);
    const sig = sourceObjects(),
      content = defaultContent(),
      started = new Date().toISOString();
    // Check the observer on an ordinary run; never compare its score to a staged encounter.
    const config = parseConfigJson(textAt(repo + "configs/goddess-loot150.json"));
    const baseline = [];
    for (const seed of [1, 101]) {
      const ordinary = play("reactive", config.setup, seed, botSeed(1, "reactive"));
      const s = core.newSim({ seed, setup: config.setup }, () => {});
      const log = ordinary.inputs;
      let idx = 0;
      while (!s.over()) {
        const t = s.tick(),
          start = idx;
        while (idx < log.length && log[idx].tick === t) idx++;
        s.step(log.slice(start, idx));
      }
      assert.equal(idx, log.length);
      assert.deepEqual(s.result(), ordinary.run.result);
      const ordinaryFile = "control-" + seed + ".jsonl";
      const jsonl = formatRunsJsonl(
        {
          config: { ...config, bots: ["reactive"], seed_start: seed, seed_count: 1 },
          code_version: sig.commit,
        },
        [ordinary.run],
      );
      writeFileSync(join(dir, ordinaryFile), jsonl);
      const report = buildBalanceReport(parseBalanceRuns(jsonl), "reactive");
      baseline.push({
        seed,
        hash: s.result().hash,
        bot_seed: ordinary.run.bot_seed,
        run_sha256: sha(jsonl),
        balance_report_sha256: sha(JSON.stringify(report)),
        reproduction:
          "npm run sim -- balance -runs .cache/372/" + ordinaryFile + " -reference reactive",
      });
    }
    const cases = [],
      rows = [],
      dispatch = {};
    const run = (partners, kinds, cap, posts = partners.map((_, i) => i)) => {
      const sample = seeds.map((seed) => encounter(core, seed, partners, kinds, cap, posts));
      const item = { partners, kinds, cap, posts, rows: sample };
      rows.push(item);
      cases.push({
        source: "experiment",
        role: cap === 0 ? "baseline" : "candidate",
        sample_count: sample.length,
        partners,
        kinds,
        posts,
        cap,
        metrics: summary(sample),
      });
      return sample;
    };
    for (const cap of [0, 8]) {
      for (const name of Object.keys(shape))
        for (const partner of Object.keys(jobs)) run([partner], [name], cap);
      const a = run(["blade", "splash"], ["single", "packed"], cap);
      const b = run(["blade", "splash"], ["single", "packed"], cap, [1, 0]);
      dispatch[cap] = seeds.map((seed, i) => [
        seed,
        a[i].lane_clear,
        b[i].lane_clear,
        a[i].queued_enemy_ticks,
        b[i].queued_enemy_ticks,
      ]);
    }
    const script = fileURLToPath(import.meta.url);
    const rawRows = JSON.stringify(rows) + "\n";
    const out = {
      measurement_format: 1,
      purpose: "#372: 等HPの敵構成と部隊配置を隔離比較する。敵/職の新仕様や総合点を決めない。",
      measured_at: started,
      sources: {
        base: {
          kind: "main",
          ...sig,
          rules: RULES_VERSION,
          tables_sha256: sha(JSON.stringify(content)),
          runtime: process.version,
        },
        experiment: {
          kind: "experiment",
          base: "base",
          compiled_sim_sha256: raw,
          observed_sim_sha256: probe,
          analysis_sha256: Object.fromEntries(
            [
              script,
              repo + "experiments/base-pressure.mjs",
              repo + "experiments/carry-comparison.mjs",
            ].map((p) => [p.split("/").at(-1), sha(readFileSync(p))]),
          ),
        },
      },
      reproduction: {
        host: hostCommand,
        commands: [
          "docker compose run --rm node npm ci",
          "docker compose run --rm node npx tsc -b",
          "docker compose run --rm node node packages/batch/experiments/squad-matchups.mjs",
        ],
        instructions:
          "base.commit の新しいcheckoutに、この記録と同じ版の測定スクリプトをコピー。ホストの出所取得→依存導入・ビルド→隔離測定。生成した .cache/372/measurement.json のケース・出所・raw_sha256 を照合。時刻は照合対象外。",
      },
      prior_evidence: ["attack-bottleneck", "carry-comparison", "base-pressure"].map((name) => {
        const path = repo + "records/measure-" + name + ".json";
        const record = JSON.parse(textAt(path));
        return { path, sha256: sha(readFileSync(path)), measured_at: record.measured_at };
      }),
      control: baseline,
      config: {
        seeds,
        bot: "固定命令（開始時に各部隊に移動1回、購入なし）; 通常runの対照のみreactive",
        jobs,
        stage: 1,
        stage_note: "戦闘上の初期強さ段1。職は比較用に開放済み。恒久解放チャートの段1ではない。",
        partners: "各2人: 戦士1＋表の職1。継承・追加アビリティなし。2正面は同じ4人の配置のみ交換。",
        wave_hp: profiles,
        shape,
        base_tick: warm,
        horizon_ticks: horizon,
        ticks_per_second: TPS,
        total_hp_per_lane: 1200,
        total_enemy_attack_per_volley: 160,
        gap_unit: "ticks per successive enemy",
        spread: "lateral half-width 12 or 150 world units",
        posts:
          "zero-based assignment indexed by immutable squad number; fixed wave lanes: single=post0, packed=post1 for paired deployment",
        caps: "0 and 8 isolate carry only (do not equate these arena fixtures to real first-state or unlocked setups)",
      },
      metric_notes:
        "各caseは同じ8seed。clear_n/min_clear_ticks/max_clear_ticks以外はseedごとの値のp50（clearのみ全滅達成seedに限定、不成立はnull）。体数・HP・時間は波の開始から全撃破/全退場/400tick打切りまで。DPSは突破/残存敵から削れた分も含む実効ダメージ/経過秒（削れていないHPは含めない）。余剰率は主打撃+範囲の生成ダメージに対する未消化分でcarryの転送を二重加算しない。queueは各tick末の生存敵数合計。被弾は敵が与えた軽減後の生ダメージ（過剰分含む）；回復は実HPに入った量。clearは突破/打切りを成功扱いしない。",
      metric_cols: metricCols,
      sample_count: rows.reduce((n, x) => n + x.rows.length, 0),
      cases,
      dispatch: {
        columns: [
          "seed",
          "blade→single・splash→pack の各殲滅tick",
          "逆配置の各殲滅tick",
          "前者の滞留敵tick",
          "後者の滞留敵tick",
        ],
        by_cap: dispatch,
      },
      raw_sha256: sha(rawRows),
      playtest: {
        status: "not_run",
        observations: [],
        decision: "pending",
        questions: [
          "拠点の予告だけで適した部隊を自分で選べるか。",
          "配置変更で戦況が好転したと分かるか。",
          "迎撃で支援職の価値が低かった結果は、連戦でも続くか。",
        ],
      },
      limitations:
        "固定迎撃位置、平地、通常敵の移動・攻撃を使いHPと攻撃のみ合成。密集/分散は出現位置であり移動中の自然な再密集を許す。ボス/巣を普通の高HP敵とは同一視しない。実試遊、地形・長いラン経済、上位職・女神AIの優位は未確認。",
    };
    writeFileSync(join(dir, "rows.json"), rawRows);
    writeFileSync(join(dir, "measurement.json"), JSON.stringify(out, null, 2) + "\n");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) await mainFn();
