import { Ground, Session, resolveSetupPreset } from "@g-iolite/session";
import { expect, test } from "@playwright/test";
import { WORLD_HALF_SIZE } from "../../src/camera.js";
import { VIEW_ROOM, mapScale } from "../../src/mapScale.js";

const SEED = 1;
/** Stands for a mountain beside the values of Ground. */
const MOUNTAIN = 9;

test("first_state: mountains, other blocked ground, slow, and open ground have their own colors on the map (#152)", async ({
  page,
}) => {
  await page.goto(`/?seed=${SEED}&setup=first_state&debug`);
  const canvas = page.locator("#stage-root canvas");
  await expect(canvas).toBeVisible();
  // The frame rate shows once the draw loop has run with the first snapshot.
  await expect(page.getByText(/^\d+ fps$/)).toBeVisible();

  // The same run's terrain, from Node.js.
  const setup = resolveSetupPreset("first_state");
  const session = new Session({ seed: SEED, setup });
  const terrain = session.terrainView();
  const { guild } = session.view();
  const barTop = (await page.locator("#control-panel").boundingBox())!.y;
  const news = (await page.locator(".info-lasting").boundingBox())!;
  const png = await canvas.screenshot({
    style: "#info-panel, #debug-panel, #control-panel { visibility: hidden; }",
  });
  const colors = await page.evaluate(
    async ({ base64, size, cells, grounds, guild, top, bottom, radius, half }) => {
      const blob = await (await fetch(`data:image/png;base64,${base64}`)).blob();
      const image = await createImageBitmap(blob);
      const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
      ctx.drawImage(image, 0, 0);
      // Everything within `radius` of the guild fits between the news and the control panel.
      const scale = Math.min(image.width, bottom - top) / (radius * 2);
      const cell = (half * 2) / size;
      const counts = grounds.map(() => new Map<string, number>());
      cells.forEach((ground, i) => {
        const x = image.width / 2 + (((i % size) + 0.5) * cell - half - guild.x) * scale;
        const y =
          (top + bottom) / 2 + ((Math.floor(i / size) + 0.5) * cell - half - guild.y) * scale;
        if (x < 0 || y < 0 || x >= image.width || y >= image.height) {
          return;
        }
        const color = ctx.getImageData(Math.floor(x), Math.floor(y), 1, 1).data.join(",");
        const count = counts[grounds.indexOf(ground)]!;
        count.set(color, (count.get(color) ?? 0) + 1);
      });
      // The most common color of each ground and its share of the ground's cells;
      // nests, routes, and the like cover the rest.
      return counts.map((count) => {
        const total = [...count.values()].reduce((a, b) => a + b, 0);
        const [color, n] = [...count].sort((a, b) => b[1] - a[1])[0]!;
        return { color, share: n / total };
      });
    },
    {
      base64: png.toString("base64"),
      size: terrain.size,
      cells: Array.from(terrain.cells, (g, i) => (terrain.mountain[i] === 1 ? MOUNTAIN : g)),
      grounds: [Ground.Open, Ground.Slow, Ground.Blocked, MOUNTAIN] as number[],
      guild,
      // The map leaves 12 px free below the news.
      top: news.y + news.height + 12,
      bottom: barTop,
      radius: mapScale(setup.tuning).firstRing + VIEW_ROOM,
      half: WORLD_HALF_SIZE,
    },
  );
  expect(new Set(colors.map((c) => c.color)).size).toBe(4);
  for (const { share } of colors) {
    expect(share).toBeGreaterThan(0.6);
  }
});
