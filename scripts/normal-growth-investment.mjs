// #486 minimum equal-MP wiring/utility probe. Not formal balance or human play.
import assert from "node:assert/strict";
import process from "node:process";
import console from "node:console";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { BotKind, createBot } from "@g-iolite/bots";
import {
  CommandType,
  NodeName,
  RULES_VERSION,
  EV_ULTIMATE_HIT,
  EV_ULTIMATE_HIT_NEST,
} from "@g-iolite/core";
import {
  Session,
  defaultChart,
  firstProfile,
  normalOriginFromProfile,
  openItem,
  replaySession,
} from "@g-iolite/session";

const MP = 5500;
const preparations = [
  { job: "bowmaster", ability: "high_ground" },
  { job: "archmage", ability: "burst" },
];
const groups = [
  [1, 2, 3],
  [101, 102, 103],
];
const diagnostic = process.argv.includes("--technique-only");
const arms = diagnostic
  ? ["none", "technique"]
  : ["none", "job", "ability_mp", "ability_tp", "technique", "trunk"];
const botSeed = 742;
const chart = defaultChart();
const meanKey = "median";
const median = (numbers) => [...numbers].sort((a, b) => a - b)[1];
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
assert.equal(git("diff", "HEAD", "--stat"), "", "commit source before measuring");
function profileFor(p) {
  const ids = new Set([
    "squad_limit_up_3",
    "income_up_1",
    "start_loot_up_1",
    `ability_${p.ability}`,
  ]);
  for (const id of ids)
    chart.find((row) => row.id === id).requires.forEach((need) => ids.add(need));
  return {
    ...firstProfile(),
    stars: MP,
    opened: chart.filter((row) => ids.has(row.id)).map((row) => row.id),
    formation: {
      squad_jobs: Array(4).fill(p.job),
      abilities: [{ job: p.job, ability: p.ability }],
      goddess_ids: Array(4).fill("iolite"),
      goddess_squads: [],
    },
  };
}
function invest(profile, p, arm) {
  const purchases =
    arm === "job"
      ? [`job_level_${p.job}_1`]
      : arm === "ability_mp" || arm === "ability_tp"
        ? [`ability_level_${p.ability}_1`]
        : arm === "technique"
          ? [`ultimate_level_${p.job}_1`]
          : arm === "trunk"
            ? ["squad_limit_up_4", "start_loot_up_2", "income_up_2"]
            : [];
  for (const id of purchases) {
    const r = openItem(profile, id);
    assert(r.ok, JSON.stringify(r));
    profile = r.value;
  }
  return { profile, purchases };
}
const rows = [];
for (const prep of preparations) {
  for (const seeds of groups) {
    for (const arm of arms) {
      for (const seed of seeds) {
        const { profile, purchases } = invest(profileFor(prep), prep, arm);
        const s = new Session({
          seed,
          playMode: "normal",
          normalOrigin: normalOriginFromProfile(profile),
        });
        const bot = createBot(BotKind.UltimateSkilledHuman, s.getSetup(), botSeed);
        bot.useTerrain?.(s.terrainView());
        let submitted = 0,
          replaced = 0;
        let cappedHits = 0,
          nonCappedHits = 0,
          unknownHits = 0;
        let view = s.view();
        while (!s.over()) {
          for (const candidate of bot.act(view)) {
            let command = candidate;
            // Substitute one already proposed base/recruit purchase on the same
            // squad; do not grant an extra command or replace deploy/revive.
            if (
              arm === "ability_tp" &&
              candidate.type === CommandType.Buy &&
              (candidate.node === NodeName.Upgrade || candidate.node === NodeName.Recruit)
            ) {
              const offer = view.squads[candidate.squad - 1]?.ability_upgrades?.find(
                (r) => r.ability === prep.ability && r.ready,
              );
              if (offer !== undefined) {
                command = { ...candidate, node: offer.node };
                replaced++;
              }
            }
            assert(s.enqueue(command, "agent").queued);
            submitted++;
          }
          const report = s.stepOnce();
          // Before-command HP is public; prior same-tick ultimate hits reduce it.
          // Only build these maps on actual technique-hit ticks.
          if (
            report.events.some((e) => e.kind === EV_ULTIMATE_HIT || e.kind === EV_ULTIMATE_HIT_NEST)
          ) {
            const enemyHP = new Map(view.enemies.map((e) => [e.id, e.hp]));
            const nestHP = new Map(view.nests.map((e) => [e.id, e.hp]));
            for (const event of report.events) {
              if (event.kind !== EV_ULTIMATE_HIT && event.kind !== EV_ULTIMATE_HIT_NEST) continue;
              const hp = event.kind === EV_ULTIMATE_HIT ? enemyHP : nestHP;
              const before = hp.get(event.v2);
              if (before === undefined || event.v3 > before) unknownHits++;
              else if (event.v3 === before) cappedHits++;
              else nonCappedHits++;
              if (before !== undefined) hp.set(event.v2, before - event.v3);
            }
          }
          view = report.view;
        }
        const result = s.result();
        const replay = s.replay();
        if (seed === 1) assert.deepEqual(replaySession(replay), { replay, result });
        const spent = result.record.loot_spent;
        const abilityBuys = spent
          .filter((r) => r.node.startsWith("ability_upgrade:"))
          .reduce((sum, r) => sum + r.count, 0);
        if (arm !== "ability_tp") assert.equal(abilityBuys, 0);
        rows.push({
          ...prep,
          seed,
          arm,
          purchases,
          mpSpent: MP - profile.stars,
          mpLeft: profile.stars,
          end: result.end_tick,
          score: result.score,
          nests: result.nests_destroyed,
          submitted,
          replaced,
          accepted: result.record.commands_accepted,
          tpSpentCenti: spent.reduce((sum, r) => sum + r.loot_centi, 0),
          abilityBuys,
          ultimates: result.record.ultimates.length,
          ultimateTargets: result.record.ultimates.reduce((sum, r) => sum + r.target_count, 0),
          ultimateEffect: result.record.ultimates.reduce((sum, r) => sum + r.effective_total, 0),
          ultimateRecordHash: createHash("sha256")
            .update(JSON.stringify(result.record.ultimates))
            .digest("hex"),
          cappedHits,
          nonCappedHits,
          unknownHits,
          hash: result.hash,
        });
      }
    }
  }
}
const summary = [];
for (const p of preparations)
  for (const seeds of groups)
    for (const arm of arms) {
      const subset = rows.filter((r) => r.job === p.job && seeds.includes(r.seed) && r.arm === arm);
      summary.push({
        ...p,
        seeds,
        arm,
        purchases: subset[0].purchases,
        mpSpent: subset[0].mpSpent,
        mpLeft: subset[0].mpLeft,
        [meanKey]: Object.fromEntries(
          [
            "end",
            "score",
            "nests",
            "submitted",
            "accepted",
            "replaced",
            "tpSpentCenti",
            "abilityBuys",
            "ultimates",
            "ultimateTargets",
            "ultimateEffect",
            "cappedHits",
            "nonCappedHits",
            "unknownHits",
          ].map((key) => [key, median(subset.map((r) => r[key]))]),
        ),
        allTechniqueRecordsEqualToNoInvestment: subset.every(
          (r) =>
            r.ultimateRecordHash ===
            rows.find((b) => b.job === r.job && b.seed === r.seed && b.arm === "none")
              .ultimateRecordHash,
        ),
        sameSeedScoreDeltas: subset.map(
          (r) =>
            r.score -
            rows.find((b) => b.job === r.job && b.seed === r.seed && b.arm === "none").score,
        ),
      });
    }
console.log(
  JSON.stringify(
    {
      issue: 486,
      ruleVersion: RULES_VERSION,
      source: git("rev-parse", "HEAD"),
      tree: git("rev-parse", "HEAD^{tree}"),
      node: process.version,
      command:
        "node scripts/normal-growth-investment.mjs" + (diagnostic ? " --technique-only" : ""),
      mp: MP,
      bot: BotKind.UltimateSkilledHuman,
      botSeed,
      note: "All goddesses OFF. TP arm replaces a proposed same-squad recruit/basic buy only; other arm retains its original proposal. No formal adoption. Human play untested. Seed 1 replay per prep/arm.",
      runs: rows.length,
      rowsHash: createHash("sha256").update(JSON.stringify(rows)).digest("hex"),
      summary,
    },
    null,
    2,
  ),
);
