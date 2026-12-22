import type { TerrainView, Vec, View } from "@g-iolite/core";
import { Ground, routeToGuild } from "@g-iolite/session";
import { Application, Container, Graphics } from "pixi.js";
import { ATTACK_MS, FALL_MS, NUMBER_MS, type Attack, type Side } from "./combat.js";
import { Crowd } from "./crowd.js";
import { NumberLayer, ShapeLayer, Shapes } from "./figures.js";
import {
  APEX_VIEW_RADIUS,
  MapCamera,
  NEST_VIEW_RADIUS,
  WORLD_HALF_SIZE,
  clampToWorld,
} from "./camera.js";
import type { MutablePoint, SnapshotInterpolator } from "./interpolator.js";
import { groundRects } from "./terrain.js";

export const NEST_RING_GUIDE_RADIUS = 4000;
export const APEX_RING_GUIDE_RADIUS = 7000;
/** The ground is drawn this far, so that no edge shows on a wide or tall screen. */
const GROUND_HALF_SIZE = WORLD_HALF_SIZE * 4;
/** How long the home view takes to widen when the first 灯喰い is announced. */
const WIDEN_MS = 1200;

const COLOR_MAP_BG = 0x111827;
const COLOR_GRID = 0x1e293b;
const COLOR_RING_GUIDE = 0x263449;
const COLOR_BLOCKED = 0x64748b;
const COLOR_SLOW = 0x3f3a24;
const COLOR_ROUTE = 0x7f3b45;
const COLOR_GUILD = 0x38bdf8;
const COLOR_GUILD_RING = 0x0ea5e9;
const COLOR_NEST_CLOSED = 0x4c1d95;
const COLOR_NEST_OPEN = 0xc084fc;
const COLOR_NEST_SMALL = 0xa855f7;
const COLOR_SPAWN_MARKER = 0xf43f5e;
const COLOR_SPAWN_SWARM = 0xfb7185;
const COLOR_MIDBOSS_FORTRESS = 0xea580c;
const COLOR_MIDBOSS_HEAVY = 0xfb923c;
const COLOR_BOSS = 0xfacc15;
const COLOR_BOSS_FORECAST = 0xfef08a;
const COLOR_HP_BG = 0x0f172a;
const COLOR_HP_FRIENDLY = 0x4ade80;
const COLOR_HP_ENEMY = 0xf87171;
const COLOR_HP_BOSS = 0xfacc15;

const SQUAD_COLORS: readonly [number, number, number, number] = [
  0x38bdf8, // Squad 1
  0x4ade80, // Squad 2
  0xc084fc, // Squad 3
  0xfbbf24, // Squad 4
];

const COLOR_ATTACK_MELEE = 0xffffff;
const COLOR_ATTACK_RANGED = 0xbbf7d0;
const COLOR_ATTACK_AREA = 0xc4b5fd;
const COLOR_ATTACK_ENEMY = 0xfca5a5;
const COLOR_FALL_FRIENDLY = 0x93c5fd;
const COLOR_FALL_ENEMY = 0xfda4af;
const COLOR_NUMBER_DEALT = 0xfef3c7;
const COLOR_NUMBER_TAKEN = 0xff8080;

/** On a stage as narrow as a phone's (styles.css) the figures leave more of the map free. */
const NARROW_FIGURES_PX = 600;
const NARROW_FIGURES = 0.75;

/** Radius of a figure on the map, and the least on the screen, which tells figures apart (#131). */
const FIGURE_SIZES: Readonly<Record<string, { readonly world: number; readonly px: number }>> = {
  adventurer: { world: 200, px: 9 },
  normal: { world: 145, px: 6.5 },
  strong: { world: 210, px: 9 },
  fortress: { world: 460, px: 13 },
  heavy: { world: 420, px: 14 },
  boss: { world: 680, px: 19 },
  nest: { world: 440, px: 12 },
};
/** The large ones always show their hp. */
const ENEMY_HP_COLORS: Readonly<Record<string, number>> = {
  fortress: COLOR_MIDBOSS_FORTRESS,
  heavy: COLOR_MIDBOSS_HEAVY,
  boss: COLOR_HP_BOSS,
};
/** The part of an attack's time in which a shot flies. */
const SHOT_FLIGHT = 0.45;
/** These stand still where the map marks them. */
const FIXED_ENEMIES: ReadonlySet<string> = new Set(["fortress", "boss"]);

