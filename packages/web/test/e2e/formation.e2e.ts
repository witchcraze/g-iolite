import {
  Session,
  normalOriginFromProfile,
  replaySession,
  runFromProfile,
  type WorkerRequest,
  type WorkerResponse,
} from "@g-iolite/session";
import { expect, test, type Page } from "@playwright/test";
import { availableChartItems } from "../../src/chartRows.js";

const SQUADS_2_PRICE = 3;
// Goddess and stage-6 growth purchases live behind separate collapsed disclosures.
const ITEMS = availableChartItems().filter(
  (item) =>
    ![
      "goddess",
      "goddess_level",
      "goddess_rank",
      "job_level",
      "ability_level",
      "ultimate_level",
    ].includes(item.effect.kind),
).length;

declare global {
  interface Window {
    /** The types of the messages the page sent to its Worker, in order. */
    e2eSent: string[];
    e2ePressAt: number;
    e2ePressStarted: boolean;
    e2ePointerTimes: { time: number; trusted: boolean }[];
  }
}

/** From the first visit to the second squad, with the stars of real runs (#168). */
const screen = (page: Page) => page.getByRole("dialog", { name: "編成画面" });
const squads = (page: Page) => page.getByRole("button", { name: /部隊\d・/ });
const openSquads2 = (page: Page) => screen(page).getByRole("button", { name: "部隊の数：2つ" });
const goddess = (page: Page, squad: number) =>
  screen(page).getByRole("button", { name: `部隊${squad}の女神 アイオライト` });

async function stars(page: Page): Promise<number> {
  const text = await screen(page)
    .getByText(/^MP：\d+$/)
    .textContent();
  return Number(text!.replace("MP：", ""));
}

test("a new player earns stars from the first state until the second squad opens", async ({
  page,
}) => {
  test.setTimeout(180_000);
  // Speeds the runs up, as in run.e2e.ts, and fixes their seed: some runs with only the
  // goddess playing score under 10, which gives no star.
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
      const fast =
        message.type === "start"
          ? { ...message, config: { ...message.config, speed: 60, seed: 2 } }
          : message;
      post.call(this, fast);
    };
  });
  await page.goto("/");
  // The items, and one squad.
  await expect(screen(page).getByRole("listitem")).toHaveCount(ITEMS + 2);
  await expect(screen(page).getByRole("listitem").first()).toBeInViewport({ ratio: 1 });
  expect(await stars(page)).toBe(0);

  // Escape does not leave the player without a run and without the screen.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(screen(page)).toBeVisible();

  // With the goddess of squad 1 on, since a run without any command gives next to nothing.
  await goddess(page, 1).click();
  let before = 0;
  while (before < SQUADS_2_PRICE) {
    await expect(openSquads2(page)).toBeDisabled();
    await screen(page).getByRole("button", { name: "ランを始める" }).click();
    await expect(squads(page)).toHaveCount(1);
    const result = page.getByRole("dialog", { name: "ラン結果の内訳" });
    await expect(result).toBeVisible({ timeout: 30_000 });
    const earned = await result.getByText("もらったMP").locator("+ *").textContent();
    await result.getByRole("button", { name: "編成画面へ" }).click();
    const after = await stars(page);
    expect(after - before).toBeGreaterThanOrEqual(3);
    expect(`+${after - before}`).toBe(earned);
    before = after;
  }

  // The goddess picked for squad 1 stays on when squad 2 comes, across a reload.
  await openSquads2(page).click();
  await expect(screen(page).getByRole("listitem").first()).toContainText("開いている");
  expect(await stars(page)).toBe(before - SQUADS_2_PRICE);
  await page.reload();
  expect(await stars(page)).toBe(before - SQUADS_2_PRICE);
  await expect(goddess(page, 1)).toHaveAttribute("aria-pressed", "true");
  await expect(goddess(page, 2)).toHaveAttribute("aria-pressed", "false");
  await screen(page).getByRole("button", { name: "ランを始める" }).click();
  await expect(squads(page)).toHaveCount(2);
  await expect(page.locator(".squad-btn.goddess-on")).toHaveAccessibleName(/部隊1/);
});

