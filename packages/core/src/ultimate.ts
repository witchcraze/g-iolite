/** Initial #155 debug trial. The normal game never opts into these values. */
export const ULTIMATE_CD_TICKS = 600;

export interface UltimateDef {
  readonly kind: "sweep" | "snipe" | "heal";
  readonly radius: number;
  readonly cap: number;
  readonly pct: number;
}

const rows: Readonly<Record<string, UltimateDef>> = {
  knight: { kind: "sweep", radius: 100, cap: 4, pct: 300 },
  ranger: { kind: "snipe", radius: 230, cap: 1, pct: 600 },
  sorcerer: { kind: "sweep", radius: 180, cap: 8, pct: 160 },
  bishop: { kind: "heal", radius: 180, cap: 4, pct: 400 },
  paladin: { kind: "sweep", radius: 120, cap: 6, pct: 400 },
  bowmaster: { kind: "snipe", radius: 300, cap: 1, pct: 800 },
  archmage: { kind: "sweep", radius: 240, cap: 12, pct: 200 },
  saint: { kind: "heal", radius: 240, cap: 6, pct: 500 },
};

export function ultimateForJob(name: string): UltimateDef | undefined {
  return Object.hasOwn(rows, name) ? rows[name] : undefined;
}
