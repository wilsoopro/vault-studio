/**
 * server/calendar-hub/drafts.ts — the Calendar Hub's drafts (D14): six
 * deterministic markdown templates (no model), the guarded vault writer and
 * the drafts index.
 *
 *  - Templates: birthday-note, anniversary-note, meeting-prep (a skeleton),
 *    weekly-review (a pre-read from the Daily brief's tracked list),
 *    shift-handover (also lists the tracked items) and ooo-cover. Event text
 *    came from a calendar, a feed or a file someone else wrote: every piece
 *    is single-lined, capped, has its images removed and its markdown and
 *    HTML characters backslash-escaped, so it shows as plain text in any
 *    markdown viewer (no live tag, no remote image, no fake heading).
 *  - File: <vault.root>/<drafts.folder>/<YYYY-MM-DD>-<slug>-<id8>.md. The
 *    first line is DRAFT_MARKER. It is written with the digests writer
 *    pattern (server/digests.ts writeDigest): inside the real vault.root,
 *    never into the data home (lexically and through any symlink, before
 *    anything is created), a regular file only, atomic replace.
 *  - A file without the marker is never touched. A draft whose sha256 no
 *    longer matches what Studio wrote (the user edited it) is never
 *    overwritten; neither is a marked file Studio has no record of.
 *  - The index (<home>/calendar-hub/drafts.json, 0600, atomic) records the
 *    sha256 of what Studio wrote. An unreadable index is moved aside.
 *
 * Nothing here sends anything; a send is the approval-gated path in api.ts.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { HubEvent } from "../../shared/calendar-hub.js";
import type { HubDraftTemplate, VaultConfig } from "../../shared/types.js";
import { serverWrite } from "../builds/server-writes.js";
import { singleLine } from "../brief/mail.js";
import { stripMarkdownImages } from "../calendar/api.js";
import { ensureDirInside, isWithin, lstatOrUndefined, plannedRealPath, readFileNoFollow, realpathOrUndefined, resolveInside, writeFileAtomic } from "../fs-guard.js";
import { vaultRootProblem } from "../notes.js";
import { localDate } from "../zone.js";
import type { TrackerViewLike } from "./tasks.js";
import { SETTINGS_PATHS as SP } from "../../shared/settings-paths.js";

export const DRAFT_MARKER = "<!-- vault-studio calendar-hub draft v1 -->";
/** The index keeps at most this many drafts (the oldest are forgotten, their files stay). */
export const DRAFTS_MAX = 500;
/** A draft file larger than this is not read back. */
export const DRAFT_MAX_BYTES = 256 * 1024;
const TITLE_MAX = 120;
const NOTES_MAX = 500;
const LIST_ITEMS_MAX = 10;
const DRAFT_ID_RE = /^[a-f0-9]{16}$/;

export const TEMPLATE_TITLES: Record<HubDraftTemplate, string> = {
  "birthday-note": "Birthday note",
  "anniversary-note": "Anniversary note",
  "meeting-prep": "Meeting prep",
  "weekly-review": "Weekly review pre-read",
  "shift-handover": "Shift handover",
  "ooo-cover": "Out of office and cover",
};

/** One draft Studio wrote, in drafts.json. */
export interface DraftRecord {
  id: string;
  eventId: string;
  template: HubDraftTemplate;
  /** Relative to vault.root, with forward slashes. */
  file: string;
  /** sha256 (hex) of exactly what Studio last wrote. */
  sha256: string;
  title: string;
  /** The event's start, for the list order. */
  eventStart: number;
  createdAt: number;
  updatedAt: number;
  /** The last approved send. */
  sent?: { at: number; ok: boolean; channel: string; detail: string };
}

export function isDraftId(id: unknown): id is string {
  return typeof id === "string" && DRAFT_ID_RE.test(id);
}

/** One draft per event and template: the first 16 hex chars of sha256(eventId \0 template). */
export function draftId(eventId: string, template: HubDraftTemplate): string {
  return crypto.createHash("sha256").update(`${eventId}\0${template}`).digest("hex").slice(0, 16);
}

