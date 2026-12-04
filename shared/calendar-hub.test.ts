/**
 * shared/calendar-hub.test.ts — the Calendar Hub's lead grammar (D10), the
 * 29 February rule (D5) and the config schema's guards (D12: no `url` field).
 */
import { describe, it, expect } from "vitest";
import { birthdayDate, isLeapYear, leadFireAt, parseLead } from "./calendar-hub.js";
import { CalendarHubConfigSchema, ConfigSchema, HubRuleSchema, HubSourceSchema } from "./types.js";

describe("parseLead (D10)", () => {
  it("reads minutes, hours, days, weeks and the clock form", () => {
    expect(parseLead("30m")).toEqual({ amount: 30, unit: "m" });
    expect(parseLead("0m")).toEqual({ amount: 0, unit: "m" });
    expect(parseLead("2h")).toEqual({ amount: 2, unit: "h" });
    expect(parseLead("1d")).toEqual({ amount: 1, unit: "d" });
    expect(parseLead(" 1w ")).toEqual({ amount: 1, unit: "w" });
    expect(parseLead("1d 09:00")).toEqual({ amount: 1, unit: "d", clock: { hour: 9, minute: 0 } });
    expect(parseLead("2w 17:30")).toEqual({ amount: 2, unit: "w", clock: { hour: 17, minute: 30 } });
  });
  it("refuses junk and the clock part on minutes or hours", () => {
    for (const bad of ["", "30", "m", "1y", "-1d", "1.5h", "1d 9:00", "1d 24:00", "1d 09:60", "1d09:00", "12345m", "30m 09:00", "2h 10:00"]) {
      expect("error" in parseLead(bad), bad).toBe(true);
    }
  });
  it("enforces the limits m ≤ 1440, h ≤ 168, d ≤ 60, w ≤ 8", () => {
    expect("error" in parseLead("1440m")).toBe(false);
    expect("error" in parseLead("1441m")).toBe(true);
    expect("error" in parseLead("168h")).toBe(false);
    expect("error" in parseLead("169h")).toBe(true);
    expect("error" in parseLead("60d")).toBe(false);
    expect("error" in parseLead("61d")).toBe(true);
    expect("error" in parseLead("8w")).toBe(false);
    expect("error" in parseLead("9w")).toBe(true);
  });
});

describe("leadFireAt", () => {
  const start = Date.parse("2027-03-10T14:00:00Z");
  it("subtracts a plain lead from the start", () => {
    expect(leadFireAt("30m", { start, allDay: false }, "UTC")).toBe(start - 30 * 60_000);
    expect(leadFireAt("0m", { start, allDay: false }, "UTC")).toBe(start);
    expect(leadFireAt("2h", { start, allDay: false }, "UTC")).toBe(start - 2 * 3_600_000);
  });
  it("puts `Nd HH:MM` at that clock time N local days before, in the zone", () => {
    expect(leadFireAt("1d 09:00", { start, allDay: false }, "UTC")).toBe(Date.parse("2027-03-09T09:00:00Z"));
    // New York is UTC-5 on 9 March 2027 (DST starts 14 March).
    expect(leadFireAt("1d 09:00", { start, allDay: false }, "America/New_York")).toBe(Date.parse("2027-03-09T14:00:00Z"));
    expect(leadFireAt("1w 08:00", { start, allDay: false }, "Europe/London")).toBe(Date.parse("2027-03-03T08:00:00Z"));
  });
  it("an all-day event counts from its local date", () => {
    const allDayStart = Date.parse("2027-07-01T23:00:00Z"); // midnight 2 July in London (BST)
    expect(leadFireAt("1d 09:00", { start: allDayStart, allDay: true, date: "2027-07-02" }, "Europe/London")).toBe(Date.parse("2027-07-01T08:00:00Z"));
    expect(leadFireAt("0m", { start: allDayStart, allDay: true, date: "2027-07-02" }, "Europe/London")).toBe(allDayStart);
  });
  it("is undefined for an unreadable lead", () => {
    expect(leadFireAt("soon", { start, allDay: false }, "UTC")).toBeUndefined();
  });
});

describe("29 February (D5)", () => {
  it("knows the leap years", () => {
    expect(isLeapYear(2027)).toBe(false);
    expect(isLeapYear(2028)).toBe(true);
    expect(isLeapYear(2100)).toBe(false);
    expect(isLeapYear(2000)).toBe(true);
  });
  it("shows a 29 Feb date on 28 Feb in a non-leap year and on 29 Feb in a leap year", () => {
    expect(birthdayDate(2027, 2, 29)).toBe("2027-02-28");
    expect(birthdayDate(2028, 2, 29)).toBe("2028-02-29");
    expect(birthdayDate(2100, 2, 29)).toBe("2100-02-28");
    expect(birthdayDate(2027, 3, 14)).toBe("2027-03-14");
  });
});

describe("calendarHub config schema", () => {
  it("defaults to an empty hub with the plan's defaults", () => {
    expect(ConfigSchema.parse({}).calendarHub).toEqual({
      sources: [],
      hiddenLayers: [],
      rules: [],
      notify: { desktop: true, browser: true, slack: false },
      syncMinutes: 30,
      window: { pastDays: 7, futureDays: 60 },
      drafts: { folder: "Drafts", aheadDays: 2 },
    });
  });
  it("an ICS source keeps only its secret ref; a hand-edited url is stripped", () => {
    const s = HubSourceSchema.parse({ kind: "ics", id: "home-cal", label: "Home", layer: "personal", urlRef: "secret://calendar-hub/ics/home-cal", url: "https://calendar.example.com/private.ics" });
    expect(JSON.stringify(s)).not.toContain("calendar.example.com");
    expect(s).toMatchObject({ kind: "ics", id: "home-cal", enabled: true });
    expect(HubSourceSchema.safeParse({ kind: "ics", id: "home-cal", label: "Home", layer: "personal", urlRef: "secret://calendar-hub/ics/other" }).success).toBe(false);
    expect(HubSourceSchema.safeParse({ kind: "ics", id: "home-cal", label: "Home", layer: "personal", urlRef: "https://calendar.example.com/x.ics" }).success).toBe(false);
    expect(HubSourceSchema.safeParse({ kind: "ics", id: "Bad Id", label: "Home", layer: "personal", urlRef: "secret://calendar-hub/ics/Bad Id" }).success).toBe(false);
  });
  it("refuses duplicate source ids, an unknown layer and more than 20 sources", () => {
    const src = (id: string) => ({ kind: "mcp", id, label: id, layer: "work" });
    expect(CalendarHubConfigSchema.safeParse({ sources: [src("a"), src("a")] }).success).toBe(false);
    expect(CalendarHubConfigSchema.safeParse({ sources: [{ ...src("a"), layer: "nope" }] }).success).toBe(false);
    expect(CalendarHubConfigSchema.safeParse({ sources: Array.from({ length: 21 }, (_, i) => src(`s${i}`)) }).success).toBe(false);
  });
  it("a rule needs a condition and readable leads", () => {
    expect(HubRuleSchema.safeParse({ id: "r1", name: "Empty" }).success).toBe(false);
    expect(HubRuleSchema.safeParse({ id: "r1", name: "Review", when: { keywords: ["weekly review"] }, reminders: ["1d 15:00", "30m"] }).success).toBe(true);
    expect(HubRuleSchema.safeParse({ id: "r1", name: "Review", when: { keywords: ["x"] }, reminders: ["2h 10:00"] }).success).toBe(false);
  });
});
