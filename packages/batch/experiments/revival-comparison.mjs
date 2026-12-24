// #377: isolated auto-respawn delays and immediate-revive prices.
// Normal play path from #356, #357, #358. No production file written.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import process from "node:process";
import console from "node:console";
import {
  EV_DOWN,
  EV_REVIVE,
  EV_ADV_HIT,
  EV_ADV_HIT_NEST,
  EV_ENEMY_HIT,
  RULES_VERSION,
  resolveTuning,
} from "@g-iolite/core";
import {
  botSeed,
  play as normal,
  parseConfigJson,
  distOf,
  formatRunsJsonl,
} from "../dist/index.js";
import { buildBalanceReport, parseBalanceRuns } from "../dist/balance.js";
import { sourceObjects, hostCommand } from "./base-pressure.mjs";
import { instrument, sha } from "./carry-comparison.mjs";
const top = "packages/batch/",
  dir = resolve(".cache/377"),
  preps = ["first-state", "members-5", "goddess-loot600"];
const bots = (p) => [p === "first-state" ? "gather" : "gather_mix", "reactive", "skilled_human"];
const txt = (p) => readFileSync(p, "utf8");
function once(raw, from, to) {
  assert.equal(raw.split(from).length, 2, "compiled anchor " + from);
  return raw.replace(from, to);
}
// Paid priority uses only visible TP, downed flags and advertised earliest auto recovery.
// Same wrapper for every price. 5 s remaining; at most one attempt / 2 s.
// Prefer most remaining time among each squad's actual earliest revive candidate;
// no tactical or goddess judgment. Keep movement; suppress ordinary buys this tick.
const paidWrapper = `
function withPaidRevive(base){
    let next=0;
    return {useTerrain:t=>base.useTerrain?.(t),act(v){
        const cmds=base.act(v);
        if(v.tick<next || v.loot<v.revive_cost || v.commands_used>=v.command_cap)return cmds;
        let target=null;
        for(let i=0;i<v.squads.length;i++){
            const squad=i+1;
            const candidate=v.adventurers.filter(a=>a.squad===squad&&a.downed)
                .sort((a,b)=>a.revive_at-b.revive_at||a.id-b.id)[0];
            if(candidate && candidate.revive_at-v.tick>=50 &&
                (!target || candidate.revive_at>target.revive_at ||
                (candidate.revive_at===target.revive_at&&candidate.id<target.id)))target=candidate;
        }
        if(!target)return cmds;
        const moves=cmds.filter(c=>c.type!=="buy");
        if(moves.length>=v.command_cap-v.commands_used)return cmds;
        next=v.tick+20;
        return [...moves,{tick:v.tick,type:"buy",squad:target.squad,node:"revive"}];
    }};
}
`;
async function makeCopy(tmp, cost) {
  for (const p of ["core", "bots", "batch"]) {
    const dest = join(tmp, "node_modules/@g-iolite", p);
    mkdirSync(dest, { recursive: true });
    cpSync("packages/" + p + "/dist", join(dest, "dist"), { recursive: true });
    cpSync("packages/" + p + "/package.json", join(dest, "package.json"));
  }
  const path = (p) => join(tmp, "node_modules/@g-iolite", p);
  const simFile = path("core/dist/sim.js"),
    batchFile = path("batch/dist/batch.js"),
    contentFile = path("core/dist/content/default.js");
  const sim = txt(simFile),
    batch = txt(batchFile),
    content = txt(contentFile),
    probe = instrument(sim, batch);
  // Carry's read-only guild arrival/drain observations and same ordinary play hook.
  let altered = once(
    probe.batch,
    "export function play(kind, setup, runSeed, bSeed, observe, eventSink) {",
    paidWrapper +
      "\nexport function play(kind, setup, runSeed, bSeed, observe, eventSink, paid = false) {",
  );
  altered = once(
    altered,
    "return playBotWithInputs(kind, setup, bot, runSeed, u64ToDecimal(seedU64), observe, eventSink);",
    "return playBotWithInputs(kind, setup, paid ? withPaidRevive(bot) : bot, runSeed, u64ToDecimal(seedU64), observe, eventSink);",
  );
  const changedContent =
    cost === 150
      ? content
      : once(
          content,
          "kind: NodeKind.Revive, cost: 150, growth: 20",
          "kind: NodeKind.Revive, cost: " + cost + ", growth: 20",
        );
  writeFileSync(simFile, probe.sim);
  writeFileSync(batchFile, altered);
  writeFileSync(contentFile, changedContent);
  const module = await import(pathToFileURL(path("batch/dist/index.js")).href);
  return {
    play: module.play,
    source: {
      kind: "experiment",
      base: "base",
      reviveCostTable: cost,
      priceGrowthPercent: 20,
      files: {
        sim: [sha(sim), sha(probe.sim)],
        batch: [sha(batch), sha(altered)],
        content: [sha(content), sha(changedContent)],
      },
    },
  };
}
function measure(play, setup, kind, seed, paid) {
  const fallen = new Map(),
    waiting = new Map();
  const downWait = [[], []],
    contactWait = [[], []],
    contactCensor = [0, 0];
  let deaths = 0,
    revivals = [0, 0],
    awayDown = 0,
    awayAlive = 0,
    downSample = 0,
    occupiedSample = 0,
    allDownSample = 0,
    wholeDownEvents = 0,
    retreatSample = 0,
    samples = 0,
    enemySum = 0,
    peakEnemies = 0,
    arrivalLoss = 0,
    drainLoss = 0,
    paidOpportunity = 0,
    lastDownedSquads = new Set(),
    guild;
  const contact = (id, tick) => {
    const x = waiting.get(id);
    if (x) {
      contactWait[x.paid].push(tick - x.tick);
      waiting.delete(id);
    }
  };
  const event = (tick, k, a, b) => {
    if (k === EV_DOWN) {
      assert(!fallen.has(a), "duplicate death without revive");
      deaths++;
      fallen.set(a, tick);
      const prev = waiting.get(a);
      if (prev) {
        contactCensor[prev.paid]++;
        waiting.delete(a);
      }
    } else if (k === EV_REVIVE) {
      const p = b === 1 ? 1 : 0;
      assert(fallen.has(a), "revive without death");
      revivals[p]++;
      downWait[p].push(tick - fallen.get(a));
      fallen.delete(a);
      assert(!waiting.has(a));
      waiting.set(a, { tick, paid: p });
    } else if (k === EV_ADV_HIT || k === EV_ADV_HIT_NEST) contact(a, tick);
    else if (k === EV_ENEMY_HIT) contact(b, tick);
    else if (k === 111) arrivalLoss += a;
    else if (k === 112) drainLoss += a;
  };
  const watch = (v) => {
    if (v.tick % 10 !== 0) return;
    guild = { ...v.guild };
    const distant = (a) => (a.pos.x - v.guild.x) ** 2 + (a.pos.y - v.guild.y) ** 2 > 600 ** 2;
    const active = new Set(),
      remote = new Set(),
      downedRemote = new Set(),
      allDown = new Set(),
      retreat = new Set();
    for (const a of v.adventurers) {
      if (a.downed) {
        downSample++;
        if (distant(a)) downedRemote.add(a.squad);
      } else {
        active.add(a.squad);
        if (distant(a)) {
          remote.add(a.squad);
          const order = v.squads[a.squad - 1];
          if (
            order.order === "run" &&
            (order.point.x - v.guild.x) ** 2 + (order.point.y - v.guild.y) ** 2 <= 100 ** 2
          )
            retreat.add(a.squad);
        }
      }
    }
    let occupied = 0;
    for (const [i, s] of v.squads.entries())
      if (s.members > 0) {
        occupied++;
        if (s.downed === s.members) allDown.add(i + 1);
      }
    for (const q of allDown) if (!lastDownedSquads.has(q)) wholeDownEvents++;
    lastDownedSquads = allDown;
    assert.equal(active.size + allDown.size, occupied);
    occupiedSample += occupied;
    allDownSample += allDown.size;
    awayAlive += remote.size;
    awayDown += downedRemote.size;
    retreatSample += retreat.size;
    enemySum += v.enemies.length;
    peakEnemies = Math.max(peakEnemies, v.enemies.length);
    samples++;
    if (
      v.loot >= v.revive_cost &&
      v.adventurers.some((a) => a.downed && a.revive_at - v.tick >= 50)
    )
      paidOpportunity++;
  };
  const { run, inputs } = play(kind, setup, seed, botSeed(1, kind), watch, event, paid);
  const r = run.result;
  assert.equal(deaths, r.record.downs);
  assert.equal(deaths, revivals[0] + revivals[1] + fallen.size);
  assert.equal(revivals[1], r.record.loot_spent.find((s) => s.node === "revive").count);
  const occurred = Array.from(waiting.values());
  for (const x of occurred) contactCensor[x.paid]++;
  for (const p of [0, 1]) assert.equal(revivals[p], contactWait[p].length + contactCensor[p]);
  const resolved = resolveTuning(setup.tuning).tuning;
  const expectedTicks = resolved.revive_ticks;
  assert(arrivalLoss + drainLoss <= resolved.guild_durability);
  if (!r.won) assert.equal(arrivalLoss + drainLoss, resolved.guild_durability);
  assert(
    downWait[0].every((t) => t === expectedTicks),
    "auto revive timing changed",
  );
  assert(
    downWait[1].every((t) => t > 0 && t < expectedTicks),
    "unexpected paid revive delay",
  );
  const spending = Object.fromEntries(r.record.loot_spent.map((s) => [s.node, s.loot_centi]));
  const len = r.end_tick;
  const openDown = Array.from(fallen.values()).map((t) => len - t);
  const downTicks = [...downWait.flat(), ...openDown].reduce((s, n) => s + n, 0);
  const retreatCmd = inputs.filter(
    (c) =>
      (c.type === "run" || c.type === "move") &&
      c.point &&
      (c.point.x - guild.x) ** 2 + (c.point.y - guild.y) ** 2 <= 100 ** 2,
  ).length;
  assert(paid || revivals[1] === 0, "normal bot unexpected paid purchase");
  return {
    run,
    obs: {
      deaths,
      auto_revives: revivals[0],
      paid_revives: revivals[1],
      unrevived: fallen.size,
      revival_wait_ticks: downWait,
      recontact_ticks: contactWait,
      recontact_censored: contactCensor,
      down_ticks_per_member: downTicks / r.adventurers,
      sampled_down_per_s: downSample / samples,
      all_down_permille: Math.round((1000 * allDownSample) / occupiedSample),
      sampled_all_down_events: wholeDownEvents,
      avg_away_live_squads: awayAlive / samples,
      avg_away_downed_squads: awayDown / samples,
      avg_retreat_away_squads: retreatSample / samples,
      home_order_attempts: retreatCmd,
      paid_opportunity_samples: paidOpportunity,
      avg_enemies: enemySum / samples,
      peak_enemies: peakEnemies,
      arrival_hp_loss: arrivalLoss,
      hikui_hp_loss: drainLoss,
      samples,
      spent_recruit: spending.recruit,
      spent_upgrade: spending.upgrade,
      spent_revive: spending.revive,
      score: r.score,
      length: len,
      won: Number(r.won),
      depth: r.depth,
      nests: r.nests_destroyed,
      apex: r.apex_kills,
      kills: r.kills,
      commands: r.record.commands_accepted,
      quiet: run.longest_quiet,
      milestone_gap: run.longest_milestone_gap,
      arrivals: r.record.arrivals,
      adventurers: r.adventurers,
    },
  };
}
const metricCols = [
  "score",
  "length",
  "won",
  "depth",
  "nests",
  "apex",
  "kills",
  "adventurers",
  "deaths",
  "auto_revives",
  "paid_revives",
  "unrevived",
  "down_ticks_per_member",
  "sampled_down_per_s",
  "all_down_permille",
  "sampled_all_down_events",
  "avg_away_live_squads",
  "avg_away_downed_squads",
  "avg_retreat_away_squads",
  "home_order_attempts",
  "paid_opportunity_samples",
  "avg_enemies",
  "peak_enemies",
  "arrival_hp_loss",
  "hikui_hp_loss",
  "arrivals",
  "samples",
  "spent_recruit",
  "spent_upgrade",
  "spent_revive",
  "commands",
  "quiet",
  "milestone_gap",
];
const compact = (xs) => {
  const d = distOf(xs.filter((x) => x !== null).map((x) => Math.round(x * 100) / 100));
  return [d.n, d.min, d.p10, d.p50, d.p90, d.max];
};
const pairCols = [
  "length",
  "score",
  "deaths",
  "paid_revives",
  "down_ticks_per_member",
  "all_down_permille",
  "avg_away_live_squads",
  "arrival_hp_loss",
  "hikui_hp_loss",
  "spent_upgrade",
  "spent_revive",
  "milestone_gap",
];
function config(prep, bot, mult, cost, paid) {
  return { prep, bot, mult, cost, paid };
}
const conditions = [
  ...preps.flatMap((p) =>
    bots(p).flatMap((b) =>
      (p === "goddess-loot600" ? [1, 2] : [1, 2, 3]).map((m) => config(p, b, m, 150, false)),
    ),
  ),
  ...["members-5", "goddess-loot600"].flatMap((p) =>
    ["reactive", "skilled_human"].flatMap((b) =>
      [75, 150, 300].map((c) => config(p, b, 1, c, true)),
    ),
  ),
  // Paid price alone at existing policy is inert unless a bot purchases.
  ...["members-5", "goddess-loot600"].flatMap((p) =>
    [75, 300].map((c) => config(p, "reactive", 1, c, false)),
  ),
];
const pilot = conditions.filter(
  (c) =>
    c.bot === "reactive" &&
    c.mult !== 3 &&
    (c.paid ? c.cost === 150 : c.cost === 150 || c.cost === 75),
);
async function main() {
  const phase = process.argv[2];
  assert(["pilot", "full"].includes(phase) && process.argv.length === 3);
  const src = sourceObjects();
  mkdirSync(dir, { recursive: true });
  const tmp = mkdtempSync(join(dir, "isolated-"));
  try {
    const configs = Object.fromEntries(
      preps.map((p) => [p, parseConfigJson(txt(top + "configs/" + p + ".json"))]),
    );
    const copies = {};
    for (const cost of [75, 150, 300])
      copies[cost] = await makeCopy(join(tmp, "price" + cost), cost);
    const cases = [],
      records = [],
      baselines = [],
      sources = { base: { kind: "main", ...src, rules: RULES_VERSION, runtime: process.version } };
    for (const cost of [75, 150, 300]) sources["price" + cost] = copies[cost].source;
    const selected = phase === "pilot" ? pilot : conditions,
      seedGroups =
        phase === "pilot"
          ? [[1], [101]]
          : [
              [1, 2, 3],
              [101, 102, 103],
            ];
    for (const [i, c] of selected.entries()) {
      const base = configs[c.prep].setup,
        t = resolveTuning(base.tuning).tuning.revive_ticks;
      const setup =
        c.mult === 1 ? base : { ...base, tuning: { ...base.tuning, revive_ticks: t * c.mult } };
      for (const seeds of seedGroups) {
        const rows = seeds.map((seed) => measure(copies[c.cost].play, setup, c.bot, seed, c.paid));
        if (c.mult === 1 && c.cost === 150 && !c.paid) {
          const ordinary = normal(c.bot, setup, seeds[0], botSeed(1, c.bot));
          assert.deepEqual(rows[0].run, ordinary.run);
          baselines.push({
            prep: c.prep,
            bot: c.bot,
            seed: seeds[0],
            hash: ordinary.run.result.hash,
          });
        }
        const name = [c.prep, c.bot, c.mult, c.cost, c.paid ? "paid" : "ordinary", seeds[0]].join(
          "--",
        );
        if (c.mult === 1 && !c.paid && c.cost !== 150) {
          const baselineName = [c.prep, c.bot, 1, 150, "ordinary", seeds[0]].join("--");
          const baseline = records.find((r) => r.name === baselineName);
          assert(baseline);
          const withoutOffer = (rs) =>
            rs.map((r) => ({ ...r, obs: { ...r.obs, paid_opportunity_samples: 0 } }));
          assert.deepEqual(
            withoutOffer(rows),
            withoutOffer(baseline.rows),
            "price only without paid revive must be inert except visible affordability",
          );
        }
        const metrics = metricCols.map((k) => compact(rows.map((r) => r.obs[k])));
        const episodes = [0, 1].map((p) => ({
          mode: p === 0 ? "auto" : "paid",
          wait: compact(rows.flatMap((r) => r.obs.revival_wait_ticks[p])),
          contact: compact(rows.flatMap((r) => r.obs.recontact_ticks[p])),
          censored: rows.reduce((n, r) => n + r.obs.recontact_censored[p], 0),
        }));
        // #358 common analysis only when all rows use an unmodified ordinary bot.
        let common;
        if (!c.paid) {
          const jsonl = formatRunsJsonl(
            {
              config: {
                ...configs[c.prep],
                setup,
                bots: [c.bot],
                seed_start: seeds[0],
                seed_count: seeds.length,
              },
              code_version: src.commit,
            },
            rows.map((r) => r.run),
          );
          const report = buildBalanceReport(parseBalanceRuns(jsonl), c.bot);
          common = {
            raw_sha256: sha(jsonl),
            balance_report_sha256: sha(JSON.stringify(report)),
            source: "isolated observer; table cost from source key",
          };
          writeFileSync(join(dir, phase + "-" + name + ".jsonl"), jsonl);
        }
        const role = c.mult === 1 && c.cost === 150 && !c.paid ? "baseline" : "candidate";
        cases.push({
          name,
          role,
          source: "price" + c.cost,
          config: { ...c, seeds, revive_ticks: t * c.mult },
          sample_count: rows.length,
          metrics,
          episodes,
          ...(common && { common }),
        });
        records.push({ name, rows });
      }
      if ((i + 1) % 12 === 0) console.log(phase, i + 1, "/", selected.length);
    }
    const comparisons = [];
    for (const c of cases.filter((c) => c.role === "candidate")) {
      const k = c.config;
      // paid price comparisons to same paid policy at existing price; also
      // same bot without paid wrapper at unchanged delay/price.
      const refs = cases.filter(
        (b) =>
          b.config.prep === k.prep &&
          b.config.bot === k.bot &&
          b.config.seeds[0] === k.seeds[0] &&
          b.config.mult === 1 &&
          b.config.cost === 150 &&
          (!b.config.paid || (k.paid && k.cost !== 150)),
      );
      for (const b of refs) {
        const a = records.find((r) => r.name === b.name).rows,
          x = records.find((r) => r.name === c.name).rows;
        comparisons.push({
          name: c.name,
          against: b.name,
          metrics: pairCols.map((k) => compact(x.map((r, i) => r.obs[k] - a[i].obs[k]))),
        });
      }
    }
    const raw = JSON.stringify(records) + "\n";
    const report = {
      measurement_format: 1,
      purpose: "#377: 自動復活時間とTP即時復活の選択を分離",
      phase,
      measured_at: new Date().toISOString(),
      sources,
      analysis: {
        script_sha256: sha(txt(top + "experiments/revival-comparison.mjs")),
        provenance_sha256: sha(txt(top + "experiments/base-pressure.mjs")),
        probe_sha256: sha(txt(top + "experiments/carry-comparison.mjs")),
      },
      reproduction: {
        host: hostCommand,
        commands: [
          "docker compose run --rm node npm ci",
          "docker compose run --rm node npx tsc -b",
          "docker compose run --rm node node packages/batch/experiments/revival-comparison.mjs " +
            phase,
        ],
        notes:
          "base.commitのfresh checkoutに記録と同版の実験スクリプトを取得。raw SHA/ケース/対照を照合。既存botの生JSONLは別ファイル、sim balance -referenceで照合可能。実験のprice sourceは同commitの隔離差分であり、通常mainの価格値と混同しない。",
      },
      config: {
        preparations: preps,
        seed_groups: seedGroups,
        bot_seed_base: 1,
        normal_policy: "既存botはrevive購入を選ばない（結果の有料購入0を確認）",
        paid_policy:
          "既存botに、各部隊の実際の次の自動復活対象のうち5秒以上残るものを公開Viewから選び、TPがあれば2秒ごとに最大1回優先。移動を保持し当tickの通常購入を止める。女神や熟練者の最適な判断ではない。",
        prices:
          "contentのrevive cost 75/150/300（増員価格の0.75/1.5/3倍、その後既存使用毎20%成長）。自動復活の設定は実際の準備から倍率1/2/3。自動遅延の比較は既定価格・普通botのみ、価格比較は自動既定・同paid wrapper。",
      },
      verification: {
        baseline_parity: baselines,
        rows: records.reduce((n, r) => n + r.rows.length, 0),
        raw_sha256: sha(raw),
      },
      distribution_cols: ["n", "min", "p10", "p50", "p90", "max"],
      metric_cols: metricCols,
      paired_cols: pairCols,
      metric_notes:
        "10tickごとの標本。全滅率は全滅有員枠標本/有員枠標本。死亡イベント→復活イベントは完了エピソード、自動/即時別。再接敵は復活から最初の被弾または敵/巣への主攻撃（同tick可）であり実際の移動距離や接近を表すものではない。復活後未接敵で終了/再死亡は打切として件数別記。死亡→ラン終了は未復活。down_ticks_per_memberは完了＋終了で打切ったダウン時間合計/最終人数。遠方600、帰還命令先100以内は代理、実際の退避判断ではない。購入機会の粗標本は任意の倒れた冒険者に残り5秒以上・TPで費用を払えることだけを検査。実際の部隊内最早自動復活予定者が5秒以上残るかや、命令枠・選択順・方策の待機等は未検査。実際の購入可能回数ではない。到達・灯喰い損失は#356既存有効HP観測。quiet/milestoneは通常batchの定義。price比較のpaid方策は通常購入を置き換えるので他投資への影響も含む。",
      cases,
      comparisons,
      playtest: {
        status: "not_run",
        observations: [],
        decision: "pending",
        questions: [
          "復活を待つ時間に防衛・再配備の判断が必要になるか。",
          "TPでその場復活するか、自然復活を待ち育成に使うか迷えるか。",
        ],
      },
      limitations:
        "現行マップ、敵圧、TP、職、編成での隔離検証。#373/#374/#376、ボット共有操作量/女神/職・敵が変われば再測定。実試遊、端末、最適な有料復活方策は未確認。得点や15分生存のみで採否を決めない。",
    };
    writeFileSync(join(dir, phase + "-rows.json"), raw);
    writeFileSync(join(dir, phase + "-measurement.json"), JSON.stringify(report, null, 2) + "\n");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
await main();
