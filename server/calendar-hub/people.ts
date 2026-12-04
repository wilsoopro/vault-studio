/**
 * server/calendar-hub/people.ts — the People layer (D11, D5): a consented
 * roster CSV in the vault turned into all-day birthday and anniversary
 * events.
 *
 *   name,birthday,anniversary,consent        (header, any case; `team` and
 *   Sam Example,--03-14,15 Jun,yes            other columns are ignored)
 *
 * Privacy decisions:
 *  - consent is read FIRST. Only yes / y / true / 1 counts; anything else is
 *    no, and the row is dropped before its name or dates are looked at, so a
 *    person who has not agreed is never stored, logged or warned about;
 *  - day and month only. A year in a cell is dropped and never stored; the
 *    warning names the row number, never the cell, so the year cannot reach
 *    the store through a warning either;
 *  - a numeric date such as 14/03 is refused as ambiguous (14 March or
 *    3 April), never guessed;
 *  - warnings name row numbers, never people;
 *  - the name is single-lined and capped at 80 characters (the file is
 *    someone's typing: data only, rendered as text).
 *
 * A 29 February date shows on 28 February in non-leap years (birthdayDate).
 */
import type { HubEvent } from "../../shared/calendar-hub.js";
import { birthdayDate } from "../../shared/calendar-hub.js";
import type { HubLayer } from "../../shared/types.js";
import { singleLine } from "../brief/mail.js";
import { addDays, dayStart, localDate } from "../zone.js";
import { hubId } from "./ics.js";

export const ROSTER_MAX_ROWS = 500;
export const ROSTER_NAME_MAX = 80;
/** Largest roster file read (bytes). */
export const ROSTER_MAX_BYTES = 1024 * 1024;

export interface DayMonth {
  day: number;
  month: number;
}
export interface RosterPerson {
  name: string;
  birthday?: DayMonth;
  anniversary?: DayMonth;
}
export type RosterResult = { people: RosterPerson[]; skipped: number; warnings: string[] } | { error: string };

const CONSENT_YES = new Set(["yes", "y", "true", "1"]);
const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
/** Days in each month, with February at 29 (the date recurs, so 29 Feb is allowed). */
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** Split CSV text into rows of cells (RFC 4180 quoting: "a, b" and "" for a quote). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const s = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
      continue;
    }
    if (c === '"' && cell.trim() === "") {
      cell = "";
      quoted = true;
    } else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((x) => x.trim() !== ""));
}

type DateCell = { value: DayMonth; yearDropped: boolean } | { problem: "ambiguous" | "unreadable" | "no-such-day" } | undefined;

function dayMonth(day: number, month: number, yearDropped: boolean): DateCell {
  if (!(month >= 1 && month <= 12) || !(day >= 1 && day <= MONTH_DAYS[month - 1]!)) return { problem: "no-such-day" };
  return { value: { day, month }, yearDropped };
}

/**
 * One date cell: `--MM-DD`, `YYYY-MM-DD` (the year dropped), or a day and an
 * English month name (`14 Mar`, `14 March`, `Mar 14`, `14th March`, with an
 * optional year that is dropped). Empty = no date. Numeric d/m forms are
 * refused as ambiguous.
 */
