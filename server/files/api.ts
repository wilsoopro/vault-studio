/**
 * server/files/api.ts — the Files view (overhaul W2-D): browse, preview,
 * upload, new folder and delete inside workspaceRoots, plus "Import
 * knowledge" (a .md/.txt file into a Brain root or into Memory). All routes
 * are on the token-gated /api router:
 *
 *   GET    /files/roots                          workspaceRoots by stable id (name + id + ok +
 *                                                needsRestart, never the absolute path), plus the Brain roots;
 *                                                a root inside a protected folder is ok:false with a reason
 *   GET    /files/tree?root=&path=               one folder level (dirs first); .git and node_modules hidden
 *   GET    /files/read?root=&path=               text preview, first 512 KB; binary -> {binary:true}
 *   GET    /files/raw?root=&path=[&download=1]   S4: the bytes, at most 25 MB, typed by an extension
 *                                                allowlist (png jpg gif webp; svg as text/plain; pdf txt md
 *                                                json csv; anything else an octet-stream attachment), with
 *                                                nosniff and a sandboxing CSP; the same guard as read
 *   POST   /files/upload?root=&path=&name=[&overwrite=1]   raw body (any type but JSON), at most 25 MB
 *   POST   /files/mkdir   {root, path, name}     one new folder in an existing folder
 *   DELETE /files?root=&path=                    one regular file (never a folder, never a link)
 *   POST   /files/import-knowledge?target=brain|memory&name=[&root=&project=&overwrite=1&replace=1]
 *          raw .md/.txt body, at most 256 KB. brain -> <brain root>/<project>/imports/<name>
 *          (project defaults to "Imported") then a Brain rescan; memory -> notes of kind
 *          fact, tagged import + the file name + import-<sha8 of the file>, source import
 *          -> {notes}. The same file again is skipped -> {notes:0, skipped:true} unless
 *          replace=1, which deletes the notes of the earlier import first. replace=1 only
 *          finds an earlier import of the byte-identical file (the import-<sha8> tag): an
 *          edited file is a new import and its notes land alongside the old ones. Not atomic: a
 *          failure at note k (memory full, store down) leaves k notes and answers the
 *          error with {notes:k}; import the same file again with replace=1 to redo it.
 *
 * Security decisions:
 *  - `root` is a stable id (sha256 of the root's real path, first 12 hex),
 *    never a path or an index, so adding or removing a root in Settings never
 *    points an open Files tab at another root's files. A root the tools'
 *    sandbox does not hold (config.json edited by hand while the server
 *    runs) is listed with needsRestart and refused (409) until restart;
 *    a root added in Settings > Folders (PUT /api/config/roots, S2) is
 *    swapped into the sandbox live and never needs one. `path` must be
 *    relative with no `..` segment and no NUL (400). Every path is then
 *    resolved through the shared fs-guard (resolveInside / ensureDirInside,
 *    realpath on both sides), so a symlink leading out of the root is refused
 *    (403) and nothing is ever read, written or listed outside it;
 *  - every read and write also passes Sandbox.confineWrite, so the data
 *    home's guarded files (settings, secrets, token, lessons, ...), the
 *    capture store and anything inside a .git folder are refused (403) even
 *    when a workspace root contains them;
 *  - review M1: the credential and settings folders kiro is denied
 *    (sensitivePaths: ~/.ssh, ~/.aws, ~/.gnupg, ~/.kiro, kiro-cli's login
 *    store, ~/.config/gh, plus the data home's guarded files) are refused
 *    (403) on EVERY route, matched on the lexical path and on the real path,
 *    and are never listed, so a root that contains the home folder (chatCwd
 *    falls back to it) does not hand ~/.ssh or ~/.aws to the token holder;
 *  - re-review N1: every entry under the user home whose first segment below
 *    the home starts with "." (~/.bashrc, ~/.profile, ~/.zshrc, ~/.gitconfig,
 *    ~/.config/**, ~/.local/**, and the credential folders above) is refused
 *    (403) on every route the same way and never listed, so a shell start-up
 *    file or a systemd user unit cannot be written through the Files view.
 *    The sensitivePaths check stays: the data home may sit outside the home;
 *  - the raw body parsers are mounted on the two upload routes ONLY (the
 *    app-wide JSON limit of 8 MB is unchanged) and run after requireAuth, so
 *    an unauthenticated caller never gets a body buffered. A JSON-typed body
 *    has already been parsed by the app-wide parser and is refused (400);
 *  - a file name is one segment: no / \ .., no control characters, at most
 *    200 bytes (UTF-8, so the temp name stays under 255). Writes go through
 *    writeFileAtomic (exclusive temp file, then rename, so a link swapped in
 *    is replaced, never written through) and never replace an existing file
 *    unless overwrite=1, which keeps the replaced file's mode;
 *  - delete removes one regular file; folders are never removed here.
 * Logging: root ids, byte and note counts only, never file names or text.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream";
import express, { type Request, type RequestHandler, type Response, type Router } from "express";
import { z } from "zod/v3";
import type { FileEntry, FilePreview, FileRoot } from "../../shared/types.js";
import { brainRootsProblem, BRAIN_IMPORTS_DIR } from "../brain.js";
import { ensureDirInside, isWithin, lstatOrUndefined, realpathOrUndefined, resolveInside, writeFileAtomic, plannedRealPath } from "../fs-guard.js";
import { createFsDeny } from "../fs-deny.js";
import { MEMORY_LIMITS, MemoryFullError, MemoryInputError, MemoryUnavailableError, type MemoryStore } from "../memory/store.js";
import { SandboxError } from "../tools/sandbox.js";
import { SETTINGS_PATHS as SP } from "../../shared/settings-paths.js";

/** Largest upload (bytes). */
export const UPLOAD_MAX_BYTES = 25 * 1024 * 1024;
/** Largest knowledge import (bytes): the Brain reads at most 256 KB of one file. */
export const KNOWLEDGE_MAX_BYTES = 256 * 1024;
/** Largest text preview (bytes); a longer file is shown cut, with truncated:true. */
export const PREVIEW_MAX_BYTES = 512 * 1024;
/** Entries one tree call lists. */
export const TREE_MAX_ENTRIES = 2000;
/** Notes one memory import may create. */
export const IMPORT_MAX_NOTES = 500;
/** Folder names the tree never lists. */
const HIDDEN = new Set([".git", "node_modules"]);
/** Review n2: a file name's UTF-8 bytes (the atomic temp name adds ~30 more, under 255). */
const NAME_MAX = 200;
const PATH_MAX = 4096;
/** Bytes looked at for a NUL when deciding "binary". */
const SNIFF_BYTES = 8192;
const TEXT_EXT_RE = /\.(md|txt)$/i;
const TAG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

