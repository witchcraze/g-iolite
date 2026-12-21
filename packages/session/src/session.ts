import { createBot, type Bot, type BotKindValue } from "@g-iolite/bots";
import {
  EV_REJECT,
  TICKS_PER_SECOND,
  configSetup,
  createViewBuffer,
  defaultSetup,
  firstPlaySetup,
  newSim,
  type Command,
  type EventKindValue,
  type Rejection,
  type Result,
  type Setup,
  type Sim,
  type View,
  type ViewBuffer,
} from "@g-iolite/core";
import type {
  AdjutantConfig,
  AdjutantToggle,
  CommandInput,
  CommandSource,
  EnqueueReceipt,
  ExternalCommandSource,
  SessionConfig,
  SessionEvent,
  SessionReplay,
  SessionStepReport,
  SetupPresetName,
} from "./types.js";

export const MS_PER_TICK = 1000 / TICKS_PER_SECOND;
export const DEFAULT_MAX_CATCH_UP_TICKS = 600;

/** Resolves a named built-in setup preset using @g-iolite/core definitions. */
export function resolveSetupPreset(preset: SetupPresetName): Setup {
  return preset === "first_play" ? firstPlaySetup() : defaultSetup();
}

interface QueuedCommand {
  readonly cmd: CommandInput;
  readonly source: ExternalCommandSource;
}

function cloneSetup(s: Setup): Setup {
  return {
    unlocked: {
      jobs: [...s.unlocked.jobs],
      abilities: [...s.unlocked.abilities],
    },
    squad_jobs: [s.squad_jobs[0], s.squad_jobs[1], s.squad_jobs[2], s.squad_jobs[3]],
    start: s.start.map((m) => ({ ...m })),
    abilities: s.abilities.map((a) => ({ ...a })),
    ...(s.no_boss !== undefined ? { no_boss: s.no_boss } : {}),
    ...(s.tuning !== undefined ? { tuning: { ...s.tuning } } : {}),
  };
}

function cloneCommandInput(cmd: CommandInput): CommandInput {
  return {
    type: cmd.type,
    squad: cmd.squad,
    ...(cmd.point !== undefined ? { point: { x: cmd.point.x, y: cmd.point.y } } : {}),
    ...(cmd.node !== undefined && cmd.node !== "" ? { node: cmd.node } : {}),
    ...(cmd.job !== undefined && cmd.job !== "" ? { job: cmd.job } : {}),
  };
}

function assertValidSpeed(speed: number): void {
  if (!Number.isFinite(speed) || speed <= 0) {
    throw new RangeError(`session: speed must be a finite positive number (got ${speed})`);
  }
}

function assertValidMaxCatchUpTicks(maxCatchUpTicks: number): void {
  if (!Number.isSafeInteger(maxCatchUpTicks) || maxCatchUpTicks <= 0) {
    throw new RangeError(
      `session: maxCatchUpTicks must be a positive safe integer (got ${maxCatchUpTicks})`,
    );
  }
}

function assertValidBotSeed(botSeed: number): void {
  if (!Number.isSafeInteger(botSeed)) {
    throw new RangeError(`session: adjutant bot_seed must be a safe integer (got ${botSeed})`);
  }
}

/**
 * Clock-free real-time wrapper around a single @g-iolite/core Sim run (docs/architecture/0002 §8).
 *
 * Time is pushed in externally via advanceBy / advanceTo / stepOnce so unit tests can drive
 * execution deterministically while a Web Worker host drives it from wall-clock timers.
 */
export class Session {
  private readonly sim: Sim;
  private readonly setup: Setup;
  private readonly viewBuf: ViewBuffer = createViewBuffer();
  private readonly maxCatchUpTicks: number;
  private speed: number;

  private accumulatedGameMs = 0;
  private lastNowMs: number | undefined;

  private pendingExternal: QueuedCommand[] = [];
  private adjutant: Bot | null = null;
  private readonly commandSources: CommandSource[] = [];
  private readonly adjutantLog: AdjutantToggle[] = [];
  private bufferedEvents: SessionEvent[] = [];
  private emittedRejectCount = 0;

