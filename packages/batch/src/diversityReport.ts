import type {
  DiversityReport,
  GrowthPoint,
  OptionCount,
  OptionPair,
  SeedCounts,
  TopEntry,
} from "./diversity.js";
import type {
  Addition,
  Comparison,
  PairDiff,
  Replacement,
  StatDiff,
  VersionChange,
} from "./diversityRecord.js";
import { fieldedPart, type LoadoutStats } from "./diversityRun.js";
import type { Loadout } from "./search.js";
import { formatColumns, percent } from "./summary.js";

const SETS = [0, 1] as const;
const SET_NAMES = ["A", "B"] as const;

const signed = (n: number): string => (n > 0 ? `+${n}` : String(n));
const tenth = (n: number): string => `${Math.trunc(n / 10)}.${Math.abs(n % 10)}%`;
const list = (names: readonly string[]): string => (names.length === 0 ? "-" : names.join(", "));
const optionName = (o: { kind: string; name: string }): string => `${o.kind} ${o.name}`;

/** Jobs by squad, then abilities by job. What `used` lacks is put in brackets. */
function loadoutName(l: Loadout, used?: ReturnType<typeof fieldedPart>): string {
  const jobs = l.squad_jobs.map((j, q) =>
    used !== undefined && used.squad_jobs[q] === "" ? `(${j})` : j,
  );
  const abilities = l.abilities.map((a) => {
    const name = `${a.job}:${a.ability}`;
    return used !== undefined && !used.abilities.some((u) => u.job === a.job) ? `(${name})` : name;
  });
  return `${jobs.join(",")} | ${abilities.length === 0 ? "no abilities" : abilities.join(" ")}`;
}

const STAT_HEADER = [
  "seeds",
  "median",
  "p10",
  "kills",
  "nests",
  "hikui",
  "killed",
  "15:00",
  "depth",
  "squads",
  "goddess mv/buy",
];

function statCells(s: LoadoutStats): string[] {
  return [
    String(s.score_p50),
    String(s.score_p10),
    String(s.kills_p50),
    String(s.nests_p50),
    String(s.apex_p50),
    tenth(s.kill_rate_x10),
    percent(s.won, s.runs),
    String(s.depth_p50),
    s.squad_max_p50.map((p50, q) => `${p50}(${s.squad_max[q]!})`).join("/"),
    `${s.goddess_moves_p50}/${s.goddess_buys_p50}`,
  ];
}

function topTable(top: readonly TopEntry[]): string {
  const rows = [["#", ...STAT_HEADER, "loadout (brackets: nobody used it)"]];
  top.forEach((e, rank) => {
    for (const i of SETS) {
      rows.push([
        i === 0 ? String(rank + 1) : "",
        SET_NAMES[i],
        ...statCells(e.sets[i]),
        loadoutName(e, fieldedPart(e, e.sets[i])),
      ]);
    }
  });
  return formatColumns(rows);
}

/** Sorts the options by where they made the top entries (#117). */
export function groupOptions(
  options: readonly OptionCount[],
  topCount: number,
): { neither: string[]; only_a: string[]; only_b: string[]; every: string[] } {
  const names = (f: (a: number, b: number) => boolean): string[] =>
    options.filter((o) => f(o.counts[0], o.counts[1])).map(optionName);
  return {
    neither: names((a, b) => a === 0 && b === 0),
    only_a: names((a, b) => a > 0 && b === 0),
    only_b: names((a, b) => a === 0 && b > 0),
    every: names((a, b) => a === topCount && b === topCount),
  };
}

const PAIR_HEADER = [
  "first",
  "second",
  ...SET_NAMES.flatMap((s) => [`${s} higher`, "equal", "lower"]),
];

function pairCells(p: OptionPair | PairDiff, cell: (n: number) => string): string[] {
  const counts = (s: SeedCounts): string[] => [cell(s.higher), cell(s.equal), cell(s.lower)];
  return [optionName({ kind: p.kind, name: p.first }), p.second, ...p.sets.flatMap(counts)];
}

/** Shown only when every loadout that differs in what was used made the top (#222). */
function pairTable(pairs: readonly OptionPair[]): string {
  const title = "options compared on the same seeds (every used loadout is in the top)\n";
  if (pairs.length === 0) {
    return `${title}no two entries differ in one option only\n`;
  }
  const result = (p: OptionPair): string =>
    p.never_worse.length === 0
      ? "each is sometimes worse"
      : `${p.never_worse.join(" and ")} NEVER WORSE: suspected strict upgrade`;
  return (
    title +
    formatColumns([
      [...PAIR_HEADER, "loadout pairs", "result"],
      ...pairs.map((p) => [...pairCells(p, String), String(p.loadouts), result(p)]),
    ])
  );
}

function pairDiffTable(pairs: readonly PairDiff[] | null | undefined): string {
  if (pairs === undefined) {
    return "options compared on the same seeds: not in this record\n";
  }
  if (pairs === null || pairs.length === 0) {
    return "";
  }
  return (
    "options compared on the same seeds\n" +
    formatColumns([
      [...PAIR_HEADER, "never worse: record", "now"],
      ...pairs.map((p) => [
        ...pairCells(p, signed),
        list(p.never_worse.record),
        list(p.never_worse.now),
      ]),
    ])
  );
}

