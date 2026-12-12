/**
 * server/notes.ts — the vault daily-note reader (wave 1, F2).
 *
 * GET /api/notes/daily?date=YYYY-MM-DD returns `{ date, file, markdown,
 * sections }` for `<vault.root>/<vault.dailyDir>/<date>.md`. The date
 * defaults to today in the configured timezone.
 *
 * Security decisions:
 *  - vault.root must sit inside one of workspaceRoots (the folders the user
 *    already let Vault Studio see). Checked when a config is saved
 *    (vaultRootProblem) AND on every read, because config.json can be
 *    hand-edited.
 *  - the date is validated as a real calendar date BEFORE it becomes part of
 *    a path, so it can carry no separators or `..`.
 *  - the note's realpath must be inside the realpath of vault.root: a symlink
 *    (the note, dailyDir, or root itself) that leads out is refused (403).
 *    A symlink that stays inside the vault is fine.
 *  - only a regular file up to MAX_NOTE_BYTES is read.
 *
 * Wave 7 (#26) adds the two WRITES, each under the rules above plus its own
 * (see appendQuickNote and splitDailyNote):
 *   POST /api/notes/quick {text, date?}  one line under `## Quick Capture`
 *   POST /api/notes/split {date?}        each `##` section into <date>/<slug>.md
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Router } from "express";
import { z } from "zod/v3";
import { QUICK_NOTE_MAX, type Config, type DailySplitResult, type QuickNoteResult, type VaultConfig } from "../shared/types.js";
import { ensureDirInside, isWithin, lstatOrUndefined, plannedRealPath, readFileNoFollow, realpathOrUndefined, resolveInside, writeFileAtomic } from "./fs-guard.js";
import { redactString, secretList, type SecretSource } from "./redact.js";
import { singleLine } from "./brief/mail.js";
import { SETTINGS_PATHS as SP } from "../shared/settings-paths.js";

/** Largest daily note returned (1 MiB): a daily note is small; anything bigger is not one. */
export const MAX_NOTE_BYTES = 1024 * 1024;

export interface NoteSection {
  /** Heading level 1-6, or 0 for text before the first heading. */
  level: number;
  title: string;
  body: string;
}

/** True for a real YYYY-MM-DD calendar date (rejects 2026-02-30, 2026-1-1, anything path-like). */
export function isIsoDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/** Today's date (YYYY-MM-DD) in `timeZone` (unset = this process's zone). */
export function todayInZone(now: Date, timeZone: string | undefined): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Split markdown on ATX headings (# .. ######), ignoring lines inside ``` fences. */
export function parseSections(markdown: string): NoteSection[] {
  const sections: NoteSection[] = [];
  let current: { level: number; title: string; lines: string[] } = { level: 0, title: "", lines: [] };
  let inFence = false;
  const flush = (): void => {
    const body = current.lines.join("\n").trim();
    if (current.level > 0 || body !== "") sections.push({ level: current.level, title: current.title, body });
  };
  for (const line of markdown.replace(/\r\n/g, "\n").split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const h = inFence ? null : /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) {
      flush();
      current = { level: h[1]!.length, title: h[2]!, lines: [] };
    } else {
      current.lines.push(line);
    }
  }
  flush();
  return sections;
}

/**
 * Why `vault` is not acceptable for these workspace roots, or null when it is
 * (or is unset). Uses realpath when the folder exists, so a symlink cannot
 * smuggle a root out; a not-yet-created folder is checked lexically.
 */
export function vaultRootProblem(vault: VaultConfig | undefined, workspaceRoots: string[]): string | null {
  if (!vault) return null;
  const dailyDir = vault.dailyDir ?? "";
  // Review m1: also refused by the schema; checked here so a caller that
  // skipped it still gets a reason, never a throw from realpath.
  if (vault.root.includes("\0") || dailyDir.includes("\0")) return "vault.root and vault.dailyDir must not contain a NUL byte";
  if (path.isAbsolute(dailyDir) || dailyDir.split(/[\\/]/).includes("..")) {
    return "vault.dailyDir must be a folder inside vault.root (relative, no ..)";
  }
  const root = path.resolve(vault.root);
  const realRoot = realpathOrUndefined(root) ?? root;
  const inside = workspaceRoots.some((w) => {
    const ws = path.resolve(w);
    return isWithin(realRoot, realpathOrUndefined(ws) ?? ws);
  });
  return inside ? null : `vault.root must be inside one of workspaceRoots (${workspaceRoots.join(", ")})`;
}

