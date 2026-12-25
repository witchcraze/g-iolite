// #495: representative actual-core match of the #488 modest allocation.
// After the standard workspace build. No new balance acceptance thresholds.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import console from "node:console";
import { RULES_VERSION, TICKS_PER_SECOND, runSim, within } from "@g-iolite/core";
import { play, botSeed } from "@g-iolite/batch";
import { resolveSetupPreset } from "@g-iolite/session";

const control = resolveSetupPreset("jobs_gold"),
  trial = resolveSetupPreset("nest_reward_trial");
assert.deepEqual(trial, { ...control, nest_reward_trial: true });
const prior = JSON.parse(
  readFileSync("packages/batch/records/measure-reward-tradeoff.json", "utf8"),
);
const groups = [
    [1, 2, 3, 4, 5],
    [101, 102, 103, 104, 105],
  ],
  roles = ["gather_mix", "skilled_human"];
const rows = [];
for (const on of [false, true])
  for (const group of groups)
    for (const role of roles)
      for (const seed of group) {
        const setup = on ? trial : control,
          snapshots = [];
        const { run, inputs } = play(role, setup, seed, botSeed(1, role), (v) => {
          if ([3, 5, 7, 10].some((m) => v.tick === m * 60 * TICKS_PER_SECOND))
            snapshots.push({
              tick: v.tick,
              depth: v.depth,
              hp: v.guild_durability,
              loot: v.loot,
              nests: v.nests_destroyed,
              near: v.enemies.filter((e) => within(e.pos, v.guild, 600)).length,
            });
        });
        const res = run.result,
          r = res.record;
        assert.deepEqual(runSim({ seed, setup }, inputs), res);
        assert.equal(r.loot_nests_centi, on ? 8000 * res.nests_destroyed : undefined);
        const gross = r.loot_time_centi + r.loot_kills_centi + (r.loot_nests_centi ?? 0);
        const spent = r.loot_spent.reduce((s, x) => s + x.loot_centi, 0);
        assert.equal(Math.trunc((r.loot_start_centi + gross - spent) / 100), res.loot);
        const first = r.nests_destroyed[0]?.tick ?? null;
        const next = first === null ? null : (run.purchase_ticks.find((t) => t > first) ?? null);
        rows.push({
          seed,
          role,
          on,
          score: res.score,
          won: +res.won,
          end: res.end_tick,
          nests: res.nests_destroyed,
          depth: res.depth,
          gross,
          spent,
          first_nest: first,
          first_to_spend: next === null ? null : next - first,
          snapshots,
          hash: res.hash,
        });
      }
const med = (xs) => {
  const a = xs.filter((x) => x !== null).sort((x, y) => x - y);
  return a.length ? a[Math.floor(a.length / 2)] : null;
};
const columns = prior.columns.endpoints;
const report = [];
for (const group of groups)
  for (const role of roles)
    for (const on of [false, true]) {
      const a = rows.filter((r) => r.role === role && r.on === on && group.includes(r.seed));
      const old = prior.groups.find((g) => g.seeds[0] === group[0]).roles[role];
      const oldEnd = on ? old.comparisons.modest_redistribute.end : old.baseline.end;
      const medians = {};
      for (const key of [
        "score",
        "end",
        "nests",
        "depth",
        "gross",
        "spent",
        "first_nest",
        "first_to_spend",
      ]) {
        const oldValue = oldEnd[columns.indexOf(key)][1],
          v = med(a.map((r) => r[key]));
        medians[key] = { value: v, prior: oldValue };
        // #491 used the same bot seeds, preparation and allocation; compare
        // outcome/receipts, not hash/rules-version or the new receipt field.
        assert.equal(v, oldValue, key + " prior #491 mismatch");
      }
      report.push({ group: group[0], role, on, wins: a.reduce((n, r) => n + r.won, 0), medians });
    }
console.log(
  JSON.stringify({
    rules: RULES_VERSION,
    runs: rows.length,
    rawSha: createHash("sha256").update(JSON.stringify(rows)).digest("hex"),
    report,
  }),
);
