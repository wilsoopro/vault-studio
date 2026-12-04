/**
 * server/calendar-hub/ics.ts — a focused RFC 5545 reader for the Calendar
 * Hub's ICS feeds (decision D4: no new dependency).
 *
 * Supported: line unfolding, property parameters (quoted too), text
 * unescaping, VEVENT, DTSTART/DTEND/DURATION as VALUE=DATE, UTC `Z`,
 * `TZID=` wall time and floating time (= the configured zone), RRULE (FREQ
 * DAILY/WEEKLY/MONTHLY/YEARLY, INTERVAL, COUNT, UNTIL, BYDAY incl. 1MO/-1FR
 * for MONTHLY and YEARLY+BYMONTH, BYMONTHDAY, BYMONTH; WKST ignored),
 * EXDATE (lists, TZID), RECURRENCE-ID overrides and STATUS:CANCELLED.
 *
 * Expansion runs on the WALL CLOCK of the event's own zone (wallToUtc), so a
 * weekly 09:00 meeting stays at 09:00 across a DST change. An unknown TZID
 * uses the feed's VTIMEZONE when it has a single STANDARD offset and no
 * DAYLIGHT block; otherwise it falls back to the configured zone with a
 * warning. An unsupported RRULE part keeps the first occurrence only, with
 * a warning.
 *
 * Security decisions — a feed is written by someone else:
 *  - caps: feed ≤ 5 MiB, ≤ 5000 VEVENTs, ≤ 1000 occurrences per series,
 *    occurrences only inside the window;
 *  - refused with a clear error: no BEGIN:VCALENDAR, an HTML page instead of
 *    a calendar, unbalanced BEGIN/END, or nothing parseable;
 *  - text is single-lined (singleLine) or cleaned (cleanBody: control and
 *    bidi characters removed, tags dropped, capped); a join link is kept
 *    only through safeJoinUrl (structured URL / X-GOOGLE-CONFERENCE any safe
 *    https host; a link found in free text only on a known meeting host);
 *  - ORGANIZER keeps the CN display name only; ATTENDEE is kept as a count;
 *  - our ids are hashes (D18); the feed's UID is never a key or a path.
 */
import crypto from "node:crypto";
import type { HubEvent } from "../../shared/calendar-hub.js";
import { isValidTimeZone, type HubLayer } from "../../shared/types.js";
import { singleLine } from "../brief/mail.js";
import { cleanBody, safeJoinUrl, TITLE_MAX } from "../calendar/events.js";
import { addDays, dayStart, localDate, wallToUtc, weekdayOf } from "../zone.js";

export const ICS_MAX_CHARS = 5 * 1024 * 1024;
export const ICS_MAX_EVENTS = 5000;
export const ICS_MAX_OCCURRENCES = 1000;
const FIELD_MAX = 200;
const UID_MAX = 300;
const DAY_MS = 86_400_000;
const MAX_WARNINGS = 20;

/** A time as stored (JSON-safe). */
export type IcsTime =
  | { date: string }
  | { utc: number }
  /** Wall time "YYYY-MM-DDTHH:MM:SS" in an IANA zone, or at a fixed offset (minutes east of UTC). */
  | { wall: string; tz: string }
  | { wall: string; offsetMin: number };

export interface IcsRrule {
  freq: "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
  interval: number;
  count?: number;
  until?: IcsTime;
  /** [ordinal (0 = every), ISO weekday 1-7]. */
  byDay?: [number, number][];
  byMonthDay?: number[];
  byMonth?: number[];
}

/** One sanitised, unexpanded VEVENT (stored so a 304 can be re-expanded). */
export interface IcsComponent {
  uid: string;
  start: IcsTime;
  end?: IcsTime;
  /** DURATION: nominal days + exact ms. */
  duration?: { days: number; ms: number };
  recurrenceId?: IcsTime;
  rrule?: IcsRrule;
  /** The RRULE had a part this reader does not support: keep the first occurrence only. */
  rruleUnsupported?: boolean;
  exdates: IcsTime[];
  cancelled: boolean;
  title: string;
  location: string;
  organizer: string;
  attendees: number;
  body: string;
  joinUrl?: string;
}

