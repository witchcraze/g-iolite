import type { TerrainView, Vec, View } from "@g-iolite/core";
import { Ground, routeToGuild } from "@g-iolite/session";
import { Application, Container, Graphics } from "pixi.js";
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
const COLOR_ENEMY_NORMAL = 0xf87171;
const COLOR_ENEMY_STRONG = 0xef4444;
const COLOR_MIDBOSS_FORTRESS = 0xea580c;
const COLOR_MIDBOSS_HEAVY = 0xfb923c;
const COLOR_BOSS = 0xfacc15;
const COLOR_BOSS_FORECAST = 0xfef08a;
const COLOR_HP_BG = 0x0f172a;
const COLOR_HP_FRIENDLY = 0x4ade80;
const COLOR_HP_ENEMY = 0xf87171;
const COLOR_HP_BOSS = 0xfacc15;

const JOB_COLORS: Readonly<Record<string, number>> = {
  warrior: 0x60a5fa,
  archer: 0x4ade80,
  mage: 0x818cf8,
  priest: 0xfde047,
};
const COLOR_ADV_FALLBACK = 0xe2e8f0;

const SQUAD_COLORS: readonly [number, number, number, number] = [
  0x38bdf8, // Squad 1
  0x4ade80, // Squad 2
  0xc084fc, // Squad 3
  0xfbbf24, // Squad 4
];

