/**
 * web/src/lib/rail-mode.ts — the menu's "Simple view" / "Show all tools"
 * choice, shared by the rail (which sets it) and Home (which says when a
 * link leaves the Simple menu). Remembered per browser (lib/views.ts
 * ADVANCED_KEY); a browser with no stored choice gets Simple view. Another
 * open tab that changes the choice is followed at once (the storage event).
 */
import { useSyncExternalStore } from "react";
import { ADVANCED_KEY, persistShowAllTools, readShowAllTools } from "./views";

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

/**
 * Another tab changed the stored choice (the browser sends this event to
 * every tab but the one that wrote). `key` is null when storage was cleared.
 */
function onStorage(e: StorageEvent): void {
  if (e.key !== null && e.key !== ADVANCED_KEY) return;
  const next = readShowAllTools(storage());
  if (next === current) return;
  current = next;
  for (const l of listeners) l();
}

export function subscribeShowAllTools(listener: () => void): () => void {
  // One window listener for all subscribers, added with the first and removed with the last.
  if (listeners.size === 0 && typeof window !== "undefined") window.addEventListener("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

/** True while the menu shows every tool; false in Simple view. */
export function useShowAllTools(): boolean {
  return useSyncExternalStore(subscribeShowAllTools, getShowAllTools, () => false);
}