/** How much of the time since `atMs` has passed, from 0 to 1. */
function progress(atMs: number, durationMs: number, nowMs: number): number {
  return Math.max(0, Math.min(1, (nowMs - atMs) / durationMs));
}

/**
 * 2D top-down placeholder renderer powered by PixiJS v8.
 * Reuses a small fixed set of Graphics layers to keep per-frame allocations near zero.
 */
export class TopDownRenderer {
  private readonly host: HTMLElement;
  private readonly app = new Application();
  private readonly world = new Container();
  private readonly staticBg = new Graphics();
  private readonly terrainLayer = new Graphics();
  private readonly routesLayer = new Graphics();
  private readonly nestsLayer = new Graphics();
  private readonly ordersLayer = new Graphics();
  private readonly apexLayer = new Graphics();
  private readonly fallenLayer = new ShapeLayer();
  private readonly enemiesLayer = new ShapeLayer();
  private readonly adventurersLayer = new ShapeLayer();
  private readonly attacksLayer = new ShapeLayer();
  private readonly hpBarsLayer = new Graphics();
  private readonly numbersLayer = new NumberLayer();
  private shapes!: Shapes;
  private readonly crowd = new Crowd();
  /** The spots of the adventurers in this frame, before they spread. */
  private readonly spots: MutablePoint[] = [];
  /** The last blow of each attacker still on show in this frame. */
  private readonly blows: Record<"adventurer" | "enemy", Map<number, Attack>> = {
    adventurer: new Map(),
    enemy: new Map(),
  };
  private readonly targetScratch: MutablePoint = { x: 0, y: 0 };
  private readonly camera = new MapCamera();
  /** When the first 灯喰い of the run was announced, by the clock of the frames. */
  private widenSinceMs: number | null = null;
  private readonly posScratch: MutablePoint = { x: 0, y: 0 };
  private terrain: TerrainView | null = null;
  /** The View and the open nests the drawn routes belong to. */
  private routesView: View | null = null;
  private routesKey: string | null = null;
  private selectedSquad = 1;
  private initialized = false;
  private destroyed = false;

  constructor(host: HTMLElement) {
    this.host = host;
  }

  async init(): Promise<void> {
    if (this.initialized || this.destroyed) {
      return;
    }
    await this.app.init({
      resizeTo: this.host,
      background: COLOR_MAP_BG,
      antialias: true,
      autoDensity: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      autoStart: false,
    });
    if (this.destroyed) {
      this.app.destroy(true, { children: true });
      return;
    }

    this.host.appendChild(this.app.canvas);
    this.shapes = new Shapes(this.app.renderer);
    this.world.addChild(
      this.staticBg,
      this.terrainLayer,
      this.routesLayer,
      this.nestsLayer,
      this.ordersLayer,
      this.apexLayer,
      this.fallenLayer,
      this.enemiesLayer,
      this.adventurersLayer,
      this.attacksLayer,
      this.hpBarsLayer,
      this.numbersLayer,
    );
    this.app.stage.addChild(this.world);

    this.drawStaticMap();
    this.camera.setViewport(this.app.screen.width, this.app.screen.height);
    this.applyCamera();
    this.initialized = true;
    this.app.render();
  }

  getCanvas(): HTMLCanvasElement | null {
    return this.initialized ? this.app.canvas : null;
  }