  constructor(cfg: SessionConfig) {
    const speed = cfg.speed ?? 1;
    const maxCatchUpTicks = cfg.maxCatchUpTicks ?? DEFAULT_MAX_CATCH_UP_TICKS;
    assertValidSpeed(speed);
    assertValidMaxCatchUpTicks(maxCatchUpTicks);

    this.speed = speed;
    this.maxCatchUpTicks = maxCatchUpTicks;
    this.setup = cloneSetup(configSetup({ seed: cfg.seed, setup: cfg.setup }));

    const sink = (tick: number, kind: EventKindValue, v1: number, v2: number, v3: number): void => {
      this.bufferedEvents.push({ tick, kind, v1, v2, v3 });
    };
    this.sim = newSim({ seed: cfg.seed, setup: this.setup }, sink);

    if (cfg.adjutant !== undefined) {
      this.setAdjutant(cfg.adjutant);
    }
  }

  /** Current simulation tick. */
  tick(): number {
    return this.sim.tick();
  }

  /** Whether the run has ended (won, fell, or reached RUN_TICKS). */
  over(): boolean {
    return this.sim.over();
  }

  /** Returns a defensive copy of the resolved Setup for this run. */
  getSetup(): Setup {
    return cloneSetup(this.setup);
  }

  /** Current real-time speed multiplier (1 = 10 ticks/s). */
  getSpeed(): number {
    return this.speed;
  }

  /** Updates the speed multiplier for future elapsed time without retroactively scaling past time. */
  setSpeed(speed: number): void {
    assertValidSpeed(speed);
    this.speed = speed;
  }

  /** Configured maximum ticks executed per advance call. */
  getMaxCatchUpTicks(): number {
    return this.maxCatchUpTicks;
  }

  /** Whole ticks of elapsed game time still pending carry-over. */
  pendingCatchUpTicks(): number {
    if (this.sim.over()) {
      return 0;
    }
    return Math.floor(this.accumulatedGameMs / MS_PER_TICK);
  }

  /** Returns a defensive copy of the current View snapshot. */
  view(): View {
    return this.sim.view();
  }

  /** Returns the current run Result. */
  result(): Result {
    return this.sim.result();
  }

  /**
   * Returns the core Replay extended with outer session metadata (command_sources, adjutant_log).
   */
  replay(): SessionReplay {
    const base = this.sim.replay();
    return {
      ...base,
      command_sources: [...this.commandSources],
      adjutant_log: this.adjutantLog.map((entry) => ({ ...entry })),
    };
  }

  /**
   * Drains any buffered events (such as tick-0 constructor events before the first advance).
   */
  drainEvents(): SessionEvent[] {
    if (this.bufferedEvents.length === 0) {
      return [];
    }
    const out = this.bufferedEvents;
    this.bufferedEvents = [];
    return out;
  }

  /**
   * Enqueues a player or external-agent command to be applied on the next tick in arrival order
   * (docs/architecture/0002 §8).
   */
  enqueue(cmd: CommandInput, source: ExternalCommandSource = "player"): EnqueueReceipt {
    if (this.sim.over()) {
      return { queued: false, scheduledTick: this.sim.tick() };
    }
    this.pendingExternal.push({ cmd: cloneCommandInput(cmd), source });
    return { queued: true, scheduledTick: this.sim.tick() };
  }

  /**
   * Enables, switches, or disables the adjutant bot.
   * The adjutant receives only its kind, setup, its own bot_seed, and per-tick Views—never the run seed (rule 02 §1).
   */
  setAdjutant(config: AdjutantConfig | null): void {
    if (this.sim.over()) {
      return;
    }
    if (config === null) {
      this.adjutant = null;
      this.adjutantLog.push({ tick: this.sim.tick(), enabled: false });
      return;
    }
    assertValidBotSeed(config.bot_seed);
    this.adjutant = createBot(config.kind, cloneSetup(this.setup), config.bot_seed);
    this.adjutantLog.push({
      tick: this.sim.tick(),
      enabled: true,
      kind: config.kind,
      bot_seed: config.bot_seed,
    });
  }

