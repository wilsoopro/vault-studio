/**
 * shared/cron.ts — a tiny, dependency-free scheduler primitive used by BOTH the
 * in-process server scheduler and the web "next 3 runs" preview, so there is a
 * single source of truth for when a job fires. It is pure TypeScript (no Node
 * APIs) so it typechecks and runs unchanged in the browser bundle and the
 * server.
 *
 * Two schedule shapes are supported:
 *   - a 5-field cron expression ("min hour day-of-month month day-of-week"), or
 *   - an every-N-minutes interval.
 *
 * The cron grammar is the common subset: `*`, lists (`a,b`), ranges (`a-b`),
 * and steps (`* / n`, `a-b/n`, `n/step`). Day-of-week accepts 0-7 with both 0
 * and 7 meaning Sunday. When BOTH day-of-month and day-of-week are restricted,
 * a match on EITHER fires (the Vixie-cron rule), matching operator intuition.
 *
 * All reasoning is in LOCAL time (the server's timezone). The scheduler and this
 * module agree on that, and the test suite pins TZ so the maths is deterministic.
 */

/** A 5-field cron schedule. */
export interface CronSchedule {
  kind: "cron";
  expr: string;
}

/** An every-N-minutes interval schedule. */
export interface IntervalSchedule {
  kind: "every";
  minutes: number;
}

export type Schedule = CronSchedule | IntervalSchedule;

/** The parsed, expanded value sets for a cron expression. */
export interface ParsedCron {
  minutes: number[];
  hours: number[];
  daysOfMonth: number[];
  months: number[];
  daysOfWeek: number[];
  /** True when the day-of-month field was not `*` (affects the OR-day rule). */
  domRestricted: boolean;
  /** True when the day-of-week field was not `*` (affects the OR-day rule). */
  dowRestricted: boolean;
}

/** Furthest ahead we will search for a matching minute before giving up. */
const SEARCH_HORIZON_YEARS = 5;

/**
 * Expand one cron field into the explicit, sorted set of values it allows.
 * Supports `*`, comma lists, `a-b` ranges and `/step` on any of them (including
 * the Vixie `n/step` form, which means "from n to max stepping by step").
 */
