import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runSim } from "@g-iolite/core";
import {
  SESSION_REJECT_ADJUTANT_ACTIVE,
  Session,
  adjutantKindForPreset,
  SETUP_PRESET_NAMES,
  SessionWorkerHost,
  replaySession,
  resolveSetupPreset,
  type WorkerClock,
  type WorkerMessagePort,
  type WorkerRequest,
  type WorkerResponse,
} from "@g-iolite/session";
import { describe, expect, it } from "vitest";
import { RunClient, allAdjutantsOn, type ClientMessagePort } from "../src/client.js";
import { DEFAULT_CONTROL_BINDINGS, resolveKeyAction } from "../src/controls.js";
import { extractForecasts } from "../src/forecasts.js";
import { formatCentiLoot, formatGameTime, rejectReasonInfo, squadPower } from "../src/labels.js";
import { HudController } from "../src/hud.js";
import { NoticeLog } from "../src/log.js";
import { ResultModalController } from "../src/resultModal.js";
import { generateRunSeed, parseRunUrl } from "../src/url.js";

const HERE_UI = dirname(fileURLToPath(import.meta.url));

function createStructuredClonePortPair(): {
  clientPort: ClientMessagePort;
  workerPort: WorkerMessagePort;
} {
  const clientListeners = new Set<(event: { readonly data: unknown }) => void>();
  const workerListeners = new Set<(event: { readonly data: unknown }) => void>();

  const clientPort: ClientMessagePort = {
    postMessage(message: WorkerRequest) {
      const cloned = structuredClone(message);
      for (const listener of workerListeners) {
        listener({ data: cloned });
      }
    },
    addEventListener(_type, listener) {
      clientListeners.add(listener);
    },
    removeEventListener(_type, listener) {
      clientListeners.delete(listener);
    },
  };

  const workerPort: WorkerMessagePort = {
    postMessage(message: WorkerResponse) {
      const cloned = structuredClone(message);
      for (const listener of clientListeners) {
        listener({ data: cloned });
      }
    },
    addEventListener(_type, listener) {
      workerListeners.add(listener);
    },
    removeEventListener(_type, listener) {
      workerListeners.delete(listener);
    },
  };

  return { clientPort, workerPort };
}

class FakeWorkerClock implements WorkerClock {
  private nowMs = 0;
  private nextId = 1;
  private readonly intervals = new Map<number, { cb: () => void; ms: number }>();
  private readonly timeouts = new Map<number, () => void>();

  now(): number {
    return this.nowMs;
  }

  setInterval(cb: () => void, ms: number): number {
    const id = this.nextId++;
    this.intervals.set(id, { cb, ms });
    return id;
  }

  clearInterval(id: unknown): void {
    this.intervals.delete(id as number);
  }

  setTimeout(cb: () => void): number {
    const id = this.nextId++;
    this.timeouts.set(id, cb);
    return id;
  }

  clearTimeout(id: unknown): void {
    this.timeouts.delete(id as number);
  }

  step(deltaMs: number): void {
    this.nowMs += deltaMs;
    for (const entry of [...this.intervals.values()]) {
      entry.cb();
    }
    while (this.timeouts.size > 0) {
      const pending = [...this.timeouts.entries()];
      this.timeouts.clear();
      for (const [, cb] of pending) {
        cb();
      }
    }
  }
}

describe("URL parsing and run seed generation", () => {
  it("omits explicit seed by default and parses test ?seed= and ?setup= parameters", () => {
    expect(parseRunUrl("")).toEqual({
      explicitSeed: null,
      setupPreset: "default",
      seedWasInvalid: false,
      setupWasInvalid: false,
    });

    expect(parseRunUrl("?seed=42&setup=first_play")).toEqual({
      explicitSeed: 42,
      setupPreset: "first_play",
      seedWasInvalid: false,
      setupWasInvalid: false,
    });

    expect(parseRunUrl("?setup=first_state")).toEqual({
      explicitSeed: null,
      setupPreset: "first_state",
      seedWasInvalid: false,
      setupWasInvalid: false,
    });

    expect(parseRunUrl("?seed=abc&setup=unknown")).toEqual({
      explicitSeed: null,
      setupPreset: "default",
      seedWasInvalid: true,
      setupWasInvalid: true,
    });

    const generated = generateRunSeed();
    expect(Number.isSafeInteger(generated)).toBe(true);
    expect(generated).toBeGreaterThan(0);
  });

  it.each(SETUP_PRESET_NAMES)("starts a run from ?setup=%s (#206)", (preset) => {
    const parsed = parseRunUrl(`?setup=${preset}`);
    expect(parsed).toEqual({
      explicitSeed: null,
      setupPreset: preset,
      seedWasInvalid: false,
      setupWasInvalid: false,
    });
    expect(parseRunUrl(`?setup=${preset.toUpperCase()}`).setupPreset).toBe(preset);

    const setup = resolveSetupPreset(parsed.setupPreset);
    const { clientPort, workerPort } = createStructuredClonePortPair();
    const clock = new FakeWorkerClock();
    const host = new SessionWorkerHost(workerPort, clock);
    const client = new RunClient(clientPort, {}, adjutantKindForPreset(parsed.setupPreset));
    client.start({ seed: 1, setup });
    client.setAllAdjutants(true);
    for (let i = 0; i < 100; i++) {
      clock.step(100);
    }

    const state = client.getState();
    expect(state.error).toBeNull();
    expect(state.status).toBe("running");
    expect(state.tick).toBeGreaterThan(0);
    expect(state.setup).toEqual(setup);
    expect(state.view!.squads).toHaveLength(setup.squad_jobs.length);
    expect(allAdjutantsOn(state)).toBe(true);
    client.dispose();
    host.dispose();
  });

  it("does not take the name of an object's built-in property for a setup (#206)", () => {
    for (const name of ["constructor", "tostring", "__proto__"]) {
      expect(parseRunUrl(`?setup=${name}`)).toMatchObject({
        setupPreset: "default",
        setupWasInvalid: true,
      });
    }
  });
});