export type ParseResult = { components: IcsComponent[]; warnings: string[] } | { error: string };

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

/* --------------------------------- lexing --------------------------------- */

function unfold(text: string): string[] {
  const out: string[] = [];
  for (const line of text.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/)) {
    if ((line.startsWith(" ") || line.startsWith("\t")) && out.length > 0) out[out.length - 1] += line.slice(1);
    else out.push(line);
  }
  return out;
}

/** NAME;P=V;Q="a:b":value → a Prop, or undefined for a line with no colon. */
function parseLine(line: string): Prop | undefined {
  let i = 0;
  let inQuote = false;
  for (; i < line.length; i++) {
    const c = line[i];
    if (c === '"') inQuote = !inQuote;
    else if (c === ":" && !inQuote) break;
  }
  if (i >= line.length) return undefined;
  const head = line.slice(0, i);
  const value = line.slice(i + 1);
  const segs: string[] = [];
  let cur = "";
  inQuote = false;
  for (const c of head) {
    if (c === '"') inQuote = !inQuote;
    if (c === ";" && !inQuote) {
      segs.push(cur);
      cur = "";
    } else cur += c;
  }
  segs.push(cur);
  const name = (segs.shift() ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9-]{1,64}$/.test(name)) return undefined;
  const params: Record<string, string> = {};
  for (const s of segs) {
    const eq = s.indexOf("=");
    if (eq <= 0) continue;
    params[s.slice(0, eq).trim().toUpperCase()] = s.slice(eq + 1).replace(/^"|"$/g, "");
  }
  return { name, params, value };
}

/** RFC 5545 TEXT unescaping. */
export function unescapeText(v: string): string {
  return v.replace(/\\([\\;,nN])/g, (_m, c: string) => (c === "n" || c === "N" ? "\n" : c));
}

/* ---------------------------------- times ---------------------------------- */

const DATE_RE = /^(\d{4})(\d{2})(\d{2})$/;
const DT_RE = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/;

function isoDate(y: string, m: string, d: string): string | undefined {
  const s = `${y}-${m}-${d}`;
  const t = Date.UTC(Number(y), Number(m) - 1, Number(d));
  return new Date(t).toISOString().slice(0, 10) === s ? s : undefined;
}

type ZoneRes = { tz: string } | { offsetMin: number };

/** One DATE or DATE-TIME value, or undefined. `zone` resolves a TZID (or floating). */
function parseTimeValue(raw: string, params: Record<string, string>, zone: (tzid: string | undefined) => ZoneRes): IcsTime | undefined {
  const v = raw.trim();
  const dm = DATE_RE.exec(v);
  if (dm && (params["VALUE"] ?? "DATE").toUpperCase() === "DATE") {
    const date = isoDate(dm[1]!, dm[2]!, dm[3]!);
    return date ? { date } : undefined;
  }
  const m = DT_RE.exec(v);
  if (!m) return undefined;
  const date = isoDate(m[1]!, m[2]!, m[3]!);
  if (!date || Number(m[4]) > 23 || Number(m[5]) > 59 || Number(m[6]) > 60) return undefined;
  if (m[7] === "Z") return { utc: Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Math.min(59, Number(m[6]))) };
  const wall = `${date}T${m[4]}:${m[5]}:${m[6]}`;
  const z = zone(params["TZID"]);
  return "tz" in z ? { wall, tz: z.tz } : { wall, offsetMin: z.offsetMin };
}

/** The instant of an IcsTime (a date = its local midnight in `tz`). */
export function instantOf(t: IcsTime, tz: string): number {
  if ("utc" in t) return t.utc;
  if ("date" in t) return dayStart(t.date, tz);
  const [d, hms] = t.wall.split("T") as [string, string];
  const [y, mo, da] = d.split("-").map(Number) as [number, number, number];
  const [h, mi, s] = hms.split(":").map(Number) as [number, number, number];
  if ("tz" in t) return wallToUtc(y, mo, da, h, mi, t.tz) + Math.min(59, s) * 1000;
  return Date.UTC(y, mo - 1, da, h, mi, Math.min(59, s)) - t.offsetMin * 60_000;
}