test("unlocks in order from the second squad to a new job, showing branch states and requirements (#317)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => {
    const save = { schema_version: 2, stars: 3000, opened: [], formation: null };
    localStorage.setItem("g-iolite.profile", JSON.stringify(save));
  });
  await page.goto("/");

  // Locked item cannot be opened and names its missing prerequisite.
  const archerItem = screen(page).locator('[data-item="job_archer"]');
  await expect(archerItem).toHaveAttribute("data-status", "locked");
  await expect(archerItem).toContainText("先に「部隊の人数：3人」が要る");
  await expect(archerItem.getByRole("button", { name: /開ける/ })).toBeDisabled();

  // Open the trunk up to 3 adventurers per squad.
  for (const id of ["squads_2", "squads_3", "squads_4", "squad_limit_up_1", "squad_limit_up_2"]) {
    const btn = screen(page)
      .locator(`[data-item="${id}"]`)
      .getByRole("button", { name: /開ける/ });
    await btn.click();
  }

  // After opening 3 per squad (cost 1503, leaving 1497 stars), all 3 jobs are available with price 1200.
  for (const jobId of ["job_archer", "job_mage", "job_priest"]) {
    const item = screen(page).locator(`[data-item="${jobId}"]`);
    await expect(item).toHaveAttribute("data-status", "available");
    await expect(item).toContainText("MP 1200");
  }

  // Opening archer leaves 297 stars: the other two jobs turn into "not enough stars" with their price.
  await archerItem.getByRole("button", { name: /開ける/ }).click();
  await expect(archerItem).toHaveAttribute("data-status", "open");
  for (const jobId of ["job_mage", "job_priest"]) {
    const item = screen(page).locator(`[data-item="${jobId}"]`);
    await expect(item).toHaveAttribute("data-status", "short");
    await expect(item).toContainText("MP 1200・MPが足りない");
    await expect(item.getByRole("button", { name: /開ける/ })).toBeDisabled();
  }
});

