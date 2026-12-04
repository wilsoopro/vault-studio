/**
 * lib/util.mjs — small shared helpers: money in integer cents, Australian
 * date parsing, month arithmetic and ids. No dependencies beyond node:crypto.
 */
import { randomBytes } from "node:crypto";

/** A short random id (12 url-safe characters, 72 bits). */
export function newId() {
  return randomBytes(9).toString("base64url");
}

/** An error whose message is safe to show to the user (status + code for the route layer). */
export class UserError extends Error {
  constructor(status, code, message, extra) {
    super(message);
    this.status = status;
    this.code = code;
    this.expose = true;
    if (extra) this.extra = extra;
  }
}

/**
 * Parse a bank amount into integer cents, or null when the text is not an amount.
 * Handles "$1,234.56", "-12.50", "+3.00", "(12.50)", "12.50 DR", "12.50 CR", "12.50-",
 * a unicode minus and an "AUD"/"A$" marker.
 */
export function parseAmountToCents(raw) {
  if (raw === null || raw === undefined) return null;
  let s = String(raw).trim();
  if (s === "") return null;
  let negative = false;
  s = s.replace(/[\u2212\u2012\u2013\u2014]/g, "-");
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1).trim();
  }
  const suffix = s.match(/\s*\b(DR|CR)$/i);
  if (suffix) {
    if (suffix[1].toUpperCase() === "DR") negative = !negative;
    s = s.slice(0, suffix.index).trim();
  }
  s = s.replace(/^A\$/i, "").replace(/\bAUD\b/gi, "").replace(/[$\s,]/g, "");
  if (s.startsWith("+")) s = s.slice(1);
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1);
  }
  if (s.endsWith("-")) {
    negative = !negative;
    s = s.slice(0, -1);
  }
  if (s.startsWith("$")) s = s.slice(1);
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(s)) return null;
  const cents = Math.round(Number.parseFloat(s) * 100);
  if (!Number.isFinite(cents) || Math.abs(cents) > 1e13) return null;
  return negative && cents !== 0 ? -cents : cents;
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

function pad2(n) {
  return String(n).padStart(2, "0");
}

function fullYear(y) {
  if (y >= 100) return y;
  return y < 70 ? 2000 + y : 1900 + y;
}

/** "YYYY-MM-DD" for a real calendar date, else null. */
export function isoDate(y, m, d) {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (y < 1970 || y > 2100 || m < 1 || m > 12 || d < 1) return null;
  if (d > daysInMonthYM(y, m)) return null;
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

export function daysInMonthYM(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/**
 * The numeric parts of a slash/dash/dot date ("05/11/2026", "5-11-26", "2026.11.05"),
 * or null. Used both to parse and to work out the day/month order of a column.
 */
export function numericDateParts(raw) {
  const s = String(raw ?? "").trim().replace(/'/g, "/");
  const m = s.match(/^(\d{1,4})[/\-.](\d{1,2})[/\-.](\d{1,4})(?:[ T].*)?$/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[1].length, m[3].length];
}

/**
 * Parse a date as banks print it. `order` resolves d/m vs m/d for numeric dates
 * ("dmy" is the Australian default). Returns "YYYY-MM-DD" or null.
 */
export function parseDate(raw, order = "dmy") {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (s === "") return null;
  const parts = numericDateParts(s);
  if (parts) {
    const [a, b, c, aLen] = parts;
    if (aLen === 4) return isoDate(a, b, c); // YYYY-MM-DD
    if (order === "mdy") return isoDate(fullYear(c), a, b);
    return isoDate(fullYear(c), b, a);
  }
  // "05 Nov 2026", "5-Nov-26", "Tue 05 Nov 2026", "5 November 2026"
  let m = s.match(/^(?:[A-Za-z]{3,9},?\s+)?(\d{1,2})[\s\-/]+([A-Za-z]{3,9})\.?[\s\-/,]+(\d{2,4})(?:\s.*)?$/);
  if (m) {
    const mon = MONTHS[m[2].toLowerCase().slice(0, 4)] ?? MONTHS[m[2].toLowerCase().slice(0, 3)];
    if (mon) return isoDate(fullYear(Number(m[3])), mon, Number(m[1]));
  }
  // "Nov 5, 2026", "November 05 2026"
  m = s.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{2,4})(?:\s.*)?$/);
  if (m) {
    const mon = MONTHS[m[1].toLowerCase().slice(0, 4)] ?? MONTHS[m[1].toLowerCase().slice(0, 3)];
    if (mon) return isoDate(fullYear(Number(m[3])), mon, Number(m[2]));
  }
  // Compact "20261105" (OFX style) as a last resort.
  m = s.match(/^(\d{4})(\d{2})(\d{2})/);
  if (m) return isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
  return null;
}

/** Decide d/m vs m/d for a set of numeric date strings. Australian banks are d/m. */
export function detectDateOrder(values) {
  let dmyOnly = 0;
  let mdyOnly = 0;
  for (const v of values) {
    const p = numericDateParts(v);
    if (!p || p[3] === 4) continue;
    if (p[0] > 12 && p[1] <= 12) dmyOnly++;
    if (p[1] > 12 && p[0] <= 12) mdyOnly++;
  }
  return mdyOnly > 0 && dmyOnly === 0 ? "mdy" : "dmy";
}

/** Local calendar date of a Date (the server's time zone) as YYYY-MM-DD. */
export function localDate(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function monthOf(date) {
  return date.slice(0, 7);
}

/** Shift a "YYYY-MM" key by n months. */
export function addMonths(key, n) {
  const [y, m] = key.split("-").map(Number);
  const idx = y * 12 + (m - 1) + n;
  return `${Math.floor(idx / 12)}-${pad2((idx % 12) + 1)}`;
}

export function daysInMonth(key) {
  const [y, m] = key.split("-").map(Number);
  return daysInMonthYM(y, m);
}

/** Whole days from date a to date b (both YYYY-MM-DD). */
export function dayDiff(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export function addDays(date, n) {
  const t = Date.parse(`${date}T00:00:00Z`) + n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/** Collapse whitespace and strip control characters from text read out of a file. */
export function cleanText(raw, max = 300) {
  return String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export function median(values) {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const ACRONYMS = new Set(["ATM", "ATO", "BWS", "IGA", "KFC", "AGL", "TPG", "NRMA", "AAMI", "HCF", "HBF", "NIB", "AHM", "RAC", "RACV", "RACQ", "BCF", "JB", "BP", "EG", "OTR", "NAB", "ANZ", "BOQ", "ING", "AMP", "HSBC", "IMB", "MLC", "QBE", "GIO", "TAB", "UWA", "ECU", "TAFE", "NBN", "BPAY", "IKEA", "ALDI", "CBA", "AU", "WA", "NSW", "VIC", "QLD", "SA", "NT", "ACT", "TAS", "PTY", "LTD", "DJ", "HJ", "PC"]);

/** "Woolworths Perth" from "WOOLWORTHS PERTH"; known short names stay capitals (BP, ATM, JB Hi-Fi). */
export function titleCase(s) {
  return String(s)
    .split(" ")
    .filter(Boolean)
    .map((w) => {
      const upper = w.toUpperCase();
      if (ACRONYMS.has(upper.replace(/[^A-Z]/g, ""))) return upper;
      const lower = w.toLowerCase();
      return lower.replace(/(^|[-'&./])([a-z])/g, (_m, sep, ch) => sep + ch.toUpperCase());
    })
    .join(" ");
}
