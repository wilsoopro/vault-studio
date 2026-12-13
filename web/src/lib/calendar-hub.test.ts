/**
 * web/src/lib/calendar-hub.test.ts — the Calendar Hub page's pure parts:
 * agenda grouping by local day, layer filtering, badges and tags, the
 * setup guides carrying the official links, the rule form and starter
 * rules, and docs/CALENDAR-HUB.md quoting every setup step verbatim.
 */
import { describe, it, expect } from "vitest";
import type { HubEventView } from "@shared/calendar-hub";
import { HubRuleSchema } from "@shared/types";
// The user guide, read from the repo as text (Vite's ?raw import; the web
// tsconfig has no Node types, so no node:fs here).
import CALENDAR_HUB_DOC from "../../../docs/CALENDAR-HUB.md?raw";
import {
  agendaDays,
  EMPTY_RULE_FORM,
  GOOGLE_SECRET_ICAL_URL,
  importanceBadge,
  kindTag,
  layerChipText,
  OUTLOOK_PERSONAL_CALENDARS_URL,
  ruleFromForm,
  ruleSummary,
  SETUP_GUIDES,
  setupGuide,
  sourceWhere,
  splitList,
  STARTER_RULES,
  syncSummary,
  toggleHidden,
  unseenReminders,
  visibleEvents,
  withStarterRules,
} from "./calendar-hub";

function ev(over: Partial<HubEventView>): HubEventView {
  return {
    id: "0000000000000000",
    sourceId: "s",
    layer: "work",
    kind: "event",
    title: "x",
    start: 0,
    end: 0,
    allDay: false,
    location: "",
    organizer: "",
    attendees: 0,
    body: "",
    importance: "normal",
    reminders: [],
    ...over,
  };
}

describe("agendaDays", () => {
  it("groups timed events by their local day in the zone, all-day first, then by time", () => {
    const late = ev({ id: "a", title: "Late call", start: Date.parse("2027-03-02T03:00:00Z") });
    const morning = ev({ id: "b", title: "Morning", start: Date.parse("2027-03-02T14:00:00Z") });
    const hol = ev({ id: "c", title: "Holiday", allDay: true, date: "2027-03-02", endDate: "2027-03-03", start: Date.parse("2027-03-02T05:00:00Z") });
    const ny = agendaDays([morning, late, hol], "America/New_York", "2027-03-01", 3);
    expect(ny.map((d) => [d.date, d.events.map((e) => e.title)])).toEqual([
      ["2027-03-01", ["Late call"]],
      ["2027-03-02", ["Holiday", "Morning"]],
      ["2027-03-03", []],
    ]);
    const utc = agendaDays([morning, late, hol], "UTC", "2027-03-01", 3);
    expect(utc[1]!.events.map((e) => e.title)).toEqual(["Holiday", "Late call", "Morning"]);
  });
  it("shows a multi-day all-day event on each day it covers (end exclusive), inside the range only", () => {
    const off = ev({ title: "Offsite", allDay: true, date: "2027-03-20", endDate: "2027-03-23" });
    const d = agendaDays([off], "UTC", "2027-03-21", 5);
    expect(d.filter((x) => x.events.length).map((x) => x.date)).toEqual(["2027-03-21", "2027-03-22"]);
  });
});

describe("layers, badges and tags", () => {
  it("filters hidden layers and toggles them in canonical order", () => {
    const list = [ev({ layer: "work" }), ev({ layer: "personal" }), ev({ layer: "site" })];
    expect(visibleEvents(list, ["personal"]).map((e) => e.layer)).toEqual(["work", "site"]);
    expect(toggleHidden(["site"], "work")).toEqual(["work", "site"]);
    expect(toggleHidden(["work", "site"], "work")).toEqual(["site"]);
    expect(layerChipText("people", 4)).toBe("People (4)");
  });
  it("badge and tag text", () => {
    expect(importanceBadge("high")).toBe("High");
    expect(importanceBadge("low")).toBe("Low");
    expect(importanceBadge("normal")).toBeNull();
    expect(kindTag("birthday")).toBe("Birthday");
    expect(kindTag("anniversary")).toBe("Anniversary");
    expect(kindTag("task")).toBe("Task");
    expect(kindTag("site")).toBe("Site");
    expect(kindTag("event")).toBeNull();
    expect(syncSummary({ added: 3, changed: 1, removed: 0 })).toBe("+3 ~1 −0");
  });
  it("a source row names the host or the MCP tool, never more", () => {
    const base = { id: "a", label: "A", layer: "work" as const, enabled: true, added: 0, changed: 0, removed: 0, total: 0, warnings: [] };
    expect(sourceWhere({ ...base, kind: "ics", host: "calendar.example.com" })).toBe("ICS feed from calendar.example.com");
    expect(sourceWhere({ ...base, kind: "mcp", calendar: { server: "ms365-outlook", tool: "list-calendar-events" } })).toBe("MCP ms365-outlook/list-calendar-events");
  });
});