/** DURATION: [+]P[nW][nD][T[nH][nM][nS]] → nominal days + exact ms. */
function parseDuration(v: string): { days: number; ms: number } | undefined {
  const m = /^\+?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim());
  if (!m || v.trim() === "P" || /T$/.test(v.trim())) return undefined;
  const days = Number(m[1] ?? 0) * 7 + Number(m[2] ?? 0);
  const ms = (Number(m[3] ?? 0) * 3600 + Number(m[4] ?? 0) * 60 + Number(m[5] ?? 0)) * 1000;
  return { days, ms };
}

/** "+1000" / "-0500" → minutes east of UTC. */
function parseOffset(v: string): number | undefined {
  const m = /^([+-])(\d{2})(\d{2})(\d{2})?$/.exec(v.trim());
  if (!m) return undefined;
  const mins = Number(m[2]) * 60 + Number(m[3]);
  return m[1] === "-" ? -mins : mins;
}

/* ---------------------------------- RRULE ---------------------------------- */

const WEEKDAY: Record<string, number> = { MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 7 };

function parseRrule(v: string, zone: (tzid: string | undefined) => ZoneRes): { rule?: IcsRrule; unsupported: boolean } {
  const parts: Record<string, string> = {};
  for (const p of v.split(";")) {
    const eq = p.indexOf("=");
    if (eq > 0) parts[p.slice(0, eq).trim().toUpperCase()] = p.slice(eq + 1).trim();
  }
  const freq = parts["FREQ"]?.toUpperCase();
  if (freq !== "DAILY" && freq !== "WEEKLY" && freq !== "MONTHLY" && freq !== "YEARLY") return { unsupported: true };
  const known = new Set(["FREQ", "INTERVAL", "COUNT", "UNTIL", "BYDAY", "BYMONTHDAY", "BYMONTH", "WKST"]);
  let unsupported = Object.keys(parts).some((k) => !known.has(k));
  const interval = parts["INTERVAL"] ? Number(parts["INTERVAL"]) : 1;
  if (!Number.isInteger(interval) || interval < 1 || interval > 1000) return { unsupported: true };
  const rule: IcsRrule = { freq, interval };
  if (parts["COUNT"]) {
    const c = Number(parts["COUNT"]);
    if (!Number.isInteger(c) || c < 1) return { unsupported: true };
    rule.count = c;
  }
  if (parts["UNTIL"]) {
    // UNTIL is UTC (Z) or a date; a floating value is read in the event's zone.
    const u = parseTimeValue(parts["UNTIL"], {}, zone);
    if (!u) return { unsupported: true };
    rule.until = u;
  }
  if (parts["BYDAY"]) {
    const days: [number, number][] = [];
    for (const d of parts["BYDAY"].split(",")) {
      const m = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/.exec(d.trim().toUpperCase());
      if (!m) return { unsupported: true };
      days.push([m[1] ? Number(m[1]) : 0, WEEKDAY[m[2]!]!]);
    }
    rule.byDay = days;
    // An ordinal only means something for MONTHLY (and YEARLY with BYMONTH).
    if (days.some(([o]) => o !== 0) && !(freq === "MONTHLY" || (freq === "YEARLY" && parts["BYMONTH"]))) unsupported = true;
    if (freq === "YEARLY" && !parts["BYMONTH"]) unsupported = true;
  }
  if (parts["BYMONTHDAY"]) {
    const list = parts["BYMONTHDAY"].split(",").map((x) => Number(x.trim()));
    if (list.some((n) => !Number.isInteger(n) || n === 0 || n < -31 || n > 31)) return { unsupported: true };
    rule.byMonthDay = list;
  }
  if (parts["BYMONTH"]) {
    const list = parts["BYMONTH"].split(",").map((x) => Number(x.trim()));
    if (list.some((n) => !Number.isInteger(n) || n < 1 || n > 12)) return { unsupported: true };
    rule.byMonth = list;
  }
  return { rule, unsupported };
}

/* --------------------------------- parsing --------------------------------- */

