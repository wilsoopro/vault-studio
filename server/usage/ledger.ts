/**
 * server/usage/ledger.ts — the usage ledger and the metering decorator
 * (wave 5 review, M2 and m1; re-review M2-bis, m-a, m-b).
 *
 * Every model call the server makes goes through ONE provider boundary
 * (index.ts makeProvider), and that boundary wraps the provider in
 * meterProvider(). The wrapper:
 *  - asks the budget gate BEFORE EVERY model round (a long agent loop or a
 *    build engine's loop is re-checked each time it calls the model, not
 *    only when it starts); a refusal is an `error` event carrying the
 *    `budget_blocked: …` message, which ends runChat and fails a build;
 *  - holds a reserved estimate for the round while it runs (m1), so
 *    parallel calls cannot each pass a check the first one will exceed;
 *  - appends one line per `token_usage` to <home>/usage-ledger.jsonl with
 *    {ts, what, model, in, out, costUsd?}. A priced round that produced
 *    output but reported NO usage is charged the per-call estimate
 *    (`estimated: true`); an unpriced one is counted as unpriced.
 * The budget sums the ledger (only the ledger: session turns are NOT also
 * counted, so nothing is counted twice).
 *
 * Security decisions:
 *  - The file is created 0600 and is a guarded data-home file
 *    (builds/guard.ts DATA_HOME_FILES and LEARNING_FILES, the kiro engine's
 *    sensitivePaths): agent file tools may not write it, and a build that
 *    changes it fails and has the change quarantined and the server's
 *    version restored. The server's own writes go through serverWrite, so
 *    they never trip a running build (whose own model calls append to it).
 *  - Re-review M2-bis: the spend NEVER goes down because the file did. Per
 *    (zone, month) the ledger keeps an in-memory monotonic FLOOR (the most
 *    it has seen on disk or appended since boot) and writes a small HMAC'd
 *    CHECKPOINT (<home>/usage-checkpoint.json; the key is a per-install
 *    secret ref in secrets.json) after every write. monthTotals() answers
 *    the largest of the disk sum, the floor and a valid checkpoint. A ledger
 *    that vanished, shrank or was replaced without the server, or that holds
 *    less than the checkpoint, raises an integrity warning (shown in Usage).
 *  - Reads are bounded (maxBytes). Re-review m-b: a file over the cap is
 *    compacted with a chunked read instead of being refused forever; raw
 *    rows are capped per month and older ones collapse into one summary row
 *    per model and local day; months before the previous one are dropped.
 *    So the file cannot grow without bound.
 *  - Re-review m-a: before appending to a file whose last byte is not a
 *    newline (a crash mid-append), a newline is written first, so a torn
 *    fragment never fuses with the next line. A torn line (a `{…` that never
 *    closed) is skipped and counted; only a CORRUPT line makes the spend
 *    "unknown" (a blocking budget refuses), and repair() drops corrupt lines
 *    only when a valid checkpoint for the current month is the floor.
 *  - A failed append keeps the entry in memory (still counted) and retries
 *    it on the next append, so a disk error never makes spend disappear.
 * Logging: counts and errors only, never prompts.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ModelPrice, SseEvent, UsageLedgerEntry } from "../../shared/types.js";
import type { Provider, StreamRequest } from "../providers/base.js";
import { serverWrite, type ServerWriteResult } from "../builds/server-writes.js";
import { localDate, localMonth } from "../zone.js";

export const LEDGER_LIMITS = {
  /** The ledger is never read whole past this size: it is compacted with a chunked read first. */
  maxBytes: 32 * 1024 * 1024,
  /** Past this size the ledger is compacted on the next append. */
  pruneBytes: 2 * 1024 * 1024,
  /** Raw (not summary) rows kept per month; past it older ones collapse to summaries. */
  maxRawPerMonth: 4_000,
};
/** The chunk size of the bounded read of an over-cap ledger. */
const READ_CHUNK = 1024 * 1024;
const MAX_NOTES = 6;

/** How the ledger writes a guarded file (serverWrite by default; a test may pass a plain call). */
export type LedgerWrite = <T>(p: string, fn: () => T, result?: ServerWriteResult) => T;

