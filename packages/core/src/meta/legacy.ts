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

/** Frozen V4 ownership graph; stages 6 and legacy global slots were unavailable.
 * Never infer a historical purchase from new chart availability. */
export const V4_REQUIREMENTS: Readonly<Record<string, readonly string[]>> = {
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
  ability_charge: ["ability_brace", "job_paladin"],
  ability_taunt: ["ability_brace", "job_knight"],
  ability_snipe: ["job_archer"],
  ability_pin: ["ability_snipe", "job_ranger"],
  ability_high_ground: ["ability_snipe", "job_bowmaster"],
  ability_fireball: ["job_mage"],
  ability_burst: ["ability_fireball", "job_archmage"],
  ability_quick_cast: ["ability_fireball", "job_sorcerer"],
  ability_blessing: ["job_priest"],
  ability_heal: ["ability_blessing", "job_bishop"],
  ability_retreat: ["ability_blessing", "job_saint"],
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
  goddess_rank_2: ["squad_limit_up_3", "income_up_1"],
  goddess_rank_3: ["goddess_rank_2", "squad_limit_up_4", "income_up_2"],
  goddess_level_iolite_capacity_1: ["squad_limit_up_2"],
  goddess_level_iolite_capacity_2: ["goddess_level_iolite_capacity_1"],
  goddess_level_iolite_capacity_3: ["goddess_level_iolite_capacity_2"],
  goddess_level_iolite_reaction_1: ["squad_limit_up_2"],
  goddess_level_iolite_reaction_2: ["goddess_level_iolite_reaction_1"],
  goddess_level_iolite_reaction_3: ["goddess_level_iolite_reaction_2"],
  goddess_pyrite: ["squad_limit_up_2"],
  goddess_level_pyrite_capacity_1: ["goddess_pyrite"],
  goddess_level_pyrite_capacity_2: ["goddess_level_pyrite_capacity_1"],
  goddess_level_pyrite_capacity_3: ["goddess_level_pyrite_capacity_2"],
  goddess_level_pyrite_reaction_1: ["goddess_pyrite"],
  goddess_level_pyrite_reaction_2: ["goddess_level_pyrite_reaction_1"],
  goddess_level_pyrite_reaction_3: ["goddess_level_pyrite_reaction_2"],
  goddess_turquoise: ["squad_limit_up_2"],
  goddess_level_turquoise_capacity_1: ["goddess_turquoise"],
  goddess_level_turquoise_capacity_2: ["goddess_level_turquoise_capacity_1"],
  goddess_level_turquoise_capacity_3: ["goddess_level_turquoise_capacity_2"],
  goddess_level_turquoise_reaction_1: ["goddess_turquoise"],
  goddess_level_turquoise_reaction_2: ["goddess_level_turquoise_reaction_1"],
  goddess_level_turquoise_reaction_3: ["goddess_level_turquoise_reaction_2"],
  goddess_selenite: ["goddess_rank_2"],
  goddess_level_selenite_capacity_1: ["goddess_selenite"],
  goddess_level_selenite_capacity_2: ["goddess_level_selenite_capacity_1"],
  goddess_level_selenite_capacity_3: ["goddess_level_selenite_capacity_2"],
  goddess_level_selenite_reaction_1: ["goddess_selenite"],
  goddess_level_selenite_reaction_2: ["goddess_level_selenite_reaction_1"],
  goddess_level_selenite_reaction_3: ["goddess_level_selenite_reaction_2"],
  goddess_citrine: ["goddess_rank_2"],
  goddess_level_citrine_capacity_1: ["goddess_citrine"],
  goddess_level_citrine_capacity_2: ["goddess_level_citrine_capacity_1"],
  goddess_level_citrine_capacity_3: ["goddess_level_citrine_capacity_2"],
  goddess_level_citrine_reaction_1: ["goddess_citrine"],
  goddess_level_citrine_reaction_2: ["goddess_level_citrine_reaction_1"],
  goddess_level_citrine_reaction_3: ["goddess_level_citrine_reaction_2"],
  goddess_fluorite: ["goddess_rank_2"],
  goddess_level_fluorite_capacity_1: ["goddess_fluorite"],
  goddess_level_fluorite_capacity_2: ["goddess_level_fluorite_capacity_1"],
  goddess_level_fluorite_capacity_3: ["goddess_level_fluorite_capacity_2"],
  goddess_level_fluorite_reaction_1: ["goddess_fluorite"],
  goddess_level_fluorite_reaction_2: ["goddess_level_fluorite_reaction_1"],
  goddess_level_fluorite_reaction_3: ["goddess_level_fluorite_reaction_2"],
  goddess_mica: ["goddess_rank_3"],
  goddess_level_mica_capacity_1: ["goddess_mica"],
  goddess_level_mica_capacity_2: ["goddess_level_mica_capacity_1"],
  goddess_level_mica_capacity_3: ["goddess_level_mica_capacity_2"],
  goddess_level_mica_reaction_1: ["goddess_mica"],
  goddess_level_mica_reaction_2: ["goddess_level_mica_reaction_1"],
  goddess_level_mica_reaction_3: ["goddess_level_mica_reaction_2"],
  goddess_garnet: ["goddess_rank_3"],
  goddess_level_garnet_capacity_1: ["goddess_garnet"],
  goddess_level_garnet_capacity_2: ["goddess_level_garnet_capacity_1"],
  goddess_level_garnet_capacity_3: ["goddess_level_garnet_capacity_2"],
  goddess_level_garnet_reaction_1: ["goddess_garnet"],
  goddess_level_garnet_reaction_2: ["goddess_level_garnet_reaction_1"],
  goddess_level_garnet_reaction_3: ["goddess_level_garnet_reaction_2"],
  goddess_aquamarine: ["goddess_rank_3"],
  goddess_level_aquamarine_capacity_1: ["goddess_aquamarine"],
  goddess_level_aquamarine_capacity_2: ["goddess_level_aquamarine_capacity_1"],
  goddess_level_aquamarine_capacity_3: ["goddess_level_aquamarine_capacity_2"],
  goddess_level_aquamarine_reaction_1: ["goddess_aquamarine"],
  goddess_level_aquamarine_reaction_2: ["goddess_level_aquamarine_reaction_1"],
  goddess_level_aquamarine_reaction_3: ["goddess_level_aquamarine_reaction_2"],
};

export function validV4Ownership(stars: unknown, opened: unknown, legacy: unknown): boolean {
  if (!Array.isArray(opened)) return false;
  const ids: readonly unknown[] = opened;
  if (
    !ids.every(
      (id, i) =>
        typeof id === "string" && Object.hasOwn(V4_REQUIREMENTS, id) && ids.indexOf(id) === i,
    )
  )
    return false;
  const baseIds = ids.filter((id) => typeof id === "string" && Object.hasOwn(V2_REQUIREMENTS, id));
  if (!validV3Ownership(stars, baseIds, legacy)) return false;
  return ids.every(
    (id) =>
      typeof id === "string" &&
      (Object.hasOwn(V2_REQUIREMENTS, id) ||
        V4_REQUIREMENTS[id]!.every((need) => ids.includes(need))),
  );
}
