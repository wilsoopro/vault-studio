/**
 * web/src/lib/wave7.ts — pure helpers for the wave 7 views: the quick note's
 * client-side check (#26). The server applies the same rule again (400).
 */
// Relative (not the @shared alias): vitest runs these helpers without the
// vite alias config, and both resolve to the same module in the app build.
import { QUICK_NOTE_MAX } from "../../../shared/types";

export { QUICK_NOTE_MAX };

/** Why `text` cannot be captured, or null. */
export function quickNoteProblem(text: string): string | null {
  const t = text.trim();
  if (t === "") return "Type something to capture.";
  if (t.length > QUICK_NOTE_MAX) return `A quick note is at most ${QUICK_NOTE_MAX} characters (this one is ${t.length}).`;
  return null;
}
