/**
 * web/src/lib/wave5.test.ts — the pure helpers behind the wave 5 views: the
 * Sessions heat-map scale and labels, the Calendar's day timeline layout and
 * "hh:mm" labels, the meeting-brief markdown guard (no images, ever), and the
 * budget meter. No DOM.
 */
import { describe, it, expect } from "vitest";
import { heatLevel, formatMinutes, timelineBlocks, clockLabel, budgetMeter, stripImages } from "./wave5";

describe("sessions heat map", () => {
  it("maps minutes to 0..4 against the busiest cell; 0 stays 0", () => {
    expect([0, 1, 25, 50, 75, 100].map((m) => heatLevel(m, 100))).toEqual([0, 1, 1, 2, 3, 4]);
    expect(heatLevel(10, 0)).toBe(0);
  });
  it("formats minutes as h and m", () => {
    expect(formatMinutes(0)).toBe("0m");
    expect(formatMinutes(45)).toBe("45m");
    expect(formatMinutes(60)).toBe("1h");
    expect(formatMinutes(645)).toBe("10h 45m");
  });
});

describe("calendar day timeline", () => {
  it("places events on an hour rail and puts overlaps side by side", () => {
    const day = Date.parse("2026-10-05T00:00:00Z");
    const h = (n: number) => day + n * 3_600_000;
    const blocks = timelineBlocks(
      [
        { id: "a", start: h(9), end: h(10) },
        { id: "b", start: h(9.5), end: h(11) },
        { id: "c", start: h(14), end: h(14.25) },
      ],
      { from: h(8), to: h(18) },
    );
    expect(blocks.map((b) => [b.id, b.topPct, b.heightPct, b.lane, b.lanes])).toEqual([
      ["a", 10, 10, 0, 2],
      ["b", 15, 15, 1, 2],
      ["c", 60, 2.5, 0, 1],
    ]);
  });
  it("clips an event that runs past the rail", () => {
    const day = Date.parse("2026-10-05T00:00:00Z");
    const [b] = timelineBlocks([{ id: "x", start: day + 7 * 3_600_000, end: day + 9 * 3_600_000 }], { from: day + 8 * 3_600_000, to: day + 18 * 3_600_000 });
    expect([b!.topPct, b!.heightPct]).toEqual([0, 10]);
  });
  it("labels a time in the chosen zone", () => {
    expect(clockLabel(Date.parse("2026-10-05T09:30:00Z"), "UTC")).toBe("09:30");
    expect(clockLabel(Date.parse("2026-10-05T09:30:00Z"), "Pacific/Port_Moresby")).toBe("19:30");
  });
});

describe("meeting brief markdown", () => {
  it("never keeps an image (inline, reference or HTML)", () => {
    const md = "a ![x](https://t.example/p.png) b ![y][ref] c <img src=x> d\n\n[ref]: https://t.example/q.png";
    const out = stripImages(md);
    expect(out).not.toMatch(/!\[/);
    expect(out).not.toMatch(/<img/i);
    expect(out).toContain("[image: x]");
  });
  it("review m5: also with alt text of any length or nested brackets", () => {
    for (const md of [`![${"a".repeat(5000)}](https://t.example/p.png)`, "![a [b] c](https://t.example/p.png)", "![x]\n(https://t.example/p.png)", "!".repeat(3) + "[[x]](y)"]) {
      expect(stripImages(md), md.slice(0, 40)).not.toMatch(/!\[/);
    }
  });
});

describe("budget meter", () => {
  it("states the share and tone", () => {
    expect(budgetMeter({ mode: "off", state: "off", spentUsd: 0, monthlyUsd: 0, warnAtPct: 80, month: "2026-10", pct: 0, allowUnpriced: false, unpricedTurns: 0 })).toMatchObject({ tone: "idle", label: "No budget set" });
    expect(budgetMeter({ mode: "block", state: "warn", spentUsd: 8.5, monthlyUsd: 10, warnAtPct: 80, month: "2026-10", pct: 85, allowUnpriced: false, unpricedTurns: 0 })).toMatchObject({ tone: "warn", widthPct: 85, label: "$8.50 of $10.00 (85%)" });
    expect(budgetMeter({ mode: "block", state: "over", spentUsd: 12, monthlyUsd: 10, warnAtPct: 80, month: "2026-10", pct: 120, allowUnpriced: false, unpricedTurns: 0 })).toMatchObject({ tone: "error", widthPct: 100 });
    expect(budgetMeter({ mode: "block", state: "unknown", spentUsd: 0, monthlyUsd: 10, warnAtPct: 80, month: "2026-10", pct: 0, allowUnpriced: false, unpricedTurns: 0 })).toMatchObject({ tone: "error" });
  });
});
