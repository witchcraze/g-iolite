import {
  CommandType,
  EffectKind,
  NodeName,
  TICKS_PER_SECOND,
  defaultContent,
  jobIndex,
  within,
  type AbilityUpgradeView,
  type AdventurerView,
  type View,
} from "@g-iolite/core";
import { recruit, upgrade, type Purchase } from "./types.js";
import { RETARGET_DIST, THREAT_RADIUS } from "./reactive.js";

const CONTENT = defaultContent();
const MIN_REVIVE_TICKS = 3 * TICKS_PER_SECOND;

function power(a: AdventurerView): number {
  return Math.max(1, Math.trunc((a.attack * TICKS_PER_SECOND) / Math.max(1, a.interval)));
}

function targeted(v: View, squad: number, member: AdventurerView): boolean {
  const point = v.squads[squad - 1]!.point;
  return (
    v.nests.some(
      (n) =>
        n.open &&
        n.hp > 0 &&
        (within(n.pos, point, RETARGET_DIST) || within(n.pos, member.pos, member.range)),
    ) ||
    v.apexes.some(
      (a) =>
        a.present &&
        a.hp > 0 &&
        (within(a.pos, point, RETARGET_DIST) || within(a.pos, member.pos, member.range)),
    )
  );
}

/** A bounded observation, not a prediction of splash DPS. */
function groupTargets(v: View, a: AdventurerView, radius: number): number {
  const first = v.enemies.find((e) => within(e.pos, a.pos, a.range));
  if (first === undefined) return 0;
  let extra = 0;
  for (const e of v.enemies) {
    if (e.id !== first.id && within(e.pos, first.pos, radius) && ++extra === 3) break;
  }
  return extra;
}

/** The current heal ability competes with the native job's maximum.
 * Do not spend for a coefficient that cannot exceed that intrinsic value. */
function healMatters(v: View, a: AdventurerView, next: number, radius: number): boolean {
  const native = CONTENT.jobs[jobIndex(CONTENT, a.job)]?.effects ?? [];
  if (native.some((e) => e.kind === EffectKind.Heal && e.amount >= next)) return false;
  return v.adventurers.some(
    (ally) =>
      !ally.downed && ally.id !== a.id && ally.hp < ally.max_hp && within(ally.pos, a.pos, radius),
  );
}

/** Rank only visible, useful changes. A value is a rough priority in common
 * power/cost units; it is not a prediction of realized damage or rule growth.
 * Unknown/conditional/max-composed effects (cast rounding, aura, movement,
 * overkill) are deliberately left to later trials rather than rewarded blindly.
 */
function abilityValue(
  v: View,
  squad: number,
  offer: AbilityUpgradeView,
  members: readonly AdventurerView[],
): number {
  if (!offer.ready || !offer.effect_changes || offer.next_effects === undefined) return 0;
  const { before, after } = offer.next_effects;
  let value = 0;
  // The formation job certainly equips the offer. In mixed initial squads,
  // another job may also equip it, but do not guess from its class or identity.
  for (const a of members) {
    if (a.downed || a.job !== v.squads[squad - 1]!.job) continue;
    for (const [i, effect] of after.entries()) {
      const old = before[i]!;
      const delta = effect.amount - old.amount;
      if (delta <= 0) continue;
      switch (effect.kind) {
        case EffectKind.DamageVsTag:
          // The current trial's only tagged ability is snipe (nest/Hikui).
          if (offer.ability === "snipe" && targeted(v, squad, a)) value += power(a) * delta * 3;
          break;
        case EffectKind.Splash:
          value += power(a) * delta * groupTargets(v, a, effect.radius);
          break;
        case EffectKind.Heal:
          if (offer.ability === "heal" && healMatters(v, a, effect.amount, effect.radius))
            value += power(a) * delta * 2;
          break;
      }
    }
  }
  return value;
}