export function sha256(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

/** The event's local date (an all-day event keeps its own date). */
function eventDate(ev: Pick<HubEvent, "start" | "allDay" | "date">, tz: string): string {
  return ev.allDay && ev.date ? ev.date : localDate(ev.start, tz);
}

/** `<YYYY-MM-DD>-<slug>-<id8>.md`; the slug is lower-case a-z, 0-9 and hyphens. */
export function draftFileName(ev: Pick<HubEvent, "start" | "allDay" | "date" | "title">, id: string, tz: string): string {
  const slug =
    ev.title
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
      .replace(/-+$/, "") || "event";
  return `${eventDate(ev, tz)}-${slug}-${id.slice(0, 8)}.md`;
}

/**
 * Untrusted text as one inert markdown line: single-lined, capped, images
 * removed, and every character that could start markup backslash-escaped.
 */
export function mdText(s: string, max: number): string {
  return singleLine(stripMarkdownImages(s), max).replace(/[\\`*_[\]<>!|#~{}]/g, "\\$&");
}

export interface RenderContext {
  tz: string;
  now: number;
  /** The Daily brief's tracked list (weekly-review, shift-handover). */
  tasks?: TrackerViewLike;
}

function whenLine(ev: Pick<HubEvent, "start" | "end" | "allDay" | "date" | "endDate">, tz: string): string {
  const day = (d: string): string => new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(Date.parse(`${d}T00:00:00Z`));
  if (ev.allDay && ev.date) {
    const last = ev.endDate ? new Date(Date.parse(`${ev.endDate}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10) : ev.date;
    return last > ev.date ? `${day(ev.date)} to ${day(last)} (all day)` : `${day(ev.date)} (all day)`;
  }
  const clock = (t: number): string => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: tz }).format(t);
  return `${day(localDate(ev.start, tz))}, ${clock(ev.start)}–${clock(ev.end)} (${tz})`;
}

/** The person's name from a roster event title ("Birthday: Name"). */
function personOf(title: string): string {
  const m = /^(?:Birthday|Anniversary):\s*(.+)$/.exec(title);
  return (m ? m[1]! : title).trim();
}

function trackedLines(view: TrackerViewLike | undefined, sectionIds: readonly string[] | undefined): string[] {
  if (!view) return ["- _The Daily brief's tracked list is not available._"];
  const out: string[] = [];
  for (const s of view.sections) {
    if (sectionIds && !sectionIds.includes(s.id)) continue;
    if (!s.items.length) continue;
    out.push(`**${mdText(s.label, 60)}**`, "");
    for (const it of s.items.slice(0, LIST_ITEMS_MAX)) out.push(`- [ ] ${mdText(it.subject, TITLE_MAX) || "(no subject)"}`);
    if (s.items.length > LIST_ITEMS_MAX) out.push(`- _and ${s.items.length - LIST_ITEMS_MAX} more on the Daily brief list_`);
    out.push("");
  }
  if (!out.length) return ["- _Nothing open on your Daily brief list._"];
  if (out[out.length - 1] === "") out.pop();
  return out;
}

function snoozedLines(view: TrackerViewLike | undefined): string[] {
  const list = (view?.snoozed ?? []).filter((it) => typeof it.snoozeUntil === "string").slice(0, LIST_ITEMS_MAX);
  if (!list.length) return ["- _Nothing snoozed._"];
  return list.map((it) => `- ${mdText(it.subject, TITLE_MAX) || "(no subject)"} (back on ${mdText(String(it.snoozeUntil), 10)})`);
}

const FOOTER = "_Drafted by the Vault Studio Calendar Hub from a calendar event. Nothing has been sent: a send needs your approval on a card in Studio._";

/**
 * The markdown body of a draft (without the marker line). Deterministic: the
 * same event, template and tracked list give the same text. No model.
 */
