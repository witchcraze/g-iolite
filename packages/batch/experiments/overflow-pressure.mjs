// #506: one existing tuning override, not a product rule change.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import console from "node:console";
import { resolveTuning, TICKS_PER_SECOND as TPS } from "@g-iolite/core";
import {
  makeFlowProbe,
  observeRunFlow,
  summarize,
  pairDelta,
  compactRecord,
  FLOW_COLUMNS,
} from "./combat-flow.mjs";
import { measurementSource, SIMULATION_INPUT_PATHS } from "./measurement-source.mjs";
import { sha } from "./carry-comparison.mjs";

const priorPath = "packages/batch/records/measure-combat-flow.json";
const prior = JSON.parse(readFileSync(priorPath, "utf8"));
const dir = ".cache/506";
const source = measurementSource({
  inputPaths: [
    ...SIMULATION_INPUT_PATHS,
    priorPath,
    ...[
      "overflow-pressure",
      "combat-flow",
      "squad-matchups",
      "carry-comparison",
      "base-pressure",
      "measurement-source",
    ].map((name) => "packages/batch/experiments/" + name + ".mjs"),
  ],
  manifest: dir + "/source.txt",
});
const identity = source.sourceObjects();
const modes = [3, 2],
  roles = ["defense", "early", "delayed"];
const groups = [1, 101],
  seeds = groups.flatMap((g) => [g, g + 1, g + 2]);
const setupWith = (setup, n) =>
  n === 3 ? setup : { ...setup, tuning: { ...setup.tuning, apex_overflow_drain_mult: n } };
const decorate = (s) => {
  assert.equal(sha(s), prior.compiled.overlay, "#502 unchanged instrumentation");
  const anchor =
    "this.eventSink?.(this.tickNum,112,Math.min(Math.max(0,this.guildHP),apexDrain(this.apexStanding,this.overflowing(),this.tuning)),0,0);";
  assert.equal(s.split(anchor).length, 2);
  return s.replace(
    anchor,
    anchor.replace(",0,0);", ",this.apexStanding,Number(this.overflowing()));"),
  );
};
function fixed(core) {
  const rows = [];
  for (const mult of modes) {
    const setup = setupWith(prior.setups[0].setup, mult);
    const sim = core.newSim({ seed: 1, setup });
    const steps = [];
    const pressure = () => {
      const hp = sim.guildHP;
      sim.apexPressure();
      steps.push({
        standing: sim.apexStanding,
        forecast: sim.announced.length,
        overflow: sim.overflowing(),
        drain: hp - sim.guildHP,
      });
      sim.tickNum += TPS;
    };
    // Use real announce/appear/kill, not synthetic standing counter edits.
    sim.tickNum = TPS;
    sim.depth = 4;
    sim.announceApex(4, 0);
    sim.appearApexes();
    assert.equal(sim.depth, 4);
    pressure();
    sim.depth = 7;
    sim.announceApex(7, 0);
    sim.appearApexes();
    pressure();
    sim.depth = 10;
    sim.announceApex(10, TPS);
    const depth = sim.depth;
    pressure(); // standing 2 + forecast 1 activates overflow before appearance.
    assert.equal(sim.depth, depth);
    sim.appearApexes();
    assert.equal(sim.depth, depth);
    pressure();
    sim.enemies.find((e) => e.tier === 10).hp = 0;
    sim.removeDead();
    pressure();
    const hp = sim.guildHP;
    sim.fixtureEnemy(sim.guild, 100, 7);
    sim.takeArrivals();
    const standardHit = hp - sim.guildHP;
    assert.deepEqual(
      steps.map((x) => [x.standing, x.forecast, x.overflow, x.drain]),
      [
        [1, 0, false, 4],
        [2, 0, false, 8],
        [2, 1, true, 8 * mult],
        [3, 0, true, 12 * mult],
        [2, 0, false, 8],
      ],
    );
    assert.equal(standardHit, 7 * sim.tuning.guild_damage_ratio);
    rows.push({ mult, steps, standardHit });
  }
  assert.equal(rows[0].standardHit, rows[1].standardHit);
  return rows;
}

