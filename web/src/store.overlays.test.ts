import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api/client";
import { useStore } from "./store";

vi.mock("./api/client", () => ({
  login: vi.fn(),
  subscribeSession: vi.fn(),
  api: {
    listJobs: vi.fn(), listWebhooks: vi.fn(), listLessons: vi.fn(),
    getLessonsHealth: vi.fn(), getUsageReport: vi.fn(),
  },
}));

const initial = useStore.getState();
beforeEach(() => {
  useStore.setState(initial, true);
  vi.resetAllMocks();
  vi.mocked(api.listJobs).mockResolvedValue([]);
  vi.mocked(api.listWebhooks).mockResolvedValue([]);
  vi.mocked(api.listLessons).mockResolvedValue([]);
  vi.mocked(api.getLessonsHealth).mockResolvedValue([]);
});

const cases = [
  { key: "automations", open: () => useStore.getState().setAutomations(true), fail: () => vi.mocked(api.listWebhooks).mockRejectedValue(new Error("read blocked")), refresh: () => useStore.getState().refreshAutomations() },
  { key: "lessons", open: () => useStore.getState().setLessons(true), fail: () => vi.mocked(api.getLessonsHealth).mockRejectedValue(new Error("read blocked")), refresh: () => useStore.getState().refreshLessons() },
  { key: "usage", open: () => useStore.getState().setUsage(true), fail: () => vi.mocked(api.getUsageReport).mockRejectedValue(new Error("read blocked")), refresh: () => useStore.getState().refreshUsage() },
] as const;

// Drain the open action's promise chain without timers or an unhandled-rejection listener.
async function settle() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe.each(cases)("$key dialog load", (c) => {
  it("shows a failed open instead of discarding its rejected promise", async () => {
    c.fail();
    c.open();
    await settle();
    expect(useStore.getState().overlayErrors?.[c.key]).toBe("read blocked");
  });

  it("clears an old error after a successful refresh", async () => {
    c.fail();
    c.open();
    await settle();
    vi.mocked(api.listWebhooks).mockResolvedValue([]);
    vi.mocked(api.getLessonsHealth).mockResolvedValue([]);
    vi.mocked(api.getUsageReport).mockResolvedValue({} as Awaited<ReturnType<typeof api.getUsageReport>>);
    await c.refresh();
    expect(useStore.getState().overlayErrors?.[c.key]).toBeUndefined();
  });

  it("does not let an older rejected open overwrite a newer successful refresh", async () => {
    let rejectOld!: (error: Error) => void;
    const old = new Promise<never>((_, reject) => { rejectOld = reject; });
    if (c.key === "automations") vi.mocked(api.listWebhooks).mockReturnValueOnce(old);
    if (c.key === "lessons") vi.mocked(api.getLessonsHealth).mockReturnValueOnce(old);
    if (c.key === "usage") vi.mocked(api.getUsageReport).mockReturnValueOnce(old);
    vi.mocked(api.getUsageReport).mockResolvedValue({} as Awaited<ReturnType<typeof api.getUsageReport>>);
    c.open();
    await c.refresh();
    rejectOld(new Error("old read blocked"));
    await settle();
    expect(useStore.getState().overlayErrors?.[c.key]).toBeUndefined();
  });

  it("keeps the newest loaded data when an older request succeeds late", async () => {
    let resolveOld!: (value: never) => void;
    const old = new Promise<never>((resolve) => { resolveOld = resolve; });
    const value = c.key === "usage" ? { latest: true } : [{ id: "latest" }];
    if (c.key === "automations") vi.mocked(api.listWebhooks).mockReturnValueOnce(old);
    if (c.key === "lessons") vi.mocked(api.getLessonsHealth).mockReturnValueOnce(old);
    if (c.key === "usage") vi.mocked(api.getUsageReport).mockReturnValueOnce(old);
    c.open();
    if (c.key === "automations") vi.mocked(api.listWebhooks).mockResolvedValue(value as never);
    if (c.key === "lessons") vi.mocked(api.getLessonsHealth).mockResolvedValue(value as never);
    if (c.key === "usage") vi.mocked(api.getUsageReport).mockResolvedValue(value as never);
    await c.refresh();
    resolveOld((c.key === "usage" ? { old: true } : [{ id: "old" }]) as never);
    await settle();
    const state = useStore.getState();
    const current = c.key === "automations" ? state.webhooks : c.key === "lessons" ? state.lessonHealth : state.usageReport;
    expect(current).toEqual(value);
  });

  it("does not show a previous failed load while a reopened dialog is retrying", async () => {
    c.fail();
    c.open();
    await settle();
    if (c.key === "automations") useStore.getState().setAutomations(false);
    if (c.key === "lessons") useStore.getState().setLessons(false);
    if (c.key === "usage") useStore.getState().setUsage(false);
    c.open();
    expect(useStore.getState().overlayErrors?.[c.key]).toBeUndefined();
    await settle();
  });

  it("still rejects an awaited refresh so mutation callers cannot claim success", async () => {
    c.fail();
    await expect(c.refresh()).rejects.toThrow("read blocked");
  });
});
