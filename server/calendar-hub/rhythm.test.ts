/**
 * server/calendar-hub/rhythm.test.ts — Site rhythm patterns (D17): weekly
 * (every N weeks with an anchor), a 4-on/4-off cycle, overnight shifts,
 * wall-clock times across a DST change, and stable ids. Synthetic data.
 */
import { describe, it, expect } from "vitest";
import { HubRhythmPatternSchema, type HubRhythmPattern } from "../../shared/types.js";
import { describePattern, expandRhythm, runsOn } from "./rhythm.js";

const pat = (p: unknown): HubRhythmPattern => HubRhythmPatternSchema.parse(p);
const at = (iso: string): number => Date.parse(iso);
function expand(patterns: HubRhythmPattern[], from: string, to: string, tz = "UTC", layer: "site" | "work" = "site") {
  return expandRhythm(patterns, { sourceId: "rhythm-1", layer, from: at(from), to: at(to), tz });
}
const iso = (ms: number): string => new Date(ms).toISOString().slice(0, 16);

describe("expandRhythm: weekly", () => {
  const standup = pat({ id: "standup", title: "Stand-up", kind: "meeting", start: "09:00", end: "09:15", repeat: { type: "weekly", days: [1, 3, 5] } });

  it("runs on the chosen ISO weekdays at the local wall time", () => {
    const { events, warnings } = expand([standup], "2027-03-01T00:00:00Z", "2027-03-08T00:00:00Z", "Europe/London");
    expect(warnings).toEqual([]);
    expect(events.map((e) => [iso(e.start), iso(e.end)])).toEqual([
      ["2027-03-01T09:00", "2027-03-01T09:15"],
      ["2027-03-03T09:00", "2027-03-03T09:15"],
      ["2027-03-05T09:00", "2027-03-05T09:15"],
    ]);
    expect(events[0]).toMatchObject({ title: "Stand-up", kind: "site", layer: "site", allDay: false, attendees: 0, sourceId: "rhythm-1" });
    expect(events[0]!.body).toBe("Site rhythm · Meeting · Mon, Wed, Fri · 09:00–09:15");
  });

  it("keeps the wall time across the spring DST change (Europe/London, 28 March 2027)", () => {
    const { events } = expand([standup], "2027-03-26T00:00:00Z", "2027-03-30T00:00:00Z", "Europe/London");
    expect(events.map((e) => iso(e.start))).toEqual(["2027-03-26T09:00", "2027-03-29T08:00"]);
  });

  it("every 2 weeks follows the anchor's week, before and after it", () => {
    const review = pat({ id: "review", title: "Fortnightly review", kind: "review", start: "14:00", end: "15:00", repeat: { type: "weekly", days: [1], everyWeeks: 2, anchor: "2027-03-03" } });
    const { events } = expand([review], "2027-02-15T00:00:00Z", "2027-03-22T00:00:00Z");
    expect(events.map((e) => iso(e.start).slice(0, 10))).toEqual(["2027-02-15", "2027-03-01", "2027-03-15"]);
    expect(runsOn(review, "2027-03-08")).toBe(false);
    expect(describePattern(review)).toContain("Mon, every 2 weeks");
  });

  it("every N weeks without an anchor shows every week, with a warning", () => {
    const p = pat({ id: "loose", title: "Loose", kind: "other", start: "10:00", end: "11:00", repeat: { type: "weekly", days: [2], everyWeeks: 3 } });
    const { events, warnings } = expand([p], "2027-03-01T00:00:00Z", "2027-03-15T00:00:00Z");
    expect(events).toHaveLength(2);
    expect(warnings[0]).toMatch(/every 3 weeks but has no anchor/);
  });
});

describe("expandRhythm: cycle and overnight", () => {
  it("a 4-on/4-off cycle runs from its anchor both ways", () => {
    const days = pat({ id: "days", title: "Day shift", kind: "shift", start: "06:00", end: "18:00", repeat: { type: "cycle", on: 4, off: 4, anchor: "2027-03-01" } });
    const { events } = expand([days], "2027-02-21T00:00:00Z", "2027-03-18T00:00:00Z", "America/New_York", "work");
    expect(events.map((e) => iso(e.start).slice(0, 10))).toEqual([
      "2027-02-21", "2027-02-22", "2027-02-23", "2027-02-24",
      "2027-03-01", "2027-03-02", "2027-03-03", "2027-03-04",
      "2027-03-09", "2027-03-10", "2027-03-11", "2027-03-12",
      "2027-03-17",
    ]);
    // 06:00 Eastern: EST before 14 March, EDT after.
    expect(iso(events[0]!.start)).toBe("2027-02-21T11:00");
    expect(iso(events.at(-1)!.start)).toBe("2027-03-17T10:00");
    expect(events.every((e) => e.kind === "event" && e.layer === "work" && e.end - e.start === 12 * 3_600_000)).toBe(true);
    expect(describePattern(days)).toBe("Site rhythm · Shift · 4 on, 4 off · 06:00–18:00");
  });

  it("an end at or before the start runs overnight, and the shift from the evening before shows", () => {
    const nights = pat({ id: "nights", title: "Night shift", kind: "shift", start: "18:00", end: "06:00", repeat: { type: "weekly", days: [1, 2, 3, 4, 5, 6, 7] } });
    const { events } = expand([nights], "2027-03-02T00:00:00Z", "2027-03-03T00:00:00Z");
    expect(events.map((e) => [iso(e.start), iso(e.end)])).toEqual([
      ["2027-03-01T18:00", "2027-03-02T06:00"],
      ["2027-03-02T18:00", "2027-03-03T06:00"],
    ]);
    expect(events[0]!.body).toContain("(overnight)");
    const day = pat({ id: "full", title: "Peak day", kind: "peak", start: "07:00", end: "07:00", repeat: { type: "cycle", on: 1, off: 6, anchor: "2027-03-01" } });
    const full = expand([day], "2027-03-01T00:00:00Z", "2027-03-02T00:00:00Z").events;
    expect(full.map((e) => [iso(e.start), iso(e.end)])).toEqual([["2027-03-01T07:00", "2027-03-02T07:00"]]);
  });

  it("ids are stable and distinct per pattern and day", () => {
    const a = pat({ id: "a", title: "A", kind: "shift", start: "06:00", end: "14:00", repeat: { type: "weekly", days: [1] } });
    const b = pat({ id: "b", title: "B", kind: "shift", start: "06:00", end: "14:00", repeat: { type: "weekly", days: [1] } });
    const one = expand([a, b], "2027-03-01T00:00:00Z", "2027-03-15T00:00:00Z").events;
    const two = expand([a, b], "2027-03-01T00:00:00Z", "2027-03-15T00:00:00Z").events;
    expect(one.map((e) => e.id)).toEqual(two.map((e) => e.id));
    expect(new Set(one.map((e) => e.id)).size).toBe(4);
    expect(one.every((e) => /^[a-f0-9]{16}$/.test(e.id))).toBe(true);
  });
});
