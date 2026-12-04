/**
 * server/capture/store.ts — stored capture events (wave 3, #10a).
 *
 * One JSONL file, `<home>/capture/events.jsonl`, mode 0600. Every line is an
 * already-sanitised CaptureEvent (server/capture/sanitize.ts), so the file
 * never holds page text, query strings, ids or names.
 *
 * Bounds:
 *  - retention: prune() drops events older than capture.retentionDays
 *    (default 30). The API runs it at most hourly on ingest and on read.
 *  - size: at most `maxEvents` (MAX_STORED_EVENTS) are kept. Review m4: the
 *    cap is enforced on APPEND (a running line count; going over compacts
 *    to the newest maxEvents at once), not only on the hourly prune.
 *  - prune streams the file in fixed-size chunks, line by line, into a temp
 *    file (review m4): it never holds the whole file in memory, so retention
 *    keeps working however large the file has grown.
 *  - read: a file over MAX_FILE_BYTES is not parsed whole; only its newest
 *    tail is read (and `truncated` says so).
 * A line that does not parse is skipped (and dropped by the next prune), never fatal.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CaptureActionSchema, type CaptureEvent } from "../../shared/types.js";

export const MAX_STORED_EVENTS = 200_000;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const DEFAULT_CHUNK_BYTES = 1024 * 1024;
/** Review 2 (MINOR 4): a compaction on append keeps this share of the cap. */
const COMPACT_TO = 0.9;

function isEvent(v: unknown): v is CaptureEvent {
  if (typeof v !== "object" || v === null) return false;
  const e = v as Record<string, unknown>;
  return (
    typeof e["ts"] === "number" &&
    typeof e["tool"] === "string" &&
    typeof e["route"] === "string" &&
    CaptureActionSchema.safeParse(e["action"]).success &&
    typeof e["session"] === "string"
  );
}

/** The event on one stored line, or null for a torn / foreign line. */
function parseLine(line: string): CaptureEvent | null {
  if (!line) return null;
  try {
    const v: unknown = JSON.parse(line);
    return isEvent(v) ? v : null;
  } catch {
    return null;
  }
}

export interface CaptureEventStoreOptions {
  /** Most events kept (default MAX_STORED_EVENTS). */
  maxEvents?: number;
  /** Read size for the streaming passes (tests use a tiny one to cross chunk boundaries). */
  chunkBytes?: number;
}

export class CaptureEventStore {
  private readonly maxEvents: number;
  private readonly chunkBytes: number;
  /** Lines in the file (valid or not), or undefined until first counted. */
  private lines: number | undefined;

  constructor(
    private readonly file: string,
    opts: CaptureEventStoreOptions = {},
  ) {
    this.maxEvents = opts.maxEvents ?? MAX_STORED_EVENTS;
    this.chunkBytes = opts.chunkBytes ?? DEFAULT_CHUNK_BYTES;
  }

  private ensureDir(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
  }

  /** Call `fn` for every line of the file, reading `chunkBytes` at a time. No-op when the file is absent. */
  private eachLine(fn: (line: string) => void): void {
    let fd: number;
    try {
      fd = fs.openSync(this.file, "r");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
      throw err;
    }
    try {
      const buf = Buffer.alloc(this.chunkBytes);
      let rest = "";
      for (;;) {
        const n = fs.readSync(fd, buf, 0, buf.length, null);
        if (n === 0) break;
        const text = rest + buf.toString("utf8", 0, n);
        const parts = text.split("\n");
        rest = parts.pop() ?? "";
        for (const l of parts) fn(l);
      }
      if (rest) fn(rest);
    } finally {
      fs.closeSync(fd);
    }
  }

  private countLines(): number {
    if (this.lines === undefined) {
      let n = 0;
      this.eachLine((l) => {
        if (l) n++;
      });
      this.lines = n;
    }
    return this.lines;
  }