for (const viewport of [
  { width: 360, height: 640 },
  { width: 412, height: 640 },
  { width: 1280, height: 800 },
]) {
  test(`the screen fits ${viewport.width}px wide with no text/button overlap and 40px+ buttons (#317)`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    // Both kinds of buttons: three squads, and items that are still to open.
    await page.addInitScript(() => {
      const formation = {
        squad_jobs: ["warrior", "warrior", "warrior"],
        abilities: [],
        goddess_squads: [],
      };
      const save = { schema_version: 2, stars: 0, opened: ["squads_2", "squads_3"], formation };
      localStorage.setItem("g-iolite.profile", JSON.stringify(save));
    });
    await page.goto("/");
    const box = (await screen(page).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    expect(await screen(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    for (const squad of [1, 2, 3]) {
      const assignment = goddess(page, squad);
      await expect(assignment).toHaveText("アイオライト: OFF");
      await assignment.scrollIntoViewIfNeeded();
      await expect(assignment).toBeInViewport({ ratio: 1 });
      const box = (await assignment.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(40);
      expect(await assignment.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    }
    // However long the list is, the way into a run is in sight.
    const start = screen(page).getByRole("button", { name: "ランを始める" });
    await expect(start).toBeInViewport({ ratio: 1 });
    const buttons = await screen(page).getByRole("button").all();
    // Two items are open; the squads have three buttons, the actions two,
    // and the explicit debug-mode entry one. Every button must still fit.
    await expect(screen(page).getByRole("button", { name: "デバッグモードへ" })).toHaveCount(1);
    expect(buttons).toHaveLength(ITEMS - 2 + 3 + 2 + 1);
    for (const button of buttons) {
      await button.scrollIntoViewIfNeeded();
      const b = (await button.boundingBox())!;
      expect(b.height).toBeGreaterThanOrEqual(40);
      expect(b.x + b.width).toBeLessThanOrEqual(viewport.width);
    }
    // Text block and open button never overlap inside any chart item.
    const items = await screen(page).locator(".chart-item").all();
    for (const item of items) {
      const btn = item.getByRole("button");
      if ((await btn.count()) === 0) {
        continue;
      }
      await item.scrollIntoViewIfNeeded();
      const textBox = (await item.locator(".chart-item-text").boundingBox())!;
      const btnBox = (await btn.boundingBox())!;
      expect(textBox.x + textBox.width).toBeLessThanOrEqual(btnBox.x + 1);
    }
  });
}

test("the second press is blocked at 499ms, and a new one is accepted at 500ms (#289)", async ({
  page,
}) => {
  // Tall, so that the map and not the panel at the bottom lies behind the button of the long list.
  await page.setViewportSize({ width: 1280, height: 1500 });
  await page.addInitScript(() => {
    const formation = { squad_jobs: ["warrior"], abilities: [], goddess_squads: [] };
    const save = { schema_version: 2, stars: 1000, opened: [], formation };
    localStorage.setItem("g-iolite.profile", JSON.stringify(save));
    window.e2eSent = [];
    window.e2ePressAt = 1000;
    window.e2ePressStarted = false;
    window.e2ePointerTimes = [];
    // Both clocks read by PressGuard use one logical timebase. The pointer and
    // key events themselves remain real, trusted Playwright browser inputs.
    Object.defineProperty(performance, "now", { value: () => window.e2ePressAt });
    const eventTime = Object.getOwnPropertyDescriptor(Event.prototype, "timeStamp")!.get!;
    Object.defineProperty(Event.prototype, "timeStamp", {
      configurable: true,
      get(this: Event): number {
        return this.type === "pointerdown" || this.type === "click"
          ? window.e2ePressAt
          : eventTime.call(this);
      },
    });
    window.addEventListener(
      "pointerdown",
      (event) => window.e2ePointerTimes.push({ time: event.timeStamp, trusted: event.isTrusted }),
      true,
    );
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
      window.e2eSent.push(message.type);
      if (message.type === "start") {
        this.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
          if (event.data.type === "started") window.e2ePressStarted = true;
        });
        // Keep the real worker alive at its first View however long the
        // browser is busy. This only changes the test run's wall-clock speed.
        post.call(this, { ...message, config: { ...message.config, seed: 1, speed: 0.001 } });
      } else {
        post.call(this, message);
      }
    };
  });
  await page.goto("/");
  const sent = () => page.evaluate(() => window.e2eSent);
  const atTime = (time: number) => page.evaluate((ms) => (window.e2ePressAt = ms), time);

  // Neither a key repeated within the guard nor a later one starts a run
  // after unlocking an item. The new screen must not focus its start button.
  await openSquads2(page).press("Enter");
  await expect(screen(page).getByRole("listitem").first()).toContainText("開いている");
  await atTime(1499);
  await page.keyboard.press("Enter");
  await atTime(1500);
  await page.keyboard.press("Enter");
  await expect(screen(page)).toBeVisible();
  expect(await sent()).toEqual([]);

  const start = (await screen(page).getByRole("button", { name: "ランを始める" }).boundingBox())!;
  const at = [start.x + start.width / 2, start.y + start.height / 2] as const;
  await atTime(2000);
  await page.mouse.click(...at);
  await page.waitForFunction(() => window.e2ePressStarted);
  expect(await sent()).toEqual(["start"]);
  await expect
    .poll(() => page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName, at))
    .toBe("CANVAS");

  // The identical place is now the real map, but it must not receive a move
  // from a second press at 499ms. Exactly 500ms is outside the guard.
  await atTime(2499);
  await page.mouse.click(...at);
  expect(await sent()).toEqual(["start"]);
  await atTime(2500);
  await page.mouse.click(...at);
  await expect.poll(sent).toEqual(["start", "command"]);
  expect(await page.evaluate(() => window.e2ePointerTimes.slice(-3))).toEqual([
    { time: 2000, trusted: true },
    { time: 2499, trusted: true },
    { time: 2500, trusted: true },
  ]);
});

