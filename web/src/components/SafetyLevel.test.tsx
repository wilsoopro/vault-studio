/**
 * web/src/components/SafetyLevel.test.tsx — the Settings safety level: three
 * plain choices in Basics, no raw mode ids, YOLO only as the Advanced tick.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ApprovalMode } from "@shared/types";
import { APPROVAL_MODES, SAFETY_WORDS } from "../lib/approval-modes";
import { AgentSafetyView, SAFETY_CHOICES, SafetyLevelView, SafetyYoloView, YOLO_HELP, YOLO_ON_HELP, agentSafetyLabel, safetyHelp } from "./SafetyLevel";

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

describe("AgentSafetyView (agent editor)", () => {
  const agent = (value: ApprovalMode) => renderToStaticMarkup(<AgentSafetyView value={value} onChange={() => {}} />);

  it("pins the four option words: the never-ask option keeps its warning and is not called timed", () => {
    expect(APPROVAL_MODES.map(agentSafetyLabel)).toEqual(["Ask me", "Ask before changes", "Don't ask", "No limits: stop asking, except before a send (risky)"]);
    const html = agent("ask");
    expect(html.match(/<option/g)).toHaveLength(4);
    expect(html).toContain('<option value="yolo">No limits: stop asking, except before a send (risky)</option>');
    expect(html).not.toMatch(/timed|\(yolo\)|YOLO/);
    expect(html).toContain("How often should Studio ask before this agent acts?");
  });

  it.each([...APPROVAL_MODES])("shows the help line of %s as visible text, not an option title", (mode) => {
    const html = agent(mode);
    expect(html).toContain(`>${SAFETY_WORDS[mode].help.replace(/'/g, "&#x27;")}</div>`);
    expect(html).not.toContain("title=");
  });

  it("the never-ask help line is red; the others are not", () => {
    expect(agent("yolo")).toMatch(/data-testid="agent-approval-help" style="[^"]*color:var\(--danger\)/);
    expect(agent("trust")).not.toContain("var(--danger)");
  });
});

describe("SafetyYoloView (Advanced)", () => {
  const yolo = (value: string) => renderToStaticMarkup(<SafetyYoloView value={value} onChange={() => {}} />);

  it("is a tick that is off for the three choices and on for YOLO", () => {
    for (const c of SAFETY_CHOICES) expect(yolo(c.mode)).not.toContain('checked=""');
    expect(yolo("yolo")).toContain('checked=""');
    // A send still asks in this mode (engine step 2b), so the tick does not say "never ask".
    expect(yolo("ask")).toContain("No limits: stop asking, except before a send");
    expect(yolo("ask")).not.toContain("never ask");
    expect(yolo("ask")).not.toContain("YOLO");
    expect(yolo("ask")).toContain(YOLO_HELP);
  });

  it("its help line turns red only while YOLO is on", () => {
    expect(yolo("yolo")).toContain("color:var(--danger)");
    expect(yolo("trust")).not.toContain("color:var(--danger)");
  });
});