/**
 * Parse a feed into sanitised, unexpanded components. `tz` is the configured
 * zone (floating times and the fallback for an unknown TZID).
 */
export function parseIcs(text: string, opts: { tz: string }): ParseResult {
  if (typeof text !== "string" || text.length === 0) return { error: "the feed is empty" };
  if (text.length > ICS_MAX_CHARS) return { error: `the feed is larger than ${ICS_MAX_CHARS / (1024 * 1024)} MiB` };
  const head = text.slice(0, 2048).trimStart().toLowerCase();
  if (head.startsWith("<") || /<html[\s>]|<!doctype html/.test(head)) return { error: "the address returned a web page, not a calendar (check you copied the iCal/ICS address)" };
  if (!/^BEGIN:VCALENDAR\s*$/im.test(text)) return { error: "the feed is not a calendar (no BEGIN:VCALENDAR)" };

  const warnings = new Set<string>();
  const stack: string[] = [];
  const rawEvents: Prop[][] = [];
  let current: Prop[] | undefined;
  // VTIMEZONE: TZID → STANDARD/DAYLIGHT counts and the STANDARD offset.
  const zones = new Map<string, { standard: number; daylight: number; offset?: number }>();
  let tzBlock: { id?: string; standard: number; daylight: number; offset?: number } | undefined;
  let tzSub: string | undefined;
  let eventCount = 0;
  let sawCalendar = false;

  for (const line of unfold(text)) {
    if (line.trim() === "") continue;
    const p = parseLine(line);
    if (!p) continue;
    if (p.name === "BEGIN") {
      const what = p.value.trim().toUpperCase();
      stack.push(what);
      if (stack.length > 8) return { error: "the feed nests too deeply" };
      if (what === "VCALENDAR") sawCalendar = true;
      if (what === "VEVENT" && stack.length === 2 && stack[0] === "VCALENDAR") {
        eventCount++;
        current = eventCount <= ICS_MAX_EVENTS ? [] : undefined;
        if (eventCount === ICS_MAX_EVENTS + 1) warnings.add(`the feed has more than ${ICS_MAX_EVENTS} events; the rest were skipped`);
      } else if (what === "VTIMEZONE") tzBlock = { standard: 0, daylight: 0 };
      else if (tzBlock && (what === "STANDARD" || what === "DAYLIGHT")) {
        tzSub = what;
        if (what === "STANDARD") tzBlock.standard++;
        else tzBlock.daylight++;
      }
      continue;
    }
    if (p.name === "END") {
      const what = p.value.trim().toUpperCase();
      if (stack.pop() !== what) return { error: "the feed is malformed (BEGIN and END do not match)" };
      if (what === "VEVENT" && stack.length === 1) {
        if (current) rawEvents.push(current);
        current = undefined;
      } else if (what === "VTIMEZONE" && tzBlock) {
        if (tzBlock.id) zones.set(tzBlock.id, { standard: tzBlock.standard, daylight: tzBlock.daylight, ...(tzBlock.offset !== undefined ? { offset: tzBlock.offset } : {}) });
        tzBlock = undefined;
      } else if (what === "STANDARD" || what === "DAYLIGHT") tzSub = undefined;
      continue;
    }
    // A VEVENT's own properties (not its VALARM's).
    if (current && stack.length === 2 && stack[1] === "VEVENT") current.push(p);
    else if (tzBlock && stack[stack.length - 1] === "VTIMEZONE" && p.name === "TZID") tzBlock.id = p.value.trim();
    else if (tzBlock && tzSub === "STANDARD" && p.name === "TZOFFSETTO") {
      const o = parseOffset(p.value);
      if (o !== undefined) tzBlock.offset = o;
    }
  }
  if (!sawCalendar) return { error: "the feed is not a calendar (no BEGIN:VCALENDAR)" };
  if (stack.length !== 0) return { error: "the feed is malformed (a BEGIN has no END)" };

  const zone = (tzid: string | undefined): ZoneRes => {
    if (!tzid) return { tz: opts.tz };
    const id = tzid.trim();
    if (isValidTimeZone(id)) return { tz: id };
    const vt = zones.get(id);
    if (vt && vt.standard === 1 && vt.daylight === 0 && vt.offset !== undefined) return { offsetMin: vt.offset };
    warnings.add(`an unknown time zone ("${singleLine(id, 60)}") was read as ${opts.tz}`);
    return { tz: opts.tz };
  };

  const components: IcsComponent[] = [];
  let skipped = 0;
  for (const props of rawEvents) {
    const c = toComponent(props, zone, warnings);
    if (c) components.push(c);
    else skipped++;
  }
  if (skipped > 0) warnings.add(`${skipped} event(s) without a readable start were skipped`);
  if (components.length === 0 && rawEvents.length > 0) return { error: "nothing in the feed could be read (no event has a readable start)" };
  return { components, warnings: [...warnings].slice(0, MAX_WARNINGS) };
}

