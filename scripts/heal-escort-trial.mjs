// #512: two frozen same-capacity debug identities, no ordinary balance change.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import process from "node:process";
import console from "node:console";
import {
  Session,
  replaySession,
  resolveSetupPreset,
  debugGoddessTrialAdjutants,
  debugRosterAdjutants,
} from "@g-iolite/session";
import { CommandType, within, RULES_VERSION } from "@g-iolite/core";
import { FLOW_PROBE, instrumentFlow } from "../packages/batch/experiments/combat-flow.mjs";
import {
  measurementSource,
  SIMULATION_INPUT_PATHS,
  SESSION_PRESET_INPUT_PATHS,
} from "../packages/batch/experiments/measurement-source.mjs";

const cache = ".cache/512";
mkdirSync(cache, { recursive: true });
const source = measurementSource({
  inputPaths: [
    ...SIMULATION_INPUT_PATHS,
    ...SESSION_PRESET_INPUT_PATHS,
    "packages/session/src",
    "packages/batch/experiments",
    "scripts/heal-escort-trial.mjs",
  ],
  manifest: cache + "/source-objects.txt",
}).sourceObjects();
const sha = (data) => createHash("sha256").update(data).digest("hex");
const temp = mkdtempSync(resolve(cache, "overlay-"));
const setup = { ...resolveSetupPreset("jobs_silver_ultimate_goddess"), squad_limit: 4 };
setup.start = setup.squad_jobs.flatMap((job, i) => [
  { squad: i + 1, job },
  { squad: i + 1, job },
]);
assert.deepEqual(setup.squad_jobs, ["knight", "ranger", "sorcerer", "bishop"]);
const groups = [
  [1, 2, 3],
  [101, 102, 103],
];
const roster = debugRosterAdjutants({ id: "turquoise", growth: { capacity: 0, reaction: 0 } }, 4);
const rows = [];
try {
  const pkg = (name) => join(temp, "node_modules", "@g-iolite", name);
  for (const name of ["core", "bots", "session"]) {
    mkdirSync(pkg(name), { recursive: true });
    cpSync("packages/" + name + "/dist", join(pkg(name), "dist"), { recursive: true });
    cpSync("packages/" + name + "/package.json", join(pkg(name), "package.json"));
  }
  const simPath = join(pkg("core"), "dist", "sim.js");
  const raw = readFileSync(simPath, "utf8");
  let instrumented = instrumentFlow(raw, readFileSync("packages/batch/dist/batch.js", "utf8"));
  const anchor = "Math.min(a.maxHP-a.hp,this.healed[i]),0);";
  assert.equal(instrumented.split(anchor).length, 2);
  instrumented = instrumented.replace(anchor, "Math.min(a.maxHP-a.hp,this.healed[i]),a.squad);");
  writeFileSync(simPath, instrumented);
  const overlay = await import(pathToFileURL(join(pkg("session"), "dist", "index.js")).href);
  for (const seeds of groups)
    for (const seed of seeds)
      for (const arm of ["control", "escort"]) {
        const trial = debugGoddessTrialAdjutants(
          arm === "control" ? "shared_escort_control" : "shared_escort",
          4,
        );
        const adjutants = Object.fromEntries(
          [1, 2, 3, 4].map((q) => [
            q,
            { ...([2, 4].includes(q) ? trial[q] : roster[q]), bot_seed: 742 + q },
          ]),
        );
        const cfg = { seed, setup, adjutants, playMode: "debug", traceGoddessDecisions: true };
        const s = new overlay.Session(cfg);
        let view = s.view(),
          accepted = 0,
          rejected = 0,
          escortCommands = 0,
          escortRejected = 0,
          raidHeal = 0,
          totalHeal = 0,
          noHomeGuardTicks = 0,
          raidAndHealNearTicks = 0,
          moveActiveTicks = 0;
        let activePoint;
        const minuteCounts = new Map();
        while (!s.over()) {
          const r = s.stepOnce();
          for (const e of r.events)
            if (e.kind === FLOW_PROBE.heal) {
              totalHeal += e.v2;
              if (e.v3 === 2) raidHeal += e.v2;
            }
          for (const d of r.goddessDecisions ?? []) {
            if (d.outcome === "accepted" && d.index !== undefined) {
              accepted++;
              if (d.purpose === "escort_heal") {
                assert.equal(d.seat, 4);
                assert.equal(d.command.type, CommandType.Move);
                escortCommands++;
                activePoint = r.view.squads[3].point;
              } else if (
                d.seat === 4 &&
                [CommandType.Move, CommandType.Run].includes(d.command?.type)
              ) {
                activePoint = undefined;
              }
            }
            if (d.outcome === "rejected" || d.outcome === "scope_rejected") {
              rejected++;
              if (d.purpose === "escort_heal") escortRejected++;
            }
          }
          view = r.view;
          if (
            activePoint &&
            view.adventurers.some(
              (a) => a.squad === 4 && !a.downed && !within(a.pos, activePoint, 30),
            )
          )
            moveActiveTicks++;
          const guards = view.adventurers.some(
            (a) =>
              !a.downed &&
              within(a.pos, view.guild, 300) &&
              within(view.squads[a.squad - 1].point, view.guild, 300),
          );
          if (!guards) noHomeGuardTicks++;
          if (
            view.adventurers.some(
              (a) =>
                a.squad === 2 &&
                !a.downed &&
                view.adventurers.some(
                  (b) => b.squad === 4 && !b.downed && within(a.pos, b.pos, 150),
                ),
            )
          )
            raidAndHealNearTicks++;
        }
        const result = s.result(),
          replay = s.replay();
        assert.deepEqual(replaySession(replay), { replay, result });
        const clean = new Session(cfg);
        while (!clean.over()) clean.stepOnce();
        assert.deepEqual(clean.replay(), replay);
        for (const cmd of replay.commands) {
          const key = adjutants[cmd.squad].goddess_id + ":" + Math.floor(cmd.tick / 600);
          minuteCounts.set(key, (minuteCounts.get(key) ?? 0) + 1);
        }
        // Turquoise and Aqua-equivalent limits apply independently.
        const maxTrial = Math.max(
          0,
          ...[...minuteCounts].filter(([k]) => k.startsWith("trial_escort")).map(([, n]) => n),
        );
        assert(maxTrial <= 10);
        rows.push({
          seed,
          arm,
          escortCommands,
          escortRejected,
          raidHeal,
          totalHeal,
          noHomeGuardTicks,
          raidAndHealNearTicks,
          moveActiveTicks,
          accepted,
          rejected,
          commands: replay.commands.length,
          maxTrial,
          score: result.score,
          end: result.end_tick,
          won: result.won,
          nests: result.nests_destroyed,
          downs: result.record.downs,
          arrivals: result.record.arrivals,
          guildHp: view.guild_durability,
          hash: result.hash,
        });
        console.log(JSON.stringify(rows.at(-1)));
      }
  writeFileSync(
    cache + "/rows.json",
    JSON.stringify(
      {
        source,
        rule: RULES_VERSION,
        node: process.version,
        setup,
        groups,
        rawSha: sha(raw),
        overlaySha: sha(instrumented),
        rowsSha: sha(JSON.stringify(rows)),
        rows,
      },
      null,
      2,
    ) + "\n",
  );
} finally {
  rmSync(temp, { recursive: true, force: true });
}
