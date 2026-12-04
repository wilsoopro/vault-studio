/**
 * web/src/lib/inbox-setup.test.ts — the Inbox Set up tab's pure parts: which tab opens, the
 * progress line and the weekday picker. All pure, no DOM.
 */
import { describe, expect, it } from "vitest";
import { defaultInboxTab, progress, STATE_LABEL, toggleDay } from "./inbox-setup";

describe("Inbox set up (pure)", () => {
  it("opens on Set up until you pick a tab", () => {
    expect(defaultInboxTab(null, undefined)).toBe("setup");
    expect(defaultInboxTab(null, { done: 3, total: 5 })).toBe("setup");
    expect(defaultInboxTab(null, { done: 5, total: 5 })).toBe("today");
    expect(defaultInboxTab("today", { done: 1, total: 5 })).toBe("today");
    expect(defaultInboxTab("messages", { done: 1, total: 5 })).toBe("messages");
    expect(defaultInboxTab("setup", { done: 5, total: 5 })).toBe("setup");
    expect(defaultInboxTab("junk", undefined)).toBe("setup");
  });

  it("says how far set up is", () => {
    expect(progress({ done: 3, total: 5 })).toEqual({ text: "3 of 5 steps done.", pct: 60 });
    expect(progress({ done: 5, total: 5 })).toEqual({ text: "All set up.", pct: 100 });
    expect(progress({ done: 9, total: 5 }).pct).toBe(100);
    expect(STATE_LABEL).toEqual({ done: "Done", todo: "To do", blocked: "Needs you", error: "Problem" });
  });

  it("toggles weekdays, sorted, never down to none", () => {
    expect(toggleDay([1, 2, 3, 4, 5], 6)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(toggleDay([1, 2, 3, 4, 5], 3)).toEqual([1, 2, 4, 5]);
    expect(toggleDay([5], 5)).toEqual([5]);
    expect(toggleDay([3, 1], 2)).toEqual([1, 2, 3]);
  });
});
