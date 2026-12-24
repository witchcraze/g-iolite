import {
  BitmapText,
  Container,
  Graphics,
  GraphicsContext,
  Rectangle,
  Sprite,
  type Renderer,
  type Texture,
} from "pixi.js";
import { contentPresentation, enemyPresentation } from "./contentPresentation.js";
import type { EnemyPresentation, JobMark, JobPresentation } from "./presentationRows.js";

/** Radius every shape here is drawn with; the scale of its sprite makes it the size on the map. */
export const SHAPE_RADIUS = 100;

const R = SHAPE_RADIUS;
const DARK = 0x0f172a;
const LIGHT = 0xf8fafc;
const DOWNED = 0x475569;

const COLOR_ADV_FALLBACK = 0xe2e8f0;

/** The mark of a job on its figure: a sword, a bow, a star, a cross. */
function drawJobMark(c: GraphicsContext, mark: JobMark): void {
  switch (mark) {
    case "sword":
      c.moveTo(-42, 42).lineTo(48, -48).moveTo(-46, 4).lineTo(-4, 46);
      break;
    case "bow":
      c.moveTo(-14, -58).quadraticCurveTo(66, 0, -14, 58).closePath().moveTo(-52, 0).lineTo(52, 0);
      break;
    case "star":
      c.poly([0, -62, 16, -16, 62, 0, 16, 16, 0, 62, -16, 16, -62, 0, -16, -16], true).fill({
        color: DARK,
      });
      return;
    case "cross":
      c.moveTo(0, -52).lineTo(0, 52).moveTo(-52, 0).lineTo(52, 0);
      break;
    default:
      return;
  }
  c.stroke({ color: DARK, width: 20 });
}

function adventurerShape(preset?: JobPresentation): GraphicsContext {
  const c = new GraphicsContext()
    .circle(0, 0, R)
    .fill({ color: preset?.color ?? COLOR_ADV_FALLBACK })
    .stroke({ color: LIGHT, width: 16, alignment: 1 });
  drawJobMark(c, preset?.mark ?? "none");
  // Keep the existing bronze silhouette. Only higher-tier jobs receive the
  // additional rank marks; their full art can replace this preset later (#39).
  const marks = preset?.rankMarks ?? 0;
  for (let i = 0; i < marks; i++) {
    const x = (i - (marks - 1) / 2) * 32;
    c.circle(x, -112, 11).fill({ color: LIGHT });
  }
  return c;
}

const FAST_WIDTH = 165;
const FAST_HEIGHT = 58;

/** Two horns and two eyes tell an enemy from an adventurer without the colour. */
function enemyShape(color: number, rim: number): GraphicsContext {
  return new GraphicsContext()
    .poly([-84, -40, -88, -128, -22, -86], true)
    .poly([84, -40, 88, -128, 22, -86], true)
    .fill({ color })
    .circle(0, 0, R)
    .fill({ color })
    .stroke({ color: rim, width: 16, alignment: 1 })
    .poly([-58, -30, -12, -4, -52, 16], true)
    .poly([58, -30, 12, -4, 52, 16], true)
    .fill({ color: LIGHT });
}

/** Low and wide, so that a fast enemy differs in shape and not only in colour (#312). */
function fastShape(color: number, rim: number): GraphicsContext {
  return new GraphicsContext()
    .ellipse(0, 0, FAST_WIDTH, FAST_HEIGHT)
    .fill({ color })
    .stroke({ color: rim, width: 16, alignment: 1 })
    .poly([-84, -26, -18, -2, -76, 18], true)
    .poly([84, -26, 18, -2, 76, 18], true)
    .fill({ color: LIGHT });
}

/** Long silhouette and bow-like crossbar distinguish the ranged candidate. */
function rangedShape(color: number, rim: number): GraphicsContext {
  return new GraphicsContext()
    .poly([0, -135, 82, -40, 58, 92, -58, 92, -82, -40], true)
    .fill({ color })
    .stroke({ color: rim, width: 14 })
    .moveTo(-110, 12)
    .quadraticCurveTo(0, -70, 110, 12)
    .stroke({ color: LIGHT, width: 18 });
}

function squareShape(color: number, rim: number): GraphicsContext {
  return new GraphicsContext()
    .rect(-R, -R, R * 2, R * 2)
    .fill({ color })
    .stroke({ color: rim, width: 10 });
}

function diamondShape(color: number, rim: number): GraphicsContext {
  return new GraphicsContext()
    .poly([0, -R, R, 0, 0, R, -R, 0], true)
    .fill({ color })
    .stroke({ color: rim, width: 10 });
}

/** Pixels per unit of a baked shape: a figure of 60 pixels, more than the map shows. */
const BAKE_RESOLUTION = 0.6;

function enemyFigure(preset: EnemyPresentation): GraphicsContext {
  switch (preset.shape) {
    case "horned":
      return enemyShape(preset.color, preset.rim);
    case "wide":
      return fastShape(preset.color, preset.rim);
    case "square":
      return squareShape(preset.color, preset.rim);
    case "diamond":
      return diamondShape(preset.color, preset.rim);
    case "ranged":
      return rangedShape(preset.color, preset.rim);
  }
}

/**
 * The shapes of the map, each drawn once into a texture that every sprite of it shares.
 * Drawing hundreds of figures anew every frame would build their triangles each time,
 * while sprites with few textures go to the screen together.
 */
