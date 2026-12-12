/**
 * web/src/lib/home.ts — pure helpers behind the Home view (wave 1, #2).
 *
 * Every date/time here is computed in the CONFIGURED timezone (config
 * `timezone`), falling back to the browser's zone when it is unset or not a
 * zone this browser knows, so the greeting matches the user's day, not the
 * machine the browser runs on.
 */
// Relative (not the @shared alias): vitest runs these helpers without the
// vite alias config, and both resolve to the same module in the app build.
import type { Schedule } from "../../../shared/types";
import { nextRun } from "../../../shared/cron";

/** What Home's hero tells the user to do next: one line and the main button. */
export interface HomeNextStep {
  line: string;
  /** "setup" opens the setup wizard; "chat" opens Chat. */
  action: "setup" | "chat";
  label: string;
}

/** Setup comes first; once all its steps are done the next thing is a chat. */
export function homeNextStep(setupFinished: boolean): HomeNextStep {
  return setupFinished
    ? { line: "Start a chat, or open a project.", action: "chat", label: "Start a chat" }
    : { line: "Finish setup, then start your first chat.", action: "setup", label: "Continue setup" };
}

/** The blocks Home can draw, in page order. */
export type HomePart = "strip" | "hero" | "setupBar" | "pickUp" | "getStarted" | "flow" | "stats" | "intro" | "setupLinks" | "apps" | "today" | "dock";

const SIMPLE_HOME: readonly HomePart[] = ["hero", "setupBar", "pickUp"];
const FULL_HOME: readonly HomePart[] = ["strip", "hero", "setupBar", "getStarted", "flow", "stats", "intro", "setupLinks", "apps", "today", "dock"];

/**
 * What Home shows per menu mode. Simple view holds only what works with the
 * six-entry menu: the hero, the Setup bar and the recent chats. "Show all
 * tools" is the full workbench. A part listed here may still be empty (the
 * Setup bar hides itself once setup is done).
 */
export function homeParts(showAll: boolean): readonly HomePart[] {
  return showAll ? FULL_HOME : SIMPLE_HOME;
}

/** How many chats "Pick up where you left off" lists. */
export const RECENT_CHATS_MAX = 5;

/** The newest chats first. A locked chat is a record (a Daily brief run), not one to pick up. */
export function recentChats<S extends { updatedAt: number; locked?: boolean | undefined }>(sessions: readonly S[], max = RECENT_CHATS_MAX): S[] {
  return sessions
    .filter((s) => !s.locked)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, max);
}

