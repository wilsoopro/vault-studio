/**
 * server/insights/scan.ts — bounded, read-only readers over the user's own
 * AI-assistant histories (wave 3, #11).
 *
 * Sources (all under the user's HOME; each optional):
 *   kiro   ~/.kiro/sessions/cli/*.jsonl          first {kind:"Prompt"} line
 *   claude ~/.claude/projects/<slug>/*.jsonl     first {type:"user"} message that is not a tool result
 *   codex  ~/.codex/sessions/**\/*.jsonl         first response_item with role "user"
 *   gemini ~/.gemini/tmp/**\/*.jsonl             first {type:"user"} line
 *
 * Only the FIRST user message of each session is read: it is the intent that
 * opened the session and it is near the top of the file.
 *
 * The contract (ported from the old dashboard's history-scan limits, written
 * after one store reached 15k files / 13 GB and a synchronous scan hung the
 * server):
 *  - async fs only, never a sync read on the request path;
 *  - an mtime WINDOW (days) so cold history is not opened;
 *  - a FILE CAP per source (newest first) and a DIRECTORY cap for the walk;
 *  - a HEAD read only (64 KB per file), never the whole transcript;
 *  - a TIME BUDGET for the whole scan; when it runs out the scan stops and
 *    says so (`timedOut`);
 *  - symlinks (files and directories) are never followed, and an unreadable
 *    file is counted in `skipped` and passed over;
 *  - nothing is ever written, renamed or touched (files are opened "r").
 * Prompt text is returned to the caller only; this module logs nothing.
 */
import fs from "node:fs";
import path from "node:path";
import type { InsightsSource } from "../../shared/types.js";

const fsp = fs.promises;
const DAY = 86_400_000;

export const SCAN_DEFAULTS = {
  maxFilesPerSource: 500,
  headBytes: 64 * 1024,
  headLines: 16,
  timeBudgetMs: 5_000,
  maxDirs: 2_000,
  maxDepth: 6,
  concurrency: 8,
} as const;

export interface ScanOptions {
  days: number;
  sources?: readonly InsightsSource[];
  maxFilesPerSource?: number;
  headBytes?: number;
  timeBudgetMs?: number;
  now?: number;
}

export interface PromptRow {
  source: InsightsSource;
  text: string;
  ts: number;
}

export interface ScanResult {
  rows: PromptRow[];
  files: number;
  bytesRead: number;
  skipped: number;
  truncated: boolean;
  timedOut: boolean;
  ms: number;
  sources: { source: InsightsSource; root: string; present: boolean; files: number }[];
}

export interface Store {
  source: InsightsSource;
  root: string;
  /** 0 = files directly in root; 1 = one directory level down; -1 = any depth. */
  depth: number;
  extract: (lines: unknown[]) => string;
}

const obj = (v: unknown): Record<string, unknown> | undefined => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);

function kiroPrompt(lines: unknown[]): string {
  for (const l of lines) {
    const o = obj(l);
    const d = obj(o?.["data"]);
    if (o?.["kind"] !== "Prompt" || !d || !Array.isArray(d["content"])) continue;
    for (const c of d["content"]) {
      const cc = obj(c);
      if (cc?.["kind"] === "text" && typeof cc["data"] === "string" && cc["data"].trim()) return cc["data"];
    }
  }
  return "";
}

function claudePrompt(lines: unknown[]): string {
  for (const l of lines) {
    const o = obj(l);
    const m = obj(o?.["message"]);
    if (o?.["type"] !== "user" || !m) continue;
    const content = m["content"];
    let text = "";
    if (typeof content === "string") text = content;
    else if (Array.isArray(content)) {
      for (const b of content) {
        const bb = obj(b);
        if (bb?.["type"] === "text" && typeof bb["text"] === "string") {
          text = bb["text"];
          break;
        }
      }
    }
    // Synthetic tool-result turns start with a bracketed tag; skip them.
    if (text.trim() && !text.startsWith("[")) return text;
  }
  return "";
}

function codexPrompt(lines: unknown[]): string {
  for (const l of lines) {
    const o = obj(l);
    const p = obj(o?.["payload"]);
    if (o?.["type"] !== "response_item" || p?.["role"] !== "user" || !Array.isArray(p["content"])) continue;
    for (const c of p["content"]) {
      const cc = obj(c);
      if (cc?.["type"] === "input_text" && typeof cc["text"] === "string" && cc["text"].trim()) return cc["text"];
    }
  }
  return "";
}

function geminiPrompt(lines: unknown[]): string {
  for (const l of lines) {
    const o = obj(l);
    if (o?.["type"] !== "user" || !Array.isArray(o["content"])) continue;
    for (const c of o["content"]) {
      const cc = obj(c);
      if (typeof cc?.["text"] === "string" && cc["text"].trim()) return cc["text"];
    }
  }
  return "";
}

export function historyStores(home: string): Store[] {
  return [
    { source: "kiro", root: path.join(home, ".kiro", "sessions", "cli"), depth: 0, extract: kiroPrompt },
    { source: "claude", root: path.join(home, ".claude", "projects"), depth: 1, extract: claudePrompt },
    { source: "codex", root: path.join(home, ".codex", "sessions"), depth: -1, extract: codexPrompt },
    { source: "gemini", root: path.join(home, ".gemini", "tmp"), depth: -1, extract: geminiPrompt },
  ];
}

