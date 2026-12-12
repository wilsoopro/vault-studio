/**
 * web/src/lib/rail-mode.ts — the menu's "Simple view" / "Show all tools"
 * choice, shared by the rail (which sets it) and Home (which says when a
 * link leaves the Simple menu). Remembered per browser (lib/views.ts
 * ADVANCED_KEY); a browser with no stored choice gets Simple view.
 */
import { useSyncExternalStore } from "react";
import { persistShowAllTools, readShowAllTools } from "./views";

const listeners = new Set<() => void>();
let current: boolean | undefined;

function storage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined; // storage blocked: the choice lasts for this page only
  }
}

export function getShowAllTools(): boolean {
  if (current === undefined) current = readShowAllTools(storage());
  return current;
}

export function setShowAllTools(on: boolean): void {
  current = on;
  persistShowAllTools(storage(), on);
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** True while the menu shows every tool; false in Simple view. */
export function useShowAllTools(): boolean {
  return useSyncExternalStore(subscribe, getShowAllTools, () => false);
}
