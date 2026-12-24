import type { ContentSet } from "@g-iolite/core/content";
import {
  ABILITY_PRESENTATIONS,
  ATTACK_STYLES,
  ENEMY_PRESENTATIONS,
  ENEMY_SHAPES,
  HP_BAR_STYLES,
  JOB_ICONS,
  JOB_MARKS,
  JOB_PRESENTATIONS,
  NODE_ICONS,
  NODE_PRESENTATIONS,
  type AbilityPresentation,
  type EnemyPresentation,
  type JobPresentation,
  type NodePresentation,
} from "./presentationRows.js";

export interface PresentationSet {
  readonly jobs: readonly JobPresentation[];
  readonly abilities: readonly AbilityPresentation[];
  readonly nodes: readonly NodePresentation[];
  readonly enemies: readonly EnemyPresentation[];
}

export const contentPresentation: PresentationSet = {
  jobs: JOB_PRESENTATIONS,
  abilities: ABILITY_PRESENTATIONS,
  nodes: NODE_PRESENTATIONS,
  enemies: ENEMY_PRESENTATIONS,
};

function byId<T extends { readonly id: string }>(rows: readonly T[]): ReadonlyMap<string, T> {
  return new Map(rows.map((row) => [row.id, row]));
}

const jobs = byId(contentPresentation.jobs);
const abilities = byId(contentPresentation.abilities);
const nodes = byId(contentPresentation.nodes);
const enemies = byId(contentPresentation.enemies);

export const jobPresentation = (id: string): JobPresentation | undefined => jobs.get(id);
export const abilityPresentation = (id: string): AbilityPresentation | undefined =>
  abilities.get(id);
export const nodePresentation = (id: string): NodePresentation | undefined => nodes.get(id);

// Unknown IDs retain the same safe rendering fallbacks as before; CI rejects
// missing entries in the actual content tables.
export function enemyPresentation(id: string): EnemyPresentation {
  return enemies.get(id) ?? enemies.get("normal")!;
}
export const enemyLabel = (id: string): string => enemies.get(id)?.label ?? id;

/** Validate the bidirectional match, including entries hidden by runtime fallbacks. */
export function checkPresentation(content: ContentSet, presentation: PresentationSet): string[] {
  const errs: string[] = [];
  const color = (v: number): boolean => Number.isInteger(v) && v >= 0 && v <= 0xffffff;
  const tiers = new Map(content.jobs.map((job) => [job.name, job.tier]));
  const rankMarksMatch = (row: JobPresentation): boolean => {
    const tier = tiers.get(row.id);
    return (
      Number.isInteger(row.rankMarks) &&
      row.rankMarks >= 0 &&
      row.rankMarks <= 3 &&
      (tier === undefined || row.rankMarks === Math.min(3, tier - 1))
    );
  };
  const check = <T extends { readonly id: string; readonly label: string }>(
    table: string,
    ids: readonly { readonly name: string }[],
    rows: readonly T[],
    validPreset: (row: T) => boolean,
  ): void => {
    const expected = new Set(ids.map((row) => row.name));
    const seen = new Set<string>();
    for (const row of rows) {
      const where = `${table} "${row.id}"`;
      if (seen.has(row.id)) errs.push(`${where}: duplicate presentation`);
      seen.add(row.id);
      if (!expected.has(row.id)) errs.push(`${where}: orphan presentation`);
      if (row.label.trim() === "") errs.push(`${where}: empty label`);
      if (!validPreset(row)) errs.push(`${where}: invalid preset`);
    }
    for (const id of expected) {
      if (!seen.has(id)) errs.push(`${table} "${id}": missing presentation`);
    }
  };
  check(
    "job",
    content.jobs,
    presentation.jobs,
    (row) =>
      JOB_MARKS.includes(row.mark) &&
      rankMarksMatch(row) &&
      JOB_ICONS.includes(row.icon) &&
      ATTACK_STYLES.includes(row.attack) &&
      color(row.color),
  );
  check("ability", content.abilities, presentation.abilities, (row) => row.effect === "none");
  check(
    "node",
    content.nodes,
    presentation.nodes,
    (row) => NODE_ICONS.includes(row.icon) && row.effect === "none",
  );
  check(
    "enemy",
    content.enemies,
    presentation.enemies,
    (row) =>
      ENEMY_SHAPES.includes(row.shape) &&
      HP_BAR_STYLES.includes(row.hp) &&
      ATTACK_STYLES.includes(row.attack) &&
      color(row.color) &&
      color(row.rim) &&
      color(row.hpColor) &&
      typeof row.fixed === "boolean" &&
      typeof row.apexRing === "boolean" &&
      Number.isFinite(row.size.world) &&
      row.size.world > 0 &&
      Number.isFinite(row.size.px) &&
      row.size.px > 0,
  );
  return errs;
}
