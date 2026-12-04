/**
 * web/src/components/CalendarHubNotifier.tsx — the browser channel of the
 * Calendar Hub's reminders (D1). Mounted once, app-wide, so a reminder shows
 * whatever view is open.
 *
 * The server nudges CALENDAR_HUB_STREAM with { what: "reminder" } after it
 * fires reminders. This fetches the ones fired since the last one this
 * browser saw (kept in localStorage) and shows each as a Notification, only
 * when the user has granted permission and the browser channel is on. The
 * notification's `tag` is the reminder key, so two open tabs show it once.
 * The text is plain (a Notification never renders HTML). Renders nothing.
 */
import { useEffect } from "react";
import { CALENDAR_HUB_STREAM } from "@shared/types";
import { api } from "../api/client";
import { useStreamNudges } from "./ops";
import { unseenReminders } from "../lib/calendar-hub";

const SEEN_KEY = "vs.calendarHub.lastReminderAt";

function lastSeen(): number {
  try {
    const n = Number(window.localStorage.getItem(SEEN_KEY));
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}
function markSeen(ts: number): void {
  try {
    window.localStorage.setItem(SEEN_KEY, String(ts));
  } catch {
    /* private mode: notifications may repeat after a reload */
  }
}
const canNotify = (): boolean => typeof Notification !== "undefined" && Notification.permission === "granted";

let checking = false;
async function check(): Promise<void> {
  if (checking) return;
  checking = true;
  try {
    const since = lastSeen();
    if (!canNotify()) {
      // Nothing to show; do not pile up old reminders for when permission is given.
      markSeen(Math.max(since, Date.now()));
      return;
    }
    const r = await api.calendarHubReminders(since);
    const fresh = unseenReminders(r.fired, since);
    if (fresh.length === 0) return;
    markSeen(fresh[fresh.length - 1]!.firedAt);
    if (!r.notify.browser || r.killSwitch) return;
    for (const f of fresh.slice(-5)) {
      try {
        new Notification(`Reminder: ${f.title}`, { body: `Calendar Hub reminder (${f.lead})${f.late ? ", late" : ""}`, tag: f.key });
      } catch {
        /* a browser that refuses page notifications (some mobile ones) */
      }
    }
  } catch {
    /* the next nudge tries again */
  } finally {
    checking = false;
  }
}

export function CalendarHubNotifier() {
  useEffect(() => {
    // First run in this browser: start from now, not from every reminder ever fired.
    if (lastSeen() === 0) markSeen(Date.now());
  }, []);
  useStreamNudges(CALENDAR_HUB_STREAM, (ev) => {
    if (!ev || (ev.type === "calendar-hub" && ev.what === "reminder")) void check();
  });
  return null;
}