/** The totals of one month, as the budget sees them. */
export interface MonthTotals {
  spentUsd: number;
  unpriced: number;
  /** Underlying model calls (a summary row counts its `count`). */
  count: number;
}

const ZERO: MonthTotals = { spentUsd: 0, unpriced: 0, count: 0 };
const maxT = (a: MonthTotals, b: MonthTotals): MonthTotals => ({ spentUsd: Math.max(a.spentUsd, b.spentUsd), unpriced: Math.max(a.unpriced, b.unpriced), count: Math.max(a.count, b.count) });

interface CheckpointBody {
  v: 1;
  zone: string;
  month: string;
  total: number;
  unpriced: number;
  count: number;
}

/**
 * The HMAC'd checkpoint (re-review M2-bis). `key` returns the per-install
 * secret; a checkpoint whose MAC does not verify is treated as absent and
 * reported, so a forged lower total can never lower the spend.
 */
export class UsageCheckpoint {
  constructor(
    readonly file: string,
    private readonly key: () => Buffer,
  ) {}

  private mac(b: CheckpointBody): string {
    return crypto.createHmac("sha256", this.key()).update(JSON.stringify([b.v, b.zone, b.month, b.total, b.unpriced, b.count])).digest("hex");
  }

  /** The checkpoint, "invalid" when present but it does not verify, or undefined when absent. */
  read(): CheckpointBody | "invalid" | undefined {
    let raw: string;
    try {
      const st = fs.lstatSync(this.file);
      if (!st.isFile() || st.size > 4096) return "invalid";
      raw = fs.readFileSync(this.file, "utf8");
    } catch {
      return undefined;
    }
    try {
      const o = JSON.parse(raw) as Record<string, unknown>;
      const b: CheckpointBody = { v: 1, zone: String(o["zone"]), month: String(o["month"]), total: Number(o["total"]), unpriced: Number(o["unpriced"]), count: Number(o["count"]) };
      if (o["v"] !== 1 || ![b.total, b.unpriced, b.count].every((n) => Number.isFinite(n) && n >= 0) || typeof o["mac"] !== "string") return "invalid";
      const want = Buffer.from(this.mac(b), "hex");
      const got = Buffer.from(o["mac"], "hex");
      return want.length === got.length && crypto.timingSafeEqual(want, got) ? b : "invalid";
    } catch {
      return "invalid";
    }
  }

  /** Write it atomically, 0600, through `write`. */
  write(b: Omit<CheckpointBody, "v">, write: LedgerWrite): void {
    const body: CheckpointBody = { v: 1, ...b };
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify({ ...body, mac: this.mac(body) }) + "\n", { mode: 0o600 });
      write(this.file, () => fs.renameSync(tmp, this.file), { fromFile: tmp });
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
}

export interface LedgerOptions {
  maxBytes?: number;
  pruneBytes?: number;
  maxRawPerMonth?: number;
  log?: (msg: string) => void;
  /** The zone months and summary days are counted in (config.timezone). Default UTC. */
  zone?: () => string;
  /** Re-review M2-bis: the signed checkpoint. */
  checkpoint?: UsageCheckpoint;
  /** How guarded files are written (default serverWrite). */
  write?: LedgerWrite;
  now?: () => number;
}

/** What the server last knew of the file, to tell its own writes from anyone else's. */
interface Known {
  size: number;
  mtimeMs: number;
  ino: number;
}

function isEntry(v: unknown): v is UsageLedgerEntry {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  const nonNeg = (x: unknown): boolean => typeof x === "number" && Number.isFinite(x) && x >= 0;
  const posInt = (x: unknown): boolean => typeof x === "number" && Number.isInteger(x) && x >= 0;
  return (
    typeof o["ts"] === "number" &&
    typeof o["what"] === "string" &&
    typeof o["model"] === "string" &&
    typeof o["in"] === "number" &&
    typeof o["out"] === "number" &&
    (o["costUsd"] === undefined || nonNeg(o["costUsd"])) &&
    (o["count"] === undefined || (posInt(o["count"]) && (o["count"] as number) >= 1)) &&
    (o["unpriced"] === undefined || posInt(o["unpriced"]))
  );
}

