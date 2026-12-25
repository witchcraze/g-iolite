import { jobLineages } from "@g-iolite/session";

/** Keep each lineage's highest *opened* option. Unmapped jobs are never hidden,
 * so a new or unclassified choice remains reachable without an extra toggle. */
export function preferredJobChoices(opened: readonly string[]): string[] {
  const hidden = new Set<string>();
  for (const lineage of jobLineages()) {
    const available = lineage.filter((job) => opened.includes(job));
    for (const lower of available.slice(0, -1)) hidden.add(lower);
  }
  return opened.filter((job) => !hidden.has(job));
}

/** Only filter presentation. The current selection is still an option even
 * when it is lower-tier; no selection or ownership is mutated here. */
export function visibleJobChoices(
  opened: readonly string[],
  preferred: readonly string[],
  selected: string,
  showLower: boolean,
): string[] {
  if (showLower) return [...opened];
  return opened.includes(selected) && !preferred.includes(selected)
    ? [...preferred, selected]
    : [...preferred];
}
