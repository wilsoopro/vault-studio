/**
 * web/src/components/SafetyLevel.tsx — the Settings safety level (the default
 * approval mode), as stateless views so the tests render them in node.
 *
 * Basics shows three plain choices and no raw mode id. YOLO is not one of
 * them: it is a separate tick under Advanced. A config that already has YOLO
 * on still shows what is in force, and how to change it.
 */
import { useId } from "react";
import type { ApprovalMode } from "@shared/types";
import { APPROVAL_MODES, NO_LIMITS_WORDS, PLAIN_MODES, SAFETY_WORDS, TIMED_MODE, TIMED_MODE_SHORT, UNTIMED_MODE_LABEL, type PlainMode } from "../lib/approval-modes";

export interface SafetyChoice {
  mode: PlainMode;
  label: string;
  /** One help line, 12 words at most. */
  help: string;
}

/** The three choices, safest first. Their words come from the one source (lib/approval-modes.ts). */
export const SAFETY_CHOICES: readonly SafetyChoice[] = PLAIN_MODES.map((mode) => ({ mode, ...SAFETY_WORDS[mode] }));

export const YOLO_MODE = TIMED_MODE;
// A send still asks in this mode (engine step 2b), so this does not say "never asks".
export const YOLO_ON_HELP = `${TIMED_MODE_SHORT} is on: asks only before sends. Switch off under Advanced.`;
export const YOLO_HELP = SAFETY_WORDS[TIMED_MODE].help;
// The tick's own words. Not "never ask": a send still asks (engine step 2b) and the denylist still blocks.
// The agent editor's option reads the same (UNTIMED_MODE_LABEL), from the same constant.
export const YOLO_TICK_LABEL = NO_LIMITS_WORDS;

/** The help line under the choice in force. */
export function safetyHelp(value: string): string {
  if (value === YOLO_MODE) return YOLO_ON_HELP;
  return SAFETY_CHOICES.find((c) => c.mode === value)?.help ?? SAFETY_CHOICES[0]!.help;
}

/** Basics: one dropdown with the three choices and one help line. */
export function SafetyLevelView({ value, onChange }: { value: string; onChange: (mode: string) => void }) {
  const id = useId();
  return (
    <>
      <label htmlFor={id} style={{ fontSize: 12, color: "var(--text-dim)" }}>How often should Studio ask before it acts?</label>
      <select id={id} className="vs-select" data-testid="approval-default" value={value} onChange={(e) => onChange(e.target.value)}>
        {SAFETY_CHOICES.map((c) => (
          <option key={c.mode} value={c.mode}>{c.label}</option>
        ))}
        {/* Only while YOLO is in force (set under Advanced): the dropdown never offers it. */}
        {value === YOLO_MODE && <option value={YOLO_MODE} disabled>{TIMED_MODE_SHORT} (set under Advanced)</option>}
      </select>
      <div data-testid="approval-help" style={{ marginTop: 4, fontSize: 12, color: value === YOLO_MODE ? "var(--danger)" : "var(--text-dim)" }}>{safetyHelp(value)}</div>
    </>
  );
}

/** The agent editor's option words. An agent's fourth mode has no timer, so it is not called "timed". */
export function agentSafetyLabel(mode: ApprovalMode): string {
  return mode === TIMED_MODE ? UNTIMED_MODE_LABEL : SAFETY_WORDS[mode].label;
}

/**
 * The agent editor: all four modes, and the chosen one's help line as visible
 * text under the select (an <option title> is not shown on phones or by most
 * browsers, so the warning must not live there).
 */
export function AgentSafetyView({ value, onChange }: { value: ApprovalMode; onChange: (mode: ApprovalMode) => void }) {
  const id = useId();
  return (
    <>
      <label htmlFor={id} style={{ fontSize: 12, color: "var(--text-dim)", marginTop: 8, display: "block" }}>How often should Studio ask before this agent acts?</label>
      <select id={id} className="vs-select" data-testid="agent-approval" value={value} aria-describedby={`${id}-help`} onChange={(e) => onChange(e.target.value as ApprovalMode)}>
        {/* Plain words only: the raw mode id is not shown. */}
        {APPROVAL_MODES.map((m) => (
          <option key={m} value={m}>{agentSafetyLabel(m)}</option>
        ))}
      </select>
      <div id={`${id}-help`} data-testid="agent-approval-help" style={{ marginTop: 4, fontSize: 12, color: value === TIMED_MODE ? "var(--danger)" : "var(--text-dim)" }}>{SAFETY_WORDS[value].help}</div>
    </>
  );
}

/** Advanced: the YOLO tick. Unticking it goes back to the safest choice. */
export function SafetyYoloView({ value, onChange }: { value: string; onChange: (mode: string) => void }) {
  const id = useId();
  const on = value === YOLO_MODE;
  return (
    <div data-testid="safety-yolo" style={{ marginBottom: 14 }}>
      <label htmlFor={id} style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
        <input id={id} type="checkbox" data-testid="approval-yolo" checked={on} onChange={(e) => onChange(e.target.checked ? YOLO_MODE : SAFETY_CHOICES[0]!.mode)} />
        {YOLO_TICK_LABEL}
      </label>
      <div style={{ marginTop: 2, fontSize: 12, color: on ? "var(--danger)" : "var(--text-dim)" }}>{YOLO_HELP}</div>
    </div>
  );
}
