import {
  Session,
  resolveSetupPreset,
  type CommandInput,
  type WorkerRequest,
} from "@g-iolite/session";
import { expect, test, type Locator, type Page } from "@playwright/test";

const SEED = 987654321;

declare global {
  interface Window {
    /** The commands the page sent to the session Worker, in order. */
    e2eCommands: CommandInput[];
  }
}

/** Records the commands, and starts runs with loot to buy with, whatever the setup's own is. */
function recordCommands(): void {
  window.e2eCommands = [];
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
    if (message.type === "command") {
      window.e2eCommands.push(message.command);
    }
    if (message.type === "start") {
      const { setup } = message.config;
      const tuning = { ...setup!.tuning, start_loot: 1000 };
      message = { ...message, config: { ...message.config, setup: { ...setup!, tuning } } };
    }
    post.call(this, message);
  };
}

/** What a player needs at the same time (#258), with the upgrade tree open. */
async function needed(page: Page): Promise<ReadonlyMap<string, Locator>> {
  const parts = new Map<string, Locator>([["map", page.locator("#stage-root")]]);
  for (const label of ["ともしび", "出張所耐久"]) {
    parts.set(label, page.locator(`.hud-label:text-is("${label}") + .hud-value`));
  }
  for (const [panel, count] of [
    ["#command-bar", 12], // 4 squads, their goddesses, and 4 orders
    ["#upgrade-panel", 3], // the 3 purchases
  ] as const) {
    const buttons = page.locator(panel).getByRole("button");
    await expect(buttons).toHaveCount(count);
    for (const button of await buttons.all()) {
      parts.set(`${panel} ${await button.innerText()}`, button);
    }
  }
  return parts;
}

