/**
 * web/src/components/SafetyLevel.tsx — the Settings safety level (the default
 * approval mode), as stateless views so the tests render them in node.
 *
 * Basics shows three plain choices and no raw mode id. YOLO is not one of
 * them: it is a separate tick under Advanced. A config that already has YOLO
 * on still shows what is in force, and how to change it.
 */
import { useId } from "react";

export interface SafetyChoice {
  mode: "ask" | "trust-reads" | "trust";
  label: string;
  /** One help line, 12 words at most. */
  help: string;
}

/** The three choices, safest first. */
export const SAFETY_CHOICES: readonly SafetyChoice[] = [
  { mode: "ask", label: "Ask me", help: "Studio asks before every action." },
  { mode: "trust-reads", label: "Ask before changes", help: "Reading is free. Studio asks before it changes anything." },
  { mode: "trust", label: "Don't ask", help: "Studio asks only before it runs a shell command." },
];

export const YOLO_MODE = "yolo";
export const YOLO_ON_HELP = "YOLO is on: Studio never asks. Switch it off under Advanced.";
export const YOLO_HELP = "Studio never asks, not even before shell commands. Risky.";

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
      <label htmlFor={id} style={{ fontSize: 12, color: "var(--text-dim)" }}>How often Studio asks before an agent acts</label>
      <select id={id} className="vs-select" data-testid="approval-default" value={value} onChange={(e) => onChange(e.target.value)}>
        {SAFETY_CHOICES.map((c) => (
          <option key={c.mode} value={c.mode}>{c.label}</option>
        ))}
        {/* Only while YOLO is in force (set under Advanced): the dropdown never offers it. */}
        {value === YOLO_MODE && <option value={YOLO_MODE} disabled>YOLO (set under Advanced)</option>}
      </select>
      <div data-testid="approval-help" style={{ marginTop: 4, fontSize: 12, color: value === YOLO_MODE ? "var(--danger)" : "var(--text-dim)" }}>{safetyHelp(value)}</div>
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
        YOLO: never ask
      </label>
      <div style={{ marginTop: 2, fontSize: 12, color: on ? "var(--danger)" : "var(--text-dim)" }}>{YOLO_HELP}</div>
    </div>
  );
}
