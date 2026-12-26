import { abilityIndex, jobIndex } from "../content/index.js";
import { NORMAL_MAX_SQUADS, tables } from "../params.js";
import { firstStateSetup, validateSetup } from "../setup.js";
import {
  FIRST_ITEM_STAGE,
  defaultChart,
  JOB_BRANCHES,
  LAST_STAGE,
  abilityOwner,
  abilityRankRequirement,
  isAvailable,
  growthChartItems,
  jobPromotionRequirement,
  type Chart,
  type ChartEffect,
  type ChartItem,
} from "./chart.js";
import { goddessChartItems } from "./goddessChart.js";
import { firstFormation, openRange, planNormalRun, planRun } from "./plan.js";

/** The thing an effect sets. Items with the same target form one line of steps. */
function target(e: ChartEffect): string {
  switch (e.kind) {
    case "goddess":
      return `goddess ${e.goddess}`;
    case "goddess_level":
      return `goddess_level ${e.goddess} ${e.axis}`;
    case "lineage_ability_slots":
      return `${e.kind} ${e.lineage}`;
    case "tuning":
      return `tuning ${e.key}`;
    case "job":
    case "job_level":
    case "ultimate_level":
      return `${e.kind} ${e.job}`;
    case "ability":
    case "ability_level":
      return `${e.kind} ${e.ability}`;
    default:
      return e.kind;
  }
}

/** The step an effect sets, or undefined for effects without steps to grow. */
function step(e: ChartEffect): number | undefined {
  switch (e.kind) {
    case "squads":
      return e.count;
    case "squad_limit":
      return e.limit;
    case "ability_slots":
    case "lineage_ability_slots":
      return e.slots;
    case "job_level":
    case "ability_level":
    case "ultimate_level":
    case "goddess_level":
      return e.level;
    case "goddess_rank":
      return e.rank;
    default:
      return undefined;
  }
}

/** Every item reachable through requires, or the item where the walk came back to a cycle. */
function requirementsOf(
  chart: Chart,
  start: ChartItem,
): { all: readonly ChartItem[]; cycle: boolean } {
  const all: ChartItem[] = [];
  const queue = [start];
  for (let i = 0; i < queue.length; i++) {
    for (const id of queue[i]!.requires) {
      const need = chart.find((c) => c.id === id);
      if (need !== undefined && !all.includes(need)) {
        all.push(need);
        queue.push(need);
      }
    }
  }
  return { all, cycle: all.includes(start) };
}

/** Checks that a job-branch item does not pull in another job or another job's ability. */
function checkBranchIsolation(
  owner: string,
  all: readonly ChartItem[],
  add: (msg: string) => void,
): void {
  const branch = JOB_BRANCHES.find((b) => b.job === owner);
  for (const req of all) {
    if (
      req.effect.kind === "job" &&
      req.effect.job !== owner &&
      !branch?.upper.includes(req.effect.job)
    ) {
      add(`requires job "${req.effect.job}", not "${owner}"`);
    }
    if (req.effect.kind === "ability" && abilityOwner(req.effect.ability) !== owner) {
      add(`requires ability "${req.effect.ability}" of another job`);
    }
  }
}

