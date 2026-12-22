import { Ground, Session, resolveSetupPreset } from "@g-iolite/session";
import { expect, test } from "@playwright/test";

const SEED = 1;

test("first_state: blocked, slow, and open ground have their own colors on the map (#152)", async ({
  page,
}) => {
  await page.goto(`/?seed=${SEED}&setup=first_state`);
  const canvas = page.locator("#stage-root canvas");
  await expect(canvas).toBeVisible();
  // The frame rate shows once the draw loop has run with the first snapshot.
  await expect(page.getByText(/^\d+ fps$/)).toBeVisible();

  // The same run's terrain, from Node.js.
  const terrain = new Session({
    seed: SEED,
    setup: resolveSetupPreset("first_state"),
  }).terrainView();
  const png = await canvas.screenshot({
    style: "#hud, #forecast-panel, #log-panel, #command-bar { visibility: hidden; }",
  });
  const colors = await page.evaluate(
    async ({ base64, size, cells, grounds }) => {
      const blob = await (await fetch(`data:image/png;base64,${base64}`)).blob();
      const image = await createImageBitmap(blob);
      const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
      ctx.drawImage(image, 0, 0);
      // The square map fills the shorter side but for a 24 px margin, centered.
      const cellPx = (Math.min(image.width, image.height) - 48) / size;
      const counts = grounds.map(() => new Map<string, number>());
      cells.forEach((ground, i) => {
        const x = image.width / 2 + ((i % size) + 0.5 - size / 2) * cellPx;
        const y = image.height / 2 + (Math.floor(i / size) + 0.5 - size / 2) * cellPx;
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
      cells: [...terrain.cells],
      grounds: [Ground.Open, Ground.Slow, Ground.Blocked] as number[],
    },
  );
  expect(new Set(colors.map((c) => c.color)).size).toBe(3);
  for (const { share } of colors) {
    expect(share).toBeGreaterThan(0.6);
  }
});
