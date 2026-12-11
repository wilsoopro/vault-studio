/**
 * web/src/store.send.test.ts — chat window UX: the send guards in the store,
 * driven through the real zustand store with the api client mocked (as in
 * store.tabs.test.ts). A send never goes over a running reply or a send still
 * starting, a refused send gives its text back and removes its bubble, and
 * Retry sends exactly the message that was refused.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SseEvent } from "@shared/types";

const listeners = new Map<string, (ev: SseEvent) => void>();
const sessions: { id: string; title: string; createdAt: number; updatedAt: number; pinned: boolean }[] = [];
const sendMock = vi.fn<(body: { session: string; content: string }) => Promise<{ ok: boolean }>>();

vi.mock("./api/client", () => ({
  login: vi.fn(async () => undefined),
  subscribeSession: vi.fn((session: string, onEvent: (ev: SseEvent) => void) => {
    listeners.set(session, onEvent);
    return { ready: Promise.resolve(), close: vi.fn() };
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
      const meta = { id: `new-${sessions.length + 1}`, title: "New session", createdAt: 0, updatedAt: 0, pinned: false };
      sessions.push(meta);
      return meta;
    }),
    setSessionSettings: vi.fn(async () => ({})),
    send: (body: { session: string; content: string }) => sendMock(body),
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

let useStore: typeof import("./store").useStore;
let pristine: ReturnType<typeof useStore.getState>;

beforeAll(async () => {
  vi.stubGlobal("window", {
    location: { href: "http://127.0.0.1/", search: "" },
    history: { replaceState: () => undefined },
    sessionStorage: memoryStorage(),
    localStorage: memoryStorage(),
  });
  ({ useStore } = await import("./store"));
  await useStore.getState().bootstrap();
  pristine = useStore.getState();
});

beforeEach(() => {
  useStore.setState({ ...pristine, tabs: [], activeTabId: undefined, chats: {}, layout: 1, panes: [{ ...pristine.panes[0]!, sessionId: undefined, draft: "" }] }, true);
  sessions.splice(0);
  listeners.clear();
  sendMock.mockReset();
  sendMock.mockResolvedValue({ ok: true });
});

const paneId = () => useStore.getState().panes[0]!.id;
const draft = () => useStore.getState().panes[0]!.draft;
const items = (session: string) => useStore.getState().chats[session]?.items ?? [];
const emit = (session: string, ev: SseEvent) => listeners.get(session)?.(ev);

async function openSession(id: string): Promise<void> {
  sessions.push({ id, title: `T ${id}`, createdAt: 0, updatedAt: 0, pinned: false });
  await useStore.getState().openInPane(paneId(), id);
}

function type(text: string): void {
  useStore.getState().patchPane(paneId(), { draft: text });
}

describe("store.send guards", () => {
  it("refuses to send over a running reply and leaves the text in the box", async () => {
    await openSession("a");
    emit("a", { type: "text", delta: "still going" });
    type("second");
    expect(await useStore.getState().send(paneId(), "second")).toBe("busy");
    expect(sendMock).not.toHaveBeenCalled();
    expect(draft()).toBe("second");
    expect(items("a").filter((i) => i.kind === "user")).toHaveLength(0);
  });

  it("a second send while the first is still starting does nothing", async () => {
    await openSession("a");
    let release: () => void = () => undefined;
    sendMock.mockImplementationOnce(() => new Promise((r) => (release = () => r({ ok: true }))));
    type("once");
    const first = useStore.getState().send(paneId(), "once");
    expect(await useStore.getState().send(paneId(), "once")).toBe("busy");
    await vi.waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));
    release();
    expect(await first).toBe("sent");
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(draft()).toBe("");
  });

  it("a refused send removes its bubble, restores the text and leaves the chat idle", async () => {
    await openSession("a");
    sendMock.mockRejectedValueOnce(new Error("This session already has an active run. Stop it or wait."));
    type("refused");
    expect(await useStore.getState().send(paneId(), "refused")).toBe("failed");
    expect(draft()).toBe("refused");
    expect(items("a").filter((i) => i.kind === "user")).toHaveLength(0);
    expect(items("a").at(-1)).toMatchObject({ kind: "error", unsent: "refused", live: true });
    expect(useStore.getState().chats.a?.streaming).toBe(false);
  });

  it("text typed while a send was failing is not overwritten by the restore", async () => {
    await openSession("a");
    let reject: (e: Error) => void = () => undefined;
    sendMock.mockImplementationOnce(() => new Promise((_, rj) => (reject = rj)));
    type("first");
    const pending = useStore.getState().send(paneId(), "first");
    await vi.waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1));
    type("typed meanwhile");
    reject(new Error("fetch failed"));
    expect(await pending).toBe("failed");
    expect(draft()).toBe("typed meanwhile");
  });

  it("Retry after a refused send sends exactly the refused text and empties the box", async () => {
    await openSession("a");
    sendMock.mockRejectedValueOnce(new Error("fetch failed"));
    type("try me");
    await useStore.getState().send(paneId(), "try me");
    await useStore.getState().retryLast(paneId());
    expect(sendMock).toHaveBeenLastCalledWith(expect.objectContaining({ session: "a", content: "try me" }));
    expect(draft()).toBe("");
    expect(items("a").filter((i) => i.kind === "user").map((i) => (i as { text: string }).text)).toEqual(["try me"]);
  });

  it("a blank message is not sent", async () => {
    await openSession("a");
    expect(await useStore.getState().send(paneId(), "   ")).toBe("empty");
    expect(sendMock).not.toHaveBeenCalled();
  });
});
