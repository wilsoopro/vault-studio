/**
 * server/calendar/events.ts — read a calendar MCP tool's reply into a small,
 * safe event list for the Calendar view (wave 5, #13).
 *
 * Calendar MCP servers answer in different shapes (Microsoft Graph's `value`
 * array with `start.dateTime` + `timeZone`, flat `{title, start, end}` lists,
 * Google's `items` with `summary` and `start.date` for all-day events, …),
 * so the reader accepts the common field names and nothing else.
 *
 * Security decisions — every byte here was written by someone else (anyone
 * can send you an invitation):
 *  - text fields are SINGLE-LINED (the body keeps its newlines) and stripped
 *    of control and bidi characters, then length-capped; the list is capped
 *    to calendar.maxEvents;
 *  - the reply itself is size-capped before it is parsed;
 *  - attendee names and addresses are NOT kept, only how many there are;
 *  - each event gets OUR id (a hash), never the calendar's, so nothing the
 *    calendar supplied is used as a key or a path. The calendar's own id is
 *    kept separately as `sourceId`, for display and tracing only;
 *  - a meeting join link is kept only when it is a safe https URL
 *    (safeJoinUrl): no credentials, no port, no IP host, no whitespace or
 *    control characters, bounded. A link in structured fields (onlineMeeting,
 *    conferenceData, …) may be any such host; a link found by scanning the
 *    notes/location must be on a known meeting host. The UI opens it only on
 *    a click, with noopener.
 */
import crypto from "node:crypto";
import type { CalendarEvent } from "../../shared/types.js";
import { extractJson, singleLine } from "../brief/mail.js";
import { dayStart, wallToUtc } from "../zone.js";
import { isValidTimeZone } from "../../shared/types.js";

/** Largest tool reply parsed (characters). */
export const MAX_REPLY_CHARS = 2 * 1024 * 1024;
export const TITLE_MAX = 300;
export const BODY_MAX = 2000;
const FIELD_MAX = 200;

// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

function obj(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}
function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

/** Multi-line text with control characters removed (newlines kept), HTML tags dropped, capped. */
export function cleanBody(s: string): string {
  return s
    .replace(/\r\n?/g, "\n")
    .replace(/<[^>]{0,500}>/g, " ")
    .replace(CONTROL_RE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, BODY_MAX);
}

/** An event time: an ISO string, Graph {dateTime, timeZone}, or {date} (all-day). */
function parseTime(v: unknown, tz: string): { ts: number; allDay: boolean } | undefined {
  if (typeof v === "string") {
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return { ts: dayStart(v, tz), allDay: true };
    const t = Date.parse(v);
    return Number.isNaN(t) ? undefined : { ts: t, allDay: false };
  }
  const o = obj(v);
  if (!o) return undefined;
  const date = str(o["date"]);
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) return { ts: dayStart(date, tz), allDay: true };
  const dt = str(o["dateTime"]);
  if (!dt) return undefined;
  // An explicit offset or Z wins; otherwise the wall time is in `timeZone`
  // (Graph). A zone this runtime does not know (e.g. a Windows zone name)
  // is read as UTC.
  if (/([zZ]|[+-]\d\d:?\d\d)$/.test(dt)) {
    const t = Date.parse(dt);
    return Number.isNaN(t) ? undefined : { ts: t, allDay: false };
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(dt);
  if (!m) return undefined;
  const zone = str(o["timeZone"]);
  const z = zone && isValidTimeZone(zone) ? zone : "UTC";
  return { ts: wallToUtc(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), z), allDay: false };
}

/** "Name <addr>" | {emailAddress:{name}} | {name,email} | {displayName} → a display name only. */
function personName(v: unknown): string {
  if (typeof v === "string") {
    const m = /^\s*"?([^"<]*?)"?\s*<[^>]*>\s*$/.exec(v);
    return singleLine(m ? m[1]! : v, FIELD_MAX);
  }
  const o = obj(v);
  if (!o) return "";
  const inner = obj(o["emailAddress"]) ?? o;
  return singleLine(str(inner["name"]) ?? str(inner["displayName"]) ?? str(inner["address"]) ?? str(inner["email"]) ?? "", FIELD_MAX);
}
/** The Calendar Hub reuses the display-name reader for ICS organisers. */
export { personName as displayNameOf };

function locationOf(v: unknown): string {
  if (typeof v === "string") return singleLine(v, FIELD_MAX);
  const o = obj(v);
  return o ? singleLine(str(o["displayName"]) ?? str(o["name"]) ?? "", FIELD_MAX) : "";
}

const JOIN_URL_MAX = 1000;
/** Hosts trusted when a link is merely found in free text. */
const MEETING_HOST_RE = /(^|\.)(teams\.microsoft\.com|teams\.live\.com|zoom\.us|zoomgov\.com|meet\.google\.com|webex\.com|gotomeeting\.com|chime\.aws)$/i;

