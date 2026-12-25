import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  createViewBuffer,
  newSim,
  type Command,
  type Config,
  type Result,
  type View,
} from "../src/index.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CONFORMANCE_DIR = resolve(HERE, "../../../testdata/conformance");

interface CoreConformanceCase {
  name: string;
  seed: number;
  config: Config;
  inputs: Command[];
  expected: Result;
}

interface CoreConformanceFile {
  format_version: number;
  rules_version: number;
  cases: CoreConformanceCase[];
}

function assertViewsEqual(actual: View, expected: View, context: string): void {
  if (
    actual.tick !== expected.tick ||
    actual.stage !== expected.stage ||
    actual.loot !== expected.loot ||
    actual.guild.x !== expected.guild.x ||
    actual.guild.y !== expected.guild.y ||
    actual.guild_durability !== expected.guild_durability ||
    actual.guild_damage?.apex_pressure_per_second !==
      expected.guild_damage?.apex_pressure_per_second ||
    actual.guild_damage?.apex_loss !== expected.guild_damage?.apex_loss ||
    actual.guild_damage?.intrusion_loss !== expected.guild_damage?.intrusion_loss ||
    actual.guild_damage?.last_intrusion_tick !== expected.guild_damage?.last_intrusion_tick ||
    actual.recruit_cost !== expected.recruit_cost ||
    actual.revive_cost !== expected.revive_cost ||
    actual.squad_limit !== expected.squad_limit ||
    actual.next_deploy_squad !== expected.next_deploy_squad ||
    actual.deploy_cost !== expected.deploy_cost ||
    actual.depth !== expected.depth ||
    actual.depth_gauge !== expected.depth_gauge ||
    actual.depth_need !== expected.depth_need ||
    actual.depth_stopped !== expected.depth_stopped ||
    actual.nest_ring !== expected.nest_ring ||
    actual.commands_used !== expected.commands_used ||
    actual.command_cap !== expected.command_cap ||
    actual.kills !== expected.kills ||
    actual.nests_destroyed !== expected.nests_destroyed
  ) {
    expect(actual, context).toEqual(expected);
  }

  if (actual.apexes.length !== expected.apexes.length) {
    expect(actual.apexes, `${context} apexes`).toEqual(expected.apexes);
  }
  for (let i = 0; i < expected.apexes.length; i++) {
    const a = actual.apexes[i]!;
    const e = expected.apexes[i]!;
    if (
      a.id !== e.id ||
      a.kind !== e.kind ||
      a.tier !== e.tier ||
      a.pos.x !== e.pos.x ||
      a.pos.y !== e.pos.y ||
      a.appears_at !== e.appears_at ||
      a.present !== e.present ||
      a.hp !== e.hp ||
      a.max_hp !== e.max_hp
    ) {
      expect(a, `${context} apexes[${i}]`).toEqual(e);
    }
  }

  if (actual.nests.length !== expected.nests.length) {
    expect(actual.nests, `${context} nests`).toEqual(expected.nests);
  }
  for (let i = 0; i < expected.nests.length; i++) {
    const a = actual.nests[i]!;
    const e = expected.nests[i]!;
    if (
      a.id !== e.id ||
      a.small !== e.small ||
      a.pos.x !== e.pos.x ||
      a.pos.y !== e.pos.y ||
      a.open !== e.open ||
      a.opens_at !== e.opens_at ||
      a.hp !== e.hp ||
      a.max_hp !== e.max_hp
    ) {
      expect(a, `${context} nests[${i}]`).toEqual(e);
    }
  }

  if (actual.markers.length !== expected.markers.length) {
    expect(actual.markers, `${context} markers`).toEqual(expected.markers);
  }
  for (let i = 0; i < expected.markers.length; i++) {
    const a = actual.markers[i]!;
    const e = expected.markers[i]!;
    if (
      a.tick !== e.tick ||
      a.nest !== e.nest ||
      a.pos.x !== e.pos.x ||
      a.pos.y !== e.pos.y ||
      a.swarm !== e.swarm ||
      a.count !== e.count
    ) {
      expect(a, `${context} markers[${i}]`).toEqual(e);
    }
  }

  if (actual.enemies.length !== expected.enemies.length) {
    expect(actual.enemies, `${context} enemies`).toEqual(expected.enemies);
  }
  for (let i = 0; i < expected.enemies.length; i++) {
    const a = actual.enemies[i]!;
    const e = expected.enemies[i]!;
    if (
      a.id !== e.id ||
      a.kind !== e.kind ||
      a.stage !== e.stage ||
      a.pos.x !== e.pos.x ||
      a.pos.y !== e.pos.y ||
      a.hp !== e.hp ||
      a.max_hp !== e.max_hp ||
      a.owner !== e.owner
    ) {
      expect(a, `${context} enemies[${i}]`).toEqual(e);
    }
  }

  if (actual.adventurers.length !== expected.adventurers.length) {
    expect(actual.adventurers, `${context} adventurers`).toEqual(expected.adventurers);
  }
  for (let i = 0; i < expected.adventurers.length; i++) {
    const a = actual.adventurers[i]!;
    const e = expected.adventurers[i]!;
    if (
      a.id !== e.id ||
      a.job !== e.job ||
      a.squad !== e.squad ||
      a.stage !== e.stage ||
      a.pos.x !== e.pos.x ||
      a.pos.y !== e.pos.y ||
      a.hp !== e.hp ||
      a.max_hp !== e.max_hp ||
      a.attack !== e.attack ||
      a.range !== e.range ||
      a.interval !== e.interval ||
      a.downed !== e.downed ||
      a.revive_at !== e.revive_at
    ) {
      expect(a, `${context} adventurers[${i}]`).toEqual(e);
    }
  }

  if (actual.squads.length !== expected.squads.length) {
    expect(actual.squads, `${context} squads`).toEqual(expected.squads);
  }
  for (let q = 0; q < expected.squads.length; q++) {
    const a = actual.squads[q]!;
    const e = expected.squads[q]!;
    if (
      a.order !== e.order ||
      a.point.x !== e.point.x ||
      a.point.y !== e.point.y ||
      a.job !== e.job ||
      a.members !== e.members ||
      a.deployed !== e.deployed ||
      a.downed !== e.downed ||
      a.upgrade_cost !== e.upgrade_cost
    ) {
      expect(a, `${context} squads[${q}]`).toEqual(e);
    }
  }
}

