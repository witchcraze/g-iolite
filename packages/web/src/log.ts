export type LogLevel = "info" | "warn" | "error";

export const LOG_LEVELS: readonly LogLevel[] = ["error", "warn", "info"];

export interface LogEntry {
  readonly id: number;
  readonly tick: number;
  readonly level: LogLevel;
  readonly message: string;
}

const DEFAULT_MAX_LOG_ENTRIES = 60;

/**
 * Leveled user-facing notification log with per-level visibility filtering.
 */
export class NoticeLog {
  private readonly maxEntries: number;
  private readonly items: LogEntry[] = [];
  private nextId = 1;
  private revision = 0;
  private readonly visibleLevels: Record<LogLevel, boolean> = {
    error: true,
    warn: true,
    info: true,
  };

  constructor(maxEntries: number = DEFAULT_MAX_LOG_ENTRIES) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  push(level: LogLevel, tick: number, message: string): LogEntry {
    const entry: LogEntry = {
      id: this.nextId++,
      tick,
      level,
      message,
    };
    this.items.push(entry);
    this.revision++;
    if (this.items.length > this.maxEntries) {
      this.items.splice(0, this.items.length - this.maxEntries);
    }
    return entry;
  }

  clear(): void {
    this.items.length = 0;
    this.revision++;
  }

  setLevelVisible(level: LogLevel, visible: boolean): void {
    if (this.visibleLevels[level] !== visible) {
      this.visibleLevels[level] = visible;
      this.revision++;
    }
  }

  toggleLevel(level: LogLevel): boolean {
    const next = !this.visibleLevels[level];
    this.visibleLevels[level] = next;
    this.revision++;
    return next;
  }

  version(): number {
    return this.revision;
  }

  isLevelVisible(level: LogLevel): boolean {
    return this.visibleLevels[level];
  }

  /** Returns visible entries in newest-first order. */
  visibleEntries(): LogEntry[] {
    const out: LogEntry[] = [];
    for (let i = this.items.length - 1; i >= 0; i--) {
      const entry = this.items[i]!;
      if (this.visibleLevels[entry.level]) {
        out.push(entry);
      }
    }
    return out;
  }

  /** Returns all entries in newest-first order regardless of filter state. */
  allEntries(): LogEntry[] {
    return [...this.items].reverse();
  }
}