test("chooses unlocked jobs and acquires lineage abilities, then starts two runs with the saved picks (#270)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.addInitScript(() => {
    if (localStorage.getItem("g-iolite.profile") === null) {
      localStorage.setItem(
        "g-iolite.profile",
        JSON.stringify({
          schema_version: 2,
          stars: 4000,
          opened: ["squads_2", "squads_3", "squads_4", "squad_limit_up_1", "squad_limit_up_2"],
          formation: null,
        }),
      );
    }
    // Record the unmodified setup sent to the real worker; finish the run faster.
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
      if (message.type === "start") {
        sessionStorage.setItem("test-loadout", JSON.stringify(message.config.setup));
        post.call(this, { ...message, config: { ...message.config, seed: 1, speed: 60 } });
      } else {
        post.call(this, message);
      }
    };
  });
  await page.goto("/");
  const dialog = screen(page);
  const job = dialog.getByRole("combobox", { name: "部隊1の職", exact: true });
  // Wait for the current formation to render before asserting absent unlock pickers.
  for (let squad = 1; squad <= 4; squad++) {
    await expect(
      dialog.getByRole("combobox", { name: `部隊${squad}の担当女神`, exact: true }),
    ).toHaveCount(1);
  }
  await expect(dialog.getByRole("combobox", { name: /^部隊\d+の担当女神$/ })).toHaveCount(4);
  await expect(dialog.getByRole("combobox", { name: /^部隊\d+の職$/ })).toHaveCount(0);
  await expect(dialog.getByRole("combobox", { name: /アビリティ/ })).toHaveCount(0);
  await dialog.getByRole("button", { name: "職：弓使い を開ける", exact: true }).click();
  await expect(dialog.locator('[data-item="job_archer"]')).toHaveAttribute("data-status", "open");
  // The long chart may scroll two different purchase buttons to the same
  // screen position. #289 deliberately blocks a second tap there for 500ms.
  // Advance beyond the real guard before the next intended purchase, not
  // just Playwright's actionability check (which cannot see this guard).
  const afterArcher = await page.evaluate(() => performance.now() + 500);
  await job.selectOption("archer");
  await expect(job.locator("option")).toHaveText(["戦士", "弓使い"]);
  await expect(dialog.getByRole("button", { name: "下位職も表示" })).toHaveCount(0);
  await page.waitForFunction((at) => performance.now() >= at, afterArcher);
  await dialog.getByRole("button", { name: "アビリティ：踏ん張り を開ける", exact: true }).click();
  await expect(dialog.locator('[data-item="ability_brace"]')).toHaveAttribute(
    "data-status",
    "open",
  );
  const afterBrace = await page.evaluate(() => performance.now() + 500);
  const warriorAbility = dialog.locator("#formation-active-ability-warrior");
  const archerAbility = dialog.locator("#formation-active-ability-archer");
  await expect(warriorAbility).toContainText("踏ん張り");
  await expect(archerAbility).not.toContainText("踏ん張り");
  await expect(dialog.getByRole("combobox", { name: /アビリティ/ })).toHaveCount(0);
  for (const width of [360, 412]) {
    await page.setViewportSize({ width, height: 640 });
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    for (const select of await dialog.getByRole("combobox").all()) {
      const box = (await select.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(40);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
  }

  // Starting the first run is also a separate, deliberate press.
  await page.waitForFunction((at) => performance.now() >= at, afterBrace);
  for (let run = 0; run < 2; run++) {
    await expect(job).toHaveValue("archer");
    await expect(warriorAbility).toContainText("踏ん張り");
    await dialog.getByRole("button", { name: "ランを始める" }).click();
    const setup = await page.evaluate(
      () => JSON.parse(sessionStorage.getItem("test-loadout") ?? "null") as unknown,
    );
    expect(setup).toMatchObject({
      squad_jobs: ["archer", "warrior", "warrior", "warrior"],
      economy_rules: "none",
      ability_rules: "lineage_passive",
      territory_rules: "normalized",
      start: [
        ...Array.from({ length: 3 }, () => ({ squad: 1, job: "archer" })),
        ...[2, 3, 4].flatMap((squad) =>
          Array.from({ length: 3 }, () => ({ squad, job: "warrior" })),
        ),
      ],
      abilities: [{ job: "warrior", ability: "brace" }],
    });
    if (run === 0) {
      const result = page.getByRole("dialog", { name: "ラン結果の内訳" });
      await expect(result).toBeVisible({ timeout: 30_000 });
      await result.getByRole("button", { name: "編成画面へ" }).click();
      await expect(warriorAbility).toContainText("踏ん張り");
      await page.reload();
      await page.evaluate(() => sessionStorage.removeItem("test-loadout"));
    }
  }
});

