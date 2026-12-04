/**
 * server/sessions-history.test.ts — wave 5 (#12): AI time-spent analytics over
 * the user's own assistant histories (Kiro CLI, Claude Code, Codex, Gemini).
 *
 * The PARITY.md acceptance, literally: on the fixture HOME
 * (e2e/fixtures/home, 20 timed sessions between 2026-10-01 and 2026-10-07)
 * GET /api/sessions-history/calendar?days=7 gives 7 day buckets whose
 * inside + outside work-hours split sums to the fixture minutes (645).
 *
 * Also: the split follows the work schedule and the timezone (a session that
 * crosses 17:00 or midnight is split), the reads are BOUNDED (file cap, head
 * and tail bytes only, a time budget, symlinks skipped), nothing is written,
 * prompt text is never logged, and bad query values are a 400.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createApp } from "./index.js";
import { studioPaths } from "./config.js";
import { ConfigSchema, type SessionsHistoryCalendar, type SessionHistoryRow } from "../shared/types.js";
import { buildHistoryCalendar, createSessionsHistory, scanSessionSpans, HISTORY_DEFAULTS, type SpanScanOptions, type SpanScanResult } from "./sessions-history.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixtureHome = path.join(repoRoot, "e2e", "fixtures", "home");

/** The fixture's minutes, worked out by hand from the session spans (see the fixture files). */
const FIXTURE = {
  total: 645,
  inside: 315,
  outside: 330,
  byDay: {
    "2026-10-01": { inside: 75, outside: 30 },
    "2026-10-02": { inside: 40, outside: 60 },
    "2026-10-03": { inside: 0, outside: 75 },
    "2026-10-04": { inside: 0, outside: 40 },
    "2026-10-05": { inside: 100, outside: 0 },
    "2026-10-06": { inside: 30, outside: 80 },
    "2026-10-07": { inside: 70, outside: 45 },
  } as Record<string, { inside: number; outside: number }>,
};

const tmps: string[] = [];
function tmp(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmps.push(d);
  return d;
}
let server: Server | undefined;
afterEach(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = undefined;
  while (tmps.length) fs.rmSync(tmps.pop()!, { recursive: true, force: true });
});

async function start(historyHome: string, extra: Record<string, unknown> = {}): Promise<{ base: string; token: string; logs: string[] }> {
  const home = tmp("vs-hist-home-");
  const logs: string[] = [];
  const config = ConfigSchema.parse({ workspaceRoots: [home], timezone: "UTC", ...extra });
  const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, historyHome, log: (m: string) => logs.push(m) });
  server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server!.once("listening", () => r()));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: ctx.token, logs };
}
function get(r: { base: string; token: string }, p: string): Promise<Response> {
  return fetch(`${r.base}${p}`, { headers: { "x-vault-token": r.token } });
}

