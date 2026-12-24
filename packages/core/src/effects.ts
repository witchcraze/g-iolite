import { Condition, EffectKind, Tag, tagAny, type Effect, type TagBits } from "./content/index.js";

export interface AdvStats {
  speed: number;
  rng: number;
  interval: number;
  takenPM: number;
  splashPct: number;
  splashR: number;
  burstPct: number;
  burstR: number;
  slowPct: number;
  slowTicks: number;
  tauntR: number;
  healPct: number;
  healR: number;
  // Strongest active candidate (the usual one-aura fast path).
  auraPct: number;
  auraR: number;
  auraTag: TagBits;
  auraPrimary: Effect | undefined;
  auraFallbacks: Effect[] | undefined;
  auraFallbackCount: number;
  vsTag0: Effect | undefined;
  vsTag1: Effect | undefined;
  vsTagCount: number;
  vsTagExtras: Effect[] | undefined;
  quickPct: number;
}

export function createEmptyAdvStats(): AdvStats {
  return {
    speed: 0,
    rng: 0,
    interval: 1,
    takenPM: 1000,
    splashPct: 0,
    splashR: 0,
    burstPct: 0,
    burstR: 0,
    slowPct: 0,
    slowTicks: 0,
    tauntR: 0,
    healPct: 0,
    healR: 0,
    auraPct: 0,
    auraR: 0,
    auraTag: Tag.None,
    auraPrimary: undefined,
    auraFallbacks: undefined,
    auraFallbackCount: 0,
    vsTag0: undefined,
    vsTag1: undefined,
    vsTagCount: 0,
    vsTagExtras: undefined,
    quickPct: 0,
  };
}

export function hitDamage(attack: number, st: AdvStats, target: TagBits): number {
  let pct = 100;
  if (st.vsTagCount >= 1 && st.vsTag0 !== undefined && tagAny(target, st.vsTag0.tag)) {
    pct += st.vsTag0.amount;
  }
  if (st.vsTagCount >= 2 && st.vsTag1 !== undefined && tagAny(target, st.vsTag1.tag)) {
    pct += st.vsTag1.amount;
  }
  for (let i = 2; i < st.vsTagCount; i++) {
    const e = st.vsTagExtras![i - 2]!;
    if (tagAny(target, e.tag)) pct += e.amount;
  }
  return Math.trunc((attack * pct) / 100);
}

export function applyEffectToStats(st: AdvStats, e: Effect, speedPctRef: { v: number }): void {
  const amt = e.amount;
  switch (e.kind) {
    case EffectKind.DamageTaken:
      st.takenPM = Math.trunc((st.takenPM * (100 - amt)) / 100);
      break;
    case EffectKind.Speed:
      speedPctRef.v += amt;
      break;
    case EffectKind.Range:
      st.rng += amt;
      break;
    case EffectKind.DamageVsTag:
      if (st.vsTagCount === 0) {
        st.vsTag0 = e;
        st.vsTagCount = 1;
      } else if (st.vsTagCount === 1) {
        st.vsTag1 = e;
        st.vsTagCount = 2;
      } else {
        (st.vsTagExtras ??= [])[st.vsTagCount - 2] = e;
        st.vsTagCount++;
      }
      break;
    case EffectKind.SlowOnHit:
      if (amt > st.slowPct) st.slowPct = amt;
      if (e.ticks > st.slowTicks) st.slowTicks = e.ticks;
      break;
    case EffectKind.Splash:
      st.splashPct += amt;
      if (e.radius > st.splashR) st.splashR = e.radius;
      break;
    case EffectKind.KillBurst:
      st.burstPct += amt;
      if (e.radius > st.burstR) st.burstR = e.radius;
      break;
    case EffectKind.QuickCast:
      st.quickPct += amt;
      break;
    case EffectKind.Taunt:
      if (e.radius > st.tauntR) st.tauntR = e.radius;
      break;
    case EffectKind.Heal:
      if (amt > st.healPct) {
        st.healPct = amt;
        st.healR = e.radius;
      }
      break;
    case EffectKind.GuardAura:
      // Keep weaker/equal effects as fallbacks, since their tag and radius
      // may differ. Allocate only when an emitter first needs a fallback and
      // reuse the buffer across stats passes.
      if (amt > st.auraPct) {
        if (st.auraPrimary !== undefined) {
          (st.auraFallbacks ??= [])[st.auraFallbackCount++] = st.auraPrimary;
        }
        st.auraPrimary = e;
        st.auraPct = amt;
        st.auraR = e.radius;
        st.auraTag = e.tag;
      } else {
        (st.auraFallbacks ??= [])[st.auraFallbackCount++] = e;
      }
      break;
  }
}

export { Condition, EffectKind };
