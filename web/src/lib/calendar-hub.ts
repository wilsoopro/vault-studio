/**
 * web/src/lib/calendar-hub.ts — the Calendar Hub page's pure parts: agenda
 * grouping by local day, layer filtering, badge and tag text, the sync
 * summary, the setup-card guides (SETUP_GUIDES), the rule form and the
 * starter rules, and which reminders the browser has not shown yet. No DOM,
 * no fetch.
 *
 * The guide text is also the documentation's: docs/CALENDAR-HUB.md quotes
 * every step and link verbatim.
 */
import { parseLead, type HubEventView, type HubRuleInput, type HubSourceStatus } from "@shared/calendar-hub";
import type { HubDraftTemplate, HubEventKind, HubImportance, HubLayer, HubSourceKind } from "@shared/types";
import { SETTINGS_PATHS as SP } from "@shared/settings-paths";

export const LAYER_ORDER: readonly HubLayer[] = ["work", "personal", "people", "tasks", "site"];
export const LAYER_LABELS: Record<HubLayer, string> = { work: "Work", personal: "Personal", people: "People", tasks: "Tasks", site: "Site" };

export const GOOGLE_SECRET_ICAL_URL = "https://support.google.com/calendar/answer/37648";
export const OUTLOOK_PERSONAL_CALENDARS_URL = "https://support.microsoft.com/en-us/office/show-personal-events-on-your-work-or-school-calendar-6ffc71a9-0943-415a-8482-ce0122528a35";

export interface SetupGuide {
  kind: HubSourceKind;
  title: string;
  steps: string[];
  links: { label: string; url: string }[];
}

/** The numbered setup steps for each source type. */
export const SETUP_GUIDES: readonly SetupGuide[] = [
  {
    kind: "ics",
    title: "Calendar feed (ICS link)",
    steps: [
      "Google Calendar: on a computer, open Settings, choose your calendar under Settings for my calendars, select Integrate calendar, and copy the Secret address in iCal format.",
      "Paste the address below, give the feed a name and choose its layer (Personal for a home calendar, Site for public holidays), then select Add and Sync now.",
      "Treat the address like a password: anyone who has it can read that calendar. Studio keeps it in its secret store (secrets.json), never in config.json or logs, and shows only the host. If it leaks, select Reset in Google Calendar and add the new address here.",
      "Outlook work or school account: to see a personal Outlook.com or Google calendar inside Outlook instead, open Outlook on the web, go to Calendar, select Add calendar, then Add personal calendars. That link is made in Outlook, not here.",
      "Any other calendar app that offers an ICS or webcal:// subscription address works the same way. Studio only reads the feed; it never changes the calendar.",
    ],
    links: [
      { label: "Google: secret address in iCal format", url: GOOGLE_SECRET_ICAL_URL },
      { label: "Outlook: add personal calendars", url: OUTLOOK_PERSONAL_CALENDARS_URL },
    ],
  },
  {
    kind: "mcp",
    title: "Work calendar through an MCP server",
    steps: [
      `In ${SP.apps}, add your calendar's MCP server and enable it. For Microsoft 365, use the ms365-outlook preset (it starts read-only) and sign in as its setup note says.`,
      `In ${SP.calendar}, pick that server and its list tool. For ms365-outlook: tool list-calendar-events, start argument startDateTime, end argument endDateTime.`,
      "Add an MCP source here and choose its layer (usually Work). Studio reads 7 days per call, from up to 14 days back to up to 28 days ahead, with that read-only tool.",
      "Google: the google-workspace preset has no calendar, and the google preset's calendar tool answers in plain text, which this view cannot read. To bring in a Google calendar, use its secret iCal address (the ICS card).",
      "Only a read tool is accepted (one the server marks read-only, or a list_/get_ style name with no write verb); a create, update or delete tool is refused when you save and again on every read.",
    ],
    links: [{ label: "Google: secret address in iCal format", url: GOOGLE_SECRET_ICAL_URL }],
  },
  {
    kind: "roster",
    title: "Team birthdays and anniversaries (roster file)",
    steps: [
      "Ask each person first. Only people who agree to have their birthday or work anniversary on your calendar go in the file.",
      `Make a CSV file inside your vault (the folder set in ${SP.notes}), for example People/roster.csv. Its first line is the header name,birthday,anniversary,consent (a team column is allowed and ignored).`,
      "Add one row per person, for example: Sam Example,--03-14,15 Jun,yes. Write dates as --MM-DD or as a day and an English month name (14 Mar, 14 March, Mar 14). A numeric date such as 14/03 is refused because it could be read two ways.",
      "Day and month only: leave the year out. If a cell has a year, Studio drops it, never stores it, and shows a warning so you can remove it from the file.",
      "The consent column must say yes, y, true or 1. Any other value counts as no: that row gives no event and its name is not stored anywhere.",
      "Add a People source here with the file's path inside the vault and choose the People layer. Studio reads the file on every sync and never changes it. A 29 February date shows on 28 February in years that are not leap years.",
    ],
    links: [],
  },
  {
    kind: "tasks",
    title: "Tasks from the Daily brief",
    steps: [
      "Tasks come from the tracked list in Inbox → Daily brief. Set up the Daily brief first if you have not.",
      "A snoozed item shows as an all-day task on the day its snooze ends. An open item in From VIPs or Needs you today shows as an all-day task today.",
      "Add a Tasks source here and choose the Tasks layer. Each sync reads the list again, so a closed item leaves the agenda on the next sync.",
      "Nothing is sent or changed: closing, snoozing and moving items stays in the Daily brief.",
    ],
    links: [],
  },
  {
    kind: "rhythm",
    title: "Site rhythm (shifts, stand-ups, reviews)",
    steps: [
      "List the repeating parts of your week: shifts, stand-ups, reviews and peak days. Up to 20 patterns per source.",
      "Weekly: pick the days and how often it repeats (every 1 to 8 weeks). For every 2 weeks or more, give a date in a week it runs.",
      "On/off cycle: for rosters such as 4 on, 4 off, give the days on, the days off and the first day on.",
      `Times are in your Studio time zone (${SP.notes}). An end time at or before the start time runs overnight into the next day.`,
      "Public holidays: add your public-holiday ICS feed with the Calendar feed (ICS link) card and choose the Site layer.",
      "Add a Site rhythm source here and choose the Site layer.",
    ],
    links: [],
  },
];

