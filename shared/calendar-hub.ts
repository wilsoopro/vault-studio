/**
 * shared/calendar-hub.ts — the Calendar Hub's view types and the small pure
 * helpers the server and the page both use: the reminder lead grammar (D10)
 * and the 29 February rule (D5).
 *
 * Every text field of a hub event came from a calendar, a feed or a file
 * someone else wrote: it is data, rendered as plain text only.
 *
 * Type-only imports from ./types.js (types.ts imports parseLead from here,
 * so a value import back would be a cycle).
 */
import type { CalendarConfig, CalendarHubConfig, HubDraftTemplate, HubEventKind, HubImportance, HubLayer, HubRhythmPattern, HubRule, HubSourceKind, ToolCall } from "./types.js";

/** One event in the hub store. Our own id (D18), never the calendar's. */
export interface HubEvent {
  /** First 16 hex chars of sha256(sourceId \0 uid-or-key \0 occurrence key). */
  id: string;
  /** The hub source it came from. */
  sourceId: string;
  layer: HubLayer;
  kind: HubEventKind;
  title: string;
  /** Instants (ms). For an all-day event they are recomputed from `date` in the configured zone on every read. */
  start: number;
  end: number;
  allDay: boolean;
  /** All-day only: the local start date and the EXCLUSIVE end date (YYYY-MM-DD). */
  date?: string;
  endDate?: string;
  location: string;
  /** The organiser's display name only. */
  organizer: string;
  /** How many attendees the event lists (names are not kept). */
  attendees: number;
  body: string;
  /** A validated https meeting link. */
  joinUrl?: string;
  /** The calendar marked it cancelled (MCP sources keep it, struck through, with no reminders). */
  canceled?: boolean;
}

/** One planned reminder of an event in the view. */
export interface HubPlannedReminder {
  lead: string;
  fireAt: number;
}

/** An event as GET /api/calendar-hub returns it. */
export interface HubEventView extends HubEvent {
  importance: HubImportance;
  reminders: HubPlannedReminder[];
  draftTemplate?: HubDraftTemplate;
  /** The draft Studio wrote for this event (its rule's template), when there is one. */
  draftId?: string;
}

/** A source's last sync, as the hub page shows it. Never the ICS address: the host only. */
export interface HubSourceStatus {
  id: string;
  kind: HubSourceKind;
  label: string;
  layer: HubLayer;
  enabled: boolean;
  /** ICS: the feed's host. */
  host?: string;
  /** MCP: the server and tool it reads (its own or the Calendar view's). */
  calendar?: Pick<CalendarConfig, "server" | "tool">;
  /** Roster: the CSV file, relative to vault.root. */
  file?: string;
  /** Rhythm: how many patterns it has. */
  patterns?: number;
  lastAttemptAt?: number;
  lastSuccessAt?: number;
  mode?: "full" | "conditional" | "window";
  added: number;
  changed: number;
  removed: number;
  total: number;
  error?: string;
  warnings: string[];
}

/** GET /api/calendar-hub. */
export interface HubView {
  /** The first local day shown (YYYY-MM-DD) and how many days. */
  from: string;
  days: number;
  timezone: string;
  /** Every event in the range, hidden layers included (the page filters). */
  events: HubEventView[];
  layerCounts: Record<HubLayer, number>;
  hiddenLayers: HubLayer[];
  sources: HubSourceStatus[];
  rules: HubRule[];
  notify: CalendarHubConfig["notify"];
  /** The quiet hours in words, from config.schedule (D6). */
  quietHours: string;
  killSwitch: boolean;
  syncMinutes: number;
}

/** One source's result in POST /api/calendar-hub/sync. */
export interface HubSyncResult {
  sourceId: string;
  ok: boolean;
  added: number;
  changed: number;
  removed: number;
  total: number;
  error?: string;
}

/** POST /api/calendar-hub/sync. */
export interface HubSyncResponse {
  results: HubSyncResult[];
  /** The kill switch is on: sources were read, no reminder fires (D8). */
  remindersPaused: boolean;
  /** How many reminders this sync delivered. */
  fired: number;
}