describe("GET /api/sessions-history/calendar (acceptance)", () => {
  it("days=7 on the fixture HOME: 7 buckets, inside + outside sums to the fixture minutes", async () => {
    const r = await start(fixtureHome);
    const res = await get(r, "/api/sessions-history/calendar?days=7&end=2026-10-07");
    expect(res.status).toBe(200);
    const cal = (await res.json()) as SessionsHistoryCalendar;
    expect(cal.buckets).toHaveLength(7);
    expect(cal.buckets.map((b) => b.date)).toEqual(Object.keys(FIXTURE.byDay));
    const sum = cal.buckets.reduce((n, b) => n + b.insideMin + b.outsideMin, 0);
    expect(sum).toBe(FIXTURE.total);
    expect(cal.totals).toMatchObject({ insideMin: FIXTURE.inside, outsideMin: FIXTURE.outside });
    for (const b of cal.buckets) expect({ inside: b.insideMin, outside: b.outsideMin }, b.date).toEqual(FIXTURE.byDay[b.date]);
    // Per-assistant totals add up to the same minutes; the session crossing midnight counts once.
    expect(cal.bySource.reduce((n, s) => n + s.minutes, 0)).toBe(FIXTURE.total);
    expect(cal.totals.sessions).toBe(20);
    // The hour-of-day heat map holds the same minutes (7 weekdays x 24 hours).
    expect(cal.hourHeat).toHaveLength(7);
    expect(cal.hourHeat.every((row) => row.length === 24)).toBe(true);
    expect(cal.hourHeat.flat().reduce((n, v) => n + v, 0)).toBe(FIXTURE.total);
    // Thursday 16:00-17:00 holds k02's first half hour; 17:00 its second.
    expect(cal.hourHeat[3]![16]).toBe(30);
    expect(cal.hourHeat[3]![17]).toBe(30);
    expect(cal.schedule).toEqual({ workDays: [1, 2, 3, 4, 5], start: "09:00", end: "17:00" });
  });

  it("a shorter window only counts the minutes inside it (the midnight session is split across the edge)", async () => {
    const r = await start(fixtureHome);
    const cal = (await (await get(r, "/api/sessions-history/calendar?days=1&end=2026-10-06")).json()) as SessionsHistoryCalendar;
    expect(cal.buckets).toEqual([expect.objectContaining({ date: "2026-10-06", insideMin: 30, outsideMin: 80 })]);
  });

  it("follows the configured work schedule and timezone", async () => {
    // Work every day 08:00-20:00: only the late Tuesday session and Sunday evening's 20:00-20:40 stay outside.
    const r = await start(fixtureHome, { schedule: { workDays: [1, 2, 3, 4, 5, 6, 7], start: "08:00", end: "20:00" } });
    const cal = (await (await get(r, "/api/sessions-history/calendar?days=7&end=2026-10-07")).json()) as SessionsHistoryCalendar;
    expect(cal.totals.insideMin + cal.totals.outsideMin).toBe(FIXTURE.total);
    expect(cal.totals.outsideMin).toBe(60 + 40 + 30);
    // In a zone 10 hours ahead the same sessions land on other local days, but the total holds.
    const r2 = await start(fixtureHome, { timezone: "Pacific/Port_Moresby" });
    const cal2 = (await (await get(r2, "/api/sessions-history/calendar?days=8&end=2026-10-08")).json()) as SessionsHistoryCalendar;
    expect(cal2.timezone).toBe("Pacific/Port_Moresby");
    expect(cal2.buckets.reduce((n, b) => n + b.insideMin + b.outsideMin, 0)).toBe(FIXTURE.total);
    expect(cal2.buckets.find((b) => b.date === "2026-10-07")!.insideMin + cal2.buckets.find((b) => b.date === "2026-10-07")!.outsideMin).toBeGreaterThan(0);
  });

  it("refuses bad query values with a 400", async () => {
    const r = await start(fixtureHome);
    for (const q of ["days=0", "days=91", "days=abc", "days=7&end=2026-13-01", "days=7&end=x", `days=7&end=${"9".repeat(500)}`]) {
      expect((await get(r, `/api/sessions-history/calendar?${q}`)).status, q).toBe(400);
    }
  });

  it("GET /api/sessions-history/recent lists sessions newest first, with titles and minutes", async () => {
    const r = await start(fixtureHome);
    const body = (await (await get(r, "/api/sessions-history/recent?days=3650&limit=5")).json()) as { sessions: SessionHistoryRow[] };
    expect(body.sessions).toHaveLength(5);
    expect(body.sessions[0]).toMatchObject({ source: "gemini", minutes: 15, title: "Sketch a schema for the audit log table" });
    const starts = body.sessions.map((s) => s.start);
    expect([...starts].sort((a, b) => b - a)).toEqual(starts);
    expect((await get(r, "/api/sessions-history/recent?limit=1000")).status).toBe(400);
  });

  it("GET /api/sessions-history/recent?end= uses the same calendar-day window as /calendar, whatever the server clock says", async () => {
    // The fixture lives on 1-7 Oct 2026. With `end` the list is anchored to
    // that date, so a server running weeks later still agrees with the chart.
    const r = await start(fixtureHome);
    const inWindow = (await (await get(r, "/api/sessions-history/recent?days=7&end=2026-10-07&limit=50")).json()) as { sessions: SessionHistoryRow[] };
    expect(inWindow.sessions.length).toBeGreaterThan(0);
    expect(inWindow.sessions[0]).toMatchObject({ title: "Sketch a schema for the audit log table" });
    // Without `end` the window is "the last N days from now", which the fixture has long left.
    const fromNow = (await (await get(r, "/api/sessions-history/recent?days=7&limit=50")).json()) as { sessions: SessionHistoryRow[] };
    expect(fromNow.sessions).toHaveLength(0);
    // One day only: nothing that started after that day's end is listed.
    const oneDay = (await (await get(r, "/api/sessions-history/recent?days=1&end=2026-10-06&limit=50")).json()) as { sessions: SessionHistoryRow[] };
    for (const s of oneDay.sessions) expect(s.start).toBeLessThan(Date.UTC(2026, 9, 7));
    expect(oneDay.sessions.length).toBeLessThan(inWindow.sessions.length);
    expect((await get(r, "/api/sessions-history/recent?days=7&end=2026-13-01")).status).toBe(400);
  });

  it("never logs prompt text", async () => {
    const r = await start(fixtureHome);
    await get(r, "/api/sessions-history/calendar?days=7&end=2026-10-07");
    await get(r, "/api/sessions-history/recent?days=3650");
    expect(r.logs.join("\n")).not.toMatch(/release checklist|audit log table|date parser/i);
  });
});

