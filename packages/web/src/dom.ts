import { resourceExplanation, type ResourceName } from "./labels.js";

export function button(
  label: string,
  onClick: () => void,
  className = "hud-button",
): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = className;
  el.textContent = label;
  el.addEventListener("click", onClick);
  return el;
}

/** An element with a class, and its children or its text. */
export function element(
  tag: "div" | "span",
  className: string,
  content: string | readonly HTMLElement[] = [],
): HTMLElement {
  const el = document.createElement(tag);
  el.className = className;
  if (typeof content === "string") {
    el.textContent = content;
  } else {
    el.append(...content);
  }
  return el;
}

/** The names of the pictures in icons.css, which alone says what they look like. */
export type IconName =
  | "loot"
  | "depth"
  | "time"
  | "warrior"
  | "archer"
  | "mage"
  | "priest"
  | "goddess"
  | "recruit"
  | "upgrade"
  | "revive"
  | "speed"
  | "whole-map"
  | "menu"
  | "alert";

/** A picture that says nothing to a screen reader; the element around it has the name. */
export function icon(name: IconName): HTMLElement {
  const el = element("span", `icon icon-${name}`);
  el.setAttribute("aria-hidden", "true");
  return el;
}

/** Compact, readable explanation shared by the formation, menu and result screens. */
export function resourceHelp(...resources: ResourceName[]): HTMLElement {
  return element(
    "div",
    "resource-help",
    resources.map((resource) => element("span", "", resourceExplanation(resource))),
  );
}
