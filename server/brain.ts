/**
 * server/brain.ts — Vault Brain (wave 2, #5): a map of the user's projects
 * built from each project's own memory files, plus full-text search.
 *
 *   GET  /brain             the snapshot (built on first use, then cached)
 *   POST /brain/rebuild     rescan now -> {ok, projects, generatedAt, truncated}
 *   GET  /brain/search?q=   full-text search over the indexed files
 *
 *   POST /brain/starter     write a short STATE.md into an allowed folder
 *
 * A project is a folder directly inside one of `brain.roots` that holds any
 * of STATE.md, FEATURES.md, BACKLOG.md or a journal/ folder of YYYY-MM-DD.md
 * entries. A root that holds those files itself is a project too (a single
 * notes folder can be added as it is). Names, tracks and tags come from the OPTIONAL
 * <home>/brain/inventory.json (the user's own inventory lives in their data
 * home, never in the repo); without it every project is "untracked".
 * Overhaul W2-D: a project's imports/ folder (.md/.txt, written by the Files
 * view's "Import knowledge -> Brain") is indexed too, and makes a folder a
 * project on its own; registerBrainRoutes returns `refresh` for that import.
 *
 * Security decisions:
 *  - every root must sit inside one of workspaceRoots, compared by REALPATH
 *    (a symlinked root that leads out is refused) — on save and on every scan;
 *  - inside a root, a project folder or memory file that is a symlink is
 *    followed only when its realpath stays inside that root's realpath;
 *    anything else is skipped and listed in `skipped`;
 *  - the walk is shallow (root → project → its files + journal/) and capped:
 *    BRAIN_LIMITS bounds projects, files read, bytes per file and bytes in
 *    total, so a huge or hostile tree cannot exhaust memory or time. Reading
 *    STOPS when a budget is spent (review MINOR 8), each file is read through
 *    one fd up to maxFileBytes, and the scan is async. Hitting a cap sets
 *    `truncated`;
 *  - paths shown to the user (cards, search hits, skipped entries) are never
 *    absolute: relative to vault.root, or from the root's own name (review
 *    PLUS, see rootLabel);
 *  - search treats the query as a literal string (no regex), and returns
 *    text snippets only; the web client renders them as text;
 *  - nothing is written: the snapshot and the search index live in memory.
 */
import fs from "node:fs";
import path from "node:path";
import type { Response, Router } from "express";
import { z } from "zod/v3";
import type { BrainConnection, BrainProject, BrainSearchHit, BrainSnapshot, Config } from "../shared/types.js";
import { isWithin, lstatOrUndefined, realpathOrUndefined } from "./fs-guard.js";
import { STARTER_FILE, writeStarter } from "./brain-starter.js";
import { createBrainWatcher, type BrainWatcherOptions } from "./brain-watch.js";

export const BRAIN_LIMITS = {
  maxProjects: 300,
  maxFiles: 3000,
  maxFileBytes: 256 * 1024,
  maxTotalBytes: 24 * 1024 * 1024,
  maxInventoryBytes: 256 * 1024,
  /** Journal folder entries listed per project (the newest are indexed first). */
  maxJournalEntries: 5000,
};
export type BrainLimits = typeof BRAIN_LIMITS;

const MEMORY_FILES = ["STATE.md", "FEATURES.md", "BACKLOG.md"] as const;
const JOURNAL_RE = /^\d{4}-\d{2}-\d{2}\.md$/;
/**
 * Overhaul W2-D: a project's `imports/` folder holds documents added with
 * the Files view's "Import knowledge -> Brain". Its .md/.txt files are
 * indexed for search (same per-file and total budgets as everything else).
 */
export const BRAIN_IMPORTS_DIR = "imports";
/** A project's `dir` when the project is the Brain folder itself, not a sub-folder. */
export const ROOT_PROJECT_DIR = ".";
const IMPORT_RE = /^[^.].*\.(md|txt)$/i;
const SEARCH_LIMIT = 50;
const SNIPPET_MAX = 200;