export type DailyNoteResult =
  | { ok: true; date: string; file: string; markdown: string; sections: NoteSection[] }
  | { ok: false; status: 400 | 403 | 404 | 413; reason: "bad-date" | "no-vault" | "outside" | "no-note" | "too-large"; error: string };

/** Read one daily note under every rule in the header. Never throws for user input. */
export function readDailyNote(opts: { vault: VaultConfig | undefined; workspaceRoots: string[]; date: string }): DailyNoteResult {
  const { vault, workspaceRoots, date } = opts;
  if (!isIsoDate(date)) return { ok: false, status: 400, reason: "bad-date", error: "date must be YYYY-MM-DD" };
  if (!vault) return { ok: false, status: 404, reason: "no-vault", error: `vault.root is not set (${SP.notes})` };
  const problem = vaultRootProblem(vault, workspaceRoots);
  if (problem) return { ok: false, status: 403, reason: "outside", error: problem };
  const root = path.resolve(vault.root);
  const rel = path.join(vault.dailyDir ?? "", `${date}.md`);
  const resolved = resolveInside(path.join(root, rel), root);
  if (resolved === "outside") return { ok: false, status: 403, reason: "outside", error: "the note resolves outside vault.root" };
  if (resolved === "missing") return { ok: false, status: 404, reason: "no-note", error: `no daily note for ${date}` };
  const st = fs.statSync(resolved);
  if (!st.isFile()) return { ok: false, status: 404, reason: "no-note", error: `no daily note for ${date}` };
  if (st.size > MAX_NOTE_BYTES) return { ok: false, status: 413, reason: "too-large", error: "the daily note is larger than 1 MiB" };
  const markdown = fs.readFileSync(resolved, "utf8");
  return { ok: true, date, file: rel, markdown, sections: parseSections(markdown) };
}

/** Mount the notes routes on the (token-gated) /api router. `config` is the live, in-place-updated object. */
export function registerNotesRoutes(api: Router, config: Config, opts: { secrets?: SecretSource; now?: () => Date; dataHome?: string } = {}): void {
  const now = opts.now ?? (() => new Date());
  api.get("/notes/daily", (req, res) => {
    const q = req.query["date"];
    // A repeated ?date= arrives as an array: refuse rather than pick one.
    if (q !== undefined && typeof q !== "string") {
      res.status(400).json({ error: "date must be YYYY-MM-DD", reason: "bad-date" });
      return;
    }
    const date = q ?? todayInZone(now(), config.timezone);
    const r = readDailyNote({ vault: config.vault, workspaceRoots: config.workspaceRoots, date });
    if (!r.ok) {
      res.status(r.status).json({ error: r.error, reason: r.reason, date });
      return;
    }
    res.json({ date: r.date, file: r.file, markdown: r.markdown, sections: r.sections });
  });

  // Wave 7 (#26): one line under `## Quick Capture` in a daily note.
  api.post("/notes/quick", (req, res) => {
    const body = QuickNoteBodySchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: `expected {text, date?}: ${body.error.issues[0]?.message ?? "invalid body"}`, reason: "bad-body" });
      return;
    }
    const at = now();
    const r = appendQuickNote({
      vault: config.vault,
      workspaceRoots: config.workspaceRoots,
      date: body.data.date ?? todayInZone(at, config.timezone),
      text: body.data.text,
      time: clockInZone(at, config.timezone),
      secrets: secretList(opts.secrets),
      ...(opts.dataHome ? { dataHome: opts.dataHome } : {}),
    });
    if (!r.ok) {
      res.status(r.status).json({ error: r.error, reason: r.reason });
      return;
    }
    res.json(r.result);
  });

  // Wave 7 (#26): mirror each `##` section of a daily note into its own file.
  api.post("/notes/split", (req, res) => {
    const body = SplitBodySchema.safeParse(req.body ?? {});
    if (!body.success) {
      res.status(400).json({ error: "expected {date?}", reason: "bad-body" });
      return;
    }
    const r = splitDailyNote({
      vault: config.vault,
      workspaceRoots: config.workspaceRoots,
      date: body.data.date ?? todayInZone(now(), config.timezone),
      secrets: secretList(opts.secrets),
      ...(opts.dataHome ? { dataHome: opts.dataHome } : {}),
    });
    if (!r.ok) {
      res.status(r.status).json({ error: r.error, reason: r.reason });
      return;
    }
    res.json(r.result);
  });
}

