/**
 * web/src/lib/desktop-apps.ts — the Desktop apps view's pure parts (no React, no DOM), unit-tested
 * in node: the pane's place as the dock helper needs it, the page-title marker, and the status text.
 */
import { dockTitleMarker, type DockEndReason, type DockGeometry, type DockSessionView } from "@shared/desktop-apps";

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

const round2 = (v: number): number => Math.round(v * 100) / 100;

/**
 * Where the pane is, for the helper: its box in CSS pixels relative to the viewport, the viewport
 * size and devicePixelRatio. Undefined while the pane has no size (not laid out, or hidden).
 */
export function paneGeometry(session: string, pane: Box, viewport: { width: number; height: number }, dpr: number): DockGeometry | undefined {
  if (!(pane.width >= 1 && pane.height >= 1 && viewport.width >= 1 && viewport.height >= 1)) return undefined;
  const scale = Number.isFinite(dpr) && dpr > 0 ? Math.min(8, Math.max(0.25, round2(dpr))) : 1;
  return { session, x: round2(pane.left), y: round2(pane.top), w: round2(pane.width), h: round2(pane.height), vw: round2(viewport.width), vh: round2(viewport.height), dpr: scale };
}

/**
 * Studio's dialogs: the command palette, JARVIS, Settings, Automations, Lessons, Usage, the folder
 * picker, confirm steps and the setup wizard all use one of these. The docked app sits above the
 * Studio window, so one of them open over the pane would be hidden behind it.
 */
export const DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]';

/** True when two boxes overlap by more than half a pixel each way. */
export function boxesOverlap(a: Box, b: Box): boolean {
  if (!(a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0)) return false;
  return a.left < b.left + b.width - 0.5 && b.left < a.left + a.width - 0.5 && a.top < b.top + b.height - 0.5 && b.top < a.top + a.height - 0.5;
}

/** True when a Studio dialog is open over the pane: the docked app is then minimised until it closes. */
export function dialogCoversPane(pane: Box, dialogs: readonly Box[]): boolean {
  return dialogs.some((d) => boxesOverlap(pane, d));
}

/** True when the helper needs the new place: anything moved by half a CSS pixel or more, or the scale changed. */
export function geometryChanged(before: DockGeometry | undefined, now: DockGeometry): boolean {
  if (!before) return true;
  if (before.session !== now.session || before.dpr !== now.dpr) return true;
  return (["x", "y", "w", "h", "vw", "vh"] as const).some((k) => Math.abs(before[k] - now[k]) >= 0.5);
}

const MARKER_RE = /\s*\[vs-dock:[0-9a-f]+\]/g;

/** The page title without any dock marker. */
export function stripDockMarker(title: string): string {
  return title.replace(MARKER_RE, "");
}

/** The page title with this session's marker, which the helper looks for to find this Studio window. */
export function withDockMarker(title: string, marker: string): string {
  return `${stripDockMarker(title)} ${dockTitleMarker(marker)}`.trim();
}

/** The marker is needed only until the helper has found this window (it then follows the window itself). */
export function needsMarker(v: Pick<DockSessionView, "state"> | undefined): boolean {
  return v !== undefined && (v.state === "starting" || v.state === "launching" || v.state === "waiting-studio");
}

/** How often to ask for the session's state (ms), or undefined when it has ended. */
export function pollInterval(v: Pick<DockSessionView, "state"> | undefined): number | undefined {
  if (!v || v.state === "ended" || v.state === "error") return undefined;
  return v.state === "docked" || v.state === "hidden" ? 2500 : 700;
}

const ENDED: Record<DockEndReason, (name: string) => string> = {
  released: (n) => `${n} is back in its own window.`,
  moved: (n) => `You moved ${n}, so it was undocked. It stays where you put it.`,
  maximized: (n) => `You maximised ${n}, so it was undocked.`,
  minimized: (n) => `You minimised ${n}, so it was undocked.`,
  "app-closed": (n) => `${n} was closed.`,
  "studio-closed": (n) => `The Studio window it was docked in closed, so ${n} went back to its own window.`,
  "shown-by-you": (n) => `You opened ${n} yourself while this view was hidden, so it was undocked.`,
  server: (n) => `Studio stopped docking ${n}.`,
};

/** One line saying where a dock session is, in plain words. */
export function dockStatusText(name: string, v: DockSessionView | undefined): string {
  if (!v) return "";
  switch (v.state) {
    case "starting":
      return `Getting ready to dock ${name}…`;
    case "launching":
      return `Starting ${name}. A cold start can take a few seconds…`;
    case "waiting-studio":
      return `Lining ${name} up with this window…`;
    case "docked":
      return `${name} is docked here. Drag its title bar, maximise or minimise it to take it out, or press Pop out.`;
    case "hidden":
      return `${name} is minimised while this view is hidden or a Studio dialog is open over it. It comes back on its own.`;
    case "ended":
      return ENDED[v.reason ?? "server"](name);
    case "error":
      return v.message ?? `Docking ${name} failed.`;
  }
}
