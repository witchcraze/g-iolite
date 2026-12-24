// #134: minimum unlock-step-2 check; use live batch/core contracts, not simulated substitutes.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import console from "node:console";
import {
  RULES_VERSION,
  RUN_TICKS,
  RejectReason,
  checkContent,
  defaultContent,
  firstStateSetup,
  moreSquadsSetup,
  newSim,
  resolveTuning,
  runSim,
  strictUpgrades,
  validateSetup,
} from "@g-iolite/core";
import { createGatherMix } from "@g-iolite/bots";
import {
  botSeed,
  distOf,
  formatRunsJsonl,
  play,
  runDiversity,
  formatRecord,
  parseRecord,
} from "../dist/index.js";
import { buildBalanceReport, parseBalanceRuns } from "../dist/balance.js";
import { stageSetup, withLoadout } from "../dist/diversity.js";
import { hostCommand, sourceObjects, sha } from "./base-pressure.mjs";

const out = ".cache/134";
const scriptPath = "packages/batch/experiments/stage-two-smoke.mjs";
const oldPath = "packages/batch/records/diversity-step-2.json";
const named = ["first_state", "squads_2", "squads_3", "squads_4"];
const bots = [
  "gather_mix",
  "reactive",
  "skilled_human",
  "skilled_mix",
  "gather_mix_goddess",
  "apprentice_all",
  "goddess_all",
];
const groups = [1, 101];
const botBase = 1;
const txt = (p) => readFileSync(p, "utf8");
const json = (p) => JSON.parse(txt(p));
const write = (p, v) => writeFileSync(p, JSON.stringify(v, null, 2) + "\n");
const sessionPaths = [
  "packages/session/src/presets.ts",
  "packages/session/src/index.ts",
  "packages/session/src/session.ts",
  "packages/session/package.json",
  "packages/session/tsconfig.json",
];
const host =
  hostCommand +
  " && mkdir -p " +
  out +
  ' && test -z "$(git status --porcelain -- ' +
  sessionPaths.join(" ") +
  ')" && git rev-parse ' +
  sessionPaths.map((p) => "HEAD:" + p).join(" ") +
  " > " +
  out +
  "/session-objects.txt";
const exportCommand =
  "docker compose run --rm node node --input-type=module -e " +
  '\'import {resolveSetupPreset,adjutantKindForPreset} from "@g-iolite/session"; console.log(JSON.stringify(Object.fromEntries(' +
  JSON.stringify(named) +
  ".map(name => [name,{setup:resolveSetupPreset(name),goddess:adjutantKindForPreset(name)}]))))' > " +
  out +
  "/presets.json";
const preset = json(out + "/presets.json");
const cfgOld = json("packages/batch/configs/diversity-step-2.json");
const setups = named.map((name, i) => {
  const { setup, goddess } = preset[name];
  assert.equal(goddess, "apprentice_goddess");
  assert.deepEqual(setup, i === 0 ? firstStateSetup() : moreSquadsSetup(i + 1));
  assert.deepEqual(setup, json("packages/batch/configs/" + name.replace("_", "-") + ".json").setup);
  assert.deepEqual(
    setup,
    withLoadout(stageSetup(cfgOld.stages[i]), { squad_jobs: setup.squad_jobs, abilities: [] }),
  );
  return { name, setup, kind: "named" };
});
const common = setups[1].setup;
for (const n of [1, 3, 4])
  setups.push({
    name: "count_only_" + n,
    kind: "isolated",
    setup: { ...common, squad_jobs: Array(n).fill("warrior") },
  });
