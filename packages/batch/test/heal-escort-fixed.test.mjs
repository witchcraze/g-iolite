// #512: identical isolated combat setup, changing only the healer's one order.
// Reuse #372/#502's disposable compiled probe; no production state injection.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultSetup, RUN_TICKS } from "@g-iolite/core";
import { expect, test } from "vitest";
import { FLOW_PROBE, makeFlowProbe } from "../experiments/combat-flow.mjs";

test("hold/run/move: real ordinary healing and combat foot-stop differ during escort", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "heal-escort-fixed-"));
  try {
    const { core } = await makeFlowProbe(tmp);
    const rows = [];
    for (const mode of ["hold", "run", "move"]) {
      const base = defaultSetup();
      const jobs = ["warrior", "warrior", "bishop"];
      const setup = {
        ...base,
        unlocked: { ...base.unlocked, jobs: [...base.unlocked.jobs, "bishop"] },
        squad_jobs: jobs,
        squad_limit: 2,
        start: jobs.flatMap((job, i) => [
          { job, squad: i + 1 },
          { job, squad: i + 1 },
        ]),
        abilities: [],
        no_boss: true,
        tuning: {
          terrain_land_count: 0,
          first_window_start: RUN_TICKS,
          depth_per_second: 0,
          depth_per_kill: 0,
          small_nest_radius: 2500,
          start_open_nests: 1,
          max_open_nests: 1,
        },
      };
      let events = [];
      const s = core.newSim({ seed: 1, setup }, (tick, k, a, b) => {
        if (k === FLOW_PROBE.heal) events.push([tick, a, b]);
      });
      const g = s.view().guild;
      const point = { x: g.x + 450, y: g.y };
      const ids = new Set(
        s
          .view()
          .adventurers.filter((a) => a.squad === 2)
          .map((a) => a.id),
      );
      for (let t = 0; t < 60; t++)
        s.step(t === 0 ? [{ tick: 0, type: "run", squad: 2, point }] : []);
      expect(
        s
          .view()
          .adventurers.filter((a) => ids.has(a.id))
          .every((a) => a.pos.x === point.x),
      ).toBe(true);
      // Same stationary enemy and incoming wound in all three arms.
      s.fixtureEnemy(point, 100000, 80);
      for (let t = 0; t < 25; t++) s.step([]);
      expect(
        s
          .view()
          .adventurers.filter((a) => ids.has(a.id))
          .map((a) => a.hp),
      ).toEqual([660, 900]);
      const from = s.tick();
      let arrivedAt = null;
      events = [];
      for (let t = 0; t < 80; t++) {
        s.step(t === 0 && mode !== "hold" ? [{ tick: from, type: mode, squad: 3, point }] : []);
        if (
          arrivedAt === null &&
          s
            .view()
            .adventurers.filter((a) => a.squad === 3)
            .every((a) => a.pos.x === point.x && a.pos.y === point.y)
        )
          arrivedAt = s.tick();
      }
      const raidHeal = events.filter((e) => ids.has(e[1]));
      const v = s.view();
      expect(v.adventurers.filter((a) => a.squad === 1).map((a) => a.hp)).toEqual([900, 900]);
      expect(s.result().record.rejected).toEqual([]);
      rows.push({
        mode,
        arrivedAt,
        firstHeal: raidHeal[0]?.[0] ?? null,
        applied: raidHeal.reduce((n, e) => n + e[2], 0),
        raidHp: v.adventurers.filter((a) => ids.has(a.id)).map((a) => a.hp),
        healerX: v.adventurers.filter((a) => a.squad === 3).map((a) => a.pos.x - g.x),
      });
    }
    expect(rows).toEqual([
      {
        mode: "hold",
        arrivedAt: null,
        firstHeal: null,
        applied: 0,
        raidHp: [20, 900],
        healerX: [0, 0],
      },
      // Run heals only on arrival; the View tick is the next tick boundary.
      {
        mode: "run",
        arrivedAt: 120,
        firstHeal: 119,
        applied: 390,
        raidHp: [410, 900],
        healerX: [450, 450],
      },
      // Move can heal earlier, but stopped in enemy attack range; total
      // healing and end HP here are identical, not proof Move is superior.
      {
        mode: "move",
        arrivedAt: null,
        firstHeal: 105,
        applied: 390,
        raidHp: [410, 900],
        healerX: [390, 390],
      },
    ]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
