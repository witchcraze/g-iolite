import {
  EV_ADV_HIT,
  EV_ADV_HIT_NEST,
  EV_DOWN,
  EV_ENEMY_HIT,
  EV_KILL,
  EV_NEST_DESTROY,
  EV_ULTIMATE_HIT_NEST,
  EV_ULTIMATE_HEAL,
} from "@g-iolite/core";
import {
  Session,
  resolveSetupPreset,
  type SessionEvent,
  type SessionStepReport,
} from "@g-iolite/session";
import { expect, test, type Page } from "@playwright/test";
import {
  drawAt,
  onScreen,
  shown,
  startRender,
  tickMessage,
  type DrawnFrame,
  type DrawnObject,
} from "./renderProbe.js";

const SEED = 1;
const WARRIOR = 0x60a5fa;
const ARCHER = 0x4ade80;
const MAGE = 0xa78bfa;
const PRIEST = 0xfde047;
const DOWNED = 0x475569;
const ENEMY = 0xf87171;
const DAMAGE = 0xfef3c7;
const DAMAGE_TAKEN = 0xff8080;
const AREA = 0xc4b5fd;
const RANGED = 0xbbf7d0;
const MELEE = 0xffffff;
const ENEMY_MELEE = 0xfca5a5;
const ENEMY_FALL = 0xfda4af;
const FRIENDLY_FALL = 0x93c5fd;
const SQUAD_1 = 0x38bdf8;

const FULL = resolveSetupPreset("default");
const FIRST = resolveSetupPreset("first_state");
const GODDESS = { kind: "goddess" } as const;

/** These actual seed-1 ticks cover mage, archer and melee strikes with deaths (#131). */
const BATTLE = [
  { tick: 2406, job: "mage", tint: AREA, amount: 200 },
  { tick: 2483, job: "archer", tint: RANGED, amount: 187 },
  { tick: 2504, job: "warrior", tint: MELEE, amount: 225 },
] as const;

function pairsAt(
  session: Session,
  ticks: readonly number[],
): { previous: SessionStepReport; current: SessionStepReport }[] {
  const result: { previous: SessionStepReport; current: SessionStepReport }[] = [];
  let previous = session.stepOnce();
  while (previous.tick < ticks.at(-1)!) {
    const current = session.stepOnce();
    if (ticks.includes(current.tick)) result.push({ previous, current });
    previous = current;
  }
  return result;
}

const battlePairs = () =>
  pairsAt(
    new Session({
      seed: SEED,
      setup: FULL,
      adjutants: { 1: GODDESS, 2: GODDESS, 3: GODDESS, 4: GODDESS },
    }),
    BATTLE.map((battle) => battle.tick),
  );

const hasPaint = (object: DrawnObject, color: number, action?: string): boolean =>
  object.paint.some((p) => p.color === color && (action === undefined || p.action === action));

const paths = (object: DrawnObject) =>
  object.paint.flatMap((p) => p.paths.map((path) => path.action));

const renderedRadius = (shape: DrawnObject, frame: DrawnFrame): number =>
  shape.scaleX * 100 * frame.world.scale;

function expectLayers(frame: DrawnFrame): void {
  // Ground and darkness below routes/nests/orders/apex; falls/enemies under
  // adventurers, effects above the bodies, and the HP bars and numbers on top.
  // Contents at these positions are checked separately, not just the types.
  expect(frame.layers.map((layer) => layer.kind)).toEqual([
    "sprite",
    "graphics",
    "sprite",
    "graphics",
    "graphics",
    "graphics",
    "graphics",
    "container",
    "container",
    "container",
    "container",
    "graphics",
    "container",
  ]);
  expect(frame.layers.every((layer) => layer.visible && layer.renderable && layer.alpha > 0)).toBe(
    true,
  );
}

function pageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