  /** Draws a new run's terrain (prototype-spec §3.5) and drops the last run's routes. */
  setTerrain(terrain: TerrainView): void {
    if (this.destroyed) {
      return;
    }
    this.terrain = terrain;
    this.widenSinceMs = null;
    this.camera.goHome();
    this.routesView = null;
    this.routesKey = null;
    this.routesLayer.clear();
    const g = this.terrainLayer;
    g.clear();
    for (const [ground, color] of [
      [Ground.Slow, COLOR_SLOW],
      [Ground.Blocked, COLOR_BLOCKED],
    ] as const) {
      const rects = groundRects(terrain, ground);
      if (rects.length === 0) {
        continue;
      }
      for (const r of rects) {
        g.rect(r.x, r.y, r.width, r.height);
      }
      g.fill({ color });
    }
  }

  setSelectedSquad(squad: number): void {
    this.selectedSquad = squad;
  }

  /**
   * Converts client coordinates (e.g. PointerEvent.clientX/Y) into the integer world
   * coordinates of the place shown there, or the nearest one on the map.
   */
  screenToWorld(clientX: number, clientY: number): Vec | null {
    if (!this.initialized || this.destroyed) {
      return null;
    }
    const rect = this.app.canvas.getBoundingClientRect();
    const { x, y } = this.camera.screenToWorld(clientX - rect.left, clientY - rect.top);
    return { x: Math.round(clampToWorld(x)), y: Math.round(clampToWorld(y)) };
  }

  /** Moves the map by a distance on the screen. */
  panBy(dx: number, dy: number): void {
    this.camera.panBy(dx, dy);
  }

  /** Zooms the map around a point in client coordinates. */
  zoomAt(clientX: number, clientY: number, factor: number): void {
    if (!this.initialized || this.destroyed) {
      return;
    }
    const rect = this.app.canvas.getBoundingClientRect();
    this.camera.zoomAt(clientX - rect.left, clientY - rect.top, factor);
  }

  /** Goes back to the view the game chooses by itself. */
  goHome(): void {
    this.camera.goHome();
  }

  /** Whether the view is the one the game chooses by itself. */
  isHome(): boolean {
    return this.camera.isHome();
  }

  /** Fits the map to its host, whose bottom `coveredBottom` pixels a panel covers. */
  resize(coveredBottom: number): void {
    if (!this.initialized || this.destroyed) {
      return;
    }
    this.app.resize();
    this.camera.setViewport(this.app.screen.width, this.app.screen.height, coveredBottom);
    this.applyCamera();
    this.app.render();
  }

  render(interpolator: SnapshotInterpolator, nowMs: number): void {
    if (!this.initialized || this.destroyed) {
      return;
    }
    const view = interpolator.getCurrentView();
    if (view === null) {
      this.app.render();
      return;
    }

    this.camera.setHome(view.guild, this.homeRadius(view, nowMs));
    this.applyCamera();

    const alpha = interpolator.alphaAt(nowMs);
    const pulse = 0.5 + 0.5 * Math.sin(nowMs / 180);
    this.drawRoutes(view);
    this.drawNestsGuildAndForecasts(view, pulse);
    this.drawSquadOrders(view);
    this.drawFigures(view, interpolator, alpha, pulse, nowMs);
    this.app.render();
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    if (this.initialized) {
      this.app.destroy(true, { children: true });
      this.initialized = false;
    }
  }

  /** The 闇だまり fill the view until the run announces a 灯喰い, which stands farther out. */
  private homeRadius(view: View, nowMs: number): number {
    if (this.widenSinceMs === null) {
      if (view.apexes.length === 0) {
        return NEST_VIEW_RADIUS;
      }
      this.widenSinceMs = nowMs;
    }
    const t = Math.max(0, Math.min(1, (nowMs - this.widenSinceMs) / WIDEN_MS));
    const eased = t * t * (3 - 2 * t);
    return NEST_VIEW_RADIUS + (APEX_VIEW_RADIUS - NEST_VIEW_RADIUS) * eased;
  }

  private applyCamera(): void {
    this.world.scale.set(this.camera.scale);
    this.world.position.set(this.camera.x, this.camera.y);
  }