/** A reminder that has not fired yet (the next few, for the page). */
export interface HubUpcomingReminder {
  key: string;
  eventId: string;
  title: string;
  lead: string;
  eventStart: number;
  fireAt: number;
}

/** GET /api/calendar-hub/reminders. */
export interface HubRemindersView {
  /** Newest first (at most 100); only those fired after `since` when it was given. */
  fired: FiredReminder[];
  /** The next reminders, soonest first (at most 5). */
  upcoming: HubUpcomingReminder[];
  /** Due but held back (quiet hours, or more than one tick's worth). */
  waiting: number;
  notify: CalendarHubConfig["notify"];
  quietHours: string;
  killSwitch: boolean;
  /** Why a Slack reminder cannot be posted (no self-DM or send tool set); unset when it can. */
  slackProblem?: string;
}

/** One channel's result. */
export interface HubChannelResult {
  ok: boolean;
  detail: string;
}

/** POST /api/calendar-hub/notify/test. */
export interface HubNotifyTestResult {
  desktop?: HubChannelResult;
  slack?: HubChannelResult;
  /** The browser channel is on; the page shows its own test notification. */
  browser: boolean;
}

/** POST /api/calendar-hub/sources. */
export interface HubAddSourceBody {
  kind: HubSourceKind;
  label: string;
  layer: HubLayer;
  /** ICS only: the feed address. Kept in the secret store, never echoed back. */
  url?: string;
  /** MCP only: its own calendar server/tool (unset = the Calendar view's). */
  calendar?: Partial<CalendarConfig> & Pick<CalendarConfig, "server" | "tool">;
  /** Roster only: the CSV file, relative to vault.root (default People/roster.csv). */
  file?: string;
  /** Rhythm only: the patterns (a missing id is numbered by the server). */
  patterns?: (Omit<HubRhythmPattern, "id"> & { id?: string })[];
}

/** A rule in PUT /api/calendar-hub/rules: the server names a rule without an id. */
export type HubRuleInput = Omit<HubRule, "id" | "enabled"> & { id?: string; enabled?: boolean };

/** One reminder that fired, in <home>/calendar-hub/reminders.json. */
export interface FiredReminder {
  /** sha256(eventId | lead | event start). */
  key: string;
  eventId: string;
  title: string;
  lead: string;
  eventStart: number;
  /** When the event counts as over (eventEndOf). The ledger keeps the entry at least until then. */
  eventEnd?: number;
  fireAt: number;
  firedAt: number;
  /** Its time passed while Studio was closed. */
  late?: boolean;
  channels: { desktop?: HubChannelResult; slack?: HubChannelResult };
  draftId?: string;
}

/** One draft Studio wrote into the vault. */
export interface HubDraft {
  id: string;
  eventId: string;
  template: HubDraftTemplate;
  /** Relative to vault.root. */
  file: string;
  title: string;
  /** The event's start. */
  eventStart: number;
  createdAt: number;
  updatedAt: number;
  /** The file no longer matches what Studio wrote. */
  edited?: boolean;
  /** The file is gone from the vault. */
  missing?: boolean;
  /** The last approved send. */
  sent?: { at: number; ok: boolean; channel: string; detail: string };
}

/** GET /api/calendar-hub/drafts/:id. */
export interface HubDraftDetail {
  draft: HubDraft;
  /** The file's markdown without the marker line (untrusted parts are escaped). */
  markdown: string;
}

/** A draft send waiting for a human on an approval card. */
export interface HubPendingSend {
  approvalId: string;
  draftId: string;
  title: string;
  /** Exactly what the send tool will receive if a human approves. */
  toolCall: ToolCall;
  createdAt: number;
  expiresAt: number;
}

/* ------------------------------ lead grammar ------------------------------ */

export type HubLeadUnit = "m" | "h" | "d" | "w";
export interface HubLead {
  amount: number;
  unit: HubLeadUnit;
  /** `Nd HH:MM` / `Nw HH:MM`: at that local clock time. */
  clock?: { hour: number; minute: number };
}

