// #158: reuse batch play/observe and normal CLI configs; no private Sim access.
import { botSeedStr, play } from "@g-iolite/batch";
import { resolveSetupPreset } from "@g-iolite/session";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import process from "node:process";

const roles = ["reactive", "skilled_human", "gather_mix_goddess", "goddess_all"];
const modes = (role) => [role, `ultimate_${role}_immediate`, `ultimate_${role}`];
const presets = ["jobs_silver_ultimate", "jobs_gold_ultimate"];
const seeds = [1, 101];
const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function run(preset, setup, kind, role, seed, observe = false) {
  const checked =
    role === "reactive"
      ? [1, 2]
      : role === "gather_mix_goddess"
        ? [1]
        : setup.squad_jobs.map((_, i) => i + 1);
  const first = checked.map(() => -1);
  const previouslyReady = checked.map(() => false);
  let readyTicks = 0,
    disappears = 0,
    observedCasts = 0,
    waitTicks = 0;
  const t = performance.now();
  const played = play(
    kind,
    setup,
    seed,
    botSeedStr(1, kind),
    observe
      ? (v) => {
          for (let i = 0; i < checked.length; i++) {
            const u = v.squads[checked[i] - 1]?.ultimate;
            if (u?.ready) {
              readyTicks++;
              if (first[i] === -1) first[i] = v.tick;
            }
            if (u !== undefined && u.remaining_ticks > 0 && first[i] >= 0) {
              observedCasts++;
              waitTicks += v.tick - 1 - first[i];
              first[i] = -1;
            } else if (previouslyReady[i] && !u?.ready) {
              disappears++;
            }
            previouslyReady[i] = u?.ready ?? false;
          }
        }
      : undefined,
  );
  const ms = performance.now() - t;
  const r = played.run.result;
  return {
    preset,
    kind,
    seed,
    bot_seed: played.run.bot_seed,
    end_tick: r.end_tick,
    digest: hash(played),
    hash: r.hash,
    ms,
    casts: r.record.ultimates?.length ?? 0,
    ultimate_rejected: r.record.rejected.filter((c) => c.type === "ultimate").length,
    max_commands_per_minute: played.run.max_commands_per_minute,
    ...(observe ? { readyTicks, disappears, observedCasts, waitTicks } : {}),
  };
}

const [operation, preset, start, count] = process.argv.slice(2);
if (operation === "config") {
  if (!presets.includes(preset) || !["1", "101"].includes(start) || !["10", "100"].includes(count))
    throw Error("config <ultimate preset> <1|101> <10|100>");
  process.stdout.write(
    JSON.stringify({
      setup: resolveSetupPreset(preset),
      bots: roles.flatMap(modes),
      seed_start: Number(start),
      seed_count: Number(count),
      bot_seed: 1,
    }) + "\n",
  );
} else if (operation === "legacy") {
  // Identical script may run at the previous checkout: old kinds and old
  // allowed/manual setup only. Separate serial timing from deterministic data.
  const rows = [];
  for (const p of ["default", "squads_4", "jobs_silver_ultimate"])
    for (const role of roles)
      for (const seed of seeds) rows.push(run(p, resolveSetupPreset(p), role, role, seed));
  process.stdout.write(JSON.stringify(rows) + "\n");
} else if (operation === "diagnostics" || operation === "scale") {
  const rows = [];
  for (const p of operation === "scale" ? ["jobs_gold_ultimate"] : presets) {
    let setup = resolveSetupPreset(p);
    const selected = operation === "scale" ? ["goddess_all"] : roles;
    if (operation === "scale") {
      const jobs = Array.from({ length: 20 }, (_, i) => setup.squad_jobs[i % 4]);
      setup = {
        ...setup,
        squad_jobs: jobs,
        start: jobs.map((job, i) => ({ job, squad: i + 1 })),
        squad_limit: 2,
        tuning: { ...setup.tuning, start_loot: 2500 },
      };
    }
    for (const role of selected)
      for (const kind of modes(role))
        for (const seed of seeds) rows.push(run(p, setup, kind, role, seed, true));
  }
  process.stdout.write(JSON.stringify(rows) + "\n");
} else throw Error("config | legacy | diagnostics | scale");
