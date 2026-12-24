import type { NestView, View } from "@g-iolite/core";
import type { MapCamera } from "./camera.js";
import { element } from "./dom.js";
import {
  NEST_PROFILE_LABELS,
  kindBreakdown,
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
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const INSET = 4;
const BADGE_RADIUS = 10;

function overlap(a: Rect, b: Rect): number {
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
  room: Rect,
  occupied: readonly Rect[],
): Rect {
  const gap = BADGE_RADIUS + INSET;
  const positions: readonly (readonly [number, number])[] = [
    [x - w / 2, y + gap],
    [x - w / 2, y - h - gap],
    [x + gap, y - h / 2],
    [x - w - gap, y - h / 2],
  ];
  let best: Rect | undefined;
  let bestCost = Infinity;
  for (const [left, top] of positions) {
    const card = {
      x: Math.max(room.x, Math.min(room.x + room.w - w, left)),
      y: Math.max(room.y, Math.min(room.y + room.h - h, top)),
      w,
      h,
    };
    const cost = occupied.reduce((sum, other) => sum + overlap(card, other), 0);
    if (cost < bestCost) {
      best = card;
      bestCost = cost;
    }
    if (cost === 0) break;
  }
  return best!;
}

function writeEntry(entry: Entry, wave: NextNestWave | undefined, tick: number): void {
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
  [title, tendency, pressure, planned, weight].forEach((text, i) => {
    if (rows[i]!.textContent !== text) rows[i]!.textContent = text;
  });
  rows[4]!.hidden = wave === undefined;
  const fullCounts = (
    kinds: Readonly<{ normal: number; strong: number; fast: number }>,
    unit: string,
  ) => `普通${kinds.normal}${unit}、強敵${kinds.strong}${unit}、速敵${kinds.fast}${unit}`;
  card.setAttribute(
    "aria-label",
    `闇だまり${title}。現在の傾向 ${fullCounts(c.kind_percent, "%")}。群れ率${c.swarm_percent}%、相対配分${c.allocation_weight}。${wave === undefined ? "公開された次の予定なし" : `次の予定 ${formatRemainingSeconds(wave.tick, tick)}後、${fullCounts(wave.kinds, "体")}、敵1体あたり重み${waveWeight(wave)}`}`,
  );
}

/**
 * Non-interactive map annotations, in readable CSS pixels at any zoom. The
 * badge drawn by Pixi and the short leader attach them to actual nest positions.
 * The old preparation creates no annotation layer at all.
 */
export class NestCompositionLabels {
  private root: HTMLElement | null = null;
  private view: View | null = null;
  private readonly entries = new Map<number, Entry>();

  constructor(private readonly host: HTMLElement) {}

  clear(): void {
    this.root?.remove();
    this.root = null;
    this.view = null;
    this.entries.clear();
  }

  private sync(view: View): void {
    if (view === this.view) return;
    this.view = view;
    const nests = view.nests.filter((nest) => nest.composition !== undefined);
    if (nests.length === 0) {
      if (this.root !== null) this.clear();
      return;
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
        const rows = ["profile", "tendency", "pressure", "planned", "weight"].map((kind) =>
          element("span", `nest-composition-${kind}`),
        );
        const card = element("div", "nest-composition-card", rows);
        card.setAttribute("role", "group");
        card.dataset["nestId"] = String(nest.id);
        const leader = element("span", "nest-composition-leader");
        leader.setAttribute("aria-hidden", "true");
        this.root.append(leader, card);
        entry = { card, rows, leader, nest };
        this.entries.set(nest.id, entry);
      }
      entry.nest = nest;
      writeEntry(entry, waves.get(nest.id), view.tick);
    }
    for (const [id, entry] of this.entries) {
      if (!active.has(id)) {
        entry.card.remove();
        entry.leader.remove();
        this.entries.delete(id);
      }
    }
  }

  render(
    view: View,
    camera: MapCamera,
    width: number,
    height: number,
    newsBottom: number,
    controlHeight: number,
  ): void {
    this.sync(view);
    if (this.root === null) return;
    const room = {
      x: INSET,
      y: Math.max(INSET, newsBottom + INSET),
      w: width - 2 * INSET,
      h: height - controlHeight - Math.max(INSET, newsBottom + INSET) - INSET,
    };
    // Read all of the small card sizes before writing positions to avoid
    // forcing a sequence of layout reads and writes on every animation frame.
    const cards = [...this.entries.values()].map((entry) => ({
      entry,
      at: camera.worldToScreen(entry.nest.pos),
      w: entry.card.offsetWidth,
      h: entry.card.offsetHeight,
    }));
    const occupied: Rect[] = cards.map(({ at }) => ({
      x: at.x - BADGE_RADIUS,
      y: at.y - BADGE_RADIUS,
      w: BADGE_RADIUS * 2,
      h: BADGE_RADIUS * 2,
    }));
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
      occupied.push(box);
      card.style.transform = `translate(${box.x}px, ${box.y}px)`;
      const dx = Math.max(box.x, Math.min(box.x + box.w, at.x)) - at.x;
      const dy = Math.max(box.y, Math.min(box.y + box.h, at.y)) - at.y;
      leader.style.width = `${Math.hypot(dx, dy)}px`;
      leader.style.transform = `translate(${at.x}px, ${at.y}px) rotate(${Math.atan2(dy, dx)}rad)`;
    }
  }
}