for (const { setup } of setups) {
  assert.deepEqual(validateSetup(setup), []);
  assert.deepEqual(setup.start, [{ squad: 1, job: "warrior" }]);
  assert.equal(setup.squad_limit, 1);
  assert.deepEqual(setup.apex_kinds, ["fortress"]);
  assert.deepEqual(setup.unlocked, { jobs: ["warrior"], abilities: [] });
}
assert.deepEqual(checkContent(defaultContent()), []);
assert.deepEqual(strictUpgrades(defaultContent()), []);
function provenance() {
  const source = sourceObjects();
  const ids = txt(out + "/session-objects.txt")
    .trim()
    .split(/\s+/);
  assert.equal(ids.length, sessionPaths.length);
  for (const [i, path] of sessionPaths.entries()) {
    const bytes = readFileSync(path);
    const oid = createHash("sha1")
      .update("blob " + bytes.length + "\0")
      .update(bytes)
      .digest("hex");
    assert.equal(oid, ids[i], "dirty/stale session object " + path);
    source.input_objects[path] = oid;
  }
  return {
    kind: "main",
    ...source,
    rules: RULES_VERSION,
    runtime: process.version,
    tables_sha256: sha(JSON.stringify(defaultContent())),
  };
}
const buy = (sim, squad, node) => ({ tick: sim.tick(), type: "buy", squad, node });
const spendFor = (result, node) =>
  result.record.loot_spent.find((x) => x.node === node) ?? { count: 0, loot_centi: 0 };