for (const [preset, gold] of [
  ["jobs_silver_ultimate", false],
  ["jobs_gold_ultimate", true],
] as const) {
  test(`${preset}: actual Pixi stage distinguishes the four ultimate families and rank (#157)`, async ({
    page,
  }) => {
    const errors = pageErrors(page);
    await startRender(page, `/?mode=debug&seed=1&setup=${preset}`);
    const session = new Session({
      seed: SEED,
      setup: resolveSetupPreset(preset),
      playMode: "debug",
    });
    const tick = session.stepOnce();
    const nest = tick.view.nests[0]!;
    const adv = tick.view.adventurers[0]!;
    // Fixed target-event fixture for presentation only; the real command/Worker test
    // exercises actual core casts. No synthetic result or game rule is shipped.
    const events = [1, 2, 3, 4].map<SessionEvent>((squad) => ({
      tick: tick.tick,
      kind: squad === 4 ? EV_ULTIMATE_HEAL : EV_ULTIMATE_HIT_NEST,
      v1: squad,
      v2: squad === 4 ? adv.id : nest.id,
      v3: 1,
    }));
    const frame = await drawAt(page, 3000, tickMessage({ ...tick, events }));
    expectLayers(frame);
    const effects = shown(frame.layers[10]!);
    expect(effects).toHaveLength(gold ? 12 : 8);
    const family = (number: number) =>
      effects.slice(number * (gold ? 3 : 2) + (gold ? 1 : 0), (number + 1) * (gold ? 3 : 2));
    expect(family(0).map((e) => e.rotation)).toEqual([Math.PI / 4, -Math.PI / 4]);
    expect(family(1).map(paths)).toEqual([["poly"], ["circle"]]);
    expect(family(2).map(paths)).toEqual([["circle"], ["circle"]]);
    expect(family(3).map(paths)).toEqual([["rect"], ["rect"]]);
    expect(family(3)[0]!.scaleX / family(3)[0]!.scaleY).toBeCloseTo(0.25);
    expect(family(3)[1]!.scaleY / family(3)[1]!.scaleX).toBeCloseTo(0.25);
    if (gold) {
      for (const i of [0, 3, 6, 9]) expect(paths(effects[i]!)).toEqual(["circle"]);
    }
    expect(shown((await drawAt(page, 3650)).layers[10]!)).toEqual([]);
    expect(errors).toEqual([]);
  });
}

