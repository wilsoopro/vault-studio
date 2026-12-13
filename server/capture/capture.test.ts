/**
 * server/capture/capture.test.ts — wave 3 (#10a): the capture ingest.
 *
 * Unit: the server's own route sanitiser (ids, emails, numbers and query
 * strings stripped again on arrival), the deny list, the per-install capture
 * secret (salted hash at rest, constant-time verify, revoke, cap) and
 * retention pruning. HTTP: the PARITY.md acceptance checks — 50 fixture
 * events accepted with the capture secret, 401 without it and 401 with the UI
 * token, and no id or query text ever reaching events.jsonl — plus the size
 * cap, the rate limit, "capture is off" and no CORS grant to web pages.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createApp } from "../index.js";
import { studioPaths } from "../config.js";
import { ConfigSchema, type CaptureStatus } from "../../shared/types.js";
import { BUILT_IN_DENY_HOSTS, isDeniedTool, sanitizeEvent, sanitizeRoute, sanitizeTool } from "./sanitize.js";
import { CaptureInstalls, MAX_INSTALLS } from "./secrets.js";
import { CaptureEventStore } from "./store.js";
import { rebasedFixture } from "./testing.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const fixtureFile = path.join(repoRoot, "e2e", "fixtures", "capture", "events.json");

describe("sanitizeRoute", () => {
  it("keeps only a lower-cased route pattern: ids, uuids, emails, numbers, query and hash removed", () => {
    expect(sanitizeRoute("/orders/123456?q=secret")).toBe("/orders/{id}");
    expect(sanitizeRoute("https://app.example.com/Reports/Weekly?week=41#top")).toBe("/reports/weekly");
    // Review M3: "users" is a profile prefix, so everything after it is one {slug}.
    expect(sanitizeRoute("/users/jane.doe@example.com/profile")).toBe("/users/{slug}");
    expect(sanitizeRoute("/orders/jane.doe%40example.com/edit")).toBe("/orders/{email}/edit");
    expect(sanitizeRoute("/items/0f8fad5b-d9cb-469f-a165-70867728950e/edit")).toBe("/items/{id}/edit");
    expect(sanitizeRoute("/tickets/A1B2C3D4E5")).toBe("/tickets/{id}");
    // Any segment carrying a digit is treated as an id (numbers are never kept).
    expect(sanitizeRoute("/api/v2/widgets")).toBe("/api/{id}/widgets");
    // Long opaque segments and odd characters never survive.
    expect(sanitizeRoute(`/${"a".repeat(41)}/edit`)).toBe("/{id}/edit");
    expect(sanitizeRoute("/search/hello world")).toBe("/search/{slug}");
    expect(sanitizeRoute("/app/orders/edit/view/list/more")).toBe("/app/orders/edit/view");
    expect(sanitizeRoute("")).toBe("/");
    expect(sanitizeRoute("?q=only-a-query")).toBe("/");
    expect(sanitizeRoute("/%E0%A4%A")).toBe("/{x}");
    // Idempotent: a route the sensor already reduced keeps its placeholders.
    expect(sanitizeRoute("/orders/{id}/edit/{email}")).toBe("/orders/{id}/edit/{email}");
    expect(sanitizeRoute(sanitizeRoute("/orders/123/edit/x@example.com/view"))).toBe("/orders/{id}/edit/{email}");
    expect(sanitizeRoute("/orders/{slug}")).toBe("/orders/{slug}");
    expect(sanitizeRoute("/{idx}")).toBe("/{slug}");
  });
  it("a fuzz of id-laden routes never leaks a digit, an @ or a query", () => {
    for (let i = 0; i < 300; i++) {
      const id = `${i}${Math.random().toString(36).slice(2, 8)}`;
      const r = sanitizeRoute(`/x/${id}/y/${i}@example.com?token=${id}#${id}`);
      expect(r).not.toMatch(/\d|@|\?|#/);
      expect(r).not.toContain(id);
    }
  });
});

describe("sanitizeTool + deny list", () => {
  it("accepts a host[:port], lower-cases it, drops www. and refuses anything else", () => {
    expect(sanitizeTool("WWW.Example.COM")).toBe("example.com");
    expect(sanitizeTool("localhost:3000")).toBe("localhost:3000");
    expect(sanitizeTool("https://example.com/path")).toBeNull();
    expect(sanitizeTool("a b")).toBeNull();
    expect(sanitizeTool("")).toBeNull();
    expect(sanitizeTool("x".repeat(200))).toBeNull();
  });
  it("denies the built-in sensitive hosts and the user's extra ones", () => {
    expect(BUILT_IN_DENY_HOSTS.length).toBeGreaterThan(5);
    expect(isDeniedTool("online.mybank.example", [])).toBe(true);
    expect(isDeniedTool("accounts.google.com", [])).toBe(true);
    expect(isDeniedTool("login.example.com", [])).toBe(true);
    expect(isDeniedTool("app.example.com", [])).toBe(false);
    expect(isDeniedTool("app.example.com", ["app.example"])).toBe(true);
  });
  it("sanitizeEvent keeps only the allowed fields and drops stale, denied and malformed events", () => {
    const now = Date.UTC(2026, 9, 9, 12);
    const opts = { now, retentionDays: 30, denyHosts: [] as string[] };
    const ok = sanitizeEvent({ ts: now - 1000, tool: "app.example.com", route: "/orders/42?q=x", action: "click", control: "Export CSV!", dwellMs: 99, session: "s_abc", text: "page text", user: "someone" }, opts);
    expect(ok).toEqual({ event: { ts: now - 1000, tool: "app.example.com", route: "/orders/{id}", action: "click", control: null, dwellMs: null, session: "s_abc" } });
    const hide = sanitizeEvent({ ts: now, tool: "app.example.com", route: "/a", action: "page_hide", dwellMs: 99_999_999, session: "bad session!" }, opts);
    expect(hide).toMatchObject({ event: { dwellMs: 30 * 60 * 1000, session: "s_unknown", control: null } });
    expect(sanitizeEvent({ ts: now - 31 * 86_400_000, tool: "a.example", route: "/", action: "pageview", session: "s_a" }, opts)).toEqual({ drop: "stale" });
    expect(sanitizeEvent({ ts: now + 2 * 86_400_000, tool: "a.example", route: "/", action: "pageview", session: "s_a" }, opts)).toEqual({ drop: "stale" });
    expect(sanitizeEvent({ ts: now, tool: "paypal.example", route: "/", action: "pageview", session: "s_a" }, opts)).toEqual({ drop: "denied" });
    expect(sanitizeEvent({ ts: now, tool: "a.example", route: "/", action: "keypress", session: "s_a" }, opts)).toEqual({ drop: "invalid" });
    expect(sanitizeEvent("nope", opts)).toEqual({ drop: "invalid" });
  });
});

describe("CaptureInstalls (per-install capture secret)", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-cap-installs-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("stores a salted hash only (0600), verifies in constant time, revokes, and caps the number of installs", () => {
    const file = path.join(dir, "installs.json");
    const s = new CaptureInstalls(file);
    const a = s.mint();
    const b = s.mint();
    expect(a.secret).not.toBe(b.secret);
    const onDisk = fs.readFileSync(file, "utf8");
    expect(onDisk).not.toContain(a.secret);
    expect(onDisk).not.toContain(b.secret);
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600); // NTFS has no POSIX mode bits
    expect(new CaptureInstalls(file).verify(a.secret)).toBe(a.id);
    expect(s.verify(b.secret)).toBe(b.id);
    expect(s.verify(a.secret.slice(0, -1) + "x")).toBeUndefined();
    expect(s.verify("")).toBeUndefined();
    for (let i = 0; i < MAX_INSTALLS + 2; i++) s.mint();
    expect(s.list()).toHaveLength(MAX_INSTALLS);
    // The oldest installs were dropped to stay under the cap.
    expect(s.verify(a.secret)).toBeUndefined();
    expect(s.revokeAll()).toBe(MAX_INSTALLS);
    expect(s.list()).toEqual([]);
  });
});

describe("CaptureEventStore retention", () => {
  it("prunes events older than retentionDays and keeps the file 0600", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-cap-store-"));
    try {
      const now = Date.UTC(2026, 9, 9);
      const store = new CaptureEventStore(path.join(dir, "events.jsonl"));
      const ev = (ts: number) => ({ ts, tool: "a.example", route: "/", action: "pageview" as const, control: null, dwellMs: null, session: "s_a" });
      store.append([ev(now - 40 * 86_400_000), ev(now - 10 * 86_400_000), ev(now)]);
      if (process.platform !== "win32") expect(fs.statSync(path.join(dir, "events.jsonl")).mode & 0o777).toBe(0o600); // NTFS has no POSIX mode bits
      expect(store.prune(30, now)).toBe(1);
      expect(store.read().events.map((e) => e.ts)).toEqual([now - 10 * 86_400_000, now]);
      expect(store.prune(5, now)).toBe(1);
      expect(store.read().events).toHaveLength(1);
      store.clear();
      expect(store.read().events).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("POST /api/capture/events (acceptance)", () => {
  let server: Server;
  let base: string;
  let token: string;
  let home: string;
  let root: string;
  const logs: string[] = [];

  beforeEach(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-cap-api-")));
    home = path.join(root, "home");
    fs.mkdirSync(home);
    logs.length = 0;
    const config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", workspaceRoots: [root] });
    const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, log: (m) => logs.push(m), historyHome: root });
    token = ctx.token;
    server = ctx.app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => server.once("listening", () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(root, { recursive: true, force: true });
  });

  const ui = (p: string, init: RequestInit = {}) =>
    fetch(`${base}/api${p}`, { ...init, headers: { "x-vault-token": token, "content-type": "application/json", ...(init.headers ?? {}) } });
  const ingest = (body: unknown, auth?: string, extra: Record<string, string> = {}) =>
    fetch(`${base}/api/capture/events`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}), ...extra },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  async function enable(): Promise<void> {
    expect((await ui("/config/home", { method: "POST", body: JSON.stringify({ capture: { enabled: true } }) })).status).toBe(200);
  }
  async function mint(): Promise<string> {
    const r = await ui("/capture/installs", { method: "POST", body: "{}" });
    expect(r.status).toBe(201);
    return ((await r.json()) as { secret: string }).secret;
  }

  it("accepts the 50 fixture events with the capture secret; 401 without it or with the UI token; nothing id-like is stored", async () => {
    await enable();
    const cap = await mint();
    const body = rebasedFixture(fixtureFile);
    expect((await ingest(body)).status).toBe(401);
    expect((await ingest(body, `Bearer ${token}`)).status).toBe(401);
    expect((await ingest(body, undefined, { "x-vault-token": token })).status).toBe(401);
    expect((await ingest(body, `Bearer ${cap}x`)).status).toBe(401);
    const ok = await ingest(body, `Bearer ${cap}`);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ accepted: 50 });

    const file = path.join(studioPaths(home).captureDir, "events.jsonl");
    const stored = fs.readFileSync(file, "utf8");
    // grep -c "123456\|secret" events.jsonl -> 0
    expect(stored.split("\n").filter((l) => /123456|secret/.test(l))).toHaveLength(0);
    expect(stored).toContain('"route":"/orders/{id}"');
    expect(stored).not.toMatch(/@|\?|jane|0f8fad5b/);
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600); // NTFS has no POSIX mode bits
    // The secret is never logged and never stored in clear.
    expect(logs.join("\n")).not.toContain(cap);
    expect(fs.readFileSync(path.join(studioPaths(home).captureDir, "installs.json"), "utf8")).not.toContain(cap);

    const status = (await (await ui("/capture/status")).json()) as CaptureStatus;
    expect(status).toMatchObject({ enabled: true, events: 50, retentionDays: 30 });
    expect(status.installs).toHaveLength(1);
    expect(status.installs[0]!.lastUsedAt).toBeTypeOf("number");
  });

  it("is OFF until the user opts in (403), refuses an oversized body (413) and rate-limits per install (429)", async () => {
    const cap = await mint();
    const body = rebasedFixture(fixtureFile);
    expect((await ingest(body, `Bearer ${cap}`)).status).toBe(403);
    await enable();
    const big = JSON.stringify({ events: [], pad: "x".repeat(300 * 1024) });
    expect((await ingest(big, `Bearer ${cap}`)).status).toBe(413);
    expect((await ingest("{not json", `Bearer ${cap}`)).status).toBe(400);
    expect((await ingest({ events: "nope" }, `Bearer ${cap}`)).status).toBe(400);
    let limited = 0;
    for (let i = 0; i < 70; i++) {
      const r = await ingest({ events: [] }, `Bearer ${cap}`);
      if (r.status === 429) limited++;
    }
    expect(limited).toBeGreaterThan(0);
  });

  it("grants no CORS to web pages (the sensor uses GM_xmlhttpRequest, which needs none)", async () => {
    const pre = await fetch(`${base}/api/capture/events`, {
      method: "OPTIONS",
      headers: { origin: "https://evil.example", "access-control-request-method": "POST", "access-control-request-headers": "authorization,content-type" },
    });
    expect(pre.headers.get("access-control-allow-origin")).toBeNull();
    await enable();
    const cap = await mint();
    const r = await ingest({ events: [] }, `Bearer ${cap}`, { origin: "https://evil.example" });
    expect(r.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("revoke-all makes every issued secret stop working; purge deletes the stored events", async () => {
    await enable();
    const cap = await mint();
    expect((await ingest(rebasedFixture(fixtureFile), `Bearer ${cap}`)).status).toBe(200);
    expect((await ui("/capture/installs/revoke", { method: "POST", body: "{}" })).status).toBe(200);
    expect((await ingest({ events: [] }, `Bearer ${cap}`)).status).toBe(401);
    expect((await ui("/capture/events", { method: "DELETE" })).status).toBe(200);
    expect(((await (await ui("/capture/status")).json()) as CaptureStatus).events).toBe(0);
    // Every management route is UI-token gated.
    expect((await fetch(`${base}/api/capture/status`)).status).toBe(401);
    expect((await fetch(`${base}/api/capture/installs`, { method: "POST" })).status).toBe(401);
  });

  it("drops events from denied hosts and counts them", async () => {
    await enable();
    const cap = await mint();
    const now = Date.now();
    const r = await ingest(
      {
        events: [
          { ts: now, tool: "online.bank.example", route: "/accounts/1", action: "pageview", session: "s_d" },
          { ts: now, tool: "app.example.com", route: "/a", action: "pageview", session: "s_d" },
        ],
      },
      `Bearer ${cap}`,
    );
    expect(await r.json()).toMatchObject({ accepted: 1, dropped: { denied: 1 } });
    expect(fs.readFileSync(path.join(studioPaths(home).captureDir, "events.jsonl"), "utf8")).not.toContain("bank");
  });
});
