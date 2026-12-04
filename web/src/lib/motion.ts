/**
 * web/src/lib/motion.ts — micro-animation helpers (vs-anim): the count-up
 * maths Home's stat tiles use, the reduced-motion / hidden-tab checks, and
 * the two small hooks built on them.
 *
 * The rules every motion in Studio follows: it is short (the CSS tokens
 * --vs-dur-* in styles.css stay at or under 250 ms; the count-up is the one
 * ~400 ms exception), it eases out, it never blocks input, and it is skipped
 * entirely under prefers-reduced-motion (read live, as MatrixRain does). The
 * pure parts take `reduced` as an argument so the tests run in node.
 */
import { useEffect, useRef, useState } from "react";

/** How long a Home stat takes to count up from 0. */
export const COUNT_UP_MS = 400;

const REDUCED_MQ = "(prefers-reduced-motion: reduce)";

/** The user asked for less motion (false where matchMedia does not exist, e.g. node). */
export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(REDUCED_MQ).matches;
}

/** The tab is in the background (rAF does not run there). */
function pageHidden(): boolean {
  return typeof document !== "undefined" && document.hidden;
}

/**
 * How long a count-up to `target` runs: 0 (show the value at once) under
 * reduced motion, and for anything that is not a positive finite number (a
 * 0 has nothing to count; "—" is not a number at all).
 */
export function countUpDuration(target: number, reduced: boolean, durationMs: number = COUNT_UP_MS): number {
  if (reduced || !Number.isFinite(target) || target <= 0 || !(durationMs > 0)) return 0;
  return durationMs;
}

/** Ease-out cubic: fast start, gentle landing. */
export function easeOutCubic(p: number): number {
  const t = Math.min(1, Math.max(0, p));
  return 1 - (1 - t) ** 3;
}

/**
 * The whole number shown `elapsedMs` into a count-up from `from` to `to`
 * lasting `durationMs`. It lands exactly on `to` at (and after) the end, and
 * a zero duration is the target at once.
 */
export function countUpValue(from: number, to: number, elapsedMs: number, durationMs: number): number {
  if (!(durationMs > 0) || elapsedMs >= durationMs) return to;
  return Math.round(from + (to - from) * easeOutCubic(elapsedMs / durationMs));
}

/**
 * A number that counts up from 0 to `target` the first time `target` is a
 * positive number (so a tile whose data arrives after first paint still
 * counts), then follows later changes at once. Under reduced motion, or in a
 * hidden tab, it is simply `target`.
 */
export function useCountUp(target: number, durationMs: number = COUNT_UP_MS): number {
  const played = useRef(false);
  const [shown, setShown] = useState(() => (countUpDuration(target, prefersReducedMotion() || pageHidden(), durationMs) > 0 ? 0 : target));
  const shownRef = useRef(shown);
  useEffect(() => {
    const dur = played.current ? 0 : countUpDuration(target, prefersReducedMotion() || pageHidden(), durationMs);
    if (dur === 0) {
      shownRef.current = target;
      setShown(target);
      return;
    }
    const from = Math.min(shownRef.current, target);
    let start: number | undefined;
    let raf = 0;
    const tick = (t: number): void => {
      start ??= t;
      const v = countUpValue(from, target, t - start, dur);
      shownRef.current = v;
      setShown(v);
      if (v === target && t - start >= dur) {
        played.current = true;
        return;
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [target, durationMs]);
  return shown;
}

/** Whether the tab is visible right now (follows visibilitychange). */
export function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => !pageHidden());
  useEffect(() => {
    const on = (): void => setVisible(!pageHidden());
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  return visible;
}

/** Which way the wizard moved between two step indexes (for the slide direction). */
export function stepDirection(prev: number | undefined, next: number): "forward" | "back" | "none" {
  if (prev === undefined || prev === next) return "none";
  return next > prev ? "forward" : "back";
}

/** Stagger slot for list item `i`: capped so a long list does not trickle in. */
export function staggerIndex(i: number, cap = 6): number {
  return Math.max(0, Math.min(cap, Math.trunc(i)));
}