describe("scanSessionSpans (bounded, read-only)", () => {
  it("reads only a head and a tail of each file, however large it is", async () => {
    const home = tmp("vs-hist-big-");
    const dir = path.join(home, ".claude", "projects", "p");
    fs.mkdirSync(dir, { recursive: true });
    const first = JSON.stringify({ type: "user", timestamp: "2026-10-05T10:00:00Z", message: { role: "user", content: "big one" } });
    const filler = JSON.stringify({ type: "assistant", timestamp: "2026-10-05T10:30:00Z", message: { role: "assistant", content: "x".repeat(1000) } });
    const last = JSON.stringify({ type: "assistant", timestamp: "2026-10-05T11:00:00Z", message: { role: "assistant", content: "end" } });
    fs.writeFileSync(path.join(dir, "big.jsonl"), [first, ...Array.from({ length: 4000 }, () => filler), last].join("\n") + "\n");
    const size = fs.statSync(path.join(dir, "big.jsonl")).size;
    expect(size).toBeGreaterThan(4_000_000);
    const r = await scanSessionSpans(home, { since: Date.parse("2026-10-01T00:00:00Z") });
    expect(r.spans).toHaveLength(1);
    expect(r.spans[0]).toMatchObject({ source: "claude", start: Date.parse("2026-10-05T10:00:00Z"), end: Date.parse("2026-10-05T11:00:00Z") });
    expect(r.bytesRead).toBeLessThanOrEqual(HISTORY_DEFAULTS.headBytes + HISTORY_DEFAULTS.tailBytes);
  });

  it("caps files per source (newest first) and says it stopped at a limit", async () => {
    const home = tmp("vs-hist-many-");
    const dir = path.join(home, ".kiro", "sessions", "cli");
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 30; i++) {
      const f = path.join(dir, `s${i}.jsonl`);
      fs.writeFileSync(f, JSON.stringify({ startTime: "2026-10-05T09:00:00Z", lastUpdated: "2026-10-05T09:05:00Z" }) + "\n");
      const t = new Date(Date.parse("2026-10-06T00:00:00Z") + i * 1000);
      fs.utimesSync(f, t, t);
    }
    const r = await scanSessionSpans(home, { since: Date.parse("2026-10-01T00:00:00Z"), maxFilesPerSource: 10 });
    expect(r.files).toBe(10);
    expect(r.truncated).toBe(true);
  });

  it("stops at its time budget", async () => {
    const r = await scanSessionSpans(fixtureHome, { since: 0, timeBudgetMs: 0 });
    expect(r.timedOut).toBe(true);
    expect(r.truncated).toBe(true);
  });

  it("skips symlinks and files last written before the window; counts untimed sessions; writes nothing", async () => {
    const home = tmp("vs-hist-links-");
    const outside = tmp("vs-hist-outside-");
    const dir = path.join(home, ".kiro", "sessions", "cli");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(outside, "secret.jsonl"), JSON.stringify({ startTime: "2026-10-05T09:00:00Z", lastUpdated: "2026-10-05T12:00:00Z" }) + "\n");
    fs.symlinkSync(path.join(outside, "secret.jsonl"), path.join(dir, "link.jsonl"));
    fs.writeFileSync(path.join(dir, "untimed.jsonl"), JSON.stringify({ kind: "Prompt", data: { content: [{ kind: "text", data: "no times" }] } }) + "\n");
    const old = path.join(dir, "old.jsonl");
    fs.writeFileSync(old, JSON.stringify({ startTime: "2020-01-01T09:00:00Z", lastUpdated: "2020-01-01T10:00:00Z" }) + "\n");
    fs.utimesSync(old, new Date("2020-01-01T10:00:00Z"), new Date("2020-01-01T10:00:00Z"));
    const before = fs.readdirSync(dir).map((f) => [f, fs.lstatSync(path.join(dir, f)).mtimeMs]);
    const r = await scanSessionSpans(home, { since: Date.parse("2026-01-01T00:00:00Z") });
    expect(r.spans).toEqual([]);
    expect(r.untimed).toBe(1);
    expect(fs.readdirSync(dir).map((f) => [f, fs.lstatSync(path.join(dir, f)).mtimeMs])).toEqual(before);
  });
});