export function formatDiversity(r: DiversityReport): string {
  const c = r.config;
  const range = (s: { seed_start: number; seed_count: number }): string =>
    `${s.seed_start}..${s.seed_start + s.seed_count - 1}`;
  let out =
    `diversity check: code ${JSON.stringify(r.versions.code)}, rules ${r.versions.rules}, tables ${r.versions.tables}\n` +
    `selection seeds ${range(c.select)}; A = seeds ${range(c.confirm[0])}, B = seeds ${range(c.confirm[1])}\n` +
    "No pass or fail: the numbers are only listed.\n";
  for (const s of r.stages) {
    out += `\n== stage ${s.name}: ${s.candidates} candidates, content ${s.content_hash || "default"}\n`;
    for (const b of s.bots) {
      const g = groupOptions(b.options, b.top.length);
      out += `\n-- ${s.name} / ${b.bot}: top ${b.top.length}\n${topTable(b.top)}`;
      out += `\noption counts in the top ${b.top.length} (fielded only)\n`;
      out += formatColumns([
        ["option", "A", "B"],
        ...b.options.map((o) => [optionName(o), String(o.counts[0]), String(o.counts[1])]),
      ]);
      out += `in neither: ${list(g.neither)}\n`;
      out += `only in A: ${list(g.only_a)}\n`;
      out += `only in B: ${list(g.only_b)}\n`;
      out += `in every entry: ${list(g.every)}\n`;
      if (b.pairs) {
        out += pairTable(b.pairs);
      }
    }
  }
  out += "\n== growth by stage (medians over the top entries)\n";
  const grew = (v: boolean | undefined): string => (v === undefined ? "-" : v ? "yes" : "NO");
  const rows = [["bot", "seeds", "stage", "median", "grew", "p10", "grew"]];
  for (const g of r.growth) {
    for (const i of SETS) {
      g.sets[i].forEach((p: GrowthPoint) =>
        rows.push([
          g.bot,
          SET_NAMES[i],
          p.stage,
          String(p.score_p50),
          grew(p.p50_grew),
          String(p.score_p10),
          grew(p.p10_grew),
        ]),
      );
    }
  }
  return out + formatColumns(rows);
}

function formatVersions(v: VersionChange): string {
  const row = (name: string, a: string, b: string): string[] => [
    name,
    a || "-",
    b || "-",
    a === "" || b === "" ? "UNKNOWN" : a === b ? "same" : "DIFFERENT",
  ];
  return (
    formatColumns([
      ["version", "record", "now", ""],
      row("code", v.record.code, v.now.code),
      row("rules", String(v.record.rules), String(v.now.rules)),
      row("tables", v.record.tables, v.now.tables),
    ]) + `stages whose tuning hash changed: ${list(v.content_changed)}\n`
  );
}

export function formatComparison(c: Comparison): string {
  const cells = (d: StatDiff): string[] => [
    signed(d.score_p50),
    signed(d.score_p10),
    signed(d.kills_p50),
    signed(d.nests_p50),
    signed(d.apex_p50),
    `${d.kill_rate_x10 < 0 ? "-" : d.kill_rate_x10 > 0 ? "+" : ""}${tenth(Math.abs(d.kill_rate_x10))}`,
    signed(d.won),
    signed(d.depth_p50),
  ];
  let out =
    "comparison with the record (now - record; no pass or fail)\n" + formatVersions(c.versions);
  for (const s of c.stages) {
    for (const b of s.bots) {
      const rows = [["#", ...STAT_HEADER.slice(0, 9), "loadout"]];
      b.top.forEach((e, rank) => {
        for (const i of SETS) {
          rows.push([
            i === 0 ? String(rank + 1) : "",
            SET_NAMES[i],
            ...cells(e.sets[i]),
            loadoutName(e.loadout),
          ]);
        }
      });
      out += `\n-- ${s.name} / ${b.bot}\n${formatColumns(rows)}`;
      const moved = b.options.filter((o) => o.counts[0] !== 0 || o.counts[1] !== 0);
      out += `option counts that changed (A/B): ${list(
        moved.map((o) => `${optionName(o)} ${signed(o.counts[0])}/${signed(o.counts[1])}`),
      )}\n`;
      out += pairDiffTable(b.pairs);
    }
  }
  const rows = [["bot", "seeds", "stage", "median step", "p10 step"]];
  for (const g of c.growth) {
    for (const i of SETS) {
      for (const p of g.sets[i].slice(1)) {
        rows.push([g.bot, SET_NAMES[i], p.stage, signed(p.p50_step), signed(p.p10_step)]);
      }
    }
  }
  return `${out}\n== change of the growth from the stage before\n${formatColumns(rows)}`;
}

function verdict(r: Replacement): string {
  if (r.pairs === 0) {
    return "not measured";
  }
  return r.never_worse ? "NEVER WORSE: suspected strict upgrade" : "sometimes worse";
}

export function formatAddition(a: Addition): string {
  let out = "elements added since the record (no pass or fail)\n" + formatVersions(a.versions);
  const v = a.versions;
  if (v.record.rules !== v.now.rules || v.content_changed.length > 0) {
    out +=
      "the recorded numbers come from other rules or tuning and are not comparable with the new ones; make the record again first\n";
  }
  for (const s of a.stages) {
    out += `\n== stage ${s.name}: added ${list(s.added.map(optionName))}; ${s.candidates} candidates hold them\n`;
    if (s.candidates === 0) {
      continue;
    }
    for (const b of s.bots) {
      out += `\n-- ${s.name} / ${b.bot}: new, played now\n${topTable(b.top)}`;
      out += `\n-- ${s.name} / ${b.bot}: from the record, not played again\n${topTable(b.recorded)}`;
    }
  }
  out +=
    "\n== replacement check (reactive, selection seeds; the added element in place of the existing one)\n";
  return (
    out +
    formatColumns([
      ["added", "existing", "pairs", "better", "equal", "worse", "unused", "result"],
      ...a.replacements.map((r) => [
        optionName({ kind: r.kind, name: r.added }),
        r.existing,
        String(r.pairs),
        String(r.better),
        String(r.equal),
        String(r.worse),
        String(r.unused),
        verdict(r),
      ]),
    ])
  );
}