const InventorySchema = z.object({
  projects: z
    .record(
      z.object({
        name: z.string().max(120).optional(),
        track: z.string().max(40).optional(),
        tags: z.array(z.string().max(40)).max(20).optional(),
        stack: z.string().max(200).optional(),
        description: z.string().max(400).optional(),
      }),
    )
    .default({}),
  labels: z.record(z.object({ label: z.string().max(80), kind: z.string().max(40).optional() })).default({}),
});
type Inventory = z.infer<typeof InventorySchema>;

/** One indexed file, kept in memory for search. */
interface IndexedDoc {
  project: string;
  path: string;
  file: string;
  text: string;
}
export interface BrainIndex {
  docs: IndexedDoc[];
}

/** A workspace root's realpath (or its resolved path when it does not exist). */
function realOrResolved(p: string): string {
  const r = path.resolve(p);
  return realpathOrUndefined(r) ?? r;
}

/** Why one of these roots is not acceptable, or null. A relative root resolves against the working directory. */
export function brainRootsProblem(roots: readonly string[], workspaceRoots: readonly string[]): string | null {
  const ws = workspaceRoots.map(realOrResolved);
  for (const root of roots) {
    if (root.includes("\0")) return "brain.roots must not contain a NUL byte";
    const real = realOrResolved(root);
    if (!ws.some((w) => isWithin(real, w))) return `brain.roots: "${root}" must be inside one of workspaceRoots (${workspaceRoots.join(", ")})`;
  }
  return null;
}

function readInventory(file: string | undefined, limits: BrainLimits): { inv: Inventory; status: BrainSnapshot["inventory"] } {
  const empty: Inventory = { projects: {}, labels: {} };
  if (!file) return { inv: empty, status: "none" };
  const st = lstatOrUndefined(file);
  if (!st) return { inv: empty, status: "none" };
  if (!st.isFile() || st.size > limits.maxInventoryBytes) return { inv: empty, status: "invalid" };
  try {
    return { inv: InventorySchema.parse(JSON.parse(fs.readFileSync(file, "utf8"))), status: "ok" };
  } catch {
    return { inv: empty, status: "invalid" };
  }
}

function daysSince(iso: string | null, now: Date): number | null {
  if (!iso) return null;
  const then = Date.parse(iso.slice(0, 10));
  if (Number.isNaN(then)) return null;
  return Math.floor((now.getTime() - then) / 86_400_000);
}

function parseState(txt: string | null): BrainProject["state"] {
  if (txt === null) return { present: false, headline: null, lastUpdated: null };
  let lastUpdated: string | null = null;
  let headline: string | null = null;
  for (const line of txt.split(/\r?\n/)) {
    const lu = /\*\*Last updated:?\*\*:?\s*(.+)/i.exec(line);
    if (lu && !lastUpdated) lastUpdated = lu[1]!.trim().slice(0, 40);
    if (!headline) {
      const b = /^\*\*(.+?)\*\*/.exec(line);
      if (b && !/^Last updated/i.test(b[1]!)) headline = b[1]!.replace(/\s+/g, " ").trim().slice(0, 200);
    }
    if (lastUpdated && headline) break;
  }
  return { present: true, headline, lastUpdated };
}