function toComponent(props: Prop[], zone: (tzid: string | undefined) => ZoneRes, warnings: Set<string>): IcsComponent | undefined {
  const one = (n: string): Prop | undefined => props.find((p) => p.name === n);
  const dtstart = one("DTSTART");
  const start = dtstart ? parseTimeValue(dtstart.value, dtstart.params, zone) : undefined;
  if (!start) return undefined;
  const dtend = one("DTEND");
  const end = dtend ? parseTimeValue(dtend.value, dtend.params, zone) : undefined;
  const durProp = one("DURATION");
  const duration = !end && durProp ? parseDuration(durProp.value) : undefined;
  const ridProp = one("RECURRENCE-ID");
  const recurrenceId = ridProp ? parseTimeValue(ridProp.value, ridProp.params, zone) : undefined;
  const text = (n: string, max: number): string => {
    const p = one(n);
    return p ? singleLine(unescapeText(p.value), max) : "";
  };
  const body = cleanBody(unescapeText(one("DESCRIPTION")?.value ?? ""));
  const title = text("SUMMARY", TITLE_MAX) || "(no title)";
  const location = text("LOCATION", FIELD_MAX);
  const org = one("ORGANIZER");
  // ORGANIZER: the CN display name only, never the address.
  const organizer = org?.params["CN"] ? singleLine(org.params["CN"], FIELD_MAX) : "";
  const attendees = props.filter((p) => p.name === "ATTENDEE").length;
  const uidRaw = singleLine(one("UID")?.value ?? "", UID_MAX);
  const uid = uidRaw || `nouid-${crypto.createHash("sha256").update(`${dtstart!.value}\u0000${title}`).digest("hex").slice(0, 16)}`;
  const exdates: IcsTime[] = [];
  for (const p of props.filter((x) => x.name === "EXDATE")) {
    for (const v of p.value.split(",")) {
      const t = parseTimeValue(v, p.params, zone);
      if (t) exdates.push(t);
    }
  }
  let rrule: IcsRrule | undefined;
  let rruleUnsupported = false;
  const rr = one("RRULE");
  if (rr) {
    const r = parseRrule(rr.value, zone);
    if (r.rule && !r.unsupported) rrule = r.rule;
    else {
      rruleUnsupported = true;
      warnings.add("a repeat rule this reader does not support was shown as its first occurrence only");
    }
  }
  let joinUrl: string | undefined;
  for (const n of ["URL", "X-GOOGLE-CONFERENCE", "X-MICROSOFT-SKYPETEAMSMEETINGURL"]) {
    const ok = safeJoinUrl(one(n)?.value.trim());
    if (ok) {
      joinUrl = ok;
      break;
    }
  }
  if (!joinUrl) {
    for (const m of `${location}\n${body}`.matchAll(/https:\/\/[^\s<>"')\]]{1,500}/g)) {
      const ok = safeJoinUrl(m[0], { knownHostOnly: true });
      if (ok) {
        joinUrl = ok;
        break;
      }
    }
  }
  return {
    uid,
    start,
    ...(end ? { end } : {}),
    ...(duration ? { duration } : {}),
    ...(recurrenceId ? { recurrenceId } : {}),
    ...(rrule ? { rrule } : {}),
    ...(rruleUnsupported ? { rruleUnsupported } : {}),
    exdates,
    cancelled: (one("STATUS")?.value.trim().toUpperCase() ?? "") === "CANCELLED",
    title,
    location,
    organizer,
    attendees,
    body,
    ...(joinUrl ? { joinUrl } : {}),
  };
}

/* -------------------------------- expansion -------------------------------- */

/** A wall-clock point an occurrence starts at: a local date + time of day in the series' zone. */
interface Wall {
  date: string;
  hms: string;
}

function wallOf(t: IcsTime): Wall {
  if ("date" in t) return { date: t.date, hms: "" };
  if ("utc" in t) {
    const iso = new Date(t.utc).toISOString();
    return { date: iso.slice(0, 10), hms: iso.slice(11, 19) };
  }
  const [date, hms] = t.wall.split("T") as [string, string];
  return { date, hms };
}

/** Rebuild an IcsTime of the same kind as `like` at wall `w`. */
function timeAt(like: IcsTime, w: Wall): IcsTime {
  if ("date" in like) return { date: w.date };
  if ("utc" in like) return { utc: Date.parse(`${w.date}T${w.hms}Z`) };
  if ("tz" in like) return { wall: `${w.date}T${w.hms}`, tz: like.tz };
  return { wall: `${w.date}T${w.hms}`, offsetMin: like.offsetMin };
}

/** The identity of an occurrence (for EXDATE / RECURRENCE-ID matching): a date, or an instant. */
function occKey(t: IcsTime, tz: string): string {
  return "date" in t ? t.date : String(instantOf(t, tz));
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}
function ymd(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** The dates in month y-m matching BYDAY (with ordinals) / BYMONTHDAY, or the anchor day. */
function monthDates(y: number, m: number, rule: IcsRrule, anchorDay: number): string[] {
  const dim = daysInMonth(y, m);
  let days: number[];
  if (rule.byMonthDay) {
    days = rule.byMonthDay.map((d) => (d > 0 ? d : dim + 1 + d)).filter((d) => d >= 1 && d <= dim);
  } else if (rule.byDay) {
    days = [];
    for (const [ord, wd] of rule.byDay) {
      const all: number[] = [];
      for (let d = 1; d <= dim; d++) if (weekdayOf(ymd(y, m, d)) === wd) all.push(d);
      if (ord === 0) days.push(...all);
      else {
        const pick = ord > 0 ? all[ord - 1] : all[all.length + ord];
        if (pick !== undefined) days.push(pick);
      }
    }
  } else {
    days = anchorDay <= dim ? [anchorDay] : [];
  }
  // BYMONTHDAY with BYDAY: both must match.
  if (rule.byMonthDay && rule.byDay) days = days.filter((d) => rule.byDay!.some(([, wd]) => weekdayOf(ymd(y, m, d)) === wd));
  return [...new Set(days)].sort((a, b) => a - b).map((d) => ymd(y, m, d));
}

/**
 * The start dates (local, in the series' own zone) of a recurring series,
 * in order, beginning with DTSTART itself, until COUNT / UNTIL / the cap or
 * past `lastDate`.
 */
function seriesDates(startDate: string, rule: IcsRrule, untilOk: (date: string) => boolean, lastDate: string): string[] {
  const out: string[] = [startDate];
  const seen = new Set(out);
  const [sy, sm, sd] = startDate.split("-").map(Number) as [number, number, number];
  const limit = Math.min(rule.count ?? Infinity, ICS_MAX_OCCURRENCES);
  const push = (d: string): boolean => {
    if (d <= startDate || seen.has(d)) return true;
    if (d > lastDate || !untilOk(d)) return false;
    if (rule.byMonth && !rule.byMonth.includes(Number(d.slice(5, 7)))) return true;
    seen.add(d);
    out.push(d);
    return out.length < limit;
  };
  // Every period is bounded: a rule that never matches stops at the period cap.
  const MAX_PERIODS = 5000;
  if (rule.freq === "DAILY") {
    for (let k = 1; k < MAX_PERIODS && out.length < limit; k++) {
      const d = addDays(startDate, k * rule.interval);
      if (d > lastDate || !untilOk(d)) break;
      if (rule.byMonthDay && !rule.byMonthDay.some((x) => (x > 0 ? x : daysInMonth(Number(d.slice(0, 4)), Number(d.slice(5, 7))) + 1 + x) === Number(d.slice(8, 10)))) continue;
      if (rule.byDay && !rule.byDay.some(([, wd]) => wd === weekdayOf(d))) continue;
      if (!push(d)) break;
    }
  } else if (rule.freq === "WEEKLY") {
    const monday = addDays(startDate, -(weekdayOf(startDate) - 1));
    const wds = rule.byDay ? [...new Set(rule.byDay.map(([, wd]) => wd))].sort((a, b) => a - b) : [weekdayOf(startDate)];
    outer: for (let k = 0; k < MAX_PERIODS && out.length < limit; k++) {
      const weekStart = addDays(monday, k * 7 * rule.interval);
      if (weekStart > lastDate) break;
      for (const wd of wds) {
        const d = addDays(weekStart, wd - 1);
        if (d <= startDate) continue;
        if (!push(d)) break outer;
      }
    }
  } else if (rule.freq === "MONTHLY") {
    outer: for (let k = 0; k < MAX_PERIODS && out.length < limit; k++) {
      const idx = sm - 1 + k * rule.interval;
      const y = sy + Math.floor(idx / 12);
      const m = (idx % 12) + 1;
      if (ymd(y, m, 1) > lastDate) break;
      for (const d of monthDates(y, m, rule, sd)) if (!push(d)) break outer;
    }
  } else {
    const months = rule.byMonth ?? [sm];
    outer: for (let k = 0; k < MAX_PERIODS && out.length < limit; k++) {
      const y = sy + k * rule.interval;
      if (ymd(y, 1, 1) > lastDate) break;
      for (const m of [...months].sort((a, b) => a - b)) {
        for (const d of monthDates(y, m, rule, sd)) if (!push(d)) break outer;
      }
    }
  }
  return out.slice(0, limit);
}

/** D18: our event id, the first 16 hex chars of sha256(sourceId \0 uid-or-key \0 occurrence key). */
export function hubId(sourceId: string, uid: string, occ: string): string {
  return crypto.createHash("sha256").update(`${sourceId}\u0000${uid}\u0000${occ}`).digest("hex").slice(0, 16);
}

/** The end of an occurrence that starts at `start`, using the master's DTEND or DURATION. */
function endFor(c: IcsComponent, start: IcsTime, tz: string): IcsTime {
  if ("date" in start) {
    let days = 1;
    if (c.end && "date" in c.end && "date" in c.start) days = Math.max(1, Math.round((Date.parse(c.end.date) - Date.parse(c.start.date)) / DAY_MS));
    else if (c.duration) days = Math.max(1, c.duration.days + Math.ceil(c.duration.ms / DAY_MS));
    return { date: addDays(start.date, days) };
  }
  const s = instantOf(start, tz);
  if (c.end && !("date" in c.end)) return { utc: s + Math.max(0, instantOf(c.end, tz) - instantOf(c.start, tz)) };
  if (c.duration) {
    // Nominal days on the wall clock, then the exact part.
    const w = wallOf(start);
    const dayShifted = timeAt(start, { date: addDays(w.date, c.duration.days), hms: w.hms });
    return { utc: instantOf(dayShifted, tz) + c.duration.ms };
  }
  return { utc: s };
}

function toEvent(c: IcsComponent, start: IcsTime, end: IcsTime, occ: string, ctx: { sourceId: string; layer: HubLayer; tz: string }): HubEvent {
  const allDay = "date" in start;
  const s = instantOf(start, ctx.tz);
  const e = Math.max(s, instantOf(end, ctx.tz));
  return {
    id: hubId(ctx.sourceId, c.uid, occ),
    sourceId: ctx.sourceId,
    layer: ctx.layer,
    kind: ctx.layer === "site" ? "site" : "event",
    title: c.title,
    start: s,
    end: e,
    allDay,
    ...(allDay && "date" in start ? { date: start.date, endDate: "date" in end ? end.date : addDays(start.date, 1) } : {}),
    location: c.location,
    organizer: c.organizer,
    attendees: c.attendees,
    body: c.body,
    ...(c.joinUrl ? { joinUrl: c.joinUrl } : {}),
  };
}

/**
 * Expand components into hub events overlapping [from, to). Cancelled
 * events and cancelled overrides are removed; EXDATEs remove occurrences;
 * a RECURRENCE-ID override replaces its occurrence (same id, so a sync
 * reports it as changed).
 */
export function expandIcs(components: IcsComponent[], opts: { sourceId: string; layer: HubLayer; from: number; to: number; tz: string }): { events: HubEvent[]; warnings: string[] } {
  const warnings = new Set<string>();
  const ctx = { sourceId: opts.sourceId, layer: opts.layer, tz: opts.tz };
  const masters = new Map<string, IcsComponent>();
  const overrides = new Map<string, IcsComponent[]>();
  for (const c of components) {
    if (c.recurrenceId) overrides.set(c.uid, [...(overrides.get(c.uid) ?? []), c]);
    else if (!masters.has(c.uid)) masters.set(c.uid, c);
  }
  const events: HubEvent[] = [];
  // Overlaps [from, to); a zero-length event counts when it starts inside.
  const inWindow = (ev: HubEvent): boolean => ev.start < opts.to && (ev.end > opts.from || (ev.end === ev.start && ev.start >= opts.from));
  // The last local date any occurrence could start on (a day of slack for zones).
  const lastDate = addDays(localDate(opts.to, "UTC"), 1);

  for (const [uid, m] of masters) {
    const ovs = overrides.get(uid) ?? [];
    if (m.cancelled) continue;
    const byKey = new Map(ovs.map((o) => [occKey(o.recurrenceId!, opts.tz), o]));
    const ex = new Set(m.exdates.map((t) => occKey(t, opts.tz)));
    let starts: IcsTime[];
    if (m.rrule && !m.rruleUnsupported) {
      const w0 = wallOf(m.start);
      const until = m.rrule.until;
      const untilOk = (date: string): boolean => {
        if (!until) return true;
        const cand = timeAt(m.start, { date, hms: w0.hms });
        if ("date" in until) return date <= until.date;
        return instantOf(cand, opts.tz) <= instantOf(until, opts.tz);
      };
      const dates = seriesDates(w0.date, m.rrule, untilOk, lastDate);
      if (dates.length >= ICS_MAX_OCCURRENCES) warnings.add(`a repeating event has more than ${ICS_MAX_OCCURRENCES} occurrences; the rest were skipped`);
      starts = dates.map((d) => timeAt(m.start, { date: d, hms: w0.hms }));
    } else starts = [m.start];

    for (const st of starts) {
      const key = occKey(st, opts.tz);
      if (ex.has(key)) continue;
      const ov = byKey.get(key);
      if (ov) {
        byKey.delete(key);
        if (ov.cancelled) continue;
        const ovEnd = ov.end ?? endFor(m, ov.start, opts.tz);
        const ev = toEvent(ov, ov.start, ovEnd, key, ctx);
        if (inWindow(ev)) events.push(ev);
        continue;
      }
      const ev = toEvent(m, st, endFor(m, st, opts.tz), key, ctx);
      if (inWindow(ev)) events.push(ev);
    }
    // An override for an occurrence the rule did not generate (moved in from elsewhere) still shows.
    for (const [key, ov] of byKey) {
      if (ov.cancelled) continue;
      const ev = toEvent(ov, ov.start, ov.end ?? endFor(m, ov.start, opts.tz), key, ctx);
      if (inWindow(ev)) events.push(ev);
    }
  }
  // Overrides whose master is not in the feed: shown as single events.
  for (const [uid, ovs] of overrides) {
    if (masters.has(uid)) continue;
    for (const ov of ovs) {
      if (ov.cancelled) continue;
      const key = occKey(ov.recurrenceId!, opts.tz);
      const ev = toEvent(ov, ov.start, ov.end ?? endFor(ov, ov.start, opts.tz), key, ctx);
      if (inWindow(ev)) events.push(ev);
    }
  }
  events.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
  return { events, warnings: [...warnings] };
}
