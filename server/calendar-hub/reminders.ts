/**
 * server/calendar-hub/reminders.ts — quiet hours (D6), which reminders are
 * due (D7), and the persisted exactly-once ledger.
 *
 *  - Quiet hours are every local clock time outside [schedule.start,
 *    schedule.end) in the configured zone, on every day (workDays is ignored:
 *    birthdays and personal events fall on days off). A reminder due in
 *    quiet hours waits for the next window start, and fires then only if its
 *    event has not ended.
 *  - A reminder's key is sha256(eventId | lead | event start). It fires only
 *    while fireAt <= now < eventEnd and its key is not in the ledger. A moved
 *    event has a new start, so a new key, and is reminded again.
 *  - A reminder more than LATE_AFTER_MS past its time (Studio was closed, or
 *    it waited out quiet hours) is marked late.
 *  - At most MAX_PER_TICK are delivered per tick; the rest on the next ticks.
 *  - The ledger (<home>/calendar-hub/reminders.json, 0600, atomic) keeps
 *    every entry whose event has not ended; of the ended ones it drops those
 *    older than 60 days and keeps the newest that fit in 1000. The caller
 *    writes the entry BEFORE any channel is called, so a crash can lose a
 *    notification but never repeat it.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FiredReminder, HubPlannedReminder } from "../../shared/calendar-hub.js";
import { serverWrite } from "../builds/server-writes.js";
import { clockMinutes, zonedParts } from "../zone.js";

export const MAX_PER_TICK = 10;
export const LATE_AFTER_MS = 5 * 60_000;
export const LEDGER_MAX = 1000;
export const LEDGER_MAX_AGE_MS = 60 * 86_400_000;
const UPCOMING_MAX = 5;

/** Local minutes after midnight of instant `ts` in `tz`. */
function minutesAt(ts: number, tz: string): number {
  const p = zonedParts(ts, tz);
  return p.hour * 60 + p.minute;
}

/** D6: whether `ts` is in quiet hours (outside [start, end) local time, every day). */
export function quietAt(ts: number, schedule: { start: string; end: string }, tz: string): boolean {
  const m = minutesAt(ts, tz);
  return m < clockMinutes(schedule.start) || m >= clockMinutes(schedule.end);
}

/** D7: sha256(eventId | lead | event start). */
export function reminderKey(eventId: string, lead: string, eventStart: number): string {
  return crypto.createHash("sha256").update(`${eventId}|${lead}|${eventStart}`).digest("hex");
}

/** An event with its planned reminders (HubEventView carries these). */
export interface RemindableEvent {
  id: string;
  title: string;
  start: number;
  end: number;
  allDay: boolean;
  date?: string;
  canceled?: boolean;
  reminders: HubPlannedReminder[];
}

export interface DueReminder<E extends RemindableEvent = RemindableEvent> {
  key: string;
  lead: string;
  fireAt: number;
  late: boolean;
  event: E;
}

/** When an event counts as over: its end, or a minute after a zero-length start. */
export function eventEndOf(ev: Pick<RemindableEvent, "start" | "end">): number {
  return ev.end > ev.start ? ev.end : ev.start + 60_000;
}

/**
 * Which reminders are due now (oldest first, at most `max`) and the next few
 * that are not. Nothing is due while it is quiet; a cancelled or ended event
 * is never due.
 */
export function dueReminders<E extends RemindableEvent>(
  events: readonly E[],
  now: number,
  tz: string,
  schedule: { start: string; end: string },
  fired: { has(key: string): boolean },
  max = MAX_PER_TICK,
): { due: DueReminder<E>[]; upcoming: DueReminder<E>[]; waiting: number } {
  const quiet = quietAt(now, schedule, tz);
  const ready: DueReminder<E>[] = [];
  const later: DueReminder<E>[] = [];
  for (const ev of events) {
    if (ev.canceled) continue;
    const end = eventEndOf(ev);
    if (now >= end) continue;
    for (const r of ev.reminders) {
      const key = reminderKey(ev.id, r.lead, ev.start);
      if (fired.has(key)) continue;
      const item: DueReminder<E> = { key, lead: r.lead, fireAt: r.fireAt, late: now - r.fireAt > LATE_AFTER_MS, event: ev };
      if (r.fireAt <= now) ready.push(item);
      else later.push(item);
    }
  }
  ready.sort((a, b) => a.fireAt - b.fireAt || a.key.localeCompare(b.key));
  later.sort((a, b) => a.fireAt - b.fireAt || a.key.localeCompare(b.key));
  const due = quiet ? [] : ready.slice(0, max);
  return { due, upcoming: later.slice(0, UPCOMING_MAX), waiting: ready.length - due.length };
}