for (const viewport of [
  { width: 360, height: 640 },
  { width: 412, height: 780 },
]) {
  test.describe(`a phone of ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport, isMobile: true, hasTouch: true });

    test("squads_4: the map, the squads, the orders, the purchases, and the status work together (#258)", async ({
      page,
    }) => {
      await page.addInitScript(recordCommands);
      await page.goto(`/?seed=${SEED}&setup=squads_4`);
      const stage = page.locator("#stage-root");
      await expect(stage.locator("canvas")).toBeVisible();
      await page.getByRole("button", { name: "強化ツリー" }).tap();

      // Each part is inside the screen, and nothing lies on it.
      for (const [name, part] of await needed(page)) {
        await expect(part, name).toBeInViewport({ ratio: 1 });
        const onTop = await part.evaluate((el) => {
          const { left, right, top, bottom } = el.getBoundingClientRect();
          return [
            [(left + right) / 2, (top + bottom) / 2],
            [left + 4, top + 4],
            [right - 4, top + 4],
            [left + 4, bottom - 4],
            [right - 4, bottom - 4],
          ].every(([x, y]) => el.contains(document.elementFromPoint(x!, y!)));
        });
        expect(onTop, `${name} is not covered`).toBe(true);
      }
      const box = (await stage.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThan(240);

      // Select squad 2, recruit into it, and send it to the middle of the screen.
      const squad2 = page.getByRole("button", { name: /部隊2・/ });
      await squad2.tap();
      await page.locator("#upgrade-panel").getByRole("button", { name: /^増員/ }).tap();
      await expect(squad2).toContainText("1人");
      await stage.tap();
      const commands = await page.evaluate(() => window.e2eCommands);
      expect(commands).toHaveLength(2);
      expect(commands[0]).toMatchObject({ type: "buy", squad: 2, node: "recruit" });
      expect(commands[1]).toMatchObject({ type: "move", squad: 2 });
      // The map is drawn for the room it has now: its middle is the guild, within a pixel or so.
      const { guild } = new Session({ seed: SEED, setup: resolveSetupPreset("squads_4") }).view();
      const { x, y } = commands[1]!.point!;
      expect(Math.max(Math.abs(x - guild.x), Math.abs(y - guild.y))).toBeLessThan(200);
      expect(await stage.boundingBox()).toEqual(box);

      // The finer numbers and the legend open on demand, and the seed is nowhere.
      const kills = page.getByText("撃破数");
      const legend = page.getByText("敵の道筋");
      await expect(kills).toBeHidden();
      await expect(legend).toBeHidden();
      await page.getByRole("button", { name: "詳細" }).tap();
      await expect(kills).toBeInViewport({ ratio: 1 });
      await expect(legend).toBeInViewport({ ratio: 1 });
      await expect(page.locator("#command-bar")).toBeInViewport({ ratio: 1 });
      expect(await page.locator("body").innerText()).not.toContain(String(SEED));
    });
  });
}

test.describe("a phone with a server that has a login", () => {
  test.use({ viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true });

  test("the login waits behind 詳細, and its dialog is in the middle of the screen (#258)", async ({
    page,
  }) => {
    await page.route("**/api/me", (route) =>
      route.fulfill({ json: { status: "guest", providers: ["google", "microsoft"] } }),
    );
    const answered = page.waitForResponse("**/api/me");
    await page.goto("/?setup=squads_4");
    await answered;
    const login = page.getByRole("button", { name: "ログイン" });
    await page.getByRole("button", { name: "詳細" }).tap();
    await expect(login).toBeInViewport({ ratio: 1 });
    await expect(page.locator("#command-bar")).toBeInViewport({ ratio: 1 });
    await login.tap();
    const dialog = page.getByRole("dialog", { name: "ログイン" });
    await expect(dialog).toBeInViewport({ ratio: 1 });
    const { x, y, width, height } = (await dialog.boundingBox())!;
    expect(x + width / 2).toBeCloseTo(180, 0);
    expect(y + height / 2).toBeCloseTo(320, 0);
    await dialog.getByRole("button", { name: "やめる" }).tap();
    await page.getByRole("button", { name: "詳細" }).tap();
    await expect(login).toBeHidden();
  });
});

test.describe("a phone that has no log", () => {
  test.use({ viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true });

  test("says for a while why an order did nothing, and the map stays in place (#258)", async ({
    page,
  }) => {
    await page.goto("/?seed=1&setup=squads_4");
    const stage = page.locator("#stage-root");
    await page.getByRole("button", { name: "女神: OFF" }).first().tap();
    await expect(page.getByRole("button", { name: "女神: ON" })).toBeVisible();
    const box = await stage.boundingBox();
    await stage.tap();
    const notice = page.locator("#hud").getByText("部隊1は女神が操作中です（オフにしてください）");
    await expect(notice).toBeInViewport({ ratio: 1 });
    // The whole text fits.
    expect(await notice.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
    expect(await stage.boundingBox()).toEqual(box);
    await expect(notice).toBeHidden({ timeout: 10_000 });
  });
});

test("a slow press on the key of 全女神 works while the numbers change (#258)", async ({
  page,
}) => {
  await page.goto("/?setup=squads_4");
  await expect(page.getByText(/^\d+ fps$/)).toBeVisible();
  await page.getByText("(Shift+A)").click({ delay: 500 });
  await expect(page.getByRole("button", { name: "全女神 OFF (Shift+A)" })).toBeVisible();
});

test("a desktop window shows every number, the legend, and the keys, without 詳細 (#258)", async ({
  page,
}) => {
  await page.goto("/?setup=squads_4");
  await expect(page.getByText("撃破数")).toBeVisible();
  await expect(page.getByText("敵の道筋")).toBeVisible();
  await expect(page.getByRole("button", { name: "[1] 部隊1・戦士" })).toBeVisible();
  await expect(page.getByRole("button", { name: "強化ツリー (U)" })).toBeVisible();
  await expect(page.getByRole("button", { name: "全女神 ON (Shift+A)" })).toBeVisible();
  await expect(page.getByRole("button", { name: "詳細" })).toBeHidden();
});
