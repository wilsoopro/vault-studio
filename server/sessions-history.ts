/**
 * server/sessions-history.ts — Sessions (wave 5, #12): how much time you
 * spend with your AI assistants, read from their local histories (the same
 * stores and settings as Insights, #11).
 *
 *   GET /api/sessions-history/calendar?days=7[&end=YYYY-MM-DD]
 *       one bucket per local day (minutes inside / outside the work
 *       schedule), per-assistant totals and a weekday x hour heat map
 *   GET /api/sessions-history/recent?days=30&limit=50
 *       the newest sessions with their first prompt as a title
 *
 * A session's span is the earliest and latest timestamp found in its file
 * (Kiro CLI `startTime`/`lastUpdated`, the `timestamp` field of Claude Code,
 * Codex and Gemini lines). Minutes are split at every local hour and at the
 * schedule's start and end, in the configured timezone, so a session that
 * crosses 17:00 or midnight is counted on both sides.
 *
 * Bounded reads (the wave 3 contract, server/insights/scan.ts, written after
 * a 13 GB / 15k-file history hung a synchronous scan):
 *  - async fs only; a FILE CAP per source (newest first) and the shared
 *    directory cap for the walk;
 *  - only a HEAD and a TAIL of each file are read (64 KiB each, through one
 *    O_NOFOLLOW descriptor), never the whole transcript;
 *  - files last written before the window are not opened at all;
 *  - a TIME BUDGET for the whole scan (`timedOut`, `truncated`);
 *  - symlinks are never followed; nothing is written, renamed or touched.
 *  - One session counts at most `maxSessionMinutes`, so a terminal left open
 *    over a weekend does not read as three days of work.
 * Prompt text is returned to the caller only (rendered as text by the view);
 * this module logs counts and timings, never a prompt.
 */
import fs from "node:fs";
import os from "node:os";
import type { Router } from "express";
import { z } from "zod/v3";
import type { Config, InsightsSource, ScheduleConfig, SessionHistoryRow, SessionsHistoryCalendar } from "../shared/types.js";
import { historyStores, listJsonl, pool } from "./insights/scan.js";
import { isIsoDate } from "./notes.js";
import { addDays, clockMinutes, dayStart, localDate, zonedParts, zoneOf } from "./zone.js";

const fsp = fs.promises;
const MIN = 60_000;
const DAY = 86_400_000;

export const HISTORY_DEFAULTS = {
  maxFilesPerSource: 1_000,
  headBytes: 64 * 1024,
  tailBytes: 64 * 1024,
  /** Lines parsed from the head (the first prompt and the first timestamps are near the top). */
  headLines: 200,
  timeBudgetMs: 5_000,
  concurrency: 8,
  /** One session counts at most this many minutes. */
  maxSessionMinutes: 600,
  maxCalendarDays: 90,
  maxRecentDays: 3650,
  maxRecent: 200,
} as const;

/** One session's span. `title` is its first prompt (single line, capped) or "". */
export interface SessionSpan {
  source: InsightsSource;
  start: number;
  end: number;
  title: string;
}

export interface SpanScanOptions {
  /** Files last written before this instant are not opened. */
  since: number;
  sources?: readonly InsightsSource[];
  maxFilesPerSource?: number;
  timeBudgetMs?: number;
}

export interface SpanScanResult {
  spans: SessionSpan[];
  files: number;
  bytesRead: number;
  skipped: number;
  /** Sessions read whose file carried no timestamp at all. */
  untimed: number;
  truncated: boolean;
  timedOut: boolean;
  ms: number;
}

/** A timestamp field's value as epoch ms, or undefined (out-of-range values are ignored). */
function toMs(v: unknown, now: number): number | undefined {
  let t: number | undefined;
  if (typeof v === "string") t = Date.parse(v);
  else if (typeof v === "number" && Number.isFinite(v)) t = v > 1e12 ? v : v * 1000;
  if (t === undefined || Number.isNaN(t)) return undefined;
  // Before 2000 or more than a day ahead is a parse accident, not a session.
  return t >= 946_684_800_000 && t <= now + DAY ? t : undefined;
}

/** Every timestamp a history line carries, at the top level or in `payload`. */
function lineTimes(o: unknown, now: number): number[] {
  if (typeof o !== "object" || o === null || Array.isArray(o)) return [];
  const rec = o as Record<string, unknown>;
  const out: number[] = [];
  for (const k of ["timestamp", "startTime", "lastUpdated", "createdAt", "updatedAt"]) {
    const t = toMs(rec[k], now);
    if (t !== undefined) out.push(t);
  }
  const payload = rec["payload"];
  if (typeof payload === "object" && payload !== null && !Array.isArray(payload)) {
    const t = toMs((payload as Record<string, unknown>)["timestamp"], now);
    if (t !== undefined) out.push(t);
  }
  return out;
}