describe("configurable keyboard controls and leveled notice log", () => {
  it("resolves default and customized key bindings", () => {
    expect(resolveKeyAction("1")).toEqual({ kind: "select_squad", squad: 1 });
    expect(resolveKeyAction("4")).toEqual({ kind: "select_squad", squad: 4 });
    expect(resolveKeyAction("M")).toEqual({ kind: "set_order_mode", mode: "move" });
    expect(resolveKeyAction("r")).toEqual({ kind: "set_order_mode", mode: "run" });
    expect(resolveKeyAction("u")).toEqual({ kind: "toggle_upgrade" });
    expect(resolveKeyAction("g")).toEqual({ kind: "gather_guild" });
    expect(resolveKeyAction("a")).toEqual({ kind: "toggle_squad_adjutant" });
    expect(resolveKeyAction("A", DEFAULT_CONTROL_BINDINGS, { shiftKey: true })).toEqual({
      kind: "toggle_all_adjutants",
    });
    expect(resolveKeyAction("z")).toBeNull();

    const custom = { ...DEFAULT_CONTROL_BINDINGS, runModeKey: "x" };
    expect(resolveKeyAction("x", custom)).toEqual({ kind: "set_order_mode", mode: "run" });
  });

  it("filters entries by log level and preserves newest-first order", () => {
    const log = new NoticeLog(10);
    log.push("info", 10, "移動指示");
    log.push("warn", 20, "ともしびが足りません");
    log.push("error", 30, "手数の上限に達しました");

    expect(log.visibleEntries().map((e) => e.level)).toEqual(["error", "warn", "info"]);

    log.setLevelVisible("info", false);
    expect(log.visibleEntries().map((e) => e.level)).toEqual(["error", "warn"]);

    log.toggleLevel("warn");
    expect(log.visibleEntries().map((e) => e.level)).toEqual(["error"]);
    expect(log.allEntries()).toHaveLength(3);
  });
});

describe("RunClient playable commands, rejections, forecasts, and replay determinism", () => {
  it("records move, run, and buy commands from the same ?seed= URL and reproduces identical hashes on replay", () => {
    const parsed = parseRunUrl("?seed=42&setup=default");
    expect(parsed.explicitSeed).toBe(42);
    const setup = resolveSetupPreset(parsed.setupPreset);

    const runWithScript = () => {
      const { clientPort, workerPort } = createStructuredClonePortPair();
      const clock = new FakeWorkerClock();
      const host = new SessionWorkerHost(workerPort, clock);
      const client = new RunClient(clientPort);

      client.start({ seed: parsed.explicitSeed!, setup });
      expect(client.getState().setup).not.toBeNull();

      // Tick 0: combat move (戦闘あり移動) toward small nest
      const v0 = client.getState().view!;
      const smallNest = v0.nests.find((n) => n.small) ?? v0.nests[0]!;
      expect(client.sendCommand({ type: "move", squad: 1, point: smallNest.pos })).toBe(true);
      clock.step(100);

      // Tick 1: non-combat move (戦闘なし移動) back toward guild
      expect(client.sendCommand({ type: "run", squad: 1, point: v0.guild })).toBe(true);
      clock.step(100);

      // Wait until enough loot accumulates for recruit + upgrade, then buy from upgrade tree
      for (let i = 0; i < 400 && client.getState().status === "running"; i++) {
        clock.step(100);
      }
      expect(client.sendCommand({ type: "buy", squad: 1, node: "recruit" })).toBe(true);
      clock.step(100);
      expect(client.sendCommand({ type: "buy", squad: 1, node: "upgrade" })).toBe(true);
      clock.step(100);

      // Advance to run end
      for (let i = 0; i < 9100 && client.getState().status === "running"; i++) {
        clock.step(100);
      }

      const finalState = client.getState();
      client.dispose();
      host.dispose();
      return finalState;
    };

    const run1 = runWithScript();
    const run2 = runWithScript();

    expect(run1.status).toBe("ended");
    expect(run1.result).not.toBeNull();
    expect(run1.replay).not.toBeNull();
    expect(run1.replay!.commands.map((c) => c.type)).toEqual(["move", "run", "buy", "buy"]);
    expect(run1.replay!.command_sources).toEqual(["player", "player", "player", "player"]);

    // Identical URL + identical commands => identical result hash
    expect(run2.result!.hash).toBe(run1.result!.hash);
    expect(run2.result!.score).toBe(run1.result!.score);
    expect(run2.replay!.commands).toEqual(run1.replay!.commands);

    // Direct @g-iolite/core replay verification matches bit-for-bit
    const replayed = runSim(
      { seed: run1.replay!.seed, setup: run1.replay!.setup },
      run1.replay!.commands,
    );
    expect(replayed.hash).toBe(run1.result!.hash);
    expect(replayed.score).toBe(run1.result!.score);
  });

  it("surfaces core command_cap rejection reason via onRejections without client-side rule math", () => {
    const { clientPort, workerPort } = createStructuredClonePortPair();
    const clock = new FakeWorkerClock();
    const host = new SessionWorkerHost(workerPort, clock);
    const seenReasons: string[] = [];

    const client = new RunClient(clientPort, {
      onRejections: (rejections) => {
        for (const r of rejections) {
          seenReasons.push(r.reason);
        }
      },
    });

    client.start({ seed: 7 });
    const guild = client.getState().view!.guild;

    // Issue 32 valid move commands in the same minute (cap is 30/min)
    for (let i = 0; i < 32; i++) {
      client.sendCommand({ type: "move", squad: 1, point: { x: guild.x + i, y: guild.y } });
    }
    clock.step(100);

    expect(seenReasons).toEqual(["command_cap", "command_cap"]);
    expect(rejectReasonInfo("command_cap").level).toBe("error");
    expect(client.getState().view!.commands_used).toBe(client.getState().view!.command_cap);

    client.dispose();
    host.dispose();
  });

  it("extracts enemy spawn, nest, and Hikui forecasts strictly before they appear", () => {
    const session = new Session({ seed: 1 });
    let sawSpawnForecast = false;
    let sawNestForecast = false;
    let sawApexForecast = false;

    for (let t = 0; t < 4000 && !session.over(); t++) {
      const report = session.stepOnce();
      const forecasts = extractForecasts(report.view);
      for (const f of forecasts) {
        if (f.kind === "spawn" && f.remainingTicks > 0) {
          sawSpawnForecast = true;
        }
        if (f.kind === "nest" && f.remainingTicks > 0) {
          sawNestForecast = true;
        }
        if (f.kind === "apex" && f.remainingTicks > 0) {
          sawApexForecast = true;
        }
      }
      if (sawSpawnForecast && sawNestForecast && sawApexForecast) {
        break;
      }
    }

    expect(sawSpawnForecast).toBe(true);
    expect(sawNestForecast).toBe(true);
    expect(sawApexForecast).toBe(true);
    expect(formatGameTime(9000)).toBe("15:00.0");
    expect(formatCentiLoot(12345)).toBe("123");
  });
});

