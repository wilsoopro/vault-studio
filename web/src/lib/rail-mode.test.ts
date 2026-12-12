/**
 * web/src/lib/rail-mode.test.ts — the remembered "Simple view" / "Show all
 * tools" choice: read once, saved on change, kept for the page when storage
 * is blocked, and followed when another tab changes it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ADVANCED_KEY } from "./views";

type RailMode = typeof import("./rail-mode");
type StorageListener = (e: { key: string | null }) => void;

interface FakeWindow {
  values: Map<string, string>;
  storageListeners: Set<StorageListener>;
}

/** A window with working storage and the storage event. */
function fakeWindow(seed?: string): FakeWindow {
  const values = new Map<string, string>(seed === undefined ? [] : [[ADVANCED_KEY, seed]]);
  const storageListeners = new Set<StorageListener>();
  vi.stubGlobal("window", {
    localStorage: { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => void values.set(k, v) },
    addEventListener: (type: string, l: StorageListener) => { if (type === "storage") storageListeners.add(l); },
    removeEventListener: (type: string, l: StorageListener) => { if (type === "storage") storageListeners.delete(l); },
  });
  return { values, storageListeners };
}

/** A window whose storage cannot even be reached (a blocked-cookies browser throws on the property). */
function blockedWindow(): void {
  vi.stubGlobal("window", {
    get localStorage(): Storage {
      throw new Error("SecurityError: storage is blocked");
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  });
}

/** A fresh copy of the module: its cache is per page load. */
async function load(): Promise<RailMode> {
  vi.resetModules();
  return import("./rail-mode");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("rail mode: the stored choice", () => {
  it("a browser with no stored choice gets Simple view", async () => {
    fakeWindow();
    expect((await load()).getShowAllTools()).toBe(false);
  });

  it.each([
    ["1", true],
    ["0", false],
  ] as const)("reads a stored %s", async (seed, expected) => {
    fakeWindow(seed);
    expect((await load()).getShowAllTools()).toBe(expected);
  });

  it("saves a change and tells its listeners", async () => {
    const win = fakeWindow();
    const mode = await load();
    const heard = vi.fn();
    mode.subscribeShowAllTools(heard);
    mode.setShowAllTools(true);
    expect(mode.getShowAllTools()).toBe(true);
    expect(win.values.get(ADVANCED_KEY)).toBe("1");
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("with no window at all (a server render) it is Simple view and a change still holds", async () => {
    const mode = await load();
    expect(mode.getShowAllTools()).toBe(false);
    mode.setShowAllTools(true);
    expect(mode.getShowAllTools()).toBe(true);
  });
});

describe("rail mode: blocked storage", () => {
  it("starts in Simple view and does not throw", async () => {
    blockedWindow();
    expect((await load()).getShowAllTools()).toBe(false);
  });

  it("a change lasts for this page and still reaches the listeners", async () => {
    blockedWindow();
    const mode = await load();
    const heard = vi.fn();
    mode.subscribeShowAllTools(heard);
    expect(() => mode.setShowAllTools(true)).not.toThrow();
    expect(mode.getShowAllTools()).toBe(true);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("storage that throws on write keeps the choice for this page", async () => {
    vi.stubGlobal("window", {
      localStorage: { getItem: () => null, setItem: () => { throw new Error("QuotaExceededError"); } },
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    const mode = await load();
    expect(() => mode.setShowAllTools(true)).not.toThrow();
    expect(mode.getShowAllTools()).toBe(true);
  });
});

describe("rail mode: two open tabs", () => {
  it("follows a change made in another tab", async () => {
    const win = fakeWindow("0");
    const mode = await load();
    const heard = vi.fn();
    mode.subscribeShowAllTools(heard);
    expect(mode.getShowAllTools()).toBe(false);
    // The other tab writes, then the browser tells this one.
    win.values.set(ADVANCED_KEY, "1");
    win.storageListeners.forEach((l) => l({ key: ADVANCED_KEY }));
    expect(mode.getShowAllTools()).toBe(true);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("ignores another key, and a change that leaves the choice as it was", async () => {
    const win = fakeWindow("1");
    const mode = await load();
    const heard = vi.fn();
    mode.subscribeShowAllTools(heard);
    expect(mode.getShowAllTools()).toBe(true);
    win.values.set(ADVANCED_KEY, "0");
    win.storageListeners.forEach((l) => l({ key: "some-other-key" }));
    expect(mode.getShowAllTools()).toBe(true);
    win.values.set(ADVANCED_KEY, "1");
    win.storageListeners.forEach((l) => l({ key: ADVANCED_KEY }));
    expect(heard).not.toHaveBeenCalled();
  });

  it("storage cleared in another tab (a null key) goes back to Simple view", async () => {
    const win = fakeWindow("1");
    const mode = await load();
    mode.subscribeShowAllTools(() => {});
    expect(mode.getShowAllTools()).toBe(true);
    win.values.clear();
    win.storageListeners.forEach((l) => l({ key: null }));
    expect(mode.getShowAllTools()).toBe(false);
  });

  it("listens to the window once, and stops when the last screen leaves", async () => {
    const win = fakeWindow();
    const mode = await load();
    const offA = mode.subscribeShowAllTools(() => {});
    const offB = mode.subscribeShowAllTools(() => {});
    expect(win.storageListeners.size).toBe(1);
    offA();
    expect(win.storageListeners.size).toBe(1);
    offB();
    expect(win.storageListeners.size).toBe(0);
  });
});
