import type { NestView, View } from "@g-iolite/core";
import type { MapCamera } from "./camera.js";
import { element } from "./dom.js";
import {
  NEST_PROFILE_LABELS,
  kindBreakdown,
  nestRenewalLabel,
  nextNestWaves,
  waveWeight,
  type NextNestWave,
} from "./forecasts.js";
import { formatRemainingSeconds } from "./labels.js";

interface Entry {
  readonly card: HTMLElement;
  readonly rows: readonly HTMLElement[];
  readonly leader: HTMLElement;
  nest: NestView;
  nextTick: number;
}

export interface CompositionRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const INSET = 4;
const BADGE_RADIUS = 10;

function overlap(a: CompositionRect, b: CompositionRect): number {
  return (
    Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
  );
}

/** Try the four sides of the pit, keeping these small labels inside the map's
 * uncovered area. At crowded zoom levels the short line still identifies the pit. */
function placeCard(
  x: number,
  y: number,
  w: number,
  h: number,
  room: CompositionRect,
  occupied: readonly CompositionRect[],
): CompositionRect | null {
  const gap = BADGE_RADIUS + INSET;
  const positions: readonly (readonly [number, number])[] = [
    [x - w / 2, y + gap],
    [x - w / 2, y - h - gap],
    [x + gap, y - h / 2],
    [x - w - gap, y - h / 2],
  ];
  let best: CompositionRect | undefined;
  let bestCost = Infinity;
  let bestDistance = Infinity;
  const consider = (left: number, top: number) => {
    const card = {
      x: Math.max(room.x, Math.min(room.x + room.w - w, left)),
      y: Math.max(room.y, Math.min(room.y + room.h - h, top)),
      w,
      h,
    };
    const cost = occupied.reduce((sum, other) => sum + overlap(card, other), 0);
    const dx = Math.max(card.x - x, 0, x - card.x - w);
    const dy = Math.max(card.y - y, 0, y - card.y - h);
    const distance = dx * dx + dy * dy;
    if (cost < bestCost || (cost === bestCost && distance < bestDistance)) {
      best = card;
      bestCost = cost;
      bestDistance = distance;
    }
  };
  for (const [left, top] of positions) {
    consider(left, top);
    if (bestCost === 0) break;
  }
  if (bestCost === 0) return best!;
  // At the wider camera there may be six pits, with several close on screen.
  // If all four sides collide, try the edges of the occupied rectangles and
  // room as well. This bounded fallback uses the nearest available space.
  const xs = new Set([room.x, room.x + room.w - w, ...positions.map(([left]) => left)]);
  const ys = new Set([room.y, room.y + room.h - h, ...positions.map(([, top]) => top)]);
  for (const other of occupied) {
    xs.add(other.x - w);
    xs.add(other.x + other.w);
    ys.add(other.y - h);
    ys.add(other.y + other.h);
  }
  for (const left of xs) for (const top of ys) consider(left, top);
  // If even the bounded search finds no space, don't put one unreadable card
  // on top of another. The fixed map badge remains; zoom reveals the card.
  return bestCost === 0 ? best! : null;
}

function writeEntry(entry: Entry, wave: NextNestWave | undefined, tick: number): boolean {
  const { nest, rows, card } = entry;
  const c = nest.composition!;
  const title = `#${nest.id} ${NEST_PROFILE_LABELS[c.profile]}・${nest.open ? "出現済" : "予告"}`;
  const tendency = `傾向 ${kindBreakdown(c.kind_percent, "%")}`;
  const pressure = `群れ率${c.swarm_percent}% 配分${c.allocation_weight}`;
  const planned =
    wave === undefined
      ? "次の予定なし"
      : `予定 ${formatRemainingSeconds(wave.tick, tick)}後 ${kindBreakdown(wave.kinds, "体")}`;
  const weight = wave === undefined ? "" : `1体重み${waveWeight(wave)}`;
  const renewal = nestRenewalLabel(nest, tick);
  let changed = false;
  [title, tendency, pressure, planned, weight, renewal].forEach((text, i) => {
    if (rows[i]!.textContent !== text) {
      rows[i]!.textContent = text;
      changed = true;
    }
  });
  rows[4]!.hidden = wave === undefined;
  rows[5]!.hidden = renewal === "";
  const fullCounts = (
    kinds: Readonly<{ normal: number; strong: number; fast: number; ranged?: number }>,
    unit: string,
  ) =>
    `普通${kinds.normal}${unit}、強敵${kinds.strong}${unit}、速敵${kinds.fast}${unit}${kinds.ranged === undefined ? "" : `、遠距離敵${kinds.ranged}${unit}`}`;
  if (changed) {
    card.setAttribute(
      "aria-label",
      `闇だまり${title}。現在の傾向 ${fullCounts(c.kind_percent, "%")}。群れ率${c.swarm_percent}%、相対配分${c.allocation_weight}。${wave === undefined ? "公開された次の予定なし" : `次の予定 ${formatRemainingSeconds(wave.tick, tick)}後、${fullCounts(wave.kinds, "体")}、敵1体あたり重み${waveWeight(wave)}`}${renewal === "" ? "" : "。" + renewal}`,
    );
  }
  const nextTick = wave?.tick ?? Number.MAX_SAFE_INTEGER;
  if (entry.nextTick !== nextTick) {
    entry.nextTick = nextTick;
    changed = true;
  }
  return changed;
}

/**
 * Non-interactive map annotations, in readable CSS pixels at any zoom. The
 * badge drawn by Pixi and the short leader attach them to actual nest positions.
 * The old preparation creates no annotation layer at all.
 */
