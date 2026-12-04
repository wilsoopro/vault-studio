/**
 * web/src/lib/wave5.ts — pure helpers for the wave 5 views: the Sessions heat
 * map scale and minute labels (#12), the Calendar's day timeline layout and
 * clock labels (#13), a markdown guard that removes every image from a
 * meeting brief before it is rendered (#13, defence in depth: the server
 * already strips them and the renderer never loads one), and the usage
 * budget meter (#17). No DOM.
 */
import type { BudgetStatus } from "@shared/types";

/** 0..4 against the busiest cell; any minutes at all is at least 1. */
export function heatLevel(minutes: number, max: number): number {
  if (minutes <= 0 || max <= 0) return 0;
  return Math.max(1, Math.min(4, Math.ceil((minutes / max) * 4)));
}

/** 645 -> "10h 45m", 60 -> "1h", 45 -> "45m". */
export function formatMinutes(min: number): string {
  const m = Math.max(0, Math.round(min));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h === 0) return `${r}m`;
  return r === 0 ? `${h}h` : `${h}h ${r}m`;
}

export interface TimelineBlock {
  id: string;
  topPct: number;
  heightPct: number;
  /** Which side-by-side column the event sits in, and how many its overlap group needs. */
  lane: number;
  lanes: number;
}

const round3 = (n: number): number => Math.round(n * 1000) / 1000;

/**
 * Lay events on an hour rail from `from` to `to`: position and height as a
 * share of the rail (clipped to it), and overlapping events side by side.
 */
export function timelineBlocks(events: readonly { id: string; start: number; end: number }[], rail: { from: number; to: number }): TimelineBlock[] {
  const span = rail.to - rail.from;
  if (span <= 0) return [];
  const visible = events
    .map((e) => ({ id: e.id, a: Math.max(e.start, rail.from), b: Math.min(Math.max(e.end, e.start), rail.to) }))
    .filter((e) => e.b > e.a || (e.a === e.b && e.a >= rail.from && e.a < rail.to))
    .sort((x, y) => x.a - y.a || y.b - x.b);
  const out: TimelineBlock[] = [];
  let group: { block: TimelineBlock; end: number }[] = [];
  let groupEnd = -Infinity;
  const closeGroup = (): void => {
    const lanes = Math.max(1, ...group.map((g) => g.block.lane + 1));
    for (const g of group) g.block.lanes = lanes;
    group = [];
  };
  for (const e of visible) {
    if (e.a >= groupEnd) {
      closeGroup();
      groupEnd = -Infinity;
    }
    // The first lane whose last event has ended.
    let lane = 0;
    while (group.some((g) => g.block.lane === lane && g.end > e.a)) lane++;
    const block: TimelineBlock = { id: e.id, topPct: round3(((e.a - rail.from) / span) * 100), heightPct: round3(((e.b - e.a) / span) * 100), lane, lanes: 1 };
    group.push({ block, end: e.b });
    groupEnd = Math.max(groupEnd, e.b);
    out.push(block);
  }
  closeGroup();
  return out;
}

const clockFormatters = new Map<string, Intl.DateTimeFormat>();

/** Today's date (YYYY-MM-DD) in `tz` (unset = this browser's zone). */
export function todayIn(tz: string | undefined, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", ...(tz ? { timeZone: tz } : {}) }).format(now);
}
/** "09:30" for an instant in `tz`. */
export function clockLabel(ts: number, tz: string | undefined): string {
  const key = tz ?? "";
  let f = clockFormatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", ...(tz ? { timeZone: tz } : {}) });
    clockFormatters.set(key, f);
  }
  return f.format(new Date(ts));
}

/**
 * Remove every image (inline, reference, bare and HTML) from markdown; each
 * becomes the text "[image: alt]". Wave 5 review (m5): no bound on the alt
 * length (linear patterns), and a final pass drops the `!` of any `![` left,
 * so no image syntax can survive.
 */
export function stripImages(md: string): string {
  return md
    .replace(/<img\b[^>]*>?/gi, "")
    .replace(/!\[((?:[^[\]\\]|\\.)*)\]\((?:[^()\\]|\\.)*\)/g, (_m, alt: string) => `[image: ${alt || "image"}]`)
    .replace(/!\[((?:[^[\]\\]|\\.)*)\]\[[^\]]*\]/g, (_m, alt: string) => `[image: ${alt || "image"}]`)
    .replace(/!+(?=\[)/g, "");
}

export interface BudgetMeter {
  tone: "ok" | "warn" | "error" | "idle";
  widthPct: number;
  label: string;
}

const usd = (n: number): string => `$${n.toFixed(2)}`;

/** The budget bar: how full, which colour, and the words beside it. */
export function budgetMeter(st: BudgetStatus): BudgetMeter {
  if (st.mode === "off") return { tone: "idle", widthPct: 0, label: "No budget set" };
  if (st.state === "unknown") return { tone: "error", widthPct: 100, label: "This month's spend could not be worked out" };
  const pct = Math.round(st.pct);
  return {
    tone: st.state === "over" ? "error" : st.state === "warn" ? "warn" : "ok",
    widthPct: Math.min(100, Math.max(0, pct)),
    label: `${usd(st.spentUsd)} of ${usd(st.monthlyUsd)} (${pct}%)`,
  };
}
