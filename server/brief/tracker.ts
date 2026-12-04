/**
 * server/brief/tracker.ts — the Daily brief's tracked list.
 *
 * A brief is rebuilt every run; the tracker is what stays. Every mail item a
 * brief finds is merged in by its stable id (brief/triage.ts) and stays open
 * until you close it: Got it (done), Snooze (until a day), Move to (a
 * section), Reopen, each undoable. Items are ranked by your priority profile
 * (VIPs by email address, topics by phrase, mutes), following this
 * simplified precedence:
 *
 *   precedence: your Move to → VIP tier 1 → urgent + needs you → topic high
 *               → topic normal or VIP tier 2 → the rest
 *   sections:   From VIPs · Needs you today · Your topics · Needs you later · FYI
 *
 * Every item carries a reason string, shown wherever the item is.
 *
 * Storage: `<briefsDir>/tracker.json` (0600: it holds other people's subjects
 * and senders), written atomically inside one recorded server write, like the
 * daily briefs. Done items are dropped 30 days after you closed them; the
 * file holds at most MAX_ITEMS items. Mail text is single-lined and capped
 * before it gets here, and the web client renders it as text.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod/v3";
import {
  BRIEF_SECTIONS,
  BRIEF_SECTION_LABEL,
  BriefProfileSchema,
  BriefTrackedSchema,
  type BriefItem,
  type BriefListView,
  type BriefProfile,
  type BriefRanked,
  type BriefSection,
  type BriefTracked,
} from "../../shared/types.js";
import { serverWrite } from "../builds/server-writes.js";

export const MAX_ITEMS = 500;
const MAX_HISTORY = 200;
const DONE_KEEP_MS = 30 * 86_400_000;
const URGENT_RE = /\b(urgent|asap|eod|cob|today|end of day|immediately)\b/i;

const HistorySchema = z.object({ at: z.number(), id: z.string(), action: z.string(), before: BriefTrackedSchema });
const FileSchema = z.object({
  version: z.literal(1),
  items: z.array(BriefTrackedSchema).default([]),
  profile: BriefProfileSchema.default({}),
  history: z.array(HistorySchema).default([]),
});
type TrackerFile = z.infer<typeof FileSchema>;

export type TrackerAction =
  | { action: "done" }
  | { action: "reopen" }
  | { action: "snooze"; until: string }
  | { action: "move"; section: BriefSection | "" };

/* ------------------------------ ranking (pure) ------------------------------ */

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const phrase = (p: string, text: string): boolean => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(p)}($|[^\\p{L}\\p{N}])`, "iu").test(text);

/** Hidden by a mute: a sender address, an `@domain`, or a phrase in the subject. */
export function isMuted(item: Pick<BriefTracked, "fromAddress" | "subject">, profile: BriefProfile): boolean {
  const addr = item.fromAddress.toLowerCase();
  return profile.mutes.some((m) => (m.startsWith("@") ? addr.endsWith(m) : m.includes("@") ? addr === m : phrase(m, item.subject)));
}

function daysBetween(a: string, b: string): number {
  return Math.max(0, Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000));
}

/** Place and rank one item. `today` is YYYY-MM-DD. */
export function rank(item: BriefTracked, profile: BriefProfile, today: string): BriefRanked {
  const addr = item.fromAddress.toLowerCase();
  const vip = addr ? profile.vips.find((v) => v.email === addr) : undefined;
  const text = `${item.subject}\n${item.note}`;
  const topics = [...profile.topics].sort((a, b) => (a.priority === b.priority ? a.name.localeCompare(b.name) : a.priority === "high" ? -1 : 1));
  const topic = topics.find((t) => phrase(t.name, text));
  const needs = item.category === "needs-action";
  const urgent = URGENT_RE.test(text);
  let priority: 1 | 2 | 3 | 4;
  if (vip?.tier === 1) priority = 1;
  else if (urgent && needs) priority = 1;
  else if (topic?.priority === "high") priority = 2;
  else if (topic || vip) priority = needs ? 2 : 3;
  else priority = needs ? 3 : 4;
  let section: BriefSection;
  if (item.sectionOverride) section = item.sectionOverride;
  else if (vip) section = "vip";
  else if (needs && urgent) section = "today";
  else if (topic) section = "topics";
  else if (needs) section = "later";
  else section = "fyi";
  const age = daysBetween(item.firstSeen, today);
  const reason = [
    item.sectionOverride ? `You moved it to ${BRIEF_SECTION_LABEL[item.sectionOverride]}` : "",
    vip ? `VIP${vip.tier === 2 ? " (tier 2)" : ""}` : "",
    topic ? `Topic: ${topic.name}` : "",
    urgent ? "Urgent wording" : "",
    needs ? "Needs a reply" : "FYI",
    item.origin === "slack-dm" ? "Slack DM" : item.origin === "slack-mention" ? "Slack mention" : item.origin === "slack-thread" ? "Slack thread" : "",
    age > 0 ? `day ${age + 1}` : "new today",
  ]
    .filter(Boolean)
    .join(" · ");
  return { ...item, section, priority, reason, vip: Boolean(vip), ...(topic ? { topic: topic.name } : {}) };
}

/** Sort: priority, then the newest mail first. */
function byPriority(a: BriefRanked, b: BriefRanked): number {
  return a.priority - b.priority || b.received.localeCompare(a.received) || a.subject.localeCompare(b.subject);
}

/* --------------------------------- the store -------------------------------- */

export class Tracker {
  private readonly file: string;
  private readonly dir: string;
  private readonly log: (m: string) => void;

  constructor(dir: string, log: (m: string) => void = (m) => console.warn(m)) {
    this.dir = dir;
    this.file = path.join(dir, "tracker.json");
    this.log = log;
  }

  private read(): TrackerFile {
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, "utf8");
    } catch {
      return { version: 1, items: [], profile: BriefProfileSchema.parse({}), history: [] };
    }
    try {
      return FileSchema.parse(JSON.parse(raw));
    } catch (err) {
      // Never silently start over on top of the user's list: keep the bad file aside.
      const aside = `${this.file}.unreadable-${Date.now()}`;
      try {
        serverWrite(this.dir, () => fs.renameSync(this.file, aside));
      } catch {
        /* best effort */
      }
      this.log(`[brief] tracker.json was unreadable (${(err as Error).message}); moved aside to ${path.basename(aside)}`);
      return { version: 1, items: [], profile: BriefProfileSchema.parse({}), history: [] };
    }
  }

  private write(doc: TrackerFile): void {
    const parsed = FileSchema.parse(doc);
    serverWrite(this.dir, () => {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(parsed, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
      fs.renameSync(tmp, this.file);
    });
  }

  profile(): BriefProfile {
    return this.read().profile;
  }

  setProfile(p: unknown): BriefProfile {
    const profile = BriefProfileSchema.parse(p);
    const doc = this.read();
    doc.profile = { ...profile, vips: dedupe(profile.vips, (v) => v.email), topics: dedupe(profile.topics, (t) => t.name.toLowerCase()), mutes: [...new Set(profile.mutes)] };
    this.write(doc);
    return doc.profile;
  }

  /** Merge one brief's mail into the list. Returns how many items are new. */
  merge(items: BriefItem[], today: string, now: number): { added: number } {
    const doc = this.read();
    const byId = new Map(doc.items.map((i) => [i.id, i]));
    let added = 0;
    for (const it of items) {
      const prev = byId.get(it.id);
      if (prev) {
        // Your own changes (status, snooze, move) stay; the mail's fields refresh.
        Object.assign(prev, { from: it.from, fromAddress: it.fromAddress, subject: it.subject, note: it.note || prev.note, category: it.category, received: it.received || prev.received, lastSeen: today, ...(it.origin ? { origin: it.origin } : {}) });
        continue;
      }
      const t: BriefTracked = { id: it.id, from: it.from, fromAddress: it.fromAddress, subject: it.subject, note: it.note, category: it.category, received: it.received, firstSeen: today, lastSeen: today, status: "open", ...(it.origin ? { origin: it.origin } : {}) };
      doc.items.push(t);
      byId.set(t.id, t);
      added++;
    }
    doc.items = prune(doc.items, now);
    this.write(doc);
    return { added };
  }

  /** One of your actions on an item; the item before it is kept for Undo. */
  act(id: string, a: TrackerAction, today: string, now: number): BriefTracked {
    const doc = this.read();
    const item = doc.items.find((i) => i.id === id);
    if (!item) throw new TrackerError(404, "no such item on your list");
    const before = BriefTrackedSchema.parse(structuredClone(item));
    switch (a.action) {
      case "done":
        item.status = "done";
        item.closedAt = now;
        delete item.snoozeUntil;
        break;
      case "reopen":
        item.status = "open";
        delete item.closedAt;
        delete item.snoozeUntil;
        break;
      case "snooze":
        if (!/^\d{4}-\d{2}-\d{2}$/.test(a.until) || a.until <= today) throw new TrackerError(400, "snooze until a day after today (YYYY-MM-DD)");
        item.status = "snoozed";
        item.snoozeUntil = a.until;
        break;
      case "move":
        if (a.section === "") delete item.sectionOverride;
        else item.sectionOverride = a.section;
        break;
    }
    doc.history.push({ at: now, id, action: a.action, before });
    doc.history = doc.history.slice(-MAX_HISTORY);
    this.write(doc);
    return item;
  }

  /** Undo your last action. Returns the restored item, or undefined when there is nothing to undo. */
  undo(): BriefTracked | undefined {
    const doc = this.read();
    const last = doc.history.pop();
    if (!last) return undefined;
    const at = doc.items.findIndex((i) => i.id === last.id);
    if (at >= 0) doc.items[at] = last.before;
    else doc.items.push(last.before);
    this.write(doc);
    return last.before;
  }

  /** Every open item, ranked; a snooze that ends today or earlier is open again. */
  view(today: string, now: number): Omit<BriefListView, "hold" | "digest"> {
    const doc = this.read();
    const profile = doc.profile;
    let muted = 0;
    const open: BriefRanked[] = [];
    const snoozed: BriefRanked[] = [];
    const doneToday: BriefRanked[] = [];
    for (const it of doc.items) {
      const awake = it.status === "snoozed" && (it.snoozeUntil ?? "") <= today;
      if (it.status === "open" || awake) {
        if (isMuted(it, profile)) {
          muted++;
          continue;
        }
        open.push(rank(awake ? { ...it, status: "open" } : it, profile, today));
      } else if (it.status === "snoozed") snoozed.push(rank(it, profile, today));
      // "Done today": closed in the last 24 hours, so Undo and Reopen stay in reach.
      else if (now - (it.closedAt ?? 0) < 86_400_000) doneToday.push(rank(it, profile, today));
    }
    const sections = BRIEF_SECTIONS.map((id) => ({ id, label: BRIEF_SECTION_LABEL[id], items: open.filter((i) => i.section === id).sort(byPriority) }));
    snoozed.sort((a, b) => (a.snoozeUntil ?? "").localeCompare(b.snoozeUntil ?? ""));
    return { sections, snoozed, doneToday, muted, profile, canUndo: doc.history.length > 0 };
  }
}

export class TrackerError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function dedupe<T>(list: T[], key: (t: T) => string): T[] {
  const seen = new Set<string>();
  return list.filter((t) => (seen.has(key(t)) ? false : (seen.add(key(t)), true)));
}

/** Drop done items 30 days after they were closed; keep at most MAX_ITEMS, oldest closed first. */
export function prune(items: BriefTracked[], now: number): BriefTracked[] {
  let kept = items.filter((i) => !(i.status === "done" && now - (i.closedAt ?? now) > DONE_KEEP_MS));
  if (kept.length > MAX_ITEMS) {
    const done = kept.filter((i) => i.status === "done").sort((a, b) => (a.closedAt ?? 0) - (b.closedAt ?? 0));
    const drop = new Set(done.slice(0, kept.length - MAX_ITEMS).map((i) => i.id));
    kept = kept.filter((i) => !drop.has(i.id));
    if (kept.length > MAX_ITEMS) kept = [...kept].sort((a, b) => b.lastSeen.localeCompare(a.lastSeen)).slice(0, MAX_ITEMS);
  }
  return kept;
}

/** Parse a POST /brief/list/:id body. */
export function parseAction(body: unknown): TrackerAction | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  switch (b["action"]) {
    case "done":
    case "reopen":
      return { action: b["action"] };
    case "snooze":
      return typeof b["until"] === "string" ? { action: "snooze", until: b["until"] } : { error: "snooze needs until: YYYY-MM-DD" };
    case "move": {
      const s = b["section"];
      if (s === "" || (typeof s === "string" && (BRIEF_SECTIONS as readonly string[]).includes(s))) return { action: "move", section: s as BriefSection | "" };
      return { error: `move needs section: one of ${BRIEF_SECTIONS.join(", ")}, or "" for automatic` };
    }
    default:
      return { error: "action must be done, reopen, snooze or move" };
  }
}