export function parseCronField(spec: string, min: number, max: number): number[] {
  if (spec.trim() === "") throw new Error("empty cron field");
  const out = new Set<number>();
  for (const partRaw of spec.split(",")) {
    const part = partRaw.trim();
    if (part === "") throw new Error(`empty list item in cron field "${spec}"`);

    // Split off an optional /step suffix.
    const slash = part.split("/");
    if (slash.length > 2) throw new Error(`invalid step in cron field "${part}"`);
    let step = 1;
    if (slash.length === 2) {
      step = Number(slash[1]);
      if (!Number.isInteger(step) || step <= 0) throw new Error(`invalid step "${part}"`);
    }
    const range = slash[0]!;

    let lo: number;
    let hi: number;
    if (range === "*") {
      lo = min;
      hi = max;
    } else if (range.includes("-")) {
      const bounds = range.split("-");
      if (bounds.length !== 2) throw new Error(`invalid range "${part}"`);
      lo = Number(bounds[0]);
      hi = Number(bounds[1]);
    } else {
      lo = Number(range);
      // A bare value with a step (`n/step`) means n..max; without a step it is
      // the single value n.
      hi = slash.length === 2 ? max : lo;
    }
    if (!Number.isInteger(lo) || !Number.isInteger(hi)) throw new Error(`non-integer in cron field "${part}"`);
    if (lo < min || hi > max || lo > hi) throw new Error(`cron field "${part}" out of range ${min}-${max}`);
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * Parse a 5-field cron expression. Throws an Error with a human-readable
 * message on any malformed field so the API can surface it verbatim.
 */
export function parseCron(expr: string): ParsedCron {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) {
    throw new Error(`cron expression must have 5 fields (minute hour day-of-month month day-of-week); got ${parts.length}`);
  }
  const minutes = parseCronField(parts[0]!, 0, 59);
  const hours = parseCronField(parts[1]!, 0, 23);
  const daysOfMonth = parseCronField(parts[2]!, 1, 31);
  const months = parseCronField(parts[3]!, 1, 12);
  // Day-of-week allows 0-7; normalise 7 -> 0 (both mean Sunday).
  const dowRaw = parseCronField(parts[4]!, 0, 7).map((d) => (d === 7 ? 0 : d));
  const daysOfWeek = [...new Set(dowRaw)].sort((a, b) => a - b);
  return {
    minutes,
    hours,
    daysOfMonth,
    months,
    daysOfWeek,
    domRestricted: parts[2] !== "*",
    dowRestricted: parts[4] !== "*",
  };
}

/** Returns null when `expr` is valid, else the parse error message. */
export function validateCronExpr(expr: string): string | null {
  try {
    parseCron(expr);
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

/** Does this date's day satisfy the cron day rule (OR of dom/dow when both set)? */
function dayMatches(parsed: ParsedCron, date: Date): boolean {
  const domMatch = parsed.daysOfMonth.includes(date.getDate());
  const dowMatch = parsed.daysOfWeek.includes(date.getDay());
  // Vixie-cron: when both day fields are restricted, EITHER matching fires.
  if (parsed.domRestricted && parsed.dowRestricted) return domMatch || dowMatch;
  if (parsed.domRestricted) return domMatch;
  if (parsed.dowRestricted) return dowMatch;
  return true;
}

/**
 * The next minute (strictly after `from`) at which a cron expression fires, or
 * null if none occurs within the search horizon (e.g. an impossible date like
 * Feb 30). Uses coarse stepping — skip a whole non-matching month/day/hour at a
 * time — so the search is cheap even for sparse schedules.
 */
export function nextCronRun(parsed: ParsedCron, from: Date): Date | null {
  const d = new Date(from.getTime());
  // Advance to the first candidate minute strictly after `from`.
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);

  const limit = new Date(from.getTime());
  limit.setFullYear(limit.getFullYear() + SEARCH_HORIZON_YEARS);

  while (d.getTime() <= limit.getTime()) {
    if (!parsed.months.includes(d.getMonth() + 1)) {
      // Jump to the 1st of the next month at 00:00.
      d.setMonth(d.getMonth() + 1, 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    if (!dayMatches(parsed, d)) {
      d.setDate(d.getDate() + 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    if (!parsed.hours.includes(d.getHours())) {
      d.setHours(d.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (!parsed.minutes.includes(d.getMinutes())) {
      d.setMinutes(d.getMinutes() + 1, 0, 0);
      continue;
    }
    return new Date(d.getTime());
  }
  return null;
}

/**
 * The next fire time for an every-N-minutes interval, aligned to N-minute
 * boundaries from the epoch so the cadence is stable and predictable (e.g.
 * every 5 minutes fires at :00, :05, :10 …), strictly after `from`.
 */
export function nextIntervalRun(minutes: number, from: Date): Date {
  if (!Number.isInteger(minutes) || minutes <= 0) throw new Error(`interval minutes must be a positive integer (got ${minutes})`);
  const stepMs = minutes * 60_000;
  let t = (Math.floor(from.getTime() / stepMs) + 1) * stepMs;
  if (t <= from.getTime()) t += stepMs;
  return new Date(t);
}

/** The next fire time for any schedule, or null (cron only) when none exists. */
export function nextRun(schedule: Schedule, from: Date): Date | null {
  if (schedule.kind === "every") return nextIntervalRun(schedule.minutes, from);
  return nextCronRun(parseCron(schedule.expr), from);
}

/** The next `count` fire times for a schedule (fewer if a cron search runs dry). */
export function nextRuns(schedule: Schedule, from: Date, count: number): Date[] {
  const out: Date[] = [];
  // Parse a cron schedule once, then reuse the parsed sets for each step.
  const parsed = schedule.kind === "cron" ? parseCron(schedule.expr) : undefined;
  let cursor = from;
  for (let i = 0; i < count; i++) {
    const next = parsed ? nextCronRun(parsed, cursor) : nextIntervalRun((schedule as IntervalSchedule).minutes, cursor);
    if (!next) break;
    out.push(next);
    cursor = next;
  }
  return out;
}

/** A short human label for a schedule, for UI chips and logs. */
export function describeSchedule(schedule: Schedule): string {
  return schedule.kind === "every" ? `every ${schedule.minutes} min` : `cron: ${schedule.expr}`;
}