describe("SETUP_GUIDES", () => {
  it("has a card with numbered steps for every source type", () => {
    expect(SETUP_GUIDES.map((g) => g.kind).sort()).toEqual(["ics", "mcp", "rhythm", "roster", "tasks"]);
    for (const g of SETUP_GUIDES) {
      expect(g.steps.length).toBeGreaterThanOrEqual(3);
      for (const s of g.steps) expect(s.length).toBeLessThan(400);
      for (const l of g.links) expect(l.url).toMatch(/^https:\/\//);
    }
  });
  it("the ICS card cites the Google secret iCal address and the Outlook personal calendars pages", () => {
    const urls = setupGuide("ics").links.map((l) => l.url);
    expect(urls).toContain(GOOGLE_SECRET_ICAL_URL);
    expect(urls).toContain(OUTLOOK_PERSONAL_CALENDARS_URL);
    expect(GOOGLE_SECRET_ICAL_URL).toBe("https://support.google.com/calendar/answer/37648");
    expect(OUTLOOK_PERSONAL_CALENDARS_URL).toBe("https://support.microsoft.com/en-us/office/show-personal-events-on-your-work-or-school-calendar-6ffc71a9-0943-415a-8482-ce0122528a35");
    expect(setupGuide("ics").steps.join(" ")).toMatch(/Secret address in iCal format/);
    expect(setupGuide("ics").steps.join(" ")).toMatch(/Add personal calendars/);
  });
  it("the MCP card names the ms365-outlook preset and its tool arguments, and the google-workspace limits", () => {
    const text = setupGuide("mcp").steps.join(" ");
    expect(text).toContain("ms365-outlook");
    expect(text).toContain("list-calendar-events");
    expect(text).toContain("startDateTime");
    expect(text).toContain("endDateTime");
    expect(text).toContain("Settings > Workspace > Home and notes > Work hours and calendar");
    expect(text).toContain("google-workspace");
  });
  it("the roster card gives the header, a synthetic example, the consent rule and day-and-month only", () => {
    const text = setupGuide("roster").steps.join(" ");
    expect(text).toContain("name,birthday,anniversary,consent");
    expect(text).toContain("Sam Example,--03-14,15 Jun,yes");
    expect(text).toMatch(/consent column must say yes, y, true or 1/);
    expect(text).toMatch(/Day and month only/);
    expect(text).toMatch(/14\/03 is refused/);
    expect(text).toMatch(/29 February date shows on 28 February/);
  });
  it("the tasks and rhythm cards explain their rules; rhythm points public holidays at an ICS feed on the Site layer", () => {
    expect(setupGuide("tasks").steps.join(" ")).toMatch(/snoozed item shows as an all-day task on the day its snooze ends/);
    const rhythm = setupGuide("rhythm").steps.join(" ");
    expect(rhythm).toContain("add your public-holiday ICS feed");
    expect(rhythm).toContain("choose the Site layer");
    expect(rhythm).toMatch(/overnight/);
  });
  it("source rows for roster, tasks and rhythm", () => {
    const base = { id: "a", label: "A", layer: "people" as const, enabled: true, added: 0, changed: 0, removed: 0, total: 0, warnings: [] };
    expect(sourceWhere({ ...base, kind: "roster", file: "People/roster.csv" })).toBe("Roster file People/roster.csv in the vault");
    expect(sourceWhere({ ...base, kind: "tasks" })).toBe("Daily brief tracked list");
    expect(sourceWhere({ ...base, kind: "rhythm", patterns: 1 })).toBe("Site rhythm, 1 pattern");
    expect(sourceWhere({ ...base, kind: "rhythm", patterns: 3 })).toBe("Site rhythm, 3 patterns");
  });
});

describe("rules form and starter rules", () => {
  it("builds a rule from the form, checking leads with parseLead", () => {
    const r = ruleFromForm({ ...EMPTY_RULE_FORM, name: " Reviews ", keywords: "weekly review, weekly review, ops", reminders: "1d  09:00, 30m", importance: "high", draft: "weekly-review", layers: ["work"] });
    expect(r).toEqual({ rule: { name: "Reviews", when: { keywords: ["weekly review", "ops"], layers: ["work"] }, importance: "high", reminders: ["1d 09:00", "30m"], draft: "weekly-review" } });
    if ("rule" in r) expect(HubRuleSchema.safeParse({ id: "reviews", ...r.rule }).success).toBe(true);
  });
  it("refuses a nameless rule, no condition, a bad lead, too many leads and bad attendee bounds", () => {
    expect(ruleFromForm({ ...EMPTY_RULE_FORM, keywords: "x" })).toEqual({ error: "Give the rule a name." });
    expect(ruleFromForm({ ...EMPTY_RULE_FORM, name: "n" })).toMatchObject({ error: expect.stringMatching(/at least one condition/) });
    expect(ruleFromForm({ ...EMPTY_RULE_FORM, name: "n", keywords: "x", reminders: "2h 09:00" })).toMatchObject({ error: expect.stringMatching(/only with days/) });
    expect(ruleFromForm({ ...EMPTY_RULE_FORM, name: "n", keywords: "x", reminders: "1m,2m,3m,4m,5m,6m" })).toEqual({ error: "At most 5 reminders per rule." });
    expect(ruleFromForm({ ...EMPTY_RULE_FORM, name: "n", minAttendees: "9", maxAttendees: "3" })).toEqual({ error: "The minimum attendees is above the maximum." });
    expect(ruleFromForm({ ...EMPTY_RULE_FORM, name: "n", minAttendees: "lots" })).toEqual({ error: "The minimum attendees must be a whole number" });
    expect(ruleFromForm({ ...EMPTY_RULE_FORM, name: "n", minAttendees: "8" })).toMatchObject({ rule: { when: { minAttendees: 8 } } });
  });
  it("every starter rule is valid; adding them twice adds nothing", () => {
    for (const s of STARTER_RULES) expect(HubRuleSchema.safeParse(s).success).toBe(true);
    expect(STARTER_RULES.map((s) => s.draft)).toEqual(["birthday-note", "anniversary-note", "weekly-review", "meeting-prep", "shift-handover", "ooo-cover"]);
    const once = withStarterRules([]);
    expect(once).toHaveLength(STARTER_RULES.length);
    expect(withStarterRules(once)).toHaveLength(STARTER_RULES.length);
  });
  it("summarises a rule in words", () => {
    expect(ruleSummary(STARTER_RULES[0]!)).toBe("When kind Birthday → remind 7d, 1d 09:00 · draft: Birthday note");
    expect(ruleSummary({ when: { keywords: ["handover"], minAttendees: 3 }, importance: "high", reminders: [] })).toBe('When title has "handover" and 3+ attendees → high importance');
    expect(splitList(" a, ,b,a ")).toEqual(["a", "b"]);
  });
  it("unseenReminders keeps only newer ones, oldest first", () => {
    expect(unseenReminders([{ firedAt: 30 }, { firedAt: 10 }, { firedAt: 20 }], 10)).toEqual([{ firedAt: 20 }, { firedAt: 30 }]);
  });
});

describe("docs/CALENDAR-HUB.md matches the setup cards", () => {
  it("quotes every SETUP_GUIDES title, step and link verbatim", () => {
    expect(CALENDAR_HUB_DOC.length).toBeGreaterThan(1000);
    for (const g of SETUP_GUIDES) {
      expect(CALENDAR_HUB_DOC, `guide title for ${g.kind}`).toContain(`### ${g.title}`);
      for (const step of g.steps) expect(CALENDAR_HUB_DOC, `a ${g.kind} step`).toContain(step);
      for (const l of g.links) expect(CALENDAR_HUB_DOC, `a ${g.kind} link`).toContain(`[${l.label}](${l.url})`);
    }
    expect(CALENDAR_HUB_DOC).toContain(GOOGLE_SECRET_ICAL_URL);
    expect(CALENDAR_HUB_DOC).toContain(OUTLOOK_PERSONAL_CALENDARS_URL);
  });
});