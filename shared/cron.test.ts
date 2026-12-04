/**
 * shared/cron.test.ts — the cron parser + next-run calculator.
 *
 * TZ is pinned to UTC by vitest.config.ts, so Date local fields equal UTC and
 * these expectations are deterministic on any developer's machine.
 */
import { describe, it, expect } from "vitest";
import {
  parseCron,
  parseCronField,
  validateCronExpr,
  nextCronRun,
  nextIntervalRun,
  nextRun,
  nextRuns,
  describeSchedule,
} from "./cron.js";

describe("parseCronField", () => {
  it("expands * to the full range", () => {
    expect(parseCronField("*", 0, 5)).toEqual([0, 1, 2, 3, 4, 5]);
  });
  it("expands lists, ranges and steps", () => {
    expect(parseCronField("1,3,5", 0, 59)).toEqual([1, 3, 5]);
    expect(parseCronField("10-13", 0, 59)).toEqual([10, 11, 12, 13]);
    expect(parseCronField("*/15", 0, 59)).toEqual([0, 15, 30, 45]);
    expect(parseCronField("0-30/10", 0, 59)).toEqual([0, 10, 20, 30]);
  });
  it("treats n/step as n..max stepping by step (Vixie form)", () => {
    expect(parseCronField("45/15", 0, 59)).toEqual([45]);
    expect(parseCronField("50/5", 0, 59)).toEqual([50, 55]);
  });
  it("rejects out-of-range and malformed fields", () => {
    expect(() => parseCronField("60", 0, 59)).toThrow();
    expect(() => parseCronField("5-1", 0, 59)).toThrow();
    expect(() => parseCronField("*/0", 0, 59)).toThrow();
    expect(() => parseCronField("abc", 0, 59)).toThrow();
    expect(() => parseCronField("", 0, 59)).toThrow();
  });
});

describe("parseCron / validateCronExpr", () => {
  it("requires exactly 5 fields", () => {
    expect(() => parseCron("* * * *")).toThrow(/5 fields/);
    expect(() => parseCron("* * * * * *")).toThrow(/5 fields/);
    expect(validateCronExpr("* * * *")).toMatch(/5 fields/);
  });
  it("accepts a valid expression and normalises dow 7 -> 0", () => {
    const p = parseCron("0 9 * * 7");
    expect(p.daysOfWeek).toEqual([0]);
    expect(validateCronExpr("0 9 * * 1-5")).toBeNull();
  });
  it("tracks whether the day fields are restricted", () => {
    const p = parseCron("0 0 1 * *");
    expect(p.domRestricted).toBe(true);
    expect(p.dowRestricted).toBe(false);
  });
});

describe("nextCronRun", () => {
  it("finds the next matching minute, strictly after `from`", () => {
    // Every day at 09:30. From 09:00 -> same day 09:30.
    const from = new Date(2026, 0, 1, 9, 0, 0); // 2026-01-01 09:00 local
    const next = nextCronRun(parseCron("30 9 * * *"), from)!;
    expect(next.getHours()).toBe(9);
    expect(next.getMinutes()).toBe(30);
    expect(next.getDate()).toBe(1);
  });

  it("rolls to the next day when today's time has passed", () => {
    const from = new Date(2026, 0, 1, 10, 0, 0); // after 09:30
    const next = nextCronRun(parseCron("30 9 * * *"), from)!;
    expect(next.getDate()).toBe(2);
    expect(next.getHours()).toBe(9);
    expect(next.getMinutes()).toBe(30);
  });

  it("is strictly after `from` even when `from` is an exact match", () => {
    const from = new Date(2026, 0, 1, 9, 30, 0);
    const next = nextCronRun(parseCron("30 9 * * *"), from)!;
    expect(next.getDate()).toBe(2); // not the same 09:30
  });

  it("applies the OR rule when both day-of-month and day-of-week are set", () => {
    // "0 0 13 * 5" = midnight on the 13th OR any Friday.
    const parsed = parseCron("0 0 13 * 5");
    // 2026-02-01 is a Sunday; the first Friday is the 6th, before the 13th.
    const next = nextCronRun(parsed, new Date(2026, 1, 1, 0, 0, 0))!;
    expect(next.getMonth()).toBe(1); // February
    expect(next.getDate()).toBe(6); // Friday the 6th wins over the 13th
    expect(next.getDay()).toBe(5);
  });

  it("returns null for an impossible date", () => {
    // February 30th never occurs.
    expect(nextCronRun(parseCron("0 0 30 2 *"), new Date(2026, 0, 1))).toBeNull();
  });
});

describe("nextIntervalRun", () => {
  it("aligns to N-minute boundaries from the epoch and is strictly after `from`", () => {
    const a = nextIntervalRun(5, new Date(Date.UTC(2026, 0, 1, 0, 2, 30)));
    expect(a.getTime()).toBe(Date.UTC(2026, 0, 1, 0, 5, 0));
    // Exactly on a boundary -> the NEXT boundary.
    const b = nextIntervalRun(5, new Date(Date.UTC(2026, 0, 1, 0, 5, 0)));
    expect(b.getTime()).toBe(Date.UTC(2026, 0, 1, 0, 10, 0));
  });
  it("rejects a non-positive interval", () => {
    expect(() => nextIntervalRun(0, new Date())).toThrow();
  });
});

describe("nextRun / nextRuns", () => {
  it("dispatches on schedule kind", () => {
    const cron = nextRun({ kind: "cron", expr: "0 * * * *" }, new Date(2026, 0, 1, 9, 15))!;
    expect(cron.getMinutes()).toBe(0);
    expect(cron.getHours()).toBe(10);
    const every = nextRun({ kind: "every", minutes: 30 }, new Date(Date.UTC(2026, 0, 1, 0, 1)))!;
    expect(every.getTime()).toBe(Date.UTC(2026, 0, 1, 0, 30));
  });

  it("returns the next N runs in order", () => {
    const runs = nextRuns({ kind: "cron", expr: "0 9 * * *" }, new Date(2026, 0, 1, 0, 0), 3);
    expect(runs).toHaveLength(3);
    expect(runs.map((r) => r.getDate())).toEqual([1, 2, 3]);
    expect(runs.every((r) => r.getHours() === 9 && r.getMinutes() === 0)).toBe(true);
  });

  it("describeSchedule renders a short label", () => {
    expect(describeSchedule({ kind: "every", minutes: 10 })).toBe("every 10 min");
    expect(describeSchedule({ kind: "cron", expr: "0 9 * * *" })).toBe("cron: 0 9 * * *");
  });
});