export function renderTemplate(template: HubDraftTemplate, ev: HubEvent, ctx: RenderContext): string {
  const title = mdText(ev.title, TITLE_MAX) || "(no title)";
  const when = whenLine(ev, ctx.tz);
  const lines: string[] = [];
  const push = (...l: string[]): void => void lines.push(...l);
  switch (template) {
    case "birthday-note":
    case "anniversary-note": {
      const name = mdText(personOf(ev.title), 80) || "(name)";
      const birthday = template === "birthday-note";
      push(
        `# ${birthday ? "Birthday" : "Anniversary"} note: ${name}`,
        "",
        `- When: ${when}`,
        `- Event: ${title}`,
        "",
        "## Message (draft)",
        "",
        birthday
          ? `Happy birthday, ${name}! Wishing you a great day. Thank you for everything you bring to the team.`
          : `Happy work anniversary, ${name}! Thank you for another year of hard work and support for the team.`,
        "",
        "## Before you send",
        "",
        "- [ ] Add one personal line",
        `- [ ] ${birthday ? "Card, cake or a team shout-out?" : "Recognition post or a word at the team briefing?"}`,
      );
      break;
    }
    case "meeting-prep": {
      push(`# Meeting prep: ${title}`, "", `- When: ${when}`);
      if (ev.location) push(`- Where: ${mdText(ev.location, 200)}`);
      if (ev.organizer) push(`- Organiser: ${mdText(ev.organizer, 80)}`);
      if (ev.attendees > 0) push(`- Attendees: ${ev.attendees}`);
      if (ev.joinUrl) push("- Join link: open the event in the Calendar Hub");
      const notes = mdText(ev.body, NOTES_MAX);
      push("", "## Invitation notes", "", notes ? `> ${notes}` : "_No notes in the invitation._");
      push("", "## Goal of the meeting", "", "- ", "", "## What I need to bring", "", "- ", "", "## Questions to ask", "", "- ", "", "## Decisions needed", "", "- ", "", "## Actions after", "", "- [ ] ");
      break;
    }
    case "weekly-review": {
      push(`# Weekly review pre-read: ${title}`, "", `- When: ${when}`, "", "## Open items on your Daily brief list", "", ...trackedLines(ctx.tasks, undefined));
      push("", "## Snoozed (coming back)", "", ...snoozedLines(ctx.tasks));
      push("", "## Wins this week", "", "- ", "", "## Risks and blockers", "", "- ", "", "## Asks of the team", "", "- ", "", "## Priorities for next week", "", "1. ");
      break;
    }
    case "shift-handover": {
      push(`# Shift handover: ${title}`, "", `- When: ${when}`, "", "## Safety", "", "- Incidents and near misses: ", "- Open hazards: ");
      push("", "## People", "", "- Attendance and cover: ", "- Training or coaching due: ");
      push("", "## Equipment and systems", "", "- ");
      push("", "## Open items (Daily brief: needs you today)", "", ...trackedLines(ctx.tasks, ["vip", "today"]));
      push("", "## Priorities for the next shift", "", "1. ");
      break;
    }
    case "ooo-cover": {
      push(`# Out of office and cover: ${title}`, "", `- Away: ${when}`, "", "## Cover", "", "| Area | Cover | How to reach |", "| --- | --- | --- |", "| Day-to-day decisions |  |  |", "| Escalations |  |  |", "| Approvals |  |  |");
      push("", "## Out-of-office reply (draft)", "", `I am out of the office (${when}). For anything urgent, please contact my cover (name and contact). I will reply when I am back.`);
      push("", "## Before you go", "", "- [ ] Brief your cover person", "- [ ] Set your out-of-office reply yourself (Studio does not change your mail or calendar)", "- [ ] Hand over open items from the Daily brief list");
      break;
    }
  }
  push("", "---", "", FOOTER);
  return lines.join("\n");
}

/** The full file: the marker line, then the body. */
export function draftContent(body: string): string {
  return `${DRAFT_MARKER}\n${body.trimEnd()}\n`;
}

/** Where drafts go: vault.root, drafts.folder, and the data home to stay out of. */
export interface DraftTarget {
  vault: VaultConfig | undefined;
  workspaceRoots: string[];
  folder: string;
  dataHome: string;
}

