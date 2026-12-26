import {
  CommandType,
  FNV_OFFSET_HI,
  FNV_OFFSET_LO,
  RUN_TICKS,
  RejectReason,
  TICKS_PER_MINUTE,
  TICKS_PER_SECOND,
  addGamma,
  createViewBuffer,
  defaultSetup,
  fnvByte,
  newSim,
  seedToU64,
  splitmixMix,
  u64ToDecimal,
  validateSetup,
  type Command,
  type Result,
  type Setup,
  type U64,
  type View,
} from "@g-iolite/core";
import {
  BotKind,
  createRunBot,
  ultimateTrial,
  createFixed,
  defaultFixedScript,
  type Bot,
  type BotKindValue,
  type FixedScript,
} from "@g-iolite/bots";
import { runInWorkerPool } from "./pool.js";

export interface BatchConfig {
  bots: BotKindValue[];
  seed_start: number;
  seed_count: number;
  bot_seed: number;
  setup?: Setup;
  fixed_setup?: Setup;
  fixed_script?: FixedScript;
}

export interface Run {
  bot: BotKindValue;
  seed: number;
  bot_seed: string;
  commands_per_minute: number[];
  max_commands_per_minute: number;
  cap_rejections: number;
  attack_per_second_at_12: number;
  /** Adventurers that fell before 3:00, each fall counted (#122). */
  downs_first_3min: number;
  /**
   * Enemies on the map at the start of each minute from 1:00 (#122): entry
   * m-1 is the count at m:00, up to the end of the run. Standing Hikui are
   * not counted; beyond max_enemies one enemy stands for several (#116).
   */
  enemies_per_minute: number[];
  /** attackPerSecond of the whole party at the start of each minute from 0:00 (#133). */
  attack_per_minute: number[];
  /** When each accepted purchase was made (#133). */
  purchase_ticks: number[];
  /**
   * The longest stretch without a reward (prototype-spec §7.4, #133): no
   * purchase, nest destroyed, depth gained, or Hikui killed. The run's start
   * and end bound it.
   */
  longest_quiet: number;
  /** longest_quiet without counting purchases. */
  longest_milestone_gap: number;
  result: Result;
}

export interface Header {
  config: BatchConfig;
  code_version: string;
}

const MEASURE_TICK = 12 * 60 * TICKS_PER_SECOND;
const EARLY_DOWNS_TICKS = 3 * TICKS_PER_MINUTE;

const ALLOWED_CONFIG_KEYS = new Set([
  "bots",
  "seed_start",
  "seed_count",
  "bot_seed",
  "setup",
  "fixed_setup",
  "fixed_script",
]);

export function runSetup(cfg: BatchConfig): Setup {
  return cfg.setup ?? defaultSetup();
}

export function fixedRunSetup(cfg: BatchConfig): Setup {
  return cfg.fixed_setup ?? runSetup(cfg);
}

export function fixedRunScript(cfg: BatchConfig): FixedScript {
  return cfg.fixed_script ?? defaultFixedScript();
}

const SETUP_KEYS: Readonly<Record<keyof Setup, true>> = {
  unlocked: true,
  squad_jobs: true,
  squad_limit: true,
  start: true,
  abilities: true,
  ability_slots: true,
  ability_rules: true,
  ultimate_jobs: true,
  job_levels: true,
  ability_levels: true,
  ability_tp_trial: true,
  ultimate_levels: true,
  enemy_kinds: true,
  nest_composition: true,
  nest_composition_rules: true,
  guild_attack_trial: true,
  guild_attack_rules: true,
  nest_reward_trial: true,
  cancelled_wave_payout_trial: true,
  front_renewal_trial: true,
  ranged_standoff_trial: true,
  territory_rules: true,
  economy_rules: true,
  territory_lamp_trial: true,
  territory_site_strike_trial: true,
  territory_site_strike_guild_normalized: true,
  apex_kinds: true,
  no_boss: true,
  tuning: true,
};