  private drawStaticMap(): void {
    const g = this.staticBg;
    g.clear();

    // Subtle grid lines every 3000 world units
    for (let pos = -GROUND_HALF_SIZE; pos <= GROUND_HALF_SIZE; pos += 3000) {
      g.moveTo(pos, -GROUND_HALF_SIZE).lineTo(pos, GROUND_HALF_SIZE);
      g.moveTo(-GROUND_HALF_SIZE, pos).lineTo(GROUND_HALF_SIZE, pos);
    }
    g.stroke({ color: COLOR_GRID, width: 24, alpha: 0.7 });
  }

  /**
   * The route enemies walk to the guild from each open nest (§3.5). Announced nests
   * show only their place, and detours stay hidden (§5.1.7).
   */
  private drawRoutes(view: View): void {
    if (this.terrain === null || view === this.routesView) {
      return;
    }
    this.routesView = view;
    const open = view.nests.filter((nest) => nest.open);
    const key = open.map((nest) => nest.id).join(",");
    if (key === this.routesKey) {
      return;
    }
    this.routesKey = key;
    const g = this.routesLayer;
    g.clear();
    if (open.length === 0) {
      return;
    }
    for (const nest of open) {
      const route = routeToGuild(this.terrain, view.guild, nest.pos);
      g.moveTo(route[0]!.x, route[0]!.y);
      for (let i = 1; i < route.length; i++) {
        g.lineTo(route[i]!.x, route[i]!.y);
      }
    }
    g.stroke({ color: COLOR_ROUTE, width: 60, cap: "round", join: "round" });
  }

  private drawNestsGuildAndForecasts(view: View, pulse: number): void {
    const g = this.nestsLayer;
    g.clear();

    // 出張所（ギルド）と既定距離の目安リング（闇だまり 4000・灯喰い 7000）
    const gx = view.guild.x;
    const gy = view.guild.y;
    g.circle(gx, gy, NEST_RING_GUIDE_RADIUS).stroke({
      color: COLOR_RING_GUIDE,
      width: 28,
      alpha: 0.55,
    });
    g.circle(gx, gy, APEX_RING_GUIDE_RADIUS).stroke({
      color: COLOR_RING_GUIDE,
      width: 24,
      alpha: 0.35,
    });
    const guildRadius = 520;
    g.circle(gx, gy, guildRadius * 1.45).stroke({
      color: COLOR_GUILD_RING,
      width: 40,
      alpha: 0.45,
    });
    g.rect(gx - guildRadius, gy - guildRadius, guildRadius * 2, guildRadius * 2)
      .fill({ color: COLOR_GUILD, alpha: 0.9 })
      .stroke({ color: 0xe0f2fe, width: 45 });

    // 闇だまり（巣）と出現予告
    for (const nest of view.nests) {
      const nx = nest.pos.x;
      const ny = nest.pos.y;
      const radius = nest.small ? 300 : 440;
      if (!nest.open) {
        g.circle(nx, ny, radius)
          .fill({ color: COLOR_NEST_CLOSED, alpha: 0.35 + pulse * 0.2 })
          .stroke({ color: COLOR_NEST_OPEN, width: 38, alpha: 0.55 + pulse * 0.35 });
        g.circle(nx, ny, radius + 160 + pulse * 220).stroke({
          color: 0xe9d5ff,
          width: 32,
          alpha: 0.75 - pulse * 0.45,
        });
      } else {
        const fillColor = nest.small ? COLOR_NEST_SMALL : COLOR_NEST_OPEN;
        g.circle(nx, ny, radius)
          .fill({ color: fillColor, alpha: 0.85 })
          .stroke({ color: 0xf5d0fe, width: 38, alpha: 0.9 });
      }
    }

    // 敵の出現予告マーカー（§5.1.7）
    for (const marker of view.markers) {
      if (marker.tick < view.tick) {
        continue;
      }
      const mx = marker.pos.x;
      const my = marker.pos.y;
      const baseR = marker.swarm ? 620 : 480;
      const color = marker.swarm ? COLOR_SPAWN_SWARM : COLOR_SPAWN_MARKER;
      g.circle(mx, my, baseR + pulse * 180).stroke({
        color,
        width: marker.swarm ? 48 : 34,
        alpha: 0.5 + pulse * 0.4,
      });
      if (marker.swarm) {
        const tri = 260;
        g.poly([mx, my - tri, mx + tri, my + tri, mx - tri, my + tri], true).stroke({
          color: 0xffe4e6,
          width: 34,
          alpha: 0.85,
        });
      }
    }
  }