class FakeTextNode {
  textContent: string;
  constructor(text: string) {
    this.textContent = text;
  }
}

class FakeClassList {
  private readonly classes = new Set<string>();
  private readonly owner: FakeElement;

  constructor(owner: FakeElement) {
    this.owner = owner;
  }

  syncFromString(value: string): void {
    this.classes.clear();
    for (const part of value.split(/\s+/)) {
      if (part.length > 0) {
        this.classes.add(part);
      }
    }
  }

  toggle(token: string, force?: boolean): boolean {
    const add = force ?? !this.classes.has(token);
    if (add) {
      this.classes.add(token);
    } else {
      this.classes.delete(token);
    }
    this.owner.syncClassName();
    return add;
  }

  remove(token: string): void {
    this.classes.delete(token);
    this.owner.syncClassName();
  }

  contains(token: string): boolean {
    return this.classes.has(token);
  }

  toString(): string {
    return [...this.classes].join(" ");
  }
}

class FakeElement {
  readonly tagName: string;
  readonly children: FakeElement[] = [];
  private readonly nodes: (FakeElement | FakeTextNode)[] = [];
  readonly classList: FakeClassList;
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  hidden = false;
  disabled = false;
  type = "";
  private _className = "";
  private _textContent = "";

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    this.classList = new FakeClassList(this);
  }

  get className(): string {
    return this._className;
  }

  set className(value: string) {
    this._className = value;
    this.classList.syncFromString(value);
  }

  syncClassName(): void {
    this._className = this.classList.toString();
  }

  get textContent(): string {
    if (this.nodes.length === 0) {
      return this._textContent;
    }
    return this.nodes.map((n) => n.textContent).join("");
  }

  set textContent(value: string) {
    this.nodes.length = 0;
    this.children.length = 0;
    this._textContent = value;
  }

  set innerHTML(value: string) {
    if (value === "") {
      this.nodes.length = 0;
      this.children.length = 0;
      this._textContent = "";
    }
  }

  get lastChild(): FakeElement | FakeTextNode | null {
    return this.nodes.length > 0 ? this.nodes[this.nodes.length - 1]! : null;
  }

  append(...items: (FakeElement | FakeTextNode)[]): void {
    for (const item of items) {
      this.nodes.push(item);
      if (item instanceof FakeElement) {
        this.children.push(item);
      }
    }
  }

  removeChild(child: FakeElement | FakeTextNode): void {
    const idx = this.nodes.indexOf(child);
    if (idx >= 0) {
      this.nodes.splice(idx, 1);
    }
    if (child instanceof FakeElement) {
      const cIdx = this.children.indexOf(child);
      if (cIdx >= 0) {
        this.children.splice(cIdx, 1);
      }
    }
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  addEventListener(): void {}

  focus(): void {}

  querySelector(selector: string): FakeElement | null {
    const className = selector.startsWith(".") ? selector.slice(1) : null;
    for (const child of this.children) {
      if (className !== null && child.classList.contains(className)) {
        return child;
      }
      const nested = child.querySelector(selector);
      if (nested !== null) {
        return nested;
      }
    }
    return null;
  }

  findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    if (predicate(this)) {
      out.push(this);
    }
    for (const child of this.children) {
      out.push(...child.findAll(predicate));
    }
    return out;
  }
}

class FakeButtonElement extends FakeElement {
  constructor() {
    super("button");
  }
}

function withFakeDom(fn: () => void): void {
  const g = globalThis as unknown as {
    document?: unknown;
    HTMLElement?: unknown;
    HTMLButtonElement?: unknown;
  };
  const prevDoc = g.document;
  const prevHtmlEl = g.HTMLElement;
  const prevBtnEl = g.HTMLButtonElement;

  g.HTMLElement = FakeElement;
  g.HTMLButtonElement = FakeButtonElement;
  g.document = {
    activeElement: null,
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === "button" ? new FakeButtonElement() : new FakeElement(tag);
    },
    createTextNode(text: string): FakeTextNode {
      return new FakeTextNode(text);
    },
  };

  try {
    fn();
  } finally {
    if (prevDoc === undefined) {
      delete g.document;
    } else {
      g.document = prevDoc;
    }
    if (prevHtmlEl === undefined) {
      delete g.HTMLElement;
    } else {
      g.HTMLElement = prevHtmlEl;
    }
    if (prevBtnEl === undefined) {
      delete g.HTMLButtonElement;
    } else {
      g.HTMLButtonElement = prevBtnEl;
    }
  }
}

