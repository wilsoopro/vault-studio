/**
 * web/src/store.tabs.test.ts — overhaul G: the store's multi-chat tabs, driven
 * through the real zustand store with the api client mocked. Covers opening
 * (and the session staying subscribed in the background), activate, the
 * unread dot on a background `done`, close (stop + unsubscribe + neighbour
 * fallback, never a delete), reorder, the 12-tab cap and the boot restore
 * from sessionStorage.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SseEvent } from "@shared/types";
import { MAX_TABS, TABS_STORAGE_KEY } from "./lib/tabs";

type Listener = { onEvent: (ev: SseEvent) => void; close: ReturnType<typeof vi.fn> };
const listeners = new Map<string, Listener[]>();
const sessions: { id: string; title: string; createdAt: number; updatedAt: number; pinned: boolean }[] = [];
let seq = 0;

vi.mock("./api/client", () => ({
  login: vi.fn(async () => undefined),
  subscribeSession: vi.fn((session: string, onEvent: (ev: SseEvent) => void) => {
    const close = vi.fn();
    const list = listeners.get(session) ?? [];
    list.push({ onEvent, close });
    listeners.set(session, list);
    return { ready: Promise.resolve(), close };
  }),
  api: {
    getConfig: vi.fn(async () => ({ defaultProvider: "mock", defaultModel: "mock-small", approvalDefault: "ask", providers: { mock: {} } })),
    getAgents: vi.fn(async () => [{ name: "general" }]),
    getProviders: vi.fn(async () => ({ providers: ["mock"] })),
    getModels: vi.fn(async () => []),
    listSessions: vi.fn(async () => sessions.slice()),
    loadSession: vi.fn(async (id: string) => {
      const meta = sessions.find((s) => s.id === id);
      if (!meta) throw new Error("404");
      return { meta, turns: [] };
    }),
    createSession: vi.fn(async () => {
      const meta = { id: `new-${++seq}`, title: "New session", createdAt: 0, updatedAt: 0, pinned: false };
      sessions.push(meta);
      return meta;
    }),
    deleteSession: vi.fn(async (id: string) => {
      const i = sessions.findIndex((s) => s.id === id);
      if (i >= 0) sessions.splice(i, 1);
    }),
    setSessionSettings: vi.fn(async () => ({})),
  },
}));

function memoryStorage(): Storage {
  const data: Record<string, string> = {};
  return {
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

const sessionStore = memoryStorage();
let useStore: typeof import("./store").useStore;
let tabsHaveRoom: typeof import("./store").tabsHaveRoom;

beforeAll(async () => {
  vi.stubGlobal("window", {
    location: { href: "http://127.0.0.1/", search: "" },
    history: { replaceState: () => undefined },
    sessionStorage: sessionStore,
    localStorage: memoryStorage(),
  });
  ({ useStore, tabsHaveRoom } = await import("./store"));
});

const initial = () => useStore.getState();
let pristine: ReturnType<typeof initial>;

function addSessions(...ids: string[]): void {
  for (const id of ids) sessions.push({ id, title: `T ${id}`, createdAt: 0, updatedAt: 0, pinned: false });
}
const pane0 = () => useStore.getState().panes[0]!.id;
const tabIds = () => useStore.getState().tabs.map((t) => t.id);
const emit = (session: string, ev: SseEvent) => {
  for (const l of listeners.get(session) ?? []) l.onEvent(ev);
};
const lastClose = (session: string) => listeners.get(session)?.at(-1)?.close;

beforeEach(async () => {
  if (!pristine) {
    await useStore.getState().bootstrap();
    pristine = useStore.getState();
  }
  useStore.setState({ ...pristine, tabs: [], activeTabId: undefined, chats: {}, layout: 1, panes: [pristine.panes[0]!] }, true);
  useStore.setState({ panes: [{ ...pristine.panes[0]!, sessionId: undefined }], activePaneId: pristine.panes[0]!.id });
  sessions.splice(0);
  listeners.clear();
  sessionStore.clear();
});

describe("store tabs", () => {
  it("opening sessions in a pane adds tabs; the replaced one stays subscribed in the background", async () => {
    addSessions("a", "b");
    await useStore.getState().openInPane(pane0(), "a");
    await useStore.getState().openInPane(pane0(), "b");
    expect(tabIds()).toEqual(["a", "b"]);
    expect(useStore.getState().activeTabId).toBe("b");
    expect(lastClose("a")).not.toHaveBeenCalled();
    expect(useStore.getState().chats.a?.close).toBeTypeOf("function");
  });

  it("a background done sets the unread dot; showing the tab clears it", async () => {
    addSessions("a", "b");
    await useStore.getState().openInPane(pane0(), "a");
    await useStore.getState().openInPane(pane0(), "b");
    emit("a", { type: "text", delta: "hi" });
    expect(useStore.getState().chats.a?.streaming).toBe(true);
    emit("a", { type: "done" });
    emit("b", { type: "done" }); // visible: no dot
    expect(useStore.getState().tabs.map((t) => [t.id, t.unread])).toEqual([["a", true], ["b", false]]);
    await useStore.getState().activateTab("a");
    expect(useStore.getState().panes[0]!.sessionId).toBe("a");
    expect(useStore.getState().tabs.find((t) => t.id === "a")?.unread).toBe(false);
    expect(useStore.getState().activeTabId).toBe("a");
  });

  it("activating a tab still streaming keeps its live reply (no reload over it)", async () => {
    addSessions("a", "b");
    await useStore.getState().openInPane(pane0(), "a");
    await useStore.getState().openInPane(pane0(), "b");
    emit("a", { type: "text", delta: "partial " });
    await useStore.getState().activateTab("a");
    emit("a", { type: "text", delta: "reply" });
    const items = useStore.getState().chats.a!.items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "assistant", text: "partial reply" });
  });

  it("activating a tab already in another pane focuses that pane", async () => {
    addSessions("a", "b");
    useStore.getState().setLayout(2);
    const [p1, p2] = useStore.getState().panes;
    await useStore.getState().openInPane(p1!.id, "a");
    await useStore.getState().openInPane(p2!.id, "b");
    useStore.getState().setActivePane(p1!.id);
    await useStore.getState().activateTab("b");
    expect(useStore.getState().activePaneId).toBe(p2!.id);
    expect(useStore.getState().panes.map((p) => p.sessionId)).toEqual(["a", "b"]);
  });

  it("closing a streaming tab stops and unsubscribes it, keeps the session, and the pane shows a neighbour", async () => {
    addSessions("a", "b", "c");
    for (const id of ["a", "b", "c"]) await useStore.getState().openInPane(pane0(), id);
    await useStore.getState().activateTab("b");
    emit("b", { type: "text", delta: "x" });
    useStore.getState().closeTab("b");
    expect(lastClose("b")).toHaveBeenCalledTimes(1);
    expect(useStore.getState().chats.b).toBeUndefined();
    expect(tabIds()).toEqual(["a", "c"]);
    await vi.waitFor(() => expect(useStore.getState().panes[0]!.sessionId).toBe("c"));
    expect(sessions.some((s) => s.id === "b")).toBe(true);
    // Late events for the closed session change nothing.
    emit("b", { type: "done" });
    expect(tabIds()).toEqual(["a", "c"]);
  });

  it("closing the only tab empties the pane (single-pane behaviour)", async () => {
    addSessions("a");
    await useStore.getState().openInPane(pane0(), "a");
    useStore.getState().closeTab("a");
    expect(tabIds()).toEqual([]);
    expect(useStore.getState().panes[0]!.sessionId).toBeUndefined();
    expect(useStore.getState().activeTabId).toBeUndefined();
  });

  it("reorders tabs", async () => {
    addSessions("a", "b", "c");
    for (const id of ["a", "b", "c"]) await useStore.getState().openInPane(pane0(), id);
    useStore.getState().reorderTabs(2, 0);
    expect(tabIds()).toEqual(["c", "a", "b"]);
  });

  it("caps at 12 tabs, evicting (and unsubscribing) the least recently seen idle tab", async () => {
    const ids = Array.from({ length: MAX_TABS + 1 }, (_, i) => `s${i}`);
    addSessions(...ids);
    for (const id of ids.slice(0, MAX_TABS)) await useStore.getState().openInPane(pane0(), id);
    useStore.setState({ tabs: useStore.getState().tabs.map((t, i) => ({ ...t, lastSeenAt: 1000 + i })) });
    emit("s0", { type: "text", delta: "busy" }); // streaming: never evicted
    expect(tabsHaveRoom(useStore.getState())).toBe(true);
    await useStore.getState().openInPane(pane0(), ids[MAX_TABS]!);
    expect(tabIds()).toHaveLength(MAX_TABS);
    expect(tabIds()).toContain("s0");
    expect(tabIds()).not.toContain("s1");
    expect(lastClose("s1")).toHaveBeenCalled();
    expect(useStore.getState().chats.s1).toBeUndefined();
  });

  it("newTab creates a new session in the active pane as a new tab", async () => {
    addSessions("a");
    await useStore.getState().openInPane(pane0(), "a");
    await useStore.getState().newTab();
    expect(tabIds()).toEqual(["a", "new-1"]);
    expect(useStore.getState().panes[0]!.sessionId).toBe("new-1");
  });

  it("deleting a session drops its tab", async () => {
    addSessions("a", "b");
    await useStore.getState().openInPane(pane0(), "a");
    await useStore.getState().openInPane(pane0(), "b");
    await useStore.getState().deleteSession("a");
    expect(tabIds()).toEqual(["b"]);
    expect(lastClose("a")).toHaveBeenCalled();
  });

  it("persists tabs to sessionStorage and restores only sessions that still exist", async () => {
    addSessions("a", "b", "c");
    for (const id of ["a", "b", "c"]) await useStore.getState().openInPane(pane0(), id);
    await useStore.getState().activateTab("b");
    expect(JSON.parse(sessionStore.getItem(TABS_STORAGE_KEY)!)).toEqual({ ids: ["a", "b", "c"], active: "b" });
    // "Reload": c was deleted elsewhere; boot restores a + b and shows b.
    sessions.splice(sessions.findIndex((s) => s.id === "c"), 1);
    const saved = sessionStore.getItem(TABS_STORAGE_KEY)!;
    useStore.setState({ tabs: [], chats: {}, activeTabId: undefined, panes: [{ ...useStore.getState().panes[0]!, sessionId: undefined }] });
    sessionStore.setItem(TABS_STORAGE_KEY, saved);
    listeners.clear();
    await useStore.getState().bootstrap();
    expect(tabIds()).toEqual(["a", "b"]);
    expect(useStore.getState().panes[0]!.sessionId).toBe("b");
    expect(listeners.has("a")).toBe(true); // background tab subscribed
    // A restored background tab that starts streaming before it is first
    // shown still gets its saved history loaded when shown (not just the
    // live tail), and keeps streaming.
    expect(useStore.getState().chats.a?.loaded).toBeUndefined();
    emit("a", { type: "text", delta: "live" });
    const { api } = await import("./api/client");
    const loads = vi.mocked(api.loadSession).mock.calls.length;
    await useStore.getState().activateTab("a");
    expect(vi.mocked(api.loadSession).mock.calls.length).toBe(loads + 1);
    expect(useStore.getState().chats.a).toMatchObject({ loaded: true, streaming: true });
  });
});