  /**
   * Append sanitised events. Creates the file 0600. When the file would hold
   * more than maxEvents, it is compacted at once (retention + the cap), with
   * `retentionDays` when given (else only the cap).
   */
  append(events: readonly CaptureEvent[], retentionDays?: number): void {
    if (events.length === 0) return;
    this.ensureDir();
    const before = this.countLines();
    const text = events.map((e) => JSON.stringify(e)).join("\n") + "\n";
    fs.appendFileSync(this.file, text, { mode: 0o600 });
    fs.chmodSync(this.file, 0o600);
    this.lines = before + events.length;
    // Review 2 (MINOR 4): compact to ~90% of the cap, so the following posts
    // append without rewriting the file until the cap is passed again.
    if (this.lines > this.maxEvents) this.prune(retentionDays ?? Number.MAX_SAFE_INTEGER / 86_400_000, Date.now(), Math.floor(this.maxEvents * COMPACT_TO));
  }

  /** Every stored event, oldest first (bounded; see the file comment). */
  read(): { events: CaptureEvent[]; truncated: boolean } {
    let fd: number;
    try {
      fd = fs.openSync(this.file, "r");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return { events: [], truncated: false };
      throw err;
    }
    let text: string;
    let truncated = false;
    try {
      const size = fs.fstatSync(fd).size;
      const start = Math.max(0, size - MAX_FILE_BYTES);
      truncated = start > 0;
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
    const lines = text.split("\n");
    // A tail read starts mid-line: drop the partial first line.
    if (truncated) lines.shift();
    const events: CaptureEvent[] = [];
    for (const line of lines) {
      const e = parseLine(line);
      if (e) events.push(e);
    }
    events.sort((a, b) => a.ts - b.ts);
    if (events.length > this.maxEvents) {
      truncated = true;
      return { events: events.slice(-this.maxEvents), truncated };
    }
    return { events, truncated };
  }

  /**
   * Drop events older than `retentionDays`, torn lines, and the oldest events
   * past `keep` (default: the cap). Streams the file twice (count, then copy)
   * into a 0600 temp file that replaces it atomically; returns how many lines
   * were removed.
   */
  prune(retentionDays: number, now: number = Date.now(), keep: number = this.maxEvents): number {
    const cutoff = now - retentionDays * 86_400_000;
    let total = 0;
    let keepable = 0;
    this.eachLine((l) => {
      if (!l) return;
      total++;
      const e = parseLine(l);
      if (e && e.ts >= cutoff) keepable++;
    });
    if (total === 0) return 0;
    // Lines are appended in arrival order, so the newest are last: skip the first `skip` keepable ones.
    let skip = Math.max(0, keepable - Math.min(keep, this.maxEvents));
    const kept = keepable - skip;
    const removed = total - kept;
    if (removed <= 0) {
      this.lines = total;
      return 0;
    }
    this.ensureDir();
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    const out = fs.openSync(tmp, "w", 0o600);
    try {
      this.eachLine((l) => {
        const e = parseLine(l);
        if (!e || e.ts < cutoff) return;
        if (skip > 0) {
          skip--;
          return;
        }
        fs.writeSync(out, JSON.stringify(e) + "\n");
      });
    } finally {
      fs.closeSync(out);
    }
    fs.renameSync(tmp, this.file);
    this.lines = kept;
    return removed;
  }

  removeWhere(pred: (e: CaptureEvent) => boolean): number {
    let removed = 0;
    let kept = 0;
    // Count first so a no-op does not rewrite the file or alter its cache key.
    this.eachLine((line) => {
      const event = parseLine(line);
      if (event && pred(event)) removed++;
      else if (event) kept++;
    });
    if (removed === 0) return 0;
    this.ensureDir();
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    try {
      const out = fs.openSync(tmp, "w", 0o600);
      try {
        this.eachLine((line) => {
          const event = parseLine(line);
          if (event && !pred(event)) fs.writeSync(out, JSON.stringify(event) + "\n");
        });
      } finally {
        fs.closeSync(out);
      }
      fs.renameSync(tmp, this.file);
      this.lines = kept;
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    return removed;
  }

  /** Delete every stored event ("Purge my data"). */
  clear(): void {
    fs.rmSync(this.file, { force: true });
    this.lines = 0;
  }
}