function parseFeatures(txt: string | null): BrainProject["features"] {
  if (txt === null) return { present: false, count: 0, latest: null };
  const dates = [...txt.matchAll(/^##\s+(\d{4}-\d{2}-\d{2})/gm)].map((m) => m[1]!).sort();
  return { present: true, count: (txt.match(/^##\s+/gm) ?? []).length, latest: dates.at(-1) ?? null };
}

function parseBacklogTop(txt: string | null): string | null {
  const m = txt ? /^\s*1\.\s+(.+)$/m.exec(txt) : null;
  return m ? m[1]!.replace(/\s+/g, " ").trim().slice(0, 160) : null;
}

/** posix join for the paths shown to the user, starting with the root as they wrote it. */
function shownPath(root: string, ...parts: string[]): string {
  return path.posix.join(root.replace(/\\/g, "/").replace(/\/+$/, ""), ...parts);
}

/**
 * Review PLUS: how a root is SHOWN — never as an absolute path (it would put
 * the user's home directory on every card and search hit). A relative root is
 * shown as written; an absolute one relative to vault.root when it sits
 * inside it (e.g. "Projects"), else by its own folder name.
 */
export function rootLabel(root: string, vaultRoot: string | undefined): string {
  const posix = root.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!path.isAbsolute(root)) return posix || ".";
  const real = realOrResolved(root);
  if (vaultRoot) {
    const vault = realOrResolved(vaultRoot);
    if (isWithin(real, vault)) {
      const rel = path.relative(vault, real).split(path.sep).join("/");
      return rel || path.basename(vault);
    }
  }
  return path.basename(real) || "root";
}

export interface ScanOptions {
  roots: readonly string[];
  workspaceRoots: readonly string[];
  inventoryFile: string | undefined;
  now?: Date;
  limits?: BrainLimits;
  /** vault.root, so roots inside it are shown relative to it. */
  vaultRoot?: string;
  /** Test hook: called with each file actually READ. */
  onRead?: (realPath: string) => void;
}

/**
 * Read at most `max + 1` bytes of a regular file through ONE file descriptor
 * (review MINOR 8): the size check and the read see the same file, and a
 * file that grows past the cap after the check is still refused. The open
 * does not follow a final symlink (the caller already resolved it).
 */
async function readCapped(real: string, max: number): Promise<{ text: string } | { tooBig: true } | undefined> {
  let fh: fs.promises.FileHandle | undefined;
  try {
    fh = await fs.promises.open(real, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const st = await fh.stat();
    if (!st.isFile()) return undefined;
    if (st.size > max) return { tooBig: true };
    const buf = Buffer.alloc(Math.min(st.size, max) + 1);
    let got = 0;
    while (got < buf.length) {
      const { bytesRead } = await fh.read(buf, got, buf.length - got, got);
      if (bytesRead === 0) break;
      got += bytesRead;
    }
    if (got > max) return { tooBig: true };
    return { text: buf.subarray(0, got).toString("utf8") };
  } catch {
    return undefined;
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

/**
 * Scan every root under the rules in the header. Never throws for a bad
 * tree. Async (review MINOR 8): every file read awaits, so a big scan never
 * holds the event loop for its whole length, and reading STOPS once the
 * total byte budget is spent.
 */
export async function scanBrain(opts: ScanOptions): Promise<{ snapshot: BrainSnapshot; index: BrainIndex; dirs: Record<string, string> }> {
  const limits = opts.limits ?? BRAIN_LIMITS;
  const now = opts.now ?? new Date();
  const { inv, status } = readInventory(opts.inventoryFile, limits);
  const projects: BrainProject[] = [];
  // Project id -> the folder it was read from (full path). Server-side only:
  // the snapshot shows a folder by its label, and two folders can share one.
  const dirs: Record<string, string> = {};
  const docs: IndexedDoc[] = [];
  const skipped: BrainSnapshot["skipped"] = [];
  const rootsOut: BrainSnapshot["roots"] = [];
  let truncated = false;
  let files = 0;
  let bytes = 0;
  let budgetSpent = false;
  const ids = new Set<string>();

  for (const configuredRoot of opts.roots) {
    // Everything shown (cards, hits, skipped, root status) uses the label.
    const root = rootLabel(configuredRoot, opts.vaultRoot);
    const problem = brainRootsProblem([configuredRoot], opts.workspaceRoots);
    if (problem) {
      rootsOut.push({ root, ok: false, error: "this folder is not inside your workspace roots, so it was not read" });
      continue;
    }
    const realRoot = realpathOrUndefined(path.resolve(configuredRoot));
    if (!realRoot || !fs.statSync(realRoot).isDirectory()) {
      rootsOut.push({ root, ok: false, error: "the folder does not exist" });
      continue;
    }
    // `projects` counts up as this folder's projects are found.
    const rootOut: BrainSnapshot["roots"][number] = { root, ok: true, projects: 0 };
    rootsOut.push(rootOut);

    /** A path's realpath when it stays inside this root; else why not. */
    const inside = (p: string): { real: string } | { skip: string } => {
      const real = realpathOrUndefined(p);
      if (!real) return { skip: "missing" };
      return isWithin(real, realRoot) ? { real } : { skip: "symlink leaves the root" };
    };
    /**
     * Read one memory file. `present` = it exists (even when not read);
     * `text` = its content when it was read. Nothing more is read once the
     * file or byte budget is spent; a read file counts against both.
     */
    const readFile = async (abs: string, shown: string): Promise<{ present: boolean; text: string | null; tooBig?: boolean }> => {
      const st = lstatOrUndefined(abs);
      if (!st) return { present: false, text: null };
      const ok = inside(abs);
      if ("skip" in ok) {
        skipped.push({ reason: ok.skip, path: shown });
        return { present: false, text: null };
      }
      if (files >= limits.maxFiles || bytes >= limits.maxTotalBytes || budgetSpent) {
        truncated = true;
        return { present: true, text: null };
      }
      opts.onRead?.(ok.real);
      const r = await readCapped(ok.real, limits.maxFileBytes);
      if (!r) return { present: false, text: null };
      if ("tooBig" in r) {
        skipped.push({ reason: "file too large", path: shown });
        return { present: true, text: null, tooBig: true };
      }
      if (bytes + r.text.length > limits.maxTotalBytes) {
        truncated = true;
        budgetSpent = true; // nothing else is read in this scan
        return { present: true, text: null };
      }
      files++;
      bytes += r.text.length;
      return { present: true, text: r.text };
    };
    /** Add read text to the search index. */
    const index = (project: string, shown: string, file: string, text: string): void => {
      docs.push({ project, path: shown, file, text });
    };

    let entries: fs.Dirent[];
    try {
      entries = (await fs.promises.readdir(realRoot, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    } catch (err) {
      rootsOut[rootsOut.length - 1] = { root, ok: false, error: `could not read the folder (${(err as NodeJS.ErrnoException).code ?? "error"})` };
      continue;
    }
    // `null` is the root folder ITSELF: a folder picked with its own STATE.md
    // (or journal/) is one project, then each of its sub-folders is tried.
    for (const ent of [null, ...entries]) {
      if (ent?.name.startsWith(".")) continue;
      if (projects.length >= limits.maxProjects) {
        truncated = true;
        break;
      }
      const abs = ent ? path.join(realRoot, ent.name) : realRoot;
      if (ent?.isSymbolicLink()) {
        const ok = inside(abs);
        if ("skip" in ok) {
          skipped.push({ reason: ok.skip, path: shownPath(root, ent.name) });
          continue;
        }
        if (!fs.statSync(ok.real).isDirectory()) continue;
      } else if (ent && !ent.isDirectory()) continue;

      // "." keeps every shown path right for the root itself (posix join drops it).
      const dir = ent ? ent.name : ROOT_PROJECT_DIR;
      // The folder's own name: the project's id, default name and inventory key.
      const folderName = ent ? ent.name : path.basename(realRoot) || "root";
      const texts = new Map<string, string | null>();
      let any = false;
      let stateTooBig = false;
      for (const f of MEMORY_FILES) {
        const r = await readFile(path.join(abs, f), shownPath(root, dir, f));
        texts.set(f, r.text);
        if (r.present) any = true;
        if (f === "STATE.md" && r.present && r.text === null) stateTooBig = true;
      }
      // journal/: the folder itself must stay inside the root too.
      let journalNames: string[] = [];
      let journalDir: string | undefined;
      if (lstatOrUndefined(path.join(abs, "journal"))) {
        const ok = inside(path.join(abs, "journal"));
        if ("skip" in ok) skipped.push({ reason: ok.skip, path: shownPath(root, dir, "journal") });
        else if (fs.statSync(ok.real).isDirectory()) {
          journalDir = ok.real;
          try {
            journalNames = (await fs.promises.readdir(ok.real)).filter((n) => JOURNAL_RE.test(n)).sort().slice(-limits.maxJournalEntries);
          } catch {
            journalNames = [];
          }
          any = true;
        }
      }
      // Overhaul W2-D: imports/ (the folder must stay inside the root too).
      let importNames: string[] = [];
      let importsDir: string | undefined;
      if (lstatOrUndefined(path.join(abs, BRAIN_IMPORTS_DIR))) {
        const ok = inside(path.join(abs, BRAIN_IMPORTS_DIR));
        if ("skip" in ok) skipped.push({ reason: ok.skip, path: shownPath(root, dir, BRAIN_IMPORTS_DIR) });
        else if (fs.statSync(ok.real).isDirectory()) {
          importsDir = ok.real;
          try {
            importNames = (await fs.promises.readdir(ok.real)).filter((n) => IMPORT_RE.test(n)).sort().slice(0, limits.maxJournalEntries);
          } catch {
            importNames = [];
          }
          if (importNames.length > 0) any = true;
        }
      }
      if (!any) continue;

      let id = folderName;
      for (let n = 2; ids.has(id); n++) id = `${folderName}~${n}`;
      ids.add(id);
      dirs[id] = abs;
      const meta = inv.projects[folderName];
      const state = parseState(texts.get("STATE.md") ?? null);
      // A STATE.md that exists but was not read (too large, or the budget ran out) still counts as present.
      if (!state.present && stateTooBig) state.present = true;
      const features = parseFeatures(texts.get("FEATURES.md") ?? null);
      const journalLatest = journalNames.at(-1)?.replace(/\.md$/, "") ?? null;
      const latestActivity = journalLatest ?? (state.lastUpdated && /^\d{4}-\d{2}-\d{2}/.test(state.lastUpdated) ? state.lastUpdated.slice(0, 10) : null) ?? features.latest;
      const ageDays = daysSince(latestActivity, now);
      projects.push({
        id,
        name: meta?.name ?? folderName,
        dir,
        root,
        track: meta?.track ?? "untracked",
        tags: meta?.tags ?? [],
        ...(meta?.stack ? { stack: meta.stack } : {}),
        ...(meta?.description ? { description: meta.description } : {}),
        state,
        features,
        backlogTop: parseBacklogTop(texts.get("BACKLOG.md") ?? null),
        journal: { present: journalDir !== undefined, latest: journalLatest, count: journalNames.length },
        latestActivity,
        ageDays,
        active: ageDays !== null && ageDays <= 7,
      });
      rootOut.projects = (rootOut.projects ?? 0) + 1;

      for (const f of MEMORY_FILES) {
        const t = texts.get(f);
        if (t) index(id, shownPath(root, dir, f), f, t);
      }
      // Newest journal entries first, while the file AND byte budgets last.
      for (const name of [...journalNames].reverse()) {
        if (files >= limits.maxFiles || bytes >= limits.maxTotalBytes || budgetSpent) {
          truncated = true;
          break;
        }
        const shown = shownPath(root, dir, "journal", name);
        const r = journalDir ? await readFile(path.join(journalDir, name), shown) : undefined;
        if (r?.text) index(id, shown, `journal/${name}`, r.text);
      }
      // Overhaul W2-D: imported documents, while the budgets last.
      for (const name of importNames) {
        if (files >= limits.maxFiles || bytes >= limits.maxTotalBytes || budgetSpent) {
          truncated = true;
          break;
        }
        const shown = shownPath(root, dir, BRAIN_IMPORTS_DIR, name);
        const r = importsDir ? await readFile(path.join(importsDir, name), shown) : undefined;
        if (r?.text) index(id, shown, `${BRAIN_IMPORTS_DIR}/${name}`, r.text);
      }
    }
  }

  // Connections: a tag shared by two or more projects.
  const byTag = new Map<string, string[]>();
  for (const p of projects) for (const t of p.tags) byTag.set(t, [...(byTag.get(t) ?? []), p.id]);
  const connections: BrainConnection[] = [...byTag.entries()]
    .filter(([, m]) => m.length >= 2)
    .map(([tag, members]) => ({ tag, label: inv.labels[tag]?.label ?? tag, kind: inv.labels[tag]?.kind ?? "tag", members: [...members].sort() }))
    .sort((a, b) => b.members.length - a.members.length || a.tag.localeCompare(b.tag));
  const tracks: Record<string, number> = {};
  for (const p of projects) tracks[p.track] = (tracks[p.track] ?? 0) + 1;

  const snapshot: BrainSnapshot = {
    generatedAt: now.getTime(),
    roots: rootsOut,
    stats: {
      projectCount: projects.length,
      activeLast7Days: projects.filter((p) => p.active).length,
      withState: projects.filter((p) => p.state.present).length,
      withJournal: projects.filter((p) => p.journal.present).length,
      tracks,
      filesIndexed: files,
      bytesIndexed: bytes,
    },
    truncated,
    skipped,
    inventory: status,
    connections,
    projects,
  };
  return { snapshot, index: { docs }, dirs };
}

const FILE_RANK: Record<string, number> = { "STATE.md": 0, "FEATURES.md": 1, "BACKLOG.md": 2 };

/** Literal, case-insensitive full-text search. */
export function searchBrain(index: BrainIndex, q: string, limit = SEARCH_LIMIT): { hits: BrainSearchHit[]; total: number } {
  const needle = q.trim().toLowerCase();
  if (!needle) return { hits: [], total: 0 };
  const hits: BrainSearchHit[] = [];
  for (const d of index.docs) {
    const hay = d.text.toLowerCase();
    let count = 0;
    let first = -1;
    for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) {
      if (first < 0) first = at;
      count++;
    }
    if (count === 0) continue;
    const lineNo = d.text.slice(0, first).split("\n").length;
    const line = d.text.split("\n")[lineNo - 1] ?? "";
    const col = first - d.text.lastIndexOf("\n", first - 1) - 1;
    const start = Math.max(0, Math.min(col - 60, line.length - SNIPPET_MAX));
    const snippet = (start > 0 ? "…" : "") + line.slice(start, start + SNIPPET_MAX).trim() + (line.length > start + SNIPPET_MAX ? "…" : "");
    hits.push({ project: d.project, path: d.path, file: d.file, line: lineNo, snippet, count });
  }
  hits.sort((a, b) => b.count - a.count || (FILE_RANK[a.file] ?? 3) - (FILE_RANK[b.file] ?? 3) || a.path.localeCompare(b.path));
  return { hits: hits.slice(0, limit), total: hits.length };
}

export interface BrainRouteDeps {
  config: Config;
  inventoryFile: string;
  /**
   * Rebuild by itself when a note changes under a Brain folder (see
   * brain-watch.ts). Off unless set, so a caller that never calls `close`
   * (a unit test of one route) opens no watcher.
   */
  watch?: boolean;
  /** Watcher settings (tests: a small folder cap, one watch per folder on any platform). */
  watchOptions?: Pick<BrainWatcherOptions, "perDirectory" | "maxDirs" | "watch" | "quietMs" | "maxWaitMs">;
  log?: (msg: string) => void;
  now?: () => Date;
}

export function registerBrainRoutes(
  api: Router,
  deps: BrainRouteDeps,
): {
  refresh: () => Promise<{ projects: number; truncated: boolean }>;
  snapshot: () => Promise<BrainSnapshot>;
  /** The snapshot with each project's own folder (full path, by project id); never sent as is. */
  located: () => Promise<{ snapshot: BrainSnapshot; dirs: Record<string, string> }>;
  close: () => void;
} {
  const log = deps.log ?? (() => undefined);
  let closed = false;
  /** `folders`: the Brain folders as configured when the scan started, in `snapshot.roots` order. */
  type Scan = { snapshot: BrainSnapshot; index: BrainIndex; dirs: Record<string, string>; folders: string[] };
  let cache: ({ key: string } & Scan) | undefined;
  // Auto rebuild: the watcher follows the folders of the latest scan, so a
  // changed folder list closes the old watchers at the next scan.
  const watcher = deps.watch
    ? createBrainWatcher({
        ...deps.watchOptions,
        log,
        onChange: () => {
          refresh().catch((err: unknown) => log(`[brain] the automatic rescan failed (${(err as Error).name})`));
        },
      })
    : undefined;
  // Review MINOR 8: one scan at a time. A rebuild (or first use) while a scan
  // runs joins it rather than starting another, so concurrent requests cannot
  // multiply the I/O.
  let inflight: { key: string; p: Promise<Scan> } | undefined;
  const key = (): string => JSON.stringify([deps.config.brain.roots, deps.config.workspaceRoots, deps.config.vault?.root ?? ""]);
  const rebuild = (): Promise<Scan> => {
    const k = key();
    if (inflight && inflight.key === k) return inflight.p;
    const folders = [...deps.config.brain.roots];
    // Only folders the scan itself would read are watched (inside the allowed folders).
    // After close() (shutdown) a late scan must not open them again.
    if (!closed) watcher?.sync(folders.filter((r) => brainRootsProblem([r], deps.config.workspaceRoots) === null));
    const p = scanBrain({
      roots: folders,
      workspaceRoots: deps.config.workspaceRoots,
      inventoryFile: deps.inventoryFile,
      ...(deps.config.vault ? { vaultRoot: deps.config.vault.root } : {}),
    })
      .then((s) => {
        const r: Scan = { ...s, folders };
        cache = { key: k, ...r };
        return r;
      })
      .finally(() => {
        if (inflight?.p === p) inflight = undefined;
      });
    inflight = { key: k, p };
    return p;
  };
  // Built on first use and whenever the roots change; POST /rebuild rescans.
  const current = (): Promise<Scan> => (cache && cache.key === key() ? Promise.resolve(cache) : rebuild());
  const fail = (res: Response, err: unknown): void => {
    res.status(500).json({ error: `the Brain scan failed: ${(err as Error).message}` });
  };
  /**
   * The snapshot as sent: each folder also says when it is too big to watch.
   * Read from the watcher at send time (its folder count ends after the scan
   * starts), so the cached snapshot itself is never changed.
   */
  const shown = (r: Scan): BrainSnapshot => {
    const big = new Set(watcher?.tooBig() ?? []);
    if (big.size === 0) return r.snapshot;
    return { ...r.snapshot, roots: r.snapshot.roots.map((x, i) => (big.has(path.resolve(r.folders[i] ?? "")) ? { ...x, watch: "too-big" as const } : x)) };
  };

  api.get("/brain", (_req, res) => {
    current().then((r) => res.json(shown(r)), (err: unknown) => fail(res, err));
  });

  // Overhaul W2-D: rescan after a write (the Files view's knowledge import).
  // A scan already running may have listed the folder before the write, so
  // it is waited out and a fresh one started. The watcher's automatic rescan
  // and the Refresh button come through here too, so a note changed while a
  // scan runs is never missed.
  const rescan = async (): Promise<Scan> => {
    if (inflight) await inflight.p.catch(() => undefined);
    return rebuild();
  };

  api.post("/brain/rebuild", (_req, res) => {
    rescan().then(
      ({ snapshot, folders }) =>
        res.json({
          ok: true,
          projects: snapshot.stats.projectCount,
          generatedAt: snapshot.generatedAt,
          truncated: snapshot.truncated,
          // Per Brain folder, as configured: how many projects it gave.
          folders: folders.map((folder, i) => ({ folder, projects: snapshot.roots[i]?.projects ?? 0 })),
        }),
      (err: unknown) => fail(res, err),
    );
  });

  api.get("/brain/search", (req, res) => {
    const q = req.query["q"];
    if (typeof q !== "string" || q.trim().length < 2 || q.length > 200) {
      res.status(400).json({ error: "q must be 2 to 200 characters" });
      return;
    }
    current().then((r) => res.json({ q, ...searchBrain(r.index, q) }), (err: unknown) => fail(res, err));
  });

  const refresh = async (): Promise<{ projects: number; truncated: boolean }> => {
    const { snapshot } = await rescan();
    return { projects: snapshot.stats.projectCount, truncated: snapshot.truncated };
  };

  // "No notes yet? Make a starter": a short STATE.md in a folder inside the
  // allowed folders (never over an existing one), then a rescan.
  api.post("/brain/starter", (req, res) => {
    const made = writeStarter((req.body as { folder?: unknown } | undefined)?.folder, deps.config.workspaceRoots, deps.now?.() ?? new Date());
    if (!made.ok) {
      res.status(made.status).json({ error: made.error });
      return;
    }
    log("[brain] a starter STATE.md was created");
    refresh().then(
      (r) => res.json({ ok: true, file: STARTER_FILE, projects: r.projects }),
      (err: unknown) => fail(res, err),
    );
  });

  return {
    refresh,
    // The one project list (server/projects.ts) reads the same cached snapshot.
    snapshot: () => current().then(shown),
    located: () => current().then((r) => ({ snapshot: shown(r), dirs: r.dirs })),
    close: () => {
      closed = true;
      watcher?.close();
    },
  };
}
