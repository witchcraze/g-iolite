/** Frozen ownership graph of schema 2. Never add newer items, alter requirements
 * or consult current availability when migrating an old profile. The matching
 * fixture is test/fixtures/profile-v2.json. Prices/effects are not ownership.
 */
export const V2_REQUIREMENTS: Readonly<Record<string, readonly string[]>> = {
  squads_2: [],
  squads_3: ["squads_2"],
  squads_4: ["squads_3"],
  squad_limit_up_1: ["squads_4"],
  start_loot_up_1: ["squads_4"],
  squad_limit_up_2: ["squad_limit_up_1"],
  income_up_1: ["squads_4"],
  squad_limit_up_3: ["squad_limit_up_2"],
  start_loot_up_2: ["start_loot_up_1"],
  squad_limit_up_4: ["squad_limit_up_3"],
  income_up_2: ["income_up_1"],
  job_archer: ["squad_limit_up_2"],
  job_mage: ["squad_limit_up_2"],
  job_priest: ["squad_limit_up_2"],
  ability_brace: ["squad_limit_up_2"],
  ability_charge: ["ability_brace"],
  ability_taunt: ["ability_brace"],
  ability_snipe: ["job_archer"],
  ability_pin: ["ability_snipe"],
  ability_high_ground: ["ability_snipe"],
  ability_fireball: ["job_mage"],
  ability_burst: ["ability_fireball"],
  ability_quick_cast: ["ability_fireball"],
  ability_blessing: ["job_priest"],
  ability_heal: ["ability_blessing"],
  ability_retreat: ["ability_blessing"],
  job_knight: ["squad_limit_up_2"],
  job_paladin: ["job_knight"],
  job_ranger: ["job_archer"],
  job_bowmaster: ["job_ranger"],
  job_sorcerer: ["job_mage"],
  job_archmage: ["job_sorcerer"],
  job_bishop: ["job_priest"],
  job_saint: ["job_bishop"],
  ability_slots_warrior_2: ["job_knight"],
  ability_slots_warrior_3: ["job_paladin", "ability_slots_warrior_2"],
  ability_slots_archer_2: ["job_ranger"],
  ability_slots_archer_3: ["job_bowmaster", "ability_slots_archer_2"],
  ability_slots_mage_2: ["job_sorcerer"],
  ability_slots_mage_3: ["job_archmage", "ability_slots_mage_2"],
  ability_slots_priest_2: ["job_bishop"],
  ability_slots_priest_3: ["job_saint", "ability_slots_priest_2"],
};

export function validV2Ownership(stars: unknown, opened: unknown): opened is string[] {
  if (!Number.isSafeInteger(stars) || (stars as number) < 0 || !Array.isArray(opened)) {
    return false;
  }
  const ids: readonly unknown[] = opened;
  return ids.every(
    (id, index) =>
      typeof id === "string" &&
      Object.hasOwn(V2_REQUIREMENTS, id) &&
      ids.indexOf(id) === index &&
      V2_REQUIREMENTS[id]!.every((need) => ids.includes(need)),
  );
}

/** The eight new requirements introduced by the V2 → V3 migration.
 * Keep these stable even if a later schema changes acquisition again.
 */
export const V3_ADDED_ABILITY_RANKS: Readonly<Record<string, string>> = {
  ability_charge: "job_paladin",
  ability_taunt: "job_knight",
  ability_pin: "job_ranger",
  ability_high_ground: "job_bowmaster",
  ability_burst: "job_archmage",
  ability_quick_cast: "job_sorcerer",
  ability_heal: "job_bishop",
  ability_retreat: "job_saint",
};

/** V3 retained the V2 purchasable ID set but added eight rank requirements.
 * The only historical exceptions are the applicable ones already acquired
 * during migration. Newer chart rows (even previously waiting IDs) are not
 * evidence of a purchase in schema 3. */
export function validV3Ownership(stars: unknown, opened: unknown, legacy: unknown): boolean {
  if (!validV2Ownership(stars, opened)) return false;
  if (legacy !== undefined && !Array.isArray(legacy)) return false;
  const exceptions: readonly unknown[] = legacy ?? [];
  if (
    !exceptions.every(
      (id, index) =>
        typeof id === "string" &&
        Object.hasOwn(V3_ADDED_ABILITY_RANKS, id) &&
        opened.includes(id) &&
        !opened.includes(V3_ADDED_ABILITY_RANKS[id]!) &&
        exceptions.indexOf(id) === index,
    )
  )
    return false;
  return opened.every(
    (id) =>
      !Object.hasOwn(V3_ADDED_ABILITY_RANKS, id) ||
      opened.includes(V3_ADDED_ABILITY_RANKS[id]!) ||
      exceptions.includes(id),
  );
}