/**
 * Every regular *.jsonl file under `root` to the store's depth. Symlinks are skipped; the walk is capped.
 * Wave 5: shared with the Sessions history reader (server/sessions-history.ts).
 */
export async function listJsonl(root: string, depth: number, budget: { dirs: number }, deadline: () => boolean): Promise<string[] | null> {
  const out: string[] = [];
  const queue: { dir: string; level: number }[] = [{ dir: root, level: 0 }];
  let first = true;
  while (queue.length > 0) {
    if (deadline() || budget.dirs <= 0) break;
    const { dir, level } = queue.shift()!;
    budget.dirs--;
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      if (first) return null; // the store does not exist (or cannot be read)
      continue;
    }
    first = false;
    for (const e of entries) {
      // Dirent types come from lstat semantics: a symlink is neither a file nor a directory here.
      if (e.isFile() && e.name.endsWith(".jsonl")) {
        if (depth === -1 || level === depth) out.push(path.join(dir, e.name));
      } else if (e.isDirectory() && (depth === -1 ? level < SCAN_DEFAULTS.maxDepth : level < depth)) {
        queue.push({ dir: path.join(dir, e.name), level: level + 1 });
      }
    }
  }
  return out;
}

/** Run `worker` over items with a fixed concurrency (wave 5: shared with server/sessions-history.ts). */
export async function pool<T>(items: T[], n: number, worker: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(n, items.length)) }, async () => {
      while (i < items.length) await worker(items[i++]!);
    }),
  );
}

/** Read at most `bytes` from the start of a file and parse up to `maxLines` JSON lines. */
async function readHead(file: string, bytes: number, maxLines: number): Promise<{ lines: unknown[]; read: number }> {
  const fh = await fsp.open(file, "r");
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await fh.read(buf, 0, bytes, 0);
    const lines: unknown[] = [];
    for (const line of buf.toString("utf8", 0, bytesRead).split("\n").slice(0, maxLines)) {
      if (!line.trim()) continue;
      try {
        lines.push(JSON.parse(line));
      } catch {
        /* a partial or non-JSON line is skipped */
      }
    }
    return { lines, read: bytesRead };
  } finally {
    await fh.close();
  }
}

function oneLine(s: string, max = 500): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}

/** Scan the selected stores under `home`. Never throws for a missing or unreadable store. */
export async function scanHistories(home: string, opts: ScanOptions): Promise<ScanResult> {
  const started = Date.now();
  const now = opts.now ?? Date.now();
  const budgetMs = opts.timeBudgetMs ?? SCAN_DEFAULTS.timeBudgetMs;
  const maxFiles = opts.maxFilesPerSource ?? SCAN_DEFAULTS.maxFilesPerSource;
  const headBytes = opts.headBytes ?? SCAN_DEFAULTS.headBytes;
  const cutoff = now - opts.days * DAY;
  const want = new Set(opts.sources ?? ["kiro", "claude", "codex", "gemini"]);
  let timedOut = false;
  const deadline = (): boolean => {
    if (Date.now() - started >= budgetMs) timedOut = true;
    return timedOut;
  };
  const result: ScanResult = { rows: [], files: 0, bytesRead: 0, skipped: 0, truncated: false, timedOut: false, ms: 0, sources: [] };
  const dirBudget = { dirs: SCAN_DEFAULTS.maxDirs };

  for (const store of historyStores(home)) {
    if (!want.has(store.source)) continue;
    const info = { source: store.source, root: store.root, present: false, files: 0 };
    result.sources.push(info);
    if (deadline()) break;
    const files = await listJsonl(store.root, store.depth, dirBudget, deadline);
    if (files === null) continue;
    info.present = true;
    // Stat (lstat: a file swapped for a symlink since the listing is skipped), window, newest first, cap.
    const stats: { file: string; mtime: number }[] = [];
    await pool(files, SCAN_DEFAULTS.concurrency, async (file) => {
      if (deadline()) return;
      try {
        const st = await fsp.lstat(file);
        if (st.isFile() && st.mtimeMs >= cutoff) stats.push({ file, mtime: st.mtimeMs });
      } catch {
        result.skipped++;
      }
    });
    stats.sort((a, b) => b.mtime - a.mtime);
    if (stats.length > maxFiles) result.truncated = true;
    const chosen = stats.slice(0, maxFiles);
    await pool(chosen, SCAN_DEFAULTS.concurrency, async ({ file, mtime }) => {
      if (deadline()) return;
      try {
        const { lines, read } = await readHead(file, headBytes, SCAN_DEFAULTS.headLines);
        result.bytesRead += read;
        result.files++;
        info.files++;
        const text = store.extract(lines);
        if (text) result.rows.push({ source: store.source, text: oneLine(text), ts: mtime });
      } catch {
        // EACCES, a file removed mid-scan, ...: skipped, never fatal.
        result.skipped++;
      }
    });
  }
  if (dirBudget.dirs <= 0) result.truncated = true;
  result.timedOut = timedOut;
  if (timedOut) result.truncated = true;
  result.ms = Date.now() - started;
  return result;
}
