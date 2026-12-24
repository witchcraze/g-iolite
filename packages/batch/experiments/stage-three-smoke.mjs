// #135: minimum stage-three check, not a sweep/price adjustment. Actual public
// batch.play, #117 candidate/setup resolution, #358 comparisons, #409 provenance.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import console from "node:console";
import {
  newSim,
  RejectReason,
  resolveTuning,
  RULES_VERSION,
  RUN_TICKS,
  validateSetup,
} from "@g-iolite/core";
import { setupUpTo, starsForRun } from "@g-iolite/core/meta";
import { botSeed, formatRunsJsonl, play, parseDiversityConfig } from "../dist/index.js";
import { stageCandidates, stageSetup, withLoadout } from "../dist/diversity.js";
import { buildBalanceReport, parseBalanceRuns } from "../dist/balance.js";
import {
  measurementSource,
  SIMULATION_INPUT_PATHS,
  SESSION_PRESET_INPUT_PATHS,
} from "./measurement-source.mjs";

const out = ".cache/135";
const path = "packages/batch/experiments/stage-three-smoke.mjs";
const helperPath = "packages/batch/experiments/measurement-source.mjs";
const txt = (p) => readFileSync(p, "utf8");
const json = (p) => JSON.parse(txt(p));
const sha = (s) => createHash("sha256").update(s).digest("hex");
const write = (p, v) => writeFileSync(p, JSON.stringify(v, null, 2) + "\n");
const named = [
  "squads_4",
  "members_2",
  "members_3",
  "members_4",
  "members_5",
  "start_loot_up_1",
  "income_up_1",
  "start_loot_up_2",
  "income_up_2",
];
const bots = ["gather_mix", "skilled_human", "apprentice_all", "gather_mix_goddess"];
const groups = [1, 101],
  seedCount = 5,
  botBase = 1;
const provenance = measurementSource({
  inputPaths: [
    ...SIMULATION_INPUT_PATHS,
    ...SESSION_PRESET_INPUT_PATHS,
    "packages/session/src",
    helperPath,
  ],
  manifest: out + "/source-objects.txt",
});
const exportPresets =
  "docker compose run --rm node node --input-type=module -e " +
  '\'import {resolveSetupPreset,adjutantKindForPreset} from "@g-iolite/session"; console.log(JSON.stringify(Object.fromEntries(' +
  JSON.stringify(named) +
  ".map(n=>[n,{setup:resolveSetupPreset(n),goddess:adjutantKindForPreset(n)}]))))' > " +
  out +
  "/presets.json";
const config = parseDiversityConfig(txt("packages/batch/configs/diversity-step-3.json"));
const presets = json(out + "/presets.json");
const setups = config.stages.map((s) => {
  const candidates = stageCandidates(config, s);
  assert.equal(candidates.length, 1);
  const setup = setupUpTo(s.name);
  assert.deepEqual(setup, withLoadout(stageSetup(s), candidates[0].loadout));
  if (presets[s.name]) assert.deepEqual(setup, presets[s.name].setup);
  return { name: s.name, kind: "chart_prefix", setup };
});
assert.deepEqual(setups[1].setup, presets.members_2.setup);
for (const name of named.slice(2, 5))
  setups.push({ name, kind: "members_only", setup: presets[name].setup });