function diagnostics() {
  const d = {
    firstOverflowSample: null,
    overflowTicks: 0,
    pressureSeconds: 0,
    overflowPressureSeconds: 0,
    overflowDamage: 0,
    nonOverflowDamage: 0,
    rawOverflowPressure: 0,
    rawNonOverflowPressure: 0,
    apexes: [],
  };
  return {
    d,
    observer: {
      event(_tick, kind, damage, standing, overflow) {
        if (kind !== 112) return;
        d.pressureSeconds++;
        if (overflow) {
          d.overflowPressureSeconds++;
          d.overflowDamage += damage;
          d.rawOverflowPressure += standing * 4;
        } else {
          d.nonOverflowDamage += damage;
          d.rawNonOverflowPressure += standing * 4;
        }
      },
      view(v) {
        if (v.depth_stopped) {
          d.firstOverflowSample ??= v.tick;
          d.overflowTicks++;
        }
      },
      finish(result) {
        d.apexes = result.record.apexes;
      },
    },
  };
}
mkdirSync(dir, { recursive: true });
const tmp = mkdtempSync(join(dir, "overlay-"));
try {
  const probe = await makeFlowProbe(tmp, decorate);
  assert.equal(probe.raw, prior.compiled.raw, "#502 unchanged compiled core");
  const fixture = fixed(probe.core);
  if (process.argv[2] === "fixed") console.log(JSON.stringify(fixture));
  else {
    assert.equal(process.argv[2], "compare");
    const rows = [],
      oldSummaries = [],
      comparisons = [],
      earlyDelayed = [];
    for (const prep of prior.setups) {
      const base = resolveTuning(prep.setup.tuning).tuning;
      const candidate = resolveTuning(setupWith(prep.setup, 2).tuning);
      assert.deepEqual(candidate.errors, []);
      assert.equal(base.apex_overflow_drain_mult, 3);
      assert.equal(base.apex_drain_per_second, 4);
      assert.equal(base.apex_overflow, 3);
      assert.deepEqual(candidate.tuning, { ...base, apex_overflow_drain_mult: 2 });
      for (const mult of modes)
        for (const role of roles)
          for (const seed of seeds) {
            const { d, observer } = diagnostics();
            const setup = setupWith(prep.setup, mult);
            const r = observeRunFlow(
              probe.core,
              setup,
              role,
              seed,
              true,
              mult === 3 && seed === 1 && role !== "delayed",
              observer,
            );
            for (const w of r.windows)
              assert.deepEqual(
                [w.enemyHpResidual, w.enemyCountResidual, w.allyHpResidual, w.guildResidual],
                [0, 0, 0, 0],
              );
            const totals = Object.fromEntries(
              FLOW_COLUMNS.map((k) => [k, r.windows.reduce((n, w) => n + w.flow[k], 0)]),
            );
            assert.equal(totals.guildDrain, d.overflowDamage + d.nonOverflowDamage);
            assert(
              d.rawOverflowPressure * mult >= d.overflowDamage &&
                d.rawNonOverflowPressure >= d.nonOverflowDamage,
            );
            d.rawOverflowPressure *= mult;
            rows.push({ prep: prep.id, mult, ...r, d, totals });
          }
      const select = (mult, role, group) =>
        rows.filter(
          (r) =>
            r.prep === prep.id &&
            r.mult === mult &&
            r.role === role &&
            r.seed >= group &&
            r.seed <= group + 2,
        );
      for (const group of groups) {
        for (const role of roles) {
          const a = select(3, role, group),
            b = select(2, role, group);
          const expected = prior.summaries.find(
            (r) =>
              r.prep === prep.id && r.mode === "normal" && r.group === group && r.role === role,
          );
          const observed = { prep: prep.id, mode: "normal", role, group, ...summarize(a) };
          assert.deepEqual(
            compactRecord({ summaries: [observed], pairs: [] }).summaries[0],
            expected,
          );
          oldSummaries.push({ prep: prep.id, role, group, match: true });
          comparisons.push({ prep: prep.id, role, group, ...pairDelta(b, a) });
        }
        for (const mult of modes)
          earlyDelayed.push({
            prep: prep.id,
            group,
            mult,
            ...pairDelta(select(mult, "early", group), select(mult, "delayed", group)),
          });
      }
    }
    const metrics = [
      "spawnHp",
      "normalRemoved",
      "burstRemoved",
      "techniqueRemoved",
      "guildArrivals",
      "guildPersistent",
      "guildDrain",
      "contacts",
      "allyDamage",
      "heal",
      "techniqueHeal",
    ];
    const record = {
      source: identity,
      rules: probe.core.RULES_VERSION,
      environment: { node: process.version },
      compiled: { raw: probe.raw, overlay: probe.overlay },
      priorSource: prior.source.commit,
      priorRowsSha256: prior.checks.rows_sha256,
      reproduction: {
        host: source.hostCommand,
        commands: [
          "npm ci --engine-strict=false",
          "npx --no-install tsc -b packages/batch",
          "node packages/batch/experiments/overflow-pressure.mjs compare",
        ],
      },
      fixture,
      groups,
      roles,
      modes,
      preps: prior.setups,
      runs: rows.length,
      replayed: rows.length,
      oldSummaries,
      comparisons,
      earlyDelayed,
      rows_sha256: sha(JSON.stringify(rows)),
      totalsColumns: metrics,
      pairs: rows.map((r) => ({
        prep: r.prep,
        mult: r.mult,
        seed: r.seed,
        role: r.role,
        result: r.result,
        d: r.d,
        flow: metrics.map((k) => r.totals[k]),
        enemyHp: r.windows.at(-1).end.enemyHp,
        guildHp: r.windows.at(-1).end.guildHp,
      })),
      limitations: [
        "Normal preparation only; no front renewal, speculative trial or other change. First overflow sampled after step, actual pressure events counted separately. Full-run totals mix different duration and pressure; paired timeline uses common survivors. Old source already retains exact #502 reproduction; old runner output unchanged. No human play or formal acceptance.",
      ],
    };
    writeFileSync(dir + "/record.json", JSON.stringify(record) + "\n");
    console.log(
      JSON.stringify({ runs: rows.length, rows_sha256: record.rows_sha256, oldSummaries, fixture }),
    );
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
