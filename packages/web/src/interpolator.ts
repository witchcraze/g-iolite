import type { AdventurerView, EnemyView, Vec, View } from "@g-iolite/core";
import { EV_NEST_RETIRE, MS_PER_TICK, type SessionEvent } from "@g-iolite/session";
import { CombatEffects, EV_NEST_DESTROY_KIND, type CombatScene } from "./combat.js";

/** Event kind constant matching @g-iolite/core result.ts (cut trigger only). */
export const EV_REVIVE_KIND = 10;

/**
 * Squared distance threshold above which a single-tick position jump is treated as a teleport
 * and snapped instead of interpolated (normal 1-tick travel is <= 200 world units).
 */
export const TELEPORT_CUT_DISTANCE = 2500;
const TELEPORT_CUT_DISTANCE_SQ = TELEPORT_CUT_DISTANCE * TELEPORT_CUT_DISTANCE;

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
  private visible = true;
  private frontRenewalTrial = false;

  private readonly prevAdvById = new Map<number, AdventurerView>();
  private readonly prevEnemyById = new Map<number, EnemyView>();
  private readonly currAdvById = new Map<number, AdventurerView>();
  private readonly currEnemyById = new Map<number, EnemyView>();
  /** Also those that the last tick destroyed. */
  private readonly nestById = new Map<number, Vec>();
  /** Positions of destroyed nests, kept across snapshots while drawing may be paused (#303). */
  private readonly lostNests: Vec[] = [];
  get streetlights(): readonly Vec[] {
    return this.lostNests;
  }

  private readonly revivedAdvIds = new Set<number>();
  /** What the map shows of the fighting (#131). */
  readonly combat = new CombatEffects();
  private readonly scene: CombatScene = {
    adventurer: (id) => this.currAdvById.get(id),
    enemy: (id) => this.currEnemyById.get(id) ?? this.prevEnemyById.get(id),
    nest: (id) => this.nestById.get(id),
    enemyHpBefore: (id) => this.prevEnemyById.get(id)?.hp,
    guildBefore: () => this.prevView?.guild_durability,
  };

  constructor(tickDurationMs: number = MS_PER_TICK) {
    this.normalTickMs = tickDurationMs;
    this.tickDurationMs = tickDurationMs;
  }

  /** Ticks come `speed` times as often, so moves between them take as much less time (#132). */
  setSpeed(speed: number): void {
    this.tickDurationMs = this.normalTickMs / speed;
  }

  /** In the explicit renewal trial, only an authoritative active-destruction
   * event identifies a conquered origin. Missing snapshots/events cannot
   * safely infer its identity from the aggregate destruction counter. */
  setFrontRenewalTrial(active: boolean): void {
    this.frontRenewalTrial = active;
  }

  /** A hidden map retains its latest View and cumulative lights, not transient combat. */
  setVisible(visible: boolean): void {
    if (visible === this.visible) return;
    this.visible = visible;
    if (!visible) {
      this.snapCurrentTick = true;
      this.combat.clear();
    }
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
    this.nestById.clear();
    this.revivedAdvIds.clear();
    this.combat.clear();
    this.lostNests.length = 0;
    this.frontRenewalTrial = false;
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
    this.snapCurrentTick = !this.visible || this.prevView === null || ticksAdvanced !== 1;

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

    if (this.prevView !== null && view.nests_destroyed > this.prevView.nests_destroyed) {
      const retired = new Set(events.filter((e) => e.kind === EV_NEST_RETIRE).map((e) => e.v1));
      const conquered = this.frontRenewalTrial
        ? new Set(events.filter((e) => e.kind === EV_NEST_DESTROY_KIND).map((e) => e.v1))
        : null;
      for (const n of this.prevView.nests) {
        if (retired.has(n.id) || (conquered !== null && !conquered.has(n.id))) continue;
        if (!view.nests.some((next) => next.id === n.id)) this.lostNests.push({ ...n.pos });
      }
    }
    this.nestById.clear();
    this.revivedAdvIds.clear();
    if (!this.visible) return;

    for (const nests of [this.prevView?.nests ?? [], view.nests]) {
      for (const nest of nests) {
        this.nestById.set(nest.id, nest.pos);
      }
    }

    for (const ev of events) {
      if (ev.kind === EV_REVIVE_KIND) {
        this.revivedAdvIds.add(ev.v1);
      }
    }

    // Show the fighting only for live single-tick updates (skip catch-up bursts).
    if (ticksAdvanced <= 1) {
      this.combat.record(view, events, this.scene, nowMs);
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

  /** The enemy in the current View, if it still stands. */
  enemyById(id: number): EnemyView | undefined {
    return this.currEnemyById.get(id);
  }

  /** The adventurer in the current View. */
  adventurerById(id: number): AdventurerView | undefined {
    return this.currAdvById.get(id);
  }
}
