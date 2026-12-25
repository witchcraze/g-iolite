import {
  Condition,
  EffectKind,
  defaultContent,
  within,
  type TerrainView,
  type Vec,
  type View,
} from "@g-iolite/core";
import { THREAT_RADIUS, swarmTooLarge, travel } from "./reactive.js";
import type { GoddessBudget } from "./types.js";

export interface HealEscortTarget {
  readonly nest: number;
  readonly peer: number;
}

const heals = new Map(
  defaultContent().jobs.map((job) => [
    job.name,
    job.effects
      .filter((e) => e.kind === EffectKind.Heal && e.cond === Condition.Always)
      .sort((a, b) => b.amount - a.amount)[0],
  ]),
);
const equals = (a: Vec, b: Vec): boolean => a.x === b.x && a.y === b.y;
const LOCAL_PRESSURE_RADIUS = 300;

export function sameEscort(
  a: HealEscortTarget | undefined,
  b: HealEscortTarget | undefined,
): boolean {
  return a?.peer === b?.peer && a?.nest === b?.nest;
}

export function isHealingSquad(v: View, squad: number): boolean {
  return (
    (heals.get(v.squads[squad - 1]?.job ?? "")?.amount ?? 0) > 0 &&
    v.adventurers.some((a) => a.squad === squad && !a.downed && (heals.get(a.job)?.amount ?? 0) > 0)
  );
}

/** Only an actually ordered, deployed same-ID peer and a stable open nest.
 * Another planned point is a provisional withdrawal, never permission to
 * chase a target the peer has not actually been ordered toward. */
export function validEscort(
  v: View,
  squad: number,
  target: HealEscortTarget,
  budget: GoddessBudget | undefined,
): boolean {
  if (
    target.peer === squad ||
    !budget?.ownedSeats?.includes(target.peer) ||
    !budget.ownedSeats.includes(squad)
  )
    return false;
  const q = v.squads[target.peer - 1],
    n = v.nests.find((x) => x.id === target.nest && x.open);
  if (
    q === undefined ||
    !q.deployed ||
    q.members <= q.downed ||
    n === undefined ||
    !equals(q.point, n.pos) ||
    !v.adventurers.some((a) => a.squad === target.peer && !a.downed)
  )
    return false;
  const planned = budget.plannedPoints?.get(target.peer);
  return planned === undefined || equals(planned, q.point);
}

/** This first trial recognizes intrinsic, always-on ordinary healing only.
 * Missing HP versus one nominal cast is a heuristic, not an offer or actual
 * heal radius/ready status; the latter are not in public View. */
export function chooseHealEscort(
  v: View,
  squad: number,
  from: Vec,
  alive: number,
  terrain: TerrainView | null,
  budget: GoddessBudget | undefined,
): HealEscortTarget | undefined {
  if (!budget?.ownedSeats?.includes(squad) || v.depth_stopped || !isHealingSquad(v, squad))
    return undefined;
  let nominalHeal = Number.MAX_SAFE_INTEGER;
  const nearbyHealers: { pos: Vec; radius: number }[] = [];
  for (const a of v.adventurers)
    if (a.squad === squad && !a.downed) {
      const heal = heals.get(a.job);
      if (heal !== undefined && heal.amount > 0) {
        nominalHeal = Math.min(
          nominalHeal,
          Math.max(1, Math.trunc((a.attack * heal.amount) / 100)),
        );
        nearbyHealers.push({ pos: a.pos, radius: heal.radius });
      }
    }
  let best: HealEscortTarget | undefined,
    bestMissing = 0;
  for (const peer of budget.ownedSeats) {
    if (peer === squad || (heals.get(v.squads[peer - 1]?.job ?? "")?.amount ?? 0) > 0) continue;
    const q = v.squads[peer - 1];
    if (!q?.deployed) continue;
    const n = v.nests.find(
      (x) => x.open && equals(x.pos, q.point) && !within(x.pos, v.guild, LOCAL_PRESSURE_RADIUS),
    );
    if (
      n === undefined ||
      !validEscort(v, squad, { peer, nest: n.id }, budget) ||
      swarmTooLarge(v, n.id, alive)
    )
      continue;
    let missing = 0;
    for (const a of v.adventurers) {
      if (a.squad !== peer || a.downed || a.hp >= a.max_hp || !within(a.pos, n.pos, THREAT_RADIUS))
        continue;
      // Already in intrinsic reach: do not spend an extra hand on an escort
      // merely because a wounded peer is present. Effective radius can differ.
      if (nearbyHealers.some((h) => within(h.pos, a.pos, h.radius))) continue;
      const wound = a.max_hp - a.hp;
      const meaningful = Math.max(1, Math.min(nominalHeal, Math.trunc(a.max_hp / 4)));
      if (wound < meaningful || !v.enemies.some((e) => within(e.pos, a.pos, LOCAL_PRESSURE_RADIUS)))
        continue;
      // Avoid distant rescues: path estimate is public terrain, not a prediction.
      if (travel(v, terrain, from, a.pos) > THREAT_RADIUS) continue;
      missing += wound;
    }
    if (missing > bestMissing || (missing > 0 && missing === bestMissing && peer < best!.peer)) {
      best = { peer, nest: n.id };
      bestMissing = missing;
    }
  }
  return best;
}