/** "torn": a `{…` that never closed (a crash mid-append), skipped and counted; anything else unreadable is "corrupt". */
function classify(line: string): UsageLedgerEntry | "torn" | "corrupt" | "blank" {
  const t = line.trim();
  if (!t) return "blank";
  let v: unknown;
  try {
    v = JSON.parse(t);
  } catch {
    return t.startsWith("{") && !t.endsWith("}") ? "torn" : "corrupt";
  }
  return isEntry(v) ? v : "corrupt";
}

const callsOf = (e: UsageLedgerEntry): number => e.count ?? 1;
const unpricedOf = (e: UsageLedgerEntry): number => (e.summary ? (e.unpriced ?? 0) : e.costUsd === undefined ? 1 : 0);

/** Fold `e` into the summary row for its model and local day (re-review m-b). */
function mergeInto(groups: Map<string, UsageLedgerEntry>, e: UsageLedgerEntry, tz: string): void {
  const key = `${localDate(e.ts, tz)}|${e.model}`;
  const g = groups.get(key);
  if (!g) {
    groups.set(key, { ts: e.ts, what: "summary", model: e.model, in: e.in, out: e.out, ...(e.costUsd !== undefined ? { costUsd: e.costUsd } : {}), summary: true, count: callsOf(e), unpriced: unpricedOf(e) });
    return;
  }
  g.ts = Math.max(g.ts, e.ts);
  g.in += e.in;
  g.out += e.out;
  if (e.costUsd !== undefined) g.costUsd = (g.costUsd ?? 0) + e.costUsd;
  g.count = callsOf(g) + callsOf(e);
  g.unpriced = (g.unpriced ?? 0) + unpricedOf(e);
}

/** A repair that would not have the checkpoint as its floor (HTTP 409). */
export class RepairRefusedError extends Error {
  readonly status = 409;
}

export class UsageLedger {
  private loaded: UsageLedgerEntry[] | undefined;
  private known: Known | undefined;
  private error: string | undefined;
  private corrupt = 0;
  /** Entries whose append failed: still counted, retried on the next append. */
  private pending: UsageLedgerEntry[] = [];
  /** Re-review M2-bis: the monotonic floor per "zone|month". */
  private floors = new Map<string, MonthTotals>();
  private notes: string[] = [];
  /** Raw rows per month (in the ledger's zone) and the oldest row, so an append knows when to compact. */
  private rawByMonth = new Map<string, number>();
  private oldestTs = Infinity;
  private readonly maxBytes: number;
  private readonly pruneBytes: number;
  private readonly maxRaw: number;
  private readonly log: (msg: string) => void;
  private readonly zone: () => string;
  private readonly write: LedgerWrite;
  private readonly now: () => number;
  /** Full reads of the file (tests check the cache). */
  fullReads = 0;
  /** Torn lines skipped in the last read, plus fragments the server terminated since (m-a). */
  tornLines = 0;
  /** Bumped on every change, so callers can cache sums. */
  version = 0;

  constructor(
    readonly file: string,
    private readonly opts: LedgerOptions = {},
  ) {
    this.maxBytes = opts.maxBytes ?? LEDGER_LIMITS.maxBytes;
    this.pruneBytes = opts.pruneBytes ?? LEDGER_LIMITS.pruneBytes;
    this.maxRaw = opts.maxRawPerMonth ?? LEDGER_LIMITS.maxRawPerMonth;
    this.log = opts.log ?? ((m) => console.warn(m));
    this.zone = opts.zone ?? (() => "UTC");
    this.write = opts.write ?? serverWrite;
    this.now = opts.now ?? (() => Date.now());
  }

  private note(msg: string): void {
    if (this.notes.includes(msg)) return;
    this.notes.push(msg);
    if (this.notes.length > MAX_NOTES) this.notes.shift();
    this.log(`[usage] integrity: ${msg}`);
  }

  /** Integrity warnings for Usage (re-review M2-bis). */
  integrity(): string[] {
    return [...this.notes];
  }

  /** Whether repair() could drop corrupt lines now (re-review m-a). */
  repairable(): boolean {
    this.sync();
    return this.corrupt > 0;
  }

  private stat(): Known | undefined {
    try {
      const st = fs.lstatSync(this.file);
      return { size: st.size, mtimeMs: st.mtimeMs, ino: st.ino };
    } catch {
      return undefined;
    }
  }