/** S4: the largest file /files/raw (and /artifacts/raw) streams (bytes). */
export const RAW_MAX_BYTES = 25 * 1024 * 1024;
/** S4: the content type served when the extension is not in RAW_TYPES (always as an attachment). */
export const RAW_FALLBACK_TYPE = "application/octet-stream";
/**
 * S4: the content types /files/raw serves, by extension (an allowlist; the
 * bytes are never sniffed). SVG is served as text/plain, never as an image:
 * an SVG can carry script, and text/plain + nosniff can never run it.
 */
const RAW_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "text/plain; charset=utf-8",
  pdf: "application/pdf",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  json: "application/json; charset=utf-8",
  csv: "text/csv; charset=utf-8",
};
/**
 * S4: a raw response opened directly (not through the app) is a sandboxed
 * document with no script and no network, whatever its type says.
 */
const RAW_CSP = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox";

/** S4: the content type /files/raw serves `name` with. */
export function rawContentType(name: string): string {
  const ext = path.extname(name).slice(1).toLowerCase();
  return Object.prototype.hasOwnProperty.call(RAW_TYPES, ext) ? RAW_TYPES[ext]! : RAW_FALLBACK_TYPE;
}

/** S4: true when the app can show a file of this served type (an image, markdown or plain text). */
export function isPreviewableType(mime: string): boolean {
  return /^image\/(png|jpeg|gif|webp)$/.test(mime) || /^(text\/(plain|markdown|csv)|application\/json)(;|$)/.test(mime);
}

