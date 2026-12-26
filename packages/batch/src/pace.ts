import {
  applyRunResult,
  legacyChartV5,
  firstFormation,
  isAvailable,
  newProfile,
  openItem,
  openRange,
  planRun,
  starsForRun,
  type ChartItem,
  type Formation,
  type Profile,
} from "@g-iolite/core/meta";
import { RULES_VERSION, TICKS_PER_MINUTE, resolveTuning, type Setup } from "@g-iolite/core";
import { createRunBot, type BotKindValue } from "@g-iolite/bots";
import type { SeedRange } from "./diversity.js";
import { runBlocks, type RunBlock, type RunStats } from "./diversityRun.js";
import { SearchRng } from "./search.js";
import { clock, distOf, formatColumns } from "./summary.js";

/** A way of playing: one bot, and another one for as long as only one squad is open. */
export interface PlayStyle {
  name: string;
  bot: BotKindValue;
  one_squad_bot?: BotKindValue;
}

/** A purchased item and, optionally, a new player-legal formation. Before the
 * first explicit choice the usual firstFormation is used; afterwards picks
 * persist until replaced (including the number of squads to bring). */
export interface PacePathStep {
  item: string;
  formation?: Pick<Formation, "squad_jobs" | "abilities">;
}

export interface PaceConfig {
  styles: PlayStyle[];
  /** The last purchase: cheapest eligible trunk by default; explicit path otherwise. */
  until: string;
  path?: PacePathStep[];
  bot_seed: number;
  seed_sets: SeedRange[];
  /** How many times the way through the chart is drawn. */
  draws: number;
  draw_seed: number;
  /** Runs, counted from 1, whose length is listed. */
  length_at_runs: number[];
}

/** One state of the chart, and the runs played from it. */
export interface PaceSetup {
  /** The item opened last; "" for the first state. */
  item: string;
  bot: BotKindValue;
  score_p50: number;
  stars_p50: number;
  /** 星章 of all the runs / their minutes, in 0.1: what the prices are set from (prototype-spec §4.5). */
  stars_per_minute_x10: number;
  length_p10: number;
  length_p50: number;
  length_p90: number;
  /** Explicit-path only: the actual pool preparation and jobs that appeared.
   * Equipped abilities are not evidence of activations. */
  played_setup?: Setup;
  squad_jobs_seen?: string[][];
  depth_p50?: number;
}

/** When an item opens, over the draws. Null when half of them never got there. */
export interface PaceOpening {
  item: string;
  price: number;
  runs_p50: number | null;
  /** Ticks spent in those runs; the time between runs is not counted. */
  ticks_p50: number | null;
  /** Explicit-path only, conditioned on draws that reached this purchase. */
  mp_after_purchase_p50?: number | null;
}

export interface PaceInvestment {
  /** Observed by drawing from played pools, not by a continuous human playtest.
   * Stop at goal or the run cap, excluding extra length_at_runs observations. */
  reached_draws: number;
  no_open_runs_p50: number;
  longest_no_open_streak_p50: number;
  mp_spent_p50: number;
  mp_saved_p50: number;
  /** Number of sampled runs spent in each preparation (same order as setups).
   * A preparation may have zero visits if several purchases fit one run. */
  state_runs: number[];
}

export interface PaceSet {
  seeds: SeedRange;
  setups: PaceSetup[];
  openings: PaceOpening[];
  lengths: { run: number; length_p50: number }[];
  investment?: PaceInvestment;
}

export interface PaceReport {
  code: string;
  rules: number;
  config: PaceConfig;
  styles: { name: string; sets: PaceSet[] }[];
}

/** A draw stops here, so that a style that earns nothing ends as well. */
export const MAX_RUNS_PER_DRAW = 1000;

const CONFIG_KEYS: Readonly<Record<keyof PaceConfig, true>> = {
  styles: true,
  until: true,
  path: true,
  bot_seed: true,
  seed_sets: true,
  draws: true,
  draw_seed: true,
  length_at_runs: true,
};

function fail(msg: string): never {
  throw new Error(`pace: config: ${msg}`);
}

function fieldsOf(v: unknown, where: string, keys: readonly string[]): void {
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    fail(`${where}: expected a JSON object`);
  }
  for (const key of Object.keys(v)) {
    if (!keys.includes(key)) {
      fail(`${where}: unknown field "${key}"`);
    }
  }
}

