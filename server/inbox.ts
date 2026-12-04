/**
 * server/inbox.ts — the Home inbox (wave 2, #4).
 *
 *   GET  /inbox?date=     {date, items, dismissed, note: "ok"|"no-vault"|"no-note"|…}
 *   POST /inbox/dismiss   {date, id}
 *   POST /inbox/undo      {date, id}
 *
 * Rows come from two places, both the user's own:
 *  1. unchecked bullets in the day's note (F2 reader, same vault rules) in
 *     the shapes the old agenda writer used —
 *       email  `- [ ] Reply to {sender} re: {subject}`
 *       slack  `- [ ] Check #{channel} ({n} unread, {m} mentions) — "{preview}"`
 *       asana  `- [ ] {title} (due: {date}[, project: {project}])`
 *     anywhere in the note, plus any other unchecked bullet under an
 *     "Inbox" / "Follow-ups" heading ("other");
 *  2. the day's Morning brief: each Needs-action mail not yet sent.
 *
 * Dismissals are per day in <home>/dismissals.json (ids only, never text),
 * written atomically; the file is bounded (DISMISS_LIMITS). A
 * corrupt file is moved aside, never trusted.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { RequestHandler, Router } from "express";
import type { Config, InboxItem, InboxSource } from "../shared/types.js";
import { isIsoDate, readDailyNote, todayInZone } from "./notes.js";
import type { BriefStore } from "./brief/store.js";
import { serverWrite } from "./builds/server-writes.js";

/**
 * Review MINOR 7: the dismissal file's bounds. Days are kept for keepDays
 * (a day you write to is always kept), a date more than futureDays ahead is
 * refused, a day holds at most maxPerDay ids and the file at most maxDays days.
 */
export const DISMISS_LIMITS = { keepDays: 60, futureDays: 2, maxPerDay: 500, maxDays: 90 } as const;
const ID_MAX = 80;
const TITLE_MAX = 300;

const EMAIL_RE = /^Reply to (.+?) re:\s*(.+)$/;
const SLACK_RE = /^Check #(\S+)\s*\((\d+)\s+unread,\s*(\d+)\s+mentions?\)(?:\s*[—-]\s*"(.+)")?$/;
const ASANA_RE = /^(.+?)\s*\(due:\s*([^,)]+)(?:,\s*project:\s*([^)]+))?\)$/;
const INBOX_HEADING_RE = /^(inbox|follow[- ]?ups?|to reply|notifications?)\b/i;

/** `<source>:<hash of the normalised text>` — stable across reloads, no text stored. */
export function inboxId(source: InboxSource, text: string): string {
  const norm = text.toLowerCase().replace(/\s+/g, " ").trim();
  return `${source}:${crypto.createHash("sha256").update(norm).digest("hex").slice(0, 16)}`;
}

function clip(s: string): string {
  return s.replace(/\s+/g, " ").trim().slice(0, TITLE_MAX);
}

/** Classify one bullet's text (after `- [ ] `). `underInbox` lets a plain bullet count as "other". */
function classify(text: string, underInbox: boolean): Omit<InboxItem, "origin"> | undefined {
  const raw = clip(text);
  let m = EMAIL_RE.exec(raw);
  if (m) return { id: inboxId("email", raw), source: "email", title: raw, raw, sender: m[1]!.trim(), subject: m[2]!.trim() };
  m = SLACK_RE.exec(raw);
  if (m) {
    return {
      id: inboxId("slack", raw),
      source: "slack",
      title: m[4] ? `#${m[1]}: ${m[4]}` : `#${m[1]}`,
      raw,
      channel: m[1]!,
      unread: Number(m[2]),
      mentions: Number(m[3]),
    };
  }
  m = ASANA_RE.exec(raw);
  if (m) return { id: inboxId("asana", raw), source: "asana", title: m[1]!.trim(), raw, due: m[2]!.trim(), ...(m[3] ? { project: m[3].trim() } : {}) };
  if (underInbox) return { id: inboxId("other", raw), source: "other", title: raw, raw };
  return undefined;
}

/** Parse the note's inbox rows (top-level unchecked bullets only, code fences skipped). */
export function parseInboxBullets(markdown: string): Omit<InboxItem, "origin">[] {
  const out: Omit<InboxItem, "origin">[] = [];
  const seen = new Set<string>();
  let inFence = false;
  let underInbox = false;
  for (const line of markdown.replace(/\r\n/g, "\n").split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const h = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) {
      underInbox = INBOX_HEADING_RE.test(h[1]!);
      continue;
    }
    const b = /^[-*]\s+\[ \]\s+(.+)$/.exec(line);
    if (!b) continue;
    const item = classify(b[1]!, underInbox);
    if (item && !seen.has(item.id)) {
      seen.add(item.id);
      out.push(item);
    }
  }
  return out;
}

/** Per-day dismissed ids, persisted atomically to one JSON file. */
export class DismissalStore {
  private readonly file: string;
  private readonly now: () => Date;
  private days: Record<string, string[]>;

  constructor(file: string, now: () => Date = () => new Date()) {
    this.file = file;
    this.now = now;
    this.days = this.read();
  }