  private sameAsKnown(k: Known | undefined): boolean {
    if (!k && !this.known) return true;
    return Boolean(k && this.known && k.size === this.known.size && k.mtimeMs === this.known.mtimeMs && k.ino === this.known.ino);
  }

  /** Months before the previous one (UTC, with a day of slack for zones) are dropped. */
  private cutoff(): number {
    const d = new Date(this.now());
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1) - 86_400_000;
  }

  /** Recount the per-month raw rows and the oldest row (after a full read or a rewrite). */
  private recount(): void {
    this.rawByMonth.clear();
    this.oldestTs = Infinity;
    const tz = this.zone();
    for (const e of this.loaded ?? []) this.countIn(e, tz);
  }

  private countIn(e: UsageLedgerEntry, tz: string): void {
    if (!e.summary) {
      const m = localMonth(e.ts, tz);
      this.rawByMonth.set(m, (this.rawByMonth.get(m) ?? 0) + 1);
    }
    if (e.ts < this.oldestTs) this.oldestTs = e.ts;
  }

  /** (Re-)read the file when it is not what the server last left. */
  private sync(): void {
    const k = this.stat();
    if (this.loaded && this.sameAsKnown(k)) return;
    // Re-review M2-bis: the file changed under the server. The floor and the
    // checkpoint keep the spend; this only reports what happened.
    if (this.loaded && this.known) {
      if (!k) this.note("the usage ledger vanished (it was deleted without the server); the spend is held at what the server had seen");
      else if (k.ino !== this.known.ino) this.note("the usage ledger was replaced without the server; the spend is held at what the server had seen");
      else if (k.size < this.known.size) this.note("the usage ledger shrank (it was truncated without the server); the spend is held at what the server had seen");
    }
    this.version++;
    this.fullReads++;
    this.loaded = [];
    this.error = undefined;
    this.corrupt = 0;
    this.tornLines = 0;
    this.known = k;
    if (!k) {
      this.recount();
      return; // no ledger (yet): the floor and the checkpoint still apply
    }
    let st: fs.Stats;
    try {
      st = fs.lstatSync(this.file);
    } catch (err) {
      this.error = `the usage ledger could not be read (${(err as NodeJS.ErrnoException).code ?? "error"})`;
      return;
    }
    if (!st.isFile()) {
      this.error = "the usage ledger is not a regular file";
      return;
    }
    // Re-review m-b: over the cap, compact with a bounded read (the file is
    // then small) instead of refusing the spend for good.
    if (st.size > this.maxBytes && !this.compactLarge()) return;
    let text: string;
    try {
      text = fs.readFileSync(this.file, "utf8");
    } catch (err) {
      this.error = `the usage ledger could not be read (${(err as NodeJS.ErrnoException).code ?? "error"})`;
      return;
    }
    this.known = this.stat();
    if (text.length > this.maxBytes) {
      this.error = `the usage ledger is larger than ${this.maxBytes} bytes, even compacted`;
      return;
    }
    this.loaded = [];
    for (const line of text.split("\n")) {
      const c = classify(line);
      if (c === "blank") continue;
      if (c === "torn") this.tornLines++;
      else if (c === "corrupt") this.corrupt++;
      else this.loaded.push(c);
    }
    if (this.corrupt > 0) this.error = `${this.corrupt} line(s) of the usage ledger are corrupt (repair it in Usage → Monthly budget)`;
    this.recount();
  }

  /**
   * Re-review m-b: a ledger over maxBytes is read in chunks (bounded
   * memory), every row of the last two months collapses into one summary
   * per model and local day, older rows are dropped, and the file is
   * rewritten. A corrupt line stops it (the spend is unknown; repair is
   * offered once the file is under the cap).
   */
  private compactLarge(): boolean {
    const tz = this.zone();
    const cutoff = this.cutoff();
    const groups = new Map<string, UsageLedgerEntry>();
    let fd: number | undefined;
    let torn = 0;
    let corrupt = 0;
    const take = (line: string): void => {
      const c = classify(line);
      if (c === "blank") return;
      if (c === "torn") torn++;
      else if (c === "corrupt") corrupt++;
      else if (c.ts >= cutoff) mergeInto(groups, c, tz);
    };
    try {
      fd = fs.openSync(this.file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      const buf = Buffer.alloc(READ_CHUNK);
      let rest = "";
      let pos = 0;
      for (;;) {
        const n = fs.readSync(fd, buf, 0, READ_CHUNK, pos);
        if (n === 0) break;
        pos += n;
        const parts = (rest + buf.toString("utf8", 0, n)).split("\n");
        rest = parts.pop() ?? "";
        // A line longer than a chunk is corrupt by construction (bounded memory).
        if (rest.length > READ_CHUNK) {
          corrupt++;
          rest = "";
        }
        for (const p of parts) take(p);
      }
      take(rest);
    } catch (err) {
      this.error = `the usage ledger could not be read (${(err as NodeJS.ErrnoException).code ?? "error"})`;
      return false;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
    if (corrupt > 0) {
      this.corrupt = corrupt;
      this.error = `${corrupt} line(s) of the usage ledger are corrupt, and it is over ${this.maxBytes} bytes`;
      return false;
    }
    const rows = [...groups.values()].sort((a, b) => a.ts - b.ts);
    try {
      this.rewrite(rows);
    } catch (err) {
      this.error = `the usage ledger is over ${this.maxBytes} bytes and could not be compacted (${(err as Error).message})`;
      return false;
    }
    this.tornLines = torn;
    this.note(`the usage ledger was over ${this.maxBytes} bytes; it was compacted to ${rows.length} summary row(s)`);
    return true;
  }

  /** Replace the file with `rows` (0600, atomic, through write). Updates the in-memory view. */
  private rewrite(rows: UsageLedgerEntry[]): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    try {
      fs.writeFileSync(tmp, rows.map((e) => JSON.stringify(e)).join("\n") + (rows.length ? "\n" : ""), { mode: 0o600 });
      this.write(this.file, () => fs.renameSync(tmp, this.file), { fromFile: tmp });
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    this.loaded = rows;
    this.known = this.stat();
    this.version++;
    this.recount();
  }

  /** The disk (plus pending) totals of one month in `tz`. */
  private diskTotals(month: string, tz: string): MonthTotals {
    const t = { ...ZERO };
    for (const list of [this.loaded ?? [], this.pending]) {
      for (const e of list) {
        if (localMonth(e.ts, tz) !== month) continue;
        t.count += callsOf(e);
        t.unpriced += unpricedOf(e);
        t.spentUsd += e.costUsd ?? 0;
      }
    }
    return t;
  }

  /**
   * One month's totals: the largest of the disk sum, the in-memory floor and
   * a valid checkpoint (re-review M2-bis). Throws when the ledger holds
   * corrupt lines or cannot be read: the spend is then unknown.
   */
  monthTotals(month: string, tz: string): MonthTotals {
    this.sync();
    if (this.error) throw new Error(this.error);
    const disk = this.diskTotals(month, tz);
    const key = `${tz}|${month}`;
    let t = maxT(disk, this.floors.get(key) ?? ZERO);
    const cp = this.opts.checkpoint?.read();
    if (cp === "invalid") this.note("the usage checkpoint failed its signature check and was ignored");
    else if (cp && cp.zone === tz && cp.month === month) {
      const signed: MonthTotals = { spentUsd: cp.total, unpriced: cp.unpriced, count: cp.count };
      if (disk.count < signed.count || disk.spentUsd < signed.spentUsd - 1e-9) this.note("the usage ledger holds less than its last signed checkpoint; the spend is held at the checkpoint");
      t = maxT(t, signed);
    }
    this.floors.set(key, t);
    // Only the current and previous month's floors matter.
    const oldest = localMonth(this.cutoff(), tz);
    for (const k of [...this.floors.keys()]) if (k.slice(k.indexOf("|") + 1) < oldest) this.floors.delete(k);
    return t;
  }

  /** Every entry (the file plus any not yet written), or throws when the ledger cannot be worked out. */
  entries(): UsageLedgerEntry[] {
    this.sync();
    if (this.error) throw new Error(this.error);
    return [...this.loaded!, ...this.pending];
  }

  /** Raise every floor the entry falls in (re-review M2-bis). */
  private bumpFloors(e: UsageLedgerEntry): void {
    for (const [key, f] of this.floors) {
      const cut = key.indexOf("|");
      if (localMonth(e.ts, key.slice(0, cut)) !== key.slice(cut + 1)) continue;
      this.floors.set(key, { spentUsd: f.spentUsd + (e.costUsd ?? 0), unpriced: f.unpriced + unpricedOf(e), count: f.count + callsOf(e) });
    }
  }

  /** Write the checkpoint for the current month (best effort; logged). */
  private checkpointNow(): void {
    const cp = this.opts.checkpoint;
    if (!cp) return;
    try {
      const tz = this.zone();
      const month = localMonth(this.now(), tz);
      const t = this.monthTotals(month, tz);
      cp.write({ zone: tz, month, total: t.spentUsd, unpriced: t.unpriced, count: t.count }, this.write);
    } catch (err) {
      this.log(`[usage] could not write the usage checkpoint: ${(err as Error).message}`);
    }
  }

  /** Append one entry (0600, through write). Never throws. */
  append(entry: UsageLedgerEntry): void {
    this.sync();
    this.bumpFloors(entry);
    const batch = [...this.pending, entry];
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      let terminated = false;
      this.write(this.file, () => {
        const fd = fs.openSync(this.file, fs.constants.O_RDWR | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o600);
        try {
          // Re-review m-a: a file that does not end in a newline (a crash
          // mid-append) gets one first, so the torn fragment stays its own line.
          const size = fs.fstatSync(fd).size;
          let lead = "";
          if (size > 0) {
            const last = Buffer.alloc(1);
            fs.readSync(fd, last, 0, 1, size - 1);
            if (last[0] !== 0x0a) {
              lead = "\n";
              terminated = true;
            }
          }
          fs.writeSync(fd, lead + batch.map((e) => JSON.stringify(e)).join("\n") + "\n");
        } finally {
          fs.closeSync(fd);
        }
      });
      if (terminated) this.tornLines++;
      this.pending = [];
      const tz = this.zone();
      if (this.loaded) for (const e of batch) {
        this.loaded.push(e);
        this.countIn(e, tz);
      }
      this.known = this.stat();
      this.version++;
      // Re-review m-b: compact when a month passes its raw cap, the file passes
      // its size, or a month before the previous one is still in it.
      if ((this.rawByMonth.get(localMonth(entry.ts, tz)) ?? 0) > this.maxRaw || (this.known?.size ?? 0) > this.pruneBytes || this.oldestTs < this.cutoff()) this.compact();
    } catch (err) {
      // Kept in memory (and counted) so a disk error never hides spend.
      this.pending = batch;
      this.version++;
      this.log(`[usage] could not append to the usage ledger (${(err as NodeJS.ErrnoException).code ?? (err as Error).message}); kept in memory`);
    }
    this.checkpointNow();
  }

  /**
   * Re-review m-b: drop months before the previous one, and in each month
   * holding more than a quarter of its raw cap collapse all but the newest
   * quarter of its raw rows into one summary row per model and local day
   * (merged with any summary already there). Totals and call counts are kept
   * exactly, so the floor and the checkpoint still match.
   */
  private compact(): void {
    if (!this.loaded || this.error) return;
    const tz = this.zone();
    const cutoff = this.cutoff();
    const keepRaw = Math.max(1, Math.floor(this.maxRaw / 4));
    const byMonth = new Map<string, UsageLedgerEntry[]>();
    for (const e of this.loaded) {
      if (e.ts < cutoff) continue;
      const m = localMonth(e.ts, tz);
      const list = byMonth.get(m) ?? [];
      list.push(e);
      byMonth.set(m, list);
    }
    const out: UsageLedgerEntry[] = [];
    for (const list of byMonth.values()) {
      const raw = list.filter((e) => !e.summary).sort((a, b) => a.ts - b.ts);
      if (raw.length <= keepRaw) {
        out.push(...list);
        continue;
      }
      const groups = new Map<string, UsageLedgerEntry>();
      for (const s of list) if (s.summary) mergeInto(groups, s, tz);
      for (const e of raw.slice(0, raw.length - keepRaw)) mergeInto(groups, e, tz);
      out.push(...groups.values(), ...raw.slice(raw.length - keepRaw));
    }
    out.sort((a, b) => a.ts - b.ts);
    const before = this.loaded.length;
    try {
      this.rewrite(out);
      this.log(`[usage] compacted the usage ledger from ${before} to ${out.length} row(s)`);
    } catch (err) {
      this.log(`[usage] could not compact the usage ledger: ${(err as Error).message}`);
    }
  }

  /**
   * Re-review m-a: drop the corrupt lines. Only with a valid checkpoint for
   * the current month, which then holds the spend as its floor, so a repair
   * can never lower it. Throws RepairRefusedError otherwise.
   */
  repair(): { dropped: number } {
    this.sync();
    if (this.corrupt === 0) return { dropped: 0 };
    const tz = this.zone();
    const month = localMonth(this.now(), tz);
    const cp = this.opts.checkpoint?.read();
    if (!cp || cp === "invalid" || cp.zone !== tz || cp.month !== month) {
      throw new RepairRefusedError("the usage ledger can only be repaired with a valid checkpoint for this month as its floor; switch the budget to warn instead");
    }
    const dropped = this.corrupt;
    const key = `${tz}|${month}`;
    this.floors.set(key, maxT(this.floors.get(key) ?? ZERO, { spentUsd: cp.total, unpriced: cp.unpriced, count: cp.count }));
    this.error = undefined;
    this.corrupt = 0;
    this.rewrite([...(this.loaded ?? [])]);
    this.note(`the usage ledger was repaired: ${dropped} corrupt line(s) dropped, the spend held at the checkpoint`);
    this.checkpointNow();
    return { dropped };
  }
}

