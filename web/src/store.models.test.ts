/**
 * web/src/store.models.test.ts — model picker design (2026-12-11): the
 * store's model lists, driven through the real zustand store with the api
 * client mocked (as in store.send.test.ts). Every provider's list is read at
 * start, one request at a time per provider, a failed read keeps the last
 * good list, a pick sets provider and model in one session write and is
 * remembered in this browser, and a switch onto an agent CLI moves an agent
 * that limits tools to "cli".
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelListResponse } from "@shared/types";

type Answer = ModelListResponse | Error;
const answers = new Map<string, Answer[]>();
const modelListMock = vi.fn(async (provider: string): Promise<ModelListResponse> => {
  const queue = answers.get(provider);
  const next = queue && queue.length > 1 ? queue.shift()! : queue?.[0];
  if (!next) return { models: [], status: "live", fetchedAt: 1 };
  if (next instanceof Error) throw next;
  return next;
});
const settingsMock = vi.fn(async () => ({}));
const saveConfigMock = vi.fn(async (body: { defaultProvider: string; defaultModel?: string }) => ({
  ok: true,
  config: { ...CONFIG, defaultProvider: body.defaultProvider, defaultModel: body.defaultModel ?? null },
}));
const CONFIG = {
  defaultProvider: "mock",
  defaultModel: "mock-small",
  approvalDefault: "ask",
  providers: { mock: { type: "mock", hasApiKey: false }, kiro: { type: "cli", cli: "kiro", hasApiKey: false } },
  yolo: { durations: [15, 30, 60], defaultDuration: 30 },
};
vi.mock("./api/client", () => ({
  login: vi.fn(async () => undefined),
  subscribeSession: vi.fn(() => ({ ready: Promise.resolve(), close: vi.fn() })),
  api: {
    getConfig: vi.fn(async () => CONFIG),
    getAgents: vi.fn(async () => [
      { name: "general", description: "", systemPrompt: "", approvalMode: "ask", tools: ["read_file"] },
      { name: "cli", description: "", systemPrompt: "", approvalMode: "ask" },
      { name: "pinned", description: "", systemPrompt: "", approvalMode: "ask", provider: "kiro", model: "claude-haiku-5.5" },
    ]),
    getProviders: vi.fn(async () => ({ providers: ["mock", "kiro"], defaultProvider: "mock" })),
    getModels: vi.fn(async () => []),
    getModelList: (provider: string) => modelListMock(provider),
    listSessions: vi.fn(async () => [{ id: "s1", title: "Chat", createdAt: 0, updatedAt: 0, pinned: false }]),
    loadSession: vi.fn(async () => ({ meta: { id: "s1", title: "Chat", createdAt: 0, updatedAt: 0, pinned: false }, turns: [] })),
    setSessionSettings: settingsMock,
    saveConfig: saveConfigMock,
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
/** The providers asked for during bootstrap, in order (read before any test clears the mock). */
let bootCalls: string[] = [];
const KIRO_LIVE: ModelListResponse = {
  models: [{ id: "default", isDefault: true }, { id: "auto", creditMultiplier: 1 }, { id: "claude-haiku-5.5", creditMultiplier: 0.06 }],
  status: "live",
  fetchedAt: 100,
};
beforeAll(async () => {
  answers.set("mock", [{ models: [{ id: "mock-small" }, { id: "mock-large" }], status: "live", fetchedAt: 50 }]);
  answers.set("kiro", [KIRO_LIVE]);
  vi.stubGlobal("window", {
    location: { href: "http://127.0.0.1/", search: "" },
    history: { replaceState: () => undefined },
    sessionStorage: memoryStorage(),
    localStorage: local,
    // The focus refresh registers here; the draft saver registers on document too.
    addEventListener: () => undefined,
  });
  vi.stubGlobal("document", { addEventListener: () => undefined, visibilityState: "visible" });
  ({ useStore } = await import("./store"));
  await useStore.getState().bootstrap();
  // The background reads of the other providers.
  await vi.waitFor(() => expect(useStore.getState().modelLists.kiro?.status).toBe("live"));
  bootCalls = modelListMock.mock.calls.map((c) => c[0]);
});
beforeEach(() => {
  settingsMock.mockClear();
});