  private drawSquadOrders(view: View): void {
    const g = this.ordersLayer;
    g.clear();

    for (let i = 0; i < view.squads.length; i++) {
      const squad = view.squads[i]!;
      const squadNum = i + 1;
      const isSelected = squadNum === this.selectedSquad;
      if (squad.members === 0 && !isSelected) {
        continue;
      }
      const color = SQUAD_COLORS[i] ?? COLOR_GUILD;
      const px = squad.point.x;
      const py = squad.point.y;
      const alpha = isSelected ? 0.9 : 0.45;
      const radius = isSelected ? 340 : 250;

      // Guide line from guild to destination for clarity when away from guild
      const dx = px - view.guild.x;
      const dy = py - view.guild.y;
      if (dx * dx + dy * dy > 10000) {
        g.moveTo(view.guild.x, view.guild.y)
          .lineTo(px, py)
          .stroke({ color, width: isSelected ? 28 : 18, alpha: isSelected ? 0.35 : 0.16 });
      }

      // Target marker: solid ring for 戦闘あり (move), double diamond for 戦闘なし (run)
      if (squad.order === "run") {
        g.poly([px, py - radius, px + radius, py, px, py + radius, px - radius, py], true).stroke({
          color,
          width: isSelected ? 44 : 30,
          alpha,
        });
        g.circle(px, py, radius * 0.45).stroke({
          color: 0xffffff,
          width: 24,
          alpha: alpha * 0.85,
        });
      } else {
        g.circle(px, py, radius).stroke({
          color,
          width: isSelected ? 44 : 30,
          alpha,
        });
        const cross = radius * 0.55;
        g.moveTo(px - cross, py)
          .lineTo(px + cross, py)
          .moveTo(px, py - cross)
          .lineTo(px, py + cross)
          .stroke({ color, width: 26, alpha });
      }
    }
  }

  private drawFigures(
    view: View,
    interpolator: SnapshotInterpolator,
    alpha: number,
    pulse: number,
    nowMs: number,
  ): void {
    const { combat } = interpolator;
    combat.prune(nowMs);
    this.crowd.update(view);
    this.spots.length = view.adventurers.length;
    for (let i = 0; i < view.adventurers.length; i++) {
      const spot = (this.spots[i] ??= { x: 0, y: 0 });
      interpolator.adventurerPosition(view.adventurers[i]!, alpha, spot);
    }
    for (const side of ["adventurer", "enemy"] as const) {
      this.blows[side].clear();
    }
    for (const attack of combat.attacks) {
      this.blows[attack.side].set(attack.attacker, attack);
    }

    this.hpBarsLayer.clear();
    this.drawNestHits(view, interpolator);
    this.drawApexMarks(view, pulse);
    this.drawEnemies(view, interpolator, alpha, nowMs);
    this.drawAdventurers(view, interpolator, alpha, nowMs);
    this.drawFalls(interpolator, nowMs);
    this.drawAttacks(interpolator, alpha, nowMs);
    this.drawNumbers(interpolator, alpha, nowMs);
  }

  /** World units per pixel of the screen. */
  private pixel(): number {
    const narrow = this.app.screen.width <= NARROW_FIGURES_PX ? NARROW_FIGURES : 1;
    return narrow / this.world.scale.x;
  }

  private figureRadius(figure: string): number {
    const size = FIGURE_SIZES[figure] ?? FIGURE_SIZES["normal"]!;
    return Math.max(size.world, size.px * this.pixel());
  }