const COLOR_HIT_ADV_ENEMY = 0x7dd3fc;
const COLOR_HIT_ADV_NEST = 0xd8b4fe;
const COLOR_HIT_ENEMY_ADV = 0xfca5a5;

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
  private readonly effectsLayer = new Graphics();
  private readonly entitiesLayer = new Graphics();
  private readonly hpBarsLayer = new Graphics();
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
    this.world.addChild(
      this.staticBg,
      this.terrainLayer,
      this.routesLayer,
      this.nestsLayer,
      this.ordersLayer,
      this.effectsLayer,
      this.entitiesLayer,
      this.hpBarsLayer,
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
    this.drawEffects(interpolator, nowMs);
    this.drawEntitiesAndHpBars(view, interpolator, alpha, pulse);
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

  private drawEffects(interpolator: SnapshotInterpolator, nowMs: number): void {
    const g = this.effectsLayer;
    g.clear();
    const pulses = interpolator.activeHitPulses(nowMs);
    for (const p of pulses) {
      const remaining = Math.max(0, (p.expiresAtMs - nowMs) / (p.expiresAtMs - p.createdAtMs));
      const color =
        p.kind === "adv_enemy"
          ? COLOR_HIT_ADV_ENEMY
          : p.kind === "adv_nest"
            ? COLOR_HIT_ADV_NEST
            : COLOR_HIT_ENEMY_ADV;
      g.moveTo(p.fromX, p.fromY)
        .lineTo(p.toX, p.toY)
        .stroke({ color, width: 32, alpha: remaining * 0.75 });
    }
  }

  private drawEntitiesAndHpBars(
    view: View,
    interpolator: SnapshotInterpolator,
    alpha: number,
    pulse: number,
  ): void {
    const g = this.entitiesLayer;
    const hp = this.hpBarsLayer;
    g.clear();
    hp.clear();

    // Damaged open nest HP bars
    for (const nest of view.nests) {
      if (nest.open && nest.max_hp > 0 && nest.hp < nest.max_hp) {
        this.drawHpBar(
          hp,
          nest.pos.x,
          nest.pos.y - 580,
          900,
          90,
          nest.hp / nest.max_hp,
          COLOR_NEST_OPEN,
        );
      }
    }

    // 敵 & 灯喰い（下の段＝中ボス: fortress / heavy）
    for (const enemy of view.enemies) {
      interpolator.enemyPosition(enemy, alpha, this.posScratch);
      const x = this.posScratch.x;
      const y = this.posScratch.y;

      if (enemy.kind === "fortress") {
        // 守りの固い巣（灯喰いの下の段）
        const r = 460;
        g.rect(x - r, y - r, r * 2, r * 2)
          .fill({ color: COLOR_MIDBOSS_FORTRESS, alpha: 0.95 })
          .stroke({ color: 0xffedd5, width: 45 });
        this.drawHpBar(
          hp,
          x,
          y - 620,
          1000,
          100,
          enemy.hp / Math.max(1, enemy.max_hp),
          COLOR_MIDBOSS_FORTRESS,
        );
      } else if (enemy.kind === "heavy") {
        // 重装の種族（灯喰いの下の段）
        const r = 420;
        g.poly([x, y - r, x + r, y, x, y + r, x - r, y], true)
          .fill({ color: COLOR_MIDBOSS_HEAVY, alpha: 0.95 })
          .stroke({ color: 0xffedd5, width: 45 });
        this.drawHpBar(
          hp,
          x,
          y - 580,
          960,
          100,
          enemy.hp / Math.max(1, enemy.max_hp),
          COLOR_MIDBOSS_HEAVY,
        );
      } else if (enemy.kind === "strong") {
        g.circle(x, y, 210)
          .fill({ color: COLOR_ENEMY_STRONG, alpha: 0.95 })
          .stroke({ color: 0xfecaca, width: 28 });
        if (enemy.max_hp > 0 && enemy.hp < enemy.max_hp) {
          this.drawHpBar(hp, x, y - 320, 420, 55, enemy.hp / enemy.max_hp, COLOR_HP_ENEMY);
        }
      } else {
        g.circle(x, y, 145).fill({ color: COLOR_ENEMY_NORMAL, alpha: 0.9 });
      }
    }

    // 灯喰い（#99）：予告中はすべての型を脈打つ輪で、立っているボス型は大きな菱形で描く。
    // 守りの固い巣と重装の型は上の敵のループで描いている。
    for (const apex of view.apexes) {
      const bx = apex.pos.x;
      const by = apex.pos.y;
      if (!apex.present) {
        g.circle(bx, by, 680)
          .fill({ color: COLOR_BOSS_FORECAST, alpha: 0.14 + pulse * 0.14 })
          .stroke({ color: COLOR_BOSS_FORECAST, width: 54, alpha: 0.65 + pulse * 0.35 });
        g.circle(bx, by, 920 + pulse * 300).stroke({
          color: COLOR_BOSS,
          width: 42,
          alpha: 0.8 - pulse * 0.5,
        });
        continue;
      }
      if (apex.kind !== "boss") {
        continue;
      }
      const r = 680;
      g.poly([bx, by - r, bx + r, by, bx, by + r, bx - r, by], true)
        .fill({ color: COLOR_BOSS, alpha: 0.95 })
        .stroke({ color: 0xfef9c3, width: 65 });
      g.circle(bx, by, 920).stroke({ color: COLOR_BOSS, width: 40, alpha: 0.45 });
      this.drawHpBar(
        hp,
        bx,
        by - 920,
        1600,
        130,
        apex.hp / Math.max(1, apex.max_hp),
        COLOR_HP_BOSS,
      );
    }

    // 冒険者
    for (const adv of view.adventurers) {
      interpolator.adventurerPosition(adv, alpha, this.posScratch);
      const x = this.posScratch.x;
      const y = this.posScratch.y;
      const color = JOB_COLORS[adv.job] ?? COLOR_ADV_FALLBACK;

      if (adv.squad === this.selectedSquad && !adv.downed) {
        const sqColor = SQUAD_COLORS[adv.squad - 1] ?? COLOR_GUILD;
        g.circle(x, y, 275).stroke({ color: sqColor, width: 28, alpha: 0.85 });
      }

      if (adv.downed) {
        g.circle(x, y, 175).stroke({ color, width: 32, alpha: 0.4 });
      } else {
        g.circle(x, y, 200)
          .fill({ color, alpha: 0.96 })
          .stroke({ color: 0xffffff, width: 30, alpha: 0.9 });
        if (adv.max_hp > 0 && adv.hp < adv.max_hp) {
          this.drawHpBar(hp, x, y - 310, 420, 55, adv.hp / adv.max_hp, COLOR_HP_FRIENDLY);
        }
      }
    }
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