/** What the metering wrapper needs from the budget. */
export interface MeterBudget {
  gate(call: { what: string; model?: string }): { blocked: false } | { blocked: true; message: string };
  /** Hold `usd` against the budget until the returned release is called. */
  reserve(usd: number): () => void;
}

export interface MeterOptions {
  /** Which kind of call this provider serves (chat, automation, build, …). */
  what: string;
  ledger: UsageLedger;
  budget: MeterBudget;
  prices: () => Record<string, ModelPrice>;
  /** The per-call estimate (config.budget.reserveUsd), read per round. */
  estimateUsd: () => number;
  now?: () => number;
}

/** Wrap a provider so every model round is gated, reserved and recorded. */
export function meterProvider(inner: Provider, opts: MeterOptions): Provider {
  const now = opts.now ?? (() => Date.now());
  return {
    name: inner.name,
    listModels: () => inner.listModels(),
    // The model picker's list with how it was read (a CLI says when it is
    // signed out). Listing costs nothing, so it is passed through unmetered.
    ...(inner.listModelsDetailed ? { listModelsDetailed: () => inner.listModelsDetailed!() } : {}),
    async *stream(req: StreamRequest): AsyncIterable<SseEvent> {
      // Re-checked before EVERY round (review M2).
      const g = opts.budget.gate({ what: opts.what, model: req.model });
      if (g.blocked) {
        yield { type: "error", message: g.message };
        return;
      }
      // Synchronous with the gate above (no await between), so two rounds
      // starting together are serialised: the second sees the first's hold.
      const release = opts.budget.reserve(opts.estimateUsd());
      let usage = false;
      let output = false;
      try {
        for await (const ev of inner.stream(req)) {
          if (ev.type === "token_usage") {
            usage = true;
            const price = opts.prices()[req.model];
            const costUsd = price ? (ev.in * price.inputPerMTok + ev.out * price.outputPerMTok) / 1_000_000 : ev.costUsd;
            opts.ledger.append({ ts: now(), what: opts.what, model: req.model, in: ev.in, out: ev.out, ...(costUsd !== undefined ? { costUsd } : {}) });
          } else if (ev.type === "text" || ev.type === "tool_call") {
            output = true;
          }
          yield ev;
        }
      } finally {
        release();
        // The model answered but reported no usage: a priced model is charged
        // the estimate (fail closed); an unpriced one is counted as unpriced.
        if (output && !usage) {
          const priced = Boolean(opts.prices()[req.model]);
          opts.ledger.append({ ts: now(), what: opts.what, model: req.model, in: 0, out: 0, ...(priced ? { costUsd: opts.estimateUsd(), estimated: true } : {}) });
        }
      }
    },
  };
}
