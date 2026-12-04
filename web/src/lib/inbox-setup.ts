/**
 * web/src/lib/inbox-setup.ts — the Inbox Set up tab's pure parts (no React, no DOM), unit-tested
 * in node: state labels, which tab the Inbox opens on, and the weekday picker.
 */
import type { InboxSetupView, SetupStepState } from "@shared/inbox-setup";

export const STATE_LABEL: Readonly<Record<SetupStepState, string>> = Object.freeze({ done: "Done", todo: "To do", blocked: "Needs you", error: "Problem" });

export type InboxTab = "today" | "setup" | "messages";
export const INBOX_TAB_KEY = "vault-studio.inbox-tab";

export function isInboxTab(stored: string | null | undefined): stored is InboxTab {
  return stored === "today" || stored === "setup" || stored === "messages";
}

/**
 * The tab the Inbox opens on: the one remembered in this browser tab, else Today once every
 * Set up step is done, else Set up.
 */
export function defaultInboxTab(stored: string | null | undefined, view: Pick<InboxSetupView, "done" | "total"> | undefined): InboxTab {
  if (isInboxTab(stored)) return stored;
  return view && view.done >= view.total ? "today" : "setup";
}

/** "3 of 5 steps done" with the share for the progress bar (0..100). */
export function progress(view: Pick<InboxSetupView, "done" | "total">): { text: string; pct: number } {
  const total = Math.max(1, view.total);
  const done = Math.min(Math.max(0, view.done), total);
  return { text: done === total ? "All set up." : `${done} of ${total} steps done.`, pct: Math.round((done / total) * 100) };
}

export const WEEKDAYS: readonly { iso: number; short: string }[] = [
  { iso: 1, short: "Mon" },
  { iso: 2, short: "Tue" },
  { iso: 3, short: "Wed" },
  { iso: 4, short: "Thu" },
  { iso: 5, short: "Fri" },
  { iso: 6, short: "Sat" },
  { iso: 7, short: "Sun" },
];

/** Add or remove one ISO weekday, keeping the list sorted; the last day cannot be removed. */
export function toggleDay(days: readonly number[], iso: number): number[] {
  const has = days.includes(iso);
  if (has && days.length === 1) return [...days];
  const next = has ? days.filter((d) => d !== iso) : [...days, iso];
  return [...new Set(next)].sort((a, b) => a - b);
}