/* ---------------------- wave 7 (#26): quick note + split ---------------------- */

/** The section a quick note goes under. An existing `## 📝 Quick Capture` (the old dashboard's) counts too. */
export const QUICK_CAPTURE_HEADING = "## Quick Capture";

const QuickNoteBodySchema = z
  .object({
    text: z
      .string()
      .refine((s) => s.trim().length > 0, "text must not be empty")
      .refine((s) => s.trim().length <= QUICK_NOTE_MAX, `text must be at most ${QUICK_NOTE_MAX} characters`),
    date: z.string().refine(isIsoDate, "date must be YYYY-MM-DD").optional(),
  })
  .strict();
const SplitBodySchema = z.object({ date: z.string().refine(isIsoDate, "date must be YYYY-MM-DD").optional() }).strict();

/** "HH:MM" (24-hour) in `timeZone` (unset = this process's zone). */
export function clockInZone(now: Date, timeZone: string | undefined): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
}

type WriteFailure = { ok: false; status: 400 | 403 | 404 | 413; reason: string; error: string };

/**
 * The daily-note FOLDER for writing, after every rule: vault.root inside
 * workspaceRoots, its realpath existing, dailyDir resolved (and created when
 * `create`) without passing through a link that leads out of the vault.
 */
function writableDailyDir(
  vault: VaultConfig | undefined,
  workspaceRoots: string[],
  sub: string,
  create: boolean,
  dataHome?: string,
): { ok: true; realRoot: string; dir: string } | WriteFailure {
  if (!vault) return { ok: false, status: 404, reason: "no-vault", error: `vault.root is not set (${SP.notes})` };
  const problem = vaultRootProblem(vault, workspaceRoots);
  if (problem) return { ok: false, status: 403, reason: "outside", error: problem };
  const realRoot = realpathOrUndefined(path.resolve(vault.root));
  if (!realRoot) return { ok: false, status: 404, reason: "no-vault", error: "vault.root does not exist" };
  // Security (self-review): never write into the Vault Studio data home, even
  // when a vault or dailyDir points there (its files are guarded; a quick
  // note must not become a way to plant one). Checked lexically BEFORE any
  // folder is created, and on the realpath after.
  const home = dataHome ? (realpathOrUndefined(dataHome) ?? path.resolve(dataHome)) : undefined;
  const intoHome = (p: string): boolean => home !== undefined && isWithin(p, home);
  const target = path.resolve(realRoot, vault.dailyDir ?? "", sub);
  // Wave 7 review (m3): also where the folder would land through a symlink, still before any mkdir.
  if (intoHome(target) || intoHome(plannedRealPath(target))) return { ok: false, status: 403, reason: "outside", error: "notes may not be written into the Vault Studio data home" };
  const dir = ensureDirInside(realRoot, path.join(vault.dailyDir ?? "", sub), create, home ? [home] : []);
  if (dir === "outside") return { ok: false, status: 403, reason: "outside", error: "that folder resolves outside vault.root" };
  if (dir === "missing") return { ok: false, status: 404, reason: "no-note", error: "that folder does not exist" };
  if (intoHome(dir)) return { ok: false, status: 403, reason: "outside", error: "notes may not be written into the Vault Studio data home" };
  return { ok: true, realRoot, dir };
}

/** A heading line's level and title (ATX, level 1-6), or null. */
function headingOf(line: string): { level: number; title: string } | null {
  const h = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line.replace(/\r$/, ""));
  return h ? { level: h[1]!.length, title: h[2]! } : null;
}