/** A safe https meeting URL (normalised), or undefined. */
export function safeJoinUrl(v: unknown, opts: { knownHostOnly?: boolean } = {}): string | undefined {
  if (typeof v !== "string") return undefined;
  const raw = v.trim();
  if (raw.length === 0 || raw.length > JOIN_URL_MAX || /[\s\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF<>"'`\\]/.test(raw)) return undefined;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return undefined;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return undefined;
  const host = u.hostname.toLowerCase();
  if (!host.includes(".") || /^[\d.]+$/.test(host) || host.includes(":") || host.startsWith("[") || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return undefined;
  if (/xn--/.test(host) || /[^a-z0-9.-]/.test(host)) return undefined;
  if (opts.knownHostOnly && !MEETING_HOST_RE.test(host)) return undefined;
  return u.href;
}

function joinUrlOf(o: Record<string, unknown>, body: string): string | undefined {
  const om = obj(o["onlineMeeting"]);
  const cd = obj(o["conferenceData"]);
  const entry = Array.isArray(cd?.["entryPoints"]) ? (cd!["entryPoints"] as unknown[]).map(obj).find((e) => e && (e["entryPointType"] === "video" || e["entryPointType"] === undefined)) : undefined;
  const structured = [om?.["joinUrl"], o["onlineMeetingUrl"], o["joinUrl"], o["hangoutLink"], entry?.["uri"], o["meetingUrl"]];
  for (const c of structured) {
    const ok = safeJoinUrl(c);
    if (ok) return ok;
  }
  const loc = obj(o["location"]);
  const text = `${typeof o["location"] === "string" ? o["location"] : str(loc?.["displayName"]) ?? ""}\n${body}`;
  for (const m of text.matchAll(/https:\/\/[^\s<>"')\]]{1,500}/g)) {
    const ok = safeJoinUrl(m[0], { knownHostOnly: true });
    if (ok) return ok;
  }
  return undefined;
}

function bodyOf(o: Record<string, unknown>): string {
  const body = o["body"];
  if (typeof body === "string") return cleanBody(body);
  const b = obj(body);
  const content = b ? str(b["content"]) : undefined;
  return cleanBody(content ?? str(o["bodyPreview"]) ?? str(o["description"]) ?? str(o["notes"]) ?? "");
}

/** Free / busy from Graph's `showAs` or a `status` field ("Free", "Busy", "Tentative"). */
function showAsOf(o: Record<string, unknown>): { showAs?: NonNullable<CalendarEvent["showAs"]> } {
  const v = (str(o["showAs"]) ?? str(o["status"]) ?? "").toLowerCase();
  if (!v) return {};
  if (v === "free" || v === "busy" || v === "tentative") return { showAs: v };
  if (v === "oof" || v === "outofoffice" || v === "away") return { showAs: "oof" };
  return { showAs: "other" };
}

/** The event array inside a reply: a bare array, or under value / events / items / data. */
function eventArray(parsed: unknown): unknown[] | undefined {
  if (Array.isArray(parsed)) return parsed;
  const o = obj(parsed);
  if (!o) return undefined;
  for (const k of ["value", "events", "items", "data"]) if (Array.isArray(o[k])) return o[k] as unknown[];
  return undefined;
}

/**
 * Parse a calendar tool reply. `server` salts our ids so two calendars never
 * collide. Events without a readable start are dropped; a missing end is
 * the start (a zero-length event). Returns an error string for an unreadable
 * reply.
 */
export function parseCalendarReply(raw: string, opts: { server: string; tz: string; max: number }): { events: (CalendarEvent)[]; dropped: number; truncated: boolean } | { error: string } {
  if (raw.length > MAX_REPLY_CHARS) return { error: `the calendar tool answered with more than ${MAX_REPLY_CHARS} characters` };
  // Some calendar tools wrap their answer in <untrusted_content_…> markers plus
  // a trailing warning, so take the first JSON value rather than the whole text.
  const parsed = extractJson(raw);
  if (parsed === undefined) return { error: "the calendar tool's answer is not JSON" };
  const list = eventArray(parsed);
  if (!list) return { error: "the calendar tool's answer has no event list (value, events or items)" };
  const events: (CalendarEvent)[] = [];
  let dropped = 0;
  for (const item of list) {
    if (events.length >= opts.max) break;
    const o = obj(item);
    // An all-day entry is a calendar date, not an instant: some calendar tools
    // send it as the organiser's midnight ("2026-11-02T00:00:00+11:00"), which
    // is the evening before in a zone further west. Its own date part is the day.
    const allDayFlag = o?.["isAllDay"] === true;
    const asDate = (v: unknown): unknown => (allDayFlag && typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) ? v.slice(0, 10) : v);
    const start = o ? parseTime(asDate(o["start"]), opts.tz) : undefined;
    if (!o || !start) {
      dropped++;
      continue;
    }
    const end = parseTime(asDate(o["end"]), opts.tz);
    const title = singleLine(str(o["subject"]) ?? str(o["title"]) ?? str(o["summary"]) ?? "(no title)", TITLE_MAX) || "(no title)";
    const theirId = singleLine(str(o["id"]) ?? str(o["iCalUId"]) ?? "", FIELD_MAX);
    const id = crypto.createHash("sha256").update(`${opts.server}\u0000${theirId}\u0000${start.ts}\u0000${title}`).digest("hex").slice(0, 16);
    const body = bodyOf(o);
    const joinUrl = joinUrlOf(o, body);
    const sourceId = theirId;
    const ev: CalendarEvent = {
      id,
      title,
      start: start.ts,
      end: Math.max(start.ts, end?.ts ?? start.ts),
      allDay: start.allDay || o["isAllDay"] === true,
      location: locationOf(o["location"]),
      organizer: personName(o["organizer"]),
      attendees: Array.isArray(o["attendees"]) ? o["attendees"].length : 0,
      body,
      ...(sourceId ? { sourceId } : {}),
      ...(joinUrl ? { joinUrl } : {}),
      ...(o["isCanceled"] === true || o["isCancelled"] === true ? { canceled: true } : {}),
      ...showAsOf(o),
    };
    events.push(ev);
  }
  return { events, dropped, truncated: list.length > events.length + dropped };
}
