import type { GoddessDecision, GoddessPhase, GoddessTraceSink } from "@g-iolite/bots";
import { CommandType, EV_COMMAND, EV_REJECT, type Command } from "@g-iolite/core";
import type {
  GoddessTraceEntry,
  SessionEvent,
  SessionRejection,
  SessionRejectReason,
} from "./types.js";

/** Bound the diagnostic output of a catch-up chunk, independent of its tick count. */
export const GODDESS_TRACE_LIMIT = 128;

type Entry = Omit<GoddessTraceEntry, "outcome" | "index" | "rejection">;

function phase(command: Command): GoddessPhase {
  return command.type === CommandType.Buy
    ? "buy"
    : command.type === CommandType.Ultimate
      ? "ultimate"
      : "move";
}

/** Entirely optional Session-side observer. Never feeds anything back to a bot
 * or the core. Only the transient current-tick maps hold command references;
 * the report ring holds defensive snapshots, not Views or simulation state. */
export class GoddessTrace {
  private readonly proposals = new Map<Command, Entry>();
  private readonly submitted = new Map<Command, Entry>();
  private readonly waits = new Map<string, string>();
  private rows: GoddessTraceEntry[] = [];

  sink(seat: number, kind: string): GoddessTraceSink {
    return (decision) => this.observe(seat, kind, decision);
  }

  resetSeat(seat: number): void {
    for (const phase of ["move", "buy", "ultimate"]) this.waits.delete(`${seat}:${phase}`);
  }

  private observe(seat: number, kind: string, d: GoddessDecision): void {
    const key = `${seat}:${d.phase}`;
    const base = { seat, kind, phase: d.phase, purpose: d.purpose, tick: d.tick };
    if ("command" in d) {
      this.proposals.set(d.command, {
        ...base,
        decidedTick: d.decidedTick,
        ...(d.target !== undefined ? { target: { ...d.target } } : {}),
      });
    } else if (this.waits.get(key) !== d.purpose) {
      this.waits.set(key, d.purpose);
      this.push({ ...base, outcome: "waiting" });
    }
  }

  /** The raw identity links actual decisions, without inferring why a bot acted
   * from the command's shape. Unsupported/custom bots have unknown intent. */
  returned(
    seat: number,
    kind: string,
    tick: number,
    raw: Command,
    actual: Command,
    rejection?: SessionRejectReason,
  ): void {
    const base = this.proposals.get(raw) ?? {
      seat,
      kind,
      tick,
      phase: phase(raw),
      purpose: "unknown" as const,
    };
    this.proposals.delete(raw);
    const row = { ...base, command: copyCommand(actual) };
    if (rejection !== undefined) {
      this.clearWait(row);
      this.push({ ...row, outcome: "scope_rejected", rejection });
    } else {
      this.submitted.set(actual, row);
    }
  }

  finishTick(commands: readonly Command[], events: readonly SessionEvent[], start: number): void {
    // EV_COMMAND and EV_REJECT use the final *tick-local* command index.
    for (let i = start; i < events.length; i++) {
      const ev = events[i]!;
      if (ev.kind !== EV_COMMAND && ev.kind !== EV_REJECT) continue;
      const command = commands[ev.v1];
      if (command === undefined) continue;
      const row = this.submitted.get(command);
      if (row === undefined || row.tick !== ev.tick) continue;
      this.submitted.delete(command);
      this.clearWait(row);
      this.push({
        ...row,
        outcome: ev.kind === EV_COMMAND ? "accepted" : "rejected",
        index: ev.v1,
      });
    }
    for (const [command, row] of this.submitted) {
      const index = commands.indexOf(command);
      if (index === -1) {
        this.unsubmitted({ ...row, outcome: "session_arbitration" });
      } else {
        this.clearWait(row);
        this.push({ ...row, outcome: "unknown", index });
      }
    }
    this.submitted.clear();
    for (const [command, row] of this.proposals) {
      this.unsubmitted({ ...row, command: copyCommand(command), outcome: "bot_arbitration" });
    }
    this.proposals.clear();
  }

  private clearWait(row: Entry): void {
    this.waits.delete(`${row.seat}:${row.phase}`);
  }

  /** A ready-but-unsubmitted candidate can repeat on every tick. Record only
   * its state/purpose transition, just like other waits, not every proposal. */
  private unsubmitted(row: GoddessTraceEntry): void {
    const key = `${row.seat}:${row.phase}`;
    const state = `${row.outcome}:${row.purpose}`;
    if (this.waits.get(key) !== state) {
      this.waits.set(key, state);
      this.push(row);
    }
  }

  private push(row: GoddessTraceEntry): void {
    this.rows.push(row);
    if (this.rows.length > GODDESS_TRACE_LIMIT) this.rows.shift();
  }

  drain(rejections: readonly SessionRejection[]): GoddessTraceEntry[] {
    const rows = this.rows;
    this.rows = [];
    // Only look up the rejected commands retained in the bounded diagnostic
    // ring. The existing report already has the rejection records.
    const reasons = new Map<string, SessionRejectReason | undefined>();
    for (const row of rows) {
      if (row.outcome === "rejected") reasons.set(`${row.tick}:${row.index}`, undefined);
    }
    if (reasons.size > 0) {
      for (const r of rejections) {
        if (r.index === undefined) continue;
        const key = `${r.tick}:${r.index}`;
        if (reasons.has(key)) reasons.set(key, r.reason);
      }
    }
    return rows.map((row) => {
      if (row.outcome !== "rejected") return row;
      const reason = reasons.get(`${row.tick}:${row.index}`);
      return reason === undefined ? row : { ...row, rejection: reason };
    });
  }
}

function copyCommand(c: Command): Command {
  return { ...c, ...(c.point !== undefined ? { point: { ...c.point } } : {}) };
}
