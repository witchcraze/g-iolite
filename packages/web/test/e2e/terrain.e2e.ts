import { Ground, Session, resolveSetupPreset } from "@g-iolite/session";
import { expect, test } from "@playwright/test";
import { drawAt, startRender } from "./renderProbe.js";

const SEED = 1;

// The approved visual palette, independent of renderer.ts. If the appearance
// intentionally changes, update these expectations with the reason in the PR.
const GROUND = {
  [Ground.Open]: 0x495042,
  [Ground.Slow]: 0x75633c,
  [Ground.Blocked]: 0x617566,
} as const;
const MOUNTAIN = 0x887f89;
const DARK = 0x05070d;
const rgba = (rgb: number): number => ((rgb << 8) | 0xff) >>> 0;

test("first_state: all four grounds are in the actual ground texture, with darkness and correct layering (#152)", async ({
  page,
}) => {
  await startRender(page, `/?mode=debug&seed=${SEED}&setup=first_state&debug`);
  const frame = await drawAt(page, 2000);
  // The terrain matches the independent seed-1 Node Session, not a mocked
  // groundPicture function or a layer containing test-defined colors.
  const setup = resolveSetupPreset("first_state");
  const terrain = new Session({ seed: SEED, setup }).terrainView();
  const { size, cell, origin, cells, mountain, play } = terrain;
  const started = await page.evaluate(() => {
    const t = window.e2eRender.started!.terrain;
    return {
      size: t.size,
      cell: t.cell,
      origin: t.origin,
      cells: Array.from(t.cells),
      mountain: Array.from(t.mountain),
      play: t.play,
    };
  });
  expect(started).toEqual({
    size,
    cell,
    origin,
    cells: Array.from(cells),
    mountain: Array.from(mountain),
    play,
  });

  // Every generated sample inside the play area has exactly the color of its
  // terrain cell. The renderer draws two samples per cell. These are the
  // bytes supplied to putImageData by drawGround, not image/screen readback.
  const points: { col: number; row: number }[] = [];
  const expected: number[] = [];
  for (let row = 0; row < size * 2; row++) {
    for (let col = 0; col < size * 2; col++) {
      const x = origin + ((col + 0.5) * cell) / 2;
      const y = origin + ((row + 0.5) * cell) / 2;
      if (x < play.min_x || x > play.max_x || y < play.min_y || y > play.max_y) continue;
      const i = Math.floor(row / 2) * size + Math.floor(col / 2);
      points.push({ col, row });
      expected.push(rgba(mountain[i] === 1 ? MOUNTAIN : GROUND[cells[i]! as keyof typeof GROUND]));
    }
  }
  expect(new Set(expected)).toEqual(new Set([...Object.values(GROUND), MOUNTAIN].map(rgba)));
  for (const row of [0, size * 2 - 1]) {
    for (const col of [0, size * 2 - 1]) {
      points.push({ row, col });
      expected.push(rgba(DARK));
    }
  }
  const actual = await page.evaluate((points) => window.e2eRender.ground(points), points);
  expect(actual.size).toEqual({ width: size * 2, height: size * 2 });
  expect(actual.scaleMode).toBe("nearest");
  expect(actual.colors).toEqual(expected);

  // The real second canvas masks the ground, but at the first View it cuts
  // two light discs for guild and lone squad, not a fully opaque flat picture.
  const light = actual.light;
  expect(light.fill.composition).toBe("source-over");
  expect(light.fill.style.match(/[\d.]+/g)?.map(Number)).toEqual([2, 5, 17, 0.69]);
  expect(light.fill.rect).toEqual([0, 0, light.size, light.size]);
  expect(light.holes).toHaveLength(2);
  const { guild } = new Session({ seed: SEED, setup }).view();
  const rate = light.size / (size * cell);
  for (const [i, radius] of [700, 450].entries()) {
    const hole = light.holes[i]!;
    expect(hole).toHaveLength(4);
    expect(hole[0]! + hole[2]! / 2).toBeCloseTo((guild.x - origin) * rate);
    expect(hole[1]! + hole[3]! / 2).toBeCloseTo((guild.y - origin) * rate);
    expect(hole[2]).toBeCloseTo(2 * radius * rate);
    expect(hole[3]).toBeCloseTo(2 * radius * rate);
  }

  // The texture being sampled belongs to the real ground sprite. Its map
  // transform and the darkness sprite are both world-anchored, below figures.
  for (const layer of [frame.layers[0]!, frame.layers[2]!]) {
    expect(layer.kind).toBe("sprite");
    expect(layer.visible && layer.renderable).toBe(true);
    expect(layer.tint).toBe(0xffffff);
    expect(layer.alpha).toBe(1);
    expect({ x: layer.x, y: layer.y, width: layer.width, height: layer.height }).toEqual({
      x: origin,
      y: origin,
      width: size * cell,
      height: size * cell,
    });
  }
  expect(frame.layers[1]!.kind).toBe("graphics"); // grid between the ground and darkness
  expect(
    frame.layers[1]!.paint.some((paint) => paint.action === "stroke" && paint.color === 0x1e293b),
  ).toBe(true);
  expect(frame.layers[9]!.kind).toBe("container"); // figures are not under the darkness
  expect(frame.layers[9]!.children.some((child) => child.visible && child.kind === "shape")).toBe(
    true,
  );
});
