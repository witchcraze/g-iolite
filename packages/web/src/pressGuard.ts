/** As long as the slowest double click that common systems accept. */
const SECOND_PRESS_MS = 500;
/** How far apart two taps of a finger on one place may land. */
const SAME_PLACE_PX = 40;

/** The part of a pointerdown or click event the guard needs. */
export interface Press {
  readonly timeStamp: number;
  /** For a click: 0 when a key made it. */
  readonly detail: number;
  readonly clientX: number;
  readonly clientY: number;
  preventDefault(): void;
  stopImmediatePropagation(): void;
}

/**
 * Keeps the second press of a double click, a double tap, or a key pressed twice from
 * whatever has just come up in the place of the button. `hold` is called while a click
 * changes the screen; both handlers must see their events before anything else.
 */
export class PressGuard {
  /** The click that is under way or was the last; its place is null when a key made it. */
  private lastPlace: { readonly x: number; readonly y: number } | null = null;
  private held: { readonly untilMs: number; readonly place: PressGuard["lastPlace"] } | null = null;
  private pointerHeld = false;

  hold(nowMs: number): void {
    this.held = { untilMs: nowMs + SECOND_PRESS_MS, place: this.lastPlace };
  }

  pointerDown(event: Press): void {
    const place = this.held?.place ?? null;
    this.pointerHeld =
      this.inTime(event) &&
      place !== null &&
      Math.hypot(event.clientX - place.x, event.clientY - place.y) <= SAME_PLACE_PX;
    if (this.pointerHeld) {
      event.stopImmediatePropagation();
    }
  }

  click(event: Press): void {
    const byKey = event.detail === 0;
    // A held press may be released, which makes the click, after the time is over.
    if (byKey ? this.inTime(event) && this.held?.place === null : this.pointerHeld) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    this.lastPlace = byKey ? null : { x: event.clientX, y: event.clientY };
  }

  private inTime(event: Press): boolean {
    return this.held !== null && event.timeStamp < this.held.untilMs;
  }
}