/** ISO weekday labels (1 = Monday … 7 = Sunday), as rhythm patterns number them. */
export const WEEKDAYS: readonly { n: number; label: string }[] = [
  { n: 1, label: "Mon" },
  { n: 2, label: "Tue" },
  { n: 3, label: "Wed" },
  { n: 4, label: "Thu" },
  { n: 5, label: "Fri" },
  { n: 6, label: "Sat" },
  { n: 7, label: "Sun" },
];

export function setupGuide(kind: SetupGuide["kind"]): SetupGuide {
  return SETUP_GUIDES.find((g) => g.kind === kind)!;
}

/** YYYY-MM-DD of an instant in `tz` (unset = the browser's zone). */
export function hubLocalDay(ts: number, tz: string | undefined): string {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", ...(tz ? { timeZone: tz } : {}) }).format(ts);
}

function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d) + n * 86_400_000).toISOString().slice(0, 10);
}

/** The events whose layer is not hidden. */
export function visibleEvents<E extends { layer: HubLayer }>(events: readonly E[], hidden: readonly HubLayer[]): E[] {
  return events.filter((e) => !hidden.includes(e.layer));
}

export interface AgendaDay<E> {
  date: string;
  events: E[];
}

/**
 * Group events by local day over `days` days from `from`. An all-day event
 * shows on every day it covers (endDate exclusive); a timed one on its start
 * day. All-day events come first within a day, then by start time.
 */
export function agendaDays<E extends Pick<HubEventView, "start" | "allDay" | "date" | "endDate" | "title">>(events: readonly E[], tz: string | undefined, from: string, days: number): AgendaDay<E>[] {
  const out: AgendaDay<E>[] = Array.from({ length: days }, (_, i) => ({ date: addDays(from, i), events: [] as E[] }));
  const index = new Map(out.map((d, i) => [d.date, i]));
  for (const e of events) {
    if (e.allDay && e.date) {
      const end = e.endDate && e.endDate > e.date ? e.endDate : addDays(e.date, 1);
      for (let d = e.date, n = 0; d < end && n < 400; d = addDays(d, 1), n++) {
        const i = index.get(d);
        if (i !== undefined) out[i]!.events.push(e);
      }
    } else {
      const i = index.get(hubLocalDay(e.start, tz));
      if (i !== undefined) out[i]!.events.push(e);
    }
  }
  for (const d of out) d.events.sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start - b.start || a.title.localeCompare(b.title));
  return out;
}

