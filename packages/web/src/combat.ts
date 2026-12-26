import type { AdventurerView, EnemyView, Vec, View } from "@g-iolite/core";
import type { SessionEvent } from "@g-iolite/session";
import { enemyPresentation, jobPresentation } from "./contentPresentation.js";
import type { AttackStyle, JobIcon } from "./presentationRows.js";
export type { AttackStyle } from "./presentationRows.js";

/** Event kind constants matching @g-iolite/core result.ts (presentation only). */
export const EV_DOWN_KIND = 9;
export const EV_KILL_KIND = 11;
export const EV_NEST_DESTROY_KIND = 12;
export const EV_ADV_HIT_KIND = 18;
export const EV_ADV_HIT_NEST_KIND = 19;
export const EV_ENEMY_HIT_KIND = 20;
export const EV_ULTIMATE_KIND = 22;
export const EV_ULTIMATE_HIT_KIND = 23;
export const EV_ULTIMATE_HIT_NEST_KIND = 24;
export const EV_ULTIMATE_HEAL_KIND = 25;
export const EV_GUILD_HIT_KIND = 26;
export const EV_SITE_STRIKE_KIND = 29;
export const ULTIMATE_MS = 650;
export const MAX_ULTIMATE_EFFECTS = 24;

export const ATTACK_MS = 260;
export const FLASH_MS = 160;
export const FALL_MS = 600;
export const NUMBER_MS = 700;

/** How many of each effect show at once. Beyond it new ones are left out, so a crowd costs no more. */
export const MAX_ATTACKS = 48;
export const MAX_FALLS = 32;
export const MAX_NUMBERS = 24;

/** The guild has no id of its own; it goes by 0. */
export type Side = "adventurer" | "enemy" | "nest" | "guild" | "lamp";

/** One blow, from the one that strikes to the one it hits. */
export interface Attack {
  readonly side: "adventurer" | "enemy";
  readonly attacker: number;
  readonly style: AttackStyle;
  readonly targetSide: Side;
  readonly target: number;
  /** Where both stood, for one that has vanished since. */
  readonly from: Vec;
  readonly to: Vec;
  readonly atMs: number;
}

/** One that has just fallen, at the place it fell. */
export interface Fall {
  readonly side: Side;
  readonly id: number;
  /** The enemy's kind or the adventurer's job; empty for a 闇だまり. */
  readonly figure: string;
  readonly pos: Vec;
  readonly atMs: number;
}

/** All the damage one took in a tick. */
export interface DamageNumber {
  readonly side: Side;
  readonly id: number;
  readonly pos: Vec;
  readonly amount: number;
  readonly atMs: number;
}

/** One actual affected target, not a speculative caster or affected area. */
export interface UltimateEffect {
  readonly family: JobIcon;
  readonly rank: number;
  readonly side: Side;
  readonly id: number;
  readonly pos: Vec;
  readonly atMs: number;
}

export function attackStyle(job: string): AttackStyle {
  return jobPresentation(job)?.attack ?? "melee";
}

/** What `CombatEffects` looks up in the Views before and after a tick. */
export interface CombatScene {
  adventurer(id: number): AdventurerView | undefined;
  /** An enemy the tick removed is still found, as it was before the tick. */
  enemy(id: number): EnemyView | undefined;
  /** The same for a 闇だまり. */
  nest(id: number): Vec | undefined;
  /** The hp of the enemy before the tick; undefined for a new one. */
  enemyHpBefore(id: number): number | undefined;
  /** The durability of the guild before the tick; undefined at the start. */
  guildBefore(): number | undefined;
}

/**
 * The attacks, hits, and falls that the map shows for a moment (#131). They come only
 * from the events of a tick and the Views around it, and change nothing in the run.
 */
export class CombatEffects {
  readonly attacks: Attack[] = [];
  readonly ultimates: UltimateEffect[] = [];
  readonly falls: Fall[] = [];
  readonly numbers: DamageNumber[] = [];
  private readonly advHitAt = new Map<number, number>();
  private readonly enemyHitAt = new Map<number, number>();
  private readonly nestHitAt = new Map<number, number>();
  private readonly guildHitAt = new Map<number, number>();
  private readonly lampHitAt = new Map<number, number>();
  private readonly hits: Record<Side, Map<number, number>> = {
    adventurer: this.advHitAt,
    enemy: this.enemyHitAt,
    nest: this.nestHitAt,
    guild: this.guildHitAt,
    lamp: this.lampHitAt,
  };
  private readonly damage: Record<Exclude<Side, "guild" | "lamp">, Map<number, number>> = {
    adventurer: new Map(),
    enemy: new Map(),
    nest: new Map(),
  };