for (const [name, viewport, minRadius] of [
  ["desktop", { width: 1280, height: 720 }, 10.5],
  ["phone", { width: 360, height: 640 }, 10.5 * 0.75],
] as const) {
  test(`${name}: fixed initial and downed Views show a legible warrior, ring and guild`, async ({
    page,
  }) => {
    const errors = pageErrors(page);
    await page.setViewportSize(viewport);
    await startRender(page, "/?mode=debug&seed=1&setup=first_state&debug");
    const session = new Session({ seed: SEED, setup: FIRST });
    const start = await page.evaluate(() => window.e2eRender.started!.view);
    expect(start).toEqual(session.view());
    expect(start.tick).toBe(0);
    const frame = await drawAt(page, 2000);
    expectLayers(frame);
    expect(frame.screen).toEqual(viewport);
    // The initial View has one alive warrior standing at the guild. Its
    // selected ring precedes the actual baked sword figure.
    const figures = shown(frame.layers[9]!);
    expect(figures).toHaveLength(2);
    const [ring, warrior] = figures as [DrawnObject, DrawnObject];
    expect(warrior.kind).toBe("shape");
    expect(warrior.paint).toEqual([
      {
        action: "fill",
        color: WARRIOR,
        alpha: 1,
        width: null,
        paths: [{ action: "circle", data: [0, 0, 100, null] }],
      },
      {
        action: "stroke",
        color: 0xf8fafc,
        alpha: 1,
        width: 16,
        paths: [{ action: "circle", data: [0, 0, 100, null] }],
      },
      {
        action: "stroke",
        color: 0x0f172a,
        alpha: 1,
        width: 20,
        paths: [
          { action: "moveTo", data: [-42, 42] },
          { action: "lineTo", data: [48, -48] },
          { action: "moveTo", data: [-46, 4] },
          { action: "lineTo", data: [-4, 46] },
        ],
      },
    ]);
    expect(warrior.alpha).toBe(1);
    expect(warrior.tint).toBe(0xffffff);
    expect(renderedRadius(warrior, frame)).toBeGreaterThanOrEqual(minRadius - 0.001);
    expect(ring.tint).toBe(SQUAD_1);
    expect(paths(ring)).toEqual(["circle"]);
    expect(ring.scaleX / warrior.scaleX).toBeCloseTo(1.35);
    expect({ x: ring.x, y: ring.y }).toEqual({ x: warrior.x, y: warrior.y });

    const { guild } = start;
    const r = warrior.scaleX * 100;
    // The solitary figure stands beside, not over the house (#301). Its place
    // is one house radius (2.2 figures) plus its own radius from the guild.
    expect(Math.hypot(warrior.x - guild.x, warrior.y - guild.y)).toBeCloseTo(3.2 * r);
    expect(warrior.x).toBeLessThan(guild.x);
    expect(warrior.y).toBeLessThan(guild.y);
    const at = onScreen(frame, warrior);
    const news = (await page.locator(".info-lasting").boundingBox())!;
    const controls = (await page.locator("#control-panel").boundingBox())!;
    expect(at.x - minRadius).toBeGreaterThan(0);
    expect(at.x + minRadius).toBeLessThan(viewport.width);
    expect(at.y - minRadius).toBeGreaterThan(news.y + news.height);
    expect(at.y + minRadius).toBeLessThan(controls.y);
    expect(hasPaint(frame.layers[4]!, 0x38bdf8, "fill")).toBe(true); // house roof
    expect(hasPaint(frame.layers[11]!, 0x4ade80, "fill")).toBe(true); // guild HP
    expect(frame.layers[5]!.paint).toEqual([]); // arrived, so no order mark over the fight
    for (const layer of [7, 8, 10, 12]) expect(shown(frame.layers[layer]!)).toEqual([]);
    expect(await drawAt(page, 2000)).toEqual(frame);

    // On this very same seed the first warrior falls at tick 168. The absence
    // of a blue live figure at that time is correct, not a rendering failure.
    const [{ previous, current }] = pairsAt(session, [168]) as [
      { previous: SessionStepReport; current: SessionStepReport },
    ];
    expect(previous.view.adventurers[0]!.downed).toBe(false);
    expect(current.view.adventurers[0]!.downed).toBe(true);
    expect(current.events.some((ev) => ev.kind === EV_DOWN)).toBe(true);
    await drawAt(page, 3000, tickMessage(previous, true));
    await drawAt(page, 4000, tickMessage(current));
    const fallen = await drawAt(page, 4170);
    const bodies = shown(fallen.layers[9]!);
    expect(bodies).toHaveLength(1);
    expect(hasPaint(bodies[0]!, DOWNED, "fill")).toBe(true);
    expect(hasPaint(bodies[0]!, WARRIOR, "fill")).toBe(false);
    expect(bodies[0]!.alpha).toBeCloseTo(0.75);
    expect(shown(fallen.layers[7]!).some((shape) => shape.tint === FRIENDLY_FALL)).toBe(true);
    expect(errors).toEqual([]);
  });

  test(`${name}: fixed live battle snapshots draw attacks, falls and rising damage`, async ({
    page,
  }) => {
    const errors = pageErrors(page);
    await page.setViewportSize(viewport);
    await startRender(page, "/?mode=debug&seed=1&setup=default");
    const pairs = battlePairs();
    expect(pairs.map((pair) => pair.current.tick)).toEqual(BATTLE.map((battle) => battle.tick));
    for (const [index, { previous, current }] of pairs.entries()) {
      const { job, tint, amount } = BATTLE[index]!;
      const hit = current.events.find(
        (ev) =>
          ev.kind === EV_ADV_HIT &&
          current.view.adventurers.find((a) => a.id === ev.v1)?.job === job,
      );
      expect(hit?.v3).toBe(amount);
      const killed = current.events.filter((ev) => ev.kind === EV_KILL);
      expect(killed).toHaveLength(1);
      expect(killed[0]!.v1).toBe(hit!.v2);
      const time = 4000 + index * 4000;
      await drawAt(page, time - 1600, tickMessage(previous, true));
      const resting = await drawAt(page, time - 100); // settle the camera before the single tick
      if (index === 0) {
        // This real View has five adventurers from all four squads stacked
        // at exactly the same guild position. Their draw centers must spread,
        // and the two squad-1 rings precede those two members.
        expect(previous.view.adventurers.map((a) => a.pos)).toEqual(
          Array.from({ length: 5 }, () => previous.view.guild),
        );
        const figures = shown(resting.layers[9]!);
        const jobColors = [WARRIOR, ARCHER, MAGE, PRIEST];
        const bodies = figures.filter((f) => jobColors.some((c) => hasPaint(f, c, "fill")));
        expect(bodies.map((f) => jobColors.find((c) => hasPaint(f, c, "fill")))).toEqual([
          WARRIOR,
          ARCHER,
          ARCHER,
          MAGE,
          PRIEST,
        ]);
        expect(figures.filter((f) => f.tint === SQUAD_1)).toHaveLength(2);
        expect(paths(bodies[1]!)).toContain("quadraticCurveTo"); // bow
        expect(paths(bodies[3]!)).toContain("poly"); // star
        expect(paths(bodies[4]!)).toContain("lineTo"); // cross
        for (const [i, a] of bodies.entries()) {
          for (const b of bodies.slice(i + 1)) {
            expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(a.scaleX * 100);
          }
        }

        // Actual UI selection changes the rendered ring, not only the HTML.
        await page.getByRole("button", { name: /^部隊3・/ }).click();
        const selected = shown((await drawAt(page, time - 100)).layers[9]!);
        const ring = selected.find((f) => f.tint === 0xc084fc)!;
        const mage = selected.find((f) => hasPaint(f, MAGE, "fill"))!;
        expect(ring).toBeDefined();
        expect({ x: ring.x, y: ring.y }).toEqual({ x: mage.x, y: mage.y });
        expect(selected.filter((f) => f.tint === SQUAD_1)).toEqual([]);
        await page.getByRole("button", { name: /^部隊1・/ }).click();
      }
      const live = await drawAt(page, time, tickMessage(current));
      const early = await drawAt(page, time + 40);
      // The guild/nest flash is drawn before the figures prune expired
      // combat effects. Cross its 160 ms expiry in its own fixed frame.
      await drawAt(page, time + 160);
      const landed = await drawAt(page, time + 170);
      expectLayers(landed);
      // One drawn enemy per living enemy. The fallen enemy is on the distinct
      // death layer, not lost or drawn twice among those still standing.
      const enemies = shown(landed.layers[8]!);
      expect(enemies).toHaveLength(current.view.enemies.length);
      const normal = enemies.find(
        (enemy) => hasPaint(enemy, ENEMY, "stroke") && paths(enemy).includes("circle"),
      )!;
      expect(normal).toBeDefined();
      expect(normal.tint).toBe(0xffffff);
      expect(normal.alpha).toBe(1);
      expect(paths(normal).filter((shape) => shape === "poly")).toHaveLength(4); // horns and eyes
      expect(renderedRadius(normal, landed)).toBeGreaterThanOrEqual(
        7.5 * (minRadius / 10.5) - 0.001,
      );

      const attackEarly = shown(early.layers[10]!).find((attack) => attack.tint === tint)!;
      const attacksLate = shown(landed.layers[10]!).filter((attack) => attack.tint === tint);
      expect(attackEarly).toBeDefined();
      expect(attacksLate.length).toBeGreaterThan(0);
      if (job === "mage") {
        // Flying disc becomes an expanding filled disc plus a separate ring.
        expect(paths(attackEarly)).toEqual(["circle"]);
        expect(attacksLate).toHaveLength(2);
        expect(attacksLate[0]!.paint[0]!.action).toBe("fill");
        expect(attacksLate[1]!.paint[0]!.action).toBe("stroke");
        expect(attacksLate[0]!.scaleX).toBeGreaterThan(attackEarly.scaleX);
        expect(attacksLate[0]!.alpha).toBeLessThan(attackEarly.alpha);
      } else if (job === "archer") {
        expect(paths(attackEarly)).toEqual(["rect", "poly"]); // shaft and arrowhead
        expect(
          Math.hypot(attacksLate[0]!.x - attackEarly.x, attacksLate[0]!.y - attackEarly.y),
        ).toBeGreaterThan(10);
        expect(attacksLate[0]!.alpha).toBeLessThan(attackEarly.alpha);
      } else {
        // Both the player's white slash and the enemy's red slash are visible.
        expect(paths(attackEarly)).toEqual(["moveTo", "quadraticCurveTo", "quadraticCurveTo"]);
        expect(attacksLate[0]!.rotation).not.toBe(attackEarly.rotation);
        expect(attacksLate[0]!.scaleX).toBeGreaterThan(attackEarly.scaleX);
        expect(shown(landed.layers[10]!).some((attack) => attack.tint === ENEMY_MELEE)).toBe(true);
        const damage = current.events.find((ev) => ev.kind === EV_ENEMY_HIT)!;
        expect(
          shown(landed.layers[12]!).some(
            (number) => number.tint === DAMAGE_TAKEN && number.text === String(damage.v3),
          ),
        ).toBe(true);
      }

      const findNumber = (frame: DrawnFrame) =>
        shown(frame.layers[12]!).find(
          (number) => number.tint === DAMAGE && number.text === String(amount),
        );
      const before = findNumber(early)!;
      const after = findNumber(landed)!;
      expect(before).toBeDefined();
      expect(after).toBeDefined();
      expect(after.kind).toBe("text");
      expect(after.y).toBeLessThan(before.y); // rises
      expect(32 * after.scaleX * landed.world.scale).toBeGreaterThanOrEqual(
        1.45 * minRadius - 0.001,
      );

      const [deathRing, body] = shown(landed.layers[7]!) as [DrawnObject, DrawnObject];
      expect(shown(landed.layers[7]!)).toHaveLength(2);
      expect(deathRing.tint).toBe(ENEMY_FALL);
      // The selected hit killed this enemy. Its attack has reached the
      // actual drawn place of that enemy, where the damage number rises.
      expect({ x: attacksLate[0]!.x, y: attacksLate[0]!.y }).toEqual({
        x: deathRing.x,
        y: deathRing.y,
      });
      expect(after.x).toBe(deathRing.x);
      expect(after.y).toBeLessThan(deathRing.y);
      expect(deathRing.alpha).toBeCloseTo(1 - 170 / 600);
      expect(deathRing.scaleX).toBeGreaterThan(shown(live.layers[7]!)[0]!.scaleX);
      expect(body.y).toBeGreaterThan(deathRing.y);
      expect(body.alpha).toBeCloseTo(deathRing.alpha);
      expect(await drawAt(page, time + 170)).toEqual(landed);

      const attackOver = await drawAt(page, time + 260);
      expect(shown(attackOver.layers[10]!)).toEqual([]);
      const fading = await drawAt(page, time + 550);
      const fadedNumber = findNumber(fading)!;
      expect(fadedNumber.alpha).toBeCloseTo(2 - (2 * 550) / 700);
      expect(shown((await drawAt(page, time + 600)).layers[7]!)).toEqual([]);
      expect(shown((await drawAt(page, time + 700)).layers[12]!)).toEqual([]);
    }
    expect(errors).toEqual([]);
  });
}