function parseLines(text: string, maxLines: number): unknown[] {
  const out: unknown[] = [];
  for (const line of text.split("\n").slice(0, maxLines)) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* a partial or non-JSON line is skipped */
    }
  }
  return out;
}

/**
 * Read at most headBytes from the start and tailBytes from the end of a file
 * through ONE descriptor opened O_NOFOLLOW (a file swapped for a symlink
 * since the listing fails to open and is skipped).
 */
async function readHeadTail(file: string, headBytes: number, tailBytes: number): Promise<{ head: string; tail: string; read: number }> {
  const fh = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw new Error("not a regular file");
    const headLen = Math.min(headBytes, st.size);
    const head = Buffer.alloc(headLen);
    const { bytesRead: h } = await fh.read(head, 0, headLen, 0);
    if (st.size <= headLen) return { head: head.toString("utf8", 0, h), tail: "", read: h };
    const tailLen = Math.min(tailBytes, st.size - headLen);
    const tail = Buffer.alloc(tailLen);
    const { bytesRead: t } = await fh.read(tail, 0, tailLen, st.size - tailLen);
    // The first tail line is cut mid-way unless the tail meets the head.
    let tailText = tail.toString("utf8", 0, t);
    if (st.size - tailLen > headLen) tailText = tailText.slice(tailText.indexOf("\n") + 1);
    return { head: head.toString("utf8", 0, h), tail: tailText, read: h + t };
  } finally {
    await fh.close();
  }
}

function oneLine(s: string, max = 160): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}

