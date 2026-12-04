/**
 * web/src/lib/budget-chip.ts — the composer's month-spend chip (overhaul W1-A).
 *
 * One shared, throttled reader of GET /api/usage/budget for every composer on
 * the page: at most ONE request per `minIntervalMs` (a minute), however many
 * panes are open. A finished turn (`done`) asks for a refresh; when the last
 * read was under a minute ago the refresh is deferred to the end of that
 * minute rather than dropped, so the chip always catches up after a turn.
 * A failed read keeps the last good status (the chip is advisory; the server
 * gate is what blocks).
 */
import type { BudgetStatus } from "@shared/types";

const usd = (n: number): string => `$${n.toFixed(2)}`;

/** The chip's text and tone, or undefined when the budget is off (the chip is hidden). */
export function budgetChipLabel(st: BudgetStatus | undefined): { text: string; tone: "ok" | "warn" | "error"; title: string } | undefined {
  if (!st || st.mode === "off") return undefined;
  if (st.state === "unknown") return { text: `This month ? / ${usd(st.monthlyUsd)}`, tone: "error", title: "This month's spend could not be worked out (see Usage)." };
  const tone = st.state === "over" ? "error" : st.state === "warn" ? "warn" : "ok";
  const unpriced = st.unpricedTurns > 0 ? ` ${st.unpricedTurns} call(s) used a model with no price and are not counted.` : "";
  return {
    text: `This month ${usd(st.spentUsd)} / ${usd(st.monthlyUsd)}`,
    tone,
    title: `Monthly budget (${st.mode}): ${Math.round(st.pct)}% spent.${unpriced}`,
  };
}

export interface ThrottledLoaderDeps<T> {
  fetch: () => Promise<T>;
  minIntervalMs: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
}

/** A shared value refreshed at most once per `minIntervalMs`; subscribers hear every new value. */
export function createThrottledLoader<T>(deps: ThrottledLoaderDeps<T>) {
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  let value: T | undefined;
  let lastFetch = Number.NEGATIVE_INFINITY;
  let inFlight = false;
  let deferred = false;
  /** A refresh was asked for while a read was running: schedule one after it. */
  let again = false;
  const listeners = new Set<(v: T) => void>();

  function run(): void {
    inFlight = true;
    lastFetch = now();
    deps
      .fetch()
      .then((v) => {
        value = v;
        for (const l of listeners) l(v);
      })
      .catch(() => undefined)
      .finally(() => {
        inFlight = false;
        if (again) {
          again = false;
          refresh();
        }
      });
  }

  /** Ask for a fresh value: now if the window allows, else once at the end of it. */
  function refresh(): void {
    if (inFlight) {
      again = true;
      return;
    }
    if (deferred) return;
    const wait = lastFetch + deps.minIntervalMs - now();
    if (wait <= 0) return run();
    deferred = true;
    setTimer(() => {
      deferred = false;
      if (inFlight) again = true;
      else run();
    }, wait);
  }

  /** Listen for values; returns the unsubscribe. A cached value is delivered at once. */
  function subscribe(fn: (v: T) => void): () => void {
    listeners.add(fn);
    if (value !== undefined) fn(value);
    return () => {
      listeners.delete(fn);
    };
  }

  return { refresh, subscribe, current: () => value };
}
