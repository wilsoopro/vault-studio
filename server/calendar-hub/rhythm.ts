/**
 * server/calendar-hub/rhythm.ts — the Site rhythm source (D17): repeating
 * shifts, stand-ups, reviews and peak days, kept as patterns in config and
 * expanded into timed events in the configured zone.
 *
 *  - weekly: ISO weekdays (1 = Monday … 7 = Sunday), every 1-8 weeks. With
 *    everyWeeks > 1 the anchor is any date in a week the pattern runs; it
 *    sets the phase only (weeks before it follow the same phase);
 *  - cycle: `on` days on, `off` days off, the anchor being the first day on;
 *    the cycle runs both ways from the anchor;
 *  - times are wall-clock times in config.timezone (wallToUtc, so DST is
 *    right); an end at or before the start runs overnight into the next day.
 *
 * Public holidays are not a pattern: they come from an ICS source assigned
 * to the Site layer (the rhythm setup card says so).
 */
import type { HubEvent } from "../../shared/calendar-hub.js";
import type { HubLayer, HubRhythmPattern } from "../../shared/types.js";
import { singleLine } from "../brief/mail.js";
import { addDays, clockMinutes, localDate, wallToUtc, weekdayOf } from "../zone.js";
import { hubId } from "./ics.js";

const KIND_LABEL: Record<HubRhythmPattern["kind"], string> = { shift: "Shift", meeting: "Meeting", review: "Review", peak: "Peak", other: "Other" };
const DAY_MS = 86_400_000;
/** Most occurrences one pattern produces per expansion. */
export const RHYTHM_MAX_OCCURRENCES = 1000;

/** Whole days from `a` to `b` (YYYY-MM-DD), negative when b is earlier. */
function daysFrom(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}
/** The Monday of the ISO week `date` is in. */
function mondayOf(date: string): string {
  return addDays(date, 1 - weekdayOf(date));
}
const mod = (n: number, m: number): number => ((n % m) + m) % m;

/** Does `p` run on local date `date`? */
export function runsOn(p: HubRhythmPattern, date: string): boolean {
  const r = p.repeat;
  if (r.type === "weekly") {
    if (!r.days.includes(weekdayOf(date))) return false;
    if (r.everyWeeks <= 1 || !r.anchor) return true;
    return mod(daysFrom(mondayOf(r.anchor), mondayOf(date)) / 7, r.everyWeeks) === 0;
  }
  return mod(daysFrom(r.anchor, date), r.on + r.off) < r.on;
}

/** What the pattern is, in words, for the event body. */
export function describePattern(p: HubRhythmPattern): string {
  const r = p.repeat;
  const names = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const how =
    r.type === "weekly"
      ? `${[...r.days].sort((a, b) => a - b).map((d) => names[d]).join(", ")}${r.everyWeeks > 1 ? `, every ${r.everyWeeks} weeks` : ""}`
      : `${r.on} on, ${r.off} off`;
  const overnight = clockMinutes(p.end) <= clockMinutes(p.start) ? " (overnight)" : "";
  return `Site rhythm · ${KIND_LABEL[p.kind]} · ${how} · ${p.start}–${p.end}${overnight}`;
}

/** Timed events of every pattern overlapping [from, to), in `tz`. */
export function expandRhythm(patterns: HubRhythmPattern[], opts: { sourceId: string; layer: HubLayer; from: number; to: number; tz: string }): { events: HubEvent[]; warnings: string[] } {
  const out: HubEvent[] = [];
  const warnings: string[] = [];
  // One day of slack before the window, for a shift that started the evening before.
  const firstDate = addDays(localDate(opts.from, opts.tz), -1);
  const lastDate = localDate(Math.max(opts.from, opts.to - 1), opts.tz);
  for (const p of patterns) {
    if (p.repeat.type === "weekly" && p.repeat.everyWeeks > 1 && !p.repeat.anchor) {
      warnings.push(`pattern ${p.id} repeats every ${p.repeat.everyWeeks} weeks but has no anchor date; it shows every week`);
    }
    const [sh, sm] = p.start.split(":").map(Number) as [number, number];
    const [eh, em] = p.end.split(":").map(Number) as [number, number];
    const overnight = clockMinutes(p.end) <= clockMinutes(p.start);
    const title = singleLine(p.title, 80);
    const body = describePattern(p);
    let count = 0;
    for (let d = firstDate; d <= lastDate; d = addDays(d, 1)) {
      if (!runsOn(p, d)) continue;
      const [y, mo, da] = d.split("-").map(Number) as [number, number, number];
      const start = wallToUtc(y, mo, da, sh, sm, opts.tz);
      const endDay = overnight ? addDays(d, 1) : d;
      const [ey, emo, eda] = endDay.split("-").map(Number) as [number, number, number];
      const end = Math.max(start, wallToUtc(ey, emo, eda, eh, em, opts.tz));
      if (!(start < opts.to && end > opts.from)) continue;
      if (++count > RHYTHM_MAX_OCCURRENCES) {
        warnings.push(`pattern ${p.id} has more than ${RHYTHM_MAX_OCCURRENCES} occurrences in the window; the rest were skipped`);
        break;
      }
      out.push({
        id: hubId(opts.sourceId, `rhythm:${p.id}`, d),
        sourceId: opts.sourceId,
        layer: opts.layer,
        kind: opts.layer === "site" ? "site" : "event",
        title,
        start,
        end,
        allDay: false,
        location: "",
        organizer: "",
        attendees: 0,
        body,
      });
    }
  }
  out.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
  return { events: out, warnings };
}
