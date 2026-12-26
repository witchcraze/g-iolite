import type { TerrainView, Vec, View } from "@g-iolite/core";

export interface Lamp extends Vec {
  readonly radius: number;
}

/** Nominal light discs before the pressure of standing Hikui (prototype-spec §3.7). */
export function lightDiscs(view: View, sites: readonly Vec[], play: TerrainView["play"]): Lamp[] {
  const squads = new Map<number, { x: number; y: number; count: number }>();
  let stage = 1;
  for (const adv of view.adventurers) {
    stage = Math.max(stage, adv.stage);
    if (adv.downed) continue;
    const squad = squads.get(adv.squad) ?? { x: 0, y: 0, count: 0 };
    squad.x += adv.pos.x;
    squad.y += adv.pos.y;
    squad.count++;
    squads.set(adv.squad, squad);
  }
  const { x, y } = view.guild;
  const farthest = Math.hypot(
    Math.max(x - play.min_x, play.max_x - x),
    Math.max(y - play.min_y, play.max_y - y),
  );
  return [
    { x, y, radius: Math.min(farthest, 700 + 170 * (stage - 1)) },
    ...Array.from(squads.values(), (s) => ({ x: s.x / s.count, y: s.y / s.count, radius: 450 })),
    ...(view.territory_lamps === undefined
      ? sites.map((p) => ({ ...p, radius: 800 }))
      : view.territory_lamps
          .filter((lamp) => lamp.radius > 0)
          .map((lamp) => ({ ...lamp.pos, radius: lamp.radius }))),
  ];
}

/** A new pressure takes half a second to come in, even if another change interrupts it. */
export class LightPressure {
  private from = 1;
  private to = 1;
  private since = 0;

  sample(count: number, now: number): number {
    const at = Math.min(1, Math.max(0, (now - this.since) / 500));
    const value = this.from + (this.to - this.from) * at;
    const target = 0.85 ** count;
    if (target !== this.to) {
      this.from = value;
      this.to = target;
      this.since = now;
    }
    return value;
  }
}
