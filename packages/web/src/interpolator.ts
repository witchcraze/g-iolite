import type { AdventurerView, EnemyView, Vec, View } from "@g-iolite/core";
import { MS_PER_TICK, type SessionEvent } from "@g-iolite/session";

/** Event kind constants matching @g-iolite/core result.ts (presentation/cut triggers only). */
export const EV_REVIVE_KIND = 10;
export const EV_ADV_HIT_KIND = 18;
export const EV_ADV_HIT_NEST_KIND = 19;
export const EV_ENEMY_HIT_KIND = 20;

/**
 * Squared distance threshold above which a single-tick position jump is treated as a teleport
 * and snapped instead of interpolated (normal 1-tick travel is <= 200 world units).
 */
export const TELEPORT_CUT_DISTANCE = 2500;
const TELEPORT_CUT_DISTANCE_SQ = TELEPORT_CUT_DISTANCE * TELEPORT_CUT_DISTANCE;

/** Short-lived combat hit line drawn by the placeholder renderer. */
export interface HitPulse {
  readonly kind: "adv_enemy" | "adv_nest" | "enemy_adv";
  readonly fromX: number;
  readonly fromY: number;
  readonly toX: number;
  readonly toY: number;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
}

const HIT_PULSE_DURATION_MS = 140;
const MAX_HIT_PULSES = 64;

export interface MutablePoint {
  x: number;
  y: number;
}

/**
 * Interpolates 10Hz simulation View snapshots to 60fps display positions by entity ID.
 * Cuts interpolation on revive, teleport, new spawns, and multi-tick catch-up jumps.
 */
export class SnapshotInterpolator {
  private readonly normalTickMs: number;
  private tickDurationMs: number;
  private prevView: View | null = null;
  private currView: View | null = null;
  private snapshotTimeMs = 0;
  private snapCurrentTick = true;

  private readonly prevAdvById = new Map<number, AdventurerView>();
  private readonly prevEnemyById = new Map<number, EnemyView>();
  private readonly currAdvById = new Map<number, AdventurerView>();
  private readonly currEnemyById = new Map<number, EnemyView>();
  private readonly currNestById = new Map<number, Vec>();
  private readonly revivedAdvIds = new Set<number>();
  private readonly hitPulses: HitPulse[] = [];

  constructor(tickDurationMs: number = MS_PER_TICK) {
    this.normalTickMs = tickDurationMs;
    this.tickDurationMs = tickDurationMs;
  }

  /** Ticks come `speed` times as often, so moves between them take as much less time (#132). */
  setSpeed(speed: number): void {
    this.tickDurationMs = this.normalTickMs / speed;
  }

  reset(): void {
    this.prevView = null;
    this.currView = null;
    this.snapshotTimeMs = 0;
    this.snapCurrentTick = true;
    this.prevAdvById.clear();
    this.prevEnemyById.clear();
    this.currAdvById.clear();
    this.currEnemyById.clear();
    this.currNestById.clear();
    this.revivedAdvIds.clear();
    this.hitPulses.length = 0;
  }

  /**
   * Pushes a new 10Hz snapshot received from the session Worker.
   * When ticksAdvanced !== 1 (initial tick or multi-tick catch-up), positions snap without sliding.
   */
  pushSnapshot(
    view: View,
    events: readonly SessionEvent[],
    nowMs: number,
    ticksAdvanced: number,
  ): void {
    this.prevView = this.currView;
    this.currView = view;
    this.snapshotTimeMs = nowMs;
    this.snapCurrentTick = this.prevView === null || ticksAdvanced !== 1;

    this.prevAdvById.clear();
    if (this.prevView !== null && !this.snapCurrentTick) {
      for (const adv of this.prevView.adventurers) {
        this.prevAdvById.set(adv.id, adv);
      }
    }

    this.prevEnemyById.clear();
    if (this.prevView !== null && !this.snapCurrentTick) {
      for (const enemy of this.prevView.enemies) {
        this.prevEnemyById.set(enemy.id, enemy);
      }
    }

    this.currAdvById.clear();
    for (const adv of view.adventurers) {
      this.currAdvById.set(adv.id, adv);
    }

    this.currEnemyById.clear();
    for (const enemy of view.enemies) {
      this.currEnemyById.set(enemy.id, enemy);
    }

    this.currNestById.clear();
    for (const nest of view.nests) {
      this.currNestById.set(nest.id, nest.pos);
    }

    this.revivedAdvIds.clear();
    for (const ev of events) {
      if (ev.kind === EV_REVIVE_KIND) {
        this.revivedAdvIds.add(ev.v1);
      }
    }

    // Record combat hit pulses only for live single-tick updates (skip catch-up bursts).
    if (ticksAdvanced <= 1 && events.length > 0) {
      this.recordHitPulses(events, nowMs);
    }
  }