// Core picks the earliest downed member (with stable View order on ties).
// If this member will revive shortly, a later member cannot justify paying.
function needsRevive(v: View, squad: number): AdventurerView | undefined {
  let earliest: AdventurerView | undefined;
  for (const a of v.adventurers) {
    if (a.squad !== squad || !a.downed || a.revive_at === undefined) continue;
    if (earliest === undefined || a.revive_at < earliest.revive_at!) earliest = a;
  }
  return earliest !== undefined && earliest.revive_at! > v.tick + MIN_REVIVE_TICKS
    ? earliest
    : undefined;
}

/** Trial purchase selection from the exact advertised quotes. Never changes
 * the default cheapest policy, command cap, reaction, or native economy. */
export function chooseAbilityTpPurchase(
  v: View,
  squad: number,
  loot: number,
  reservePct: number,
  owned: readonly number[],
): Purchase | undefined {
  if (v.economy_rules === "none") return undefined;
  const sq = v.squads[squad - 1];
  if (sq?.ability_upgrades === undefined) return undefined;
  const members = v.adventurers.filter((a) => a.squad === squad);
  const alive = members.filter((a) => !a.downed);
  const strength = alive.reduce((sum, a) => sum + power(a), 0);
  const threat = v.enemies.reduce(
    (sum, e) => sum + (within(e.pos, v.guild, THREAT_RADIUS) ? e.hp : 0),
    0,
  );
  const guard = v.adventurers.reduce(
    (sum, a) => sum + (!a.downed && within(a.pos, v.guild, THREAT_RADIUS) ? a.attack : 0),
    0,
  );
  const danger = threat > guard * 10 || (sq.members > 0 && alive.length * 2 < sq.members);
  const next = v.next_deploy_squad;
  const deploymentReserve = next !== squad && owned.includes(next) ? v.deploy_cost : 0;
  const revivalReserve = owned.some((q) => q !== squad && needsRevive(v, q) !== undefined)
    ? v.revive_cost
    : 0;

  const best: { purchase: Purchase | undefined; value: number } = { purchase: undefined, value: 0 };
  function consider(purchase: Purchase, value: number, emergency = false): void {
    if (purchase.cost <= 0 || value <= 0) return;
    const reserve = emergency ? 0 : deploymentReserve + revivalReserve;
    if (loot * 100 < purchase.cost * reservePct || loot < purchase.cost + reserve) return;
    const rank = Math.trunc(value / purchase.cost);
    if (best.purchase === undefined || rank > best.value) {
      best.purchase = purchase;
      best.value = rank;
    }
  }
  const member = recruit(v, squad);
  if (!sq.deployed) {
    // Only the next, actually deployable seat has a positive quote.
    consider(member, 1, danger);
    return best.purchase;
  }

  // Rescue only if the member would otherwise remain down for a while.
  // Spending a TP revival on a nearly due natural revive is not useful.
  const waiting = needsRevive(v, squad);
  if (waiting !== undefined) {
    consider(
      {
        cmd: { tick: v.tick, type: CommandType.Buy, squad, node: NodeName.Revive },
        cost: v.revive_cost,
      },
      power(waiting) * (danger ? 200 : 75),
      danger,
    );
  }
  // Absolute addition of a new member versus a rough marginal improvement
  // of existing members. These weights are trial priority heuristics, not
  // balance coefficients, and must not change the actual game.
  const sample = members.find((a) => a.job === sq.job);
  consider(member, (sample === undefined ? strength : power(sample)) * (danger ? 140 : 100));
  const basic = alive.reduce(
    (sum, a) => sum + Math.trunc((power(a) * (danger ? 75 : 50)) / Math.max(1, a.stage)),
    0,
  );
  consider(upgrade(v, squad), basic);
  // An upgrade that does not help the current emergency must not drain its
  // reserve. If the squad is fully down, revival/recruitment are the options.
  if (!danger || alive.length > 0) {
    for (const offer of sq.ability_upgrades) {
      const value = abilityValue(v, squad, offer, alive);
      consider(
        {
          cmd: { tick: v.tick, type: CommandType.Buy, squad, node: offer.node },
          cost: offer.next_cost,
        },
        value,
      );
    }
  }
  return best.purchase;
}
