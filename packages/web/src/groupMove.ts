import type { RunClientState } from "./client.js";

/** Selection is UI-only. A null set means the ordinary single-squad controls. */
export function toggleGroupSquad(selection: readonly number[], squad: number): number[] {
  return selection.includes(squad)
    ? selection.filter((q) => q !== squad)
    : [...selection, squad].sort((a, b) => a - b);
}

export function planGroupMove(state: RunClientState, selection: readonly number[]) {
  const targets: number[] = [];
  const skipped: string[] = [];
  if (state.status !== "running" || state.view === null) return { targets, skipped };
  for (const squad of [...new Set(selection)].sort((a, b) => a - b)) {
    const sq = state.view.squads[squad - 1];
    const reason =
      sq === undefined || !sq.deployed
        ? "未出撃"
        : sq.members <= sq.downed
          ? "全滅"
          : state.adjutantSquads[squad - 1]
            ? "女神ON"
            : null;
    if (reason === null) targets.push(squad);
    else skipped.push(`部隊${squad} ${reason}`);
  }
  return { targets, skipped };
}
