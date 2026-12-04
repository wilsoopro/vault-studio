/**
 * web/src/lib/inbox.ts — wave 2 helpers for the Home inbox card (#4) and the
 * Home brief card (#3). Pure functions, unit-tested in wave2.test.ts.
 */
import type { BriefItem, InboxItem } from "@shared/types";

/** The filter chips, in display order. "mentions" is Slack rows with at least one mention. */
export const INBOX_FILTERS = ["all", "email", "slack", "mentions", "asana", "other"] as const;
export type InboxFilter = (typeof INBOX_FILTERS)[number];

export const INBOX_FILTER_LABELS: Record<InboxFilter, string> = {
  all: "All",
  email: "Email",
  slack: "Slack",
  mentions: "Mentions",
  asana: "Tasks",
  other: "Other",
};

export function inboxCounts(items: readonly InboxItem[]): Record<InboxFilter, number> {
  const c: Record<InboxFilter, number> = { all: items.length, email: 0, slack: 0, mentions: 0, asana: 0, other: 0 };
  for (const i of items) {
    c[i.source] += 1;
    if (i.source === "slack" && (i.mentions ?? 0) > 0) c.mentions += 1;
  }
  return c;
}

export function filterInbox(items: readonly InboxItem[], f: InboxFilter): InboxItem[] {
  if (f === "all") return [...items];
  if (f === "mentions") return items.filter((i) => i.source === "slack" && (i.mentions ?? 0) > 0);
  return items.filter((i) => i.source === f);
}

export interface BriefSummary {
  needsAction: number;
  fyi: number;
  drafts: number;
  sent: number;
  /** The first `n` Needs-action items, in brief order. */
  top: BriefItem[];
}

export function briefSummary(items: readonly BriefItem[], n = 3): BriefSummary {
  const needs = items.filter((i) => i.category === "needs-action");
  return {
    needsAction: needs.length,
    fyi: items.length - needs.length,
    drafts: needs.filter((i) => Boolean(i.draft)).length,
    sent: items.filter((i) => i.sent?.ok).length,
    top: needs.slice(0, n),
  };
}
