import {
  Session,
  applyNormalRunResult,
  openForNextRun,
  normalOriginFromProfile,
  readProfile,
  runFromProfile,
  normalRunStars,
  type CommandInput,
  type SavedProfile,
  type WorkerRequest,
  type WorkerResponse,
} from "@g-iolite/session";
import { expect, test } from "@playwright/test";

const SEED = 2;
const SAVE_KEY = "g-iolite.profile";
// A save written before this presentation change (schema and key names stay the same).
const START_SAVE: SavedProfile = { schema_version: 2, stars: 3, opened: [], formation: null };
const OLD_LABELS = /ともしび|星章|戦利品|名声/;

type Ended = Extract<WorkerResponse, { type: "ended" }>;
type Ack = Extract<WorkerResponse, { type: "command_ack" }>;

declare global {
  interface Window {
    e2eResourceRun: { commands: CommandInput[]; acks: Ack[]; ended: Ended[] };
  }
}

/** Keep the real Worker at tick zero until the player buys and changes speed. */
function hookResourceRun({ save, seed }: { save: SavedProfile; seed: number }): void {
  if (localStorage.getItem("g-iolite.profile") === null) {
    localStorage.setItem("g-iolite.profile", JSON.stringify(save));
  }
  const trace: Window["e2eResourceRun"] = (window.e2eResourceRun = {
    commands: [],
    acks: [],
    ended: [],
  });
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
    if (message.type === "start") {
      this.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
        if (event.data.type === "command_ack") trace.acks.push(event.data);
        if (event.data.type === "ended") trace.ended.push(event.data);
      });
      post.call(this, { ...message, config: { ...message.config, seed, speed: 0.001 } });
    } else if (message.type === "set_speed") {
      post.call(this, { ...message, speed: 60 });
    } else {
      if (message.type === "command") trace.commands.push(message.command);
      post.call(this, message);
    }
  };
}