/**
 * The upgrade panel over a run whose squad 1 holds two warriors, with loot and
 * commands to spare. Call it inside withFakeDom.
 */
function openUpgradePanel(tuning = { start_loot: 1_000_000 }) {
  const upgradeRoot = new FakeElement("div");
  const root = () => new FakeElement("div") as unknown as HTMLElement;
  const hud = new HudController(
    {
      hudRoot: root(),
      forecastRoot: root(),
      commandRoot: root(),
      upgradeRoot: upgradeRoot as unknown as HTMLElement,
      logRoot: root(),
    },
    {
      onRestart: () => {},
      onSelectSquad: () => {},
      onSetOrderMode: () => {},
      onGatherGuild: () => {},
      onBuyNode: () => {},
      onOpenResultModal: () => {},
      onToggleLogLevel: () => {},
      onToggleSquadAdjutant: () => {},
      onToggleAllAdjutants: () => {},
    },
  );
  const setup = {
    ...resolveSetupPreset("default"),
    start: [
      { squad: 1, job: "warrior" },
      { squad: 1, job: "warrior" },
    ],
    tuning: { ...tuning, commands_per_min: 1000 },
  };
  const session = new Session({ seed: 1, setup });
  return {
    session,
    upgradeRoot,
    /** Draws the panel for a squad from the run's View now. */
    show(selectedSquad: 1 | 2): void {
      const view = session.view();
      hud.update(
        {
          status: "running",
          seed: 1,
          setup,
          view,
          tick: view.tick,
          adjutantSquads: [false, false, false, false],
          result: null,
          replay: null,
          error: null,
        },
        { selectedSquad, orderMode: "move", upgradeOpen: true },
        new NoticeLog(),
        60,
      );
    },
    /** Buys for squad 1, or another one, and returns why the core refused, if it did. */
    buy(node: string, job?: string, squad = 1): string[] {
      session.enqueue({ type: "buy", squad, node, ...(job ? { job } : {}) }, "player");
      return session.stepOnce().rejections.map((r) => r.reason);
    },
  };
}

/** The label and value pairs of the result modal's 命令・戦闘記録 section. */
function commandRecord(modalRoot: FakeElement): [string, string][] {
  const section = modalRoot
    .findAll((el) => el.classList.contains("breakdown-section"))
    .find((sec) => sec.querySelector(".breakdown-heading")?.textContent === "命令・戦闘記録");
  const grid = section!.querySelector(".breakdown-grid")!;
  const pairs: [string, string][] = [];
  for (let i = 0; i < grid.children.length; i += 2) {
    pairs.push([grid.children[i]!.textContent, grid.children[i + 1]!.textContent]);
  }
  return pairs;
}