export function parseDayMonth(raw: string): DateCell {
  const s = raw.trim().replace(/\s+/g, " ");
  if (s === "") return undefined;
  let m = /^--(\d{2})-?(\d{2})$/.exec(s);
  if (m) return dayMonth(Number(m[2]), Number(m[1]), false);
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return dayMonth(Number(m[3]), Number(m[2]), true);
  if (/^\d{1,4}[/.\-]\d{1,2}([/.\-]\d{1,4})?$/.test(s)) return { problem: "ambiguous" };
  const year = "(?:,? (\\d{4}))?";
  m = new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)? (?:of )?([a-z]+)\\.?${year}$`, "i").exec(s);
  if (m && MONTHS[m[2]!.toLowerCase()]) return dayMonth(Number(m[1]), MONTHS[m[2]!.toLowerCase()]!, m[3] !== undefined);
  m = new RegExp(`^([a-z]+)\\.? (\\d{1,2})(?:st|nd|rd|th)?${year}$`, "i").exec(s);
  if (m && MONTHS[m[1]!.toLowerCase()]) return dayMonth(Number(m[2]), MONTHS[m[1]!.toLowerCase()]!, m[3] !== undefined);
  return { problem: "unreadable" };
}

const PROBLEM_TEXT: Record<"ambiguous" | "unreadable" | "no-such-day", string> = {
  ambiguous: "is a numeric date that could be read two ways (day/month or month/day); write it as a day and month name (14 Mar) or --MM-DD",
  unreadable: "is not a date Studio reads; write it as --MM-DD (e.g. --03-14) or a day and month (14 Mar)",
  "no-such-day": "is not a real day of the year",
};

/** Read a roster CSV (D11). Rows without consent are dropped before anything else. */
export function parseRoster(csv: string): RosterResult {
  const rows = parseCsv(csv);
  const header = rows[0];
  if (!header) return { error: "the roster file is empty: its first line must be the header name,birthday,anniversary,consent" };
  const cols = header.map((h) => h.trim().toLowerCase());
  const at = (name: string): number => cols.indexOf(name);
  const iName = at("name");
  const iConsent = at("consent");
  const iBirthday = at("birthday");
  const iAnniversary = at("anniversary");
  if (iName < 0 || iConsent < 0 || (iBirthday < 0 && iAnniversary < 0)) {
    return { error: "the roster's first line must be the header name,birthday,anniversary,consent (a team column is allowed)" };
  }
  const warnings: string[] = [];
  const people: RosterPerson[] = [];
  let skipped = 0;
  let data = rows.slice(1);
  if (data.length > ROSTER_MAX_ROWS) {
    warnings.push(`the roster has more than ${ROSTER_MAX_ROWS} rows; only the first ${ROSTER_MAX_ROWS} were read`);
    data = data.slice(0, ROSTER_MAX_ROWS);
  }
  const yearRows: number[] = [];
  data.forEach((row, i) => {
    const line = i + 2;
    // Consent first: without it, nothing else in the row is read.
    if (!CONSENT_YES.has((row[iConsent] ?? "").trim().toLowerCase())) {
      skipped++;
      return;
    }
    const name = singleLine(row[iName] ?? "", ROSTER_NAME_MAX);
    if (!name) {
      warnings.push(`row ${line}: no name; the row was skipped`);
      return;
    }
    const person: RosterPerson = { name };
    for (const [field, idx] of [["birthday", iBirthday], ["anniversary", iAnniversary]] as const) {
      if (idx < 0) continue;
      const cell = parseDayMonth(row[idx] ?? "");
      if (!cell) continue;
      if ("problem" in cell) {
        warnings.push(`row ${line}: the ${field} ${PROBLEM_TEXT[cell.problem]}`);
        continue;
      }
      if (cell.yearDropped && !yearRows.includes(line)) yearRows.push(line);
      person[field] = { day: cell.value.day, month: cell.value.month };
    }
    if (!person.birthday && !person.anniversary) {
      warnings.push(`row ${line}: no birthday or anniversary Studio could read; the row was skipped`);
      return;
    }
    people.push(person);
  });
  if (yearRows.length) {
    warnings.push(`row${yearRows.length === 1 ? "" : "s"} ${yearRows.slice(0, 20).join(", ")}: a year was dropped (Studio keeps day and month only and never stores the year); please remove it from the file`);
  }
  if (skipped) warnings.push(`${skipped} row${skipped === 1 ? "" : "s"} without consent ${skipped === 1 ? "was" : "were"} skipped`);
  return { people, skipped, warnings: warnings.slice(0, 20) };
}

/**
 * All-day birthday and anniversary events overlapping [from, to) in `tz`.
 * Ids are stable per person, kind and date, so a re-sync of the same file
 * reports no change.
 */
export function expandPeople(people: RosterPerson[], opts: { sourceId: string; layer: HubLayer; from: number; to: number; tz: string }): HubEvent[] {
  const firstYear = Number(localDate(opts.from, opts.tz).slice(0, 4));
  const lastYear = Number(localDate(Math.max(opts.from, opts.to - 1), opts.tz).slice(0, 4));
  const seen = new Map<string, number>();
  const out: HubEvent[] = [];
  for (const p of people) {
    // Two rows with one name get distinct ids.
    const n = (seen.get(p.name) ?? 0) + 1;
    seen.set(p.name, n);
    const who = n === 1 ? p.name : `${p.name}#${n}`;
    for (const kind of ["birthday", "anniversary"] as const) {
      const dm = p[kind];
      if (!dm) continue;
      for (let y = firstYear; y <= lastYear; y++) {
        const date = birthdayDate(y, dm.month, dm.day);
        const endDate = addDays(date, 1);
        const start = dayStart(date, opts.tz);
        const end = dayStart(endDate, opts.tz);
        if (!(start < opts.to && end > opts.from)) continue;
        out.push({
          id: hubId(opts.sourceId, `${kind}:${who}`, date),
          sourceId: opts.sourceId,
          layer: opts.layer,
          kind,
          title: `${kind === "birthday" ? "Birthday" : "Anniversary"}: ${p.name}`,
          start,
          end,
          allDay: true,
          date,
          endDate,
          location: "",
          organizer: "",
          attendees: 0,
          body: "",
        });
      }
    }
  }
  return out.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
}
