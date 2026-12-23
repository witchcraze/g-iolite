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

/** Radius every shape here is drawn with; the scale of its sprite makes it the size on the map. */
export const SHAPE_RADIUS = 100;

const R = SHAPE_RADIUS;
const DARK = 0x0f172a;
const LIGHT = 0xf8fafc;
const DOWNED = 0x475569;

const JOB_COLORS: Readonly<Record<string, number>> = {
  warrior: 0x60a5fa,
  archer: 0x4ade80,
  mage: 0xa78bfa,
  priest: 0xfde047,
};
const COLOR_ADV_FALLBACK = 0xe2e8f0;

/** The mark of a job on its figure: a sword, a bow, a star, a cross. */
function drawJobMark(c: GraphicsContext, job: string): void {
  switch (job) {
    case "warrior":
      c.moveTo(-42, 42).lineTo(48, -48).moveTo(-46, 4).lineTo(-4, 46);
      break;
    case "archer":
      c.moveTo(-14, -58).quadraticCurveTo(66, 0, -14, 58).closePath().moveTo(-52, 0).lineTo(52, 0);
      break;
    case "mage":
      c.poly([0, -62, 16, -16, 62, 0, 16, 16, 0, 62, -16, 16, -62, 0, -16, -16], true).fill({
        color: DARK,
      });
      return;
    case "priest":
      c.moveTo(0, -52).lineTo(0, 52).moveTo(-52, 0).lineTo(52, 0);
      break;
    default:
      return;
  }
  c.stroke({ color: DARK, width: 20 });
}

function adventurerShape(job: string): GraphicsContext {
  const c = new GraphicsContext()
    .circle(0, 0, R)
    .fill({ color: JOB_COLORS[job] ?? COLOR_ADV_FALLBACK })
    .stroke({ color: LIGHT, width: 16, alignment: 1 });
  drawJobMark(c, job);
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

const JOBS = ["warrior", "archer", "mage", "priest"];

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
  private readonly enemies: Readonly<Record<string, Texture>>;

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
    this.fallback = bake(adventurerShape(""));
    this.adventurers = new Map(JOBS.map((job) => [job, bake(adventurerShape(job))]));
    this.enemies = {
      normal: bake(enemyShape(0x3d202e, 0xf87171)),
      strong: bake(enemyShape(0x571d38, 0xfecaca)),
      fast: bake(fastShape(0x3d202e, 0xf87171)),
      fortress: bake(squareShape(0xea580c, 0xffedd5)),
      heavy: bake(diamondShape(0xfb923c, 0xffedd5)),
      boss: bake(diamondShape(0xfacc15, 0xfef9c3)),
    };
  }

  adventurer(job: string): Texture {
    return this.adventurers.get(job) ?? this.fallback;
  }

  enemy(kind: string): Texture {
    return this.enemies[kind] ?? this.enemies["normal"]!;
  }

  /** The outline of an enemy, filled with white. */
  enemyFlash(kind: string): Texture {
    return kind === "fortress"
      ? this.square
      : kind === "heavy" || kind === "boss"
        ? this.diamond
        : kind === "fast"
          ? this.wide
          : this.disc;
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