export class Shapes {
  readonly downed: Texture;
  readonly disc: Texture;
  readonly wide: Texture;
  readonly square: Texture;
  readonly diamond: Texture;
  readonly ring: Texture;
  /** A blade's trail, bulging to the right. */
  readonly slash: Texture;
  /** An arrow that points to the right, its head at 0. */
  readonly arrow: Texture;
  private readonly fallback: Texture;
  private readonly adventurers: ReadonlyMap<string, Texture>;
  private readonly enemies: ReadonlyMap<string, Texture>;

  constructor(renderer: Renderer) {
    const bake = (context: GraphicsContext): Texture => {
      const target = new Graphics(context);
      const { x, y, width, height } = target.getLocalBounds();
      const frame = new Rectangle(
        Math.floor(x) - 4,
        Math.floor(y) - 4,
        Math.ceil(width) + 8,
        Math.ceil(height) + 8,
      );
      const texture = renderer.generateTexture({
        target,
        frame,
        resolution: BAKE_RESOLUTION,
        antialias: true,
        defaultAnchor: { x: -frame.x / frame.width, y: -frame.y / frame.height },
        textureSourceOptions: { autoGenerateMipmaps: true, scaleMode: "linear" },
      });
      target.destroy();
      context.destroy();
      return texture;
    };
    const white = { color: 0xffffff };
    this.downed = bake(
      new GraphicsContext()
        .circle(0, 0, R)
        .fill({ color: DOWNED, alpha: 0.8 })
        .stroke({ color: DARK, width: 14, alignment: 1 })
        .moveTo(-46, -46)
        .lineTo(46, 46)
        .moveTo(46, -46)
        .lineTo(-46, 46)
        .stroke({ color: LIGHT, width: 22 }),
    );
    this.disc = bake(new GraphicsContext().circle(0, 0, R).fill(white));
    this.wide = bake(new GraphicsContext().ellipse(0, 0, FAST_WIDTH, FAST_HEIGHT).fill(white));
    this.square = bake(new GraphicsContext().rect(-R, -R, R * 2, R * 2).fill(white));
    this.diamond = bake(new GraphicsContext().poly([0, -R, R, 0, 0, R, -R, 0], true).fill(white));
    this.ring = bake(new GraphicsContext().circle(0, 0, R).stroke({ ...white, width: 16 }));
    this.slash = bake(
      new GraphicsContext()
        .moveTo(-30, -R)
        .quadraticCurveTo(110, 0, -30, R)
        .quadraticCurveTo(46, 0, -30, -R)
        .fill(white),
    );
    this.arrow = bake(
      new GraphicsContext()
        .rect(-200, -9, 160, 18)
        .poly([0, 0, -64, -36, -64, 36], true)
        .fill(white),
    );
    this.fallback = bake(adventurerShape());
    this.adventurers = new Map(
      contentPresentation.jobs.map((preset) => [preset.id, bake(adventurerShape(preset))]),
    );
    this.enemies = new Map(
      contentPresentation.enemies.map((preset) => [preset.id, bake(enemyFigure(preset))]),
    );
  }

  adventurer(job: string): Texture {
    return this.adventurers.get(job) ?? this.fallback;
  }

  enemy(kind: string): Texture {
    return this.enemies.get(kind) ?? this.enemies.get("normal")!;
  }

  /** The outline of an enemy, filled with white. */
  enemyFlash(kind: string): Texture {
    switch (enemyPresentation(kind).shape) {
      case "square":
        return this.square;
      case "diamond":
        return this.diamond;
      case "wide":
        return this.wide;
      case "horned":
      case "ranged":
        return this.disc;
    }
  }
}

/** Shows shapes frame after frame with the same few sprites. */
export class ShapeLayer extends Container {
  private used = 0;

  begin(): void {
    this.used = 0;
  }

  show(shape: Texture, x: number, y: number, radius: number): Sprite {
    let sprite = this.children[this.used] as Sprite | undefined;
    if (sprite === undefined) {
      sprite = this.addChild(new Sprite(shape));
    } else if (sprite.texture !== shape) {
      sprite.texture = shape;
      sprite.anchor.copyFrom(shape.defaultAnchor!);
    }
    this.used++;
    sprite.visible = true;
    sprite.position.set(x, y);
    sprite.scale.set(radius / SHAPE_RADIUS);
    sprite.rotation = 0;
    sprite.alpha = 1;
    sprite.tint = 0xffffff;
    return sprite;
  }

  end(): void {
    for (let i = this.used; i < this.children.length; i++) {
      this.children[i]!.visible = false;
    }
  }
}

const NUMBER_FONT_SIZE = 32;

/** The same for the damage numbers. */
export class NumberLayer extends Container {
  private used = 0;

  begin(): void {
    this.used = 0;
  }

  show(amount: number, x: number, y: number, height: number): BitmapText {
    let text = this.children[this.used] as BitmapText | undefined;
    if (text === undefined) {
      text = this.addChild(
        new BitmapText({
          anchor: 0.5,
          style: {
            fontFamily: "sans-serif",
            fontSize: NUMBER_FONT_SIZE,
            fontWeight: "bold",
            fill: 0xffffff,
            stroke: { color: DARK, width: 6 },
          },
        }),
      );
    }
    this.used++;
    text.visible = true;
    text.text = String(amount);
    text.position.set(x, y);
    text.scale.set(height / NUMBER_FONT_SIZE);
    return text;
  }

  end(): void {
    for (let i = this.used; i < this.children.length; i++) {
      this.children[i]!.visible = false;
    }
  }
}