  /** Where a figure is drawn now, or was when it vanished (`last`). */
  private figurePoint(
    side: Side,
    id: number,
    last: Vec,
    interpolator: SnapshotInterpolator,
    alpha: number,
    out: MutablePoint,
  ): void {
    out.x = last.x;
    out.y = last.y;
    if (side === "adventurer") {
      const adv = interpolator.adventurerById(id);
      if (adv !== undefined) {
        interpolator.adventurerPosition(adv, alpha, out);
        this.crowd.placeAdventurer(adv, this.figureRadius("adventurer"), out);
      }
    } else if (side === "enemy") {
      const enemy = interpolator.enemyById(id);
      if (enemy !== undefined) {
        interpolator.enemyPosition(enemy, alpha, out);
      }
      if (enemy === undefined || !FIXED_ENEMIES.has(enemy.kind)) {
        this.crowd.placeEnemy(id, this.figureRadius("adventurer"), this.spots, out);
      }
    }
  }

  /** An attacker steps towards the one it strikes, and back again; a shot pushes it back a little. */
  private stepWithBlow(
    side: "adventurer" | "enemy",
    id: number,
    interpolator: SnapshotInterpolator,
    alpha: number,
    nowMs: number,
    point: MutablePoint,
  ): void {
    const attack = this.blows[side].get(id);
    if (attack === undefined) {
      return;
    }
    const target = this.targetScratch;
    this.figurePoint(attack.targetSide, attack.target, attack.to, interpolator, alpha, target);
    const dx = target.x - point.x;
    const dy = target.y - point.y;
    const distance = Math.hypot(dx, dy);
    if (distance === 0) {
      return;
    }
    const radius = this.figureRadius("adventurer");
    const swing = Math.sin(Math.PI * progress(attack.atMs, ATTACK_MS, nowMs));
    const step = swing * (attack.style === "melee" ? Math.min(distance, radius) : -radius * 0.35);
    point.x += (dx / distance) * step;
    point.y += (dy / distance) * step;
  }

  private drawNestHits(view: View, interpolator: SnapshotInterpolator): void {
    for (const nest of view.nests) {
      if (nest.open && nest.max_hp > 0 && nest.hp < nest.max_hp) {
        const ratio = nest.hp / nest.max_hp;
        const y = nest.pos.y - 580;
        this.drawHpBar(this.hpBarsLayer, nest.pos.x, y, 900, 90, ratio, COLOR_NEST_OPEN);
      }
      if (interpolator.combat.isHit("nest", nest.id)) {
        // On the marks of the 闇だまり, which `drawNestsGuildAndForecasts` has just drawn.
        this.nestsLayer
          .circle(nest.pos.x, nest.pos.y, nest.small ? 300 : 440)
          .fill({ color: 0xffffff, alpha: 0.75 });
      }
    }
  }

  /** 灯喰い（#99）：予告中はすべての型を脈打つ輪で描き、立っているボス型は輪で囲む。 */
  private drawApexMarks(view: View, pulse: number): void {
    const g = this.apexLayer;
    g.clear();
    for (const apex of view.apexes) {
      const { x, y } = apex.pos;
      if (!apex.present) {
        g.circle(x, y, 680)
          .fill({ color: COLOR_BOSS_FORECAST, alpha: 0.14 + pulse * 0.14 })
          .stroke({ color: COLOR_BOSS_FORECAST, width: 54, alpha: 0.65 + pulse * 0.35 });
        g.circle(x, y, 920 + pulse * 300).stroke({
          color: COLOR_BOSS,
          width: 42,
          alpha: 0.8 - pulse * 0.5,
        });
      } else if (apex.kind === "boss") {
        g.circle(x, y, 920).stroke({ color: COLOR_BOSS, width: 40, alpha: 0.45 });
      }
    }
  }