export class NestCompositionLabels {
  private root: HTMLElement | null = null;
  private view: View | null = null;
  private lastLayout: readonly number[] | null = null;
  private detailsPanel: CompositionRect | null = null;
  private readonly entries = new Map<number, Entry>();

  constructor(private readonly host: HTMLElement) {}

  /** Already measured by the page's ResizeObserver, in map CSS pixels. */
  setDetailsPanel(bounds: CompositionRect | null): void {
    this.detailsPanel = bounds;
  }

  clear(): void {
    this.root?.remove();
    this.root = null;
    this.view = null;
    this.lastLayout = null;
    this.entries.clear();
  }

  private sync(view: View): boolean {
    if (view === this.view) return false;
    this.view = view;
    let changed = false;
    const nests = view.nests.filter((nest) => nest.composition !== undefined);
    if (nests.length === 0) {
      if (this.root !== null) this.clear();
      return false;
    }
    if (this.root === null) {
      this.root = element("div", "nest-composition-labels");
      this.root.setAttribute("role", "group");
      this.root.setAttribute("aria-label", "闇だまりの出現構成");
      this.host.append(this.root);
    }
    const waves = nextNestWaves(view);
    const active = new Set<number>();
    for (const nest of nests) {
      active.add(nest.id);
      let entry = this.entries.get(nest.id);
      if (entry === undefined) {
        const rows = ["profile", "tendency", "pressure", "planned", "weight", "renewal"].map(
          (kind) => element("span", `nest-composition-${kind}`),
        );
        const card = element("div", "nest-composition-card", rows);
        card.setAttribute("role", "group");
        card.dataset["nestId"] = String(nest.id);
        const leader = element("span", "nest-composition-leader");
        leader.setAttribute("aria-hidden", "true");
        this.root.append(leader, card);
        entry = { card, rows, leader, nest, nextTick: Number.MAX_SAFE_INTEGER };
        this.entries.set(nest.id, entry);
        changed = true;
      }
      if (entry.nest.pos.x !== nest.pos.x || entry.nest.pos.y !== nest.pos.y) changed = true;
      entry.nest = nest;
      changed = writeEntry(entry, waves.get(nest.id), view.tick) || changed;
    }
    for (const [id, entry] of this.entries) {
      if (!active.has(id)) {
        entry.card.remove();
        entry.leader.remove();
        this.entries.delete(id);
        changed = true;
      }
    }
    return changed;
  }

  render(
    view: View,
    camera: MapCamera,
    width: number,
    height: number,
    newsBottom: number,
    controlHeight: number,
  ): void {
    const changed = this.sync(view);
    if (this.root === null) return;
    const d = this.detailsPanel;
    const layout = [
      camera.x,
      camera.y,
      camera.scale,
      width,
      height,
      newsBottom,
      controlHeight,
      d?.x ?? 0,
      d?.y ?? 0,
      d?.w ?? 0,
      d?.h ?? 0,
    ];
    if (!changed && this.lastLayout?.every((value, i) => value === layout[i])) return;
    this.lastLayout = layout;
    const room = {
      x: INSET,
      y: Math.max(INSET, newsBottom + INSET),
      w: width - 2 * INSET,
      h: height - controlHeight - Math.max(INSET, newsBottom + INSET) - INSET,
    };
    // Read all of the small card sizes before writing positions to avoid
    // forcing a sequence of layout reads and writes on every animation frame.
    const cards = [...this.entries.values()]
      // If labels cannot all fit, the closest real planned wave takes priority
      // over a label with only the current tendency.
      .sort(
        (a, b) =>
          Number(b.nest.stop_reservations_at !== undefined) -
            Number(a.nest.stop_reservations_at !== undefined) ||
          a.nextTick - b.nextTick ||
          a.nest.id - b.nest.id,
      )
      .map((entry) => {
        const box = entry.card.getBoundingClientRect();
        return {
          entry,
          at: camera.worldToScreen(entry.nest.pos),
          w: Math.ceil(box.width),
          h: Math.ceil(box.height),
        };
      });
    const occupied: CompositionRect[] = cards.map(({ at }) => ({
      x: at.x - BADGE_RADIUS,
      y: at.y - BADGE_RADIUS,
      w: BADGE_RADIUS * 2,
      h: BADGE_RADIUS * 2,
    }));
    // Detailed mode is a user choice, but should not make the annotations
    // themselves unreadable. Its existing panel stays above the map.
    if (d !== null && d.w > 0 && d.h > 0) {
      occupied.push({ x: d.x - INSET, y: d.y - INSET, w: d.w + 2 * INSET, h: d.h + 2 * INSET });
    }
    for (const {
      entry: { card, leader },
      at,
      w,
      h,
    } of cards) {
      const visible =
        at.x >= 0 &&
        at.x <= width &&
        at.y >= newsBottom &&
        at.y <= height - controlHeight &&
        w <= room.w &&
        h <= room.h;
      card.style.visibility = leader.style.visibility = visible ? "visible" : "hidden";
      if (!visible) continue;
      const box = placeCard(at.x, at.y, w, h, room, occupied);
      if (box === null) {
        card.style.visibility = leader.style.visibility = "hidden";
        continue;
      }
      occupied.push({
        x: box.x - INSET,
        y: box.y - INSET,
        w: box.w + 2 * INSET,
        h: box.h + 2 * INSET,
      });
      card.style.transform = `translate(${box.x}px, ${box.y}px)`;
      const dx = Math.max(box.x, Math.min(box.x + box.w, at.x)) - at.x;
      const dy = Math.max(box.y, Math.min(box.y + box.h, at.y)) - at.y;
      leader.style.width = `${Math.hypot(dx, dy)}px`;
      leader.style.transform = `translate(${at.x}px, ${at.y}px) rotate(${Math.atan2(dy, dx)}rad)`;
    }
  }
}
