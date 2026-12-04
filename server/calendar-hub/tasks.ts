/**
 * server/calendar-hub/tasks.ts — the Tasks layer (D16): the Daily brief's
 * tracked list shown as all-day tasks.
 *
 *  - a snoozed item becomes an all-day task on its snoozeUntil date (the
 *    morning it comes back);
 *  - an open item ranked into From VIPs or Needs you today becomes an
 *    all-day task today;
 *  - the title is `Task: <subject>`, single-lined, at most 120 characters.
 *
 * Read-only: nothing here closes, snoozes or moves an item. The subject came
 * from mail (data only, rendered as text); no sender name or address is kept.
 */
import type { HubEvent } from "../../shared/calendar-hub.js";
import type { BriefListView, HubLayer } from "../../shared/types.js";
import { singleLine } from "../brief/mail.js";
import { isMuted } from "../brief/tracker.js";
import { isIsoDate } from "../notes.js";
import { addDays, dayStart } from "../zone.js";
import { hubId } from "./ics.js";

export const TASK_TITLE_MAX = 120;
const PREFIX = "Task: ";
/** The tracked-list sections that count as "needs you today". */
const TODAY_SECTIONS = new Set(["vip", "today"]);

/** The part of the tracked-list view the Tasks layer reads. */
export type TrackerViewLike = Pick<BriefListView, "sections" | "snoozed" | "profile">;

export function taskTitle(subject: string): string {
  return `${PREFIX}${singleLine(subject, TASK_TITLE_MAX - PREFIX.length) || "(no subject)"}`;
}

/** All-day task events from the tracked list, for local date `today` in `tz`. */
export function tasksEvents(view: TrackerViewLike, today: string, opts: { sourceId: string; layer: HubLayer; tz: string }): HubEvent[] {
  const out: HubEvent[] = [];
  const push = (itemId: string, subject: string, date: string, body: string): void => {
    const endDate = addDays(date, 1);
    out.push({
      id: hubId(opts.sourceId, `task:${itemId}`, date),
      sourceId: opts.sourceId,
      layer: opts.layer,
      kind: "task",
      title: taskTitle(subject),
      start: dayStart(date, opts.tz),
      end: dayStart(endDate, opts.tz),
      allDay: true,
      date,
      endDate,
      location: "",
      organizer: "",
      attendees: 0,
      body,
    });
  };
  for (const s of view.sections) {
    if (!TODAY_SECTIONS.has(s.id)) continue;
    for (const it of s.items) push(it.id, it.subject, today, `On your Daily brief list: ${s.label}.`);
  }
  for (const it of view.snoozed) {
    const until = it.snoozeUntil;
    if (!until || !isIsoDate(until) || until <= today) continue;
    // The list view hides muted open items; keep the hub consistent for snoozed ones.
    if (isMuted(it, view.profile)) continue;
    push(it.id, it.subject, until, "Snoozed on your Daily brief list until this day.");
  }
  return out.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
}