/** "High" / "Low"; normal shows no badge. */
export function importanceBadge(i: HubImportance): string | null {
  return i === "high" ? "High" : i === "low" ? "Low" : null;
}

/** The agenda tag for a kind; plain events have none. */
export function kindTag(k: HubEventKind): string | null {
  switch (k) {
    case "birthday":
      return "Birthday";
    case "anniversary":
      return "Anniversary";
    case "task":
      return "Task";
    case "site":
      return "Site";
    default:
      return null;
  }
}

/** "+3 ~1 −0" for a source's last sync. */
export function syncSummary(s: Pick<HubSourceStatus, "added" | "changed" | "removed">): string {
  return `+${s.added} ~${s.changed} −${s.removed}`;
}

/** The layer's count label for a toggle chip. */
export function layerChipText(layer: HubLayer, count: number): string {
  return `${LAYER_LABELS[layer]} (${count})`;
}

/** Toggle one layer in the hidden list, keeping the canonical order. */
export function toggleHidden(hidden: readonly HubLayer[], layer: HubLayer): HubLayer[] {
  const next = hidden.includes(layer) ? hidden.filter((l) => l !== layer) : [...hidden, layer];
  return LAYER_ORDER.filter((l) => next.includes(l));
}

/* --------------------------------- rules --------------------------------- */

export const DRAFT_TEMPLATE_LABELS: Record<HubDraftTemplate, string> = {
  "birthday-note": "Birthday note",
  "anniversary-note": "Anniversary note",
  "meeting-prep": "Meeting prep",
  "weekly-review": "Weekly review pre-read",
  "shift-handover": "Shift handover",
  "ooo-cover": "Out of office and cover",
};
export const KIND_LABELS: Record<HubEventKind, string> = { event: "Event", birthday: "Birthday", anniversary: "Anniversary", task: "Task", site: "Site" };

/** The starter set (plan item 8): birthdays, anniversaries, weekly review, big meetings, handover, leave. */
export const STARTER_RULES: readonly HubRuleInput[] = [
  { id: "starter-birthdays", name: "Team birthdays", when: { kinds: ["birthday"] }, importance: "normal", reminders: ["7d", "1d 09:00"], draft: "birthday-note" },
  { id: "starter-anniversaries", name: "Work anniversaries", when: { kinds: ["anniversary"] }, importance: "normal", reminders: ["7d", "1d 09:00"], draft: "anniversary-note" },
  { id: "starter-weekly-review", name: "Weekly review", when: { keywords: ["weekly review"] }, importance: "normal", reminders: ["1d 15:00", "30m"], draft: "weekly-review" },
  { id: "starter-big-meetings", name: "Meetings with 8 or more people", when: { minAttendees: 8 }, importance: "normal", reminders: ["30m"], draft: "meeting-prep" },
  { id: "starter-handover", name: "Shift handover", when: { keywords: ["handover"] }, importance: "normal", reminders: ["15m"], draft: "shift-handover" },
  { id: "starter-leave", name: "Out of office", when: { keywords: ["out of office", "annual leave"] }, importance: "normal", reminders: ["3d"], draft: "ooo-cover" },
];

/** The rules with every starter rule that is not there yet appended (matched by id). */
export function withStarterRules(rules: readonly HubRuleInput[]): HubRuleInput[] {
  const ids = new Set(rules.map((r) => r.id));
  return [...rules, ...STARTER_RULES.filter((s) => !ids.has(s.id))];
}

/** The rule form's fields, as typed. */
export interface RuleForm {
  name: string;
  keywords: string;
  organizer: string;
  layers: HubLayer[];
  kinds: HubEventKind[];
  minAttendees: string;
  maxAttendees: string;
  importance: HubImportance;
  reminders: string;
  draft: HubDraftTemplate | "";
}
export const EMPTY_RULE_FORM: RuleForm = { name: "", keywords: "", organizer: "", layers: [], kinds: [], minAttendees: "", maxAttendees: "", importance: "normal", reminders: "", draft: "" };

/** A comma-separated list, trimmed, empties and repeats dropped. */
export function splitList(s: string): string[] {
  return [...new Set(s.split(",").map((x) => x.trim()).filter(Boolean))];
}

function attendeeBound(raw: string, label: string): number | undefined | { error: string } {
  const s = raw.trim();
  if (!s) return undefined;
  if (!/^\d{1,5}$/.test(s)) return { error: `${label} must be a whole number` };
  return Number(s);
}

/**
 * The rule the form describes, or why it cannot be saved. The reminders are
 * checked with the server's own lead grammar (parseLead).
 */