const checkLoot = (r) => {
  const rec = r.record;
  const spent = rec.loot_spent.reduce((sum, x) => sum + x.loot_centi, 0);
  const left = rec.loot_start_centi + rec.loot_time_centi + rec.loot_kills_centi - spent;
  assert(left >= 0);
  assert.equal(r.loot, Math.trunc(left / 100));
  assert.equal(r.score, r.score_kills + r.score_nests + r.score_apex);
};
// Deliberate legal/illegal input witnesses for every condition: the same one-person
// limit and prices as the bot runs, not a boosted debug setup.
function probe({ name, setup }) {
  const sim = newSim({ seed: 1, setup });
  const start = sim.view();
  const n = setup.squad_jobs.length;
  const costs = [];
  const rejected = [];
  const initialBad = [buy(sim, 1, "deploy"), buy(sim, 1, "recruit")];
  const expected = [RejectReason.AlreadyDeployed, RejectReason.SquadLimit];
  if (n > 1) {
    initialBad.push(
      { tick: sim.tick(), type: "move", squad: 2, point: start.guild },
      buy(sim, 2, "recruit"),
      buy(sim, 2, "upgrade"),
      buy(sim, 2, "revive"),
    );
    expected.push(...Array(4).fill(RejectReason.Undeployed));
  }
  if (n >= 3) {
    initialBad.push(buy(sim, 3, "deploy"));
    expected.push(RejectReason.DeployOrder);
  }
  sim.step(initialBad);
  const afterBad = sim.result();
  assert.deepEqual(
    afterBad.record.rejected.map((x) => x.reason),
    expected,
  );
  assert.equal(afterBad.record.commands_accepted, 0);
  assert(afterBad.record.loot_spent.every((x) => x.count === 0 && x.loot_centi === 0));
  assert.equal(sim.view().loot, start.loot);
  rejected.push(...expected);
  for (let q = 2; q <= n; q++) {
    const before = sim.view();
    assert.equal(before.next_deploy_squad, q);
    assert.equal(before.deploy_cost, before.recruit_cost);
    assert(before.deploy_cost > 0 && before.loot >= before.deploy_cost);
    costs.push(before.deploy_cost);
    sim.step([buy(sim, q, "deploy"), buy(sim, q, "recruit"), buy(sim, q, "deploy")]);
    const after = sim.view();
    assert.equal(after.loot, before.loot - before.deploy_cost);
    assert.deepEqual(
      after.squads.map((x) => x.members),
      Array.from({ length: n }, (_, i) => Number(i < q)),
    );
    assert.equal(after.next_deploy_squad, q < n ? q + 1 : 0);
    assert.deepEqual(
      sim
        .result()
        .record.rejected.slice(-2)
        .map((x) => x.reason),
      [RejectReason.SquadLimit, RejectReason.AlreadyDeployed],
    );
    rejected.push(RejectReason.SquadLimit, RejectReason.AlreadyDeployed);
  }
  const r = sim.result();
  assert.equal(r.record.commands_accepted, n - 1);
  assert.equal(spendFor(r, "deploy").count, n - 1);
  assert.equal(
    spendFor(r, "deploy").loot_centi,
    costs.reduce((a, b) => a + b * 100, 0),
  );
  assert.equal(spendFor(r, "recruit").count, 0);
  checkLoot(r);
  const fixed = { seed: 1, setup };
  const inputs = sim.inputs();
  const full = runSim(fixed, inputs);
  assert.deepEqual(runSim(fixed, inputs), full);
  return {
    name,
    initial_tp: start.loot,
    costs_tp: costs,
    rejected,
    accepted: n - 1,
    full_replay_hash: full.hash,
    inputs_sha256: sha(JSON.stringify(inputs)),
  };
}
function observeRun(c, kind, seed, prices) {
  const n = c.setup.squad_jobs.length;
  const slots = Array.from({ length: n }, (_, q) => ({
    first_deploy_tick: q === 0 ? 0 : null,
    observed_deployed: false,
    max_members: 0,
    alive_ticks: 0,
    fully_downed_ticks: 0,
    recovery_transitions: 0,
    away_samples: 0,
    moves: 0,
    rejected_deploy: 0,
    affordable_deploy_ticks: 0,
    filtered_person_offer_ticks: 0,
  }));
  const lastDown = Array(n).fill(false);
  const deployTicks = [];
  const mixedPerson =
    kind === "gather_mix_goddess" || kind === "skilled_mix" ? createGatherMix() : null;
  let views = 0,
    samples = 0,
    peakEnemies = 0;
  const { run, inputs } = play(kind, c.setup, seed, botSeed(botBase, kind), (v) => {
    assert.equal(v.squads.length, n);
    let next = 0;
    for (const [i, q] of v.squads.entries()) {
      const s = slots[i];
      assert(q.members === 0 || q.members === 1);
      assert.equal(q.deployed, q.members > 0);
      assert(q.downed >= 0 && q.downed <= q.members);
      if (q.deployed) {
        assert.equal(next, 0, "deployment gap");
        s.observed_deployed = true;
      } else {
        assert(!s.observed_deployed, "deployed slot disappeared");
        if (next === 0) next = i + 1;
      }
      s.max_members = Math.max(s.max_members, q.members);
      s.alive_ticks += Number(q.members > q.downed);
      const down = q.deployed && q.downed === q.members;
      s.fully_downed_ticks += Number(down);
      if (lastDown[i] && !down) {
        assert(q.deployed);
        s.recovery_transitions++;
      }
      lastDown[i] = down;
    }
    assert.equal(v.next_deploy_squad, next);
    assert.equal(
      v.adventurers.length,
      v.squads.reduce((s, q) => s + q.members, 0),
    );
    assert(v.loot >= 0 && v.commands_used <= v.command_cap);
    peakEnemies = Math.max(
      peakEnemies,
      v.enemies.length - v.apexes.filter((a) => a.present).length,
    );
    if (
      next !== 0 &&
      v.deploy_cost > 0 &&
      v.loot >= v.deploy_cost &&
      v.commands_used < v.command_cap
    ) {
      slots[next - 1].affordable_deploy_ticks++;
      // The public-view gather_mix choice may be discarded by withGoddesses, which owns squad 1.
      // The diagnostic bot is stateless and its proposal is never submitted to the run.
      if (mixedPerson?.act(v).some((cmd) => cmd.squad === 1))
        slots[next - 1].filtered_person_offer_ticks++;
    }
    if (v.tick % 10 === 0) {
      samples++;
      for (const adv of v.adventurers) {
        assert.equal(adv.job, "warrior");
        if (!adv.downed && (adv.pos.x - v.guild.x) ** 2 + (adv.pos.y - v.guild.y) ** 2 > 300 ** 2)
          slots[adv.squad - 1].away_samples++;
      }
    }
    views++;
  });
  const r = run.result,
    rec = r.record;
  const refused = new Map(rec.rejected.map((x) => [x.tick + ":" + x.index, x]));
  assert.equal(refused.size, rec.rejected.length);
  const rejectedReasons = {};
  let next = 2,
    index = 0,
    accepted = 0,
    deploySpend = 0,
    matches = 0;
  const counts = {};
  for (const [i, cmd] of inputs.entries()) {
    index = i > 0 && inputs[i - 1].tick === cmd.tick ? index + 1 : 0;
    const rej = refused.get(cmd.tick + ":" + index);
    if (rej) {
      matches++;
      rejectedReasons[rej.reason] = (rejectedReasons[rej.reason] ?? 0) + 1;
      if (cmd.type === "buy" && cmd.node === "deploy" && slots[cmd.squad - 1])
        slots[cmd.squad - 1].rejected_deploy++;
      continue;
    }
    accepted++;
    assert(cmd.squad >= 1 && cmd.squad <= n);
    if (cmd.type === "buy" && cmd.node === "deploy") {
      assert.equal(cmd.squad, next, "accepted out-of-order/duplicate deploy");
      slots[next - 1].first_deploy_tick = cmd.tick;
      deployTicks.push(cmd.tick);
      deploySpend += prices[next - 2] * 100;
      next++;
    } else {
      assert(cmd.squad < next, "accepted command for undeployed slot");
      assert(
        !(cmd.type === "buy" && cmd.node === "recruit"),
        "accepted recruit despite one-member limit",
      );
      if (cmd.type !== "buy") slots[cmd.squad - 1].moves++;
    }
    if (cmd.type === "buy") counts[cmd.node] = (counts[cmd.node] ?? 0) + 1;
  }
  assert.equal(matches, rec.rejected.length);
  assert.equal(accepted, rec.commands_accepted);
  assert.equal(r.adventurers, next - 1);
  assert.equal(spendFor(r, "deploy").count, next - 2);
  assert.equal(spendFor(r, "deploy").loot_centi, deploySpend);
  assert.equal(spendFor(r, "recruit").loot_centi, 0);
  for (const row of rec.loot_spent) assert.equal(row.count, counts[row.node] ?? 0);
  for (const slot of slots) {
    assert(slot.first_deploy_tick !== null || !slot.observed_deployed);
    if (!slot.observed_deployed && slot.first_deploy_tick !== null)
      assert(
        slot.first_deploy_tick >= views - 1,
        "deployed slot not observed before terminal step",
      );
  }
  const tuning = resolveTuning(c.setup.tuning).tuning;
  assert(run.max_commands_per_minute <= tuning.commands_per_min);
  assert.equal(rec.loot_start_centi, tuning.start_loot * 100);
  assert(r.end_tick > 0 && r.end_tick <= RUN_TICKS);
  assert(r.won ? r.end_tick === RUN_TICKS && r.fell_tick === -1 : r.fell_tick === r.end_tick);
  assert.equal(r.depth, rec.depth_ticks.length + 1);
  assert(rec.spawned >= 0 && rec.spawn_decided >= 0);
  if (r.end_tick > tuning.first_window_start + tuning.window_step_ticks)
    assert(rec.spawned > 0 && rec.spawn_decided > 0, "enemy appearance stopped");
  checkLoot(r);
  return {
    run,
    activity: {
      views,
      samples,
      slots,
      rejectedReasons,
      deployed: next - 1,
      deploySpend,
      deployTicks,
      peakEnemies,
    },
    inputs_sha256: sha(JSON.stringify(inputs)),
  };
}
const scriptHash = () => sha(txt(scriptPath));
const cfgFor = (c, group, count) => ({
  bots,
  seed_start: group,
  seed_count: count,
  bot_seed: botBase,
  setup: c.setup,
});
function runAll(tag) {
  const count = tag === "pilot" ? 1 : 10;
  const source = provenance(),
    measured_at = new Date().toISOString();
  const probes = setups.map(probe);
  const rows = [];
  for (const [index, c] of setups.entries())
    for (const group of groups) {
      for (let i = 0; i < count; i++)
        for (const kind of bots) {
          rows.push(
            JSON.stringify({
              case: c.name,
              group,
              ...observeRun(c, kind, group + i, probes[index].costs_tp),
            }),
          );
        }
      console.log(tag, c.name, group, rows.length);
    }
  const raw = rows.join("\n") + "\n";
  const dir = join(out, tag);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "raw.jsonl"), raw);
  write(join(dir, "meta.json"), {
    source,
    measured_at,
    script_sha256: scriptHash(),
    count,
    rows: rows.length,
    raw_sha256: sha(raw),
    setups,
    bots,
    groups,
    bot_seed: botBase,
    probes,
  });
  console.log(tag, rows.length, sha(raw));
}
async function diversity() {
  const source = provenance();
  const config = {
    ...cfgOld,
    bots,
    select: { seed_start: 100001, seed_count: 2 },
    confirm: groups.map((seed_start) => ({ seed_start, seed_count: 5 })),
  };
  const report = await runDiversity(config, source.commit, 1);
  const raw = formatRecord(report);
  writeFileSync(out + "/diversity-smoke.json", raw);
  write(out + "/diversity-meta.json", {
    source,
    script_sha256: scriptHash(),
    report_sha256: sha(raw),
  });
}
const triplet = (v) => (v.length ? [distOf(v).p10, distOf(v).p50, distOf(v).p90] : null);
const slotColumns = [
  "deployed_n",
  "deploy_tick_p10_p50_p90",
  "alive_n",
  "fully_downed_n",
  "recovered_n",
  "away_n",
  "accepted_move_n",
  "max_members",
  "rejected_deploy_count",
  "affordable_but_unused_n",
  "affordable_deploy_ticks_p10_p50_p90",
  "filtered_person_offer_ticks_p10_p50_p90",
];
const exampleColumns = ["seed", "bot_seed", "score", "end_tick", "won", "depth", "hash"];
const exampleRow = (x) => exampleColumns.map((k) => x[k]);
// Keep primitive tuples and rows on one line: this is the same JSON data, but
// avoids large pretty-print overhead and preserves useful Git line diffs.
function compactJson(value, depth = 0) {
  const indent = "  ".repeat(depth),
    child = indent + "  ";
  if (Array.isArray(value)) {
    if (value.every((v) => v === null || typeof v !== "object"))
      return "[" + value.map((v) => JSON.stringify(v)).join(", ") + "]";
    if (value.length === 0) return "[]";
    return (
      "[\n" + value.map((v) => child + compactJson(v, depth + 1)).join(",\n") + "\n" + indent + "]"
    );
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value);
    if (entries.length === 0) return "{}";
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
function botActivity(rows, n) {
  const slots = Array.from({ length: n }, (_, q) => {
    const ss = rows.map((x) => x.activity.slots[q]);
    const times = ss.map((s) => s.first_deploy_tick).filter((x) => x !== null);
    return {
      deployed_n: times.length,
      deploy_tick_p10_p50_p90: triplet(times),
      alive_n: ss.filter((s) => s.alive_ticks > 0).length,
      fully_downed_n: ss.filter((s) => s.fully_downed_ticks > 0).length,
      recovered_n: ss.filter((s) => s.recovery_transitions > 0).length,
      away_n: ss.filter((s) => s.away_samples > 0).length,
      accepted_move_n: ss.filter((s) => s.moves > 0).length,
      max_members: Math.max(...ss.map((s) => s.max_members)),
      rejected_deploy_count: ss.reduce((sum, s) => sum + s.rejected_deploy, 0),
      affordable_but_unused_n: ss.filter(
        (s) => s.first_deploy_tick === null && s.affordable_deploy_ticks > 0,
      ).length,
      affordable_deploy_ticks_p10_p50_p90: triplet(ss.map((s) => s.affordable_deploy_ticks)),
      filtered_person_offer_ticks_p10_p50_p90: triplet(
        ss.map((s) => s.filtered_person_offer_ticks),
      ),
    };
  });
  const rejections = {};
  for (const row of rows)
    for (const [k, v] of Object.entries(row.activity.rejectedReasons))
      rejections[k] = (rejections[k] ?? 0) + v;
  return {
    slots: slots.map((slot) => slotColumns.map((k) => slot[k])),
    rejections,
    all_deployed_n: rows.filter((r) => r.activity.deployed === n).length,
    deploy_spend_centi_p10_p50_p90: triplet(rows.map((r) => r.activity.deploySpend)),
    spawned_p10_p50_p90: triplet(rows.map((r) => r.run.result.record.spawned)),
    peak_enemies_p10_p50_p90: triplet(rows.map((r) => r.activity.peakEnemies)),
    enemy_minutes: Array.from(
      { length: Math.max(...rows.map((r) => r.run.enemies_per_minute.length)) },
      (_, i) => {
        const v = rows.flatMap((r) =>
          r.run.enemies_per_minute[i] === undefined ? [] : [r.run.enemies_per_minute[i]],
        );
        return [v.length, ...(triplet(v) ?? [])];
      },
    ),
    downs_p10_p50_p90: triplet(rows.map((r) => r.run.result.record.downs)),
    arrivals_p10_p50_p90: triplet(rows.map((r) => r.run.result.record.arrivals)),
    nest_kills_p10_p50_p90: triplet(rows.map((r) => r.run.result.nests_destroyed)),
    milestone_gap_tick_p10_p50_p90: triplet(rows.map((r) => r.run.longest_milestone_gap)),
  };
}
const briefMetrics = (o) =>
  Object.fromEntries(Object.entries(o).map(([k, d]) => [k, [d.p10, d.p50, d.p90]]));
const briefPair = (p) => ({
  left_bot: p.left_bot,
  right_bot: p.right_bot,
  n: p.pairs,
  differences: Object.fromEntries(
    Object.entries(p.differences).map(([k, d]) => [
      k,
      [d.delta.p10, d.delta.p50, d.delta.p90, d.up, d.equal, d.down],
    ]),
  ),
  score_delta_examples: Object.fromEntries(
    Object.entries(p.score_delta_examples).map(([k, x]) => [
      k,
      [exampleRow(x.left), exampleRow(x.right)],
    ]),
  ),
});
function record() {
  const source = provenance(),
    meta = json(out + "/first/meta.json"),
    repeat = json(out + "/repeat/meta.json"),
    pilot = json(out + "/pilot/meta.json");
  const raw = txt(out + "/first/raw.jsonl");
  const metaStable = { ...meta, measured_at: null };
  const repeatStable = { ...repeat, measured_at: null };
  assert.deepEqual(metaStable, repeatStable);
  assert.equal(meta.count, 10);
  assert.deepEqual(meta.source, source);
  assert.equal(meta.script_sha256, scriptHash());
  assert.equal(raw, txt(out + "/repeat/raw.jsonl"));
  assert.equal(sha(raw), meta.raw_sha256);
  const rows = raw.trimEnd().split("\n").map(JSON.parse);
  assert.equal(rows.length, 980);
  assert.equal(pilot.count, 1);
  assert.deepEqual(pilot.source, source);
  assert.equal(pilot.script_sha256, scriptHash());
  const pilotRaw = txt(out + "/pilot/raw.jsonl");
  assert.equal(sha(pilotRaw), pilot.raw_sha256);
  assert.deepEqual(
    rows.filter((x) => groups.includes(x.run.seed)),
    pilotRaw.trimEnd().split("\n").map(JSON.parse),
  );
  const cases = [],
    comparisons = [],
    balanceInputs = new Map();
  for (const c of setups)
    for (const group of groups) {
      const key = c.name + ":" + group;
      const subset = rows.filter((r) => r.case === c.name && r.group === group);
      const config = cfgFor(c, group, meta.count);
      const batch = formatRunsJsonl(
        { config, code_version: source.commit },
        subset.map((r) => r.run),
      );
      writeFileSync(out + "/" + key.replace(":", "-") + ".jsonl", batch);
      const input = parseBalanceRuns(batch),
        report = buildBalanceReport(input, "gather_mix");
      balanceInputs.set(key, input);
      const reportPath = out + "/" + key.replace(":", "-") + "-balance.json";
      write(reportPath, report);
      cases.push({
        name: key,
        role: c.name === "first_state" || c.name === "squads_2" ? "baseline" : "candidate",
        source: "base",
        kind: c.kind,
        config,
        sample_count: subset.length,
        reproduction: "node " + scriptPath + " first",
        raw_batch_sha256: sha(batch),
        balance_sha256: sha(txt(reportPath)),
        metrics: report.baseline.bots.map((b) => ({
          bot: b.bot,
          bot_seed: b.bot_seed,
          n: b.runs,
          won: b.won,
          common_p10_p50_p90: briefMetrics(b.metrics),
          cap_rejections: b.cap_rejections,
          score_examples: Object.fromEntries(
            Object.entries(b.score_examples).map(([k, v]) => [k, exampleRow(v)]),
          ),
          activity: botActivity(
            subset.filter((r) => r.run.bot === b.bot),
            c.setup.squad_jobs.length,
          ),
        })),
        strategy_pairs: report.baseline.strategy_pairs.map(briefPair),
      });
    }
  for (const group of groups)
    for (const [left, right] of [
      ["first_state", "squads_2"],
      ["squads_2", "squads_3"],
      ["squads_3", "squads_4"],
      ["count_only_1", "squads_2"],
      ["squads_2", "count_only_3"],
      ["count_only_3", "count_only_4"],
    ]) {
      const a = left + ":" + group,
        b = right + ":" + group;
      const report = buildBalanceReport(balanceInputs.get(a), "gather_mix", balanceInputs.get(b));
      comparisons.push({
        left: a,
        right: b,
        kind:
          left.startsWith("count_only_") || right.startsWith("count_only_")
            ? "count_only"
            : "named",
        changed_conditions: report.changed_conditions,
        pairs: report.candidate_pairs.map(briefPair),
      });
    }
  const divRaw = txt(out + "/diversity-smoke.json"),
    div = parseRecord(divRaw),
    dm = json(out + "/diversity-meta.json");
  assert.deepEqual(dm.source, source);
  assert.equal(dm.script_sha256, scriptHash());
  assert.equal(dm.report_sha256, sha(divRaw));
  for (const s of div.stages) {
    assert.equal(s.candidates, 1);
    assert.deepEqual(s.setup, setups.find((c) => c.name === s.name).setup);
    for (const b of s.bots) {
      assert.equal(b.top.length, 1);
      for (const [i, set] of b.top[0].sets.entries()) {
        const subset = rows.filter(
          (r) =>
            r.case === s.name &&
            r.group === groups[i] &&
            r.run.bot === b.bot &&
            r.run.seed < groups[i] + 5,
        );
        assert.equal(subset.length, 5);
        assert.equal(set.score_p50, distOf(subset.map((r) => r.run.result.score)).p50);
        assert.equal(set.score_p10, distOf(subset.map((r) => r.run.result.score)).p10);
        assert.deepEqual(
          set.squad_max,
          Array.from({ length: s.setup.squad_jobs.length }, (_, k) =>
            Math.max(...subset.map((r) => r.activity.slots[k].max_members)),
          ),
        );
      }
    }
  }
  const old = parseRecord(txt(oldPath));
  const result = {
    measurement_format: 1,
    purpose: "#134: 段2の最低点検（named準備と部隊枠のみの統制比較）",
    measured_at: meta.measured_at,
    sources: { base: source },
    analysis: { script: scriptPath, script_sha256: scriptHash() },
    reproduction: {
      host,
      export_presets: exportCommand,
      commands: ["pilot", "first", "repeat", "diversity", "record"].map(
        (x) => "docker compose run --rm node node " + scriptPath + " " + x,
      ),
    },
    verification: {
      runs: rows.length,
      independent_repeat_runs: repeat.rows,
      raw_sha256: meta.raw_sha256,
      repeat_identical: true,
      pilot_rows: pilot.rows,
      pilot_sha256: pilot.raw_sha256,
      pilot_matches: true,
      probes: meta.probes,
      diversity_sha256: dm.report_sha256,
      diversity_confirm_aggregate_matches: true,
    },
    historical_diversity: {
      file: oldPath,
      sha256: sha(txt(oldPath)),
      versions: old.versions,
      note: "従来の正式掃引記録は上書きせず、旧規則・シード数・bot条件の結果として保持",
    },
    diversity_smoke: {
      config: div.config,
      growth: div.growth,
      candidate_count: div.stages.map((s) => ({ name: s.name, candidates: s.candidates })),
      note: "候補1では上位入りの差から一強は判定できない",
    },
    slot_columns: slotColumns,
    example_columns: exampleColumns,
    paired_metric_columns: ["delta_p10", "delta_p50", "delta_p90", "up", "equal", "down"],
    enemy_minute_columns: ["n", "p10", "p50", "p90"],
    cases,
    comparisons,
    metric_notes: {
      common:
        "#358 batch Run の最近順位 p10/p50/p90、終了 tick は15分到達も含む。符号付き差は同seed比較。",
      activity:
        "出撃は受理されたdeploy命令（開始の部隊1は tick0）。観測は各 pre-step View、終端stepの出撃はログで数える。alive/fully_downed/recovered は各部隊に1tickでも該当があったラン数。awayは1秒ごとの生存者が出張所から300世界単位超にいた代理で交戦を意味しない。moveは受理命令の有無。敵数は観測できた分境界のランのみ、spawnedは記録の出現数。TP支出は1/100単位。affordable_deploy_ticks は次枠・価格・TP・手数が同時に許可を示したpre-step tick。filtered_person_offer_ticks はそのうち旧mixed botの人役gather_mixが女神担当の部隊1に提案するtick（別の診断botの提案は送信しない）。未出撃の原因を操作不能と混同しない。",
    },
    playtest: { status: "not_run", observations: [], decision: "人の感想と正式な採否は未判定" },
    conclusion: {
      contract:
        "全ランおよび意図入力でスクリプトの操作・受理・支出・出撃順・終了・決定性の検査が成功。数値の正式合格は判定しない。",
      unused_slots:
        "ケース別のaffordable_but_unused_n・filtered_person_offer_ticksと実際の出撃数を参照。操作経路は意図入力でも確認。",
      revisit: [374, 400, 376, 140],
    },
    limitations: [
      "少数代表seed2群、既往に使われた群で未知holdoutではない。4部隊・1人・戦士・能力なしの試作条件。namedの前後は複数の調整値を含む。同TP/count_onlyでは部隊数だけを変更するが実出撃数は戦略に依存。",
      "同階級の選択肢は戦士1職で多様性の正式合否はなし。正式な段間の成長・見習い/人のバランス、操作感・人試遊は土台後に再確認。",
    ],
  };
  writeFileSync(out + "/measure-stage-two-smoke.json", compactJson(result) + "\n");
  assert.deepEqual(json(out + "/measure-stage-two-smoke.json"), result);
  console.log("record", rows.length, sha(txt(out + "/measure-stage-two-smoke.json")));
}
const mode = process.argv[2];
if (["pilot", "first", "repeat"].includes(mode)) runAll(mode);
else if (mode === "diversity") await diversity();
else if (mode === "record") record();
else throw Error("use pilot, first, repeat, diversity, or record");
