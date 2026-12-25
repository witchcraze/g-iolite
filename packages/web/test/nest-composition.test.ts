import type { EnemyKindAmounts, MarkerView, NestView, View } from "@g-iolite/core";
import { Session, resolveSetupPreset } from "@g-iolite/session";
import { describe, expect, it } from "vitest";
import {
  extractForecasts,
  nestRenewalLabel,
  nestTendency,
  nextNestWaves,
  waveWeight,
} from "../src/forecasts.js";

const seed = 101;
const trial = (): View =>
  new Session({ seed, setup: resolveSetupPreset("nest_composition_trial") }).view();

function marker(
  nest: NestView,
  tick: number,
  kinds: EnemyKindAmounts,
  weight?: number,
): MarkerView {
  return {
    nest: nest.id,
    pos: nest.pos,
    tick,
    swarm: false,
    count: kinds.normal + kinds.strong + kinds.fast + (kinds.ranged ?? 0),
    kind_counts: kinds,
    ...(weight === undefined ? {} : { weight }),
  };
}

describe("nest composition forecasts (#414)", () => {
  it("uses the nearest published tick and adds only same-nest, same-tick heads, without inferring counts from the current mixture", () => {
    const base = trial();
    const [a, b] = base.nests;
    const view: View = {
      ...base,
      tick: 100,
      markers: [
        marker(a!, 110, { normal: 99, strong: 11, fast: 1 }, 1000),
        marker(a!, 105, { normal: 1, strong: 2, fast: 0 }, 1301),
        marker(b!, 103, { normal: 0, strong: 0, fast: 1 }, 1000),
        marker(a!, 99, { normal: 100, strong: 0, fast: 0 }, 1000),
        marker(a!, 105, { normal: 3, strong: 0, fast: 1 }, 2000),
        { nest: a!.id, pos: a!.pos, tick: 104, swarm: false, count: 5 },
      ],
    };
    const original = structuredClone(view);
    const next = nextNestWaves(view);
    expect(next.get(a!.id)).toEqual({
      tick: 105,
      kinds: { normal: 4, strong: 2, fast: 1 },
      weights: [1301, 2000],
      unknownWeight: false,
    });
    expect(waveWeight(next.get(a!.id)!)).toBe("×1.301〜×2");
    expect(waveWeight(next.get(b!.id)!)).toBe("×1");
    expect(next.has(base.nests[2]!.id)).toBe(false);
    expect(view).toEqual(original);
    const current = { ...view, tick: 106 };
    expect(nextNestWaves(current).get(a!.id)?.kinds).toEqual({ normal: 99, strong: 11, fast: 1 });
    // Cancellation is represented by removal from the authoritative View,
    // not by a remembered prediction or a placeholder weight.
    expect(nextNestWaves({ ...current, markers: [] }).size).toBe(0);
  });

  it("reports unknown weights without inventing a multiplier, and labels actual markers separately from rates", () => {
    const base = trial();
    const nest = { ...base.nests[0]!, open: false, opens_at: 100 };
    const view: View = {
      ...base,
      nests: [nest],
      markers: [marker(nest, 105, { normal: 0, strong: 3, fast: 1 })],
    };
    const forecasts = extractForecasts(view);
    const planned = forecasts.find((item) => item.kind === "spawn")!;
    expect(planned.detail).toContain("4体");
    expect(planned.detail).toContain(`#${nest.id} 予定 普0 強3 速1`);
    expect(planned.detail).not.toContain("重み");
    const tendency = forecasts.find((item) => item.kind === "nest")!;
    expect(tendency.detail).toContain("群れ・傾向 普90 強0 速10%");
    expect(tendency.detail).toContain("群れ率60% 配分2");
    expect(waveWeight(nextNestWaves(view).get(nest.id)!)).toBe("不明");
  });

  it("leaves the old forecasts in their original form when the optional contract is absent", () => {
    const base = new Session({ seed, setup: resolveSetupPreset("jobs_bronze") }).view();
    const nest = { ...base.nests[0]!, open: false, opens_at: 100, pos: base.guild };
    const view: View = {
      ...base,
      nests: [nest],
      markers: [{ nest: nest.id, pos: nest.pos, tick: 101, swarm: true, count: 5 }],
    };
    const forecasts = extractForecasts(view);
    expect(forecasts.find((item) => item.kind === "nest")!.detail).toBe(
      `${forecasts.find((item) => item.kind === "nest")!.direction}・#${nest.id}`,
    );
    expect(forecasts.find((item) => item.kind === "spawn")!.detail).toBe(
      `${forecasts.find((item) => item.kind === "spawn")!.direction}・5体`,
    );
    expect(nextNestWaves(view).size).toBe(0);
  });
});

it("groups fourth-kind heads at the nearest actual tick without changing old labels (#416)", () => {
  const base = new Session({
    seed,
    setup: resolveSetupPreset("ranged_enemy_trial"),
    playMode: "debug",
  }).view();
  const nest = base.nests[0]!;
  const view: View = {
    ...base,
    tick: 100,
    markers: [
      marker(nest, 101, { normal: 1, strong: 0, fast: 0, ranged: 2 }, 1000),
      marker(nest, 101, { normal: 0, strong: 1, fast: 0, ranged: 3 }, 2000),
      marker(nest, 102, { normal: 0, strong: 0, fast: 0, ranged: 99 }, 1000),
    ],
  };
  const wave = nextNestWaves(view).get(nest.id)!;
  expect(wave.kinds).toEqual({ normal: 1, strong: 1, fast: 0, ranged: 5 });
  expect(extractForecasts(view).find((x) => x.kind === "spawn")!.detail).toContain("遠2");
  expect(nestTendency(nest)).toContain("遠0%");
});

it("distinguishes front renewal reservation cutoff from natural disappearance (#500)", () => {
  const base = trial(),
    nest = { ...base.nests[0]!, stop_reservations_at: 600 };
  expect(nestRenewalLabel(nest, 100)).toBe("更新予告・予約停止まで50.0秒");
  expect(nestRenewalLabel(nest, 600)).toBe("更新待ち・残りの予約を排出");
  expect(nestRenewalLabel(base.nests[0]!, 600)).toBe("");
  const view = { ...base, tick: 600, nests: [nest] };
  expect(extractForecasts(view).find((x) => x.kind === "renewal")).toMatchObject({
    targetTick: 600,
    remainingTicks: 0,
    title: "闇だまり更新",
    pos: nest.pos,
  });
  expect(extractForecasts({ ...view, nests: [] }).some((x) => x.kind === "renewal")).toBe(false);
});