// #370: normal profile, not a test-preset URL. The exact same saved assignment
// is sent to the real worker on both starts and reproduces the Node Session.
test("Iolite's named assignment is saved and replays with the ordinary roster identity (#370/#319)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    const seen = new WeakSet<Worker>();
    Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
      if (!seen.has(this)) {
        seen.add(this);
        this.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
          if (event.data.type === "ended") {
            sessionStorage.setItem("iolite-end", JSON.stringify(event.data));
          }
        });
      }
      if (message.type === "start") {
        sessionStorage.removeItem("iolite-end");
        sessionStorage.setItem("iolite-adjutants", JSON.stringify(message.config.adjutants));
        post.call(this, { ...message, config: { ...message.config, speed: 60, seed: 2 } });
      } else {
        post.call(this, message);
      }
    };
  });
  await page.goto("/");
  const assignment = goddess(page, 1);
  await expect(assignment).toHaveText("アイオライト: OFF");
  await assignment.click();
  await expect(assignment).toHaveText("アイオライト: ON");
  await assignment.click();
  await expect(assignment).toHaveText("アイオライト: OFF");
  await assignment.click();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("g-iolite.profile")!));
  expect(saved).toEqual({
    schema_version: 6,
    stars: 0,
    opened: [],
    formation: {
      squad_jobs: ["warrior"],
      abilities: [],
      goddess_squads: [1],
      goddess_ids: ["iolite"],
    },
  });
  await page.reload();
  await expect(assignment).toHaveText("アイオライト: ON");
  await expect(assignment).toHaveAttribute("aria-pressed", "true");

  const run = runFromProfile(saved);
  const session = new Session({
    playMode: "normal",
    normalOrigin: normalOriginFromProfile(saved),
    seed: 2,
    setup: run.setup,
    adjutants: run.adjutants,
  });
  while (!session.over()) session.stepOnce();
  const expected = session.result();
  for (const width of [360, 412]) {
    await page.setViewportSize({ width, height: 640 });
    await expect(assignment).toHaveText("アイオライト: ON");
    await screen(page).getByRole("button", { name: "ランを始める" }).click();
    await expect(page.getByRole("button", { name: /^アイオライト: ON/ })).toBeVisible();
    const result = page.getByRole("dialog", { name: "ラン結果の内訳" });
    await expect(result).toBeVisible({ timeout: 30_000 });
    const { adjutants, end } = await page.evaluate(() => ({
      adjutants: JSON.parse(sessionStorage.getItem("iolite-adjutants")!),
      end: JSON.parse(sessionStorage.getItem("iolite-end")!) as Extract<
        WorkerResponse,
        { type: "ended" }
      >,
    }));
    expect(adjutants).toEqual(runFromProfile(saved).adjutants);
    expect(end.result).toEqual(expected);
    expect(end.replay).toEqual(session.replay());
    expect(replaySession(end.replay).result.hash).toBe(expected.hash);
    await result.getByRole("button", { name: "編成画面へ" }).click();
  }
});

test("Snipe explains its all-Hikui targets from the formation screen (#205)", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.addInitScript(() => {
    localStorage.setItem(
      "g-iolite.profile",
      JSON.stringify({
        schema_version: 2,
        stars: 5000,
        opened: [
          "squads_2",
          "squads_3",
          "squads_4",
          "squad_limit_up_1",
          "squad_limit_up_2",
          "job_archer",
        ],
        formation: null,
      }),
    );
  });
  await page.goto("/");
  const dialog = screen(page);
  const item = dialog.locator('[data-item="ability_snipe"]');
  await expect(
    item.getByText("闇だまり・灯喰い全型へのダメージ2倍", { exact: true }),
  ).toBeVisible();
  await item.getByRole("button", { name: "アビリティ：狙い撃ち を開ける", exact: true }).click();
  await dialog.getByRole("combobox", { name: "部隊1の職", exact: true }).selectOption("archer");
  const ability = dialog.locator("#formation-active-ability-archer");
  await expect(ability).toContainText("狙い撃ち");
  await expect(dialog.getByRole("combobox", { name: /アビリティ/ })).toHaveCount(0);
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  const box = (await ability.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(360);
});