for (const viewport of [
  { width: 360, height: 640 },
  { width: 412, height: 780 },
]) {
  test.describe(`MP only on a ${viewport.width}px phone (#365)`, () => {
    test.use({ viewport, isMobile: true, hasTouch: true });

    test("an existing save opens two squads with MP, starts both and earns MP from the real Worker", async ({
      page,
    }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      await page.addInitScript(hookResourceRun, { save: START_SAVE, seed: SEED });
      await page.goto("/");
      const formation = page.getByRole("dialog", { name: "編成画面" });
      const balance = formation.getByRole("group", { name: "MP（メガミックポイント）" });
      await expect(balance).toHaveText("MP：3");
      await expect(balance).toHaveAccessibleDescription(
        "ランの結果で獲得し、編成画面で恒久開放に使う。",
      );
      await expect(formation.locator(".resource-help")).not.toContainText("TP（灯火）");
      await expect(formation.locator(".resource-help")).toContainText(
        "MP（メガミックポイント）：ランの結果で獲得し、編成画面で恒久開放に使う。",
      );
      expect(await formation.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
      const unlock = formation.locator('[data-item="squads_2"]');
      const unlockButton = unlock.getByRole("button", { name: "部隊の数：2つ を開ける" });
      await expect(unlock).toContainText("MP 3 で開けられる");
      await expect(unlockButton).toHaveAccessibleDescription("MP 3 で開けられる");
      await expect(formation.locator('[data-item="start_loot_up_1"]')).toHaveCount(0);
      await expect(formation.locator('[data-item="income_up_1"]')).toHaveCount(0);
      await expect(formation).not.toContainText(OLD_LABELS);
      await unlockButton.tap();
      await expect(balance).toHaveText("MP：0");
      const next = formation.locator('[data-item="squads_3"]');
      await expect(next).toContainText("MP 150・MPが足りない");
      await expect(next.getByRole("button", { name: /開ける/ })).toBeDisabled();
      const saved = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), SAVE_KEY);
      const imported = readProfile(JSON.stringify(START_SAVE));
      if (!imported.ok) throw new Error(JSON.stringify(imported.errors));
      const opened = openForNextRun(imported.value, "squads_2");
      expect(await saved()).toEqual(opened);
      await page.reload();
      await expect(balance).toHaveText("MP：0");
      expect(await saved()).toEqual(opened);

      // Real keyboard starts the run; real touch purchases on the phone. A keyboard
      // start has no pointer location for PressGuard's double-tap protection.
      await formation.getByRole("button", { name: "ランを始める" }).press("Enter");
      const info = page.getByLabel("状況");
      await expect(info.getByRole("group", { name: "TP（灯火）" })).toHaveCount(0);
      expect(await info.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
      const menu = page.getByRole("button", { name: "メニュー" });
      await menu.tap();
      await expect(page.locator(".control-menu .resource-help")).not.toContainText("TP（灯火）");
      await expect(page.locator(".control-menu .resource-help")).toContainText(
        "MP（メガミックポイント）",
      );
      await expect(page.locator(".control-menu")).toBeInViewport({ ratio: 1 });
      await menu.tap();

      const squad = page.getByRole("button", { name: /^部隊2・/ });
      await expect(squad).toHaveAccessibleName(/部隊2・.*1人/);
      await squad.tap();
      await expect(page.locator(".buy-btn:visible")).toHaveCount(0);
      await expect(page.locator(".ability-tp-btn:visible")).toHaveCount(0);
      expect(await page.evaluate(() => window.e2eResourceRun.commands)).toEqual([]);
      expect(await page.evaluate(() => window.e2eResourceRun.acks)).toEqual([]);
      await page.getByRole("button", { name: /^速さ/ }).tap();

      // Replay the exact same seed/setup/input independently of the browser UI.
      const run = runFromProfile(opened);
      const session = new Session({
        seed: SEED,
        setup: run.setup,
        adjutants: run.adjutants,
        playMode: "normal",
        normalOrigin: normalOriginFromProfile(opened),
      });
      while (!session.over()) session.advanceBy(60_000);
      const expected = session.result();
      const earned = normalRunStars(expected, session.replay())!;
      expect(earned.total).toBe(3);
      expect(earned.completion_bonus).toBe(2);
      const result = page.getByRole("dialog", { name: "ラン結果の内訳" });
      await expect(result).toBeVisible({ timeout: 30_000 });
      const [ended] = await page.evaluate(() => window.e2eResourceRun.ended);
      expect(ended!.result).toEqual(expected);
      expect(ended!.replay).toEqual(session.replay());
      await expect(result.getByText("残りTP", { exact: true })).toHaveCount(0);
      await expect(result.getByText("もらったMP", { exact: true }).locator("+ *")).toHaveText(
        `+${earned.total}`,
      );
      await expect(result.getByRole("heading", { name: "TPの内訳" })).toHaveCount(0);
      await expect(result.getByRole("heading", { name: "MP", exact: true })).toBeVisible();
      await expect(result.getByText("ラン完了ボーナス", { exact: true }).locator("+ *")).toHaveText(
        `+${earned.completion_bonus}`,
      );
      await expect(result).not.toContainText("TP（灯火）");
      await expect(
        result.getByText(
          "MP（メガミックポイント）：ランの結果で獲得し、編成画面で恒久開放に使う。",
          { exact: true },
        ),
      ).toBeVisible();
      await expect(result).not.toContainText(OLD_LABELS);
      expect(
        await result.locator(".modal-body").evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBe(0);
      const back = result.getByRole("button", { name: "編成画面へ" });
      await expect(back).toBeInViewport({ ratio: 1 });
      expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(40);
      await back.tap();
      await expect(balance).toHaveText(`MP：${earned.total}`);
      expect(await saved()).toEqual(applyNormalRunResult(opened, expected, session.replay()));
      expect(errors).toEqual([]);
    });
  });
}

test("a real rejected purchase names TP and exposes no old resource name (#365)", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: WorkerRequest): void {
      if (message.type === "start") {
        const setup = message.config.setup!;
        post.call(this, {
          ...message,
          config: {
            ...message.config,
            setup: { ...setup, tuning: { ...setup.tuning, start_loot: 0 } },
          },
        });
      } else post.call(this, message);
    };
  });
  await page.goto("/?mode=debug&seed=1&setup=first_state");
  const info = page.getByLabel("状況");
  await expect(info.getByRole("group", { name: "TP（灯火）" }).locator(".info-value")).toHaveText(
    "0",
  );
  const upgrade = page.getByRole("button", { name: /^強化/ });
  await expect(upgrade).toBeEnabled();
  await expect(upgrade).toHaveClass(/unaffordable/);
  await upgrade.click();
  await expect(info.getByText("TPが足りません", { exact: true })).toBeVisible();
  await expect(info).not.toContainText(OLD_LABELS);
});