/** S4: a Content-Disposition header for `name` (an ASCII fallback plus the RFC 5987 UTF-8 form). */
export function contentDisposition(type: "inline" | "attachment", name: string): string {
  // eslint-disable-next-line no-control-regex
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  // RFC 5987 attr-chars only: encodeURIComponent leaves ' ( ) * as they are.
  const utf8 = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${type}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

/** A refusal with its HTTP status. */
export class FilesError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface CreateFilesDeps {
  /** config.workspaceRoots, read per request. */
  roots: () => readonly string[];
  /**
   * The tools' sandbox: its confineWrite refuses protected data-home files
   * and .git; its `roots` are the real roots it holds now (S2: swapped live
   * by PUT /api/config/roots; review m1: a root config lists that the
   * sandbox does not hold is listed with needsRestart).
   */
  sandbox: { confineWrite(target: string): string; readonly roots: readonly string[] };
  /** The data home (review M1: its guarded files are in the credential deny list too). */
  dataHome: string;
  /**
   * Review M1: the user home whose credential folders are refused (default
   * os.homedir()). Tests point it at a fixture home.
   */
  userHome?: string;
  brain: { roots: () => readonly string[]; refresh: () => Promise<{ projects: number; truncated: boolean }> };
  memory: Pick<MemoryStore, "add" | "idsWithTag" | "remove">;
  log?: (msg: string) => void;
}

export interface Files {
  registerApiRoutes: (api: Router) => void;
  /** S2: the GET /files/roots list (Settings > Folders reads it after a change). */
  listRoots: () => FileRoot[];
  /**
   * S4: the workspace root (stable id, display name) and root-relative path
   * of an absolute path, or undefined when it is in no usable root or is a
   * path the Files view refuses. Never touches the file's content.
   */
  locate: (abs: string) => { root: string; rootName: string; path: string } | undefined;
  /**
   * S4: true when the Files view refuses `abs` (a credential folder or a hidden entry under the home).
   * Fix2 (review W1 MAJOR 1): `root` names the folder `abs` was reached through (a build worktree),
   * so an area that CONTAINS that folder — the default data home ~/.vault-studio — is not applied
   * inside it (fs-deny.ts `check(p, root)`); credential folders outside it still are.
   */
  refused: (abs: string, root?: string) => boolean;
}

/**
 * S4: stream one regular file with the RAW_TYPES content type, nosniff and a
 * sandboxing CSP, through one fd that does not follow a link. A type outside
 * the allowlist (and every request with `download`) is an attachment.
 * Refuses (FilesError) a non-file (400) and a file over RAW_MAX_BYTES (413).
 */
export function sendRawFile(res: Response, real: string, name: string, download: boolean): void {
  const fd = fs.openSync(real, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  let handedOff = false;
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new FilesError(400, "not a file");
    if (st.size > RAW_MAX_BYTES) throw new FilesError(413, `the file is larger than ${RAW_MAX_BYTES / 1024 / 1024} MB`);
    const type = rawContentType(name);
    res.setHeader("Content-Type", type);
    res.setHeader("Content-Length", String(st.size));
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", RAW_CSP);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Disposition", contentDisposition(download || type === RAW_FALLBACK_TYPE ? "attachment" : "inline", name));
    if (st.size === 0) return void res.end();
    // Exactly the bytes Content-Length promised (a file that grows meanwhile is cut there).
    const stream = fs.createReadStream(real, { fd, autoClose: true, start: 0, end: st.size - 1 });
    handedOff = true;
    // pipeline destroys the read stream (and closes the fd) when the client goes away mid-file.
    pipeline(stream, res, () => undefined);
  } finally {
    if (!handedOff) fs.closeSync(fd);
  }
}

/** One query value, or undefined; a repeated key (an array) is refused. */
function one(req: Request, key: string): string | undefined {
  const v = req.query[key];
  if (v === undefined) return undefined;
  if (typeof v !== "string") throw new FilesError(400, `${key} must be given once`);
  return v;
}

/**
 * A path relative to the root, normalised to "/" separators ("" = the root).
 * Lexical refusals only (400); containment is fs-guard's job.
 */
export function relativePath(raw: string | undefined): string {
  const p = raw ?? "";
  if (p.length > PATH_MAX) throw new FilesError(400, `path must be at most ${PATH_MAX} characters`);
  if (p.includes("\0")) throw new FilesError(400, "path must not contain a NUL byte");
  if (p.startsWith("/") || p.startsWith("\\") || /^[A-Za-z]:/.test(p) || path.isAbsolute(p)) throw new FilesError(400, "path must be relative to the root, not absolute");
  const parts = p.split(/[\\/]+/).filter((s) => s !== "" && s !== ".");
  if (parts.includes("..")) throw new FilesError(400, "path must not contain '..'");
  return parts.join("/");
}

/** Why `name` is not one safe file or folder name, or null. */
export function nameProblem(name: string | undefined): string | null {
  if (!name) return "name is required";
  if (Buffer.byteLength(name, "utf8") > NAME_MAX) return `name must be at most ${NAME_MAX} bytes`;
  if (/[\\/]/.test(name)) return "name must not contain / or \\";
  if (name.includes("..") || name === ".") return "name must not contain '..'";
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(name)) return "name must not contain control characters";
  if (name.trim() !== name || !name.trim()) return "name must not start or end with a space";
  return null;
}

