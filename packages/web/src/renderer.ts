import type { EnemyView, TerrainView, Vec, View } from "@g-iolite/core";
import { Ground, routeToGuild } from "@g-iolite/session";
import { Application, Container, Graphics, Sprite, Texture } from "pixi.js";
import { ATTACK_MS, FALL_MS, NUMBER_MS, ULTIMATE_MS, type Attack, type Side } from "./combat.js";
import { enemyPresentation } from "./contentPresentation.js";
import { LightLayer } from "./lightLayer.js";
import { Crowd, type Spot } from "./crowd.js";
import { squadColor } from "./squadColors.js";
import { NumberLayer, ShapeLayer, Shapes } from "./figures.js";
import { HomeView, MapCamera, clampToWorld } from "./camera.js";
import type { MutablePoint, SnapshotInterpolator } from "./interpolator.js";
import { mapScale, type MapScale } from "./mapScale.js";
import {
  drawGuild,
  drawNest,
  drawNestProfile,
  drawNestRenewal,
  drawSpawnLight,
  houseSize,
} from "./mapArt.js";
import { NestCompositionLabels, type CompositionRect } from "./nestCompositionLabels.js";
import { darknessAt, groundPicture, type GroundColors } from "./terrain.js";

const COLOR_GRID = 0x1e293b;
/** In how many steps the grid fades. */
const GRID_LEVELS = 8;
const GROUND_COLORS: GroundColors = {
  open: 0x495042,
  slow: 0x75633c,
  blocked: 0x617566,
  mountain: 0x887f89,
  // Also around the map.
  dark: 0x05070d,
};
const COLOR_ROUTE = 0x7f3b45;
const COLOR_NEST_OPEN = 0xc084fc;
const COLOR_BOSS = 0xfacc15;
const COLOR_BOSS_FORECAST = 0xfef08a;
const COLOR_HP_BG = 0x0f172a;
const COLOR_HP_FRIENDLY = 0x4ade80;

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

/**
 * Radius of a figure on the map, and the least on the screen, which tells figures apart (#131).
 * On the map they shrink together until two that touch are as near as the closest fight
 * (`FIGURES_REACH`), so that nobody stands on an enemy without fighting it.
 */