/** True for a level-2 "Quick Capture" heading, ignoring leading emoji/symbols and case. */
function isQuickCaptureHeading(line: string): boolean {
  const h = headingOf(line);
  return h !== null && h.level === 2 && h.title.replace(/^[^\p{L}\p{N}]+/u, "").toLowerCase() === "quick capture";
}

/**
 * Insert `line` as the last line of the note's Quick Capture section (before
 * the next heading), or add the section at the end. Headings inside ``` / ~~~
 * fences are not headings. Pure; exported for tests.
 */
export function insertQuickCapture(markdown: string, line: string): string {
  const lines = markdown.split("\n");
  let inFence = false;
  let start = -1;
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (/^\s*(```|~~~)/.test(l)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (start < 0) {
      if (isQuickCaptureHeading(l)) start = i;
    } else if (headingOf(l)) {
      end = i;
      break;
    }
  }
  if (start < 0) {
    const head = markdown.trimEnd();
    return `${head}${head ? "\n\n" : ""}${QUICK_CAPTURE_HEADING}\n\n${line}\n`;
  }
  let last = start;
  for (let i = start + 1; i < end; i++) if (lines[i]!.trim() !== "") last = i;
  const insert = last === start ? ["", line] : [line];
  // Keep a blank line between the new line and a heading that follows it directly.
  if (last + 1 === end && end < lines.length) insert.push("");
  lines.splice(last + 1, 0, ...insert);
  return lines.join("\n");
}

/**
 * Append one quick-note line to the daily note for `date`.
 *
 * Security decisions:
 *  - the folder is resolved by writableDailyDir (vault.root inside
 *    workspaceRoots; realpath inside vault.root; never created through a
 *    link that leads out; never inside the Vault Studio data home);
 *  - the note itself is never a symlink (lstat, then an O_NOFOLLOW read and
 *    an atomic rename that replaces rather than follows): a write never
 *    follows a link, even one that stays inside the vault;
 *  - the text is ONE line (control and bidi characters removed, newlines
 *    collapsed), so it cannot start a heading, a task or a new section; it is
 *    capped at QUICK_NOTE_MAX and REDACTED (built-in secret shapes plus the
 *    live secret list) before it reaches the note;
 *  - the note may not grow past MAX_NOTE_BYTES (413, unchanged).
 */
export function appendQuickNote(opts: { vault: VaultConfig | undefined; workspaceRoots: string[]; date: string; text: string; time: string; secrets: readonly string[]; dataHome?: string }): { ok: true; result: QuickNoteResult } | WriteFailure {
  if (!isIsoDate(opts.date)) return { ok: false, status: 400, reason: "bad-date", error: "date must be YYYY-MM-DD" };
  const text = redactString(singleLine(opts.text, QUICK_NOTE_MAX), { secrets: opts.secrets });
  if (!text) return { ok: false, status: 400, reason: "bad-text", error: "text must not be empty" };
  const folder = writableDailyDir(opts.vault, opts.workspaceRoots, "", true, opts.dataHome);
  if (!folder.ok) return folder;
  const name = `${opts.date}.md`;
  const abs = path.join(folder.dir, name);
  const st = lstatOrUndefined(abs);
  if (st && !st.isFile()) return { ok: false, status: 403, reason: "outside", error: "the daily note is a link or not a regular file; Vault Studio only writes regular files" };
  if (st && st.size > MAX_NOTE_BYTES) return { ok: false, status: 413, reason: "too-large", error: "the daily note is larger than 1 MiB" };
  let existing: string | undefined;
  try {
    existing = readFileNoFollow(abs);
  } catch {
    return { ok: false, status: 403, reason: "outside", error: "the daily note could not be opened as a regular file" };
  }
  const line = `- ${opts.time} — ${text}`;
  const next = existing === undefined ? `# ${opts.date}\n\n${QUICK_CAPTURE_HEADING}\n\n${line}\n` : insertQuickCapture(existing, line);
  if (Buffer.byteLength(next, "utf8") > MAX_NOTE_BYTES) return { ok: false, status: 413, reason: "too-large", error: "the daily note would grow past 1 MiB" };
  writeFileAtomic(folder.dir, name, next, st ? st.mode & 0o777 : 0o644);
  const file = path.relative(folder.realRoot, abs).split(path.sep).join("/");
  return { ok: true, result: { ok: true, date: opts.date, file, line, created: existing === undefined } };
}

/** First line of every file the split writes; a file without it is never overwritten. */
export function splitMarker(date: string): string {
  return `<!-- vault-studio:split ${date} -->`;
}

/** Windows reserves these device names as a file STEM, in any case and with any extension. */
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/**
 * Wave 7 review (m2): make one file or folder name safe on Windows (the vault
 * is mirrored to a Windows host): strip trailing dots and spaces (Windows
 * drops them, so `notes.` and `notes` would collide), and give a reserved
 * stem (`con`, `NUL.md`, `com3.tar.gz`) a `-section` suffix before the first
 * dot. Exported for tests.
 */
export function windowsSafeName(name: string): string {
  const trimmed = name.replace(/[. ]+$/, "");
  const dot = trimmed.indexOf(".");
  const stem = dot < 0 ? trimmed : trimmed.slice(0, dot);
  const rest = dot < 0 ? "" : trimmed.slice(dot);
  return WINDOWS_RESERVED_RE.test(stem.trim()) ? `${stem.trim()}-section${rest}` : trimmed;
}

/** A filename-safe slug of a heading ("../../Escape" → "escape"; nothing → "section"; "Con" → "con-section"). */
export function slugOf(title: string): string {
  const s = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return windowsSafeName(s || "section");
}

/**
 * Wave 7 review (m1): the split's own record, inside the split folder: the
 * sha256 of every file it wrote. A file is replaced only when its current
 * bytes still match that record, so a user's edit is never overwritten (even
 * one that keeps the marker line). A dotfile, so it never collides with a
 * slug and most note apps hide it.
 */
export const SPLIT_MANIFEST = ".vault-studio-split.json";

interface SplitManifest {
  v: 1;
  date: string;
  /** file name → sha256 (hex) of the bytes Vault Studio last wrote. */
  files: Record<string, string>;
}

const sha256 = (s: string): string => crypto.createHash("sha256").update(s, "utf8").digest("hex");

/** Read the manifest; a missing or unreadable one is empty (so nothing marker-only is trusted). */
function readSplitManifest(dir: string, date: string): SplitManifest {
  const empty: SplitManifest = { v: 1, date, files: {} };
  let raw: string | undefined;
  try {
    raw = readFileNoFollow(path.join(dir, SPLIT_MANIFEST));
  } catch {
    return empty;
  }
  if (raw === undefined || raw.length > 256 * 1024) return empty;
  try {
    const parsed = JSON.parse(raw) as { files?: unknown };
    const files: Record<string, string> = {};
    if (parsed.files && typeof parsed.files === "object" && !Array.isArray(parsed.files)) {
      for (const [k, v] of Object.entries(parsed.files)) if (typeof v === "string" && /^[a-f0-9]{64}$/.test(v)) files[k] = v;
    }
    return { v: 1, date, files };
  } catch {
    return empty;
  }
}

/** At most this many sections are split out of one note. */
const MAX_SPLIT_SECTIONS = 50;

/**
 * Write `<dailyDir>/<date>/<slug>.md` for each `##` section of the day's note,
 * plus a README.md index of them.
 *
 * Security decisions:
 *  - the note is read under readDailyNote's rules (date validated, realpath
 *    inside vault.root, ≤ 1 MiB);
 *  - the output folder is resolved and created by writableDailyDir, so a
 *    `<date>/` folder that is a link out of the vault is refused (403) and
 *    nothing is written outside;
 *  - file names are slugs ([a-z0-9-], unique), never a heading as written;
 *  - an existing file is replaced ONLY when its first line is our marker,
 *    it is a regular file, AND its bytes still match the sha256 recorded in
 *    SPLIT_MANIFEST when we wrote it (review m1): a user's own file, an
 *    edited split file ("edited, kept"), a link, or a folder of that name is
 *    SKIPPED and reported, never touched;
 *  - file names are Windows-safe (review m2: no reserved device stems, no
 *    trailing dots or spaces), because the vault may be mirrored to Windows;
 *  - each body is redacted (a secret in the note is not copied into more
 *    files).
 */
export function splitDailyNote(opts: { vault: VaultConfig | undefined; workspaceRoots: string[]; date: string; secrets: readonly string[]; dataHome?: string }): { ok: true; result: DailySplitResult } | WriteFailure {
  const note = readDailyNote({ vault: opts.vault, workspaceRoots: opts.workspaceRoots, date: opts.date });
  if (!note.ok) return { ok: false, status: note.status, reason: note.reason, error: note.error };
  const folder = writableDailyDir(opts.vault, opts.workspaceRoots, opts.date, true, opts.dataHome);
  if (!folder.ok) return folder;
  const marker = splitMarker(opts.date);
  const relOf = (name: string): string => path.relative(folder.realRoot, path.join(folder.dir, name)).split(path.sep).join("/");
  const written: DailySplitResult["written"] = [];
  const skipped: DailySplitResult["skipped"] = [];
  // Wave 7 review (m1): a manifest that is not a regular file (a planted
  // symlink) is refused outright: writing it would follow or replace a link.
  const mst = lstatOrUndefined(path.join(folder.dir, SPLIT_MANIFEST));
  if (mst && !mst.isFile()) return { ok: false, status: 403, reason: "outside", error: `${relOf(SPLIT_MANIFEST)} is a link or not a regular file; Vault Studio only writes regular files` };
  const prev = readSplitManifest(folder.dir, opts.date);
  const next: SplitManifest = { v: 1, date: opts.date, files: { ...prev.files } };
  /**
   * Write one output file unless something that is not ours is in the way.
   * Ours means: a regular file whose first line is the marker AND whose bytes
   * still match the sha256 recorded when we wrote it. A marker file with no
   * record, or a changed one, is the user's edit: kept, reported, and its old
   * record left in place so it stays kept on every later run.
   */
  const put = (name: string, content: string): boolean => {
    const abs = path.join(folder.dir, name);
    const st = lstatOrUndefined(abs);
    if (st) {
      if (!st.isFile()) {
        skipped.push({ file: relOf(name), reason: st.isSymbolicLink() ? "is a symbolic link" : "is not a regular file" });
        return false;
      }
      let current: string | undefined;
      try {
        current = readFileNoFollow(abs);
      } catch {
        current = undefined;
      }
      if (current === undefined || current.split("\n")[0] !== marker) {
        skipped.push({ file: relOf(name), reason: "exists and was not written by Vault Studio" });
        return false;
      }
      if (prev.files[name] === undefined || prev.files[name] !== sha256(current)) {
        skipped.push({ file: relOf(name), reason: "edited, kept" });
        return false;
      }
    }
    writeFileAtomic(folder.dir, name, content);
    next.files[name] = sha256(content);
    return true;
  };
  const used = new Set<string>(["readme"]);
  const redact = (s: string): string => redactString(s, { secrets: opts.secrets });
  for (const s of note.sections.filter((x) => x.level === 2).slice(0, MAX_SPLIT_SECTIONS)) {
    const base = slugOf(s.title);
    let slug = base;
    for (let n = 2; used.has(slug); n++) slug = `${base}-${n}`;
    used.add(slug);
    const title = redact(singleLine(s.title, 200));
    const content = `${marker}\n# ${title}\n\n_From [[${opts.date}]]._\n\n${redact(s.body)}\n`;
    if (put(`${slug}.md`, content)) written.push({ title, file: relOf(`${slug}.md`) });
  }
  const index = [
    marker,
    `# ${opts.date} — daily index`,
    "",
    `- [[${opts.date}]] (the daily note)`,
    "",
    "## Sections",
    "",
    ...(written.length > 0 ? written.map((w) => `- [[${path.basename(w.file, ".md")}]]`) : ["_No sections._"]),
    "",
  ].join("\n");
  put("README.md", index);
  // The record of what this run wrote (plus the kept records of edited files).
  writeFileAtomic(folder.dir, SPLIT_MANIFEST, `${JSON.stringify(next, null, 2)}\n`);
  return { ok: true, result: { ok: true, date: opts.date, folder: relOf(""), written, skipped, index: relOf("README.md") } };
}