  private drawEnemies(
    view: View,
    interpolator: SnapshotInterpolator,
    alpha: number,
    nowMs: number,
  ): void {
    const layer = this.enemiesLayer;
    layer.begin();
    for (const enemy of view.enemies) {
      const point = this.posScratch;
      this.figurePoint("enemy", enemy.id, enemy.pos, interpolator, alpha, point);
      this.stepWithBlow("enemy", enemy.id, interpolator, alpha, nowMs, point);
      const r = this.figureRadius(enemy.kind);
      const hit = interpolator.combat.isHit("enemy", enemy.id);
      const shape = hit ? this.shapes.enemyFlash(enemy.kind) : this.shapes.enemy(enemy.kind);
      layer.show(shape, point.x, point.y, r);

      const color = ENEMY_HP_COLORS[enemy.kind];
      const large = color !== undefined;
      if (large || (enemy.kind === "strong" && enemy.hp < enemy.max_hp)) {
        this.drawHpBar(
          this.hpBarsLayer,
          point.x,
          point.y - r * 1.4,
          r * 2.2,
          r * (large ? 0.22 : 0.3),
          enemy.hp / Math.max(1, enemy.max_hp),
          color ?? COLOR_HP_ENEMY,
        );
      }
    }
    layer.end();
  }

  private drawAdventurers(
    view: View,
    interpolator: SnapshotInterpolator,
    alpha: number,
    nowMs: number,
  ): void {
    const layer = this.adventurersLayer;
    const r = this.figureRadius("adventurer");
    layer.begin();
    // The fallen lie under those who still stand.
    for (const downed of [true, false]) {
      for (const adv of view.adventurers) {
        if (adv.downed !== downed) {
          continue;
        }
        const point = this.posScratch;
        this.figurePoint("adventurer", adv.id, adv.pos, interpolator, alpha, point);
        if (downed) {
          layer.show(this.shapes.downed, point.x, point.y, r * 0.9).alpha = 0.75;
          continue;
        }
        this.stepWithBlow("adventurer", adv.id, interpolator, alpha, nowMs, point);
        if (adv.squad === this.selectedSquad) {
          const ring = layer.show(this.shapes.ring, point.x, point.y, r * 1.35);
          ring.tint = SQUAD_COLORS[adv.squad - 1] ?? COLOR_GUILD;
        }
        const hit = interpolator.combat.isHit("adventurer", adv.id);
        const figure = layer.show(this.shapes.adventurer(adv.job), point.x, point.y, r);
        if (hit) {
          figure.tint = COLOR_ATTACK_ENEMY;
          layer.show(this.shapes.disc, point.x, point.y, r).alpha = 0.6;
        }
        if (adv.max_hp > 0 && adv.hp < adv.max_hp) {
          const ratio = adv.hp / adv.max_hp;
          const y = point.y - r * 1.55;
          this.drawHpBar(this.hpBarsLayer, point.x, y, r * 2.1, r * 0.3, ratio, COLOR_HP_FRIENDLY);
        }
      }
    }
    layer.end();
  }

  /** The fallen flash, then sink and fade while a ring spreads from them. */
  private drawFalls(interpolator: SnapshotInterpolator, nowMs: number): void {
    const layer = this.fallenLayer;
    layer.begin();
    for (const fall of interpolator.combat.falls) {
      const t = progress(fall.atMs, FALL_MS, nowMs);
      const point = this.posScratch;
      const friendly = fall.side === "adventurer";
      const r = this.figureRadius(fall.side === "enemy" ? fall.figure : fall.side);
      if (friendly || (fall.side === "enemy" && !FIXED_ENEMIES.has(fall.figure))) {
        this.figurePoint(fall.side, fall.id, fall.pos, interpolator, 1, point);
      } else {
        point.x = fall.pos.x;
        point.y = fall.pos.y;
      }
      const ring = layer.show(this.shapes.ring, point.x, point.y, r * (1 + 1.5 * t));
      ring.tint = friendly ? COLOR_FALL_FRIENDLY : COLOR_FALL_ENEMY;
      ring.alpha = 1 - t;
      if (fall.side === "enemy") {
        const flash = t < 0.2;
        const shape = flash ? this.shapes.enemyFlash(fall.figure) : this.shapes.enemy(fall.figure);
        const body = layer.show(shape, point.x, point.y + r * 0.6 * t, r * (1 - 0.5 * t));
        body.rotation = t * 1.6;
        body.alpha = 1 - t;
      }
    }
    layer.end();
  }