// Up to 4 digits so the stated minute limit (1440m) is reachable; the per-unit limits below cap it.
const LEAD_RE = /^(\d{1,4})(m|h|d|w)(?: ([01]\d|2[0-3]):([0-5]\d))?$/;
const LEAD_MAX: Record<HubLeadUnit, number> = { m: 1440, h: 168, d: 60, w: 8 };
const UNIT_MS: Record<HubLeadUnit, number> = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 7 * 86_400_000 };

/**
 * D10: `^(\d{1,4})(m|h|d|w)( HH:MM)?$`. The clock part only with d or w.
 * Limits m ≤ 1440, h ≤ 168, d ≤ 60, w ≤ 8. `0m` means at the start.
 */
export function parseLead(raw: string): HubLead | { error: string } {
  const s = typeof raw === "string" ? raw.trim() : "";
  const m = LEAD_RE.exec(s);
  if (!m) return { error: `"${s.slice(0, 20)}" is not a reminder lead: use 30m, 2h, 1d, 1w, or 1d 09:00` };
  const amount = Number(m[1]);
  const unit = m[2] as HubLeadUnit;
  if (amount > LEAD_MAX[unit]) return { error: `a ${unit} lead can be at most ${LEAD_MAX[unit]}${unit}` };
  if (m[3] !== undefined) {
    if (unit !== "d" && unit !== "w") return { error: "a clock time (HH:MM) goes only with days (d) or weeks (w), e.g. 1d 09:00" };
    return { amount, unit, clock: { hour: Number(m[3]), minute: Number(m[4]) } };
  }
  return { amount, unit };
}

/* --------------------------- zone-free wall time --------------------------- */

const partFormatters = new Map<string, Intl.DateTimeFormat>();
function parts(ts: number, tz: string): { y: number; mo: number; d: number; h: number; mi: number; s: number } {
  let f = partFormatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    partFormatters.set(tz, f);
  }
  const o: Record<string, string> = {};
  for (const p of f.formatToParts(new Date(ts))) o[p.type] = p.value;
  return { y: Number(o["year"]), mo: Number(o["month"]), d: Number(o["day"]), h: Number(o["hour"]) % 24, mi: Number(o["minute"]), s: Number(o["second"]) };
}
function offsetAt(ts: number, tz: string): number {
  const p = parts(ts, tz);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ts / 1000) * 1000;
}
/** The instant of local wall time y-mo-d h:mi in `tz` (the same two-pass correction as server/zone.ts). */
export function hubWallToUtc(y: number, mo: number, d: number, h: number, mi: number, tz: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const first = guess - offsetAt(guess, tz);
  return guess - offsetAt(first, tz);
}
/** YYYY-MM-DD of instant `ts` in `tz`. */
export function hubLocalDate(ts: number, tz: string): string {
  const p = parts(ts, tz);
  return `${p.y}-${String(p.mo).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}
/** The local date `n` days after `date` (calendar arithmetic). */
export function hubAddDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d) + n * 86_400_000).toISOString().slice(0, 10);
}

/**
 * When a lead fires for an event, in `tz`. `30m` = 30 minutes before the
 * start; `Nd HH:MM` = N days before the event's local date, at HH:MM. An
 * all-day event starts at local midnight. Undefined for an unreadable lead.
 */
export function leadFireAt(lead: string | HubLead, ev: { start: number; allDay: boolean; date?: string }, tz: string): number | undefined {
  const l = typeof lead === "string" ? parseLead(lead) : lead;
  if ("error" in l) return undefined;
  if (!l.clock) return ev.start - l.amount * UNIT_MS[l.unit];
  const localDay = ev.allDay && ev.date ? ev.date : hubLocalDate(ev.start, tz);
  const day = hubAddDays(localDay, -(l.unit === "w" ? l.amount * 7 : l.amount));
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return hubWallToUtc(y, m, d, l.clock.hour, l.clock.minute, tz);
}

/* ----------------------------- 29 February (D5) ---------------------------- */

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * The date (YYYY-MM-DD) a recurring day-and-month falls on in `year`. A
 * 29 February birthday or anniversary shows on 28 February in a non-leap year.
 */
export function birthdayDate(year: number, month: number, day: number): string {
  const d = month === 2 && day === 29 && !isLeapYear(year) ? 28 : day;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
