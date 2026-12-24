// #384 isolated deploy-command fixture. No production code is written.
// Uses the ordinary Sim.command path, budget, recruit ledger, spawn and revival.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import process from "node:process";
import console from "node:console";
import {
  defaultSetup,
  createViewBuffer,
  newSim,
  EV_KILL,
  EV_NEST_DESTROY,
  EV_DEPTH,
  RULES_VERSION,
} from "@g-iolite/core";
import { parseConfigJson, play, botSeed, formatRunsJsonl, distOf } from "../dist/index.js";
import { buildBalanceReport, parseBalanceRuns } from "../dist/balance.js";
import { hostCommand, sourceObjects } from "./base-pressure.mjs";
import { sha } from "./carry-comparison.mjs";
const root = "packages/batch/",
  outDir = resolve(".cache/384");
const prices = { cheap: [30, 0], fixed: [120, 0], ramp: [60, 60], gentle: [30, 15] };
const strategies = ["expand", "growth", "mix"];
const modes = ["old", "cheap", "fixed", "ramp"];
const same = (a, b) => a.x === b.x && a.y === b.y;
const txt = (p) => readFileSync(p, "utf8");
const prepare = (prep, q, tp) => {
  const s = parseConfigJson(txt(root + "configs/" + prep + ".json")).setup;
  const jobs = prep === "members-5" ? ["warrior"] : defaultSetup().squad_jobs;
  return {
    ...s,
    squad_jobs: Array.from({ length: q }, (_, i) => jobs[i % jobs.length]),
    start: [{ squad: 1, job: "warrior" }],
    squad_limit: 5,
    tuning: { ...s.tuning, start_loot: tp },
  };
};
function patch(dir) {
  const packageDir = join(dir, "core");
  mkdirSync(packageDir, { recursive: true });
  cpSync("packages/core/dist", join(packageDir, "dist"), { recursive: true });
  cpSync("packages/core/package.json", join(packageDir, "package.json"));
  const patches = [];
  const change = (rel, from, to) => {
    const path = join(packageDir, "dist", rel),
      raw = txt(path);
    assert.equal(raw.split(from).length, 2, "compiled anchor " + from);
    const revised = raw.replace(from, to);
    writeFileSync(path, revised);
    patches.push({ path: rel, from, to, before: sha(raw), after: sha(revised) });
  };
  change("tuning.js", "MAX_SQUADS = 4;", "MAX_SQUADS = 8;");
  change(
    "sim.js",
    "sqMembersScratch = new Int32Array(4);",
    "sqMembersScratch = new Int32Array(8);",
  );
  change("sim.js", "sqDownedScratch = new Int32Array(4);", "sqDownedScratch = new Int32Array(8);");
  change(
    "sim.js",
    "    validateCommand(c) {",
    `    fixtureBegin(base, increment) {
        if(this.tickNum!==0 || this.fixture) throw Error("fixture must start at tick 0");
        const active = this.squads.map((_,i)=>this.advs.some(a=>a.squad===i+1));
        this.fixture={base,increment,active,at:active.map(a=>a?-1:null),spend:0};
        this.checkpointList.length=0; this.recordCheckpoint(0);
    }
    fixtureQuote() { return this.fixture.base + this.fixture.increment*(this.fixture.active.filter(Boolean).length-1); }
    fixtureView() {
        if(!this.fixture) return null;
        return {active:[...this.fixture.active],at:[...this.fixture.at],quote:this.fixtureQuote(),spend:this.fixture.spend};
    }
    validateCommand(c) {`,
  );
  change(
    "sim.js",
    "        if (c.type !== CommandType.Buy) {",
    `        if(this.fixture) {
            const q=c.squad-1;
            if(c.type===CommandType.Buy && c.node==="deploy"){
                if(this.fixture.active[q]) return "already_deployed";
                if(this.advs.length>=recruitNode().limit) return RejectReason.MaxAdventure;
                if(this.setup.squadLimit>0 && this.squadSize(c.squad)>=this.setup.squadLimit) return RejectReason.SquadLimit;
                if(this.loot<this.fixtureQuote()*100) return RejectReason.NoLoot;
                return "";
            }
            if(!this.fixture.active[q] || this.fixture.at[q]===this.tickNum) return "not_available_yet";
        }
        if (c.type !== CommandType.Buy) {`,
  );
  change(
    "sim.js",
    'this.buy(nodeIndex(tables, c.node ?? ""), c);',
    `if(this.fixture && c.node==="deploy"){
                const cost=this.fixtureQuote()*100;
                this.loot-=cost;
                // Existing raw recruit ledger includes first unit; keep a separate
                // fixture ledger so analysis can distinguish regular recruits.
                const sp=this.rec.loot_spent[recruitNodeIndex];
                sp.count++;sp.loot_centi+=cost;
                this.fixture.active[q]=true;this.fixture.at[q]=this.tickNum;this.fixture.spend+=cost;
                this.addAdventurer(c.squad,this.setup.squadJob[q]);
            } else this.buy(nodeIndex(tables,c.node??""),c);`.replace(
      "recruitNodeIndex",
      'nodeIndex(tables,"recruit")',
    ),
  );
  change(
    "sim.js",
    "        return h;",
    `        if(this.fixture){
            fnvString(h,"deploy-fixture");
            fnvInt(h,this.fixture.base);fnvInt(h,this.fixture.increment);
            for(let i=0;i<this.fixture.active.length;i++) {
                fnvInt(h,this.fixture.active[i]?1:0);
                fnvInt(h,this.fixture.at[i]??-2);
            }
        }
        return h;`,
  );
  return { entry: join(packageDir, "dist/index.js"), patches };
}
const purchase = (v, squad, node) => ({ tick: v.tick, type: "buy", squad, node });
function policy(kind, setup) {
  let nextGrowth = true,
    cursor = 1;
  return (v, fixture) => {
    // Shared budget: at most one command every 2 simulation seconds.
    if (v.tick % 20 !== 0 || v.commands_used >= v.command_cap) return [];
    const available = fixture?.active ?? v.squads.map(() => true);
    const populated = v.squads
      .map((s, i) => ({ s, i }))
      .filter(({ s, i }) => s.members > 0 && available[i]);
    const nests = v.nests.filter((n) => n.open).sort((a, b) => a.id - b.id);
    if (v.tick % 60 === 40) {
      for (let n = 0; n < v.squads.length - 1; n++) {
        const i = ((cursor - 1 + n) % (v.squads.length - 1)) + 1,
          s = v.squads[i];
        if (!available[i] || s.members === 0 || s.members === s.downed) continue;
        const goal = nests.length ? nests[(i - 1) % nests.length].pos : v.guild;
        if (!same(s.point, goal)) {
          cursor = (i % (v.squads.length - 1)) + 1;
          return [{ tick: v.tick, type: "move", squad: i + 1, point: { ...goal } }];
        }
      }
    }
    const empty = v.squads.findIndex((s, i) => i > 0 && s.members === 0 && !fixture?.active[i]);
    const deploy =
      empty < 0 || v.recruit_cost === 0
        ? null
        : {
            cost: fixture ? fixture.quote : v.recruit_cost,
            cmd: purchase(v, empty + 1, fixture ? "deploy" : "recruit"),
          };
    const candidates = [];
    for (const { s, i } of populated) {
      // Only existing active squads; if growth-only, stays with #1.
      if (s.upgrade_cost > 0)
        candidates.push({ cost: s.upgrade_cost, cmd: purchase(v, i + 1, "upgrade"), tie: 1 });
      if (s.members < (setup.squad_limit ?? 40) && v.recruit_cost > 0)
        candidates.push({ cost: v.recruit_cost, cmd: purchase(v, i + 1, "recruit"), tie: 0 });
    }
    candidates.sort((a, b) => a.cost - b.cost || a.tie - b.tie || a.cmd.squad - b.cmd.squad);
    const growth = candidates[0];
    let desired = growth;
    if (kind === "expand") desired = deploy ?? growth;
    if ((kind === "mix" || kind === "mix_wait") && deploy) {
      desired = nextGrowth ? (growth ?? deploy) : deploy;
      // Pilot showed waiting for a costly deployment can freeze all buying.
      // Adaptive mixed policy uses the affordable alternative; keep the
      // wait variant in a small explicit sensitivity cohort below.
      if (kind === "mix" && desired.cost > v.loot) {
        const alternative = desired === deploy ? growth : deploy;
        if (alternative && alternative.cost <= v.loot) desired = alternative;
      }
    }
    if (!desired || desired.cost > v.loot) return [];
    if ((kind === "mix" || kind === "mix_wait") && deploy) nextGrowth = desired === deploy;
    return [desired.cmd];
  };
}
function run(core, seed, setup, mode, kind, recordInput = false) {
  let lastMilestone = 0,
    quiet = 0,
    firstSpend = null,
    lastSpend = 0,
    purchaseMaxGap = 0;
  let activeSum = 0,
    awaySum = 0,
    downSum = 0,
    enemySum = 0,
    guildLossSum = 0,
    samples = 0,
    maxEnemies = 0,
    maxStage = 1,
    spentDeploy = 0;
  const firstActive = Array(setup.squad_jobs.length).fill(null);
  firstActive[0] = 0;
  const ever = new Set([1]);
  let prevDown = new Set(),
    recoveries = 0; // sampled transitions only
  let both = 0;
  const sim = core.newSim({ seed, setup }, (t, event) => {
    if ([EV_KILL, EV_NEST_DESTROY, EV_DEPTH].includes(event)) {
      quiet = Math.max(quiet, t - lastMilestone);
      lastMilestone = t;
    }
  });
  if (mode !== "old") sim.fixtureBegin(...prices[mode]);
  const driver = policy(kind, setup),
    buffer = core.createViewBuffer(),
    commands = [];
  const initial = sim.view();
  let deployEvents = [],
    ncommands = 0,
    previousSpend = 0;
  while (!sim.over()) {
    const v = sim.viewInto(buffer),
      f = sim.fixtureView?.() ?? null;
    if (v.tick % 10 === 0) {
      let alive = new Set(v.adventurers.filter((a) => !a.downed).map((a) => a.squad));
      const away = new Set(
        v.adventurers
          .filter(
            (a) => !a.downed && (a.pos.x - v.guild.x) ** 2 + (a.pos.y - v.guild.y) ** 2 > 600 ** 2,
          )
          .map((a) => a.squad),
      );
      const members = new Set(v.adventurers.map((a) => a.squad));
      if (f)
        assert.deepEqual(
          f.active,
          members.size ? Array.from({ length: v.squads.length }, (_, i) => members.has(i + 1)) : [],
        );
      for (const a of v.adventurers) {
        maxStage = Math.max(maxStage, a.stage);
        ever.add(a.squad);
      }
      for (const q of alive) if (firstActive[q - 1] === null) firstActive[q - 1] = v.tick;
      for (const q of prevDown) if (alive.has(q)) recoveries++;
      prevDown = new Set([...members].filter((q) => !alive.has(q)));
      activeSum += alive.size;
      awaySum += away.size;
      downSum += members.size - alive.size;
      enemySum += v.enemies.length;
      maxEnemies = Math.max(maxEnemies, v.enemies.length);
      guildLossSum += initial.guild_durability - v.guild_durability;
      samples++;
      const occupied = v.squads.filter((s) => s.members > 0),
        hasEmpty = v.squads.some((s) => !s.members);
      if (
        hasEmpty &&
        v.recruit_cost > 0 &&
        (f?.quote ?? v.recruit_cost) <= v.loot &&
        occupied.some(
          (s) =>
            (s.upgrade_cost > 0 && s.upgrade_cost <= v.loot) ||
            (s.members < setup.squad_limit && v.recruit_cost <= v.loot),
        )
      )
        both++;
    }
    const cmds = driver(v, f);
    if (cmds.length) {
      ncommands += cmds.length;
      if (recordInput) commands.push(...cmds);
      if (cmds[0].type === "buy") {
        if (firstSpend === null) firstSpend = v.tick;
        purchaseMaxGap = Math.max(purchaseMaxGap, v.tick - lastSpend);
        lastSpend = v.tick;
      }
    }
    sim.step(cmds);
    if (f) {
      const now = sim.fixtureView();
      if (now.spend !== previousSpend) {
        assert(now.spend > previousSpend);
        assert.equal(cmds[0].node, "deploy");
        deployEvents.push([v.tick, cmds[0].squad, (now.spend - previousSpend) / 100]);
        previousSpend = now.spend;
      }
    }
  }
  const result = sim.result(),
    end = sim.view(),
    f = sim.fixtureView?.() ?? null;
  assert.equal(result.record.rejected.length, 0, "driver rejected");
  assert.equal(result.record.commands_accepted, ncommands);
  if (f) {
    assert.equal(
      f.spend,
      deployEvents.reduce((n, e) => n + e[2] * 100, 0),
    );
    assert.equal(new Set(deployEvents.map((x) => x[1])).size, deployEvents.length);
    assert.equal(f.active.filter(Boolean).length, 1 + deployEvents.length);
    spentDeploy = f.spend;
  }
  const spends = Object.fromEntries(result.record.loot_spent.map((s) => [s.node, s.loot_centi]));
  assert(spends.recruit >= spentDeploy);
  const r = {
    seed,
    hash: result.hash,
    score: result.score,
    length: result.end_tick,
    won: Number(result.won),
    depth: result.depth,
    kills: result.kills,
    nests: result.nests_destroyed,
    apex: result.apex_kills,
    adventurers: result.adventurers,
    stage_max_sampled: maxStage,
    downs: result.record.downs,
    arrivals: result.record.arrivals,
    commands: ncommands,
    first_purchase_tick: firstSpend,
    deploy_ticks: deployEvents,
    first_active_ticks: firstActive,
    deployed_final: f
      ? f.active.filter(Boolean).length
      : new Set(end.adventurers.map((a) => a.squad)).size,
    ever_sampled_squads: ever.size,
    avg_live_squads: activeSum / samples,
    avg_away_squads: awaySum / samples,
    avg_all_down_squads: downSum / samples,
    sampled_recoveries: recoveries,
    avg_enemies: enemySum / samples,
    peak_enemies: maxEnemies,
    avg_guild_loss: guildLossSum / samples,
    choice_both_samples: both,
    samples,
    spend_deploy_centi: spentDeploy,
    spend_regular_recruit_centi: spends.recruit - spentDeploy,
    spend_upgrade_centi: spends.upgrade,
    spend_revive_centi: spends.revive,
    quiet_milestone_ticks: Math.max(quiet, result.end_tick - lastMilestone),
    purchase_max_gap_ticks: Math.max(purchaseMaxGap, result.end_tick - lastSpend),
    end_guild: end.guild_durability,
  };
  return { row: r, result, ...(recordInput && { commands }) };
}
function contract(core, setup) {
  const sim = core.newSim({
    seed: 1,
    setup: { ...setup, tuning: { ...setup.tuning, start_loot: 100 } },
  });
  sim.fixtureBegin(60, 60);
  const buy = (q, node) => ({ tick: sim.tick(), type: "buy", squad: q, node });
  const v = sim.view();
  sim.step([
    { tick: 0, type: "move", squad: 2, point: v.guild },
    buy(2, "recruit"),
    buy(2, "upgrade"),
    buy(2, "revive"),
    buy(0, "deploy"),
    buy(2, "deploy"),
    buy(2, "deploy"),
    buy(2, "upgrade"),
    buy(3, "deploy"),
  ]);
  const after = sim.view(),
    f = sim.fixtureView(),
    r = sim.result();
  assert.equal(f.spend, 6000);
  assert.equal(f.active[1], true);
  assert.equal(f.active[2], false);
  assert.equal(after.squads[1].members, 1);
  assert.equal(after.loot, 40);
  assert.deepEqual(after.adventurers.find((a) => a.squad === 2).pos, v.guild);
  assert.equal(after.adventurers.find((a) => a.squad === 2).job, setup.squad_jobs[1]);
  assert.equal(r.record.commands_accepted, 1);
  assert.equal(r.record.rejected.length, 8);
  assert.equal(r.record.rejected[4].reason, "unknown_squad");
  assert.equal(r.record.rejected[5].reason, "already_deployed");
  assert.equal(r.record.rejected[7].reason, "not_enough_loot");
  sim.step([buy(2, "upgrade")]);
  assert.equal(sim.result().record.commands_accepted, 2);
  // Exhaust shared command budget; failures must not consume extra TP or change state.
  const cap = core.newSim({
    seed: 1,
    setup: { ...setup, tuning: { ...setup.tuning, start_loot: 1000, commands_per_min: 1 } },
  });
  cap.fixtureBegin(30, 0);
  cap.step([purchase(cap.view(), 2, "deploy"), purchase(cap.view(), 3, "deploy")]);
  assert.equal(cap.result().record.commands_accepted, 1);
  assert.equal(cap.result().record.rejected[0].reason, "command_cap");
  assert.equal(cap.fixtureView().spend, 3000);
  const full = core.newSim({
    seed: 1,
    setup: {
      ...setup,
      squad_limit: 40,
      start: Array.from({ length: 40 }, () => ({ squad: 1, job: "warrior" })),
    },
  });
  full.fixtureBegin(30, 0);
  full.step([purchase(full.view(), 2, "deploy")]);
  assert.equal(full.result().record.commands_accepted, 0);
  assert.equal(full.result().record.rejected[0].reason, "adventurer_limit");
  assert.equal(full.fixtureView().spend, 0);
}
const configFor = (prep, q, tp, mode, kind, seeds) => ({ prep, q, tp, mode, kind, seeds });
const scenarios = [
  // Pilot all prices and policies, then separate confirmation for the same 4-frame preparation.
  ...modes.flatMap((mode) =>
    strategies.map((kind) => configFor("members-5", 4, 300, mode, kind, [1, 2])),
  ),
  ...modes.flatMap((mode) =>
    strategies.map((kind) => configFor("members-5", 4, 300, mode, kind, [101, 102, 103, 104])),
  ),
  // Smaller confirmation grid for alternate preparation sizes and starting balances,
  // avoiding searching for the highest score. Higher fixed price retained in primary cohort.
  ...["old", "cheap", "ramp"].flatMap((mode) =>
    strategies.map((kind) => configFor("members-5", 4, 600, mode, kind, [101, 102])),
  ),
  ...["old", "cheap", "ramp"].flatMap((mode) =>
    strategies.map((kind) => configFor("members-5", 8, 600, mode, kind, [101, 102])),
  ),
  ...["old", "ramp"].flatMap((mode) =>
    strategies.map((kind) => configFor("members-5", 8, 1000, mode, kind, [101, 102])),
  ),
  // Sensitivity: priority waiting vs the adaptive mixed policy (same prices/seed).
  ...["old", "ramp"].flatMap((mode) => [
    configFor("members-5", 8, 600, mode, "mix_wait", [101, 102]),
    configFor("members-5", 8, 1000, mode, "mix_wait", [101, 102]),
  ]),
  // Follow-up after the pilot: moderate ramp and fixed 120 alongside original
  // extremes on untouched 8-frame seeds 103/104. No score-based selection.
  ...["old", "cheap", "fixed", "ramp", "gentle"].flatMap((mode) =>
    ["expand", "mix"].map((kind) => configFor("members-5", 8, 600, mode, kind, [103, 104])),
  ),
  // All-job preparation: verify deployment uses prepared jobs and equipped abilities.
  ...["old", "cheap", "ramp"].flatMap((mode) =>
    strategies.map((kind) => configFor("goddess-loot150", 4, 300, mode, kind, [1, 101])),
  ),
];
async function main() {
  const src = sourceObjects();
  mkdirSync(outDir, { recursive: true });
  const tmp = mkdtempSync(join(outDir, "isolated-"));
  try {
    const { entry, patches } = patch(tmp),
      core = await import(pathToFileURL(entry).href);
    contract(core, prepare("goddess-loot150", 4, 300));
    const control = [];
    for (const seed of [1, 101]) {
      const cfg = parseConfigJson(txt(root + "configs/goddess-loot150.json")),
        p = play("reactive", cfg.setup, seed, botSeed(1, "reactive"));
      const sim = core.newSim({ seed, setup: cfg.setup });
      let index = 0;
      while (!sim.over()) {
        const t = sim.tick(),
          start = index;
        while (index < p.inputs.length && p.inputs[index].tick === t) index++;
        sim.step(p.inputs.slice(start, index));
      }
      assert.equal(index, p.inputs.length);
      assert.deepEqual(sim.result(), p.run.result);
      const raw = formatRunsJsonl(
        {
          config: { ...cfg, bots: ["reactive"], seed_start: seed, seed_count: 1 },
          code_version: src.commit,
        },
        [p.run],
      );
      writeFileSync(join(outDir, "control-" + seed + ".jsonl"), raw);
      control.push({
        seed,
        hash: p.run.result.hash,
        raw_sha256: sha(raw),
        balance_sha256: sha(JSON.stringify(buildBalanceReport(parseBalanceRuns(raw), "reactive"))),
      });
    }
    const ordinary = { newSim, createViewBuffer };
    for (const kind of strategies) {
      const cfg = prepare("members-5", 4, 300);
      assert.deepEqual(
        run(ordinary, 1, cfg, "old", kind).result,
        run(core, 1, cfg, "old", kind).result,
      );
    }
    const records = [],
      cases = [];
    const metricCols = [
      "score",
      "length",
      "won",
      "depth",
      "kills",
      "nests",
      "apex",
      "adventurers",
      "stage_max_sampled",
      "downs",
      "arrivals",
      "commands",
      "first_purchase_tick",
      "deployed_final",
      "ever_sampled_squads",
      "avg_live_squads",
      "avg_away_squads",
      "avg_all_down_squads",
      "sampled_recoveries",
      "avg_enemies",
      "peak_enemies",
      "avg_guild_loss",
      "choice_both_samples",
      "spend_deploy_centi",
      "spend_regular_recruit_centi",
      "spend_upgrade_centi",
      "quiet_milestone_ticks",
      "purchase_max_gap_ticks",
      "end_guild",
    ];
    const compact = (xs) => {
      const d = distOf(xs.filter((x) => x !== null).map((x) => Math.round(x * 100) / 100));
      return [d.n, d.min, d.p50, d.max];
    };
    for (const [i, c] of scenarios.entries()) {
      const setup = prepare(c.prep, c.q, c.tp),
        rows = [];
      for (const seed of c.seeds) {
        const r = run(core, seed, setup, c.mode, c.kind, true),
          r2 = run(core, seed, setup, c.mode, c.kind, true);
        assert.deepEqual(r, r2);
        rows.push(r.row);
      }
      const name = [c.prep, c.q, c.tp, c.mode, c.kind, c.seeds[0]].join("-");
      records.push({ name, rows });
      cases.push({
        name,
        source: c.mode === "old" ? "expanded" : "deployment",
        role: c.mode === "old" ? "baseline" : "candidate",
        config: c,
        sample_count: rows.length,
        metrics: metricCols.map((k) => compact(rows.map((r) => r[k]))),
        first_deploy_tick: compact(rows.map((r) => r.deploy_ticks[0]?.[0] ?? null)),
        per_seed_dispatch: rows.map((r) => [r.seed, r.deploy_ticks, r.first_active_ticks]),
      });
      if ((i + 1) % 12 === 0) console.log(i + 1, "/", scenarios.length);
    }
    const compareCols = [
      "score",
      "length",
      "deployed_final",
      "avg_live_squads",
      "avg_away_squads",
      "commands",
      "stage_max_sampled",
      "peak_enemies",
      "arrivals",
      "quiet_milestone_ticks",
    ];
    const comparisons = cases
      .filter((c) => c.role === "candidate")
      .map((c) => {
        const cfg = c.config,
          base = cases.find(
            (b) =>
              b.role === "baseline" &&
              b.config.prep === cfg.prep &&
              b.config.q === cfg.q &&
              b.config.tp === cfg.tp &&
              b.config.kind === cfg.kind &&
              b.config.seeds.join() === cfg.seeds.join(),
          );
        assert(base);
        const a = records.find((r) => r.name === base.name).rows,
          b = records.find((r) => r.name === c.name).rows;
        return {
          name: c.name,
          against: base.name,
          metrics: compareCols.map((k) => compact(b.map((r, i) => r[k] - a[i][k]))),
        };
      });
    const raw = JSON.stringify(records) + "\n";
    const report = {
      measurement_format: 1,
      purpose: "#384: 仮TP出撃と既存増員/強化を比較する",
      measured_at: new Date().toISOString(),
      sources: {
        base: { kind: "main", ...src, rules: RULES_VERSION, runtime: process.version },
        expanded: {
          kind: "experiment",
          base: "base",
          patches,
          runtime_fixture: "off; same patched compiled copy as deployment, fixtureBegin not called",
        },
        deployment: {
          kind: "experiment",
          base: "expanded",
          runtime_fixture: "on; fixtureBegin called with candidate base/increment",
        },
      },
      analysis: {
        script_sha256: sha(txt(root + "experiments/deployment-tradeoff.mjs")),
        provenance_sha256: sha(txt(root + "experiments/base-pressure.mjs")),
        prior_capacity: sha(txt(root + "records/measure-squad-scale.json")),
      },
      reproduction: {
        host: hostCommand,
        commands: [
          "docker compose run --rm node npm ci",
          "docker compose run --rm node npx tsc -b",
          "docker compose run --rm node node packages/batch/experiments/deployment-tradeoff.mjs",
        ],
        notes:
          "base.commitでfresh checkout、同版の実験スクリプトを取得。生成した .cache/384/rows.jsonとrecordのraw_sha256、ケース・対照を照合。実測日時は比較対象外。",
      },
      config: {
        prices,
        strategies: [...strategies, "mix_wait (sensitivity only)"],
        policy:
          "公開View+隔離出撃状態/価格。2秒に1命令（最大30/分）。expandは空枠を優先し、growthは既存枠だけに購入、mixは成長と出撃を交互に優先し、優先候補に価格不足なら購入可能なもう一方を選ぶ。expandは出撃を待ち、mix_waitは優先候補が買えるまで待つ感度分析。最安の既存増員/強化を選ぶ。6秒ごとの移動機会で1番以外の活動部隊を開いた巣にID順に振る。女神なし、個別能力の独立最適化なし。",
        legacy:
          "現行ルール（準備枠は全て命令可能・空枠へ通常増員で1人）。開始は全条件同じ部隊1、1人、同TP。全枠が無料1人ずついる対照ではない。members-5 tuningと既定の職解放済み比較準備を混ぜず比較。",
        scope:
          "4/8枠、各上限5人、8枠は隔離容量変更のみ。TP開始300/600/1000。初期枠数の専用強化、再出撃料、前線出現、飛び地、他資源なし。固定30/120、累進60+60×(出撃済み数−1)。探索後の8枠600・別seed103/104では穏やかな累進30+15×(出撃済み数−1)も比較。",
      },
      verification: {
        contract_checks:
          "undeployed ordinary commands; invalid squad; duplicate; insufficient TP; next-tick activation; shared cap; total member cap; prepared job; guild location; exact TP; 1 recruit and fee",
        production_parity: 3,
        normal_controls: control,
        observed_rows: records.reduce((n, r) => n + r.rows.length, 0),
        raw_sha256: sha(raw),
        each_row_repeated: true,
      },
      distribution_cols: ["n", "min", "p50", "max"],
      metric_cols: metricCols,
      paired_cols: compareCols,
      cases,
      comparisons,
      metric_notes:
        "10tickごとの標本。活動は生存者あり、遠方はギルド600超に生存者。出撃枠は全滅で消えない。sampled_recoveriesは前秒に全滅、今秒に生存者ありの部隊イベント数（復活や増員による立直し、全イベントではない）。旧方式のdeployed_finalはメンバーを持つ枠。初活動は標本初（出撃時刻とは別）、10tick未満の活動は見逃し得る。両方選べた標本は出撃/空枠増員と通常既存購入が同時にTPで可能な時点（それ自体は選択の面白さではない）。命令数、購入時刻、支出centiTP、最長の撃破/巣破壊/深度イベント間隔（開始・終了境界含む）。比較差は候補−同seed旧方式。得点は副次、合否を自動決定しない。",
      playtest: {
        status: "not_run",
        observations: [],
        decision: "pending",
        questions: [
          "初期TPを枠に割くか既存強化に割くか迷うか。",
          "増援できたことが分かり、全滅後も復活で立て直せるか。",
        ],
      },
      limitations:
        "隔離coreの明示的状態、購入経路、価格候補のみ。出撃状態はfixtureに保持し、通常recruit記録に初回費用を含めた上で分解する。本番View/Setup/リプレイ/保存契約、ボット操作権、女神担当、UI、端末、実試遊未検証。関連仕様を変えたら再測定。",
    };
    writeFileSync(join(outDir, "rows.json"), raw);
    writeFileSync(join(outDir, "measurement.json"), JSON.stringify(report, null, 2) + "\n");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
await main();
