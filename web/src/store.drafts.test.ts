/**
 * web/src/store.drafts.test.ts — chat window UX: each chat keeps its own
 * unsent draft through the real zustand store (api client mocked, as in
 * store.tabs.test.ts): switching chats, closing and reopening a tab, deleting
 * a chat, a smaller layout, saving to localStorage, and a tab closed while
 * its transcript was still loading staying closed.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SseEvent } from "@shared/types";
import { DRAFTS_STORAGE_KEY, DRAFT_SAVE_DELAY_MS, NEW_CHAT_DRAFT } from "./lib/drafts";

const sessions: { id: string; title: string; createdAt: number; updatedAt: number; pinned: boolean }[] = [];
/** A session id whose next load waits until released (for the close-while-loading race). */
const held = new Map<string, () => void>();
/** Every message sent, in order. */
const sentTo: { session: string; content: string }[] = [];
/** When set, the next createSession waits until releaseCreate is called. */
let holdCreate = false;
let releaseCreate: (() => void) | undefined;

vi.mock("./api/client", () => ({
  login: vi.fn(async () => undefined),
  subscribeSession: vi.fn((_session: string, _onEvent: (ev: SseEvent) => void) => ({ ready: Promise.resolve(), close: vi.fn() })),
  api: {
    getConfig: vi.fn(async () => ({ defaultProvider: "mock", defaultModel: "mock-small", approvalDefault: "ask", providers: { mock: {} } })),
    getAgents: vi.fn(async () => [{ name: "general" }]),
    getProviders: vi.fn(async () => ({ providers: ["mock"] })),
    getModels: vi.fn(async () => []),
    listSessions: vi.fn(async () => sessions.slice()),
    loadSession: vi.fn(async (id: string) => {
      const wait = held.get(id);
      if (wait) await new Promise<void>((r) => held.set(id, () => { held.delete(id); r(); wait(); }));
      const meta = sessions.find((s) => s.id === id);
      if (!meta) throw new Error("404");
      return { meta, turns: [] };
    }),
    createSession: vi.fn(async () => {
      if (holdCreate) {
        holdCreate = false;
        await new Promise<void>((r) => (releaseCreate = r));
      }
      const meta = { id: `new-${sessions.length + 1}`, title: "New session", createdAt: 0, updatedAt: 0, pinned: false };
      sessions.push(meta);
      return meta;
    }),
    deleteSession: vi.fn(async (id: string) => {
      const i = sessions.findIndex((s) => s.id === id);
      if (i >= 0) sessions.splice(i, 1);
    }),
    setSessionSettings: vi.fn(async () => ({})),
    send: vi.fn(async (body: { session: string; content: string }) => {
      sentTo.push({ session: body.session, content: body.content });
      return { ok: true };
    }),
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

const local = memoryStorage();
let useStore: typeof import("./store").useStore;
let pristine: ReturnType<typeof useStore.getState>;

beforeAll(async () => {
  vi.stubGlobal("window", {
    location: { href: "http://127.0.0.1/", search: "" },
    history: { replaceState: () => undefined },
    sessionStorage: memoryStorage(),
    localStorage: local,
  });
  ({ useStore } = await import("./store"));
  await useStore.getState().bootstrap();
  pristine = useStore.getState();
});

beforeEach(() => {
  useStore.setState({ ...pristine, tabs: [], activeTabId: undefined, chats: {}, drafts: {}, layout: 1, panes: [{ ...pristine.panes[0]!, sessionId: undefined, draft: "" }], activePaneId: pristine.panes[0]!.id }, true);
  sessions.splice(0);
  held.clear();
  sentTo.splice(0);
  holdCreate = false;
  releaseCreate = undefined;
});

const pane0 = () => useStore.getState().panes[0]!;
const type = (text: string, paneId = pane0().id) => useStore.getState().patchPane(paneId, { draft: text });
function addSessions(...ids: string[]): void {
  for (const id of ids) sessions.push({ id, title: `T ${id}`, createdAt: 0, updatedAt: 0, pinned: false });
}

describe("per-chat drafts", () => {
  it("switching chats keeps each chat's draft", async () => {
    addSessions("a", "b");
    await useStore.getState().openInPane(pane0().id, "a");
    type("for a");
    await useStore.getState().openInPane(pane0().id, "b");
    expect(pane0().draft).toBe("");
    type("for b");
    await useStore.getState().openInPane(pane0().id, "a");
    expect(pane0().draft).toBe("for a");
    expect(useStore.getState().drafts).toEqual({ b: "for b" });
  });

  it("text typed into an empty pane comes along into the chat opened there", async () => {
    addSessions("a");
    type("asked first");
    await useStore.getState().openInPane(pane0().id, "a");
    expect(pane0().draft).toBe("asked first");
  });

  it("+ New chat starts with an empty box and the old chat keeps its draft", async () => {
    addSessions("a");
    await useStore.getState().openInPane(pane0().id, "a");
    type("half written");
    await useStore.getState().newTab();
    expect(pane0().draft).toBe("");
    expect(useStore.getState().drafts.a).toBe("half written");
  });

  it("a closed tab keeps its draft, and it comes back when the chat is opened again", async () => {
    addSessions("a", "b");
    await useStore.getState().openInPane(pane0().id, "a");
    await useStore.getState().openInPane(pane0().id, "b");
    type("for b");
    useStore.getState().closeTab("b");
    await vi.waitFor(() => expect(pane0().sessionId).toBe("a"));
    expect(pane0().draft).toBe("");
    await useStore.getState().openInPane(pane0().id, "b");
    expect(pane0().draft).toBe("for b");
  });

  it("closing the last tab leaves an empty pane that shows the new-chat draft", async () => {
    addSessions("a");
    useStore.setState({ drafts: { [NEW_CHAT_DRAFT]: "waiting" } });
    await useStore.getState().openInPane(pane0().id, "a");
    type("for a");
    useStore.getState().closeTab("a");
    expect(pane0().sessionId).toBeUndefined();
    expect(pane0().draft).toBe("waiting");
    expect(useStore.getState().drafts).toEqual({ a: "for a" });
  });

  it("deleting a chat drops its draft", async () => {
    addSessions("a", "b");
    await useStore.getState().openInPane(pane0().id, "a");
    type("for a");
    await useStore.getState().openInPane(pane0().id, "b");
    await useStore.getState().deleteSession("a");
    expect(useStore.getState().drafts.a).toBeUndefined();
  });

  it("a pane removed by a smaller layout keeps its chat's draft", async () => {
    addSessions("a", "b");
    useStore.getState().setLayout(2);
    const second = useStore.getState().panes[1]!;
    await useStore.getState().openInPane(second.id, "b");
    type("for b", second.id);
    useStore.getState().setLayout(1);
    expect(useStore.getState().drafts.b).toBe("for b");
    await useStore.getState().openInPane(pane0().id, "b");
    expect(pane0().draft).toBe("for b");
  });

  it("saves drafts to localStorage shortly after a change", async () => {
    addSessions("a", "b");
    await useStore.getState().openInPane(pane0().id, "a");
    type("saved for a");
    await useStore.getState().openInPane(pane0().id, "b");
    type("saved for b");
    await new Promise((r) => setTimeout(r, DRAFT_SAVE_DELAY_MS + 100));
    const stored = JSON.parse(local.getItem(DRAFTS_STORAGE_KEY) ?? "{}") as Record<string, { text: string }>;
    expect(stored.a?.text).toBe("saved for a");
    expect(stored.b?.text).toBe("saved for b");
  });
});

describe("typing while a chat opens", () => {
  it("text typed while a picked tab is still loading stays in the box for that chat", async () => {
    addSessions("a", "b");
    await useStore.getState().openInPane(pane0().id, "a");
    await useStore.getState().openInPane(pane0().id, "b");
    held.set("a", () => undefined);
    const opening = useStore.getState().openInPane(pane0().id, "a");
    // The pane still shows b while a loads; the box is already a's.
    expect(pane0().sessionId).toBe("b");
    type("typed for a");
    held.get("a")?.();
    await opening;
    expect(pane0().sessionId).toBe("a");
    expect(pane0().draft).toBe("typed for a");
    expect(useStore.getState().drafts.b).toBeUndefined();
  });

  it("a send pressed while the chat opens waits and goes to that chat", async () => {
    addSessions("a", "b");
    await useStore.getState().openInPane(pane0().id, "a");
    await useStore.getState().openInPane(pane0().id, "b");
    held.set("a", () => undefined);
    const opening = useStore.getState().openInPane(pane0().id, "a");
    type("for a");
    const sent = useStore.getState().send(pane0().id, "for a");
    held.get("a")?.();
    await opening;
    expect(await sent).toBe("sent");
    expect(sentTo).toEqual([{ session: "a", content: "for a" }]);
  });

  it("closing the shown tab while the pane opens another keeps the box for the chat being opened", async () => {
    addSessions("a", "b", "c");
    for (const id of ["a", "b", "c"]) await useStore.getState().openInPane(pane0().id, id);
    held.set("a", () => undefined);
    const opening = useStore.getState().openInPane(pane0().id, "a");
    type("for a");
    useStore.getState().closeTab("c");
    expect(useStore.getState().drafts.c).toBeUndefined();
    held.get("a")?.();
    await opening;
    await new Promise((r) => setTimeout(r, 0));
    expect(pane0().sessionId).toBe("a");
    expect(pane0().draft).toBe("for a");
  });

  it("a send whose chat could not be opened is not sent to the chat shown instead", async () => {
    addSessions("a", "b");
    await useStore.getState().openInPane(pane0().id, "a");
    await useStore.getState().openInPane(pane0().id, "b");
    held.set("a", () => undefined);
    const opening = useStore.getState().openInPane(pane0().id, "a");
    type("for a");
    const sent = useStore.getState().send(pane0().id, "for a");
    // a's tab is closed while it loads: the pane stays on b.
    useStore.getState().closeTab("a");
    held.get("a")?.();
    await opening;
    expect(await sent).toBe("failed");
    expect(sentTo).toEqual([]);
    expect(pane0().sessionId).toBe("b");
    expect(useStore.getState().drafts.a).toBe("for a");
  });

  it("+ New chat: text typed while the chat is created stays in its box", async () => {
    addSessions("a");
    await useStore.getState().openInPane(pane0().id, "a");
    type("a's draft");
    holdCreate = true;
    const creating = useStore.getState().newTab();
    await vi.waitFor(() => expect(releaseCreate).toBeTypeOf("function"));
    expect(pane0().draft).toBe("");
    type("for the new chat");
    releaseCreate?.();
    await creating;
    expect(pane0().sessionId).not.toBe("a");
    expect(pane0().draft).toBe("for the new chat");
    expect(useStore.getState().drafts.a).toBe("a's draft");
  });
});

describe("closing tabs while a transcript loads", () => {
  it("a tab closed while the pane was still loading it stays closed", async () => {
    addSessions("a", "b", "c");
    for (const id of ["a", "b", "c"]) await useStore.getState().openInPane(pane0().id, id);
    // Closing c falls back to b; b's load is held, and b is closed meanwhile.
    held.set("b", () => undefined);
    useStore.getState().closeTab("c");
    useStore.getState().closeTab("b");
    held.get("b")?.();
    await vi.waitFor(() => expect(pane0().sessionId).toBe("a"));
    expect(useStore.getState().tabs.map((t) => t.id)).toEqual(["a"]);
  });
});
