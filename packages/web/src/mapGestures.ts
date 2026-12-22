/** What the player did on the map. Positions are the pointer's, in client pixels. */
export interface MapGestureCallbacks {
  /** Pressed and released in place: an order for the squad. */
  readonly onTap: (x: number, y: number) => void;
  readonly onPan: (dx: number, dy: number) => void;
  /** Zoom by `factor` around (x, y). */
  readonly onZoom: (x: number, y: number, factor: number) => void;
}

/** The part of a PointerEvent the gestures need. */
export interface MapPointer {
  readonly pointerId: number;
  readonly pointerType: string;
  readonly clientX: number;
  readonly clientY: number;
  readonly buttons: number;
}

/**
 * How far a press may move and still be a tap. A hand on a mouse can hold still;
 * a finger rolls a little while it presses.
 */
const TAP_SLOP_PX: Readonly<Record<string, number>> = { mouse: 3 };
const TAP_SLOP_TOUCH_PX = 10;
/** One notch of a common mouse wheel (deltaY 100) zooms by about 1.2. */
const WHEEL_ZOOM_PER_PX = 0.0018;
/** Browsers report a trackpad pinch as a wheel with Ctrl, in much smaller steps. */
const PINCH_ZOOM_PER_PX = 0.01;
const WHEEL_LINE_PX = 33;
/** A single event of a fast wheel must not jump from one end to the other. */
const MAX_WHEEL_PX = 300;

interface Point {
  x: number;
  y: number;
}

/**
 * Tells an order from moving the map: a press gives an order only when it is
 * released, and only if it neither moved nor was joined by a second finger.
 */
export class MapGestures {
  private readonly callbacks: MapGestureCallbacks;
  private readonly pointers = new Map<number, Point>();
  private start: Point = { x: 0, y: 0 };
  private isTap = false;

  constructor(callbacks: MapGestureCallbacks) {
    this.callbacks = callbacks;
  }

  /** Whether the pointers down are moving the map. */
  isMoving(): boolean {
    return this.pointers.size > 0 && !this.isTap;
  }

  down(e: MapPointer): void {
    // A third finger changes nothing.
    if (this.pointers.size >= 2) {
      return;
    }
    this.isTap = this.pointers.size === 0;
    this.start = { x: e.clientX, y: e.clientY };
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  }

  move(e: MapPointer): void {
    const p = this.pointers.get(e.pointerId);
    if (p === undefined) {
      return;
    }
    // The browser can keep the release to itself, as when a context menu opens
    // on the press. Without this the map would follow a mouse nobody holds down.
    if ((e.buttons & 1) === 0) {
      this.cancel(e);
      return;
    }
    if (this.isTap) {
      const moved = Math.hypot(e.clientX - this.start.x, e.clientY - this.start.y);
      if (moved <= (TAP_SLOP_PX[e.pointerType] ?? TAP_SLOP_TOUCH_PX)) {
        return;
      }
      this.isTap = false;
    }
    const before = this.spread();
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    if (this.pointers.size === 1) {
      this.callbacks.onPan(dx, dy);
      return;
    }
    // Two fingers: the map follows their middle and grows with their distance.
    const after = this.spread();
    this.callbacks.onPan(dx / 2, dy / 2);
    if (before.distance > 0 && after.distance > 0) {
      this.callbacks.onZoom(after.x, after.y, after.distance / before.distance);
    }
  }

  up(e: MapPointer): void {
    if (this.pointers.delete(e.pointerId) && this.isTap) {
      this.isTap = false;
      this.callbacks.onTap(this.start.x, this.start.y);
    }
  }

  /** The browser took the pointer away, so what it was going to be is unknown. */
  cancel(e: MapPointer): void {
    if (this.pointers.delete(e.pointerId)) {
      this.isTap = false;
    }
  }

  wheel(e: {
    readonly clientX: number;
    readonly clientY: number;
    readonly deltaY: number;
    readonly deltaMode: number;
    readonly ctrlKey: boolean;
  }): void {
    // deltaMode 0 is in pixels, 1 in lines, 2 in pages.
    const unit = e.deltaMode === 0 ? 1 : e.deltaMode === 1 ? WHEEL_LINE_PX : MAX_WHEEL_PX;
    const px = Math.max(-MAX_WHEEL_PX, Math.min(MAX_WHEEL_PX, e.deltaY * unit));
    const perPx = e.ctrlKey ? PINCH_ZOOM_PER_PX : WHEEL_ZOOM_PER_PX;
    this.callbacks.onZoom(e.clientX, e.clientY, Math.exp(-px * perPx));
  }

  private spread(): { readonly x: number; readonly y: number; readonly distance: number } {
    const [a, b] = [...this.pointers.values()];
    if (a === undefined || b === undefined) {
      return { x: a?.x ?? 0, y: a?.y ?? 0, distance: 0 };
    }
    return {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
      distance: Math.hypot(a.x - b.x, a.y - b.y),
    };
  }
}