interface LedgerFile {
  version: 1;
  fired: FiredReminder[];
}

function isEntry(v: unknown): v is FiredReminder {
  const e = v as FiredReminder;
  return Boolean(e) && typeof e.key === "string" && typeof e.eventId === "string" && typeof e.firedAt === "number" && typeof e.lead === "string";
}

/** The persisted record of every reminder that fired. */
export class ReminderLedger {
  readonly file: string;
  private readonly dir: string;
  private readonly log: (m: string) => void;
  private cache: FiredReminder[] | undefined;

  constructor(file: string, log: (m: string) => void = (m) => console.warn(m)) {
    this.file = file;
    this.dir = path.dirname(file);
    this.log = log;
  }

  private read(): FiredReminder[] {
    if (this.cache) return this.cache;
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") this.log(`[calendar-hub] reminders.json could not be read: ${(err as Error).message.slice(0, 120)}`);
      this.cache = [];
      return this.cache;
    }
    try {
      const doc = JSON.parse(raw) as LedgerFile;
      if (!doc || doc.version !== 1 || !Array.isArray(doc.fired)) throw new Error("not a reminders file");
      this.cache = doc.fired.filter(isEntry);
    } catch (err) {
      // Never start over on top of the user's data: keep the bad file aside.
      const aside = `${this.file}.unreadable-${Date.now()}`;
      try {
        serverWrite(this.dir, () => fs.renameSync(this.file, aside));
      } catch {
        /* best effort */
      }
      this.log(`[calendar-hub] reminders.json was unreadable (${(err as Error).message.slice(0, 120)}); moved aside to ${path.basename(aside)}`);
      this.cache = [];
    }
    return this.cache;
  }

  private write(list: FiredReminder[]): void {
    serverWrite(this.dir, () => {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
      try {
        fs.writeFileSync(tmp, JSON.stringify({ version: 1, fired: list } satisfies LedgerFile) + "\n", { encoding: "utf8", mode: 0o600 });
        fs.renameSync(tmp, this.file);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    });
    this.cache = list;
  }

  has(key: string): boolean {
    return this.read().some((e) => e.key === key);
  }

  /** Newest first; only those fired after `since` (ms) when given. */
  list(since?: number): FiredReminder[] {
    const all = [...this.read()].sort((a, b) => b.firedAt - a.firedAt);
    return since === undefined ? all : all.filter((e) => e.firedAt > since);
  }

  /**
   * Add one entry. Entries whose event has not ended are always kept, so a
   * reminder can never become due again; only ended ones are pruned (none
   * older than 60 days, the newest that fit in 1000). An entry without
   * eventEnd counts as ended at its event start. Throws when it cannot be
   * written.
   */
  record(entry: FiredReminder, now: number): void {
    const live: FiredReminder[] = [];
    const ended: FiredReminder[] = [];
    for (const e of [...this.read().filter((x) => x.key !== entry.key), entry]) {
      if (now < (e.eventEnd ?? e.eventStart)) live.push(e);
      else if (now - e.firedAt <= LEDGER_MAX_AGE_MS) ended.push(e);
    }
    ended.sort((a, b) => a.firedAt - b.firedAt);
    const room = Math.max(0, LEDGER_MAX - live.length);
    const next = [...live, ...(room > 0 ? ended.slice(-room) : [])].sort((a, b) => a.firedAt - b.firedAt);
    this.write(next);
  }

  /** Change an entry already recorded (the channel results). */
  update(key: string, patch: Partial<Omit<FiredReminder, "key">>): void {
    const list = this.read();
    if (!list.some((e) => e.key === key)) return;
    this.write(list.map((e) => (e.key === key ? { ...e, ...patch } : e)));
  }
}