type WriteResult = { ok: true; file: string; sha256: string } | { ok: false; status: number; error: string; edited?: boolean };

function realVault(t: DraftTarget): { realRoot: string; home: string } | { status: number; error: string } {
  if (!t.vault) return { status: 400, error: `vault.root is not set (${SP.notes}): drafts are written into the vault` };
  const problem = vaultRootProblem(t.vault, t.workspaceRoots);
  if (problem) return { status: 400, error: problem };
  const realRoot = realpathOrUndefined(path.resolve(t.vault.root));
  if (!realRoot) return { status: 400, error: "vault.root does not exist" };
  return { realRoot, home: realpathOrUndefined(t.dataHome) ?? path.resolve(t.dataHome) };
}

/** Whether `p` is (or would land) inside the data home. */
function inHome(p: string, t: DraftTarget, home: string): boolean {
  return isWithin(p, home) || isWithin(p, path.resolve(t.dataHome)) || isWithin(plannedRealPath(p), home);
}

/**
 * Write one draft file. `expectedSha` is what Studio last wrote there
 * (undefined: Studio never wrote it). An existing file is replaced only
 * when it carries the marker AND still hashes to `expectedSha`.
 */
export function writeDraft(t: DraftTarget, name: string, content: string, expectedSha: string | undefined): WriteResult {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.md$/.test(name)) return { ok: false, status: 400, error: "bad draft file name" };
  const v = realVault(t);
  if ("error" in v) return { ok: false, ...v };
  const { realRoot, home } = v;
  const target = path.resolve(realRoot, t.folder);
  if (!isWithin(target, realRoot)) return { ok: false, status: 400, error: `drafts.folder "${t.folder}" is outside vault.root` };
  // Refused BEFORE anything is created (the digests pattern).
  if (inHome(target, t, home)) return { ok: false, status: 400, error: "a draft may not be written into the Vault Studio data home" };
  let dir: string | "outside" | "missing";
  try {
    dir = ensureDirInside(realRoot, t.folder, true, [home, path.resolve(t.dataHome)]);
  } catch (err) {
    return { ok: false, status: 500, error: `could not create the drafts folder: ${(err as Error).message}` };
  }
  if (dir === "outside" || dir === "missing") return { ok: false, status: 400, error: `drafts.folder "${t.folder}" resolves outside vault.root` };
  if (isWithin(dir, home)) return { ok: false, status: 400, error: "a draft may not be written into the Vault Studio data home" };
  const abs = path.join(dir, name);
  const rel = path.relative(realRoot, abs).split(path.sep).join("/");
  const st = lstatOrUndefined(abs);
  if (st && !st.isFile()) return { ok: false, status: 409, error: `${rel} is a link or not a regular file; Vault Studio only writes regular files` };
  if (st) {
    let current: string | undefined;
    try {
      current = st.size <= DRAFT_MAX_BYTES ? readFileNoFollow(abs) : undefined;
    } catch {
      current = undefined;
    }
    if (current === undefined || current.split("\n")[0] !== DRAFT_MARKER) return { ok: false, status: 409, error: `${rel} exists and was not written by Vault Studio; it was not touched` };
    if (expectedSha === undefined || sha256(current) !== expectedSha) {
      return { ok: false, status: 409, edited: true, error: `${rel} was edited after Studio wrote it (or Studio has no record of writing it); edited drafts are never overwritten` };
    }
  }
  try {
    writeFileAtomic(dir, name, content);
  } catch (err) {
    return { ok: false, status: 500, error: `could not write ${rel}: ${(err as Error).message}` };
  }
  return { ok: true, file: rel, sha256: sha256(content) };
}