  /**
   * Injects a custom Bot instance as the adjutant (primarily for tests or custom adjutant hooks).
   * Pass null to disable.
   */
  setCustomAdjutant(bot: Bot | null, meta?: { kind?: BotKindValue; bot_seed?: number }): void {
    if (this.sim.over()) {
      return;
    }
    if (bot === null) {
      this.adjutant = null;
      this.adjutantLog.push({ tick: this.sim.tick(), enabled: false });
      return;
    }
    if (meta?.bot_seed !== undefined) {
      assertValidBotSeed(meta.bot_seed);
    }
    this.adjutant = bot;
    this.adjutantLog.push({
      tick: this.sim.tick(),
      enabled: true,
      ...(meta?.kind !== undefined ? { kind: meta.kind } : {}),
      ...(meta?.bot_seed !== undefined ? { bot_seed: meta.bot_seed } : {}),
    });
  }

  /**
   * Initializes the reference timestamp for subsequent advanceTo(nowMs) calls.
   */
  syncClock(nowMs: number): void {
    if (!Number.isFinite(nowMs)) {
      throw new RangeError(`session: nowMs must be finite (got ${nowMs})`);
    }
    this.lastNowMs = nowMs;
  }

  /**
   * Advances the session to an external monotonic timestamp in milliseconds.
   * On the first call without syncClock(), initializes the reference timestamp and advances 0 ms.
   * Backwards clock jumps are clamped to 0 ms.
   */
  advanceTo(nowMs: number): SessionStepReport {
    if (!Number.isFinite(nowMs)) {
      throw new RangeError(`session: nowMs must be finite (got ${nowMs})`);
    }
    if (this.lastNowMs === undefined) {
      this.lastNowMs = nowMs;
      return this.advanceBy(0);
    }
    const deltaMs = nowMs > this.lastNowMs ? nowMs - this.lastNowMs : 0;
    this.lastNowMs = nowMs > this.lastNowMs ? nowMs : this.lastNowMs;
    return this.advanceBy(deltaMs);
  }

  /**
   * Advances the session by elapsedMs of real time (scaled by speed).
   * Executes at most maxCatchUpTicks in this call and carries any remainder over to future calls.
   */
  advanceBy(elapsedMs: number): SessionStepReport {
    if (!Number.isFinite(elapsedMs) || elapsedMs < 0) {
      throw new RangeError(
        `session: elapsedMs must be a finite non-negative number (got ${elapsedMs})`,
      );
    }
    if (this.sim.over()) {
      this.accumulatedGameMs = 0;
      const events = this.drainEvents();
      const result = this.sim.result();
      const rejections = this.collectRejections(events, result);
      return {
        ticksAdvanced: 0,
        tick: this.sim.tick(),
        over: true,
        remainingTicks: 0,
        view: this.sim.view(),
        events,
        rejections,
        result,
        replay: this.replay(),
      };
    }

    this.accumulatedGameMs += elapsedMs * this.speed;
    const dueTicks = Math.floor(this.accumulatedGameMs / MS_PER_TICK);
    const ticksToRun = Math.min(dueTicks, this.maxCatchUpTicks);

    let actualTicks = 0;
    for (let i = 0; i < ticksToRun; i++) {
      if (this.sim.over()) {
        break;
      }
      this.stepOneTick();
      actualTicks++;
    }

    if (this.sim.over()) {
      this.accumulatedGameMs = 0;
    } else if (actualTicks > 0) {
      this.accumulatedGameMs -= actualTicks * MS_PER_TICK;
      if (this.accumulatedGameMs < 0) {
        this.accumulatedGameMs = 0;
      }
    }

    const events = this.drainEvents();
    const over = this.sim.over();
    const remainingTicks = over ? 0 : Math.floor(this.accumulatedGameMs / MS_PER_TICK);
    const result = over ? this.sim.result() : undefined;
    const rejections = this.collectRejections(events, result);

    return {
      ticksAdvanced: actualTicks,
      tick: this.sim.tick(),
      over,
      remainingTicks,
      view: this.sim.view(),
      events,
      rejections,
      ...(over ? { result, replay: this.replay() } : {}),
    };
  }