test("ordinary goddess purchase, shared assignment and compact growth persist (#319)", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.addInitScript(() => {
    if (sessionStorage.getItem("goddess319-seeded") !== null) return;
    sessionStorage.setItem("goddess319-seeded", "1");
    localStorage.setItem(
      "g-iolite.profile",
      JSON.stringify({
        schema_version: 4,
        stars: 200000,
        opened: [
          "squads_2",
          "squads_3",
          "squads_4",
          "squad_limit_up_1",
          "squad_limit_up_2",
          "squad_limit_up_3",
          "squad_limit_up_4",
          "income_up_1",
          "income_up_2",
        ],
        formation: null,
      }),
    );
  });
  await page.goto("/");
  const dialog = screen(page);
  await expect(dialog.locator('[data-item^="goddess_"]')).toHaveCount(0);
  await expect(
    dialog.getByText("同じ女神を複数部隊に担当させると、手数を共有します。", { exact: true }),
  ).toBeVisible();
  const disclosure = dialog.locator("#formation-goddess-disclosure");
  await expect(disclosure).toContainText("購入可 5件・共通1含む");
  await disclosure.click();
  const selected = dialog.locator("#formation-goddess-chart");
  await expect(selected.locator("option")).toHaveCount(9);
  await expect(selected.locator('option[value="selenite"]')).toContainText("未開放・前提あり");
  await expect(selected.locator('option[value="iolite"]')).toContainText(
    "手数:購入可／反応:購入可",
  );
  await selected.selectOption("selenite");
  const buy = (id: string) => dialog.locator(`[data-item="${id}"]`).getByRole("button");
  await expect(buy("goddess_selenite")).toBeDisabled();
  await expect(dialog.locator(".goddess-chart [data-item]")).toHaveCount(3);
  await buy("goddess_rank_2").click();
  await expect(disclosure).toContainText("購入可 8件・共通1含む");
  await expect(selected.locator('option[value="selenite"]')).toContainText(
    "未開放・次 MP 10000・購入可",
  );
  await buy("goddess_selenite").click();
  await expect(disclosure).toContainText("購入可 9件・共通1含む");
  await expect(selected.locator('option[value="selenite"]')).toContainText(
    "手数:購入可／反応:購入可",
  );
  await expect(dialog.locator(".goddess-chart [data-item]")).toHaveCount(5);
  await buy("goddess_level_selenite_capacity_1").click();
  await expect(dialog.locator('[data-item="goddess_level_selenite_capacity_1"]')).toHaveCount(0);
  await expect(buy("goddess_level_selenite_capacity_2")).toBeEnabled();
  await expect(buy("goddess_level_selenite_reaction_1")).toBeEnabled();
  await expect(dialog.locator(".goddess-chart").getByText("手数 Lv1/3・反応 Lv0/3")).toBeVisible();

  for (const squad of [1, 2]) {
    const picker = dialog.locator(`#formation-goddess-${squad}`);
    await picker.selectOption("selenite");
    const toggle = dialog.locator(`#formation-goddess-toggle-${squad}`);
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
  }
  // OFF leaves the assignment; null removes it and forbids enabling.
  await dialog.locator("#formation-goddess-toggle-1").click();
  await dialog.locator("#formation-goddess-2").selectOption("");
  await expect(dialog.locator("#formation-goddess-toggle-2")).toBeDisabled();
  await expect(dialog.locator("#formation-goddess-toggle-2")).toHaveText("担当なし");
  await page.reload();
  await expect(dialog.locator("#formation-goddess-1")).toHaveValue("selenite");
  await expect(dialog.locator("#formation-goddess-toggle-1")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(dialog.locator("#formation-goddess-2")).toHaveValue("");
  await expect(dialog.locator("#formation-goddess-toggle-2")).toBeDisabled();
  await disclosure.click();
  await selected.selectOption("selenite");
  await expect(dialog.locator(".goddess-chart").getByText("手数 Lv1/3・反応 Lv0/3")).toBeVisible();
  for (const width of [360, 412, 1280]) {
    await page.setViewportSize({ width, height: 640 });
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    for (const control of [
      selected,
      disclosure,
      dialog.locator("#formation-goddess-1"),
      dialog.locator("#formation-goddess-toggle-1"),
    ]) {
      await control.scrollIntoViewIfNeeded();
      const box = (await control.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(40);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
  }
});