/** Read a draft back (rel to vault.root) under the same rules. `missing` when the file is gone. */
export function readDraft(t: DraftTarget, rel: string): { ok: true; text: string; abs: string } | { ok: false; status: number; error: string; missing?: boolean } {
  const v = realVault(t);
  if ("error" in v) return { ok: false, ...v };
  const { realRoot, home } = v;
  const target = path.resolve(realRoot, rel);
  if (!isWithin(target, realRoot) || target === realRoot) return { ok: false, status: 400, error: "the draft is outside the vault" };
  if (inHome(target, t, home)) return { ok: false, status: 400, error: "a draft may not be read from the Vault Studio data home" };
  const dir = resolveInside(path.dirname(target), realRoot);
  if (dir === "outside") return { ok: false, status: 400, error: "the draft resolves outside the vault" };
  if (dir === "missing") return { ok: false, status: 404, missing: true, error: `the draft file ${rel} is gone` };
  const abs = path.join(dir, path.basename(target));
  const st = lstatOrUndefined(abs);
  if (!st) return { ok: false, status: 404, missing: true, error: `the draft file ${rel} is gone` };
  if (st.isSymbolicLink() || !st.isFile()) return { ok: false, status: 409, error: `${rel} is not a regular file (links are not followed)` };
  if (st.size > DRAFT_MAX_BYTES) return { ok: false, status: 413, error: `${rel} is larger than 256 KiB` };
  const text = readFileNoFollow(abs);
  if (text === undefined) return { ok: false, status: 404, missing: true, error: `the draft file ${rel} is gone` };
  return { ok: true, text, abs };
}

interface IndexFile {
  version: 1;
  drafts: DraftRecord[];
}

function isRecord(v: unknown): v is DraftRecord {
  const d = v as DraftRecord;
  return Boolean(d) && isDraftId(d.id) && typeof d.eventId === "string" && typeof d.file === "string" && typeof d.sha256 === "string" && typeof d.template === "string";
}

/** <home>/calendar-hub/drafts.json. */
export class DraftIndex {
  readonly file: string;
  private readonly dir: string;
  private readonly log: (m: string) => void;
  private cache: DraftRecord[] | undefined;

  constructor(file: string, log: (m: string) => void = (m) => console.warn(m)) {
    this.file = file;
    this.dir = path.dirname(file);
    this.log = log;
  }

  private read(): DraftRecord[] {
    if (this.cache) return this.cache;
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") this.log(`[calendar-hub] drafts.json could not be read: ${(err as Error).message.slice(0, 120)}`);
      this.cache = [];
      return this.cache;
    }
    try {
      const doc = JSON.parse(raw) as IndexFile;
      if (!doc || doc.version !== 1 || !Array.isArray(doc.drafts)) throw new Error("not a drafts file");
      this.cache = doc.drafts.filter(isRecord);
    } catch (err) {
      const aside = `${this.file}.unreadable-${Date.now()}`;
      try {
        serverWrite(this.dir, () => fs.renameSync(this.file, aside));
      } catch {
        /* best effort */
      }
      this.log(`[calendar-hub] drafts.json was unreadable (${(err as Error).message.slice(0, 120)}); moved aside to ${path.basename(aside)}`);
      this.cache = [];
    }
    return this.cache;
  }

  private write(list: DraftRecord[]): void {
    serverWrite(this.dir, () => {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
      try {
        fs.writeFileSync(tmp, JSON.stringify({ version: 1, drafts: list } satisfies IndexFile) + "\n", { encoding: "utf8", mode: 0o600 });
        fs.renameSync(tmp, this.file);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    });
    this.cache = list;
  }

  /** Newest event first. */
  list(): DraftRecord[] {
    return [...this.read()].sort((a, b) => b.eventStart - a.eventStart || b.updatedAt - a.updatedAt);
  }

  get(id: string): DraftRecord | undefined {
    return this.read().find((d) => d.id === id);
  }

  /** Add or replace one record (the oldest beyond DRAFTS_MAX are forgotten). Throws when it cannot be written. */
  put(rec: DraftRecord): void {
    const rest = this.read().filter((d) => d.id !== rec.id);
    const next = [...rest, rec].sort((a, b) => a.updatedAt - b.updatedAt).slice(-DRAFTS_MAX);
    this.write(next);
  }
}