/** In reused Views the optional squad_limit can be inserted after the other
 * fields, while fresh Views insert it after squads. JSON object key order
 * does not change the contract. Keep the original byte checks for every
 * other key and for setups without the optional limit. */
function assertSerializedViewsEqual(actual: View, expected: View): void {
  if (expected.squad_limit === undefined) {
    expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
    return;
  }
  const { squad_limit: actualLimit, ...actualRest } = actual;
  const { squad_limit: expectedLimit, ...expectedRest } = expected;
  expect(actualLimit).toBe(expectedLimit);
  expect(JSON.stringify(actualRest)).toBe(JSON.stringify(expectedRest));
}

describe("ViewBuffer / Sim.viewInto parity (#30)", () => {
  const runsData = JSON.parse(
    readFileSync(resolve(CONFORMANCE_DIR, "core-runs.json"), "utf-8"),
  ) as CoreConformanceFile;

  it("matches fresh view() at every tick of every recorded conformance log", () => {
    expect(runsData.cases.length).toBeGreaterThanOrEqual(60);

    // Reuse one ViewBuffer across all runs to also verify clean state reset between runs.
    const buf = createViewBuffer();
    const rootViewRef = buf.view;
    const nestsRef = buf.view.nests;
    const markersRef = buf.view.markers;
    const enemiesRef = buf.view.enemies;
    const advsRef = buf.view.adventurers;
    const squadsRef = buf.view.squads;

    let totalTicksChecked = 0;

    for (const c of runsData.cases) {
      const sim = newSim(c.config);
      let idx = 0;

      let checkedHikuiForecast = false;
      let checkedHikuiPresent = false;

      while (!sim.over()) {
        const fresh = sim.view();
        const reused = sim.viewInto(buf);

        if (
          reused !== rootViewRef ||
          reused.nests !== nestsRef ||
          reused.markers !== markersRef ||
          reused.enemies !== enemiesRef ||
          reused.adventurers !== advsRef ||
          reused.squads !== squadsRef
        ) {
          expect.fail(
            `ViewBuffer reference changed at ${c.name} seed=${c.seed} tick=${fresh.tick}`,
          );
        }

        assertViewsEqual(reused, fresh, `${c.name} seed=${c.seed} tick=${fresh.tick}`);

        // Also check JSON serialization identity at key checkpoints (every 600 ticks + Hikui forecast/appearance).
        const hikuiForecastTransition =
          !checkedHikuiForecast && fresh.apexes.some((x) => !x.present);
        const hikuiPresentTransition = !checkedHikuiPresent && fresh.apexes.some((x) => x.present);
        if (fresh.tick % 600 === 0 || hikuiForecastTransition || hikuiPresentTransition) {
          if (hikuiForecastTransition) checkedHikuiForecast = true;
          if (hikuiPresentTransition) checkedHikuiPresent = true;
          assertSerializedViewsEqual(reused, fresh);
        }

        totalTicksChecked++;

        const start = idx;
        while (idx < c.inputs.length && c.inputs[idx]!.tick === fresh.tick) {
          idx++;
        }
        sim.step(start === idx ? [] : c.inputs.slice(start, idx));
      }

      // Check final tick after sim.over() becomes true as well.
      const finalFresh = sim.view();
      const finalReused = sim.viewInto(buf);
      assertViewsEqual(finalReused, finalFresh, `${c.name} seed=${c.seed} final`);
      assertSerializedViewsEqual(finalReused, finalFresh);
      expect(sim.result()).toEqual(c.expected);
    }

    expect(totalTicksChecked).toBeGreaterThan(100_000);
  }, 60_000);
});
