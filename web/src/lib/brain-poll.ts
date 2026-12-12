/**
 * web/src/lib/brain-poll.ts — keep an open Vault Brain page current.
 *
 * The server rebuilds the Brain by itself when a note changes, but it has no
 * push channel for that, so the page asks for the map every 15 seconds while
 * it is visible and shows it only when it is a newer build (or a folder's
 * "too big to watch" state changed). A hidden tab asks nothing.
 */
import type { BrainSnapshot } from "@shared/types";

/** How often a visible Brain page asks for a newer map. */
export const BRAIN_POLL_MS = 15_000;

/** Whether `next` shows something `prev` does not: a newer build, or a changed folder state. */
export function brainChanged(prev: BrainSnapshot | undefined, next: BrainSnapshot): boolean {
  if (!prev) return true;
  if (prev.generatedAt !== next.generatedAt) return true;
  return JSON.stringify(prev.roots) !== JSON.stringify(next.roots);
}

export interface BrainPollDeps {
  read: () => Promise<BrainSnapshot>;
  /** Called with each map read while the page is visible. */
  onSnapshot: (snap: BrainSnapshot) => void;
  isVisible: () => boolean;
  everyMs?: number;
}

/** Start asking; the returned function stops it. A failed read is skipped (the next one may work). */
export function startBrainPoll(deps: BrainPollDeps): () => void {
  let stopped = false;
  const timer = setInterval(() => {
    if (!deps.isVisible()) return;
    deps.read().then(
      (snap) => {
        if (!stopped) deps.onSnapshot(snap);
      },
      () => undefined,
    );
  }, deps.everyMs ?? BRAIN_POLL_MS);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
