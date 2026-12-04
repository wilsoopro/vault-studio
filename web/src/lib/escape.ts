/**
 * web/src/lib/escape.ts — which layer one Escape key press should close.
 *
 * One press closes exactly ONE layer, topmost first: the command palette, then
 * the open modal (the later-rendered one when several are open, matching the
 * overlay order in App.tsx: Optimise < Settings < Automations < Lessons <
 * Usage), then the phone sidebar drawer. Pure so it is unit-tested in node.
 */

export interface EscapeState {
  paletteOpen: boolean;
  settingsOpen: boolean;
  automationsOpen: boolean;
  lessonsOpen: boolean;
  usageOpen: boolean;
  optimizeOpen: boolean;
  sidebarOpen: boolean;
  /** Wave 7: the phone navigation drawer (optional so older callers need not pass it). */
  navOpen?: boolean;
}

export type EscapeLayer = "palette" | "usage" | "lessons" | "automations" | "settings" | "optimize" | "drawer" | "nav";

export function topEscapeLayer(s: EscapeState): EscapeLayer | undefined {
  if (s.paletteOpen) return "palette";
  if (s.usageOpen) return "usage";
  if (s.lessonsOpen) return "lessons";
  if (s.automationsOpen) return "automations";
  if (s.settingsOpen) return "settings";
  if (s.optimizeOpen) return "optimize";
  if (s.sidebarOpen) return "drawer";
  if (s.navOpen) return "nav";
  return undefined;
}

/**
 * True when the key event came from a text-entry control: input, textarea,
 * select, or a contenteditable element. Duck-typed (tagName /
 * isContentEditable) so it works on any EventTarget and in node tests.
 */
export function isEditableTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const t = target as { tagName?: unknown; isContentEditable?: unknown };
  if (t.isContentEditable === true) return true;
  const tag = typeof t.tagName === "string" ? t.tagName.toUpperCase() : "";
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * Unsaved-draft guard. The modal layers (Settings, Automations, Lessons,
 * Usage, Optimise) unmount when closed, which throws away whatever the user
 * was typing (an API key, a job prompt, an edited optimised prompt). So a
 * modal ignores an Escape pressed inside a field, and one that only cancels an
 * IME composition (isComposing). The palette and the phone drawer hold no
 * drafts and keep closing from anywhere.
 */
export function escapeAllowed(layer: EscapeLayer, e: { isComposing: boolean; target: unknown }): boolean {
  if (layer === "palette" || layer === "drawer" || layer === "nav") return true;
  return !e.isComposing && !isEditableTarget(e.target);
}