test("a selected squad's drawn destination mark disappears when its real move arrives", async ({
  page,
}) => {
  await startRender(page, "/?mode=debug&seed=1&setup=first_state");
  const session = new Session({ seed: SEED, setup: FIRST });
  const { guild } = session.view();
  const target = { x: guild.x + 1200, y: guild.y };
  expect(session.enqueue({ type: "move", squad: 1, point: target }).queued).toBe(true);
  const moving = session.stepOnce();
  expect(moving.tick).toBe(1);
  expect(moving.view.squads[0]!.point).toEqual(target);
  const frame = await drawAt(page, 2000, tickMessage(moving));
  const marks = frame.layers[5]!;
  expect(marks.kind).toBe("graphics");
  expect(
    marks.paint.some(
      (p) =>
        p.action === "stroke" &&
        p.color === SQUAD_1 &&
        p.width === 44 &&
        p.paths.some(
          (path) =>
            path.action === "circle" &&
            path.data[0] === target.x &&
            path.data[1] === target.y &&
            path.data[2] === 340,
        ),
    ),
  ).toBe(true);
  expect(
    marks.paint.some(
      (p) =>
        p.action === "stroke" &&
        p.color === SQUAD_1 &&
        p.paths.some(
          (path) =>
            path.action === "moveTo" && path.data[0] === guild.x && path.data[1] === guild.y,
        ) &&
        p.paths.some(
          (path) =>
            path.action === "lineTo" && path.data[0] === target.x && path.data[1] === target.y,
        ),
    ),
  ).toBe(true);
  let arrived = moving;
  while (arrived.tick < 39) arrived = session.stepOnce();
  const adventurer = arrived.view.adventurers[0]!;
  expect(adventurer.downed).toBe(false);
  expect(Math.hypot(adventurer.pos.x - target.x, adventurer.pos.y - target.y)).toBeLessThan(340);
  const noMark = await drawAt(page, 3000, tickMessage(arrived, true));
  expect(noMark.layers[5]!.paint).toEqual([]);
});