const FIGURE_SIZES: Readonly<Record<string, { readonly world: number; readonly px: number }>> = {
  adventurer: { world: 200, px: 10.5 },
  nest: { world: 440, px: 12 },
};
/** How near an adventurer and an enemy are when the figures above touch. */
const FIGURES_REACH = FIGURE_SIZES["adventurer"]!.world + enemyPresentation("normal").size.world;
/** The part of an attack's time in which a shot flies. */
const SHOT_FLIGHT = 0.45;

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
  /** A render group, so that moving the camera leaves all that is in it as it is. */
  private readonly world = new Container({ isRenderGroup: true });
  private readonly groundLayer = new Sprite();
  private readonly light = new LightLayer();
  private readonly motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  private readonly gridLayer = new Graphics();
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
  /** The middles of the squads of the adventurers in this frame. */
  private readonly spots: Spot[] = [];
  private readonly spotScratch: Spot = { x: 0, y: 0, radius: 0 };
  /** The last blow of each attacker still on show in this frame. */
  private readonly blows: Record<"adventurer" | "enemy", Map<number, Attack>> = {
    adventurer: new Map(),
    enemy: new Map(),
  };
  private readonly targetScratch: MutablePoint = { x: 0, y: 0 };
  private readonly camera = new MapCamera();
  private readonly compositionLabels: NestCompositionLabels;
  private readonly posScratch: MutablePoint = { x: 0, y: 0 };
  private terrain: TerrainView | null = null;
  /** The View and the open nests the drawn routes belong to. */
  private routesView: View | null = null;
  private routesKey: string | null = null;
  private selectedSquad = 1;
  private groupSelection: readonly number[] | undefined;
  private guildMax = 0;
  private scale: MapScale = mapScale();
  private newsBottom = 0;
  private controlHeight = 0;
  private homeView: HomeView | null = null;
  private readonly debug: boolean;
  private initialized = false;
  private destroyed = false;

  constructor(host: HTMLElement, debug = false) {
    this.host = host;
    this.debug = debug;
    this.compositionLabels = new NestCompositionLabels(host);
  }

  async init(): Promise<void> {
    if (this.initialized || this.destroyed) {
      return;
    }
    await this.app.init({
      resizeTo: this.host,
      background: GROUND_COLORS.dark,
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
      this.groundLayer,
      this.gridLayer,
      this.light.sprite,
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

    this.camera.setViewport(this.app.screen.width, this.app.screen.height);
    this.applyCamera();
    this.initialized = true;
    this.app.render();
  }

  getCanvas(): HTMLCanvasElement | null {
    return this.initialized ? this.app.canvas : null;
  }

  /** Draws a new run's terrain (prototype-spec §3.5) and drops what is left of the last run. */
  startRun(terrain: TerrainView, guildMax: number, scale: MapScale): void {
    if (this.destroyed) {
      return;
    }
    this.terrain = terrain;
    this.compositionLabels.clear();
    this.crowd.setTerrain(terrain);
    this.guildMax = guildMax;
    this.scale = scale;
    this.homeView = new HomeView(terrain.play, scale);
    this.camera.goHome();
    this.routesView = null;
    this.routesKey = null;
    this.routesLayer.clear();
    this.light.start(terrain, this.app.screen.width, this.app.screen.height);
    this.drawGround(terrain);
    this.drawGrid(terrain);
  }

  setSelectedSquad(squad: number): void {
    this.selectedSquad = squad;
    this.groupSelection = undefined;
  }

  setGroupSelection(selection: readonly number[]): void {
    this.groupSelection = selection;
  }

  private isSelectedSquad(squad: number): boolean {
    return this.groupSelection?.includes(squad) ?? squad === this.selectedSquad;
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
    this.controlHeight = coveredBottom;
    this.camera.setViewport(this.app.screen.width, this.app.screen.height, coveredBottom);
    this.applyCamera();
    this.app.render();
  }

  /** Sets the bottom edge of the news at the top of the map. */
  setNews(bottom: number): void {
    this.newsBottom = bottom;
  }

  /** An explicitly enabled diagnostic panel also takes space over the map. */
  setDetailsPanel(bounds: CompositionRect | null): void {
    this.compositionLabels.setDetailsPanel(bounds);
  }

  render(interpolator: SnapshotInterpolator, nowMs: number): void {
    if (!this.initialized || this.destroyed) {
      return;
    }
    const view = interpolator.getCurrentView();
    if (view === null) {
      this.compositionLabels.clear();
      this.app.render();
      return;
    }

    if (this.homeView !== null) {
      const { width, height } = this.app.screen;
      const screen = { width, height, newsBottom: this.newsBottom };
      this.camera.setHome(this.homeView.frame(view, screen, nowMs), this.homeView.widest);
    }
    this.applyCamera();

    const alpha = interpolator.alphaAt(nowMs);
    const pulse = this.motion.matches ? 0.5 : 0.5 + 0.5 * Math.sin(nowMs / 180);
    this.light.draw(view, interpolator.streetlights, nowMs);
    this.drawRoutes(view);
    this.drawNestsGuildAndForecasts(view, pulse, interpolator.combat.isHit("guild", 0));
    this.drawSquadOrders(view);
    this.drawFigures(view, interpolator, alpha, pulse, nowMs);
    this.compositionLabels.render(
      view,
      this.camera,
      this.app.screen.width,
      this.app.screen.height,
      this.newsBottom,
      this.controlHeight,
    );
    this.app.render();
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.compositionLabels.clear();
    if (this.initialized) {
      this.light.destroy();
      this.app.destroy(true, { children: true });
      this.initialized = false;
    }
  }

  private applyCamera(): void {
    this.world.scale.set(this.camera.scale);
    this.world.position.set(this.camera.x, this.camera.y);
  }

  private drawGround(terrain: TerrainView): void {
    const { size, data } = groundPicture(terrain, GROUND_COLORS);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    canvas.getContext("2d")!.putImageData(new ImageData(data, size, size), 0, 0);
    const texture = Texture.from(canvas, true);
    texture.source.scaleMode = "nearest";
    const last = this.groundLayer.texture;
    this.groundLayer.texture = texture;
    last.destroy(true);
    this.groundLayer.position.set(terrain.origin);
    this.groundLayer.setSize(terrain.size * terrain.cell);
  }

  /** Subtle grid lines every 3000 world units on the open ground, which fade in the dark. */
  private drawGrid(terrain: TerrainView): void {
    const g = this.gridLayer;
    g.clear();
    const { cell, size, origin, cells, play } = terrain;
    const every = 3000 / cell;
    const isOpen = (row: number, col: number): boolean => cells[row * size + col] === Ground.Open;
    for (let level = 1; level <= GRID_LEVELS; level++) {
      for (let line = every; line < size; line += every) {
        const at = origin + line * cell;
        for (let i = 0; i < size; i++) {
          const from = origin + i * cell;
          const to = from + cell;
          const middle = from + cell / 2;
          const light = (x: number, y: number): number =>
            Math.round((1 - darknessAt(play, x, y)) * GRID_LEVELS);
          if (isOpen(i, line - 1) && isOpen(i, line) && light(at, middle) === level) {
            g.moveTo(at, from).lineTo(at, to);
          }
          if (isOpen(line - 1, i) && isOpen(line, i) && light(middle, at) === level) {
            g.moveTo(from, at).lineTo(to, at);
          }
        }
      }
      g.stroke({ color: COLOR_GRID, width: 24, alpha: (0.7 * level) / GRID_LEVELS });
    }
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
    // Faint: it only has to explain why enemies walk around the blocked ground.
    const line = this.debug ? { width: 60, alpha: 1 } : { width: 34, alpha: 0.28 };
    g.stroke({ color: COLOR_ROUTE, ...line, cap: "round", join: "round" });
  }

  private drawNestsGuildAndForecasts(view: View, pulse: number, guildHit: boolean): void {
    const g = this.nestsLayer;
    g.clear();

    // Under the 闇だまり they shine from, so that these stay in sight.
    for (const marker of view.markers) {
      if (marker.tick >= view.tick) {
        drawSpawnLight(g, marker.pos, marker.swarm, pulse);
      }
    }
    for (const nest of view.nests) {
      drawNest(g, nest.pos, nest.small ? 300 : 440, nest.open, pulse);
      if (nest.composition !== undefined) {
        drawNestProfile(g, nest.pos, nest.composition.profile, this.world.scale.x);
      }
      if (nest.stop_reservations_at !== undefined) {
        drawNestRenewal(g, nest.pos, this.world.scale.x);
      }
    }
    const house = this.houseSize();
    drawGuild(g, view.guild, house, pulse);
    if (guildHit) {
      g.circle(view.guild.x, view.guild.y, house * 1.3).fill({
        color: COLOR_ATTACK_ENEMY,
        alpha: 0.5,
      });
    }
  }

  private houseSize(): number {
    return houseSize(this.figureRadius("adventurer"), this.world.scale.x);
  }

  /** Over the figures, so that whoever guards the guild does not hide it. */
  private drawGuildHp(view: View): void {
    const house = this.houseSize();
    this.drawHpBar(
      this.hpBarsLayer,
      view.guild.x,
      view.guild.y + house,
      house * 2,
      house * 0.23,
      view.guild_durability / Math.max(1, this.guildMax),
      COLOR_HP_FRIENDLY,
    );
  }

  private drawSquadOrders(view: View): void {
    const g = this.ordersLayer;
    g.clear();

    for (let i = 0; i < view.squads.length; i++) {
      const squad = view.squads[i]!;
      const squadNum = i + 1;
      const isSelected = this.isSelectedSquad(squadNum);
      if (!squad.deployed) {
        continue;
      }
      const color = squadColor(squadNum);
      const px = squad.point.x;
      const py = squad.point.y;
      const alpha = isSelected ? 0.9 : 0.45;
      const radius = isSelected ? 340 : 250;
      // Whoever has arrived shows the place, and the mark would only hide the fight there.
      const arrived = view.adventurers.some(
        ({ squad: its, downed, pos }) =>
          its === squadNum && !downed && Math.hypot(pos.x - px, pos.y - py) < radius,
      );
      if (arrived) {
        continue;
      }

      // Guide line from guild to destination for clarity when away from guild
      const dx = px - view.guild.x;
      const dy = py - view.guild.y;
      if (dx * dx + dy * dy > 10000) {
        g.moveTo(view.guild.x, view.guild.y)
          .lineTo(px, py)
          .stroke({ color, width: isSelected ? 28 : 18, alpha: isSelected ? 0.35 : 0.16 });
      }

      g.circle(px, py, radius).stroke({ color, width: isSelected ? 44 : 30, alpha });
      const cross = radius * 0.55;
      g.moveTo(px - cross, py)
        .lineTo(px + cross, py)
        .moveTo(px, py - cross)
        .lineTo(px, py + cross)
        .stroke({ color, width: 26, alpha });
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
    this.crowd.setHouse(view.guild, this.houseSize());
    this.spots.length = view.adventurers.length;
    for (let i = 0; i < view.adventurers.length; i++) {
      const adv = view.adventurers[i]!;
      const spot = (this.spots[i] ??= { x: 0, y: 0, radius: 0 });
      interpolator.adventurerPosition(adv, alpha, spot);
      this.crowd.placeSquad(adv, this.figureRadius("adventurer"), spot);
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
    this.drawGuildHp(view);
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
    const size = FIGURE_SIZES[figure] ?? enemyPresentation(figure).size;
    const fit = Math.min(1, this.scale.closeRange / FIGURES_REACH);
    return Math.max(size.world * fit, size.px * this.pixel());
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
        const radius = this.figureRadius("adventurer");
        const spot = this.spotScratch;
        interpolator.adventurerPosition(adv, alpha, spot);
        this.crowd.placeSquad(adv, radius, spot);
        out.x = spot.x;
        out.y = spot.y;
        this.crowd.placeMember(adv, radius, out);
      }
    } else if (side === "enemy") {
      const enemy = interpolator.enemyById(id);
      const radius = this.figureRadius(enemy?.kind ?? "normal");
      if (enemy !== undefined) {
        this.enemyPoint(enemy, radius, interpolator, alpha, out);
      } else {
        this.crowd.placeEnemy(id, radius, this.spots, out);
      }
    }
  }

  private enemyPoint(
    enemy: EnemyView,
    radius: number,
    interpolator: SnapshotInterpolator,
    alpha: number,
    out: MutablePoint,
  ): void {
    interpolator.enemyPosition(enemy, alpha, out);
    // Both snapshots are passable, but their interpolated line can graze a corner.
    if (alpha < 1) this.crowd.keepOnRoad(enemy.pos.x, enemy.pos.y, out);
    if (!enemyPresentation(enemy.kind).fixed)
      this.crowd.placeEnemy(enemy.id, radius, this.spots, out);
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
    const radius = this.figureRadius("adventurer");
    const swing = Math.sin(Math.PI * progress(attack.atMs, ATTACK_MS, nowMs));
    if (side === "enemy" && attack.style === "melee" && attack.targetSide === "adventurer") {
      const kind = interpolator.enemyById(id)?.kind;
      if (kind !== undefined && !enemyPresentation(kind).fixed) {
        this.crowd.strikeMember(point, target, this.figureRadius(kind), radius, swing);
        return;
      }
    }
    const dx = target.x - point.x;
    const dy = target.y - point.y;
    const distance = Math.hypot(dx, dy);
    if (distance === 0) {
      return;
    }
    const step = swing * (attack.style === "melee" ? Math.min(distance, radius) : -radius * 0.35);
    const x = point.x;
    const y = point.y;
    point.x += (dx / distance) * step;
    point.y += (dy / distance) * step;
    if (side === "enemy") this.crowd.keepOnRoad(x, y, point);
  }

  private drawNestHits(view: View, interpolator: SnapshotInterpolator): void {
    if (view.site_strikes !== undefined) {
      for (const lamp of view.territory_lamps ?? []) {
        if (lamp.radius > 0 && lamp.hp < lamp.max_hp) {
          this.drawHpBar(
            this.hpBarsLayer,
            lamp.pos.x,
            lamp.pos.y - 300,
            600,
            65,
            lamp.hp / Math.max(1, lamp.max_hp),
            COLOR_HP_FRIENDLY,
          );
        }
        if (interpolator.combat.isHit("lamp", lamp.id)) {
          this.nestsLayer
            .circle(lamp.pos.x, lamp.pos.y, 130)
            .fill({ color: COLOR_ATTACK_ENEMY, alpha: 0.65 });
        }
      }
    }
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
      } else if (enemyPresentation(apex.kind).apexRing) {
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
    const hasBlows = this.blows.enemy.size > 0;
    for (const enemy of view.enemies) {
      const point = this.posScratch;
      const r = this.figureRadius(enemy.kind);
      this.enemyPoint(enemy, r, interpolator, alpha, point);
      if (hasBlows) this.stepWithBlow("enemy", enemy.id, interpolator, alpha, nowMs, point);
      const hit = interpolator.combat.isHit("enemy", enemy.id);
      const shape = hit ? this.shapes.enemyFlash(enemy.kind) : this.shapes.enemy(enemy.kind);
      layer.show(shape, point.x, point.y, r);

      const preset = enemyPresentation(enemy.kind);
      const large = preset.hp === "always";
      if (large || (preset.hp === "damaged" && enemy.hp < enemy.max_hp)) {
        this.drawHpBar(
          this.hpBarsLayer,
          point.x,
          point.y - r * 1.4,
          r * 2.2,
          r * (large ? 0.22 : 0.3),
          enemy.hp / Math.max(1, enemy.max_hp),
          preset.hpColor,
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
        if (this.isSelectedSquad(adv.squad)) {
          const ring = layer.show(this.shapes.ring, point.x, point.y, r * 1.35);
          ring.tint = squadColor(adv.squad);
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
      if (friendly || (fall.side === "enemy" && !enemyPresentation(fall.figure).fixed)) {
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
        arrow.tint =
          targetSide === "lamp" ||
          (side === "enemy" &&
            targetSide === "guild" &&
            interpolator.getCurrentView()?.site_strikes !== undefined)
            ? COLOR_ATTACK_ENEMY
            : COLOR_ATTACK_RANGED;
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
    for (const effect of interpolator.combat.ultimates) {
      const t = progress(effect.atMs, ULTIMATE_MS, nowMs);
      const point = this.posScratch;
      this.figurePoint(effect.side, effect.id, effect.pos, interpolator, alpha, point);
      const size = r * (1.4 + t + effect.rank * 0.25);
      const show = (shape: Texture, color: number, rotation = 0, scale = 1) => {
        const sprite = layer.show(shape, point.x, point.y, size * scale);
        sprite.tint = color;
        sprite.rotation = rotation;
        sprite.alpha = 1 - t;
        return sprite;
      };
      if (effect.rank > 1) show(this.shapes.ring, 0xfef3c7, 0, 1.25);
      switch (effect.family) {
        case "warrior":
          show(this.shapes.slash, 0xfbbf24, Math.PI / 4);
          show(this.shapes.slash, 0xfef3c7, -Math.PI / 4);
          break;
        case "archer":
          show(this.shapes.diamond, 0x86efac, 0, 0.6);
          show(this.shapes.ring, 0xbbf7d0);
          break;
        case "mage":
          show(this.shapes.ring, 0xc4b5fd);
          show(this.shapes.ring, 0xf5d0fe, 0, 0.5);
          break;
        case "priest":
          show(this.shapes.square, 0x86efac).scale.x *= 0.25;
          show(this.shapes.square, 0x86efac).scale.y *= 0.25;
          break;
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
      const taken =
        number.side === "adventurer" || number.side === "guild" || number.side === "lamp";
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
