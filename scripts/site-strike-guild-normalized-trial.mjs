// #590 reproduces the previous isolated #587 comparison through named Session setups only.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { resolveSetupPreset } from "@g-iolite/session";
import { RULES_VERSION } from "@g-iolite/core";
import { runTerritorySiteTrial } from "./territory-site-strike-trial.mjs";

const oldPath = "packages/batch/records/measure-site-strike-guild-normalization.json";
const old = JSON.parse(readFileSync(oldPath, "utf8"));
const sha = (x) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
assert.equal(sha(old.rows), old.rowsSha256);
assert.equal(old.rowsSha256, "ac31cf4a0a2bad14e7354d960bc4d60ab9ad38bad1b0306bf1ed77b49f6c7615");
assert.equal(RULES_VERSION, 37);
const control = resolveSetupPreset("territory_site_strike_trial");
const candidate = resolveSetupPreset("territory_site_strike_guild_normalized");
assert.deepEqual(candidate, { ...control, territory_site_strike_guild_normalized: true });
const withoutHash = ({ endHash, ...row }) => {
  void endHash;
  return row;
};
const compact = (x, prior) => ({
  role: x.role,
  seed: x.seed,
  tick: x.tick,
  score: x.score,
  depth: x.depth,
  nests: x.nests,
  apex: x.apex,
  kills: x.kills,
  downs: x.downs,
  arrivals: x.arrivals,
  apexLoss: x.apexLoss,
  intrusionLoss: x.intrusionLoss,
  guildHP: x.guildHP,
  strikes: x.strikes,
  effective: x.effective,
  categoryWithLamp: x.categoryWithLamp,
  site: x.site,
  lampsAtEnd: x.lampsAtEnd,
  unitTicks: x.unitTicks,
  spentTPCenti: x.spentTPCenti,
  oldEndHash: prior.endHash,
  endHash: x.endHash,
  inputSha: x.inputSha,
  oldFieldsExcludingEndHashSha256: sha(withoutHash(x)),
});
const rows = [];
for (const pair of old.rows) {
  const a = pair.control.oldFields,
    b = pair.normalized.oldFields;
  const actual = runTerritorySiteTrial(control, a.role, a.seed),
    normalized = runTerritorySiteTrial(candidate, b.role, b.seed);
  assert.deepEqual(actual, a);
  // #587 used identical Setup identity and isolated compiled change; now
  // the new true flag is part of the hash, not the combat or input sequence.
  assert.deepEqual(withoutHash(normalized), withoutHash(b));
  assert.notEqual(normalized.endHash, b.endHash);
  rows.push({ control: compact(actual, a), candidate: compact(normalized, b) });
}
const record = {
  purpose:
    "named site-strike guild normalization (#590), exact reproduction of #587 oldFields except new candidate identity hash",
  source: {
    commit: git("rev-parse", "HEAD"),
    tree: git("rev-parse", "HEAD^{tree}"),
    node: process.version,
    rules: RULES_VERSION,
  },
  reproduction: [
    "npm ci && npx tsc -b",
    "mkdir -p .cache && node scripts/site-strike-guild-normalized-trial.mjs .cache/territory-guild-normalized.json",
  ],
  oldPath,
  oldRowsSha256: old.rowsSha256,
  controlsFullOldFieldsExact: 4,
  candidatesOldFieldsExceptEndHashExact: 4,
  ownReplayExact: 8,
  rows,
  rowsSha256: sha(rows),
  notes: [
    "Each full oldFields row includes windows/commands, all site hits/HP loss, lamp occupancy and loss, actual ordinary guild intrusion and endpoint. The exact comparisons run through normal Session and replaySession with the explicit setup flag, not a compiled overlay. Candidate endHash differs by intended identity; all other fields including input SHA and oldFields-excluding-endHash SHA match. Earlier #587 added effective personal HP attribution and common-window analyses remain in that record, not claimed remeasured here.",
    "All four candidate scores and durations extend, ordinary intrusion occurs in skilled seed1 alone: arrivals40, effective guild intrusion2228 and direct Hikui guild loss1772. Other three still have no ordinary arrivals. Prior common windows from #587 show an extension of exposure rather than improvement at the same elapsed time. No extra seeds/values, no human trial, no ordinary rules or formal numerical adoption.",
  ],
};
writeFileSync(process.argv[2], JSON.stringify(record) + "\n");