/**
 * checkSetup throws with every problem of a setup, which may come straight
 * from JSON. The core's validateSetup expects the shape of Setup and ignores
 * fields it does not know, so the shape and the field names are checked here
 * first; the values, and the names inside `tuning`, are left to the core.
 */
export function checkSetup(setup: unknown, where: string): void {
  const errors: string[] = [];
  let shapeOk = true;
  // `name` is "" for the setup itself.
  const wrongType = (name: string, want: string): void => {
    shapeOk = false;
    errors.push(`${name} must be ${want}`.trimStart());
  };
  const fieldsOf = (
    v: unknown,
    name: string,
    keys: readonly string[],
  ): Record<string, unknown> | undefined => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) {
      wrongType(name, "an object");
      return undefined;
    }
    for (const key of Object.keys(v)) {
      if (!keys.includes(key)) {
        errors.push(`${name === "" ? "" : `${name}: `}unknown field "${key}"`);
      }
    }
    return v as Record<string, unknown>;
  };
  const listOf = (v: unknown, name: string): readonly unknown[] => {
    if (!Array.isArray(v)) {
      wrongType(name, "a list");
      return [];
    }
    return v;
  };

  const st = fieldsOf(setup, "", Object.keys(SETUP_KEYS));
  if (st !== undefined) {
    const unlocked = fieldsOf(st["unlocked"], "unlocked", ["jobs", "abilities"]);
    if (unlocked !== undefined) {
      listOf(unlocked["jobs"], "unlocked: jobs");
      listOf(unlocked["abilities"], "unlocked: abilities");
    }
    listOf(st["squad_jobs"], "squad_jobs");
    listOf(st["start"], "start").forEach((m, i) => fieldsOf(m, `start ${i}`, ["squad", "job"]));
    listOf(st["abilities"], "abilities").forEach((a, i) =>
      fieldsOf(a, `abilities ${i}`, ["job", "ability"]),
    );
    if (st["no_boss"] !== undefined && typeof st["no_boss"] !== "boolean") {
      wrongType("no_boss", "true or false");
    }
  }
  if (shapeOk) {
    errors.push(...validateSetup(setup as Setup));
  }
  if (errors.length > 0) {
    throw new Error(`${where}: ${errors.join("; ")}`);
  }
}

/** numberField reads a number, 0 when left out. */
function numberField(obj: Readonly<Record<string, unknown>>, key: string): number {
  const v = obj[key];
  if (v === undefined) {
    return 0;
  }
  if (typeof v !== "number") {
    throw new Error(`batch: config: ${key} must be a number, got ${JSON.stringify(v)}`);
  }
  return v;
}

export function parseConfigJson(raw: string): BatchConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`batch: config: ${err instanceof Error ? err.message : String(err)}`, {
      cause: err,
    });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("batch: config: expected JSON object");
  }
  const obj = parsed as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_CONFIG_KEYS.has(key)) {
      throw new Error(`batch: config: unknown field "${key}"`);
    }
  }
  const cfg: BatchConfig = {
    bots: Array.isArray(obj["bots"]) ? (obj["bots"] as BotKindValue[]) : [],
    seed_start: numberField(obj, "seed_start"),
    seed_count: numberField(obj, "seed_count"),
    bot_seed: numberField(obj, "bot_seed"),
  };
  if (obj["setup"] !== undefined) {
    cfg.setup = obj["setup"] as Setup;
  }
  if (obj["fixed_setup"] !== undefined) {
    cfg.fixed_setup = obj["fixed_setup"] as Setup;
  }
  if (obj["fixed_script"] !== undefined) {
    cfg.fixed_script = obj["fixed_script"] as FixedScript;
  }
  validateBatchConfig(cfg);
  return cfg;
}

