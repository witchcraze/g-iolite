import type { OrderKindName } from "@g-iolite/core";

/** How many times as fast as normal a run can go, in the order the button steps through (#132). */
export const SPEEDS = [1, 2, 4] as const;
export type Speed = (typeof SPEEDS)[number];

/** The speed after `speed`; the last one leads back to the first. */
export function nextSpeed(speed: Speed): Speed {
  return SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]!;
}

/**
 * Configurable keyboard bindings for squad selection, order mode, adjutant toggles, and panels.
 * Kept in a single table so custom keybindings can be added later without changing UI logic.
 */
export interface ControlBindings {
  readonly squadKeys: readonly [string, string, string, string];
  readonly moveModeKey: string;
  readonly runModeKey: string;
  readonly toggleUpgradeKey: string;
  readonly gatherGuildKey: string;
  readonly toggleAdjutantKey: string;
  readonly nextSpeedKey: string;
}

export const DEFAULT_CONTROL_BINDINGS: ControlBindings = {
  squadKeys: ["1", "2", "3", "4"],
  moveModeKey: "m",
  runModeKey: "r",
  toggleUpgradeKey: "u",
  gatherGuildKey: "g",
  toggleAdjutantKey: "a",
  nextSpeedKey: "f",
};

export interface KeyModifiers {
  readonly shiftKey?: boolean;
}

export type KeyAction =
  | { readonly kind: "select_squad"; readonly squad: 1 | 2 | 3 | 4 }
  | { readonly kind: "set_order_mode"; readonly mode: OrderKindName }
  | { readonly kind: "toggle_upgrade" }
  | { readonly kind: "gather_guild" }
  | { readonly kind: "toggle_squad_adjutant" }
  | { readonly kind: "toggle_all_adjutants" }
  | { readonly kind: "next_speed" };

/**
 * Resolves a KeyboardEvent.key value into a high-level control action.
 */
export function resolveKeyAction(
  key: string,
  bindings: ControlBindings = DEFAULT_CONTROL_BINDINGS,
  modifiers: KeyModifiers = {},
): KeyAction | null {
  const normalized = key.toLowerCase();
  if (normalized === bindings.toggleAdjutantKey.toLowerCase()) {
    return modifiers.shiftKey
      ? { kind: "toggle_all_adjutants" }
      : { kind: "toggle_squad_adjutant" };
  }
  for (let i = 0; i < bindings.squadKeys.length; i++) {
    if (normalized === bindings.squadKeys[i]!.toLowerCase()) {
      return { kind: "select_squad", squad: (i + 1) as 1 | 2 | 3 | 4 };
    }
  }
  if (normalized === bindings.moveModeKey.toLowerCase()) {
    return { kind: "set_order_mode", mode: "move" };
  }
  if (normalized === bindings.runModeKey.toLowerCase()) {
    return { kind: "set_order_mode", mode: "run" };
  }
  if (normalized === bindings.toggleUpgradeKey.toLowerCase()) {
    return { kind: "toggle_upgrade" };
  }
  if (normalized === bindings.gatherGuildKey.toLowerCase()) {
    return { kind: "gather_guild" };
  }
  if (normalized === bindings.nextSpeedKey.toLowerCase()) {
    return { kind: "next_speed" };
  }
  return null;
}
