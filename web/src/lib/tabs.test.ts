/**
 * web/src/lib/tabs.test.ts — the pure multi-chat tab rules: add/refresh, the
 * 12-tab cap with least-recently-seen eviction, close neighbour, reorder,
 * unread/seen, and the sessionStorage round trip with restore filtering.
 */
import { describe, expect, it } from "vitest";
import {
  addTab,
  canOpenTab,
  markSeen,
  markUnread,
  MAX_TABS,
  moveTab,
  neighbourAfterClose,
  persistTabs,
  readStoredTabs,
  restoreTabs,
  TABS_STORAGE_KEY,
  type Tab,
} from "./tabs";

const tab = (id: string, lastSeenAt = 0, extra: Partial<Tab> = {}): Tab => ({ id, sessionId: id, title: id, unread: false, lastSeenAt, ...extra });
const none = new Set<string>();

function memoryStorage(init: Record<string, string> = {}): Storage & { data: Record<string, string> } {
  const data = { ...init };
  return {
    data,
    get length() {
      return Object.keys(data).length;
    },
    clear: () => Object.keys(data).forEach((k) => delete data[k]),
    getItem: (k) => (k in data ? data[k]! : null),
    key: (i) => Object.keys(data)[i] ?? null,
    removeItem: (k) => void delete data[k],
    setItem: (k, v) => void (data[k] = String(v)),
  };
}

describe("addTab", () => {
  it("appends a new tab and refreshes an open one in place", () => {
    const r1 = addTab([tab("a"), tab("b")], tab("c"), none);
    expect(r1.ok && r1.tabs.map((t) => t.id)).toEqual(["a", "b", "c"]);
    const r2 = addTab([tab("a"), tab("b", 5, { unread: true })], tab("b", 9, { title: "renamed", provider: "mock" }), none);
    expect(r2.ok).toBe(true);
    expect(r2.tabs.map((t) => t.id)).toEqual(["a", "b"]);
    expect(r2.tabs[1]).toMatchObject({ title: "renamed", provider: "mock", unread: true, lastSeenAt: 5 });
  });

  it("caps at MAX_TABS by evicting the least recently seen tab that is not busy", () => {
    const full = Array.from({ length: MAX_TABS }, (_, i) => tab(`t${i}`, 100 + i));
    full[3] = tab("t3", 1); // oldest, but busy (in a pane)
    full[7] = tab("t7", 2); // next oldest, idle
    const r = addTab(full, tab("new", 999), new Set(["t3"]));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.evicted?.id).toBe("t7");
    expect(r.tabs).toHaveLength(MAX_TABS);
    expect(r.tabs.map((t) => t.id)).not.toContain("t7");
    expect(r.tabs[r.tabs.length - 1]!.id).toBe("new");
  });

  it("refuses when every tab is busy", () => {
    const full = Array.from({ length: 3 }, (_, i) => tab(`t${i}`));
    const busy = new Set(full.map((t) => t.id));
    const r = addTab(full, tab("x"), busy, 3);
    expect(r.ok).toBe(false);
    expect(r.tabs).toBe(full);
    expect(canOpenTab(full, busy, 3)).toBe(false);
    expect(canOpenTab(full, new Set(["t0"]), 3)).toBe(true);
    expect(canOpenTab(full.slice(0, 2), busy, 3)).toBe(true);
  });
});

describe("neighbourAfterClose / moveTab", () => {
  const tabs = [tab("a"), tab("b"), tab("c"), tab("d")];
  it("prefers the right neighbour, then the left, skipping excluded tabs", () => {
    expect(neighbourAfterClose(tabs, "b")?.id).toBe("c");
    expect(neighbourAfterClose(tabs, "b", new Set(["c", "d"]))?.id).toBe("a");
    expect(neighbourAfterClose(tabs, "d")?.id).toBe("c");
    expect(neighbourAfterClose([tab("a")], "a")).toBeUndefined();
    expect(neighbourAfterClose(tabs, "zz")).toBeUndefined();
  });
  it("moves a tab and clamps the destination", () => {
    expect(moveTab(tabs, 0, 2).map((t) => t.id)).toEqual(["b", "c", "a", "d"]);
    expect(moveTab(tabs, 3, -5).map((t) => t.id)).toEqual(["d", "a", "b", "c"]);
    expect(moveTab(tabs, 1, 1)).toBe(tabs);
    expect(moveTab(tabs, 9, 0)).toBe(tabs);
  });
});

describe("unread / seen", () => {
  it("sets the dot once and clears it when seen", () => {
    const tabs = [tab("a"), tab("b")];
    const u = markUnread(tabs, "b");
    expect(u[1]!.unread).toBe(true);
    expect(markUnread(u, "b")).toBe(u);
    expect(markUnread(u, "nope")).toBe(u);
    const s = markSeen(u, new Set(["b"]), 42);
    expect(s[1]).toMatchObject({ unread: false, lastSeenAt: 42 });
    expect(markSeen(s, new Set(["zz"]), 50)).toBe(s);
  });
});

describe("persistence", () => {
  it("round-trips ids in order with the active id", () => {
    const s = memoryStorage();
    persistTabs(s, [tab("b"), tab("a")], "a");
    expect(JSON.parse(s.data[TABS_STORAGE_KEY]!)).toEqual({ ids: ["b", "a"], active: "a" });
    expect(readStoredTabs(s)).toEqual({ ids: ["b", "a"], active: "a" });
  });
  it("reads malformed, duplicated or oversized data safely", () => {
    expect(readStoredTabs(undefined)).toEqual({ ids: [] });
    expect(readStoredTabs(memoryStorage({ [TABS_STORAGE_KEY]: "{not json" }))).toEqual({ ids: [] });
    expect(readStoredTabs(memoryStorage({ [TABS_STORAGE_KEY]: JSON.stringify({ ids: ["a", "a", 3, ""], active: "q" }) }))).toEqual({ ids: ["a"] });
    const many = Array.from({ length: 20 }, (_, i) => `s${i}`);
    expect(readStoredTabs(memoryStorage({ [TABS_STORAGE_KEY]: JSON.stringify({ ids: many }) })).ids).toHaveLength(MAX_TABS);
  });
  it("restores only sessions that still exist; active falls back to the first", () => {
    const known = [
      { id: "a", title: "Alpha", provider: "mock" },
      { id: "c", title: "Gamma" },
    ];
    const r = restoreTabs({ ids: ["a", "b", "c"], active: "b" }, known, 7);
    expect(r.tabs.map((t) => [t.id, t.title, t.provider, t.unread, t.lastSeenAt])).toEqual([
      ["a", "Alpha", "mock", false, 7],
      ["c", "Gamma", undefined, false, 7],
    ]);
    expect(r.active).toBe("a");
    expect(restoreTabs({ ids: ["a", "c"], active: "c" }, known, 0).active).toBe("c");
    expect(restoreTabs({ ids: ["x"] }, known, 0)).toEqual({ tabs: [] });
  });
});
