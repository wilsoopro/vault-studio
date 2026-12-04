/**
 * server/calendar-hub/store.test.ts — the per-source JSON event store (D2):
 * add / change / delete counts, a no-op re-sync, 0600 files in a 0700
 * folder (the mode checks are skipped on Windows, as elsewhere), an
 * unreadable file moved aside, pruning, and all-day instants recomputed in
 * the reading zone (D18).
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HubEvent } from "../../shared/calendar-hub.js";
import { HubStore } from "./store.js";
import { dayStart } from "../zone.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});
function tmpStore(): { store: HubStore; dir: string; logs: string[] } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-hub-store-"));
  dirs.push(home);
  const dir = path.join(home, "calendar-hub");
  const logs: string[] = [];
  return { store: new HubStore(dir, (m) => logs.push(m)), dir, logs };
}

const base = Date.parse("2027-05-10T09:00:00Z");
function ev(n: number, over: Partial<HubEvent> = {}): HubEvent {
  return {
    id: `${String(n).padStart(16, "a")}`.slice(-16),
    sourceId: "src-a",
    layer: "work",
    kind: "event",
    title: `Meeting ${n}`,
    start: base + n * 3_600_000,
    end: base + n * 3_600_000 + 1_800_000,
    allDay: false,
    location: "",
    organizer: "",
    attendees: 0,
    body: "",
    ...over,
  };
}

describe("HubStore.replaceEvents", () => {
  it("counts add → change → delete, and a re-sync of identical events is a no-op", () => {
    const { store } = tmpStore();
    const three = [ev(1), ev(2), ev(3)];
    expect(store.replaceEvents("src-a", "ics", three, { at: 1, mode: "full" })).toEqual({ added: 3, changed: 0, removed: 0, total: 3 });
    const retitled = [ev(1), ev(2, { title: "Meeting 2 (new title)" }), ev(3)];
    expect(store.replaceEvents("src-a", "ics", retitled, { at: 2, mode: "conditional" })).toEqual({ added: 0, changed: 1, removed: 0, total: 3 });
    const two = [ev(1), ev(2, { title: "Meeting 2 (new title)" })];
    expect(store.replaceEvents("src-a", "ics", two, { at: 3, mode: "conditional" })).toEqual({ added: 0, changed: 0, removed: 1, total: 2 });
    expect(store.replaceEvents("src-a", "ics", two, { at: 4, mode: "conditional" })).toEqual({ added: 0, changed: 0, removed: 0, total: 2 });
    const doc = store.readSource("src-a")!;
    expect(doc.sync).toMatchObject({ lastAttemptAt: 4, lastSuccessAt: 4, mode: "conditional", added: 0, changed: 0, removed: 0, total: 2 });
    expect(doc.events.map((e) => e.title)).toEqual(["Meeting 1", "Meeting 2 (new title)"]);
  });
  it("de-duplicates ids, prunes events that ended before the window, and keeps components", () => {
    const { store } = tmpStore();
    const old = ev(-48);
    const r = store.replaceEvents("src-a", "ics", [ev(1), ev(1), old], { at: 1, mode: "full", pruneBefore: base, components: [] });
    expect(r).toEqual({ added: 1, changed: 0, removed: 0, total: 1 });
    expect(store.readSource("src-a")!.components).toEqual([]);
  });
  it("records an error and keeps the stored events", () => {
    const { store } = tmpStore();
    store.replaceEvents("src-a", "mcp", [ev(1)], { at: 1, mode: "window" });
    store.recordError("src-a", "mcp", 2, "the MCP server is not connected");
    const doc = store.readSource("src-a")!;
    expect(doc.events).toHaveLength(1);
    expect(doc.sync).toMatchObject({ lastAttemptAt: 2, lastSuccessAt: 1, error: "the MCP server is not connected" });
    // The next good sync clears the error.
    store.replaceEvents("src-a", "mcp", [ev(1)], { at: 3, mode: "window" });
    expect(store.readSource("src-a")!.sync.error).toBeUndefined();
  });
});

describe("HubStore files", () => {
  it("writes one file per source under sources/, 0600 in a 0700 folder", () => {
    const { store, dir } = tmpStore();
    store.replaceEvents("src-a", "ics", [ev(1)], { at: 1, mode: "full" });
    store.replaceEvents("src-b", "mcp", [ev(2, { sourceId: "src-b" })], { at: 1, mode: "window" });
    expect(fs.readdirSync(path.join(dir, "sources")).sort()).toEqual(["src-a.json", "src-b.json"]);
    expect(store.listSources().sort()).toEqual(["src-a", "src-b"]);
    if (process.platform !== "win32") {
      expect((fs.statSync(path.join(dir, "sources", "src-a.json")).mode & 0o777).toString(8)).toBe("600");
      expect((fs.statSync(dir).mode & 0o777).toString(8)).toBe("700");
    }
    store.deleteSource("src-b");
    expect(store.listSources()).toEqual(["src-a"]);
  });
  it("moves an unreadable file aside instead of replacing it", () => {
    const { store, dir, logs } = tmpStore();
    store.replaceEvents("src-a", "ics", [ev(1)], { at: 1, mode: "full" });
    const file = path.join(dir, "sources", "src-a.json");
    fs.writeFileSync(file, "{ not json");
    expect(store.readSource("src-a")).toBeUndefined();
    const names = fs.readdirSync(path.join(dir, "sources"));
    expect(names.some((n) => /^src-a\.json\.unreadable-\d+$/.test(n))).toBe(true);
    expect(names).not.toContain("src-a.json");
    expect(logs.some((l) => /unreadable/.test(l))).toBe(true);
    // A fresh sync starts a new file; the bad one stays aside.
    expect(store.replaceEvents("src-a", "ics", [ev(1)], { at: 2, mode: "full" })).toEqual({ added: 1, changed: 0, removed: 0, total: 1 });
  });
  it("refuses an id that could be a path", () => {
    const { store } = tmpStore();
    expect(() => store.readSource("../x")).toThrow();
    expect(() => store.replaceEvents("A/b", "ics", [], { at: 1, mode: "full" })).toThrow();
  });
});

describe("HubStore.allEvents", () => {
  it("returns events of the given sources overlapping the range, all-day instants recomputed in the zone", () => {
    const { store } = tmpStore();
    const allDay = ev(9, { allDay: true, date: "2027-05-12", endDate: "2027-05-13", start: 0, end: 0, title: "Holiday" });
    store.replaceEvents("src-a", "ics", [ev(1), allDay], { at: 1, mode: "full" });
    store.replaceEvents("src-b", "ics", [ev(2, { sourceId: "src-b" })], { at: 1, mode: "full" });
    const from = Date.parse("2027-05-10T00:00:00Z");
    const to = Date.parse("2027-05-20T00:00:00Z");
    const ny = store.allEvents(from, to, "America/New_York", ["src-a"]);
    expect(ny.map((e) => e.title)).toEqual(["Meeting 1", "Holiday"]);
    const hol = ny.find((e) => e.title === "Holiday")!;
    expect(hol.start).toBe(dayStart("2027-05-12", "America/New_York"));
    expect(hol.end).toBe(dayStart("2027-05-13", "America/New_York"));
    const london = store.allEvents(from, to, "Europe/London", ["src-a", "src-b"]);
    expect(london.find((e) => e.title === "Holiday")!.start).toBe(dayStart("2027-05-12", "Europe/London"));
    expect(london).toHaveLength(3);
    expect(store.allEvents(Date.parse("2027-06-01T00:00:00Z"), Date.parse("2027-06-02T00:00:00Z"), "UTC", ["src-a"])).toEqual([]);
  });
});