export function ruleFromForm(f: RuleForm): { rule: HubRuleInput } | { error: string } {
  const name = f.name.trim();
  if (!name) return { error: "Give the rule a name." };
  if (name.length > 80) return { error: "The name is longer than 80 characters." };
  const keywords = splitList(f.keywords);
  const organizer = splitList(f.organizer);
  const min = attendeeBound(f.minAttendees, "The minimum attendees");
  if (typeof min === "object") return min;
  const max = attendeeBound(f.maxAttendees, "The maximum attendees");
  if (typeof max === "object") return max;
  if (min !== undefined && max !== undefined && min > max) return { error: "The minimum attendees is above the maximum." };
  const when: HubRuleInput["when"] = {
    ...(keywords.length ? { keywords } : {}),
    ...(organizer.length ? { organizer } : {}),
    ...(f.layers.length ? { layers: [...f.layers] } : {}),
    ...(f.kinds.length ? { kinds: [...f.kinds] } : {}),
    ...(min !== undefined ? { minAttendees: min } : {}),
    ...(max !== undefined ? { maxAttendees: max } : {}),
  };
  if (Object.keys(when).length === 0) return { error: "Add at least one condition: keywords, organiser, layers, kinds or attendees." };
  const reminders = splitList(f.reminders).map((l) => l.replace(/\s+/g, " "));
  if (reminders.length > 5) return { error: "At most 5 reminders per rule." };
  for (const l of reminders) {
    const p = parseLead(l);
    if ("error" in p) return { error: p.error };
  }
  return { rule: { name, when, importance: f.importance, reminders, ...(f.draft ? { draft: f.draft } : {}) } };
}

/** One line saying what a rule matches and does. */
export function ruleSummary(r: Pick<HubRuleInput, "when" | "importance" | "reminders" | "draft">): string {
  const w = r.when;
  const cond = [
    w.keywords?.length ? `title has ${w.keywords.map((k) => `"${k}"`).join(" or ")}` : "",
    w.organizer?.length ? `organiser ${w.organizer.join(" or ")}` : "",
    w.layers?.length ? `layer ${w.layers.map((l) => LAYER_LABELS[l]).join(" or ")}` : "",
    w.kinds?.length ? `kind ${w.kinds.map((k) => KIND_LABELS[k]).join(" or ")}` : "",
    w.minAttendees !== undefined ? `${w.minAttendees}+ attendees` : "",
    w.maxAttendees !== undefined ? `at most ${w.maxAttendees} attendees` : "",
  ].filter(Boolean);
  const does = [
    r.importance && r.importance !== "normal" ? `${r.importance} importance` : "",
    r.reminders?.length ? `remind ${r.reminders.join(", ")}` : "",
    r.draft ? `draft: ${DRAFT_TEMPLATE_LABELS[r.draft]}` : "",
  ].filter(Boolean);
  return `When ${cond.join(" and ")}${does.length ? ` → ${does.join(" · ")}` : ""}`;
}

/* --------------------------------- drafts --------------------------------- */

/** A draft's state in words, for its row: sent, edited, missing (none when it is as Studio wrote it). */
export function draftState(d: { edited?: boolean; missing?: boolean; sent?: { ok: boolean } }): string[] {
  const out: string[] = [];
  if (d.missing) out.push("File missing");
  else if (d.edited) out.push("Edited");
  if (d.sent) out.push(d.sent.ok ? "Sent" : "Send failed");
  return out;
}

/* ------------------------------ notifications ----------------------------- */

/** The reminders the browser has not shown yet, oldest first. */
export function unseenReminders<R extends { firedAt: number }>(fired: readonly R[], since: number): R[] {
  return fired.filter((r) => r.firedAt > since).sort((a, b) => a.firedAt - b.firedAt);
}

/** What a source row says about where it reads from. */
export function sourceWhere(s: HubSourceStatus): string {
  if (s.kind === "ics") return s.host ? `ICS feed from ${s.host}` : "ICS feed";
  if (s.kind === "mcp") return s.calendar ? `MCP ${s.calendar.server}/${s.calendar.tool}` : "MCP (no calendar set)";
  if (s.kind === "roster") return s.file ? `Roster file ${s.file} in the vault` : "Roster file in the vault";
  if (s.kind === "tasks") return "Daily brief tracked list";
  return `Site rhythm, ${s.patterns ?? 0} pattern${s.patterns === 1 ? "" : "s"}`;
}