describe("model lists", () => {
  it("reads the default provider's list first, then every other one in the background", () => {
    expect(bootCalls.slice(0, 2)).toEqual(["mock", "kiro"]);
    const s = useStore.getState();
    expect(s.modelLists.mock).toMatchObject({ status: "live", fetchedAt: 50, loading: false, stale: false });
    expect(s.modelsByProvider.kiro?.map((m) => m.id)).toEqual(["default", "auto", "claude-haiku-5.5"]);
  });

  it("asks one provider once at a time, and skips a list younger than maxAgeMs", async () => {
    modelListMock.mockClear();
    const s = useStore.getState();
    await Promise.all([s.refreshModels("kiro"), s.refreshModels("kiro")]);
    expect(modelListMock).toHaveBeenCalledTimes(1);
    await useStore.getState().refreshModels("kiro", { maxAgeMs: 60_000 });
    expect(modelListMock).toHaveBeenCalledTimes(1);
  });

  it("a failed read keeps the last good list, marked stale with the reason, until a good read", async () => {
    answers.set("kiro", [new Error("socket hang up"), { models: [{ id: "default", isDefault: true }], status: "signed-out", detail: "Kiro CLI is not signed in.", command: "kiro-cli login" }, KIRO_LIVE]);
    await useStore.getState().refreshModels("kiro");
    expect(useStore.getState().modelLists.kiro).toMatchObject({ status: "error", detail: "socket hang up", stale: true });
    expect(useStore.getState().modelLists.kiro?.models).toHaveLength(3);
    await useStore.getState().refreshModels("kiro");
    expect(useStore.getState().modelLists.kiro).toMatchObject({ status: "signed-out", command: "kiro-cli login", stale: true });
    await useStore.getState().refreshModels("kiro");
    expect(useStore.getState().modelLists.kiro).toMatchObject({ status: "live", stale: false });
    expect(useStore.getState().modelLists.kiro?.detail).toBeUndefined();
  });

  it("reloadModels (settings changed) does not keep the old list on a failure", async () => {
    answers.set("kiro", [{ models: [], status: "error", detail: "bad config" }, KIRO_LIVE]);
    expect(await useStore.getState().reloadModels("kiro")).toEqual([]);
    expect(useStore.getState().modelLists.kiro).toMatchObject({ status: "error", stale: false });
    await useStore.getState().refreshModels("kiro");
  });
});

describe("picks", () => {
  it("a pick on an agent CLI sets provider and model in one write, moves 'general' to 'cli', and is remembered", () => {
    const pane = useStore.getState().panes[0]!;
    useStore.getState().patchPane(pane.id, { sessionId: "s1", agent: "general", provider: "mock", model: "mock-small" });
    settingsMock.mockClear();
    const out = useStore.getState().selectModel(pane.id, "kiro", "claude-haiku-5.5");
    expect(out).toEqual({ agentSwitched: "cli" });
    const now = useStore.getState().panes[0]!;
    expect([now.provider, now.model, now.agent]).toEqual(["kiro", "claude-haiku-5.5", "cli"]);
    expect(settingsMock).toHaveBeenCalledTimes(1);
    expect(settingsMock).toHaveBeenCalledWith("s1", { provider: "kiro", model: "claude-haiku-5.5", agent: "cli" });
    const prefs = useStore.getState().pickerPrefs;
    expect(prefs.recent[0]).toEqual({ provider: "kiro", model: "claude-haiku-5.5" });
    expect(prefs.lastUsed.kiro).toBe("claude-haiku-5.5");
    expect(JSON.parse(local.getItem("vault-studio.model-picker")!).lastUsed.kiro).toBe("claude-haiku-5.5");
    // Back on the API provider nothing moves the agent.
    expect(useStore.getState().selectModel(pane.id, "mock", "mock-large")).toEqual({});
  });

  it("with no 'cli' agent to move to, a pick on an agent CLI says which agent cannot run there", () => {
    const pane = useStore.getState().panes[0]!;
    const agents = useStore.getState().agents;
    useStore.setState({ agents: agents.filter((a) => a.name !== "cli") });
    try {
      useStore.getState().patchPane(pane.id, { agent: "general", provider: "mock", model: "mock-small" });
      expect(useStore.getState().selectModel(pane.id, "kiro", "auto")).toEqual({ agentBlocked: "general" });
      expect(useStore.getState().panes[0]!.agent).toBe("general");
    } finally {
      useStore.setState({ agents });
    }
  });

  it("a star is kept in this browser", () => {
    useStore.getState().toggleFavouriteModel("kiro", "auto");
    expect(useStore.getState().pickerPrefs.favourites).toContainEqual({ provider: "kiro", model: "auto" });
    expect(JSON.parse(local.getItem("vault-studio.model-picker")!).favourites).toContainEqual({ provider: "kiro", model: "auto" });
    useStore.getState().toggleFavouriteModel("kiro", "auto");
    expect(useStore.getState().pickerPrefs.favourites).not.toContainEqual({ provider: "kiro", model: "auto" });
  });

  it("an agent that names its provider and model brings both", () => {
    const pane = useStore.getState().panes[0]!;
    useStore.getState().patchPane(pane.id, { provider: "mock", model: "mock-small", agent: "cli" });
    useStore.getState().pickAgent(pane.id, "pinned");
    const now = useStore.getState().panes[0]!;
    expect([now.agent, now.provider, now.model]).toEqual(["pinned", "kiro", "claude-haiku-5.5"]);
  });

  it("'Use for new chats' saves the default provider and model the way Settings does", async () => {
    await useStore.getState().setDefaultModel("kiro", "claude-haiku-5.5");
    const body = saveConfigMock.mock.calls[0]![0] as { defaultProvider: string; defaultModel: string; providers: Record<string, unknown>; approvalDefault: string };
    expect([body.defaultProvider, body.defaultModel, body.approvalDefault]).toEqual(["kiro", "claude-haiku-5.5", "ask"]);
    expect(Object.keys(body.providers)).toEqual(["mock", "kiro"]);
    expect(useStore.getState().config?.defaultProvider).toBe("kiro");
  });
});