test("hidden single ticks advance the View and streetlights without replaying combat (#351)", async ({
  page,
}) => {
  const errors = pageErrors(page);
  await startRender(page, "/?mode=debug&seed=1&setup=default&debug");
  const session = new Session({
    seed: SEED,
    setup: FULL,
    adjutants: { 1: GODDESS, 2: GODDESS, 3: GODDESS, 4: GODDESS },
  });
  // With sequential deployment (#388), seed 1 attacks the first nest at
  // 665, destroys it at 674, then lands a visible hit and kill at 683/688.
  // Deliver every intermediate tick while hidden, not a synthetic jump.
  const pairs = pairsAt(session, [...Array.from({ length: 11 }, (_, i) => 665 + i), 683, 688]);
  const hit = pairs[0]!;
  const hidden = pairs.slice(1, 11);
  const destroyed = hidden[8]!;
  const after = hidden[9]!;
  const nextHit = pairs[11]!;
  const delayedEvent = pairs[12]!;
  const nest = destroyed!.previous.view.nests.find((n) =>
    destroyed!.current.events.some((ev) => ev.kind === EV_NEST_DESTROY && ev.v1 === n.id),
  )!;
  expect(nest).toBeDefined();
  expect(hit!.current.events.some((ev) => ev.kind === EV_ADV_HIT_NEST && ev.v2 === nest.id)).toBe(
    true,
  );
  expect(destroyed!.current.view.nests_destroyed).toBe(1);
  expect(nextHit!.current.events.some((ev) => ev.kind === EV_ADV_HIT)).toBe(true);
  await drawAt(page, 3000, tickMessage(hit!.previous, true));
  const before = await drawAt(page, 4000, tickMessage(hit!.current));
  expect(shown(before.layers[10]!).length).toBeGreaterThan(0);
  expect(shown(before.layers[12]!).length).toBeGreaterThan(0);

  // Headless browser focus is implementation-dependent. Drive the real
  // visibility handler and RunClient using a controlled document state.
  await page.evaluate(
    async (ticks) => {
      const probe = window.e2eRender;
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
      for (const tick of ticks) {
        probe.nowMs += 20;
        probe.worker!.dispatchEvent(new MessageEvent("message", { data: tick }));
        await probe.step(false);
      }
    },
    hidden.map(({ current }) => tickMessage(current)),
  );
  // All single-tick messages must reach RunClient and update the HUD despite
  // no rendering. Restore before even the original flash/fall/number expires.
  await expect(page.getByRole("group", { name: "TP（灯火）" }).locator(".info-value")).toHaveText(
    String(after!.current.view.loot),
  );
  await expect(page.locator("#debug-panel .hud-value").first()).toHaveText("01:07.5");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const resumed = await drawAt(page, 4200);
  for (const layer of [7, 10, 12]) expect(shown(resumed.layers[layer]!)).toEqual([]);
  expect(shown(resumed.layers[8]!)).toHaveLength(after!.current.view.enemies.length);
  // The destroyed nest instead leaves its permanent light in the actual mask.
  const light = await page.evaluate(() => window.e2eRender.ground([]).light);
  const terrain = await page.evaluate(() => window.e2eRender.started!.terrain);
  const rate = light.size / (terrain.size * terrain.cell);
  const site = light.holes.at(-1)!;
  expect(site[0]! + site[2]! / 2).toBeCloseTo((nest.pos.x - terrain.origin) * rate);
  expect(site[1]! + site[3]! / 2).toBeCloseTo((nest.pos.y - terrain.origin) * rate);
  expect(site[2]).toBeCloseTo(1600 * rate);

  // Normal visible attacks still appear on the next real single-tick hit.
  await drawAt(page, 5000, tickMessage(nextHit!.previous, true));
  const next = await drawAt(page, 6000, tickMessage(nextHit!.current));
  expect(shown(next.layers[10]!).length).toBeGreaterThan(0);
  expect(shown(next.layers[12]!).length).toBeGreaterThan(0);

  // A short hide/show without any intervening Worker message must still
  // discard already visible combat; the visibility handler itself does that.
  await page.evaluate(() => {
    for (const value of [true, false]) {
      Object.defineProperty(document, "hidden", { configurable: true, value });
      document.dispatchEvent(new Event("visibilitychange"));
    }
  });
  const noTick = await drawAt(page, 6020);
  for (const layer of [7, 10, 12]) expect(shown(noTick.layers[layer]!)).toEqual([]);

  // The document can already be hidden when a Worker message is handled,
  // before the visibility listener executes. The snapshot path must check too.
  await drawAt(page, 7000, tickMessage(delayedEvent!.previous, true));
  expect(delayedEvent!.current.events.some((ev) => ev.kind === EV_KILL)).toBe(true);
  await page.evaluate(async (tick) => {
    const probe = window.e2eRender;
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    probe.nowMs = 7100;
    probe.worker!.dispatchEvent(new MessageEvent("message", { data: tick }));
    await probe.step(false);
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    document.dispatchEvent(new Event("visibilitychange"));
  }, tickMessage(delayedEvent!.current));
  const delayed = await drawAt(page, 7100);
  for (const layer of [7, 10, 12]) expect(shown(delayed.layers[layer]!)).toEqual([]);
  expect(shown(delayed.layers[8]!)).toHaveLength(delayedEvent!.current.view.enemies.length);
  expect(errors).toEqual([]);
});
