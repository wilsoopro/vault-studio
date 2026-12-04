/**
 * web/src/lib/budget-chip.test.ts — the composer's month-spend chip (overhaul W1-A).
 *
 * Pins: hidden when the budget is off; the label and tone per state; and the
 * shared loader makes at most one request per minute, deferring (never
 * dropping) a refresh asked for inside the window.
 */
import { describe, it, expect } from "vitest";
import type { BudgetStatus } from "@shared/types";
import { budgetChipLabel, createThrottledLoader } from "./budget-chip";

const st = (over: Partial<BudgetStatus>): BudgetStatus => ({
  mode: "block",
  state: "ok",
  month: "2026-10",
  spentUsd: 12.345,
  monthlyUsd: 100,
  warnAtPct: 80,
  pct: 12.3,
  allowUnpriced: true,
  unpricedTurns: 0,
  ...over,
});

describe("budgetChipLabel", () => {
  it("is hidden when the budget is off or not loaded", () => {
    expect(budgetChipLabel(undefined)).toBeUndefined();
    expect(budgetChipLabel(st({ mode: "off", state: "off" }))).toBeUndefined();
  });

  it("shows this month's spend over the budget, toned by state", () => {
    expect(budgetChipLabel(st({}))).toMatchObject({ text: "This month $12.35 / $100.00", tone: "ok" });
    expect(budgetChipLabel(st({ state: "warn", mode: "warn" }))?.tone).toBe("warn");
    expect(budgetChipLabel(st({ state: "over" }))?.tone).toBe("error");
    expect(budgetChipLabel(st({ state: "unknown" }))).toMatchObject({ text: "This month ? / $100.00", tone: "error" });
    expect(budgetChipLabel(st({ unpricedTurns: 3 }))?.title).toMatch(/3 call\(s\)/);
  });
});

describe("createThrottledLoader", () => {
  it("fetches at most once per interval and defers a refresh asked for inside it", async () => {
    let t = 0;
    let calls = 0;
    const timers: { fn: () => void; at: number }[] = [];
    const loader = createThrottledLoader({
      fetch: async () => ++calls,
      minIntervalMs: 60_000,
      now: () => t,
      setTimer: (fn, ms) => timers.push({ fn, at: t + ms }),
    });
    const seen: number[] = [];
    loader.subscribe((v) => seen.push(v));
    loader.refresh();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(1);
    t = 10_000;
    loader.refresh();
    loader.refresh(); // coalesced into the one deferred refresh
    expect(calls).toBe(1);
    expect(timers).toHaveLength(1);
    expect(timers[0]!.at).toBe(60_000);
    t = 60_000;
    timers[0]!.fn();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(2);
    expect(seen).toEqual([1, 2]);
    // A late subscriber gets the cached value at once.
    const late: number[] = [];
    loader.subscribe((v) => late.push(v));
    expect(late).toEqual([2]);
  });

  it("a refresh asked for while a read is running is not dropped", async () => {
    let t = 0;
    let calls = 0;
    const timers: { fn: () => void; at: number }[] = [];
    const loader = createThrottledLoader({ fetch: async () => ++calls, minIntervalMs: 60_000, now: () => t, setTimer: (fn, ms) => timers.push({ fn, at: t + ms }) });
    loader.refresh();
    loader.refresh(); // the first read is still in flight
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(1);
    expect(timers).toHaveLength(1); // deferred to the end of the minute
    t = 60_000;
    timers[0]!.fn();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(2);
  });

  it("keeps the last good value when a read fails", async () => {
    let fail = false;
    let t = 0;
    const loader = createThrottledLoader({
      fetch: async () => {
        if (fail) throw new Error("offline");
        return "ok";
      },
      minIntervalMs: 1,
      now: () => t,
    });
    loader.refresh();
    await new Promise((r) => setTimeout(r, 0));
    fail = true;
    t = 10;
    loader.refresh();
    await new Promise((r) => setTimeout(r, 0));
    expect(loader.current()).toBe("ok");
  });
});