  clear(): void {
    this.attacks.length = 0;
    this.ultimates.length = 0;
    this.falls.length = 0;
    this.numbers.length = 0;
    this.advHitAt.clear();
    this.enemyHitAt.clear();
    this.nestHitAt.clear();
    this.guildHitAt.clear();
    this.lampHitAt.clear();
    for (const damage of Object.values(this.damage)) damage.clear();
  }

  record(view: View, events: readonly SessionEvent[], scene: CombatScene, nowMs: number): void {
    this.prune(nowMs);
    const { adventurer: toAdvs, enemy: toEnemies, nest: toNests } = this.damage;
    toAdvs.clear();
    toEnemies.clear();
    toNests.clear();

    const toLamps = new Map<number, number>();
    let guildStrike = false;
    let guildEffective = 0;
    for (const ev of events) {
      if (
        ev.kind === EV_ULTIMATE_HIT_KIND ||
        ev.kind === EV_ULTIMATE_HIT_NEST_KIND ||
        ev.kind === EV_ULTIMATE_HEAL_KIND
      ) {
        const side =
          ev.kind === EV_ULTIMATE_HIT_KIND
            ? "enemy"
            : ev.kind === EV_ULTIMATE_HIT_NEST_KIND
              ? "nest"
              : "adventurer";
        const pos =
          side === "enemy"
            ? scene.enemy(ev.v2)?.pos
            : side === "nest"
              ? scene.nest(ev.v2)
              : scene.adventurer(ev.v2)?.pos;
        const job = jobPresentation(view.squads[ev.v1 - 1]?.job ?? "");
        if (side !== "adventurer") add(this.damage[side], ev.v2, ev.v3);
        if (
          pos !== undefined &&
          job !== undefined &&
          this.ultimates.length < MAX_ULTIMATE_EFFECTS
        ) {
          this.ultimates.push({
            family: job.icon,
            rank: job.rankMarks,
            side,
            id: ev.v2,
            pos,
            atMs: nowMs,
          });
        }
      } else if (ev.kind === EV_ADV_HIT_KIND || ev.kind === EV_ADV_HIT_NEST_KIND) {
        const targetSide = ev.kind === EV_ADV_HIT_KIND ? "enemy" : "nest";
        add(this.damage[targetSide], ev.v2, ev.v3);
        const adv = scene.adventurer(ev.v1);
        const to = targetSide === "enemy" ? scene.enemy(ev.v2)?.pos : scene.nest(ev.v2);
        if (adv !== undefined && to !== undefined) {
          this.addAttack({
            side: "adventurer",
            attacker: adv.id,
            style: attackStyle(adv.job),
            targetSide,
            target: ev.v2,
            from: adv.pos,
            to,
            atMs: nowMs,
          });
        }
      } else if (ev.kind === EV_ENEMY_HIT_KIND) {
        add(toAdvs, ev.v2, ev.v3);
        const enemy = scene.enemy(ev.v1);
        const adv = scene.adventurer(ev.v2);
        if (enemy !== undefined && adv !== undefined) {
          this.addAttack({
            side: "enemy",
            attacker: enemy.id,
            style: enemyPresentation(enemy.kind).attack,
            targetSide: "adventurer",
            target: adv.id,
            from: enemy.pos,
            to: adv.pos,
            atMs: nowMs,
          });
        }
      } else if (ev.kind === EV_SITE_STRIKE_KIND) {
        const targetSide = ev.v2 === 0 ? "guild" : "lamp";
        const target =
          targetSide === "guild"
            ? view.guild
            : view.territory_lamps?.find((l) => l.id === ev.v2)?.pos;
        if (targetSide === "guild") {
          guildStrike = true;
          guildEffective += ev.v3;
        } else if (ev.v3 > 0) add(toLamps, ev.v2, ev.v3);
        const enemy = scene.enemy(ev.v1);
        if (enemy !== undefined && target !== undefined && ev.v3 > 0) {
          this.addAttack({
            side: "enemy",
            attacker: enemy.id,
            style: "ranged",
            targetSide,
            target: ev.v2,
            from: enemy.pos,
            to: target,
            atMs: nowMs,
          });
        }
      } else if (ev.kind === EV_GUILD_HIT_KIND) {
        // Contact alone does not strike or remove the enemy in the trial.
        // Use the explicit hit event, never infer an attacker from lost HP.
        guildStrike = true;
        guildEffective += ev.v3;
        const enemy = scene.enemy(ev.v1);
        if (enemy !== undefined && ev.v3 > 0) {
          this.addAttack({
            side: "enemy",
            attacker: enemy.id,
            style: enemyPresentation(enemy.kind).attack,
            targetSide: "guild",
            target: 0,
            from: enemy.pos,
            to: view.guild,
            atMs: nowMs,
          });
        }
      } else if (ev.kind === EV_KILL_KIND) {
        const enemy = scene.enemy(ev.v1);
        if (enemy !== undefined) {
          // One that only an area attack hit has no hit event of its own.
          if (!toEnemies.has(enemy.id)) {
            toEnemies.set(enemy.id, scene.enemyHpBefore(enemy.id) ?? 0);
          }
          this.addFall("enemy", enemy.id, enemy.kind, enemy.pos, nowMs);
        }
      } else if (ev.kind === EV_DOWN_KIND) {
        const adv = scene.adventurer(ev.v1);
        if (adv !== undefined) {
          this.addFall("adventurer", adv.id, adv.job, adv.pos, nowMs);
        }
      } else if (ev.kind === EV_NEST_DESTROY_KIND) {
        const pos = scene.nest(ev.v1);
        if (pos !== undefined) {
          this.addFall("nest", ev.v1, "", pos, nowMs);
        }
      }
    }