describe("buildHistoryCalendar", () => {
  it("caps one session's minutes (a forgotten terminal is not 3 days of work)", () => {
    const cal = buildHistoryCalendar(
      [{ source: "kiro", start: Date.parse("2026-10-05T09:00:00Z"), end: Date.parse("2026-10-08T09:00:00Z"), title: "" }],
      { days: 7, end: "2026-10-08", timezone: "UTC", schedule: { workDays: [1, 2, 3, 4, 5], start: "09:00", end: "17:00" } },
    );
    expect(cal.totals.insideMin + cal.totals.outsideMin).toBe(HISTORY_DEFAULTS.maxSessionMinutes);
  });
});

describe("review m5: one scan at a time, shared across windows", () => {
  it("concurrent requests for different windows never run two scans at once, and a wider scan serves a narrower one", async () => {
    let running = 0;
    let maxRunning = 0;
    const sinces: number[] = [];
    const now = Date.parse("2026-10-08T00:00:00Z");
    const fake = async (_home: string, o: SpanScanOptions): Promise<SpanScanResult> => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      sinces.push(o.since);
      await new Promise((r) => setTimeout(r, 30));
      running--;
      const spans = [
        { source: "kiro" as const, start: now - 2 * 86_400_000, end: now - 2 * 86_400_000 + 600_000, title: "recent" },
        { source: "kiro" as const, start: now - 20 * 86_400_000, end: now - 20 * 86_400_000 + 600_000, title: "older" },
      ].filter((sp) => sp.end >= o.since);
      return { spans, files: spans.length, bytesRead: 0, skipped: 0, untimed: 0, truncated: false, timedOut: false, ms: 1 };
    };
    const h = createSessionsHistory({ config: ConfigSchema.parse({}), historyHome: "/nonexistent", scan: fake, log: () => undefined });
    const day = 86_400_000;
    const [a, b, c, d] = await Promise.all([h.spansSince(now - 7 * day), h.spansSince(now - 30 * day), h.spansSince(now - 14 * day), h.spansSince(now - 7 * day)]);
    expect(maxRunning).toBe(1);
    expect(sinces.length).toBeLessThanOrEqual(2);
    // Each answer is sliced to its own window.
    expect(a.spans.map((x) => x.title)).toEqual(["recent"]);
    expect(b.spans.map((x) => x.title)).toEqual(["recent", "older"]);
    expect(c.spans.map((x) => x.title)).toEqual(["recent"]);
    expect(d.spans.map((x) => x.title)).toEqual(["recent"]);
    // A later, narrower request reuses the cached wider scan.
    await h.spansSince(now - 3 * day);
    expect(sinces.length).toBeLessThanOrEqual(2);
  });
});
