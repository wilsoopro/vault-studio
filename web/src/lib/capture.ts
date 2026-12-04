/**
 * web/src/lib/capture.ts — pure helpers for the CI Engine and Userscripts
 * views (wave 3). No DOM, no fetch.
 */
import type { CaptureCandidateKind } from "@shared/types";

const KIND_LABELS: Record<CaptureCandidateKind, string> = {
  sequence: "Repeated steps",
  hotspot: "Hotspot",
  dwell: "Slow page",
  loop: "Tool switching",
};

export function kindLabel(k: CaptureCandidateKind): string {
  return KIND_LABELS[k];
}

/** "16 min", "1 h 35 min", "<1 min". */
export function formatMinutes(m: number): string {
  if (m <= 0) return "0 min";
  if (m < 1) return "<1 min";
  const total = Math.round(m);
  if (total < 60) return `${total} min`;
  const h = Math.floor(total / 60);
  const rest = total % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

/** A step token "site route action [control]" split for display. */
export function splitStep(step: string): { tool: string; route: string; action: string; control: string | null } {
  const [tool = "", route = "", action = "", control] = step.split(" ");
  return { tool, route, action, control: control ?? null };
}

/** A short chip label for an @match pattern. */
export function matchLabel(m: string): string {
  if (/^\*:\/\/\*\/\*$/.test(m)) return "every site";
  const x = /^[a-z*]+:\/\/([^/]*)(\/.*)?$/.exec(m);
  if (!x) return m;
  const path = (x[2] ?? "").replace(/\/?\*$/, "");
  return `${x[1]}${path}`;
}