/** When a chat was last used: "14:05" for today, else "9 Oct", both in the zone. */
export function chatTimeLabel(updatedAt: number, now: Date, tz: string | null | undefined): string {
  const z = safeZone(tz);
  const at = new Date(updatedAt);
  if (todayIn(at, tz) === todayIn(now, tz)) return new Intl.DateTimeFormat("en-GB", { timeZone: z, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
  return new Intl.DateTimeFormat("en-GB", { timeZone: z, day: "numeric", month: "short" }).format(at);
}

/** `tz` if this runtime knows it, else undefined (= the runtime's own zone). */
export function safeZone(tz: string | null | undefined): string | undefined {
  if (!tz) return undefined;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return undefined;
  }
}

/** Hour of day 0-23 in the zone. */
export function hourIn(now: Date, tz: string | null | undefined): number {
  const h = new Intl.DateTimeFormat("en-GB", { timeZone: safeZone(tz), hour: "2-digit", hourCycle: "h23" }).format(now);
  return Number(h) % 24;
}

export function greetingFor(hour: number): string {
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

/** "Good morning, Name." or, with no displayName, "Good morning." */
export function greetingLine(now: Date, tz: string | null | undefined, displayName: string | null | undefined): string {
  const name = displayName?.trim();
  const g = greetingFor(hourIn(now, tz));
  return name ? `${g}, ${name}.` : `${g}.`;
}

/** YYYY-MM-DD in the zone. */
export function todayIn(now: Date, tz: string | null | undefined): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: safeZone(tz), year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** "Friday, 9 October" in the zone. */
export function friendlyDate(now: Date, tz: string | null | undefined): string {
  const z = safeZone(tz);
  const weekday = new Intl.DateTimeFormat("en-GB", { timeZone: z, weekday: "long" }).format(now);
  const dayMonth = new Intl.DateTimeFormat("en-GB", { timeZone: z, day: "numeric", month: "long" }).format(now);
  return `${weekday}, ${dayMonth}`;
}

/** "08:00 UTC"-style clock for the status strip. */
export function clockIn(now: Date, tz: string | null | undefined): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: safeZone(tz), hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short" }).format(now);
}

/** A section of the daily note as GET /api/notes/daily returns it. */
export interface NoteSection {
  level: number;
  title: string;
  body: string;
}

export interface AgendaItem {
  time: string;
  title: string;
}

const AGENDA_TITLE = /^(agenda|meetings?|schedule|calendar|today'?s? flow)\b/i;

/**
 * Timed lines from the note's Agenda/Meetings/Schedule section, e.g.
 * `- 09:00 — Stand-up`, `- [ ] 11:30 - Review`, `* 15:00 Focus`.
 */
export function agendaFromSections(sections: NoteSection[]): AgendaItem[] {
  const out: AgendaItem[] = [];
  for (const s of sections) {
    if (!AGENDA_TITLE.test(s.title.trim())) continue;
    for (const line of s.body.split("\n")) {
      const m = /^\s*[-*+]\s+(?:\[[ xX]\]\s+)?(\d{1,2}):(\d{2})\s*(?:[—–-]\s*)?(.+?)\s*$/.exec(line);
      if (!m) continue;
      out.push({ time: `${m[1]!.padStart(2, "0")}:${m[2]}`, title: m[3]! });
    }
  }
  return out;
}

/** `- [ ]` / `- [x]` list checkboxes in the note (a line indented 4+ spaces is code, not a task). */
export function countTasks(markdown: string): { open: number; done: number } {
  let open = 0;
  let done = 0;
  for (const line of markdown.split("\n")) {
    const m = /^\s{0,3}[-*+]\s+\[([ xX])\]\s/.exec(line);
    if (!m) continue;
    if (m[1] === " ") open++;
    else done++;
  }
  return { open, done };
}

/** How many timestamps (epoch ms) fall on today's date in the zone. */
export function sameDayCount(timestamps: number[], now: Date, tz: string | null | undefined): number {
  const today = todayIn(now, tz);
  return timestamps.filter((t) => todayIn(new Date(t), tz) === today).length;
}

/** Per-day counts for the last `days` days in the zone, oldest first (for a sparkline). */
export function dailyCounts(timestamps: number[], now: Date, tz: string | null | undefined, days: number): number[] {
  const keys: string[] = [];
  for (let i = days - 1; i >= 0; i--) keys.push(todayIn(new Date(now.getTime() - i * 86_400_000), tz));
  const counts = new Map(keys.map((k) => [k, 0]));
  for (const t of timestamps) {
    const k = todayIn(new Date(t), tz);
    const c = counts.get(k);
    if (c !== undefined) counts.set(k, c + 1);
  }
  return keys.map((k) => counts.get(k) ?? 0);
}

/** The soonest next fire among enabled jobs. */
export function nextAutomation<J extends { id: string; name: string; enabled: boolean; schedule: Schedule }>(jobs: J[], now: Date): (J & { at: Date }) | undefined {
  let best: (J & { at: Date }) | undefined;
  for (const j of jobs) {
    if (!j.enabled) continue;
    const at = nextRun(j.schedule, now);
    if (at && (!best || at.getTime() < best.at.getTime())) best = { ...j, at };
  }
  return best;
}
