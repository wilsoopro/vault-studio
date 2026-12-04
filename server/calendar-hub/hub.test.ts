/**
 * server/calendar-hub/hub.test.ts — the Calendar Hub over HTTP through
 * createApp (the server/calendar/calendar.test.ts pattern), with a local
 * 127.0.0.1 http server serving an ICS feed (icsAllowLoopbackHttp: true) and
 * the fake-calendar MCP fixture.
 *
 *  - ICS: add → sync → events; a changed feed → changed count; a removed
 *    event → removed count; a 304 re-sync is a no-op; DELETE clears the
 *    secret ref and the store file;
 *  - the ICS address (with a unique token in its path) never appears in
 *    config.json, the store files, any captured log line or any API
 *    response, and is stored only in secrets.json (D12);
 *  - MCP: read in 7-day chunks through the Calendar's read allowlist; a
 *    write tool is refused on save and at read time, and the fixture's
 *    write log stays at 0 (D15, D19);
 *  - POST /api/config never changes calendarHub (D13).
 */
import { describe, it, expect, afterEach } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import http, { type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createApp, type AppContext } from "../index.js";
import { studioPaths } from "../config.js";
import { CalendarConfigSchema, ConfigSchema } from "../../shared/types.js";
import type { HubSyncResponse, HubView } from "../../shared/calendar-hub.js";
import { Tracker } from "../brief/tracker.js";
import type { HubDesktopNotifier } from "./api.js";
import type { HubRemindersView } from "../../shared/calendar-hub.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const fakeCalendar = path.join(repoRoot, "e2e", "fixtures", "mcp", "fake-calendar.mjs");
const eventsFile = path.join(repoRoot, "e2e", "fixtures", "calendar", "events.json");

interface Feed {
  server: Server;
  url: string;
  token: string;
  body: string;
  requests: { ifNoneMatch?: string }[];
}
interface Running {
  base: string;
  token: string;
  home: string;
  root: string;
  writes: string;
  calls: string;
  server: Server;
  ctx: AppContext;
  logs: string[];
  /** Every API response body this test read. */
  responses: string[];
}
const running: Running[] = [];
const feeds: Feed[] = [];
afterEach(async () => {
  while (running.length) {
    const r = running.pop()!;
    await r.ctx.mcp.closeAll();
    await new Promise<void>((res) => r.server.close(() => res()));
    fs.rmSync(r.home, { recursive: true, force: true });
    fs.rmSync(r.root, { recursive: true, force: true });
  }
  while (feeds.length) {
    const f = feeds.pop()!;
    await new Promise<void>((res) => f.server.close(() => res()));
  }
});

async function start(clockIso: string, opts: { desktopNotifier?: HubDesktopNotifier; schedule?: unknown } = {}): Promise<Running> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-hub-home-"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-hub-root-"));
  const config = ConfigSchema.parse({ workspaceRoots: [root], timezone: "UTC", providers: { mock: { type: "mock" } }, defaultProvider: "mock", defaultModel: "mock-small", ...(opts.schedule ? { schedule: opts.schedule } : {}) });
  const logs: string[] = [];
  const clock = new Date(clockIso);
  // No real toast from a test: a recording notifier unless the test brings its own.
  const desktopNotifier: HubDesktopNotifier = opts.desktopNotifier ?? (async () => ({ ok: true, detail: "test" }));
  const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, log: (m: string) => logs.push(m), clock: () => clock, icsAllowLoopbackHttp: true, desktopNotifier });
  const server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((res) => server.once("listening", () => res()));
  const r: Running = { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: ctx.token, home, root, writes: path.join(root, "cal-writes.log"), calls: path.join(root, "cal-calls.log"), server, ctx, logs, responses: [] };
  running.push(r);
  return r;
}