/** Scan the selected stores under `home` for session spans. Never throws for a missing or unreadable store. */
export async function scanSessionSpans(home: string, opts: SpanScanOptions): Promise<SpanScanResult> {
  const started = Date.now();
  const now = Date.now();
  const budgetMs = opts.timeBudgetMs ?? HISTORY_DEFAULTS.timeBudgetMs;
  const maxFiles = opts.maxFilesPerSource ?? HISTORY_DEFAULTS.maxFilesPerSource;
  const want = new Set(opts.sources ?? ["kiro", "claude", "codex", "gemini"]);
  let timedOut = false;
  const deadline = (): boolean => {
    if (Date.now() - started >= budgetMs) timedOut = true;
    return timedOut;
  };
  const result: SpanScanResult = { spans: [], files: 0, bytesRead: 0, skipped: 0, untimed: 0, truncated: false, timedOut: false, ms: 0 };
  const dirBudget = { dirs: 2_000 };

  for (const store of historyStores(home)) {
    if (!want.has(store.source)) continue;
    if (deadline()) break;
    const files = await listJsonl(store.root, store.depth, dirBudget, deadline);
    if (files === null) continue;
    const stats: { file: string; mtime: number }[] = [];
    await pool(files, HISTORY_DEFAULTS.concurrency, async (file) => {
      if (deadline()) return;
      try {
        const st = await fsp.lstat(file);
        if (st.isFile() && st.mtimeMs >= opts.since) stats.push({ file, mtime: st.mtimeMs });
      } catch {
        result.skipped++;
      }
    });
    stats.sort((a, b) => b.mtime - a.mtime);
    if (stats.length > maxFiles) result.truncated = true;
    await pool(stats.slice(0, maxFiles), HISTORY_DEFAULTS.concurrency, async ({ file }) => {
      if (deadline()) return;
      try {
        const { head, tail, read } = await readHeadTail(file, HISTORY_DEFAULTS.headBytes, HISTORY_DEFAULTS.tailBytes);
        result.bytesRead += read;
        result.files++;
        const headLines = parseLines(head, HISTORY_DEFAULTS.headLines);
        const times = [...headLines, ...parseLines(tail, HISTORY_DEFAULTS.headLines)].flatMap((l) => lineTimes(l, now));
        if (times.length === 0) {
          result.untimed++;
          return;
        }
        const start = Math.min(...times);
        const end = Math.max(...times);
        result.spans.push({ source: store.source, start, end, title: oneLine(store.extract(headLines)) });
      } catch {
        // EACCES, a symlink swapped in, a file removed mid-scan, ...: skipped, never fatal.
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

export interface CalendarOptions {
  days: number;
  /** The last local day of the window (YYYY-MM-DD). */
  end: string;
  timezone: string;
  schedule: ScheduleConfig;
}

/** The instant a session's counted span stops (capped at maxSessionMinutes). */
function cappedEnd(s: SessionSpan): number {
  return Math.min(s.end, s.start + HISTORY_DEFAULTS.maxSessionMinutes * MIN);
}

/**
 * Bucket session spans into local days, inside / outside the schedule, by
 * walking each span in pieces that never cross a local hour or a schedule
 * boundary (so each piece has one day, one hour and one side). Pure.
 */
export function buildHistoryCalendar(spans: readonly SessionSpan[], opts: CalendarOptions): Omit<SessionsHistoryCalendar, "generatedAt" | "scan"> {
  const tz = opts.timezone;
  const first = addDays(opts.end, -(opts.days - 1));
  const from = dayStart(first, tz);
  const to = dayStart(addDays(opts.end, 1), tz);
  const workDays = new Set(opts.schedule.workDays);
  const workStart = clockMinutes(opts.schedule.start);
  const workEnd = clockMinutes(opts.schedule.end);

  const dates = Array.from({ length: opts.days }, (_, i) => addDays(first, i));
  const ms = new Map(dates.map((d) => [d, { inside: 0, outside: 0, sessions: new Set<number>() }]));
  const heat = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  const bySource = new Map<InsightsSource, { ms: number; sessions: number }>();
  let sessions = 0;

  spans.forEach((s, idx) => {
    const a = Math.max(s.start, from);
    const b = Math.min(cappedEnd(s), to);
    if (b <= a) return;
    sessions++;
    const src = bySource.get(s.source) ?? { ms: 0, sessions: 0 };
    src.sessions++;
    let t = a;
    while (t < b) {
      const p = zonedParts(t, tz);
      const minuteOfDay = p.hour * 60 + p.minute;
      // The next piece boundary: the next local hour, or a schedule edge inside this hour.
      let nextMinute = (p.hour + 1) * 60;
      for (const edge of [workStart, workEnd]) if (edge > minuteOfDay && edge < nextMinute) nextMinute = edge;
      const stepMs = (nextMinute - minuteOfDay) * MIN - p.second * 1000 - (t % 1000);
      const end = Math.min(b, t + Math.max(stepMs, 1000));
      const len = end - t;
      const date = `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
      const bucket = ms.get(date);
      if (bucket) {
        const inside = workDays.has(p.weekday) && minuteOfDay >= workStart && minuteOfDay < workEnd;
        if (inside) bucket.inside += len;
        else bucket.outside += len;
        bucket.sessions.add(idx);
        heat[p.weekday - 1]![p.hour]! += len;
        src.ms += len;
      }
      t = end;
    }
    bySource.set(s.source, src);
  });

  const toMin = (v: number): number => Math.round(v / MIN);
  const buckets = dates.map((date) => {
    const b = ms.get(date)!;
    return { date, insideMin: toMin(b.inside), outsideMin: toMin(b.outside), sessions: b.sessions.size };
  });
  return {
    days: opts.days,
    end: opts.end,
    timezone: tz,
    schedule: opts.schedule,
    buckets,
    totals: {
      insideMin: buckets.reduce((n, b) => n + b.insideMin, 0),
      outsideMin: buckets.reduce((n, b) => n + b.outsideMin, 0),
      sessions,
    },
    bySource: [...bySource.entries()].map(([source, v]) => ({ source, minutes: toMin(v.ms), sessions: v.sessions })).sort((x, y) => y.minutes - x.minutes),
    hourHeat: heat.map((row) => row.map(toMin)),
  };
}

export interface CreateSessionsHistoryDeps {
  config: Config;
  /** Whose histories are read (default: the OS home of the server's user). */
  historyHome?: string;
  log?: (msg: string) => void;
  now?: () => Date;
  /** Wave 5 review (m5): the scan itself (tests count how many run at once). */
  scan?: typeof scanSessionSpans;
}

const CACHE_MS = 30_000;

export function createSessionsHistory(deps: CreateSessionsHistoryDeps) {
  const home = deps.historyHome ?? os.homedir();
  const log = deps.log ?? ((m: string) => console.warn(m));
  const now = deps.now ?? (() => new Date());
  // Review m5: ONE scan at a time, whatever window is asked for. A request
  // whose window the last scan covers (it started at or before this one's
  // `since`, same sources, under CACHE_MS old) is answered from it, sliced to
  // its own window; while a scan runs, every other request waits for it and
  // then checks again, so concurrent requests with different `days` never
  // run parallel walks, and the 5 s time budget really is shared.
  const scanImpl = deps.scan ?? scanSessionSpans;
  let last: { at: number; since: number; sources: string; result: SpanScanResult } | undefined;
  let inflight: Promise<unknown> | undefined;

  async function spansSince(since: number): Promise<SpanScanResult> {
    const sources = deps.config.insights.sources;
    const key = [...sources].sort().join(",");
    for (;;) {
      if (last && last.sources === key && last.since <= since && Date.now() - last.at < CACHE_MS) {
        const r = last.result;
        return { ...r, spans: r.spans.filter((sp) => sp.end >= since) };
      }
      if (inflight) {
        await inflight.catch(() => undefined);
        continue;
      }
      // Rounded down to the minute so near-identical windows share a scan.
      const from = Math.floor(since / MIN) * MIN;
      const run = scanImpl(home, { since: from, sources }).then((r) => {
        // Counts only: never a prompt.
        log(`[sessions] read ${r.files} file(s), ${r.spans.length} timed session(s) in ${r.ms} ms${r.truncated ? " (stopped at a limit)" : ""}.`);
        last = { at: Date.now(), since: from, sources: key, result: r };
        return r;
      });
      const tracked = run.finally(() => {
        if (inflight === tracked) inflight = undefined;
      });
      inflight = tracked;
      await tracked;
    }
  }

  const CalendarQuery = z.object({
    days: z.coerce.number().int().min(1).max(HISTORY_DEFAULTS.maxCalendarDays).default(7),
    end: z.string().max(10).refine(isIsoDate, "end must be YYYY-MM-DD").optional(),
  });
  const RecentQuery = z.object({
    days: z.coerce.number().int().min(1).max(HISTORY_DEFAULTS.maxRecentDays).default(30),
    limit: z.coerce.number().int().min(1).max(HISTORY_DEFAULTS.maxRecent).default(50),
    // Same window as /calendar: the page passes its own "today" so the list
    // and the chart agree even when the browser's clock and the server's
    // differ (24 Oct 2026: the e2e fixture fell out of the server's window).
    end: z.string().max(10).refine(isIsoDate, "end must be YYYY-MM-DD").optional(),
  });

  function registerApiRoutes(api: Router): void {
    api.get("/sessions-history/calendar", async (req, res) => {
      const q = CalendarQuery.safeParse({ days: req.query["days"], end: req.query["end"] });
      if (!q.success) return void res.status(400).json({ error: q.error.issues[0]?.message ?? "bad query" });
      const tz = zoneOf(deps.config.timezone);
      const end = q.data.end ?? localDate(now().getTime(), tz);
      const first = addDays(end, -(q.data.days - 1));
      // A session that started before the window can still run into it.
      const since = dayStart(first, tz) - HISTORY_DEFAULTS.maxSessionMinutes * MIN;
      try {
        const r = await spansSince(since);
        const cal = buildHistoryCalendar(r.spans, { days: q.data.days, end, timezone: tz, schedule: deps.config.schedule });
        const body: SessionsHistoryCalendar = {
          generatedAt: Date.now(),
          ...cal,
          scan: { files: r.files, bytesRead: r.bytesRead, skipped: r.skipped, untimed: r.untimed, truncated: r.truncated, timedOut: r.timedOut, ms: r.ms },
        };
        res.json(body);
      } catch (err) {
        log(`[sessions] scan failed: ${(err as Error).message}`);
        res.status(500).json({ error: "the history scan failed" });
      }
    });

    api.get("/sessions-history/recent", async (req, res) => {
      const q = RecentQuery.safeParse({ days: req.query["days"], limit: req.query["limit"], end: req.query["end"] });
      if (!q.success) return void res.status(400).json({ error: q.error.issues[0]?.message ?? "bad query" });
      try {
        let since: number;
        let until = Number.POSITIVE_INFINITY;
        if (q.data.end) {
          // Calendar days in the configured zone, like /calendar.
          const tz = zoneOf(deps.config.timezone);
          const first = addDays(q.data.end, -(q.data.days - 1));
          since = dayStart(first, tz);
          until = dayStart(addDays(q.data.end, 1), tz);
        } else {
          since = now().getTime() - q.data.days * DAY;
        }
        const r = await spansSince(since);
        const sessions: SessionHistoryRow[] = r.spans
          .filter((s) => s.start < until)
          .sort((a, b) => b.start - a.start)
          .slice(0, q.data.limit)
          .map((s) => ({ source: s.source, start: s.start, end: s.end, minutes: Math.round((cappedEnd(s) - s.start) / MIN), title: s.title }));
        res.json({ sessions, truncated: r.truncated });
      } catch (err) {
        log(`[sessions] scan failed: ${(err as Error).message}`);
        res.status(500).json({ error: "the history scan failed" });
      }
    });
  }

  return { registerApiRoutes, spansSince };
}