/** Reports every problem of an unlock chart. Run by the tests on every CI run (0002 §5.2). */
export function checkChart(chart: Chart, legacy = false): string[] {
  const errs: string[] = [];
  const starterJobs = firstStateSetup().unlocked.jobs;
  const goddessRows = goddessChartItems(legacy);
  const growthRows = growthChartItems(legacy);

  for (let i = 0; i < chart.length; i++) {
    const it = chart[i]!;
    const add = (msg: string): void => {
      errs.push(`item "${it.id}": ${msg}`);
    };

    if (it.id === "") {
      add("empty id");
    }
    if (chart.findIndex((c) => c.id === it.id) !== i) {
      add("repeated id");
      continue;
    }
    if (!Number.isSafeInteger(it.price) || it.price < 1) {
      add(`price ${it.price}, want an integer of 1 or more`);
    }
    if (!Number.isSafeInteger(it.stage) || it.stage < FIRST_ITEM_STAGE || it.stage > LAST_STAGE) {
      add(`stage ${it.stage} is outside ${FIRST_ITEM_STAGE}..${LAST_STAGE}`);
    }

    const e = it.effect;
    if (
      (e.kind === "job" || e.kind === "job_level" || e.kind === "ultimate_level") &&
      jobIndex(tables, e.job) < 0
    ) {
      add(`unknown job "${e.job}"`);
    }
    if (
      (e.kind === "ability" || e.kind === "ability_level") &&
      abilityIndex(tables, e.ability) < 0
    ) {
      add(`unknown ability "${e.ability}"`);
    }
    const s = step(e);
    if (s !== undefined && (!Number.isSafeInteger(s) || s < 1)) {
      add(`${target(e)} ${s}, want an integer of 1 or more`);
    }
    if (e.kind === "squads" && e.count > NORMAL_MAX_SQUADS) {
      add(`squad_jobs has ${e.count} entries, want 1 to ${NORMAL_MAX_SQUADS} in normal play`);
    }

    for (const id of it.requires) {
      const at = chart.findIndex((c) => c.id === id);
      if (at < 0) {
        add(`requires "${id}", which does not exist`);
      } else if (at > i) {
        add(`is listed before "${id}", which it requires`);
      } else if (it.price <= chart[at]!.price) {
        // Later items cost more (prototype-spec §4.5).
        add(`price ${it.price} is not above ${chart[at]!.price}, the price of "${id}"`);
      }
    }
    if (!legacy) {
      const expected = defaultChart().find((row) => row.id === it.id);
      if (
        expected === undefined ||
        expected.stage !== it.stage ||
        expected.requires.length !== it.requires.length ||
        expected.requires.some((id) => !it.requires.includes(id))
      ) {
        add("invalid normal progression stage or dependency");
      }
    }
    const { all, cycle } = requirementsOf(chart, it);
    if (cycle) {
      add("requires itself (cycle)");
      continue;
    }

    // The stages open in order inside each branch (prototype-spec §4.4): no item
    // waits for a later stage, and only starter-job abilities skip stage 4 because
    // the starter job is already open from stage 1.
    if (all.some((c) => c.stage > it.stage)) {
      add("requires an item of a later stage");
    }
    const owner =
      e.kind === "ability" || e.kind === "ability_level" ? abilityOwner(e.ability) : undefined;
    const isStarterAbility =
      e.kind === "ability" && owner !== undefined && starterJobs.includes(owner);
    const isGoddessRow =
      e.kind === "goddess_rank" || e.kind === "goddess" || e.kind === "goddess_level";
    // Independent stage-7 goddess branch starts from the common trunk. Only
    // the known identity/tier/axis rows with their direct prerequisites qualify.
    if (isGoddessRow) {
      const expected = goddessRows.find((row) => row.id === it.id);
      if (
        expected === undefined ||
        it.stage !== expected.stage ||
        target(e) !== target(expected.effect) ||
        step(e) !== step(expected.effect) ||
        it.requires.length !== expected.requires.length ||
        expected.requires.some((id) => !it.requires.includes(id))
      ) {
        add("invalid goddess gate, identity or growth dependency");
      }
    }
    const isGrowthRow =
      e.kind === "job_level" || e.kind === "ability_level" || e.kind === "ultimate_level";
    if (isGrowthRow) {
      const expected = growthRows.find((row) => row.id === it.id);
      if (
        expected === undefined ||
        it.stage !== expected.stage ||
        target(e) !== target(expected.effect) ||
        step(e) !== step(expected.effect) ||
        it.requires.length !== expected.requires.length ||
        expected.requires.some((id) => !it.requires.includes(id))
      ) {
        add("invalid growth gate, identity or progression dependency");
      }
    }
    if (
      legacy &&
      it.stage > FIRST_ITEM_STAGE &&
      !isStarterAbility &&
      !isGoddessRow &&
      !isGrowthRow &&
      !all.some((c) => c.stage === it.stage - 1)
    ) {
      add(`requires no item of stage ${it.stage - 1}`);
    }
    if (isAvailable(it) && all.some((c) => !isAvailable(c))) {
      add("requires an item that is not available yet");
    }

    // The #173 rank line is in the same family, independent of abilities.
    if (e.kind === "job") {
      const predecessor = jobPromotionRequirement(e.job);
      if (
        predecessor !== undefined &&
        (it.requires.length !== 1 || it.requires[0] !== predecessor)
      ) {
        add(`promotion requires "${predecessor}" only`);
      }
    }

    if (e.kind === "lineage_ability_slots") {
      const branch = JOB_BRANCHES.find((b) => b.job === e.lineage);
      if (branch === undefined || (e.slots !== 2 && e.slots !== 3)) {
        add("unknown lineage or invalid ability slot count");
      } else {
        const required = [`job_${branch.upper[e.slots - 2]}`];
        if (e.slots === 3) required.push(`ability_slots_${branch.job}_2`);
        if (
          it.requires.length !== required.length ||
          required.some((id) => !it.requires.includes(id))
        ) {
          add(`requires only ${required.join(", ")}`);
        }
        for (const req of all) {
          if (
            (req.effect.kind === "job" &&
              req.effect.job !== branch.job &&
              !branch.upper.includes(req.effect.job)) ||
            (req.effect.kind === "lineage_ability_slots" && req.effect.lineage !== branch.job)
          ) {
            add(`requires "${req.id}" from another lineage`);
          }
        }
      }
    }

    // Branch ownership checks (prototype-spec §4.4, #316).
    if (e.kind === "ability" && owner !== undefined) {
      if (starterJobs.includes(owner)) {
        if (legacy && !all.some((c) => c.stage === 3 && c.effect.kind === "squad_limit")) {
          add("requires no stage 3 squad_limit item");
        }
      } else if (!all.some((c) => c.effect.kind === "job" && c.effect.job === owner)) {
        add(`does not require job "${owner}"`);
      }
      const rank = abilityRankRequirement(it.id);
      if (rank !== undefined && !it.requires.includes(rank)) {
        add(`does not require rank "${rank}"`);
      }
      checkBranchIsolation(owner, all, add);
    } else if (e.kind === "ability_level") {
      if (!all.some((c) => c.effect.kind === "ability" && c.effect.ability === e.ability)) {
        add(`does not require ability "${e.ability}"`);
      }
      if (owner !== undefined) {
        checkBranchIsolation(owner, all, add);
      }
    } else if (e.kind === "job_level" || e.kind === "ultimate_level") {
      if (
        !starterJobs.includes(e.job) &&
        !all.some((c) => c.effect.kind === "job" && c.effect.job === e.job)
      ) {
        add(`does not require job "${e.job}"`);
      }
      const branch = JOB_BRANCHES.find((b) => b.job === e.job || b.upper.includes(e.job));
      if (branch !== undefined) checkBranchIsolation(branch.job, all, add);
    }

    // One line per target: the later step requires the earlier one and goes
    // further, so the last opened step is the one that counts.
    for (const before of chart.slice(0, i)) {
      if (target(before.effect) !== target(e)) {
        continue;
      }
      const b = step(before.effect);
      if (e.kind === "job" || e.kind === "ability" || e.kind === "goddess") {
        add(`opens the same thing as "${before.id}"`);
      } else if (!all.includes(before)) {
        add(`sets ${target(e)} like "${before.id}" but does not require it`);
      } else if (b !== undefined && s !== undefined && s <= b) {
        add(`does not raise ${target(e)} above "${before.id}"`);
      }
    }
  }
  if (errs.length > 0) {
    return errs;
  }

  // Open the items one by one and let the core check each setup: tuning ranges,
  // squad counts, limits.
  const opened: string[] = [];
  for (const it of chart) {
    if (!isAvailable(it)) {
      continue;
    }
    opened.push(it.id);
    const profile = { stars: 0, opened: [...opened] };
    const range = openRange(profile, chart);
    if (!range.ok) {
      errs.push(...range.errors.map((x) => `item "${it.id}": ${x.detail}`));
      continue;
    }
    const plan = (legacy ? planRun : planNormalRun)(profile, firstFormation(range.value), chart);
    const problems = plan.ok ? validateSetup(plan.value.setup) : plan.errors.map((x) => x.detail);
    errs.push(...problems.map((p) => `item "${it.id}": ${p}`));
  }
  return errs;
}