assert.equal(setups.length, 12);
for (const name of named) {
  assert.equal(presets[name].goddess, "apprentice_goddess");
  assert.deepEqual(
    presets[name].setup,
    json("packages/batch/configs/" + name.replaceAll("_", "-") + ".json").setup,
  );
}
for (const { setup } of setups) {
  assert.deepEqual(validateSetup(setup), []);
  assert.deepEqual(setup.squad_jobs, Array(4).fill("warrior"));
  assert.deepEqual(setup.start, [{ squad: 1, job: "warrior" }]);
  assert.deepEqual(setup.abilities, []);
}
const source = () => ({
  kind: "main",
  ...provenance.sourceObjects(),
  rules: RULES_VERSION,
  runtime: process.version,
});
const spend = (r, node) =>
  r.record.loot_spent.find((x) => x.node === node) ?? { count: 0, loot_centi: 0 };
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const counts = (xs) => {
  const out = {};
  for (const x of xs) out[x] = (out[x] ?? 0) + 1;
  return out;
};
function checkLoot(r) {
  const rec = r.record;
  const left =
    rec.loot_start_centi +
    rec.loot_time_centi +
    rec.loot_kills_centi -
    sum(rec.loot_spent.map((x) => x.loot_centi));
  assert(left >= 0);
  assert.equal(r.loot, Math.trunc(left / 100));
  assert.equal(r.score, r.score_kills + r.score_nests + r.score_apex);
}
// Explicit entry/limit/price witnesses, not boosted test tuning.
function probe({ name, setup }) {
  const sim = newSim({ seed: 1, setup });
  const actions = [];
  const step = (q, node, reject, cost = 0) => {
    const prev = sim.result();
    const cmd = { tick: sim.tick(), type: "buy", squad: q, node };
    sim.step([cmd]);
    const r = sim.result();
    assert.equal(r.record.commands_accepted - prev.record.commands_accepted, reject ? 0 : 1);
    assert.equal(r.record.rejected.length - prev.record.rejected.length, reject ? 1 : 0);
    if (reject) assert.equal(r.record.rejected.at(-1).reason, reject);
    assert.equal(spend(r, node).loot_centi - spend(prev, node).loot_centi, cost * 100);
    assert.equal(spend(r, node).count - spend(prev, node).count, reject ? 0 : 1);
    checkLoot(r);
    actions.push([q, node, reject ?? "accepted", cost]);
  };
  step(1, "deploy", RejectReason.AlreadyDeployed);
  step(2, "recruit", RejectReason.Undeployed);
  step(3, "deploy", RejectReason.DeployOrder);
  step(2, "upgrade", RejectReason.Undeployed);
  step(2, "revive", RejectReason.Undeployed);
  // Grow a real squad to its limit, then witness the rejection.
  for (let i = 1; i < setup.squad_limit; i++) {
    const v = sim.view();
    assert(v.loot >= v.recruit_cost);
    step(1, "recruit", undefined, v.recruit_cost);
    assert.equal(sim.view().squads[0].members, i + 1);
  }
  step(1, "recruit", RejectReason.SquadLimit);
  step(1, "revive", RejectReason.NoneDowned);
  const v = sim.view();
  assert(v.loot >= v.deploy_cost);
  step(2, "deploy", undefined, v.deploy_cost);
  assert.equal(sim.view().next_deploy_squad, 3);
  const upgrade = sim.view().squads[1].upgrade_cost;
  assert(sim.view().loot >= upgrade);
  step(2, "upgrade", undefined, upgrade);
  assert.equal(sim.view().adventurers.find((a) => a.squad === 2).stage, 2);
  const r = sim.result();
  assert.equal(
    r.record.loot_time_centi,
    sim.tick() * resolveTuning(setup.tuning).tuning.loot_per_tick,
  );
  return { name, actions, inputs_sha256: sha(JSON.stringify(sim.inputs())), result_hash: r.hash };
}