export function validateBatchConfig(cfg: BatchConfig): void {
  if (!Array.isArray(cfg.bots) || cfg.bots.length === 0) {
    throw new Error("batch: config: no bots");
  }
  const st = runSetup(cfg);
  if (cfg.setup !== undefined) {
    checkSetup(cfg.setup, "batch: config: setup");
  }
  if (cfg.fixed_setup !== undefined) {
    checkSetup(cfg.fixed_setup, "batch: config: fixed_setup");
  }
  const seen = new Set<string>();
  for (const k of cfg.bots) {
    try {
      createRunBot(k, st, 0);
    } catch (err) {
      throw new Error(
        `batch: config: bot "${k}": ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }
    if (seen.has(k)) {
      throw new Error(`batch: config: bot "${k}" listed twice`);
    }
    seen.add(k);
  }
  if (!Number.isSafeInteger(cfg.seed_count) || cfg.seed_count <= 0) {
    throw new Error("batch: config: seed_count must be positive");
  }
  if (!Number.isSafeInteger(cfg.seed_start) || cfg.seed_start < 0) {
    throw new Error("batch: config: seed_start must be a non-negative safe integer");
  }
  if (!Number.isSafeInteger(cfg.seed_start + cfg.seed_count - 1)) {
    throw new Error("batch: config: seed range overflows");
  }
  if (!Number.isSafeInteger(cfg.bot_seed) || cfg.bot_seed < 0) {
    throw new Error("batch: config: bot_seed must be a non-negative safe integer");
  }
}

/**
 * botSeed derives a bot's 64-bit seed from the config's bot seed base and the
 * bot's kind: FNV-1a over the two, finished with SplitMix64. Legacy kinds match
 * Go's batch.BotSeed bit-for-bit. Ultimate trial aliases intentionally use
 * their baseline kind's namespace.
 */
export function botSeed(base: U64 | number | bigint | string, kind: string): U64 {
  const b = seedToU64(base);
  const h: U64 = { hi: FNV_OFFSET_HI, lo: FNV_OFFSET_LO };
  fnvByte(h, b.lo & 0xff);
  fnvByte(h, (b.lo >>> 8) & 0xff);
  fnvByte(h, (b.lo >>> 16) & 0xff);
  fnvByte(h, (b.lo >>> 24) & 0xff);
  fnvByte(h, b.hi & 0xff);
  fnvByte(h, (b.hi >>> 8) & 0xff);
  fnvByte(h, (b.hi >>> 16) & 0xff);
  fnvByte(h, (b.hi >>> 24) & 0xff);
  // Explicit ultimate trial aliases compare the exact same effective bot seed.
  const seedKind = ultimateTrial(kind)?.base ?? kind;
  for (let i = 0; i < seedKind.length; i++) {
    fnvByte(h, seedKind.charCodeAt(i) & 0xff);
  }
  addGamma(h);
  const out: U64 = { hi: 0, lo: 0 };
  splitmixMix(h.hi, h.lo, out);
  return out;
}

export function botSeedStr(base: U64 | number | bigint | string, kind: string): string {
  return u64ToDecimal(botSeed(base, kind));
}

export function attackPerSecond(v: View): number {
  let sum = 0;
  for (let i = 0; i < v.adventurers.length; i++) {
    const a = v.adventurers[i]!;
    sum += Math.trunc((a.attack * TICKS_PER_SECOND) / Math.max(a.interval, 1));
  }
  return sum;
}

export function commandsPerMinute(
  inputs: readonly Command[],
  res: Result,
): { perMinute: number[]; capRejections: number } {
  let end = res.end_tick;
  if (end < 0 || end >= RUN_TICKS) {
    end = RUN_TICKS - 1;
  }
  const per = new Array<number>(Math.trunc(end / TICKS_PER_MINUTE) + 1).fill(0);
  for (let i = 0; i < inputs.length; i++) {
    const m = Math.trunc(inputs[i]!.tick / TICKS_PER_MINUTE);
    if (m >= 0 && m < per.length) {
      per[m] = per[m]! + 1;
    }
  }
  let capped = 0;
  for (let i = 0; i < res.record.rejected.length; i++) {
    const r = res.record.rejected[i]!;
    const m = Math.trunc(r.tick / TICKS_PER_MINUTE);
    if (m >= 0 && m < per.length) {
      per[m] = per[m]! - 1;
    }
    if (r.reason === RejectReason.CommandCap) {
      capped++;
    }
  }
  return { perMinute: per, capRejections: capped };
}

/** The ticks of the accepted purchases, in order. */
export function purchaseTicks(inputs: readonly Command[], res: Result): number[] {
  const rejected = new Set<string>();
  for (const r of res.record.rejected) {
    rejected.add(`${r.tick}:${r.index}`);
  }
  const out: number[] = [];
  let index = 0;
  for (let i = 0; i < inputs.length; i++) {
    const c = inputs[i]!;
    index = i > 0 && inputs[i - 1]!.tick === c.tick ? index + 1 : 0;
    if (c.type === CommandType.Buy && !rejected.has(`${c.tick}:${index}`)) {
      out.push(c.tick);
    }
  }
  return out;
}

/** The ticks of nests destroyed, depths gained, and Hikui killed, in no order. */
function milestoneTicks(res: Result): number[] {
  const rec = res.record;
  return [
    ...rec.nests_destroyed.map((n) => n.tick),
    ...rec.depth_ticks,
    ...rec.apexes.filter((a) => a.kill_tick >= 0).map((a) => a.kill_tick),
  ];
}

/** The longest stretch from the start to `end` with none of `ticks` in it. */
export function longestGap(ticks: readonly number[], end: number): number {
  let gap = 0;
  let last = 0;
  for (const t of [...ticks, end].sort((a, b) => a - b)) {
    gap = Math.max(gap, t - last);
    last = t;
  }
  return gap;
}

function playBotWithInputs(
  kind: BotKindValue,
  setup: Setup,
  bot: Bot,
  runSeed: number,
  bSeedStr: string,
  observe?: (v: View) => void,
): { run: Run; inputs: Command[] } {
  const s = newSim({ seed: runSeed, setup });
  bot.useTerrain?.(s.terrainView());
  const viewBuf = createViewBuffer();
  let perSecond = -1;
  // Downed flags by adventurer id, to count each fall once (#122).
  const wasDowned: boolean[] = [];
  let earlyDowns = 0;
  const enemies: number[] = [];
  const attack: number[] = [];
  while (!s.over()) {
    const v = s.viewInto(viewBuf);
    if (v.tick === MEASURE_TICK) {
      perSecond = attackPerSecond(v);
    }
    if (v.tick % TICKS_PER_MINUTE === 0) {
      attack.push(attackPerSecond(v));
    }
    observe?.(v);
    // The View at 3:00 shows the falls of the last tick before it.
    if (v.tick <= EARLY_DOWNS_TICKS) {
      for (let i = 0; i < v.adventurers.length; i++) {
        const a = v.adventurers[i]!;
        if (a.downed && wasDowned[a.id] !== true) {
          earlyDowns++;
        }
        wasDowned[a.id] = a.downed;
      }
    }
    if (v.tick > 0 && v.tick % TICKS_PER_MINUTE === 0) {
      let n = v.enemies.length;
      for (let i = 0; i < v.apexes.length; i++) {
        if (v.apexes[i]!.present) {
          n--;
        }
      }
      enemies.push(n);
    }
    s.step(bot.act(v));
  }
  const res = s.result();
  const inputs = s.inputs();
  const { perMinute, capRejections } = commandsPerMinute(inputs, res);
  const purchases = purchaseTicks(inputs, res);
  const milestones = milestoneTicks(res);
  let maxPer = 0;
  for (let i = 0; i < perMinute.length; i++) {
    if (perMinute[i]! > maxPer) {
      maxPer = perMinute[i]!;
    }
  }
  return {
    run: {
      bot: kind,
      seed: runSeed,
      bot_seed: bSeedStr,
      commands_per_minute: perMinute,
      max_commands_per_minute: maxPer,
      cap_rejections: capRejections,
      attack_per_second_at_12: perSecond,
      downs_first_3min: earlyDowns,
      enemies_per_minute: enemies,
      attack_per_minute: attack,
      purchase_ticks: purchases,
      longest_quiet: longestGap([...purchases, ...milestones], res.end_tick),
      longest_milestone_gap: longestGap(milestones, res.end_tick),
      result: res,
    },
    inputs,
  };
}

/** play runs one bot; `observe` sees every tick's View but must not keep it (buffers are reused). */
export function play(
  kind: BotKindValue,
  setup: Setup,
  runSeed: number,
  bSeed: U64 | number | bigint | string,
  observe?: (v: View) => void,
): { run: Run; inputs: Command[] } {
  checkSetup(setup, "batch: setup");
  const seedU64 = seedToU64(bSeed);
  const bot = createRunBot(kind, setup, seedU64);
  return playBotWithInputs(kind, setup, bot, runSeed, u64ToDecimal(seedU64), observe);
}

export function playFixed(
  setup: Setup,
  script: FixedScript,
  runSeed: number,
): { run: Run; inputs: Command[] } {
  checkSetup(setup, "batch: setup");
  const bot = createFixed(script);
  return playBotWithInputs(BotKind.Fixed, setup, bot, runSeed, "0");
}

export function executeSync(cfg: BatchConfig): Run[] {
  validateBatchConfig(cfg);
  const n = cfg.seed_count * cfg.bots.length;
  const runs = new Array<Run>(n);
  const st = runSetup(cfg);
  const fSetup = fixedRunSetup(cfg);
  const fScript = fixedRunScript(cfg);
  const useCustomFixed = cfg.fixed_setup !== undefined || cfg.fixed_script !== undefined;
  const botSeeds = cfg.bots.map((k) => botSeed(cfg.bot_seed, k));

  for (let i = 0; i < n; i++) {
    const bi = i % cfg.bots.length;
    const kind = cfg.bots[bi]!;
    const seed = cfg.seed_start + Math.trunc(i / cfg.bots.length);
    if (kind === BotKind.Fixed && useCustomFixed) {
      runs[i] = playFixed(fSetup, fScript, seed).run;
    } else {
      runs[i] = play(kind, st, seed, botSeeds[bi]!).run;
    }
  }
  return runs;
}

/**
 * execute plays every seed of the range with every bot, using up to `workers`
 * worker_threads, and returns the runs ordered by seed and then by the bots'
 * order in the config. Output order is strictly deterministic.
 */
export async function execute(cfg: BatchConfig, workers = 1): Promise<Run[]> {
  validateBatchConfig(cfg);
  const n = cfg.seed_count * cfg.bots.length;
  const w = Math.max(1, Math.min(Math.trunc(workers), n));
  if (w <= 1) {
    return executeSync(cfg);
  }
  const chunkCount = Math.min(n, w * 4);
  const baseChunk = Math.trunc(n / chunkCount);
  const rem = n % chunkCount;
  const tasks: { startIdx: number; endIdx: number }[] = [];
  let cursor = 0;
  for (let c = 0; c < chunkCount; c++) {
    const size = baseChunk + (c < rem ? 1 : 0);
    tasks.push({ startIdx: cursor, endIdx: cursor + size });
    cursor += size;
  }

  const chunkResults = await runInWorkerPool<
    { kind: "batch"; cfg: BatchConfig; startIdx: number; endIdx: number },
    Run[]
  >(
    tasks.map((t) => ({ kind: "batch", cfg, startIdx: t.startIdx, endIdx: t.endIdx })),
    w,
  );

  const runs = new Array<Run>(n);
  let offset = 0;
  for (const chunk of chunkResults) {
    for (let i = 0; i < chunk.length; i++) {
      runs[offset++] = chunk[i]!;
    }
  }
  return runs;
}

export function marshalRun(r: Run): string {
  return JSON.stringify({ type: "run", ...r });
}

export function formatRunsJsonl(h: Header, runs: readonly Run[]): string {
  const lines: string[] = [JSON.stringify({ type: "header", header: h })];
  for (let i = 0; i < runs.length; i++) {
    lines.push(marshalRun(runs[i]!));
  }
  return lines.join("\n") + "\n";
}
