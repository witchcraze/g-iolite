// The first four colors are also the legacy map/HUD palette. New trial squads
// have distinct colors and numbered controls; color alone is not their identity.
const SQUAD_COLORS = [
  0x38bdf8, 0x4ade80, 0xc084fc, 0xfbbf24, 0xfb7185, 0x2dd4bf, 0xfb923c, 0xa5b4fc, 0x84cc16,
  0xe879f9, 0x60a5fa, 0xfda4af, 0x22d3ee, 0xbef264, 0xd8b4fe, 0xfdba74, 0xf472b6, 0x34d399,
  0x818cf8, 0xfde047,
] as const;

export function squadColor(squad: number): number {
  return SQUAD_COLORS[squad - 1] ?? SQUAD_COLORS[0];
}
