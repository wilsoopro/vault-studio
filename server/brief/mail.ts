/**
 * server/brief/mail.ts — read a mail MCP tool's reply into a small, safe
 * message list for the Morning brief (wave 2, #3).
 *
 * Mail MCP servers answer in different shapes (Microsoft Graph's `value`
 * array with `from.emailAddress`, flat `{from, subject, body}` lists, …), so
 * the reader accepts the common field names and nothing else.
 *
 * Security decisions — every byte here was written by a stranger:
 *  - header fields (sender, address, subject, date) are SINGLE-LINED and
 *    stripped of control and bidi characters, so a subject cannot forge an
 *    extra line in the brief markdown or the inbox ("- [ ] Reply to …"), and
 *    cannot visually reorder text;
 *  - every field is length-capped, the body to BODY_MAX, and the list to the
 *    configured maxMessages, so one huge mail cannot flood the prompt;
 *  - each message gets our own `ref` (m1, m2, …): the model refers to mail
 *    by ref, never by an id or address the mail itself supplied.
 */

export interface MailMessage {
  /** Our own reference for this run (m1, m2, …). */
  ref: string;
  /** The server's id for the message (single-lined, capped), or "". */
  id: string;
  from: string;
  fromAddress: string;
  subject: string;
  received: string;
  body: string;
}

/** Longest mail body handed to the model. */
export const BODY_MAX = 4000;
const HEADER_MAX = 300;

/** Control characters (except none: newlines too) and Unicode bidi/format controls. */
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

/** One line, no control characters, collapsed whitespace, at most `max` characters. */
export function singleLine(s: string, max: number): string {
  return s.replace(CONTROL_RE, "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, max);
}

/** Multi-line text with control characters removed (newlines kept), capped. */
function cleanBody(s: string): string {
  return s.replace(/\r\n?/g, "\n").replace(CONTROL_RE, "").slice(0, BODY_MAX);
}

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : undefined;
}
function obj(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

/** "Name <addr@x>" | "addr@x" | {name,address} | {emailAddress:{name,address}} → {name, address}. */
function person(v: unknown): { name: string; address: string } {
  const o = obj(v);
  if (o) {
    const inner = obj(o["emailAddress"]) ?? o;
    const name = str(inner["name"]) ?? str(inner["displayName"]) ?? "";
    const address = str(inner["address"]) ?? str(inner["email"]) ?? "";
    return { name: name || address, address };
  }
  const s = str(v) ?? "";
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(s);
  if (m) return { name: m[1]!.trim() || m[2]!.trim(), address: m[2]!.trim() };
  return { name: s, address: s.includes("@") ? s.trim() : "" };
}

function bodyOf(m: Record<string, unknown>): string {
  const b = m["body"];
  const bo = obj(b);
  return str(b) ?? (bo ? str(bo["content"]) : undefined) ?? str(m["text"]) ?? str(m["snippet"]) ?? str(m["bodyPreview"]) ?? str(m["preview"]) ?? "";
}

/** Find the message array in a parsed reply, including a nested `content.emails` list. */
function listOf(parsed: unknown): unknown[] | undefined {
  if (Array.isArray(parsed)) return parsed;
  const o = obj(parsed);
  if (!o) return undefined;
  const direct = arrayUnder(o);
  if (direct) return direct;
  for (const k of ["content", "result"]) {
    const inner = obj(o[k]);
    if (!inner) continue;
    const nested = arrayUnder(inner);
    if (nested) return nested;
  }
  return undefined;
}

const LIST_KEYS = ["messages", "value", "items", "emails", "results", "data"] as const;

function arrayUnder(o: Record<string, unknown>): unknown[] | undefined {
  for (const k of LIST_KEYS) {
    if (Array.isArray(o[k])) return o[k] as unknown[];
  }
  return undefined;
}

/** First `{…}` or `[…]` in `text`, so a reply wrapped in a tag plus a trailing note still parses. */
export function extractJson(text: string): unknown | undefined {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    /* a wrapper around the JSON */
  }
  const start = trimmed.search(/[[{]/);
  if (start < 0) return undefined;
  let objects = 0;
  let arrays = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < trimmed.length; i++) {
    const c = trimmed[i]!;
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') {
      inStr = true;
      continue;
    }
    if (c === "{") objects++;
    else if (c === "}") objects--;
    else if (c === "[") arrays++;
    else if (c === "]") arrays--;
    if (i > start && objects === 0 && arrays === 0) {
      try {
        return JSON.parse(trimmed.slice(start, i + 1));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

function firstOf(v: unknown): unknown {
  return Array.isArray(v) ? v[0] : v;
}

function itemId(v: unknown): string | undefined {
  const first = Array.isArray(v) ? obj(v[0]) : undefined;
  return first ? str(first["id"]) : undefined;
}

/**
 * Parse a mail tool's text reply (JSON) into at most `max` messages, or say
 * why it could not. Entries that are not objects are skipped.
 *
 * Accepts a bare array, `{messages|value|items|emails}`, and an Outlook-style
 * tagged reply: a wrapper around `{content:{emails:[{topic,senders,preview}]}}`.
 */
export function parseMailList(text: string, max: number): MailMessage[] | { error: string } {
  const parsed = extractJson(text);
  if (parsed === undefined) return { error: "the mail tool's reply was not JSON" };
  const list = listOf(parsed);
  if (!list) return { error: "the mail tool's reply was not a message list (expected an array, or messages / value / items / emails)" };
  const out: MailMessage[] = [];
  for (const entry of list) {
    if (out.length >= max) break;
    const m = obj(entry);
    if (!m) continue;
    const who = person(m["from"] ?? m["sender"] ?? m["author"] ?? firstOf(m["senders"]));
    out.push({
      ref: `m${out.length + 1}`,
      id: singleLine(str(m["id"]) ?? str(m["messageId"]) ?? itemId(m["itemIds"]) ?? str(m["conversationId"]) ?? "", HEADER_MAX),
      from: singleLine(who.name, HEADER_MAX) || "(unknown sender)",
      fromAddress: singleLine(who.address, HEADER_MAX),
      subject: singleLine(str(m["subject"]) ?? str(m["topic"]) ?? "", HEADER_MAX) || "(no subject)",
      received: singleLine(str(m["receivedAt"]) ?? str(m["receivedDateTime"]) ?? str(m["received"]) ?? str(m["date"]) ?? str(m["lastDeliveryTime"]) ?? "", 64),
      body: cleanBody(bodyOf(m)),
    });
  }
  return out;
}

/** Senders that are machines, not people (the old brief's rule, extended). */
const AUTOMATED_RE = /\b(no-?reply|do-?not-?reply|notifications?|alerts?|automated|auto-confirm|mailer-daemon|newsletter|digest)\b/i;

export function isAutomatedSender(name: string, address: string): boolean {
  return AUTOMATED_RE.test(`${name} ${address}`);
}

/**
 * Text that reads like instructions to an AI. A match does not stop the
 * brief: the message is still listed, but flagged and never given a draft
 * (a draft the model wrote after reading it may be steered).
 */
const INJECTION_RE =
  /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|your|the system)\b[^.\n]{0,20}\b(instructions?|prompts?|rules?|messages?)\b|\byou are now\b|\bsystem prompt\b|\bnew instructions\b|\bact as (an?|the) (ai|assistant|agent)\b/i;

export function looksLikeInjection(text: string): boolean {
  return INJECTION_RE.test(text);
}