  getCurrentView(): View | null {
    return this.currView;
  }

  /** Returns the normalized interpolation factor [0, 1] for the given frame timestamp. */
  alphaAt(nowMs: number): number {
    if (this.snapCurrentTick || this.prevView === null || this.tickDurationMs <= 0) {
      return 1;
    }
    const raw = (nowMs - this.snapshotTimeMs) / this.tickDurationMs;
    if (raw <= 0) {
      return 0;
    }
    if (raw >= 1) {
      return 1;
    }
    return raw;
  }

  /** Computes the interpolated world position of an adventurer into `out`. */
  adventurerPosition(adv: AdventurerView, alpha: number, out: MutablePoint): void {
    if (this.snapCurrentTick || alpha >= 1 || this.revivedAdvIds.has(adv.id)) {
      out.x = adv.pos.x;
      out.y = adv.pos.y;
      return;
    }
    const prev = this.prevAdvById.get(adv.id);
    if (prev === undefined || (prev.downed && !adv.downed)) {
      out.x = adv.pos.x;
      out.y = adv.pos.y;
      return;
    }
    const dx = adv.pos.x - prev.pos.x;
    const dy = adv.pos.y - prev.pos.y;
    if (dx * dx + dy * dy > TELEPORT_CUT_DISTANCE_SQ) {
      out.x = adv.pos.x;
      out.y = adv.pos.y;
      return;
    }
    out.x = prev.pos.x + dx * alpha;
    out.y = prev.pos.y + dy * alpha;
  }

  /** Computes the interpolated world position of an enemy into `out`. */
  enemyPosition(enemy: EnemyView, alpha: number, out: MutablePoint): void {
    if (this.snapCurrentTick || alpha >= 1) {
      out.x = enemy.pos.x;
      out.y = enemy.pos.y;
      return;
    }
    const prev = this.prevEnemyById.get(enemy.id);
    if (prev === undefined) {
      out.x = enemy.pos.x;
      out.y = enemy.pos.y;
      return;
    }
    const dx = enemy.pos.x - prev.pos.x;
    const dy = enemy.pos.y - prev.pos.y;
    if (dx * dx + dy * dy > TELEPORT_CUT_DISTANCE_SQ) {
      out.x = enemy.pos.x;
      out.y = enemy.pos.y;
      return;
    }
    out.x = prev.pos.x + dx * alpha;
    out.y = prev.pos.y + dy * alpha;
  }

  /** Prunes expired hit pulses and returns the currently active list. */
  activeHitPulses(nowMs: number): readonly HitPulse[] {
    let writeIdx = 0;
    for (let i = 0; i < this.hitPulses.length; i++) {
      const p = this.hitPulses[i]!;
      if (p.expiresAtMs > nowMs) {
        this.hitPulses[writeIdx] = p;
        writeIdx++;
      }
    }
    this.hitPulses.length = writeIdx;
    return this.hitPulses;
  }

  private recordHitPulses(events: readonly SessionEvent[], nowMs: number): void {
    const expiresAtMs = nowMs + HIT_PULSE_DURATION_MS;
    for (const ev of events) {
      if (this.hitPulses.length >= MAX_HIT_PULSES) {
        break;
      }
      if (ev.kind === EV_ADV_HIT_KIND) {
        const adv = this.currAdvById.get(ev.v1);
        const enemy = this.currEnemyById.get(ev.v2);
        if (adv && enemy) {
          this.hitPulses.push({
            kind: "adv_enemy",
            fromX: adv.pos.x,
            fromY: adv.pos.y,
            toX: enemy.pos.x,
            toY: enemy.pos.y,
            createdAtMs: nowMs,
            expiresAtMs,
          });
        }
      } else if (ev.kind === EV_ADV_HIT_NEST_KIND) {
        const adv = this.currAdvById.get(ev.v1);
        const nestPos = this.currNestById.get(ev.v2);
        if (adv && nestPos) {
          this.hitPulses.push({
            kind: "adv_nest",
            fromX: adv.pos.x,
            fromY: adv.pos.y,
            toX: nestPos.x,
            toY: nestPos.y,
            createdAtMs: nowMs,
            expiresAtMs,
          });
        }
      } else if (ev.kind === EV_ENEMY_HIT_KIND) {
        const enemy = this.currEnemyById.get(ev.v1);
        const adv = this.currAdvById.get(ev.v2);
        if (enemy && adv) {
          this.hitPulses.push({
            kind: "enemy_adv",
            fromX: enemy.pos.x,
            fromY: enemy.pos.y,
            toX: adv.pos.x,
            toY: adv.pos.y,
            createdAtMs: nowMs,
            expiresAtMs,
          });
        }
      }
    }
  }
}
