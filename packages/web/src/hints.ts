import { element } from "./dom.js";

/** How long a finger has to rest on something to ask what it is. */
const LONG_PRESS_MS = 450;

/**
 * Says what a picture means (#130): the text in `data-hint` of the element
 * under a mouse, or under a finger that rests on it. Such a rest is a question
 * and presses nothing. There is one bubble, at the edge of the panel.
 */
export function attachHints(root: HTMLElement): void {
  const bubble = element("div", "hint");
  bubble.hidden = true;
  bubble.setAttribute("role", "tooltip");
  root.append(bubble);

  let timer: number | undefined;
  let shown: HTMLElement | null = null;
  let asked = false;
  const show = (target: HTMLElement | null): void => {
    shown = target;
    bubble.hidden = target === null;
    bubble.textContent = target?.dataset.hint ?? "";
  };
  const targetOf = (event: Event): HTMLElement | null =>
    event.target instanceof Element ? event.target.closest<HTMLElement>("[data-hint]") : null;

  root.addEventListener("pointerover", (event) => {
    if (event.pointerType === "mouse") {
      show(targetOf(event));
    }
  });
  root.addEventListener("pointerleave", () => {
    window.clearTimeout(timer);
    show(null);
  });
  root.addEventListener("pointerdown", (event) => {
    asked = false;
    const target = targetOf(event);
    if (event.pointerType !== "mouse" && target !== null) {
      timer = window.setTimeout(() => {
        asked = true;
        show(target);
      }, LONG_PRESS_MS);
    }
  });
  for (const type of ["pointerup", "pointercancel"] as const) {
    root.addEventListener(type, (event) => {
      window.clearTimeout(timer);
      if (event.pointerType !== "mouse") {
        show(null);
      }
    });
  }
  root.addEventListener(
    "click",
    (event) => {
      if (asked) {
        asked = false;
        event.stopPropagation();
        event.preventDefault();
      }
    },
    { capture: true },
  );
  // A long press would also open the browser's own menu.
  root.addEventListener("contextmenu", (event) => event.preventDefault());

  // The words can change while they are shown, such as a cost.
  new MutationObserver(() => show(shown)).observe(root, {
    attributes: true,
    attributeFilter: ["data-hint"],
    subtree: true,
  });
}