  private drawAttacks(interpolator: SnapshotInterpolator, alpha: number, nowMs: number): void {
    const layer = this.attacksLayer;
    const r = this.figureRadius("adventurer");
    layer.begin();
    for (const attack of interpolator.combat.attacks) {
      const t = progress(attack.atMs, ATTACK_MS, nowMs);
      const from = this.posScratch;
      const to = this.targetScratch;
      const { side, attacker, targetSide, target } = attack;
      this.figurePoint(side, attacker, attack.from, interpolator, alpha, from);
      this.figurePoint(targetSide, target, attack.to, interpolator, alpha, to);
      const angle = Math.atan2(to.y - from.y, to.x - from.x);

      if (attack.style === "melee") {
        const slash = layer.show(this.shapes.slash, to.x, to.y, r * (0.9 + 0.5 * t));
        slash.rotation = angle + (t - 0.5) * 1.8;
        slash.tint = side === "enemy" ? COLOR_ATTACK_ENEMY : COLOR_ATTACK_MELEE;
        slash.alpha = 1 - t * t;
        continue;
      }
      // A shot flies in the first part of the time, and lands for the rest.
      const flight = Math.min(1, t / SHOT_FLIGHT);
      const x = from.x + (to.x - from.x) * flight;
      const y = from.y + (to.y - from.y) * flight;
      const landed = Math.max(0, (t - SHOT_FLIGHT) / (1 - SHOT_FLIGHT));
      if (attack.style === "ranged") {
        const arrow = layer.show(this.shapes.arrow, x, y, r);
        arrow.rotation = angle;
        arrow.tint = COLOR_ATTACK_RANGED;
        arrow.alpha = 1 - landed;
      } else if (landed === 0) {
        layer.show(this.shapes.disc, x, y, r * 0.5).tint = COLOR_ATTACK_AREA;
      } else {
        const size = r * (0.6 + 1.9 * Math.sqrt(landed));
        const blast = layer.show(this.shapes.disc, to.x, to.y, size);
        blast.tint = COLOR_ATTACK_AREA;
        blast.alpha = 0.45 * (1 - landed);
        const edge = layer.show(this.shapes.ring, to.x, to.y, size);
        edge.tint = COLOR_ATTACK_AREA;
        edge.alpha = 1 - landed;
      }
    }
    layer.end();
  }

  /** Damage dealt is light and damage taken red; both rise and fade. */
  private drawNumbers(interpolator: SnapshotInterpolator, alpha: number, nowMs: number): void {
    const layer = this.numbersLayer;
    const r = this.figureRadius("adventurer");
    layer.begin();
    for (const number of interpolator.combat.numbers) {
      const t = progress(number.atMs, NUMBER_MS, nowMs);
      const point = this.posScratch;
      this.figurePoint(number.side, number.id, number.pos, interpolator, alpha, point);
      const taken = number.side === "adventurer";
      const text = layer.show(number.amount, point.x, point.y - r * (1.6 + 1.6 * t), r * 1.45);
      text.tint = taken ? COLOR_NUMBER_TAKEN : COLOR_NUMBER_DEALT;
      text.alpha = Math.min(1, 2 - 2 * t);
    }
    layer.end();
  }

  private drawHpBar(
    g: Graphics,
    cx: number,
    cy: number,
    width: number,
    height: number,
    ratio: number,
    fillColor: number,
  ): void {
    const clamped = Math.max(0, Math.min(1, ratio));
    const left = cx - width / 2;
    g.rect(left, cy, width, height).fill({ color: COLOR_HP_BG, alpha: 0.85 });
    if (clamped > 0) {
      g.rect(left, cy, width * clamped, height).fill({ color: fillColor, alpha: 0.95 });
    }
  }
}
