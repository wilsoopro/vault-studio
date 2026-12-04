/**
 * server/communications/parse.ts — read an MCP tool reply (mail, Slack or
 * Teams shapes) into bounded, single-lined CommItems. Everything here was
 * written by other people: control/bidi characters removed, lengths capped,
 * the reply size-capped before parsing, our own hashed item id.
 */
import crypto from "node:crypto";
import type { CommItem, CommSource } from "../../shared/communications.js";
import { looksLikeInjection, singleLine } from "../brief/mail.js";

export const MAX_REPLY_CHARS = 1024 * 1024;
const PREVIEW_MAX = 500;
const SUBJECT_MAX = 200;
const NAME_MAX = 120;

function obj(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}
function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : undefined;
}

function listOf(parsed: unknown): unknown[] | undefined {
  if (Array.isArray(parsed)) return parsed;
  const o = obj(parsed);
  if (!o) return undefined;
  for (const k of ["value", "messages", "emails", "items", "results", "data", "conversations", "threads"]) {
    const v = o[k];
    if (Array.isArray(v)) return v;
    const inner = obj(v);
    if (inner) for (const k2 of ["matches", "messages", "items"]) if (Array.isArray(inner[k2])) return inner[k2] as unknown[];
  }
  return undefined;
}

function fromOf(o: Record<string, unknown>): string {
  for (const k of ["from", "sender", "user", "username", "author", "user_name", "userName"]) {
    const v = o[k];
    if (typeof v === "string") {
      const m = /^\s*"?([^"<]*?)"?\s*<[^>]*>\s*$/.exec(v);
      return singleLine(m && m[1] ? m[1] : v, NAME_MAX);
    }
    const p = obj(v);
    if (p) {
      const inner = obj(p["emailAddress"]) ?? obj(p["user"]) ?? p;
      const n = str(inner["name"]) ?? str(inner["displayName"]) ?? str(inner["real_name"]) ?? str(inner["address"]) ?? str(inner["email"]) ?? str(inner["id"]);
      if (n) return singleLine(n, NAME_MAX);
    }
  }
  return "";
}

function whenOf(o: Record<string, unknown>): number | undefined {
  for (const k of ["receivedDateTime", "received", "date", "sentDateTime", "createdDateTime", "timestamp", "created", "ts"]) {
    const v = o[k];
    if (typeof v === "number" && Number.isFinite(v)) return v < 1e11 ? Math.round(v * 1000) : v;
    if (typeof v === "string") {
      if (/^\d{9,10}(\.\d+)?$/.test(v)) return Math.round(Number(v) * 1000); // Slack ts
      const t = Date.parse(v);
      if (!Number.isNaN(t)) return t;
    }
  }
  return undefined;
}

function textOf(o: Record<string, unknown>): string {
  const b = o["body"];
  const bo = obj(b);
  return str(b) ?? (bo ? str(bo["content"]) : undefined) ?? str(o["text"]) ?? str(o["bodyPreview"]) ?? str(o["snippet"]) ?? str(o["preview"]) ?? str(o["content"]) ?? "";
}

export function parseCommReply(raw: string, source: CommSource): { items: CommItem[]; dropped: number; truncated: boolean } | { error: string } {
  if (raw.length > MAX_REPLY_CHARS) return { error: `the tool answered with more than ${MAX_REPLY_CHARS} characters` };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { error: "the tool's answer is not JSON" };
  }
  const list = listOf(parsed);
  if (!list) return { error: "the tool's answer has no message list (value, messages, emails, items, results or data)" };
  const items: CommItem[] = [];
  let dropped = 0;
  for (const it of list) {
    if (items.length >= source.maxItems) break;
    const o = obj(it);
    if (!o) {
      dropped++;
      continue;
    }
    const text = textOf(o).replace(/<[^>]{0,500}>/g, " ");
    const subject = singleLine(str(o["subject"]) ?? str(o["title"]) ?? str(o["topic"]) ?? "", SUBJECT_MAX);
    const preview = singleLine(text, PREVIEW_MAX);
    if (!subject && !preview) {
      dropped++;
      continue;
    }
    const sourceRef = singleLine(str(o["id"]) ?? str(o["ts"]) ?? str(o["messageId"]) ?? "", 200);
    const received = whenOf(o);
    const id = crypto.createHash("sha256").update(`${source.id}\u0000${sourceRef}\u0000${received ?? ""}\u0000${subject}\u0000${preview.slice(0, 80)}`).digest("hex").slice(0, 16);
    items.push({
      id,
      sourceId: source.id,
      sourceKind: source.kind,
      sourceLabel: source.label,
      server: source.server,
      sourceRef,
      from: fromOf(o),
      subject,
      preview,
      ...(received !== undefined ? { received } : {}),
      suspicious: looksLikeInjection(`${subject}\n${text}`),
    });
  }
  return { items, dropped, truncated: list.length > items.length + dropped };
}