async function call(r: Running, method: string, p: string, body?: unknown): Promise<{ status: number; json: any; text: string }> {
  const res = await fetch(`${r.base}${p}`, {
    method,
    headers: { "x-vault-token": r.token, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  r.responses.push(text);
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, json, text };
}

function ics(events: { uid: string; start: string; end: string; title: string; date?: boolean }[]): string {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Vault Studio//hub test//EN"];
  for (const e of events) {
    lines.push("BEGIN:VEVENT", `UID:${e.uid}`, e.date ? `DTSTART;VALUE=DATE:${e.start}` : `DTSTART:${e.start}`, e.date ? `DTEND;VALUE=DATE:${e.end}` : `DTEND:${e.end}`, `SUMMARY:${e.title}`, "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.join("\r\n") + "\r\n";
}
const FEED_EVENTS = [
  { uid: "one@example.com", start: "20270308T090000Z", end: "20270308T100000Z", title: "Planning" },
  { uid: "two@example.com", start: "20270310", end: "20270311", title: "Sample holiday", date: true },
  { uid: "three@example.com", start: "20270312T140000Z", end: "20270312T150000Z", title: "Review" },
];

async function startFeed(body: string): Promise<Feed> {
  const token = `tok${crypto.randomBytes(8).toString("hex")}`;
  const feed = { body, token, requests: [] } as unknown as Feed;
  feed.server = http.createServer((req, res) => {
    const inm = req.headers["if-none-match"];
    feed.requests.push(typeof inm === "string" ? { ifNoneMatch: inm } : {});
    if (req.url !== `/feeds/${token}/basic.ics`) {
      res.writeHead(404).end();
      return;
    }
    const etag = `"${crypto.createHash("sha256").update(feed.body).digest("hex").slice(0, 12)}"`;
    if (inm === etag) {
      res.writeHead(304, { etag }).end();
      return;
    }
    res.writeHead(200, { "content-type": "text/calendar; charset=utf-8", etag }).end(feed.body);
  });
  feed.server.listen(0, "127.0.0.1");
  await new Promise<void>((res) => feed.server.once("listening", () => res()));
  feed.url = `http://127.0.0.1:${(feed.server.address() as AddressInfo).port}/feeds/${token}/basic.ics`;
  feeds.push(feed);
  return feed;
}

/** Every file under `dir` (recursively) as text. */
function filesUnder(dir: string): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesUnder(p));
    else out.push({ file: p, text: fs.readFileSync(p, "utf8") });
  }
  return out;
}
function lines(file: string): unknown[] {
  try {
    return fs.readFileSync(file, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as unknown);
  } catch {
    return [];
  }
}

describe("Calendar Hub: ICS source over HTTP", () => {
  it("add → sync → change → remove → 304, and DELETE clears the ref and the store file", async () => {
    const r = await start("2027-03-05T12:00:00Z");
    const feed = await startFeed(ics(FEED_EVENTS));
    const added = await call(r, "POST", "/api/calendar-hub/sources", { kind: "ics", label: "Home calendar", layer: "personal", url: feed.url });
    expect(added.status).toBe(201);
    const id = added.json.source.id as string;
    expect(id).toMatch(/^home-calendar-[a-f0-9]{4}$/);
    expect(added.json.source).toMatchObject({ kind: "ics", label: "Home calendar", layer: "personal", enabled: true, host: "127.0.0.1" });

    const s1 = (await call(r, "POST", "/api/calendar-hub/sync", {})).json as HubSyncResponse;
    expect(s1.results).toEqual([{ sourceId: id, ok: true, added: 3, changed: 0, removed: 0, total: 3 }]);
    expect(s1.remindersPaused).toBe(false);

    const v = (await call(r, "GET", "/api/calendar-hub?from=2027-03-01&days=14")).json as HubView;
    expect(v.events.map((e) => [e.title, e.layer, e.allDay])).toEqual([
      ["Planning", "personal", false],
      ["Sample holiday", "personal", true],
      ["Review", "personal", false],
    ]);
    expect(v.events[1]).toMatchObject({ date: "2027-03-10", endDate: "2027-03-11", importance: "normal" });
    expect(v.layerCounts).toEqual({ work: 0, personal: 3, people: 0, tasks: 0, site: 0 });
    expect(v.sources[0]).toMatchObject({ id, host: "127.0.0.1", mode: "full", added: 3, total: 3, warnings: [] });
    expect(v.timezone).toBe("UTC");
    expect(v.quietHours).toMatch(/09:00/);

    // The feed changes one title: one changed; the next sync was conditional.
    feed.body = ics([FEED_EVENTS[0]!, FEED_EVENTS[1]!, { ...FEED_EVENTS[2]!, title: "Review (moved room)" }]);
    const s2 = (await call(r, "POST", "/api/calendar-hub/sync", { sourceId: id })).json as HubSyncResponse;
    expect(s2.results[0]).toMatchObject({ ok: true, added: 0, changed: 1, removed: 0, total: 3 });
    expect(feed.requests.at(-1)!.ifNoneMatch).toMatch(/^"/);

    // One event removed from the feed.
    feed.body = ics([FEED_EVENTS[0]!, { ...FEED_EVENTS[2]!, title: "Review (moved room)" }]);
    const s3 = (await call(r, "POST", "/api/calendar-hub/sync", { sourceId: id })).json as HubSyncResponse;
    expect(s3.results[0]).toMatchObject({ ok: true, added: 0, changed: 0, removed: 1, total: 2 });

    // Unchanged feed: the host answers 304 and nothing changes.
    const before = feed.requests.length;
    const s4 = (await call(r, "POST", "/api/calendar-hub/sync", { sourceId: id })).json as HubSyncResponse;
    expect(s4.results[0]).toMatchObject({ ok: true, added: 0, changed: 0, removed: 0, total: 2 });
    expect(feed.requests.length).toBe(before + 1);
    const doc = r.ctx.calendarHub.store.readSource(id)!;
    expect(doc.sync.mode).toBe("conditional");
    expect(doc.events).toHaveLength(2);

    // DELETE: the ref, the store file and the config entry all go.
    const storeFile = path.join(r.home, "calendar-hub", "sources", `${id}.json`);
    expect(fs.existsSync(storeFile)).toBe(true);
    expect((await call(r, "DELETE", `/api/calendar-hub/sources/${id}`)).status).toBe(200);
    expect(fs.existsSync(storeFile)).toBe(false);
    expect(fs.readFileSync(path.join(r.home, "secrets.json"), "utf8")).not.toContain(feed.token);
    expect(JSON.parse(fs.readFileSync(path.join(r.home, "config.json"), "utf8")).calendarHub.sources).toEqual([]);
    expect((await call(r, "DELETE", `/api/calendar-hub/sources/${id}`)).status).toBe(404);
  });

  it("the ICS address never appears in config.json, store files, logs or API responses; only secrets.json has it", async () => {
    const r = await start("2027-03-05T12:00:00Z");
    const feed = await startFeed(ics(FEED_EVENTS));
    const added = await call(r, "POST", "/api/calendar-hub/sources", { kind: "ics", label: "Private", layer: "personal", url: feed.url });
    expect(added.status).toBe(201);
    const id = added.json.source.id as string;
    await call(r, "POST", "/api/calendar-hub/sync", {});
    await call(r, "GET", "/api/calendar-hub");
    await call(r, "GET", "/api/calendar-hub?from=2027-03-01&days=31");
    await call(r, "PATCH", `/api/calendar-hub/sources/${id}`, { label: "Private (renamed)" });
    await call(r, "GET", "/api/config");
    // A failing sync (the host now answers 500) must not leak it either.
    const failing = await startFeed("x");
    expect((await call(r, "PATCH", `/api/calendar-hub/sources/${id}`, { url: failing.url.replace("/basic.ics", "/missing.ics") })).status).toBe(200);
    const bad = (await call(r, "POST", "/api/calendar-hub/sync", { sourceId: id })).json as HubSyncResponse;
    expect(bad.results[0]).toMatchObject({ ok: false, error: expect.stringMatching(/HTTP 404/) });
    await call(r, "GET", "/api/calendar-hub");

    const configText = fs.readFileSync(path.join(r.home, "config.json"), "utf8");
    expect(configText).toContain(`secret://calendar-hub/ics/${id}`);
    const secretsText = fs.readFileSync(path.join(r.home, "secrets.json"), "utf8");
    expect(secretsText).toContain(failing.token);
    const store = filesUnder(path.join(r.home, "calendar-hub"));
    expect(store.length).toBeGreaterThan(0);
    for (const t of [feed.token, failing.token]) {
      expect(configText, "config.json").not.toContain(t);
      for (const f of store) expect(f.text, f.file).not.toContain(t);
      for (const l of r.logs) expect(l, "log line").not.toContain(t);
      for (const body of r.responses) expect(body, "API response").not.toContain(t);
    }
    expect(r.logs.some((l) => l.includes(`[calendar-hub] synced ${id}`))).toBe(true);
    expect(r.logs.some((l) => l.includes(`[calendar-hub] sync of ${id} (ics) failed`))).toBe(true);
  });

  it("refuses bad addresses and bodies, and stores nothing for them", async () => {
    const r = await start("2027-03-05T12:00:00Z");
    for (const url of ["http://calendar.example.com/a.ics", "https://10.0.0.1/a.ics", "https://user:pw@calendar.example.com/a.ics", "https://localhost/a.ics", ""]) {
      const res = await call(r, "POST", "/api/calendar-hub/sources", { kind: "ics", label: "Bad", layer: "personal", url });
      expect(res.status, url).toBe(400);
    }
    expect((await call(r, "POST", "/api/calendar-hub/sources", { kind: "ics", label: "Bad", layer: "nope", url: "https://calendar.example.com/a.ics" })).status).toBe(400);
    expect((await call(r, "POST", "/api/calendar-hub/sources", { kind: "roster", label: "People", layer: "people", file: "../roster.csv" })).status).toBe(400);
    expect((await call(r, "POST", "/api/calendar-hub/sources", { kind: "nope", label: "X", layer: "people" })).status).toBe(400);
    expect((await call(r, "POST", "/api/calendar-hub/sources", { kind: "ics", label: "X", layer: "personal", url: "https://calendar.example.com/a.ics", extra: 1 })).status).toBe(400);
    // An MCP source needs a calendar (none is set yet).
    expect((await call(r, "POST", "/api/calendar-hub/sources", { kind: "mcp", label: "Work", layer: "work" })).status).toBe(400);
    expect(fs.existsSync(path.join(r.home, "secrets.json")) ? fs.readFileSync(path.join(r.home, "secrets.json"), "utf8") : "").not.toContain("calendar-hub");
    expect(r.ctx.config.calendarHub.sources).toEqual([]);
    expect((await call(r, "GET", "/api/calendar-hub?from=nope")).status).toBe(400);
    expect((await call(r, "GET", "/api/calendar-hub?days=0")).status).toBe(400);
    expect((await call(r, "POST", "/api/calendar-hub/sync", { sourceId: "missing" })).status).toBe(404);
    expect((await call(r, "PATCH", "/api/calendar-hub/sources/missing", { label: "x" })).status).toBe(404);
  });

  it("layers, label, layer and enabled persist through the hub routes; POST /api/config never changes calendarHub", async () => {
    const r = await start("2027-03-05T12:00:00Z");
    const feed = await startFeed(ics(FEED_EVENTS));
    const id = (await call(r, "POST", "/api/calendar-hub/sources", { kind: "ics", label: "Home", layer: "personal", url: feed.url })).json.source.id as string;
    await call(r, "POST", "/api/calendar-hub/sync", {});
    expect((await call(r, "PUT", "/api/calendar-hub/layers", { hidden: ["site", "work", "site"] })).json).toEqual({ hiddenLayers: ["work", "site"] });
    expect((await call(r, "PUT", "/api/calendar-hub/layers", { hidden: ["nope"] })).status).toBe(400);
    // A layer change applies to stored events at once (no re-sync).
    expect((await call(r, "PATCH", `/api/calendar-hub/sources/${id}`, { layer: "site" })).json.source.layer).toBe("site");
    let v = (await call(r, "GET", "/api/calendar-hub?from=2027-03-01&days=14")).json as HubView;
    expect(v.events.every((e) => e.layer === "site" && e.kind === "site")).toBe(true);
    expect(v.hiddenLayers).toEqual(["work", "site"]);
    // Turned off: its events leave the view.
    await call(r, "PATCH", `/api/calendar-hub/sources/${id}`, { enabled: false });
    v = (await call(r, "GET", "/api/calendar-hub?from=2027-03-01&days=14")).json as HubView;
    expect(v.events).toEqual([]);
    expect(v.sources[0]).toMatchObject({ id, enabled: false });

    const onDisk = () => JSON.parse(fs.readFileSync(path.join(r.home, "config.json"), "utf8")).calendarHub;
    expect(onDisk().sources[0]).toMatchObject({ id, layer: "site", enabled: false });
    // A stale Settings save (GET then POST, with a forged calendarHub) keeps the hub in force.
    const got = (await call(r, "GET", "/api/config")).json as Record<string, unknown>;
    expect(got["calendarHub"]).toBeUndefined();
    const saved = await call(r, "POST", "/api/config", { ...got, calendarHub: { sources: [] } });
    expect(saved.status).toBe(200);
    expect(onDisk().sources.map((s: { id: string }) => s.id)).toEqual([id]);
    expect(r.ctx.config.calendarHub.sources.map((s) => s.id)).toEqual([id]);
    expect(onDisk().hiddenLayers).toEqual(["work", "site"]);
  });
});

describe("Calendar Hub: Tasks and Site rhythm sources over HTTP", () => {
  it("a snoozed tracked item shows on its snooze day on the Tasks layer; a closed one leaves on the next sync", async () => {
    const r = await start("2027-03-05T10:00:00Z");
    const now = Date.parse("2027-03-05T10:00:00Z");
    const t = new Tracker(studioPaths(r.home).briefsDir, () => {});
    t.merge([{ id: "m1", category: "needs-action", from: "Person 1", fromAddress: "p1@example.com", subject: "Overtime sign-off", received: "", note: "", suspicious: false }], "2027-03-05", now);
    t.act("m1", { action: "snooze", until: "2027-03-09" }, "2027-03-05", now);

    const added = await call(r, "POST", "/api/calendar-hub/sources", { kind: "tasks", label: "Brief tasks", layer: "tasks" });
    expect(added.status).toBe(201);
    const id = added.json.source.id as string;
    expect((await call(r, "POST", "/api/calendar-hub/sources", { kind: "tasks", label: "X", layer: "tasks", file: "a.csv" })).status).toBe(400);
    const s = (await call(r, "POST", "/api/calendar-hub/sync", { sourceId: id })).json as HubSyncResponse;
    expect(s.results[0]).toMatchObject({ ok: true, added: 1, total: 1 });
    const v = (await call(r, "GET", "/api/calendar-hub?from=2027-03-05&days=14")).json as HubView;
    expect(v.events.map((e) => [e.title, e.kind, e.layer, e.date])).toEqual([["Task: Overtime sign-off", "task", "tasks", "2027-03-09"]]);
    expect(v.layerCounts.tasks).toBe(1);
    expect(v.sources[0]).toMatchObject({ kind: "tasks", total: 1 });

    t.act("m1", { action: "done" }, "2027-03-05", now);
    const s2 = (await call(r, "POST", "/api/calendar-hub/sync", { sourceId: id })).json as HubSyncResponse;
    expect(s2.results[0]).toMatchObject({ ok: true, added: 0, removed: 1, total: 0 });
  });

  it("rhythm patterns are numbered, validated and expanded in the configured zone", async () => {
    const r = await start("2027-03-01T08:00:00Z");
    const base = { kind: "rhythm", label: "Site rhythm", layer: "site" };
    const standup = { title: "Stand-up", kind: "meeting", start: "09:00", end: "09:15", repeat: { type: "weekly", days: [1, 3, 5], everyWeeks: 1 } };
    const nights = { title: "Night shift", kind: "shift", start: "18:00", end: "06:00", repeat: { type: "cycle", on: 4, off: 4, anchor: "2027-03-01" } };
    expect((await call(r, "POST", "/api/calendar-hub/sources", { ...base, patterns: [] })).status).toBe(400);
    expect((await call(r, "POST", "/api/calendar-hub/sources", base)).status).toBe(400);
    expect((await call(r, "POST", "/api/calendar-hub/sources", { ...base, patterns: [{ ...standup, repeat: { type: "weekly", days: [1], everyWeeks: 2 } }] })).status).toBe(400);
    expect((await call(r, "POST", "/api/calendar-hub/sources", { ...base, patterns: [{ ...standup, start: "9am" }] })).status).toBe(400);
    expect((await call(r, "POST", "/api/calendar-hub/sources", { ...base, url: "https://calendar.example.com/a.ics", patterns: [standup] })).status).toBe(400);

    const added = await call(r, "POST", "/api/calendar-hub/sources", { ...base, patterns: [standup, nights] });
    expect(added.status).toBe(201);
    expect(added.json.source).toMatchObject({ kind: "rhythm", layer: "site", patterns: 2 });
    const id = added.json.source.id as string;
    expect(r.ctx.config.calendarHub.sources[0]).toMatchObject({ kind: "rhythm", patterns: [{ id: "p1" }, { id: "p2" }] });
    await call(r, "POST", "/api/calendar-hub/sync", { sourceId: id });
    const v = (await call(r, "GET", "/api/calendar-hub?from=2027-03-01&days=3")).json as HubView;
    expect(v.events.map((e) => [e.title, new Date(e.start).toISOString().slice(0, 16), new Date(e.end).toISOString().slice(0, 16), e.kind])).toEqual([
      ["Stand-up", "2027-03-01T09:00", "2027-03-01T09:15", "site"],
      ["Night shift", "2027-03-01T18:00", "2027-03-02T06:00", "site"],
      ["Night shift", "2027-03-02T18:00", "2027-03-03T06:00", "site"],
      ["Stand-up", "2027-03-03T09:00", "2027-03-03T09:15", "site"],
      ["Night shift", "2027-03-03T18:00", "2027-03-04T06:00", "site"],
    ]);
    // A re-sync of the same patterns is a no-op.
    const again = (await call(r, "POST", "/api/calendar-hub/sync", { sourceId: id })).json as HubSyncResponse;
    expect(again.results[0]).toMatchObject({ ok: true, added: 0, changed: 0, removed: 0 });
  });
});

describe("Calendar Hub: rules, reminders and notifications over HTTP", () => {
  const ALL_DAY = { workDays: [1, 2, 3, 4, 5, 6, 7], start: "00:00", end: "23:59" };
  const review = { title: "Weekly review", kind: "review", start: "10:00", end: "11:00", repeat: { type: "weekly", days: [1, 2, 3, 4, 5, 6, 7], everyWeeks: 1 } };

  it("PUT /rules validates, names rules, and the view carries importance, planned reminders and the draft", async () => {
    const r = await start("2027-06-14T08:00:00Z", { schedule: ALL_DAY });
    await call(r, "POST", "/api/calendar-hub/sources", { kind: "rhythm", label: "Site rhythm", layer: "site", patterns: [review] });
    const empty = await call(r, "PUT", "/api/calendar-hub/rules", { rules: [{ name: "Empty", when: {} }] });
    expect(empty.status).toBe(400);
    expect(empty.json.error).toMatch(/at least one condition/);
    const bad = await call(r, "PUT", "/api/calendar-hub/rules", { rules: [{ name: "Bad lead", when: { layers: ["site"] }, reminders: ["2h 09:00"] }] });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toMatch(/only with days/);
    expect(r.ctx.config.calendarHub.rules).toEqual([]);

    const saved = await call(r, "PUT", "/api/calendar-hub/rules", {
      rules: [
        { name: "Weekly review", when: { keywords: ["weekly review"] }, importance: "high", reminders: ["1d  15:00", "30m"], draft: "weekly-review" },
        { name: "Weekly review", when: { layers: ["site"] }, importance: "low", reminders: ["30m"] },
      ],
    });
    expect(saved.status).toBe(200);
    expect(saved.json.rules.map((x: { id: string }) => x.id)).toEqual(["weekly-review", "weekly-review-2"]);
    expect(saved.json.rules[0].reminders).toEqual(["1d 15:00", "30m"]);
    const onDisk = JSON.parse(fs.readFileSync(studioPaths(r.home).configJson, "utf8"));
    expect(onDisk.calendarHub.rules).toHaveLength(2);

    await call(r, "POST", "/api/calendar-hub/sync", {});
    const v = (await call(r, "GET", "/api/calendar-hub?from=2027-06-15&days=1")).json as HubView;
    expect(v.events).toHaveLength(1);
    expect(v.events[0]).toMatchObject({ importance: "high", draftTemplate: "weekly-review" });
    expect(v.events[0]!.reminders).toEqual([
      { lead: "1d 15:00", fireAt: Date.parse("2027-06-14T15:00:00Z") },
      { lead: "30m", fireAt: Date.parse("2027-06-15T09:30:00Z") },
    ]);
  });

  it("POST /sync delivers due reminders once; under the kill switch it reads but reports remindersPaused", async () => {
    const shown: { title: string; body: string }[] = [];
    const r = await start("2027-06-14T09:32:00Z", { schedule: ALL_DAY, desktopNotifier: async (n) => (shown.push(n), { ok: true, detail: "" }) });
    await call(r, "POST", "/api/calendar-hub/sources", { kind: "rhythm", label: "Site rhythm", layer: "site", patterns: [review] });
    await call(r, "PUT", "/api/calendar-hub/rules", { rules: [{ name: "Site", when: { layers: ["site"] }, reminders: ["30m"] }] });

    r.ctx.config.killSwitch = true;
    const paused = (await call(r, "POST", "/api/calendar-hub/sync", {})).json as HubSyncResponse;
    expect(paused).toMatchObject({ remindersPaused: true, fired: 0 });
    expect(paused.results[0]).toMatchObject({ ok: true });
    expect(shown).toEqual([]);
    expect((await call(r, "POST", "/api/calendar-hub/notify/test", {})).status).toBe(409);
    const held = (await call(r, "GET", "/api/calendar-hub/reminders")).json as HubRemindersView;
    expect(held).toMatchObject({ fired: [], killSwitch: true });

    r.ctx.config.killSwitch = false;
    const s1 = (await call(r, "POST", "/api/calendar-hub/sync", {})).json as HubSyncResponse;
    expect(s1).toMatchObject({ remindersPaused: false, fired: 1 });
    const s2 = (await call(r, "POST", "/api/calendar-hub/sync", {})).json as HubSyncResponse;
    expect(s2.fired).toBe(0);
    expect(shown).toEqual([{ title: "Reminder: Weekly review", body: "10:00 Mon 14 Jun" }]);

    const rem = (await call(r, "GET", "/api/calendar-hub/reminders")).json as HubRemindersView;
    expect(rem.fired).toHaveLength(1);
    expect(rem.fired[0]).toMatchObject({ title: "Weekly review", lead: "30m", channels: { desktop: { ok: true } } });
    expect(rem.upcoming[0]).toMatchObject({ title: "Weekly review", fireAt: Date.parse("2027-06-15T09:30:00Z") });
    expect(rem.slackProblem).toMatch(/self-DM/);
    const since = (await call(r, "GET", `/api/calendar-hub/reminders?since=${rem.fired[0]!.firedAt}`)).json as HubRemindersView;
    expect(since.fired).toEqual([]);
    expect((await call(r, "GET", "/api/calendar-hub/reminders?since=abc")).status).toBe(400);
  });

  it("PUT /notify saves the channels and refuses Slack without the Daily brief's self-DM; the test notification uses the desktop channel", async () => {
    const shown: { title: string; body: string }[] = [];
    const r = await start("2027-06-14T09:00:00Z", { desktopNotifier: async (n) => (shown.push(n), { ok: true, detail: "" }) });
    const slack = await call(r, "PUT", "/api/calendar-hub/notify", { slack: true });
    expect(slack.status).toBe(400);
    expect(slack.json.error).toMatch(/self-DM/);
    const off = await call(r, "PUT", "/api/calendar-hub/notify", { browser: false });
    expect(off.json.notify).toEqual({ desktop: true, browser: false, slack: false });
    expect(JSON.parse(fs.readFileSync(studioPaths(r.home).configJson, "utf8")).calendarHub.notify.browser).toBe(false);
    expect((await call(r, "PUT", "/api/calendar-hub/notify", { sound: true })).status).toBe(400);
    const test = await call(r, "POST", "/api/calendar-hub/notify/test", {});
    expect(test.json).toEqual({ browser: false, desktop: { ok: true, detail: "" } });
    expect(shown).toHaveLength(1);
  });
});

describe("Calendar Hub: MCP source over HTTP", () => {
  async function withCalendar(r: Running): Promise<void> {
    const created = await call(r, "POST", "/api/mcp/servers", {
      id: "fake-calendar",
      name: "Fake calendar",
      transport: "stdio",
      command: process.execPath,
      args: [fakeCalendar],
      env: { FAKE_CALENDAR_FILE: eventsFile, FAKE_CALENDAR_LOG: r.writes, FAKE_CALENDAR_CALLS: r.calls },
    });
    expect(created.status).toBe(201);
    expect((await call(r, "POST", "/api/mcp/servers/fake-calendar/enable", { enabled: true })).status).toBe(200);
  }

  it("reads the calendar through the read allowlist in 7-day chunks; a write tool is refused and never called", async () => {
    const r = await start("2026-10-07T12:00:00Z");
    await withCalendar(r);
    expect((await call(r, "POST", "/api/config/home", { calendar: { server: "fake-calendar", tool: "list_events" } })).status).toBe(200);
    const added = await call(r, "POST", "/api/calendar-hub/sources", { kind: "mcp", label: "Work calendar", layer: "work" });
    expect(added.status).toBe(201);
    const id = added.json.source.id as string;
    expect(added.json.source.calendar).toEqual({ server: "fake-calendar", tool: "list_events" });

    const s = (await call(r, "POST", "/api/calendar-hub/sync", {})).json as HubSyncResponse;
    expect(s.results[0]).toMatchObject({ sourceId: id, ok: true });
    expect(s.results[0]!.added).toBeGreaterThanOrEqual(5);
    // 7 days back + 28 ahead = 5 reads of 7 days each.
    const reads = lines(r.calls).filter((c) => (c as { name: string }).name === "list_events");
    expect(reads).toHaveLength(5);
    expect(reads.length).toBeLessThanOrEqual(6);
    const v = (await call(r, "GET", "/api/calendar-hub?from=2026-10-05&days=7")).json as HubView;
    expect(v.events.map((e) => e.title)).toEqual(expect.arrayContaining(["Team stand-up", "Design review: upload flow"]));
    expect(v.events.every((e) => e.layer === "work" && /^[a-f0-9]{16}$/.test(e.id))).toBe(true);
    // Attendees are kept as a count; no address is kept.
    expect(v.events.find((e) => e.title === "Team stand-up")!.attendees).toBe(2);
    const stored = fs.readFileSync(path.join(r.home, "calendar-hub", "sources", `${id}.json`), "utf8");
    expect(stored).not.toContain("@example.com");

    // A re-sync of the same calendar is a no-op.
    const again = (await call(r, "POST", "/api/calendar-hub/sync", { sourceId: id })).json as HubSyncResponse;
    expect(again.results[0]).toMatchObject({ ok: true, added: 0, changed: 0, removed: 0 });

    // Save time: a source naming a write tool is refused.
    for (const tool of ["create_event", "delete_event", "update_event", "respond_to_event"]) {
      const res = await call(r, "POST", "/api/calendar-hub/sources", { kind: "mcp", label: "Bad", layer: "work", calendar: { server: "fake-calendar", tool } });
      expect(res.status, tool).toBe(400);
    }
    // Read time: a hand-edited write tool is refused before anything is called.
    const src = r.ctx.config.calendarHub.sources[0]!;
    r.ctx.config.calendarHub = { ...r.ctx.config.calendarHub, sources: [{ ...src, kind: "mcp", calendar: CalendarConfigSchema.parse({ server: "fake-calendar", tool: "create_event" }) } as typeof src] };
    const refused = (await call(r, "POST", "/api/calendar-hub/sync", { sourceId: id })).json as HubSyncResponse;
    expect(refused.results[0]).toMatchObject({ ok: false, error: expect.stringMatching(/not a read tool/) });
    expect(lines(r.writes)).toHaveLength(0);
    // The stored events survive a failed sync.
    expect(r.ctx.calendarHub.store.readSource(id)!.events.length).toBeGreaterThanOrEqual(5);
  });
});
