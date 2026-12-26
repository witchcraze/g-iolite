import type { TerrainView, Vec, View } from "@g-iolite/core";
import { Sprite, Texture } from "pixi.js";
import { LightPressure, lightDiscs, type Lamp } from "./lights.js";

/** One world-anchored night mask, above the ground but never over a figure or forecast. */
export class LightLayer {
  readonly sprite = new Sprite();
  private readonly mask = document.createElement("canvas");
  private readonly ctx = this.mask.getContext("2d")!;
  private readonly glow = document.createElement("canvas");
  private terrain: TerrainView | null = null;
  private last = -Infinity;
  private pressure = new LightPressure();
  private discs: Lamp[] = [];
  private strength = -1;

  constructor() {
    this.glow.width = this.glow.height = 64;
    const g = this.glow.getContext("2d")!;
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, "#fff");
    grad.addColorStop(0.64, "#fff");
    grad.addColorStop(1, "transparent");
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
  }

  start(terrain: TerrainView, screenWidth: number, screenHeight: number): void {
    this.terrain = terrain;
    this.last = -Infinity;
    this.strength = -1;
    this.pressure = new LightPressure();
    const side = Math.max(256, Math.min(512, Math.ceil(Math.max(screenWidth, screenHeight) / 4)));
    const previous = this.sprite.texture;
    this.mask.width = this.mask.height = side;
    this.sprite.texture = Texture.from(this.mask, true);
    if (previous !== Texture.EMPTY) previous.destroy(true);
    this.sprite.position.set(terrain.origin);
    this.sprite.setSize(terrain.cell * terrain.size);
  }

  draw(view: View, sites: readonly Vec[], now: number): void {
    const t = this.terrain;
    if (t === null || now - this.last < 100) return;
    this.last = now;
    const strength =
      view.territory_lamps === undefined
        ? this.pressure.sample(view.apexes.filter((a) => a.present).length, now)
        : 1;
    const discs = lightDiscs(view, sites, t.play);
    if (
      strength === this.strength &&
      discs.length === this.discs.length &&
      discs.every((d, i) => {
        const p = this.discs[i]!;
        return p.x === d.x && p.y === d.y && p.radius === d.radius;
      })
    )
      return;
    this.strength = strength;
    this.discs = discs;
    const { ctx, mask } = this;
    const rate = mask.width / (t.cell * t.size);
    ctx.clearRect(0, 0, mask.width, mask.height);
    ctx.fillStyle = `rgba(2, 5, 17, ${0.69 + 0.28 * (1 - strength)})`;
    ctx.fillRect(0, 0, mask.width, mask.height);
    ctx.globalCompositeOperation = "destination-out";
    for (const d of discs) {
      const r = d.radius * strength * rate;
      ctx.drawImage(
        this.glow,
        (d.x - t.origin) * rate - r,
        (d.y - t.origin) * rate - r,
        2 * r,
        2 * r,
      );
    }
    ctx.globalCompositeOperation = "source-over";
    // The light left on the ground is steady, including with reduced motion.
    ctx.fillStyle = "#ffdf89";
    for (const site of view.territory_lamps === undefined
      ? sites
      : view.territory_lamps.filter((lamp) => lamp.radius > 0).map((lamp) => lamp.pos)) {
      ctx.beginPath();
      ctx.arc((site.x - t.origin) * rate, (site.y - t.origin) * rate, 65 * rate, 0, 2 * Math.PI);
      ctx.fill();
    }
    this.sprite.texture.source.update();
  }

  destroy(): void {
    if (this.sprite.texture !== Texture.EMPTY) this.sprite.texture.destroy(true);
  }
}