function checkedName(name: string | undefined): string {
  const problem = nameProblem(name);
  if (problem) throw new FilesError(400, problem);
  return name!;
}

/** A memory tag from a file name (letters, digits, . _ -; at most 32). */
export function tagFromName(name: string): string {
  const t = name.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 32);
  return TAG_RE.test(t) ? t : "file";
}

/**
 * Review m1: a root's stable id — the first 12 hex of sha256 over its real
 * path (the resolved path when it does not exist), so the id never shifts
 * when another root is added or removed.
 */
export function rootId(configured: string): string {
  const abs = path.resolve(configured);
  const real = realpathOrUndefined(abs) ?? abs;
  return crypto.createHash("sha256").update(real).digest("hex").slice(0, 12);
}

/** Review m4: the per-file memory tag, import-<first 8 hex of sha256 over the bytes>. */
export function importTag(bytes: Buffer): string {
  return `import-${crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 8)}`;
}

/** Review M1: fold case on a case-insensitive filesystem (darwin / win32), as the sandbox does. */
const CASE_FOLD = process.platform === "darwin" || process.platform === "win32";
const fold = (p: string): string => (CASE_FOLD ? p.toLowerCase() : p);
const CREDENTIAL_REFUSAL = "that path is a credential or settings folder; the Files view never opens it";
/** Re-review N1: the refusal for a dot entry (~/.bashrc, ~/.config/**, ...) under the user home. */
const HOME_DOT_REFUSAL = "that path is a hidden file under the home folder; the Files view never opens it";
/** Re-review N2: the /files/roots reason for a root that lies inside a refused area. */
const PROTECTED_ROOT_REASON = "inside a protected folder";

/**
 * Split a document into memory notes of at most `max` characters: a new
 * note at every Markdown heading; a section too long for one note is packed
 * paragraph by paragraph (blank-line separated), and one paragraph longer
 * than `max` is cut into pieces. Blank notes are dropped.
 */
export function splitIntoNotes(text: string, max: number = MEMORY_LIMITS.maxText): string[] {
  const sections: string[] = [];
  let cur: string[] = [];
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (/^#{1,6}\s/.test(line) && cur.some((l) => l.trim())) {
      sections.push(cur.join("\n"));
      cur = [];
    }
    cur.push(line);
  }
  sections.push(cur.join("\n"));
  const notes: string[] = [];
  const push = (s: string): void => {
    if (s.trim()) notes.push(s.trim());
  };
  for (const raw of sections) {
    const s = raw.trim();
    if (s.length <= max) {
      push(s);
      continue;
    }
    let buf = "";
    for (const p of s.split(/\n[ \t]*\n/)) {
      const para = p.trim();
      if (!para) continue;
      if (para.length > max) {
        push(buf);
        buf = "";
        for (let i = 0; i < para.length; i += max) push(para.slice(i, i + max));
        continue;
      }
      if (buf && buf.length + 2 + para.length > max) {
        push(buf);
        buf = para;
      } else buf = buf ? `${buf}\n\n${para}` : para;
    }
    push(buf);
  }
  return notes;
}

/** A raw body parser for one route, answering 413 / 400 as JSON. */
function rawBody(limit: number): RequestHandler {
  const parse = express.raw({ type: () => true, limit });
  const limitText = limit >= 1024 * 1024 ? `${limit / 1024 / 1024} MB` : `${limit / 1024} KB`;
  return (req, res, next) => {
    parse(req, res, (err?: unknown) => {
      if (!err) return next();
      if ((err as { type?: string }).type === "entity.too.large") res.status(413).json({ error: `the file is larger than ${limitText}` });
      else res.status(400).json({ error: "could not read the upload body" });
    });
  };
}

/** The uploaded bytes. A JSON-typed body was already parsed by the app-wide parser: refused. */
function bodyBytes(req: Request): Buffer {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (req.is("application/json")) throw new FilesError(400, "send the file as application/octet-stream, not JSON");
  return Buffer.alloc(0);
}

/** The upload's file name: ?name=, else the X-File-Name header (URI-encoded). */
function uploadName(req: Request): string | undefined {
  const q = one(req, "name");
  if (q !== undefined) return q;
  const h = req.headers["x-file-name"];
  if (typeof h !== "string") return undefined;
  try {
    return decodeURIComponent(h);
  } catch {
    throw new FilesError(400, "X-File-Name is not valid URI encoding");
  }
}

function hasNul(buf: Buffer, n: number): boolean {
  return buf.subarray(0, Math.min(n, buf.length)).includes(0);
}