function checkInt(v: unknown, where: string, min: number, max = Number.MAX_SAFE_INTEGER): void {
  if (!Number.isSafeInteger(v) || (v as number) < min || (v as number) > max) {
    fail(`${where} must be an integer from ${min} to ${max}`);
  }
}

function checkList(v: unknown, where: string): void {
  if (!Array.isArray(v) || v.length === 0) {
    fail(`${where} must be a list with at least one entry`);
  }
}

export function parsePaceConfig(raw: string): PaceConfig {
  let cfg: PaceConfig;
  try {
    cfg = JSON.parse(raw) as PaceConfig;
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
  fieldsOf(cfg, "top level", Object.keys(CONFIG_KEYS));
  checkInt(cfg.bot_seed, "bot_seed", 0);
  checkInt(cfg.draws, "draws", 1);
  checkInt(cfg.draw_seed, "draw_seed", 0);
  checkList(cfg.seed_sets, "seed_sets");
  for (const s of cfg.seed_sets) {
    fieldsOf(s, "seed_sets", ["seed_start", "seed_count"]);
    checkInt(s.seed_start, "seed_start", 0);
    checkInt(s.seed_count, "seed_count", 1);
    checkInt(s.seed_start + s.seed_count - 1, "the last seed", 0);
  }
  checkList(cfg.length_at_runs, "length_at_runs");
  for (const n of cfg.length_at_runs) {
    checkInt(n, "length_at_runs", 1, MAX_RUNS_PER_DRAW);
  }
  const states = chartStates(cfg.until, cfg.path);
  checkList(cfg.styles, "styles");
  const names = new Set<string>();
  for (const s of cfg.styles) {
    fieldsOf(s, "style", ["name", "bot", "one_squad_bot"]);
    if (typeof s.name !== "string" || s.name === "" || names.has(s.name)) {
      fail("every style needs a name of its own");
    }
    names.add(s.name);
    for (const st of states) {
      createRunBot(botFor(s, st.setup), st.setup, 0);
    }
  }
  return cfg;
}

const botFor = (s: PlayStyle, setup: Setup): BotKindValue =>
  setup.squad_jobs.length === 1 ? (s.one_squad_bot ?? s.bot) : s.bot;

interface ChartState {
  item?: ChartItem;
  setup: Setup;
}

/** The fixed-formation pace model automatically buys only the common trunk.
 * Optional growth may affect that formation, but it needs an explicit
 * investment path instead of being assumed in every run.
 */
function isTrunkPurchase(item: ChartItem): boolean {
  return (
    item.effect.kind === "squads" ||
    item.effect.kind === "squad_limit" ||
    item.effect.kind === "tuning"
  );
}

/** A narrow explicit path: purchases and legal formations, not a second chart
 * or custom Setup/price language. The bot remains the style's independent choice. */
function explicitStates(until: string, path: readonly PacePathStep[]): ChartState[] {
  checkList(path, "path");
  const chart = legacyChartV5();
  let profile = newProfile();
  let selected: PacePathStep["formation"];
  const setupNow = (): Setup => {
    const range = openRange(profile, chart);
    if (!range.ok) return fail(range.errors.map((e) => e.detail).join("; "));
    const formation =
      selected === undefined ? firstFormation(range.value) : { ...selected, goddess_squads: [] };
    const plan = planRun(profile, formation, chart);
    if (!plan.ok) return fail(plan.errors.map((e) => e.detail).join("; "));
    return plan.value.setup;
  };
  const states: ChartState[] = [{ setup: setupNow() }];
  for (const step of path) {
    fieldsOf(step, "path step", ["item", "formation"]);
    if (typeof step.item !== "string" || step.item === "")
      fail("path item must be a nonempty string");
    const item = chart.find((it) => it.id === step.item);
    if (item === undefined) return fail(`path: unknown item "${step.item}"`);
    // Goddess ownership/growth cannot be modeled by this independent bot style.
    if (item.effect.kind.startsWith("goddess")) fail("path: goddess purchases are not modeled");
    // Affordability is applied by drawPace at the actual MP balance; this
    // validates the ownership/requirements of every hypothetical prefix.
    const bought = openItem({ ...profile, stars: item.price }, item.id, chart);
    if (!bought.ok) return fail(bought.errors.map((e) => e.detail).join("; "));
    profile = bought.value;
    if (step.formation !== undefined) {
      fieldsOf(step.formation, "path formation", ["squad_jobs", "abilities"]);
      checkList(step.formation.squad_jobs, "path formation squad_jobs");
      if (!step.formation.squad_jobs.every((job) => typeof job === "string"))
        fail("path formation squad_jobs must contain strings");
      if (!Array.isArray(step.formation.abilities)) fail("path formation abilities must be a list");
      for (const ability of step.formation.abilities) {
        fieldsOf(ability, "path formation ability", ["job", "ability"]);
        if (typeof ability.job !== "string" || typeof ability.ability !== "string")
          fail("path formation ability needs job and ability strings");
      }
      selected = step.formation;
    }
    states.push({ item, setup: setupNow() });
  }
  if (states.at(-1)!.item!.id !== until) fail("until must be the last path item");
  return states;
}

/** The first state, then legal trunk purchases, cheapest eligible first, within the target stage; or an explicit path. */
export function chartStates(until: string, path?: readonly PacePathStep[]): ChartState[] {
  if (path !== undefined) return explicitStates(until, path);
  const all = legacyChartV5().filter(isAvailable);
  const target = all.find((it) => it.id === until);
  if (target === undefined) {
    fail(`until: "${until}" is not an item that can be opened`);
  }
  if (!isTrunkPurchase(target)) {
    fail(
      `until: "${target.id}" is not a fixed-formation trunk purchase; optional formation and growth paths require an explicit investment model`,
    );
  }
  // Array sort is stable, so items of one price stay in the order of the chart.
  // Skip optional formation and growth paths (#316/#319/#486).
  // Do not include later stages even if a new item has a lower trial price.
  const items = all
    .filter((it) => it.stage <= target.stage && isTrunkPurchase(it))
    .sort((a, b) => a.price - b.price);
  const opened: string[] = [];
  const setupNow = (): Setup => {
    const profile: Profile = { stars: 0, opened: [...opened] };
    const range = openRange(profile, legacyChartV5());
    const plan = range.ok ? planRun(profile, firstFormation(range.value)) : range;
    if (!plan.ok) {
      return fail(plan.errors.map((e) => e.detail).join("; "));
    }
    return plan.value.setup;
  };
  const states: ChartState[] = [{ setup: setupNow() }];
  while (items.length > 0) {
    const next = items.findIndex((item) => item.requires.every((id) => opened.includes(id)));
    if (next === -1) break;
    const [item] = items.splice(next, 1);
    opened.push(item!.id);
    states.push({ item, setup: setupNow() });
    if (item!.id === until) return states;
  }
  return fail(`until: "${until}" cannot be reached by fixed-formation trunk purchases`);
}

const p50 = (vals: readonly number[]): number => distOf(vals).p50;

function setupRow(
  state: ChartState,
  bot: BotKindValue,
  runs: readonly RunStats[],
  explicit: boolean,
): PaceSetup {
  const stars = runs.map((r) => starsForRun(r).total);
  const length = distOf(runs.map((r) => r.length));
  const sum = (vals: readonly number[]): number => vals.reduce((a, b) => a + b, 0);
  return {
    item: state.item?.id ?? "",
    bot,
    score_p50: p50(runs.map((r) => r.score)),
    stars_p50: p50(stars),
    stars_per_minute_x10: Math.trunc(
      (sum(stars) * 10 * TICKS_PER_MINUTE) / Math.max(1, sum(runs.map((r) => r.length))),
    ),
    length_p10: length.p10,
    length_p50: length.p50,
    length_p90: length.p90,
    ...(explicit
      ? {
          played_setup: state.setup,
          squad_jobs_seen: state.setup.squad_jobs.map((_, q) =>
            [...new Set(runs.flatMap((run) => run.squad_jobs_seen[q]!))].sort((a, b) =>
              a < b ? -1 : a > b ? 1 : 0,
            ),
          ),
          depth_p50: p50(runs.map((run) => run.depth)),
        }
      : {}),
  };
}

/**
 * drawPace goes through the chart `draws` times: each run is one of the runs
 * played from the state reached so far, picked at random, and what its 星章 pay
 * for is opened before the next one. `played` has one list of runs per state.
 */
export function drawPace(
  items: readonly ChartItem[],
  played: readonly (readonly RunStats[])[],
  cfg: Pick<PaceConfig, "draws" | "draw_seed" | "length_at_runs" | "path">,
): Pick<PaceSet, "openings" | "lengths" | "investment"> {
  const rng = new SearchRng(cfg.draw_seed);
  const lastListed = Math.max(...cfg.length_at_runs);
  const openedAt = items.map(() => ({
    runs: [] as number[],
    ticks: [] as number[],
    mp: [] as number[],
  }));
  const explicit = cfg.path !== undefined;
  const stateRuns = played.map(() => 0);
  const investments: {
    reached: boolean;
    noOpen: number;
    longest: number;
    spent: number;
    saved: number;
  }[] = [];
  const lengths = cfg.length_at_runs.map(() => [] as number[]);
  for (let d = 0; d < cfg.draws; d++) {
    // An explicit path's different length must not shift the next draw's
    // common prefix. Keep the historical trunk's continuous stream intact.
    const drawRng = explicit ? new SearchRng(rng.next()) : rng;
    let profile = newProfile();
    let at = 0;
    let ticks = 0;
    let noOpen = 0,
      streak = 0,
      longest = 0,
      spent = 0,
      saved = 0;
    for (let n = 1; n <= MAX_RUNS_PER_DRAW && (at < items.length || n <= lastListed); n++) {
      const before = at;
      const pool = played[at]!;
      if (explicit) stateRuns[at]!++;
      const run = pool[drawRng.intn(pool.length)]!;
      ticks += run.length;
      cfg.length_at_runs.forEach((want, i) => {
        if (want === n) {
          lengths[i]!.push(run.length);
        }
      });
      profile = applyRunResult(profile, run);
      while (at < items.length) {
        // The TP-era pace driver must buy from the same historical chart as its played states.
        const next = openItem(profile, items[at]!.id, legacyChartV5());
        if (!next.ok) {
          break;
        }
        profile = next.value;
        if (explicit) {
          spent += items[at]!.price;
          openedAt[at]!.mp.push(profile.stars);
        }
        openedAt[at]!.runs.push(n);
        openedAt[at]!.ticks.push(ticks);
        at++;
      }
      if (explicit && before < items.length) {
        if (before === at) {
          noOpen++;
          longest = Math.max(longest, ++streak);
        } else {
          streak = 0;
        }
        saved = profile.stars;
      }
    }
    if (explicit) investments.push({ reached: at === items.length, noOpen, longest, spent, saved });
  }
  // Draws that never got there count as later than every other one.
  const median = (vals: readonly number[]): number | null => {
    const missing = new Array<number>(cfg.draws - vals.length).fill(Number.MAX_SAFE_INTEGER);
    const m = p50([...vals, ...missing]);
    return m === Number.MAX_SAFE_INTEGER ? null : m;
  };
  return {
    openings: items.map((it, i) => ({
      item: it.id,
      price: it.price,
      runs_p50: median(openedAt[i]!.runs),
      ticks_p50: median(openedAt[i]!.ticks),
      ...(explicit
        ? {
            mp_after_purchase_p50: openedAt[i]!.mp.length === 0 ? null : p50(openedAt[i]!.mp),
          }
        : {}),
    })),
    lengths: cfg.length_at_runs.map((run, i) => ({ run, length_p50: p50(lengths[i]!) })),
    ...(explicit
      ? {
          investment: {
            reached_draws: investments.filter((d) => d.reached).length,
            no_open_runs_p50: p50(investments.map((d) => d.noOpen)),
            longest_no_open_streak_p50: p50(investments.map((d) => d.longest)),
            mp_spent_p50: p50(investments.map((d) => d.spent)),
            mp_saved_p50: p50(investments.map((d) => d.saved)),
            state_runs: stateRuns,
          },
        }
      : {}),
  };
}

export async function runPace(
  cfg: PaceConfig,
  code: string,
  workers = 1,
  onStart?: (runs: number) => void,
): Promise<PaceReport> {
  const states = chartStates(cfg.until, cfg.path);
  const items = states.flatMap((s) => (s.item === undefined ? [] : [s.item]));
  const blocks = cfg.styles.flatMap((style) =>
    cfg.seed_sets.flatMap((seeds) =>
      states.map(({ setup }): RunBlock => ({
        bot: botFor(style, setup),
        setup,
        bot_seed: cfg.bot_seed,
        ...seeds,
      })),
    ),
  );
  onStart?.(blocks.reduce((n, b) => n + b.seed_count, 0));
  const played = await runBlocks(blocks, workers);
  let at = 0;
  return {
    code,
    rules: RULES_VERSION,
    config: cfg,
    styles: cfg.styles.map((style) => ({
      name: style.name,
      sets: cfg.seed_sets.map((seeds): PaceSet => {
        const runs = played.slice(at, at + states.length);
        at += states.length;
        return {
          seeds,
          setups: states.map((s, i) =>
            setupRow(s, botFor(style, s.setup), runs[i]!, cfg.path !== undefined),
          ),
          ...drawPace(items, runs, cfg),
        };
      }),
    })),
  };
}

const tenth = (n: number): string => `${Math.trunc(n / 10)}.${n % 10}`;

export function formatPace(r: PaceReport): string {
  const c = r.config;
  const last = chartStates(c.until, c.path).at(-1)!.setup;
  let out =
    `pace of the unlocks: code ${JSON.stringify(r.code)}, rules ${r.rules}, ` +
    `content ${resolveTuning(last.tuning).contentHash || "default"} with ${c.path === undefined ? "everything" : "path items"} opened\n` +
    `opened at: median run and minutes in runs over ${c.draws} draws, draw seed ${c.draw_seed}; "-" when half of the draws never opened it\n` +
    "No pass or fail: the numbers are only listed.\n";
  for (const style of r.styles) {
    for (const s of style.sets) {
      const { seed_start, seed_count } = s.seeds;
      out += `\n== ${style.name}, seeds ${seed_start}..${seed_start + seed_count - 1}\n`;
      out += formatColumns([
        [
          "opened up to",
          "price",
          "opened at run",
          "minutes",
          "bot",
          "score",
          "stars",
          "stars/min",
          "length p10",
          "median",
          "p90",
        ],
        ...s.setups.map((row, i) => {
          const o = s.openings[i - 1];
          return [
            row.item || "(first state)",
            o === undefined ? "-" : String(o.price),
            o === undefined ? "-" : String(o.runs_p50 ?? "-"),
            // Whole minutes, rounded: the draws are not finer than that.
            o === undefined || o.ticks_p50 === null
              ? "-"
              : String(Math.round(o.ticks_p50 / TICKS_PER_MINUTE)),
            row.bot,
            String(row.score_p50),
            String(row.stars_p50),
            tenth(row.stars_per_minute_x10),
            clock(row.length_p10),
            clock(row.length_p50),
            clock(row.length_p90),
          ];
        }),
      ]);
      out += `length of run ${s.lengths.map((l) => `${l.run}: ${clock(l.length_p50)}`).join(", ")}\n`;
      if (s.investment !== undefined) {
        const i = s.investment;
        out += `path: reached ${i.reached_draws}/${c.draws}; no-open runs p50 ${i.no_open_runs_p50}, longest streak p50 ${i.longest_no_open_streak_p50}; MP spent/saved p50 ${i.mp_spent_p50}/${i.mp_saved_p50} (until goal or cap)\n`;
        out += "prepared (pool jobs actually seen; equipped does not imply activation):\n";
        for (const [j, row] of s.setups.entries()) {
          const setup = row.played_setup!;
          const equipped = setup.abilities.map((a) => `${a.job}:${a.ability}`).join(",") || "-";
          const seen = row.squad_jobs_seen!.map((jobs) => jobs.join("/") || "-").join(",");
          out += `  ${row.item || "(first state)"}: ${setup.squad_jobs.join(",")}; equipped ${equipped}; seen ${seen}; depth p50 ${row.depth_p50}; sampled runs ${i.state_runs[j]}; balance after purchase p50 ${s.openings[j - 1]?.mp_after_purchase_p50 ?? "-"}\n`;
        }
      }
    }
  }
  return out;
}