describe("ResultModalController and HudController player-facing display (#106)", () => {
  it("shows 最初のともしび matching loot_start_centi and hides 時間獲得, 結果ハッシュ, and 準備 on the result modal", () => {
    withFakeDom(() => {
      const root = new FakeElement("div");
      const modal = new ResultModalController(root as unknown as HTMLElement, {
        onRestart: () => {},
        onOpenSave: () => {},
      });

      const res = runSim({ seed: 42 }, [{ tick: 0, type: "buy", squad: 1, node: "recruit" }]);
      modal.show(res);

      const sections = root.findAll((el) => el.classList.contains("breakdown-section"));
      const lootSection = sections.find(
        (s) => s.querySelector(".breakdown-heading")?.textContent === "ともしびの内訳",
      );
      expect(lootSection).toBeDefined();

      const lootGrid = lootSection!.querySelector(".breakdown-grid");
      expect(lootGrid).not.toBeNull();
      const lootPairs: [string, string][] = [];
      for (let i = 0; i < lootGrid!.children.length; i += 2) {
        lootPairs.push([
          lootGrid!.children[i]!.textContent,
          lootGrid!.children[i + 1]!.textContent,
        ]);
      }

      expect(lootPairs[0]).toEqual([
        "最初のともしび",
        formatCentiLoot(res.record.loot_start_centi),
      ]);
      expect(lootPairs[1]).toEqual(["撃破獲得", formatCentiLoot(res.record.loot_kills_centi)]);
      expect(lootPairs.some(([label]) => label === "時間獲得")).toBe(false);
      expect(lootPairs.some(([label]) => label.startsWith("増員"))).toBe(true);

      const fullText = root.textContent;
      expect(fullText).not.toContain("時間獲得");
      expect(fullText).not.toContain("結果ハッシュ");
      expect(fullText).not.toContain(res.hash);
      expect(fullText).not.toContain("準備:");
      expect(fullText).not.toContain("標準（全開放）");
      expect(fullText).not.toContain("初回状態");
    });
  });

  it("hides setup preset label from the player-facing HUD", () => {
    withFakeDom(() => {
      const hudRoot = new FakeElement("div");
      const forecastRoot = new FakeElement("div");
      const commandRoot = new FakeElement("div");
      const upgradeRoot = new FakeElement("div");
      const logRoot = new FakeElement("div");

      const hud = new HudController(
        {
          hudRoot: hudRoot as unknown as HTMLElement,
          forecastRoot: forecastRoot as unknown as HTMLElement,
          commandRoot: commandRoot as unknown as HTMLElement,
          upgradeRoot: upgradeRoot as unknown as HTMLElement,
          logRoot: logRoot as unknown as HTMLElement,
        },
        {
          onRestart: () => {},
          onSelectSquad: () => {},
          onSetOrderMode: () => {},
          onGatherGuild: () => {},
          onBuyNode: () => {},
          onOpenResultModal: () => {},
          onToggleLogLevel: () => {},
          onToggleSquadAdjutant: () => {},
          onToggleAllAdjutants: () => {},
        },
      );

      const session = new Session({ seed: 42, setup: resolveSetupPreset("first_play") });
      const view = session.view();
      hud.update(
        {
          status: "running",
          seed: 42,
          setup: resolveSetupPreset("first_play"),
          view,
          tick: view.tick,
          adjutantSquads: [false, false, false, false],
          result: null,
          replay: null,
          error: null,
        },
        {
          selectedSquad: 1,
          orderMode: "move",
          upgradeOpen: false,
        },
        new NoticeLog(),
        60,
      );

      const hudLabels = hudRoot
        .findAll((el) => el.classList.contains("hud-label"))
        .map((el) => el.textContent);
      expect(hudLabels).not.toContain("準備");
      expect(hudRoot.textContent).not.toContain("標準（全開放）");
      expect(hudRoot.textContent).not.toContain("初回状態");
    });
  });

  it("shows only the squads the first_state setup has, and its goddess as all of them (#121)", () => {
    withFakeDom(() => {
      const hudRoot = new FakeElement("div");
      const forecastRoot = new FakeElement("div");
      const commandRoot = new FakeElement("div");
      const upgradeRoot = new FakeElement("div");
      const logRoot = new FakeElement("div");

      const hud = new HudController(
        {
          hudRoot: hudRoot as unknown as HTMLElement,
          forecastRoot: forecastRoot as unknown as HTMLElement,
          commandRoot: commandRoot as unknown as HTMLElement,
          upgradeRoot: upgradeRoot as unknown as HTMLElement,
          logRoot: logRoot as unknown as HTMLElement,
        },
        {
          onRestart: () => {},
          onSelectSquad: () => {},
          onSetOrderMode: () => {},
          onGatherGuild: () => {},
          onBuyNode: () => {},
          onOpenResultModal: () => {},
          onToggleLogLevel: () => {},
          onToggleSquadAdjutant: () => {},
          onToggleAllAdjutants: () => {},
        },
      );

      const session = new Session({ seed: 42, setup: resolveSetupPreset("first_state") });
      const view = session.view();
      hud.update(
        {
          status: "running",
          seed: 42,
          setup: resolveSetupPreset("first_state"),
          view,
          tick: view.tick,
          adjutantSquads: [true, false, false, false],
          result: null,
          replay: null,
          error: null,
        },
        {
          selectedSquad: 1,
          orderMode: "move",
          upgradeOpen: false,
        },
        new NoticeLog(),
        60,
      );

      const slots = commandRoot.findAll((el) => el.classList.contains("squad-slot"));
      expect(slots).toHaveLength(4);
      expect(slots.map((el) => Boolean(el.hidden))).toEqual([false, true, true, true]);
      expect(commandRoot.textContent).toContain("全女神 OFF");

      // The stylesheet must let [hidden] win over .squad-slot's display: flex.
      const css = readFileSync(resolve(HERE_UI, "../src/styles.css"), "utf-8");
      expect(css).toMatch(/\.squad-slot\[hidden\]\s*\{\s*display:\s*none;/);

      // Squad 1 already holds its one adventurer, so recruiting is shown as full.
      hud.update(
        {
          status: "running",
          seed: 42,
          setup: resolveSetupPreset("first_state"),
          view,
          tick: view.tick,
          adjutantSquads: [false, false, false, false],
          result: null,
          replay: null,
          error: null,
        },
        { selectedSquad: 1, orderMode: "move", upgradeOpen: true },
        new NoticeLog(),
        60,
      );
      expect(upgradeRoot.textContent).toContain("部隊の人数が上限です（1/1人）");
      expect(rejectReasonInfo("squad_limit").label).toBe("部隊の人数が上限です");
    });
  });

  it("shows a job change nobody in the squad can make as unbuyable, with the reason (#199)", () => {
    withFakeDom(() => {
      const { session, show, buy, upgradeRoot } = openUpgradePanel();
      const jobBox = () => upgradeRoot.querySelector(".upgrade-job-box")!;
      const jobNote = () => jobBox().querySelector(".upgrade-node-sub")!;
      const disabledJobs = () =>
        jobBox()
          .findAll((el) => el.classList.contains("job-change-btn") && el.disabled)
          .map((el) => el.dataset.job);

      // Squad 1 holds only warriors; squad 2 has nobody.
      show(1);
      expect(disabledJobs()).toEqual(["warrior"]);
      expect(jobNote().textContent).toBe("戦士に転職できる冒険者がいません");
      expect(buy("job_change", "warrior")).toEqual(["nobody_to_change"]);
      show(2);
      expect(disabledJobs()).toEqual(["warrior", "archer", "mage", "priest"]);
      expect(jobNote().textContent).toBe("転職できる冒険者がいません");

      // Once the squad has two jobs, every job has someone to change.
      expect(buy("job_change", "archer")).toEqual([]);
      for (let i = 0; i < 100; i++) {
        session.stepOnce();
      }
      show(1);
      expect(disabledJobs()).toEqual([]);
      // The line stays, so the buttons above it do not move.
      expect(jobNote().hidden).toBe(false);
      expect(jobNote().textContent).toBe("部隊の1人を選んだ職に変える");
    });
  });

  it("shows recruiting at the limit for all squads as unbuyable, without a cost of 0 (#199)", () => {
    withFakeDom(() => {
      const { session, show, buy, upgradeRoot } = openUpgradePanel();
      const recruit = () =>
        upgradeRoot.findAll((el) => el.classList.contains("upgrade-node-btn"))[0]!;
      const cost = () => recruit().querySelector(".upgrade-node-cost")!.textContent;

      show(1);
      expect(recruit().disabled).toBe(false);
      expect(cost()).toBe(String(session.view().recruit_cost));

      // The View's recruit cost turns 0 at the limit.
      while (session.view().recruit_cost > 0) {
        expect(buy("recruit")).toEqual([]);
      }
      expect(session.view().adventurers).toHaveLength(40);
      show(1);
      expect(cost()).toBe("—");
      expect(recruit().disabled).toBe(true);
      expect(recruit().textContent).toContain("冒険者の人数が上限です（全部隊で40人）");
      expect(buy("recruit")).toEqual(["adventurer_limit"]);
    });
  });

  it("shows upgrading an empty squad and reviving nobody as unbuyable, with the reason (#249)", () => {
    withFakeDom(() => {
      const { session, show, buy, upgradeRoot } = openUpgradePanel();
      const node = (name: string) =>
        upgradeRoot
          .findAll((el) => el.classList.contains("upgrade-node-btn"))
          .find((el) => el.querySelector(".upgrade-node-name")!.textContent === name)!;
      const note = (name: string) => node(name).querySelector(".upgrade-node-sub")!.textContent;

      // Squad 2 has nobody.
      show(2);
      expect(node("強化").disabled).toBe(true);
      expect(note("強化")).toBe("部隊2に強化できる冒険者がいません");
      expect(node("強化").querySelector(".upgrade-node-cost")!.textContent).toBe("—");
      expect(buy("upgrade", undefined, 2)).toEqual(["empty_squad"]);

      // Squad 1 has two warriors, both standing.
      show(1);
      expect(node("強化").disabled).toBe(false);
      expect(note("強化")).toContain("部隊1の全員を1Lv強化");
      expect(node("その場の復活").disabled).toBe(true);
      expect(note("その場の復活")).toBe("倒れている冒険者がいません");
      expect(buy("revive")).toEqual(["nobody_downed"]);

      while (session.view().squads[0]!.downed === 0 && !session.over()) {
        session.stepOnce();
      }
      const { downed } = session.view().squads[0]!;
      expect(downed).toBeGreaterThan(0);
      show(1);
      expect(node("その場の復活").disabled).toBe(false);
      expect(note("その場の復活")).toBe(`倒れている冒険者: ${downed}人`);
      expect(buy("revive")).toEqual([]);
    });
  });

  it("keeps a purchase that only lacks loot pressable and dimmed (#249)", () => {
    withFakeDom(() => {
      const { session, show, upgradeRoot } = openUpgradePanel({ start_loot: 0 });
      const upgrade = upgradeRoot.findAll((el) => el.classList.contains("upgrade-node-btn"))[1]!;
      expect(session.view().loot).toBeLessThan(session.view().squads[0]!.upgrade_cost);
      show(1);
      expect(upgrade.disabled).toBe(false);
      expect(upgrade.classList.contains("unaffordable")).toBe(true);
    });
  });
});

describe("Per-squad goddess (adjutant) toggles, UI lock, and result breakdown (#66)", () => {
  it("toggles squad and all-squads goddesses over RunClient, blocks player commands on goddess squads, and replays deterministically", () => {
    const { clientPort, workerPort } = createStructuredClonePortPair();
    const clock = new FakeWorkerClock();
    const host = new SessionWorkerHost(workerPort, clock);
    const seenRejections: string[] = [];

    const client = new RunClient(clientPort, {
      onRejections: (rejections) => {
        for (const r of rejections) {
          seenRejections.push(r.reason);
        }
      },
    });

    client.start({ seed: 17, setup: resolveSetupPreset("default") });
    expect(client.getState().adjutantSquads).toEqual([false, false, false, false]);

    // Turn squad 1 goddess on
    expect(client.setSquadAdjutant(1, true)).toBe(true);
    expect(client.getState().adjutantSquads).toEqual([true, false, false, false]);

    // Player command to goddess-owned squad 1 is dropped with adjutant_active reason
    client.sendCommand({ type: "move", squad: 1, point: { x: 100, y: 100 } });
    // Player command to human-owned squad 2 succeeds
    client.sendCommand({ type: "buy", squad: 2, node: "recruit" });
    clock.step(100);
    expect(seenRejections).toContain(SESSION_REJECT_ADJUTANT_ACTIVE);

    // Toggle all squads on, then off later
    expect(client.setAllAdjutants(true)).toBe(true);
    expect(client.getState().adjutantSquads).toEqual([true, true, true, true]);
    for (let i = 0; i < 400 && client.getState().status === "running"; i++) {
      clock.step(100);
    }

    expect(client.setAllAdjutants(false)).toBe(true);
    expect(client.getState().adjutantSquads).toEqual([false, false, false, false]);

    for (let i = 0; i < 9100 && client.getState().status === "running"; i++) {
      clock.step(100);
    }

    const finalState = client.getState();
    expect(finalState.status).toBe("ended");
    expect(finalState.replay).not.toBeNull();
    const replay = finalState.replay!;
    const rebuilt = replaySession(replay);
    expect(rebuilt.result.hash).toBe(finalState.result!.hash);
    expect(rebuilt.replay.commands).toEqual(replay.commands);
    expect(replay.command_sources).toContain("player");
    expect(replay.command_sources).toContain("adjutant");

    client.dispose();
    host.dispose();
  });

  it("shows goddess badges on enabled squads, disables controls for selected goddess squad, and separates player/goddess command counts in ResultModal", () => {
    withFakeDom(() => {
      const hudRoot = new FakeElement("div");
      const forecastRoot = new FakeElement("div");
      const commandRoot = new FakeElement("div");
      const upgradeRoot = new FakeElement("div");
      const logRoot = new FakeElement("div");

      const hud = new HudController(
        {
          hudRoot: hudRoot as unknown as HTMLElement,
          forecastRoot: forecastRoot as unknown as HTMLElement,
          commandRoot: commandRoot as unknown as HTMLElement,
          upgradeRoot: upgradeRoot as unknown as HTMLElement,
          logRoot: logRoot as unknown as HTMLElement,
        },
        {
          onRestart: () => {},
          onSelectSquad: () => {},
          onSetOrderMode: () => {},
          onGatherGuild: () => {},
          onBuyNode: () => {},
          onOpenResultModal: () => {},
          onToggleLogLevel: () => {},
          onToggleSquadAdjutant: () => {},
          onToggleAllAdjutants: () => {},
        },
      );

      const session = new Session({ seed: 42, setup: resolveSetupPreset("default") });
      const view = session.view();

      // Squad 1 goddess ON, squad 2 goddess OFF; selected = squad 1 with upgrade panel open
      hud.update(
        {
          status: "running",
          seed: 42,
          setup: resolveSetupPreset("default"),
          view,
          tick: view.tick,
          adjutantSquads: [true, false, false, false],
          result: null,
          replay: null,
          error: null,
        },
        {
          selectedSquad: 1,
          orderMode: "move",
          upgradeOpen: true,
        },
        new NoticeLog(),
        60,
      );

      const squadBtns = commandRoot.findAll((el) => el.classList.contains("squad-btn"));
      expect(squadBtns[0]!.classList.contains("adjutant-on")).toBe(true);
      expect(squadBtns[1]!.classList.contains("adjutant-on")).toBe(false);
      // Each squad button shows how strong the squad is now (#227).
      const textsOf = (cls: string) =>
        commandRoot.findAll((el) => el.classList.contains(cls)).map((el) => el.textContent);
      const power = squadPower(view, 1)!;
      expect(textsOf("squad-btn-level").slice(0, 2)).toEqual(["Lv1", "—"]);
      expect(textsOf("squad-btn-stats").slice(0, 2)).toEqual([power.stats, "—"]);
      const nodeSubs = upgradeRoot.findAll((el) => el.textContent.startsWith("部隊1の全員を1Lv"));
      expect(nodeSubs.some((el) => el.textContent.endsWith(`（今 Lv1・${power.stats}）`))).toBe(
        true,
      );
      const badges = commandRoot.findAll((el) => el.classList.contains("squad-adjutant-badge"));
      expect(badges[0]!.hidden).toBe(false);
      expect(badges[1]!.hidden).toBe(true);

      // Move / Run / Gather buttons and upgrade buttons must all be disabled for goddess-owned squad 1
      const modeBtns = commandRoot.findAll(
        (el) => el.classList.contains("mode-btn") && !el.classList.contains("all-adjutant-btn"),
      );
      expect(modeBtns.length).toBe(3);
      expect(modeBtns.every((b) => b.disabled)).toBe(true);

      const upgradeNodeBtns = upgradeRoot.findAll((el) =>
        el.classList.contains("upgrade-node-btn"),
      );
      const jobBtns = upgradeRoot.findAll((el) => el.classList.contains("job-change-btn"));
      expect(upgradeNodeBtns.every((b) => b.disabled)).toBe(true);
      expect(jobBtns.every((b) => b.disabled)).toBe(true);
      expect(upgradeRoot.querySelector(".upgrade-adjutant-notice")!.hidden).toBe(false);

      // Switching selection to human-owned squad 2 re-enables the manual controls,
      // except what needs someone: the squad is empty (#199, #249)
      hud.update(
        {
          status: "running",
          seed: 42,
          setup: resolveSetupPreset("default"),
          view,
          tick: view.tick,
          adjutantSquads: [true, false, false, false],
          result: null,
          replay: null,
          error: null,
        },
        {
          selectedSquad: 2,
          orderMode: "move",
          upgradeOpen: true,
        },
        new NoticeLog(),
        60,
      );
      expect(modeBtns.every((b) => !b.disabled)).toBe(true);
      // In order: 増員, 強化, その場の復活.
      expect(upgradeNodeBtns.map((b) => b.disabled)).toEqual([false, true, true]);
      expect(jobBtns.every((b) => b.disabled)).toBe(true);
      expect(upgradeRoot.querySelector(".upgrade-adjutant-notice")!.hidden).toBe(true);

      // ResultModal shows separate 人の手数 and 女神の手数 from SessionReplay.command_sources
      const modalRoot = new FakeElement("div");
      const modal = new ResultModalController(modalRoot as unknown as HTMLElement, {
        onRestart: () => {},
        onOpenSave: () => {},
      });
      // Enqueue one accepted player command and one core-rejected player command (empty squad 3 upgrade)
      session.enqueue({ type: "buy", squad: 2, node: "recruit" }, "player");
      session.enqueue({ type: "buy", squad: 3, node: "upgrade" }, "player");
      session.setSquadAdjutant(1, { kind: "goddess" });
      for (let i = 0; i < 600 && !session.over(); i++) {
        session.stepOnce();
      }
      const res = session.result();
      const rep = session.replay();
      expect(res.record.rejected.length).toBeGreaterThan(0);
      modal.show(res, rep);

      const pairs = commandRecord(modalRoot);
      // Of the two player commands, the core took only the recruit.
      expect(rep.command_sources.filter((x) => x === "player").length).toBe(2);
      const expectedPlayer = 1;
      const expectedGoddess = res.record.commands_accepted - expectedPlayer;
      expect(expectedGoddess).toBeGreaterThan(0);
      expect(pairs).toContainEqual(["人の手数", String(expectedPlayer)]);
      expect(pairs).toContainEqual(["女神の手数", String(expectedGoddess)]);
    });
  });

  it("shows a squad's levels and summed attack and health, and raises them after an upgrade (#227)", () => {
    const session = new Session({ seed: 1, setup: resolveSetupPreset("squads_2") });
    const before = session.view();
    const a = before.adventurers[0]!;
    expect(squadPower(before, 1)).toEqual({
      level: "Lv1",
      stats: `攻撃${a.attack}・体力${a.max_hp}`,
    });
    expect(squadPower(before, 2)).toBeUndefined();
    session.enqueue({ type: "buy", squad: 1, node: "upgrade" }, "player");
    session.stepOnce();
    const after = session.view();
    const b = after.adventurers[0]!;
    expect(b.attack).toBeGreaterThan(a.attack);
    expect(squadPower(after, 1)).toEqual({
      level: "Lv2",
      stats: `攻撃${b.attack}・体力${b.max_hp}`,
    });
    const mixed = { ...after, adventurers: [b, { ...b, stage: 4 }, { ...b, squad: 2, stage: 9 }] };
    expect(squadPower(mixed, 1)).toEqual({
      level: "Lv2〜4",
      stats: `攻撃${b.attack * 2}・体力${b.max_hp * 2}`,
    });
  });

  it("leaves every rejected command out of the counts per source, over many ticks (#196)", () => {
    withFakeDom(() => {
      const session = new Session({ seed: 7, setup: resolveSetupPreset("default") });
      const guild = session.view().guild;
      const upgradeEmpty = { type: "buy", squad: 3, node: "upgrade" } as const;
      const move = { type: "move", squad: 1, point: guild } as const;
      for (let tick = 0; tick < 40; tick++) {
        if (tick % 10 === 0) {
          // Rejected and accepted commands of both sources in one tick, a
          // rejection first and in the middle: 1 player and 2 agent moves pass.
          session.enqueue(upgradeEmpty, "player");
          session.enqueue(move, "player");
          session.enqueue(move, "agent");
          session.enqueue(upgradeEmpty, "agent");
          session.enqueue(move, "agent");
        }
        session.stepOnce();
      }
      const res = session.result();
      const rep = session.replay();
      expect(rep.commands.length).toBe(20);
      expect(res.record.rejected.map((r) => [r.tick, r.index])).toEqual(
        [0, 10, 20, 30].flatMap((t) => [
          [t, 0],
          [t, 3],
        ]),
      );

      const modalRoot = new FakeElement("div");
      const modal = new ResultModalController(modalRoot as unknown as HTMLElement, {
        onRestart: () => {},
        onOpenSave: () => {},
      });
      modal.show(res, rep);
      const pairs = commandRecord(modalRoot);
      expect(pairs).toContainEqual(["人の手数", "4"]);
      expect(pairs).toContainEqual(["女神の手数", "0"]);
      expect(pairs).toContainEqual(["エージェントの手数", "8"]);
      expect(pairs).toContainEqual(["受け付けた命令数", "12"]);
      expect(pairs).toContainEqual(["却下された命令数", "8"]);
    });
  });

  it("ignores stale adjutant_state responses during rapid consecutive toggles", () => {
    const listeners = new Set<(event: { readonly data: unknown }) => void>();
    const mockPort: ClientMessagePort = {
      postMessage() {},
      addEventListener(_type, listener) {
        listeners.add(listener);
      },
      removeEventListener(_type, listener) {
        listeners.delete(listener);
      },
    };
    const emit = (msg: WorkerResponse): void => {
      for (const listener of listeners) {
        listener({ data: msg });
      }
    };

    const session = new Session({ seed: 1 });
    const client = new RunClient(mockPort);
    client.start({ seed: 1 });
    emit({
      type: "started",
      tick: 0,
      setup: session.getSetup(),
      view: session.view(),
      terrain: session.terrainView(),
      events: [],
      adjutantSquads: [false, false, false, false],
    });

    // Rapidly toggle squad 1 then squad 2 before Worker responds
    client.setSquadAdjutant(1, true);
    client.setSquadAdjutant(2, true);
    expect(client.getState().adjutantSquads).toEqual([true, true, false, false]);

    // Stale first response [true, false, false, false] must not clobber squad 2
    emit({ type: "adjutant_state", adjutantSquads: [true, false, false, false] });
    expect(client.getState().adjutantSquads).toEqual([true, true, false, false]);

    // Final response [true, true, false, false] reconciles cleanly
    emit({ type: "adjutant_state", adjutantSquads: [true, true, false, false] });
    expect(client.getState().adjutantSquads).toEqual([true, true, false, false]);
  });

  it("switches on the goddess the page passes, such as the apprentice for first_state (#153)", () => {
    const sent: WorkerRequest[] = [];
    const mockPort: ClientMessagePort = {
      postMessage(msg) {
        sent.push(msg);
      },
      addEventListener() {},
      removeEventListener() {},
    };
    const client = new RunClient(mockPort, {}, adjutantKindForPreset("first_state"));
    client.start({ seed: 1, setup: resolveSetupPreset("first_state") });
    client.setSquadAdjutant(1, true);
    client.setAllAdjutants(true);
    const kinds = sent
      .filter((m) => m.type === "set_squad_adjutant" || m.type === "set_all_adjutants")
      .map((m) => ("adjutant" in m ? m.adjutant?.kind : undefined));
    expect(kinds).toEqual(["apprentice_goddess", "apprentice_goddess"]);
  });
});
