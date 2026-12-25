import { describe, expect, it } from "vitest";
import { defaultContent, EffectKind, type Ability, type Effect } from "../src/content/index.js";
import { resolveAbilityGrowth } from "../src/ability-growth.js";

const abilities = defaultContent().abilities;
const all = abilities.map((a) => a.name);

function resolved(raw: unknown, unlocked: readonly string[] = all) {
  const r = resolveAbilityGrowth(abilities, unlocked, raw);
  if (!r.ok) throw new Error(r.errors.join(", "));
  return r;
}

function row(name: string, level: number) {
  return resolved({ [name]: level }).abilities[all.indexOf(name)]!;
}

describe("trial ability growth (#467)", () => {
  it("preserves legacy zero, absent, and empty inputs exactly", () => {
    const initial = resolved(undefined);
    expect(resolved({})).toEqual(initial);
    expect(resolved(Object.fromEntries(all.map((name) => [name, 0])))).toEqual(initial);
    abilities.forEach((a, i) => {
      expect(initial.abilities[i]!.tpCap).toBe(0);
      expect(initial.abilities[i]!.effectsByTpLevel[0]).toBe(a.effects);
    });
  });

  it.each([1, 2, 3])("increments the TP cap at MP level %i", (mp) => {
    for (const name of all) {
      const a = row(name, mp);
      expect(a.tpCap).toBe(mp + 1);
      expect(a.effectsByTpLevel).toHaveLength(mp + 2);
    }
  });

  it("resolves complete effects from the unchanged base, not accumulated deltas", () => {
    const a = row("snipe", 3);
    expect(a.effectsByTpLevel[0]![0]!.amount).toBe(115);
    expect(a.effectsByTpLevel[4]![0]!.amount).toBe(195);
    expect(a).toEqual(row("snipe", 3));
    expect(row("snipe", 0).effectsByTpLevel[0]![0]!.amount).toBe(100);
    const fireball = row("fireball", 3).effectsByTpLevel[4]![0]!;
    expect(fireball).toMatchObject({ amount: 87, radius: 50 });
    expect(row("taunt", 3).effectsByTpLevel[4]![0]).toMatchObject({ radius: 292 });
    expect(row("high_ground", 3).effectsByTpLevel[4]![0]).toMatchObject({ amount: 195 });
    expect(row("charge", 3).effectsByTpLevel[4]![0]).toMatchObject({ amount: 195 });
  });

  it("uses bounded percentage points for mitigation, slow and aura", () => {
    expect(row("brace", 3).effectsByTpLevel[4]![0]).toMatchObject({ amount: 69 });
    expect(row("pin", 3).effectsByTpLevel[4]![0]).toMatchObject({ amount: 73, ticks: 20 });
    expect(row("blessing", 3).effectsByTpLevel[4]![0]).toMatchObject({ amount: 35 });
    const brace = abilities.find((a) => a.name === "brace")!;
    const nearCap = { ...brace, effects: [{ ...brace.effects[0]!, amount: 74 }] };
    const result = resolveAbilityGrowth([nearCap], ["brace"], { brace: 3 });
    if (!result.ok) throw new Error(result.errors.join(", "));
    expect(result.abilities[0]!.effectsByTpLevel[4]![0]!.amount).toBe(75);
  });

  it("preserves all conditions, tags, effect counts and kinds for every existing ability", () => {
    for (const ability of abilities) {
      const grown = row(ability.name, 3).effectsByTpLevel[4]!;
      expect(grown.map(({ kind, cond, tag, ticks }) => ({ kind, cond, tag, ticks }))).toEqual(
        ability.effects.map(({ kind, cond, tag, ticks }) => ({ kind, cond, tag, ticks })),
      );
    }
  });

  it("exposes potentially ineffective growth without changing the existing aggregation", () => {
    // QuickCast may round to its old value and later hit a separate stage cap.
    expect(row("quick_cast", 3).effectsByTpLevel[0]![0]!.amount).toBe(3);
    expect(row("quick_cast", 3).effectsByTpLevel[4]![0]!.amount).toBe(5);
    // Heal's trial amount still cannot beat an intrinsic priest heal of 100.
    expect(row("heal", 3).effectsByTpLevel[4]![0]!.amount).toBe(78);
  });

  it("only changes the chosen ability, and canonicalizes input order", () => {
    const a = resolved({ snipe: 2, fireball: 3 });
    expect(a).toEqual(resolved({ fireball: 3, snipe: 2 }));
    for (const name of all.filter((n) => n !== "snipe" && n !== "fireball")) {
      expect(a.abilities[all.indexOf(name)]!.effectsByTpLevel[0]).toBe(
        abilities[all.indexOf(name)]!.effects,
      );
    }
  });

  it("rejects malformed, unknown or locked inputs", () => {
    for (const raw of [null, [], 1, "snipe", Object.create({ snipe: 1 })]) {
      expect(resolveAbilityGrowth(abilities, all, raw)).toMatchObject({ ok: false });
    }
    expect(resolveAbilityGrowth(abilities, ["snipe"], { heal: 1 })).toMatchObject({ ok: false });
    expect(resolveAbilityGrowth(abilities, all, { unknown: 1 })).toMatchObject({ ok: false });
    expect(resolveAbilityGrowth(abilities, all, JSON.parse('{"__proto__":1}'))).toMatchObject({
      ok: false,
    });
  });

  it.each([-1, 4, 1.5, "1", null, true, NaN, Infinity])("rejects invalid level %s", (level) => {
    expect(resolveAbilityGrowth(abilities, all, { snipe: level })).toMatchObject({ ok: false });
  });

  it("requires a policy for an unsupported effect kind before growing it", () => {
    const unknown: Effect = {
      ...abilities[0]!.effects[0]!,
      kind: 999 as (typeof EffectKind)[keyof typeof EffectKind],
    };
    const ability: Ability = { name: "unknown", effects: [unknown] };
    expect(resolveAbilityGrowth([ability], ["unknown"], undefined)).toMatchObject({ ok: true });
    expect(resolveAbilityGrowth([ability], ["unknown"], { unknown: 1 })).toMatchObject({
      ok: false,
      errors: ['ability_levels: ability "unknown" has unsupported effect kind'],
    });
  });
});