  private read(): Record<string, string[]> {
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, "utf8");
    } catch {
      return {};
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      const days = (parsed as { days?: unknown })?.days;
      if (typeof days !== "object" || days === null || Array.isArray(days)) throw new Error("no days map");
      const out: Record<string, string[]> = {};
      for (const [d, ids] of Object.entries(days)) {
        if (isIsoDate(d) && Array.isArray(ids)) out[d] = ids.filter((x): x is string => typeof x === "string" && x.length <= ID_MAX);
      }
      return out;
    } catch (err) {
      // Never silently write over a file we could not read: move it aside.
      const aside = `${this.file}.corrupt-${Date.now()}`;
      try {
        fs.renameSync(this.file, aside);
      } catch {
        /* leave it */
      }
      console.warn(`[inbox] ${path.basename(this.file)} was unreadable (${(err as Error).message}); moved aside`);
      return {};
    }
  }

  private write(keep?: string): void {
    // Review MINOR 7: bounded. Days older than keepDays (except the one just
    // written, so dismissing on an old note still works) and days more than
    // futureDays ahead are dropped, each day holds at most maxPerDay ids
    // (newest kept), and at most maxDays days are kept (newest dates).
    const nowMs = this.now().getTime();
    const cutoff = new Date(nowMs - DISMISS_LIMITS.keepDays * 86_400_000).toISOString().slice(0, 10);
    const ceiling = new Date(nowMs + DISMISS_LIMITS.futureDays * 86_400_000).toISOString().slice(0, 10);
    for (const d of Object.keys(this.days)) {
      const ids = this.days[d]!;
      if (ids.length === 0 || d > ceiling || (d < cutoff && d !== keep)) delete this.days[d];
      else if (ids.length > DISMISS_LIMITS.maxPerDay) this.days[d] = ids.slice(-DISMISS_LIMITS.maxPerDay);
    }
    const dates = Object.keys(this.days).sort();
    for (const d of dates.slice(0, Math.max(0, dates.length - DISMISS_LIMITS.maxDays))) delete this.days[d];
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, days: this.days }, null, 2) + "\n", "utf8");
    // dismissals.json is a guarded data-home file (review MINOR 7): record
    // this as the SERVER's write so a build running meanwhile does not trip.
    serverWrite(this.file, () => fs.renameSync(tmp, this.file), { fromFile: tmp });
  }

  get(date: string): Set<string> {
    return new Set(this.days[date] ?? []);
  }

  /** Dismiss one id for a date. Throws for a date more than futureDays ahead (the route answers 400). */
  dismiss(date: string, id: string): void {
    const ceiling = new Date(this.now().getTime() + DISMISS_LIMITS.futureDays * 86_400_000).toISOString().slice(0, 10);
    if (date > ceiling) throw new Error(`date ${date} is in the future`);
    const cur = this.days[date] ?? [];
    if (cur.includes(id)) return;
    this.days[date] = [...cur, id];
    this.write(date);
  }

  undo(date: string, id: string): void {
    const cur = this.days[date];
    if (!cur || !cur.includes(id)) return;
    this.days[date] = cur.filter((x) => x !== id);
    this.write(date);
  }
}

/** Every inbox row for a date: note bullets, then the brief's unsent Needs-action mail. */
export function inboxFor(config: Config, briefs: BriefStore | undefined, date: string): { items: InboxItem[]; note: string } {
  const items: InboxItem[] = [];
  const seen = new Set<string>();
  const note = readDailyNote({ vault: config.vault, workspaceRoots: config.workspaceRoots, date });
  if (note.ok) {
    for (const it of parseInboxBullets(note.markdown)) {
      seen.add(it.id);
      items.push({ ...it, origin: "note" });
    }
  }
  for (const b of briefs?.get(date)?.items ?? []) {
    if (b.category !== "needs-action" || b.sent?.ok) continue;
    const raw = clip(`Reply to ${b.from} re: ${b.subject}`);
    const id = inboxId("email", raw);
    if (seen.has(id)) continue;
    seen.add(id);
    items.push({ id, source: "email", origin: "brief", title: raw, raw, sender: b.from, subject: b.subject });
  }
  return { items, note: note.ok ? "ok" : note.reason };
}

export function registerInboxRoutes(api: Router, deps: { config: Config; dismissals: DismissalStore; briefs?: BriefStore }): void {
  const dateOf = (v: unknown): string | undefined => (v === undefined ? todayInZone(new Date(), deps.config.timezone) : typeof v === "string" && isIsoDate(v) ? v : undefined);

  api.get("/inbox", (req, res) => {
    const date = dateOf(req.query["date"]);
    if (!date) {
      res.status(400).json({ error: "date must be YYYY-MM-DD" });
      return;
    }
    const { items, note } = inboxFor(deps.config, deps.briefs, date);
    const gone = deps.dismissals.get(date);
    res.json({ date, note, items: items.filter((i) => !gone.has(i.id)), dismissed: items.filter((i) => gone.has(i.id)) });
  });

  const change = (fn: (date: string, id: string) => void): RequestHandler => (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const date = typeof body["date"] === "string" && isIsoDate(body["date"]) ? body["date"] : undefined;
    const id = body["id"];
    if (!date || typeof id !== "string" || id.length === 0 || id.length > ID_MAX || !/^(email|slack|asana|other):[a-f0-9]{16}$/.test(id)) {
      res.status(400).json({ error: "expected {date: YYYY-MM-DD, id: <source>:<hash>}" });
      return;
    }
    try {
      fn(date, id);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
      return;
    }
    res.json({ ok: true });
  };
  api.post("/inbox/dismiss", change((d, i) => deps.dismissals.dismiss(d, i)));
  api.post("/inbox/undo", change((d, i) => deps.dismissals.undo(d, i)));
}
