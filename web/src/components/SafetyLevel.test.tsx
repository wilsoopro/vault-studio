/**
 * web/src/components/SafetyLevel.test.tsx — the Settings safety level: three
 * plain choices in Basics, no raw mode ids, YOLO only as the Advanced tick.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SAFETY_CHOICES, SafetyLevelView, SafetyYoloView, YOLO_HELP, YOLO_ON_HELP, safetyHelp } from "./SafetyLevel";

const words = (s: string): number => s.split(/\s+/).filter(Boolean).length;
const level = (value: string) => renderToStaticMarkup(<SafetyLevelView value={value} onChange={() => {}} />);

describe("SafetyLevelView (Basics)", () => {
  it("offers exactly three choices by plain name, mapped to the three modes", () => {
    expect(SAFETY_CHOICES.map((c) => [c.label, c.mode])).toEqual([
      ["Ask me", "ask"],
      ["Ask before changes", "trust-reads"],
      ["Don't ask", "trust"],
    ]);
    const html = level("ask");
    expect(html.match(/<option/g)).toHaveLength(3);
    expect(html).toContain('<option value="ask" selected="">Ask me</option>');
    expect(html).toContain('<option value="trust-reads">Ask before changes</option>');
    expect(html).toContain('<option value="trust">Don&#x27;t ask</option>');
  });

  it("shows no raw mode id and never offers YOLO", () => {
    const html = level("trust-reads");
    for (const raw of ["(ask)", "(trust-reads)", "(trust)", "(yolo)"]) expect(html).not.toContain(raw);
    expect(html.toLowerCase()).not.toContain("yolo");
  });

  it("each choice has one help line of 12 words or fewer, shown for the choice in force", () => {
    for (const c of SAFETY_CHOICES) {
      expect(words(c.help)).toBeLessThanOrEqual(12);
      expect(level(c.mode)).toContain(c.help);
    }
    expect(words(YOLO_ON_HELP)).toBeLessThanOrEqual(12);
    expect(words(YOLO_HELP)).toBeLessThanOrEqual(12);
    expect(safetyHelp("something-else")).toBe(SAFETY_CHOICES[0]!.help);
  });

  it("a config that already has YOLO on says so in red and points to Advanced; it cannot be picked here", () => {
    const html = level("yolo");
    expect(html).toContain('<option value="yolo" disabled="" selected="">No limits (set under Advanced)</option>');
    expect(html).toMatch(/data-testid="approval-help" style="[^"]*color:var\(--danger\)[^"]*">No limits is on/);
  });
});

describe("SafetyYoloView (Advanced)", () => {
  const yolo = (value: string) => renderToStaticMarkup(<SafetyYoloView value={value} onChange={() => {}} />);

  it("is a tick that is off for the three choices and on for YOLO", () => {
    for (const c of SAFETY_CHOICES) expect(yolo(c.mode)).not.toContain('checked=""');
    expect(yolo("yolo")).toContain('checked=""');
    expect(yolo("ask")).toContain("No limits: never ask");
    expect(yolo("ask")).not.toContain("YOLO");
    expect(yolo("ask")).toContain(YOLO_HELP);
  });

  it("its help line turns red only while YOLO is on", () => {
    expect(yolo("yolo")).toContain("color:var(--danger)");
    expect(yolo("trust")).not.toContain("color:var(--danger)");
  });
});