function observe({ setup }, bot, seed) {
  const slots = Array.from({ length: 4 }, () => ({ max: 0, moved: 0, down_ticks: 0, returned: 0 }));
  const wasDown = [];
  let peakEnemies = 0;
  const { run, inputs } = play(bot, setup, seed, botSeed(botBase, bot), (v) => {
    let next = 0,
      members = 0;
    for (const [i, q] of v.squads.entries()) {
      const s = slots[i];
      assert(q.members >= s.max && q.members <= setup.squad_limit);
      assert.equal(q.deployed, q.members > 0);
      assert(q.downed >= 0 && q.downed <= q.members);
      if (!q.deployed) {
        if (!next) next = i + 1;
      } else {
        assert.equal(next, 0, "deployment gap");
      }
      s.max = q.members;
      members += q.members;
      s.down_ticks += Number(q.deployed && q.downed === q.members);
    }
    assert.equal(v.next_deploy_squad, next);
    assert.equal(v.adventurers.length, members);
    assert(v.loot >= 0 && v.commands_used <= v.command_cap);
    for (const a of v.adventurers) {
      if (wasDown[a.id] && !a.downed) slots[a.squad - 1].returned++;
      wasDown[a.id] = a.downed;
    }
    peakEnemies = Math.max(
      peakEnemies,
      v.enemies.length - v.apexes.filter((a) => a.present).length,
    );
  });
  const r = run.result,
    rec = r.record;
  const rejects = new Map(rec.rejected.map((x) => [x.tick + ":" + x.index, x]));
  assert.equal(rejects.size, rec.rejected.length);
  const accepted = [],
    sizes = [1, 0, 0, 0],
    rejected = [];
  let next = 2,
    index = 0;
  for (const [i, c] of inputs.entries()) {
    index = i && inputs[i - 1].tick === c.tick ? index + 1 : 0;
    const rej = rejects.get(c.tick + ":" + index);
    if (rej) {
      assert.equal(rej.type, c.type);
      assert.equal(rej.node, c.node);
      rejected.push(rej.reason);
      continue;
    }
    assert(c.squad >= 1 && c.squad <= 4);
    if (c.type === "buy" && c.node === "deploy") {
      assert.equal(c.squad, next++);
      sizes[c.squad - 1]++;
    } else {
      assert(c.squad < next, "accepted command before deployment");
      if (c.type === "buy" && c.node === "recruit")
        assert(++sizes[c.squad - 1] <= setup.squad_limit);
      if (c.type !== "buy") slots[c.squad - 1].moved++;
    }
    accepted.push(c);
  }
  assert.equal(rejected.length, rec.rejected.length);
  assert.equal(accepted.length, rec.commands_accepted);
  assert.equal(r.adventurers, sum(sizes));
  assert(sizes.every((n, i) => n >= slots[i].max)); // possible final-step purchase not seen by View
  const buys = counts(accepted.filter((c) => c.type === "buy").map((c) => c.node));
  for (const row of rec.loot_spent) assert.equal(row.count, buys[row.node] ?? 0);
  for (const node of Object.keys(buys)) assert.equal(spend(r, node).count, buys[node]);
  const t = resolveTuning(setup.tuning).tuning;
  assert(run.max_commands_per_minute <= t.commands_per_min);
  assert.equal(rec.loot_start_centi, 100 * t.start_loot);
  assert.equal(rec.loot_time_centi, r.end_tick * t.loot_per_tick);
  assert(r.end_tick > 0 && r.end_tick <= RUN_TICKS);
  assert(r.won ? r.end_tick === RUN_TICKS && r.fell_tick === -1 : r.fell_tick === r.end_tick);
  assert.equal(r.depth, rec.depth_ticks.length + 1);
  if (r.end_tick > t.first_window_start + t.window_step_ticks)
    assert(rec.spawned > 0 && rec.spawn_decided > 0);
  checkLoot(r);
  return { run, sizes, slots, peakEnemies, inputs_sha256: sha(JSON.stringify(inputs)) };
}
const caseConfig = (setup, group) => ({
  bots,
  seed_start: group,
  seed_count: seedCount,
  bot_seed: botBase,
  setup,
});
const paths = (tag) => ({ raw: out + "/" + tag + ".jsonl", meta: out + "/" + tag + ".json" });
function runAll(tag) {
  const start = source(),
    measured_at = new Date().toISOString();
  const probes = setups.map(probe),
    rows = [];
  for (const c of setups) {
    for (const group of groups)
      for (let i = 0; i < seedCount; i++)
        for (const bot of bots)
          rows.push(JSON.stringify({ case: c.name, group, ...observe(c, bot, group + i) }));
    console.log(tag, c.name, rows.length);
  }
  assert.deepEqual(source(), start);
  const raw = rows.join("\n") + "\n",
    p = paths(tag);
  writeFileSync(p.raw, raw);
  write(p.meta, {
    source: start,
    measured_at,
    script_sha256: sha(txt(path)),
    helper_sha256: sha(txt(helperPath)),
    presets_sha256: sha(txt(out + "/presets.json")),
    probes,
    raw_sha256: sha(raw),
    rows: rows.length,
    setups,
  });
  console.log(tag, rows.length, sha(raw));
}
const p105090 = (d) => [d.p10, d.p50, d.p90];
function record() {
  const a = paths("first"),
    b = paths("repeat"),
    raw = txt(a.raw);
  assert.equal(txt(b.raw), raw);
  const meta = json(a.meta),
    repeat = json(b.meta);
  assert.deepEqual({ ...meta, measured_at: "" }, { ...repeat, measured_at: "" });
  assert.deepEqual(meta.source, source());
  assert.equal(meta.script_sha256, sha(txt(path)));
  assert.equal(meta.helper_sha256, sha(txt(helperPath)));
  assert.equal(meta.presets_sha256, sha(txt(out + "/presets.json")));
  assert.equal(meta.raw_sha256, sha(raw));
  assert.deepEqual(meta.setups, setups);
  const rows = raw.trim().split("\n").map(JSON.parse);
  assert.equal(rows.length, meta.rows);
  assert.equal(rows.length, setups.length * groups.length * seedCount * bots.length);
  const parsed = new Map();
  const cases = setups.map((c) => ({
    ...c,
    groups: groups.map((group) => {
      const rs = rows.filter((x) => x.case === c.name && x.group === group);
      const batchRaw = formatRunsJsonl(
        { config: caseConfig(c.setup, group), code_version: meta.source.commit },
        rs.map((x) => x.run),
      );
      const input = parseBalanceRuns(batchRaw);
      parsed.set(c.name + ":" + group, input);
      const report = buildBalanceReport(input, "gather_mix");
      return {
        seed_start: group,
        seed_count: seedCount,
        raw_batch_sha256: sha(batchRaw),
        balance_sha256: sha(JSON.stringify(report)),
        bots: report.baseline.bots.map((s) => {
          const rr = rs.filter((x) => x.run.bot === s.bot),
            results = rr.map((x) => x.run.result),
            recs = results.map((x) => x.record);
          return {
            bot: s.bot,
            bot_seed: s.bot_seed,
            score: p105090(s.metrics.score),
            length_tick: p105090(s.metrics.length_tick),
            depth_p50: s.metrics.depth.p50,
            won: s.won,
            quiet_p50: s.metrics.quiet_tick.p50,
            mp_per_min_x10: Math.trunc(
              (6000 * sum(results.map((r) => starsForRun(r).total))) /
                sum(results.map((r) => r.end_tick)),
            ),
            spawned: sum(recs.map((r) => r.spawned)),
            kills: sum(results.map((r) => r.kills)),
            arrivals: sum(recs.map((r) => r.arrivals)),
            peak_enemies: Math.max(...rr.map((x) => x.peakEnemies)),
            tp_centi: ["loot_start_centi", "loot_time_centi", "loot_kills_centi"]
              .map((k) => sum(recs.map((r) => r[k])))
              .concat(sum(results.map((r) => r.loot))),
            buys: ["deploy", "recruit", "upgrade", "revive"].map((n) => [
              sum(results.map((r) => spend(r, n).count)),
              sum(results.map((r) => spend(r, n).loot_centi)),
            ]),
            slots: Array.from({ length: 4 }, (_, i) => [
              rr.filter((x) => x.sizes[i] > 0).length,
              Math.max(...rr.map((x) => x.sizes[i])),
              rr.filter((x) => x.sizes[i] === c.setup.squad_limit).length,
              sum(rr.map((x) => x.slots[i].moved)),
              sum(rr.map((x) => x.slots[i].returned)),
              sum(rr.map((x) => x.slots[i].down_ticks)),
            ]),
            downs: sum(recs.map((r) => r.downs)),
            cap_runs: rr.filter(
              (x) =>
                x.run.max_commands_per_minute ===
                resolveTuning(c.setup.tuning).tuning.commands_per_min,
            ).length,
            rejected: counts(recs.flatMap((r) => r.rejected.map((x) => x.reason))),
            low_high_score: s.score_examples
              ? [s.score_examples.low, s.score_examples.high].map((x) => [x.seed, x.score, x.hash])
              : [],
          };
        }),
      };
    }),
  }));
  // Compare the cumulative chart in order and the member-only sequence. The
  // latter changes apex types at 1->2 and member price at 4->5, not pure count.
  const pairs = setups
    .slice(0, 9)
    .slice(1)
    .map((c, i) => [setups[i].name, c.name]);
  pairs.push(
    ["squad_limit_up_1", "members_3"],
    ["members_3", "members_4"],
    ["members_4", "members_5"],
  );
  const comparisons = pairs.map(([left, right]) => ({
    left,
    right,
    groups: groups.map((group) => {
      const report = buildBalanceReport(
        parsed.get(left + ":" + group),
        "gather_mix",
        parsed.get(right + ":" + group),
      );
      return {
        seed_start: group,
        balance_sha256: sha(JSON.stringify(report)),
        changed_conditions: report.changed_conditions,
        bots: report.candidate_pairs.map((x) => ({
          bot: x.right_bot,
          score: [
            x.differences.score.delta.p50,
            x.differences.score.up,
            x.differences.score.equal,
            x.differences.score.down,
          ],
          length_tick: [
            x.differences.length_tick.delta.p50,
            x.differences.length_tick.up,
            x.differences.length_tick.equal,
            x.differences.length_tick.down,
          ],
          score_delta_examples: [
            x.score_delta_examples.lowest_delta,
            x.score_delta_examples.highest_delta,
          ].map((z) => [z.left.seed, z.left.score, z.right.score]),
        })),
      };
    }),
  }));
  write("packages/batch/records/measure-stage-three-smoke.json", {
    measurement_format: 1,
    purpose: "stage-three-minimum-check",
    measured_at: meta.measured_at,
    sources: { base: meta.source },
    analysis: {
      script: path,
      script_sha256: meta.script_sha256,
      helper_sha256: meta.helper_sha256,
      presets_sha256: meta.presets_sha256,
    },
    verification: {
      runs: rows.length,
      repeat_runs: rows.length,
      raw_sha256: meta.raw_sha256,
      repeat_identical: true,
      probes: meta.probes,
    },
    reproduction: {
      host: provenance.hostCommand,
      export_presets: exportPresets,
      commands: ["first", "repeat", "record"].map(
        (x) => "docker compose run --rm node node " + path + " " + x,
      ),
    },
    bot_seed: botBase,
    candidate_per_chart_stage: 1,
    aliases: { members_2: "squad_limit_up_1" },
    metric_notes: {
      score_length: "p10/p50/p90 of 5 runs; length in ticks",
      tp_centi: "sum of initial/time/kill centiTP; last entry total displayed whole TP remaining",
      buys: "[count, centiTP spent], deploy/recruit/upgrade/revive",
      slots:
        "per slot [deployed runs, max members, reached member limit runs, accepted moves, observed individual revivals, fully downed View ticks]",
      paired: "right-left median, up/equal/down counts; example [seed,left score,right score]",
      enemies: "peak actual enemy bodies excluding standing Apex, not spawn weight",
    },
    cases,
    comparisons,
    playtest: {
      status: "not_run",
      note: "Human feel not tested; existing and focused Worker/browser tests separate.",
    },
    limitations: [
      "Minimum smoke, not formal balance, MP price, duration or diversity acceptance.",
      "The pure member presets also change apex kinds at 1→2 and member upgrade cost at 4→5. Cumulative chart prefixes include TP start/time effects.",
      "gather_mix_goddess is a comparison bot after #405; historical #134 record uses old bot. No counterfactual filtered-offer count.",
    ],
  });
  console.log("record", meta.raw_sha256, rows.length);
}
mkdirSync(out, { recursive: true });
const cmd = process.argv[2];
if (cmd === "first" || cmd === "repeat") runAll(cmd);
else if (cmd === "record") record();
else throw Error("expected first, repeat, or record");
