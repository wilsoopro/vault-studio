/**
 * server/capture/import-export.test.ts — POST /api/capture/import and GET
 * /api/capture/export (overhaul W2-D): both accepted shapes, the field
 * mapping from the older ci_events envelope, the sanitiser pass, dedup and
 * the export -> import round trip. Fixtures use neutral tool ids.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CaptureEvent, CaptureExport, CaptureImportResult } from "../../shared/types.js";
import { studioPaths } from "../config.js";
import { startHarness, type Harness } from "../wave4-testing.js";
import { budgetExport, ciEventTs, EXPORT_MAX_BYTES, fromCiEventsRow } from "./api.js";

let h: Harness;
const HOUR = 3_600_000;

function studioDoc(events: unknown[]): Record<string, unknown> {
  return { schema: "vault-studio/capture", version: 1, exportedAt: Date.now(), events };
}

function ev(ts: number, over: Partial<CaptureEvent> = {}): CaptureEvent {
  return { ts, tool: "tool-a", route: "/orders/{id}", action: "click", control: "save", dwellMs: null, session: "s_one", ...over };
}

beforeEach(async () => {
  h = await startHarness("vs-capture-io-");
});
afterEach(async () => {
  await h.close();
});

describe("capture import / export", () => {
  it("imports a Studio export, sanitising each event, then drops the same events as duplicates", async () => {
    const t = Date.now() - 2 * HOUR;
    const doc = studioDoc([
      ev(t),
      ev(t + 1000, { action: "pageview", control: null, route: "/orders/12345?q=private" }),
      ev(t + 2000, { action: "page_hide", dwellMs: 4000, control: null }),
    ]);
    const first = await h.api<CaptureImportResult>("POST", "/capture/import", doc);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ shape: "studio", accepted: 3, dropped: { invalid: 0, denied: 0, duplicate: 0, stale: 0, overCap: 0 } });
    const exp = await h.api<CaptureExport>("GET", "/capture/export");
    // The route was re-stripped on the way in: no id, no query string.
    expect(exp.body.events.map((e) => e.route)).toEqual(["/orders/{id}", "/orders/{id}", "/orders/{id}"]);
    const again = await h.api<CaptureImportResult>("POST", "/capture/import", doc);
    expect(again.body.accepted).toBe(0);
    expect(again.body.dropped.duplicate).toBe(3);
    // Duplicates inside ONE import are dropped too.
    const dup = await h.api<CaptureImportResult>("POST", "/capture/import", studioDoc([ev(t + 5000), ev(t + 5000)]));
    expect(dup.body).toMatchObject({ accepted: 1, dropped: { duplicate: 1 } });
  });

  it("imports the older ci_events envelope, mapping fields, dropping unknown actions, stale rows and user_hash", async () => {
    const t = Date.now() - HOUR;
    const env = {
      schema_version: 1,
      kind: "ci_events",
      exportDate: "2026-01-01",
      user_hash: "u_fixture",
      events: [
        { ts: t, tool_id: "tool-b", page_type: "/reports/weekly", action_type: "pageview", control_id: null, dwell_ms: null, session_id: "legacy-session-1", user_hash: "u_fixture" },
        { ts: t + 10, tool_id: "tool-b", page_type: "/reports/weekly", action_type: "page_hide", control_id: null, dwell_ms: 2500, session_id: "legacy-session-1", user_hash: "u_fixture" },
        { ts: t + 20, tool_id: "tool-b", page_type: "/reports/weekly", action_type: "click", control_id: "export", dwell_ms: null, session_id: "s_abc", user_hash: "u_fixture" },
        { ts: t + 30, tool_id: "tool-b", page_type: "/reports", action_type: "scroll", control_id: null, dwell_ms: null, session_id: "s_abc", user_hash: "u_fixture" },
        { ts: Date.now() - 400 * 24 * HOUR, tool_id: "tool-b", page_type: "/x", action_type: "click", control_id: null, dwell_ms: null, session_id: "s_abc", user_hash: "u_fixture" },
        "not an object",
      ],
    };
    const r = await h.api<CaptureImportResult>("POST", "/capture/import", env);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ shape: "ci_events", accepted: 3, dropped: { invalid: 2, denied: 0, duplicate: 0, stale: 1, overCap: 0 } });
    const exp = await h.api<CaptureExport>("GET", "/capture/export");
    expect(exp.body.events).toHaveLength(3);
    const [pv, hide, click] = exp.body.events;
    expect(pv).toMatchObject({ tool: "tool-b", route: "/reports/weekly", action: "pageview", control: null, dwellMs: null });
    expect(hide).toMatchObject({ action: "page_hide", dwellMs: 2500 });
    expect(click).toMatchObject({ action: "click", control: "export", session: "s_abc" });
    // An untrusted old session id becomes one stable hashed id, the same for both rows.
    expect(pv!.session).toMatch(/^s_[0-9a-f]{12}$/);
    expect(hide!.session).toBe(pv!.session);
    expect(JSON.stringify(exp.body)).not.toContain("u_fixture");
    expect(JSON.stringify(exp.body)).not.toContain("legacy-session-1");
    // Status counts what was stored.
    const status = await h.api<{ events: number; tools: number }>("GET", "/capture/status");
    expect(status.body).toMatchObject({ events: 3, tools: 1 });
  });

  it("round-trips: export, purge, import the export, and the events are the same", async () => {
    const t = Date.now() - 3 * HOUR;
    await h.api("POST", "/capture/import", studioDoc([ev(t), ev(t + 1, { tool: "tool-c" }), ev(t + 2, { session: "s_two" })]));
    const exp = await h.api<CaptureExport>("GET", "/capture/export");
    expect(exp.status).toBe(200);
    expect(exp.body).toMatchObject({ schema: "vault-studio/capture", version: 1 });
    expect(exp.body.events).toHaveLength(3);
    expect((await h.api("DELETE", "/capture/events")).status).toBe(200);
    const back = await h.api<CaptureImportResult>("POST", "/capture/import", exp.body);
    expect(back.body.accepted).toBe(3);
    const again = await h.api<CaptureExport>("GET", "/capture/export");
    expect(again.body.events).toEqual(exp.body.events);
  });

  it("refuses an unknown shape (400) and needs the UI token", async () => {
    expect((await h.api("POST", "/capture/import", { events: [] })).status).toBe(400);
    expect((await h.api("POST", "/capture/import", { schema: "vault-studio/capture", version: 2, events: [] })).status).toBe(400);
    expect((await h.api("POST", "/capture/import", { schema_version: 1, kind: "other", events: [] })).status).toBe(400);
    const res = await fetch(`${h.base}/api/capture/import`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(studioDoc([])) });
    expect(res.status).toBe(401);
    expect((await fetch(`${h.base}/api/capture/export`)).status).toBe(401);
  });

  it("fromCiEventsRow carries only the mapped fields", () => {
    const row = fromCiEventsRow({ ts: 1, tool_id: "tool-a", page_type: "/a", action_type: "click", control_id: "save", dwell_ms: 3, session_id: "s_x", user_hash: "u_1", extra: "y" });
    expect(row).toEqual({ ts: 1, tool: "tool-a", route: "/a", action: "click", control: "save", dwellMs: 3, session: "s_x" });
    expect(fromCiEventsRow({ action_type: "keydown" })).toBeNull();
    expect(fromCiEventsRow([])).toBeNull();
  });

  it("ciEventTs: epoch ms passes, an ISO-8601 string becomes epoch ms (no offset = UTC), anything else is left for the sanitiser", () => {
    expect(ciEventTs(1_700_000_000_000)).toBe(1_700_000_000_000);
    expect(ciEventTs("2026-09-01T08:15:00Z")).toBe(Date.UTC(2026, 8, 1, 8, 15, 0));
    expect(ciEventTs("2026-09-01T08:15:00.250+08:00")).toBe(Date.UTC(2026, 8, 1, 0, 15, 0, 250));
    // Re-review N4: the basic offset form (no colon) parses the same; a lowercase t or z is not ISO.
    expect(ciEventTs("2026-09-01T08:15:00+0800")).toBe(Date.UTC(2026, 8, 1, 0, 15, 0));
    expect(ciEventTs("2026-09-01T08:15:00-0130")).toBe(Date.UTC(2026, 8, 1, 9, 45, 0));
    for (const lower of ["2026-09-01t08:15:00Z", "2026-09-01T08:15:00z"]) expect(ciEventTs(lower), lower).toBe(lower);
    expect(ciEventTs("2026-09-01T08:15")).toBe(Date.UTC(2026, 8, 1, 8, 15));
    expect(ciEventTs("2026-09-01")).toBe(Date.UTC(2026, 8, 1));
    for (const bad of ["Sep 1 2026", "2026-13-45T99:99Z", "", "1700000000000", null]) expect(ciEventTs(bad), String(bad)).toBe(bad);
  });

  it("imports old-envelope rows with an ISO ts and a numeric ts alike (live-check fix)", async () => {
    const tNum = Date.now() - 2 * HOUR;
    const iso = new Date(Date.now() - HOUR).toISOString();
    const row = (ts: unknown, tool: string) => ({ ts, tool_id: tool, page_type: "/a", action_type: "pageview", control_id: null, dwell_ms: null, session_id: "s_iso", user_hash: "u_fixture" });
    const r = await h.api<CaptureImportResult>("POST", "/capture/import", { schema_version: 1, kind: "ci_events", events: [row(iso, "tool-iso"), row(tNum, "tool-num"), row("not a date", "tool-bad")] });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ accepted: 2, dropped: { invalid: 1 } });
    const exp = await h.api<CaptureExport>("GET", "/capture/export");
    expect(exp.body.events.map((e) => [e.tool, e.ts])).toEqual([["tool-num", tNum], ["tool-iso", Date.parse(iso)]]);
  });

  it("budgetExport keeps the newest events that fit, oldest first, and says when it cut", () => {
    const evs = [ev(1), ev(2), ev(3)];
    const one = Buffer.byteLength(JSON.stringify(evs[0])) + 1;
    expect(budgetExport(evs, one * 3)).toEqual({ events: evs, cut: false });
    expect(budgetExport(evs, one * 2 + 1)).toEqual({ events: [evs[1], evs[2]], cut: true });
    expect(budgetExport([], 10)).toEqual({ events: [], cut: false });
  });

  it("cuts an export of a store above the 7 MB budget to its newest events, and that export imports back (review m3)", async () => {
    const t0 = Date.now() - 2 * HOUR;
    const n = 75_000;
    const lines: string[] = [];
    for (let i = 0; i < n; i++) lines.push(JSON.stringify(ev(t0 + i)));
    const file = path.join(studioPaths(h.home).captureDir, "events.jsonl");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, lines.join("\n") + "\n", { mode: 0o600 });
    expect(fs.statSync(file).size).toBeGreaterThan(EXPORT_MAX_BYTES);
    const exp = await h.api<CaptureExport>("GET", "/capture/export");
    expect(exp.status).toBe(200);
    expect(exp.body.truncated).toBe(true);
    expect(exp.body.events.length).toBeLessThan(n);
    expect(Buffer.byteLength(JSON.stringify(exp.body))).toBeLessThan(8 * 1024 * 1024);
    // The newest event is kept; the oldest is the one left out.
    expect(exp.body.events.at(-1)!.ts).toBe(t0 + n - 1);
    expect(exp.body.events[0]!.ts).toBe(t0 + n - exp.body.events.length);
    expect((await h.api("DELETE", "/capture/events")).status).toBe(200);
    const back = await h.api<CaptureImportResult>("POST", "/capture/import", exp.body);
    expect(back.status).toBe(200);
    expect(back.body.accepted).toBe(exp.body.events.length);
  }, 30_000);

  it("a small store's export carries no truncated flag", async () => {
    await h.api("POST", "/capture/import", studioDoc([ev(Date.now() - HOUR)]));
    const exp = await h.api<CaptureExport>("GET", "/capture/export");
    expect(exp.body.truncated).toBeUndefined();
  });
});