export function createFiles(deps: CreateFilesDeps): Files {
  const log = deps.log ?? ((m: string) => console.warn(m));

  function sendError(res: Response, err: unknown): void {
    if (err instanceof FilesError) return void res.status(err.status).json({ error: err.message });
    if (err instanceof SandboxError) {
      const out = /escapes workspace roots/.test(err.message);
      return void res.status(403).json({ error: out ? "that path leads outside the workspace root" : "that path is protected (a Vault Studio data-home file, or inside a .git folder)" });
    }
    if (err instanceof MemoryInputError || err instanceof MemoryFullError || err instanceof MemoryUnavailableError) return void res.status(err.status).json({ error: err.message });
    // Never the message: it would quote the absolute path.
    log(`[files] request failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})`);
    res.status(500).json({ error: "the file operation failed" });
  }
  const route =
    (fn: (req: Request, res: Response) => void | Promise<void>) =>
    async (req: Request, res: Response): Promise<void> => {
      try {
        await fn(req, res);
      } catch (err) {
        sendError(res, err);
      }
    };

  /** The real path of the workspace root whose stable id is `id` (review m1). */
  function rootById(id: string | undefined): string {
    if (id === undefined || !/^[0-9a-f]{12}$/.test(id)) throw new FilesError(400, "root must be a root id from /api/files/roots");
    const configured = deps.roots().find((r) => rootId(r) === id);
    if (configured === undefined) throw new FilesError(404, "no such root");
    const real = realpathOrUndefined(path.resolve(configured));
    if (!real || !fs.statSync(real).isDirectory()) throw new FilesError(404, "that root folder does not exist");
    if (!heldBySandbox(real)) throw new FilesError(409, `that root is not active yet (config.json was edited while Vault Studio runs); add it in ${SP.folders} or restart`);
    return real;
  }

  /** Review m1: true when the tools' sandbox (live roots, S2) confines to (a folder holding) `real`. */
  function heldBySandbox(real: string): boolean {
    return deps.sandbox.roots.some((r) => isWithin(fold(real), fold(r)));
  }

  /**
   * Review M1 + re-review N1, shared with the agent tools' sandbox since S5
   * (server/fs-deny.ts): the credential and settings folders (sensitivePaths()
   * for the user home, with the data home's guarded files) and every dot
   * entry directly under the user home — ~/.bashrc, ~/.profile, ~/.gitconfig,
   * ~/.config/**, ~/.local/** — matched as given and as the real path it
   * would land on (a home reached through a symlink still matches). Strict
   * here: no root exemption, so a root inside one of them is listed as protected.
   */
  const fsDeny = createFsDeny({ dataHome: deps.dataHome, userHome: deps.userHome ?? os.homedir() });

  /** The 403 message for a path the Files view never opens, or null. */
  function refusal(p: string, root?: string): string | null {
    const kind = fsDeny.check(p, root);
    if (kind === "credential") return CREDENTIAL_REFUSAL;
    if (kind === "home-dot") return HOME_DOT_REFUSAL;
    return null;
  }

  /**
   * Refuse credential folders (review M1) and hidden entries under the user
   * home (re-review N1), then protected data-home files and .git
   * (Sandbox.confineWrite). Returns the path.
   */
  function guard(p: string): string {
    const refused = refusal(p);
    if (refused) throw new FilesError(403, refused);
    deps.sandbox.confineWrite(p);
    return p;
  }

  /** An EXISTING path inside the root, realpath'd (every symlink followed and checked). */
  function existing(realRoot: string, rel: string): string {
    // Protected paths are refused before existence is looked at (no "does it exist" answer).
    guard(path.resolve(realRoot, rel));
    const r = resolveInside(path.resolve(realRoot, rel), realRoot);
    if (r === "missing") throw new FilesError(404, "no such file or folder");
    if (r === "outside") throw new FilesError(403, "that path leads outside the workspace root");
    return guard(r);
  }

  /** An existing folder to write into (ensureDirInside, no creation). */
  function writableDir(realRoot: string, rel: string, create = false): string {
    // Review M1: refused before anything is looked at or created, and again once resolved.
    guard(path.resolve(realRoot, rel));
    const d = ensureDirInside(realRoot, rel, create);
    if (d === "missing") throw new FilesError(404, "no such folder");
    if (d === "outside") throw new FilesError(403, "that folder is outside the workspace root (or is not a folder)");
    return guard(d);
  }

  /** Write `name` into `dir` atomically; 409 when it exists and overwrite is not set. */
  function writeInto(dir: string, name: string, bytes: Buffer, overwrite: boolean): void {
    const target = guard(path.join(dir, name));
    const st = lstatOrUndefined(target);
    if (st?.isDirectory()) throw new FilesError(409, "a folder of that name already exists");
    if (st && !overwrite) throw new FilesError(409, "a file of that name already exists (pass overwrite=1 to replace it)");
    // Review n3: a replaced regular file keeps its permission bits (never setuid/setgid/sticky).
    writeFileAtomic(dir, name, bytes, st?.isFile() ? st.mode & 0o777 : undefined);
  }

  function list(dir: string, realRoot: string): { entries: FileEntry[]; hidden: number; truncated: boolean } {
    const entries: FileEntry[] = [];
    let hidden = 0;
    let truncated = false;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (HIDDEN.has(ent.name)) continue;
      if (entries.length >= TREE_MAX_ENTRIES) {
        truncated = true;
        break;
      }
      const abs = path.join(dir, ent.name);
      let real = abs;
      if (ent.isSymbolicLink()) {
        const r = resolveInside(abs, realRoot);
        // A link that leads out of the root (or nowhere) is not listed.
        if (r === "missing" || r === "outside") {
          hidden++;
          continue;
        }
        real = r;
      }
      // Review M1 / re-review N1: a credential folder, or a hidden entry under
      // the user home, is never listed (and not counted in `hidden`, which
      // the view describes as links leading out).
      if (refusal(real)) continue;
      let st: fs.Stats;
      try {
        st = fs.statSync(real);
      } catch {
        continue;
      }
      if (!st.isDirectory() && !st.isFile()) continue;
      entries.push({ name: ent.name, type: st.isDirectory() ? "dir" : "file", size: st.isFile() ? st.size : 0, mtime: Math.round(st.mtimeMs) });
    }
    entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1));
    return { entries, hidden, truncated };
  }

  /** Read at most PREVIEW_MAX_BYTES of a regular file through one fd that does not follow a link. */
  function preview(real: string, rel: string): FilePreview {
    const fd = fs.openSync(real, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile()) throw new FilesError(400, "not a file");
      const size = st.size;
      const mtime = Math.round(st.mtimeMs);
      const buf = Buffer.alloc(Math.min(size, PREVIEW_MAX_BYTES));
      let got = 0;
      while (got < buf.length) {
        const n = fs.readSync(fd, buf, got, buf.length - got, got);
        if (n === 0) break;
        got += n;
      }
      const bytes = buf.subarray(0, got);
      if (hasNul(bytes, SNIFF_BYTES)) return { path: rel, size, mtime, binary: true };
      return { path: rel, size, mtime, binary: false, text: bytes.toString("utf8"), truncated: size > got };
    } finally {
      fs.closeSync(fd);
    }
  }

  const MkdirSchema = z.object({ root: z.string(), path: z.string().max(PATH_MAX).optional(), name: z.string() }).strict();
  const RawQuerySchema = z.object({ root: z.string().optional(), path: z.string().optional(), download: z.enum(["0", "1"]).optional() });

  /** S4: see Files.locate. */
  function locate(abs: string): { root: string; rootName: string; path: string } | undefined {
    const target = plannedRealPath(path.resolve(abs));
    if (refusal(target)) return undefined;
    try {
      deps.sandbox.confineWrite(target);
    } catch {
      // A protected data-home file, a .git entry, or outside every root: /files/raw would refuse it.
      return undefined;
    }
    for (const configured of deps.roots()) {
      const real = realpathOrUndefined(path.resolve(configured));
      if (!real || !heldBySandbox(real) || refusal(real)) continue;
      if (!isWithin(fold(target), fold(real)) || fold(target) === fold(real)) continue;
      const rel = path.relative(real, target).split(path.sep).join("/");
      return { root: rootId(configured), rootName: path.basename(real) || configured, path: rel };
    }
    return undefined;
  }

  /** The workspace roots by stable id, as GET /files/roots lists them. */
  function listRoots(): FileRoot[] {
    // Review m1: stable ids; n1: no absolute path (it names the account in the browser).
    const seen = new Set<string>();
    const roots: FileRoot[] = [];
    for (const r of deps.roots()) {
      const id = rootId(r);
      if (seen.has(id)) continue;
      seen.add(id);
      const real = realpathOrUndefined(path.resolve(r));
      const name = path.basename(real ?? path.resolve(r)) || r;
      // Re-review N2: a root inside a refused area is listed, but never as usable.
      if (real !== undefined && refusal(real)) {
        roots.push({ id, name, ok: false, needsRestart: false, reason: PROTECTED_ROOT_REASON });
        continue;
      }
      const ok = real !== undefined && fs.statSync(real).isDirectory();
      roots.push({ id, name, ok, needsRestart: ok && !heldBySandbox(real) });
    }
    return roots;
  }

  function registerApiRoutes(api: Router): void {
    api.get(
      "/files/roots",
      route((_req, res) => {
        const roots = listRoots();
        const brainRoots = deps.brain.roots().map((r, i) => ({ id: String(i), name: path.basename(path.resolve(r)) || r }));
        res.json({ roots, brainRoots, limits: { uploadBytes: UPLOAD_MAX_BYTES, knowledgeBytes: KNOWLEDGE_MAX_BYTES, previewBytes: PREVIEW_MAX_BYTES } });
      }),
    );

    api.get(
      "/files/tree",
      route((req, res) => {
        const realRoot = rootById(one(req, "root"));
        const rel = relativePath(one(req, "path"));
        const dir = guard(existing(realRoot, rel));
        if (!fs.statSync(dir).isDirectory()) throw new FilesError(400, "not a folder");
        res.json({ root: one(req, "root"), path: rel, ...list(dir, realRoot) });
      }),
    );

    api.get(
      "/files/read",
      route((req, res) => {
        const realRoot = rootById(one(req, "root"));
        const rel = relativePath(one(req, "path"));
        if (!rel) throw new FilesError(400, "path must name a file");
        const real = guard(existing(realRoot, rel));
        if (!fs.statSync(real).isFile()) throw new FilesError(400, "not a file");
        res.json(preview(real, rel));
      }),
    );

    // S4: the file's bytes, for <img> previews (as an object URL) and Download.
    api.get(
      "/files/raw",
      route((req, res) => {
        const q = RawQuerySchema.safeParse({ root: one(req, "root"), path: one(req, "path"), download: one(req, "download") });
        if (!q.success) throw new FilesError(400, q.error.issues[0]?.message ?? "invalid query");
        const realRoot = rootById(q.data.root);
        const rel = relativePath(q.data.path);
        if (!rel) throw new FilesError(400, "path must name a file");
        const real = guard(existing(realRoot, rel));
        sendRawFile(res, real, path.posix.basename(rel), q.data.download === "1");
      }),
    );

    api.post(
      "/files/upload",
      rawBody(UPLOAD_MAX_BYTES),
      route((req, res) => {
        const id = one(req, "root");
        const realRoot = rootById(id);
        const rel = relativePath(one(req, "path"));
        const name = checkedName(uploadName(req));
        const bytes = bodyBytes(req);
        const dir = writableDir(realRoot, rel);
        writeInto(dir, name, bytes, one(req, "overwrite") === "1");
        log(`[files] uploaded ${bytes.length} byte(s) into root ${id}`);
        res.status(201).json({ path: rel ? `${rel}/${name}` : name, size: bytes.length });
      }),
    );

    api.post(
      "/files/mkdir",
      route((req, res) => {
        const p = MkdirSchema.safeParse(req.body ?? {});
        if (!p.success) throw new FilesError(400, p.error.issues[0]?.message ?? "invalid body");
        const realRoot = rootById(p.data.root);
        const rel = relativePath(p.data.path);
        const name = checkedName(p.data.name);
        const parent = writableDir(realRoot, rel);
        const target = guard(path.join(parent, name));
        if (lstatOrUndefined(target)) throw new FilesError(409, "something of that name already exists");
        // One segment into an already-checked real folder: never recursive.
        fs.mkdirSync(target);
        const childRel = rel ? `${rel}/${name}` : name;
        writableDir(realRoot, childRel);
        log(`[files] new folder in root ${p.data.root}`);
        res.status(201).json({ path: childRel });
      }),
    );

    api.delete(
      "/files",
      route((req, res) => {
        const id = one(req, "root");
        const realRoot = rootById(id);
        const rel = relativePath(one(req, "path"));
        if (!rel) throw new FilesError(400, "path must name a file");
        const parent = writableDir(realRoot, path.posix.dirname(rel) === "." ? "" : path.posix.dirname(rel));
        const target = path.join(parent, path.posix.basename(rel));
        // Review M1 / re-review N1: a protected file is refused before its existence is looked at.
        const refused = refusal(target);
        if (refused) throw new FilesError(403, refused);
        const st = lstatOrUndefined(target);
        if (!st) throw new FilesError(404, "no such file");
        if (st.isSymbolicLink()) throw new FilesError(400, "links are not deleted here");
        if (st.isDirectory()) throw new FilesError(400, "only files can be deleted here; folders are never removed");
        if (!st.isFile()) throw new FilesError(400, "not a regular file");
        fs.unlinkSync(guard(target));
        log(`[files] deleted one file in root ${id}`);
        res.json({ ok: true });
      }),
    );

    api.post(
      "/files/import-knowledge",
      rawBody(KNOWLEDGE_MAX_BYTES),
      route(async (req, res) => {
        const target = one(req, "target");
        if (target !== "brain" && target !== "memory") throw new FilesError(400, "target must be brain or memory");
        const name = checkedName(uploadName(req));
        if (!TEXT_EXT_RE.test(name)) throw new FilesError(400, "only .md and .txt files can be imported as knowledge");
        const bytes = bodyBytes(req);
        if (bytes.length === 0) throw new FilesError(400, "the file is empty");
        if (hasNul(bytes, bytes.length)) throw new FilesError(400, "that is not a text file");
        const text = bytes.toString("utf8");

        if (target === "memory") {
          const notes = splitIntoNotes(text);
          if (notes.length === 0) throw new FilesError(400, "the file has no text");
          if (notes.length > IMPORT_MAX_NOTES) throw new FilesError(400, `the file splits into ${notes.length} notes; at most ${IMPORT_MAX_NOTES} per import`);
          const tag = importTag(bytes);
          const tags = ["import", tagFromName(name), tag];
          // Review m4: the same bytes again are skipped, unless replace=1 drops the earlier import first.
          const earlier = deps.memory.idsWithTag(tag);
          if (earlier.length > 0) {
            if (one(req, "replace") !== "1") {
              log(`[files] memory import skipped: the same file is already imported (${earlier.length} note(s))`);
              return void res.status(200).json({ target, notes: 0, skipped: true });
            }
            for (const id of earlier) deps.memory.remove(id);
            log(`[files] memory import replaces ${earlier.length} earlier note(s)`);
          }
          let added = 0;
          try {
            for (const n of notes) {
              deps.memory.add({ text: n, kind: "fact", tags, source: "import" });
              added++;
            }
          } catch (err) {
            log(`[files] memory import stopped after ${added} of ${notes.length} note(s)`);
            if (err instanceof MemoryInputError || err instanceof MemoryFullError || err instanceof MemoryUnavailableError) {
              return void res.status(err.status).json({ error: err.message, notes: added });
            }
            throw err;
          }
          log(`[files] imported ${added} memory note(s)`);
          return void res.status(201).json({ target, notes: added });
        }

        // target === "brain"
        const brainRoots = deps.brain.roots();
        if (brainRoots.length === 0) throw new FilesError(409, "no Brain root is set; add one under Settings, Home first");
        const idx = one(req, "root") ?? "0";
        if (!/^\d{1,2}$/.test(idx) || brainRoots[Number(idx)] === undefined) throw new FilesError(404, "no such Brain root");
        const configured = brainRoots[Number(idx)]!;
        if (brainRootsProblem([configured], deps.roots())) throw new FilesError(403, "that Brain root is not inside your workspace roots");
        const realBrain = realpathOrUndefined(path.resolve(configured));
        if (!realBrain || !fs.statSync(realBrain).isDirectory()) throw new FilesError(404, "that Brain root folder does not exist");
        const project = checkedName(one(req, "project") ?? "Imported");
        if (project.startsWith(".")) throw new FilesError(400, "a project name must not start with '.'");
        // The sandbox sees the planned folder BEFORE anything is created in it.
        guard(path.join(realBrain, project, BRAIN_IMPORTS_DIR, name));
        const dir = writableDir(realBrain, `${project}/${BRAIN_IMPORTS_DIR}`, true);
        writeInto(dir, name, bytes, one(req, "overwrite") === "1");
        log(`[files] imported ${bytes.length} byte(s) into Brain root ${idx}`);
        let rebuilt: { projects: number; truncated: boolean } | null = null;
        try {
          rebuilt = await deps.brain.refresh();
        } catch (err) {
          // The file is written; the next scan picks it up.
          log(`[files] the Brain rescan after an import failed (${(err as Error).name})`);
        }
        res.status(201).json({ target, path: `${project}/${BRAIN_IMPORTS_DIR}/${name}`, rebuilt });
      }),
    );
  }

  return { registerApiRoutes, listRoots, locate, refused: (abs: string, root?: string) => refusal(abs, root) !== null };
}
