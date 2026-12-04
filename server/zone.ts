/**
 * server/zone.ts — wall-clock helpers for one IANA timezone (wave 5).
 *
 * Sessions history (#12), the Calendar (#13) and the usage budget (#17) all
 * need "which local day / hour / month is this instant in the user's zone"
 * and "when does this local day start", without a date library. Everything
 * goes through Intl with one cached formatter per zone, and a local time is
 * turned into an instant with the usual two-pass offset correction (exact
 * outside a DST gap; inside one it lands on the later side).
 */

const DAY = 86_400_000;

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** ISO weekday: 1 = Monday … 7 = Sunday. */
  weekday: number;
}

const WEEKDAYS: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
const formatters = new Map<string, Intl.DateTimeFormat>();

/** The zone to use: the configured one, or this process's own. */
export function zoneOf(tz: string | undefined): string {
  return tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
    });
    formatters.set(tz, f);
  }
  return f;
}

/** The local wall-clock fields of instant `ts` in `tz`. */
export function zonedParts(ts: number, tz: string): ZonedParts {
  const out: Record<string, string> = {};
  for (const p of formatter(tz).formatToParts(new Date(ts))) out[p.type] = p.value;
  return {
    year: Number(out["year"]),
    month: Number(out["month"]),
    day: Number(out["day"]),
    hour: Number(out["hour"]) % 24,
    minute: Number(out["minute"]),
    second: Number(out["second"]),
    weekday: WEEKDAYS[out["weekday"] ?? ""] ?? 1,
  };
}

/** The zone's offset from UTC at instant `ts`, in ms (positive east of UTC). */
function offsetAt(ts: number, tz: string): number {
  const p = zonedParts(ts, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ts / 1000) * 1000;
}

/** The instant of local wall time y-mo-d h:mi in `tz`. */
export function wallToUtc(year: number, month: number, day: number, hour: number, minute: number, tz: string): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const first = guess - offsetAt(guess, tz);
  const second = guess - offsetAt(first, tz);
  return second;
}

/** YYYY-MM-DD of instant `ts` in `tz`. */
export function localDate(ts: number, tz: string): string {
  const p = zonedParts(ts, tz);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** YYYY-MM of instant `ts` in `tz`. */
export function localMonth(ts: number, tz: string): string {
  return localDate(ts, tz).slice(0, 7);
}

/** The instant a local date (YYYY-MM-DD) starts in `tz`. */
export function dayStart(date: string, tz: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return wallToUtc(y, m, d, 0, 0, tz);
}

/** The local date `n` days after `date` (calendar arithmetic, zone-free). */
export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d) + n * DAY).toISOString().slice(0, 10);
}

/** The ISO weekday (1 = Monday) of a local date, zone-free. */
export function weekdayOf(date: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const js = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return js === 0 ? 7 : js;
}

/** "HH:MM" -> minutes after midnight. */
export function clockMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return h * 60 + m;
}