    // The rest of an area attack shows only as lost hp. Enemies never heal.
    for (const enemy of view.enemies) {
      const lost = (scene.enemyHpBefore(enemy.id) ?? enemy.hp) - enemy.hp;
      if (lost > (toEnemies.get(enemy.id) ?? 0)) {
        toEnemies.set(enemy.id, lost);
      }
    }

    for (const [id, amount] of toAdvs) {
      this.advHitAt.set(id, nowMs);
      this.addNumber("adventurer", id, scene.adventurer(id)?.pos, amount, nowMs);
    }
    for (const [id, amount] of toEnemies) {
      this.enemyHitAt.set(id, nowMs);
      this.addNumber("enemy", id, scene.enemy(id)?.pos, amount, nowMs);
    }
    for (const [id, amount] of toNests) {
      this.nestHitAt.set(id, nowMs);
      this.addNumber("nest", id, scene.nest(id), amount, nowMs);
    }
    for (const [id, amount] of toLamps) {
      this.lampHitAt.set(id, nowMs);
      this.addNumber(
        "lamp",
        id,
        view.territory_lamps?.find((l) => l.id === id)?.pos,
        amount,
        nowMs,
      );
    }
    const before = scene.guildBefore();
    // The tick's guild number includes standing Hikui pressure as before.
    // Trial strikes are explicit, and lethal overflow is not actual damage.
    // Never add the hit amount again on top of the same View's lost HP.
    const guildLost = guildStrike
      ? Math.max(guildEffective, Math.max(0, before ?? 0) - Math.max(0, view.guild_durability))
      : (before ?? 0) - view.guild_durability;
    if (guildLost > 0) {
      this.guildHitAt.set(0, nowMs);
      this.addNumber("guild", 0, view.guild, guildLost, nowMs);
    }
  }

  /** Drops the effects whose time is over. */
  prune(nowMs: number): void {
    dropBefore(this.attacks, nowMs - ATTACK_MS);
    dropBefore(this.ultimates, nowMs - ULTIMATE_MS);
    dropBefore(this.falls, nowMs - FALL_MS);
    dropBefore(this.numbers, nowMs - NUMBER_MS);
    for (const hits of [
      this.advHitAt,
      this.enemyHitAt,
      this.nestHitAt,
      this.guildHitAt,
      this.lampHitAt,
    ]) {
      for (const [id, atMs] of hits) {
        if (atMs <= nowMs - FLASH_MS) {
          hits.delete(id);
        }
      }
    }
  }

  /** Whether it was hit a moment ago; `prune` ends the moment. */
  isHit(side: Side, id: number): boolean {
    return this.hits[side].has(id);
  }

  private addAttack(attack: Attack): void {
    if (this.attacks.length < MAX_ATTACKS) {
      this.attacks.push(attack);
    }
  }

  private addFall(side: Side, id: number, figure: string, pos: Vec, atMs: number): void {
    if (this.falls.length < MAX_FALLS) {
      this.falls.push({ side, id, figure, pos, atMs });
    }
  }

  private addNumber(
    side: Side,
    id: number,
    pos: Vec | undefined,
    amount: number,
    atMs: number,
  ): void {
    if (pos !== undefined && amount > 0 && this.numbers.length < MAX_NUMBERS) {
      this.numbers.push({ side, id, pos, amount, atMs });
    }
  }
}

function add(sums: Map<number, number>, id: number, amount: number): void {
  sums.set(id, (sums.get(id) ?? 0) + amount);
}

/** Removes the entries made up to `ms`; the entries are in the order of their time. */
function dropBefore(entries: { readonly atMs: number }[], ms: number): void {
  let count = 0;
  while (count < entries.length && entries[count]!.atMs <= ms) {
    count++;
  }
  if (count > 0) {
    entries.splice(0, count);
  }
}