  /**
   * Advances the simulation by exactly one tick without reading or modifying accumulated real time.
   */
  stepOnce(): SessionStepReport {
    if (this.sim.over()) {
      const events = this.drainEvents();
      const result = this.sim.result();
      const rejections = this.collectRejections(events, result);
      return {
        ticksAdvanced: 0,
        tick: this.sim.tick(),
        over: true,
        remainingTicks: 0,
        view: this.sim.view(),
        events,
        rejections,
        result,
        replay: this.replay(),
      };
    }

    this.stepOneTick();
    const events = this.drainEvents();
    const over = this.sim.over();
    if (over) {
      this.accumulatedGameMs = 0;
    }
    const remainingTicks = over ? 0 : Math.floor(this.accumulatedGameMs / MS_PER_TICK);
    const result = over ? this.sim.result() : undefined;
    const rejections = this.collectRejections(events, result);

    return {
      ticksAdvanced: 1,
      tick: this.sim.tick(),
      over,
      remainingTicks,
      view: this.sim.view(),
      events,
      rejections,
      ...(over ? { result, replay: this.replay() } : {}),
    };
  }

  private collectRejections(events: readonly SessionEvent[], cachedResult?: Result): Rejection[] {
    let hasReject = false;
    for (let i = 0; i < events.length; i++) {
      if (events[i]!.kind === EV_REJECT) {
        hasReject = true;
        break;
      }
    }
    if (!hasReject) {
      return [];
    }
    const allRejected = (cachedResult ?? this.sim.result()).record.rejected;
    if (allRejected.length <= this.emittedRejectCount) {
      return [];
    }
    const next = allRejected.slice(this.emittedRejectCount);
    this.emittedRejectCount = allRejected.length;
    return next;
  }

  private stepOneTick(): void {
    const tick = this.sim.tick();
    const tickCmds: Command[] = [];

    // 1. Player and external agent commands that arrived since the previous tick, in arrival order (0002 §8).
    if (this.pendingExternal.length > 0) {
      const drained = this.pendingExternal;
      this.pendingExternal = [];
      for (let i = 0; i < drained.length; i++) {
        const item = drained[i]!;
        const raw = item.cmd;
        tickCmds.push({
          tick,
          type: raw.type,
          squad: raw.squad,
          ...(raw.point !== undefined ? { point: { x: raw.point.x, y: raw.point.y } } : {}),
          ...(raw.node !== undefined && raw.node !== "" ? { node: raw.node } : {}),
          ...(raw.job !== undefined && raw.job !== "" ? { job: raw.job } : {}),
        });
        this.commandSources.push(item.source);
      }
    }

    // 2. Adjutant commands decided from the start-of-tick View (0002 §7.3 & §8).
    if (this.adjutant !== null) {
      const startView = this.sim.viewInto(this.viewBuf);
      const adjCmds = this.adjutant.act(startView);
      for (let i = 0; i < adjCmds.length; i++) {
        const raw = adjCmds[i]!;
        tickCmds.push({
          tick,
          type: raw.type,
          squad: raw.squad,
          ...(raw.point !== undefined ? { point: { x: raw.point.x, y: raw.point.y } } : {}),
          ...(raw.node !== undefined && raw.node !== "" ? { node: raw.node } : {}),
          ...(raw.job !== undefined && raw.job !== "" ? { job: raw.job } : {}),
        });
        this.commandSources.push("adjutant");
      }
    }

    this.sim.step(tickCmds);
  }
}

export function createSession(cfg: SessionConfig): Session {
  return new Session(cfg);
}
