/**
 * server/calendar-hub/rules.test.ts — D9 rule matching and the save checks:
 * whole-phrase keywords, organiser substring, layer, kind, attendee bounds,
 * AND across conditions and OR inside lists, importance max, leads union,
 * first draft wins, cancelled events get no reminders, and rulesProblem.
 */
import { describe, it, expect } from "vitest";
import { HubRuleSchema, type HubRule } from "../../shared/types.js";
import { applyRules, ruleMatches, rulesProblem, type RuleEvent } from "./rules.js";

function rule(over: Partial<HubRule> & { when: HubRule["when"] }): HubRule {
  return HubRuleSchema.parse({ id: over.id ?? "r", name: over.name ?? "Rule", ...over });
}
function ev(over: Partial<RuleEvent> = {}): RuleEvent {
  return { title: "Weekly Review: site KPIs", organizer: "Sam Example", layer: "work", kind: "event", attendees: 4, ...over };
}

describe("ruleMatches", () => {
  it("matches keywords as whole phrases, case-insensitively", () => {
    const r = rule({ when: { keywords: ["weekly review"] } });
    expect(ruleMatches(r, ev())).toBe(true);
    expect(ruleMatches(r, ev({ title: "WEEKLY   REVIEW" }))).toBe(true);
    expect(ruleMatches(r, ev({ title: "Biweekly reviewers" }))).toBe(false);
    expect(ruleMatches(rule({ when: { keywords: ["review"] } }), ev({ title: "Peer reviewer sync" }))).toBe(false);
    // Regex characters in a keyword are literal.
    expect(ruleMatches(rule({ when: { keywords: ["Q3 (ops)"] } }), ev({ title: "Plan: Q3 (ops) recap" }))).toBe(true);
    expect(ruleMatches(rule({ when: { keywords: ["a.b"] } }), ev({ title: "axb" }))).toBe(false);
  });

  it("ORs inside a list and ANDs across conditions", () => {
    const either = rule({ when: { keywords: ["handover", "weekly review"] } });
    expect(ruleMatches(either, ev())).toBe(true);
    expect(ruleMatches(either, ev({ title: "Night handover" }))).toBe(true);
    const both = rule({ when: { keywords: ["weekly review"], layers: ["personal"] } });
    expect(ruleMatches(both, ev())).toBe(false);
    expect(ruleMatches(both, ev({ layer: "personal" }))).toBe(true);
  });

  it("matches the organiser as a case-insensitive substring of the display name", () => {
    expect(ruleMatches(rule({ when: { organizer: ["example"] } }), ev())).toBe(true);
    expect(ruleMatches(rule({ when: { organizer: ["Lee"] } }), ev())).toBe(false);
    expect(ruleMatches(rule({ when: { organizer: ["sam"] } }), ev({ organizer: "" }))).toBe(false);
  });

  it("matches layers, kinds and attendee bounds", () => {
    expect(ruleMatches(rule({ when: { layers: ["work", "site"] } }), ev({ layer: "site" }))).toBe(true);
    expect(ruleMatches(rule({ when: { kinds: ["birthday"] } }), ev({ kind: "birthday" }))).toBe(true);
    expect(ruleMatches(rule({ when: { kinds: ["birthday"] } }), ev({ kind: "anniversary" }))).toBe(false);
    const big = rule({ when: { minAttendees: 8 } });
    expect(ruleMatches(big, ev({ attendees: 7 }))).toBe(false);
    expect(ruleMatches(big, ev({ attendees: 8 }))).toBe(true);
    const small = rule({ when: { minAttendees: 2, maxAttendees: 3 } });
    expect(ruleMatches(small, ev({ attendees: 1 }))).toBe(false);
    expect(ruleMatches(small, ev({ attendees: 3 }))).toBe(true);
    expect(ruleMatches(small, ev({ attendees: 4 }))).toBe(false);
  });

  it("never matches a turned-off rule", () => {
    expect(ruleMatches(rule({ enabled: false, when: { layers: ["work"] } }), ev())).toBe(false);
  });
});

describe("applyRules", () => {
  const rules = [
    rule({ id: "low", when: { layers: ["work"] }, importance: "low", reminders: ["30m"] }),
    rule({ id: "high", when: { keywords: ["weekly review"] }, importance: "high", reminders: ["1d 15:00", "30m"], draft: "weekly-review" }),
    rule({ id: "big", when: { minAttendees: 2 }, reminders: ["15m"], draft: "meeting-prep" }),
    rule({ id: "nope", when: { kinds: ["birthday"] }, importance: "high", reminders: ["7d"], draft: "birthday-note" }),
  ];

  it("takes the highest importance, the union of leads and the first draft", () => {
    const out = applyRules(ev(), rules);
    expect(out.matched).toEqual(["low", "high", "big"]);
    expect(out.importance).toBe("high");
    expect(out.leads).toEqual(["30m", "1d 15:00", "15m"]);
    expect(out.draft).toBe("weekly-review");
  });

  it("defaults to normal with no reminders when nothing matches; a lone low rule gives low", () => {
    expect(applyRules(ev({ layer: "personal", attendees: 0, title: "Gym" }), rules)).toEqual({ importance: "normal", leads: [], matched: [] });
    expect(applyRules(ev({ title: "Gym", attendees: 0 }), rules).importance).toBe("low");
  });

  it("gives a cancelled event no reminders", () => {
    const out = applyRules(ev({ canceled: true }), rules);
    expect(out.importance).toBe("high");
    expect(out.leads).toEqual([]);
  });
});

describe("rulesProblem", () => {
  it("refuses a rule with no condition, bad leads, too many leads or rules, and min above max", () => {
    expect(rulesProblem([{ name: "Empty", when: {}, reminders: [] }])).toMatch(/at least one condition/);
    expect(rulesProblem([{ name: "Bad", when: { layers: ["work"] }, reminders: ["3x"] }])).toMatch(/not a reminder lead/);
    expect(rulesProblem([{ name: "Clock", when: { layers: ["work"] }, reminders: ["2h 09:00"] }])).toMatch(/only with days/);
    expect(rulesProblem([{ name: "Many", when: { layers: ["work"] }, reminders: ["1m", "2m", "3m", "4m", "5m", "6m"] }])).toMatch(/at most 5/);
    expect(rulesProblem(Array.from({ length: 51 }, () => ({ name: "x", when: { layers: ["work" as const] } })))).toMatch(/at most 50/);
    expect(rulesProblem([{ name: "Bounds", when: { minAttendees: 5, maxAttendees: 2 } }])).toMatch(/above the maximum/);
  });

  it("accepts a valid list (and the schema agrees)", () => {
    const ok = [{ name: "Reviews", when: { keywords: ["weekly review"] }, reminders: ["1d 09:00", "30m", "0m"] }];
    expect(rulesProblem(ok)).toBeUndefined();
    expect(HubRuleSchema.safeParse({ id: "reviews", ...ok[0] }).success).toBe(true);
    expect(HubRuleSchema.safeParse({ id: "empty", name: "Empty", when: {} }).success).toBe(false);
  });
});
