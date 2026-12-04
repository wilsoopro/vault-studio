/**
 * web/src/lib/w3h-parity.test.ts — overhaul W3-H web helpers: the Matrix
 * rain switch storage, the memory slash commands, the Automations zone note
 * and the Retention day parser.
 */
import { describe, it, expect } from "vitest";
import { RAIN_STORAGE_KEY, persistRainEnabled, readRainEnabled, type RainStorage } from "./matrix";
import { isMemorySlash, memorySlashDone, parseMemorySlash } from "./memory-slash";
import { zoneNote } from "./server-zone";
import { parseDays } from "./retention";

function fakeStorage(init: Record<string, string> = {}): RainStorage & { data: Record<string, string> } {
  const data = { ...init };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; } };
}
const throwing: RainStorage = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };

describe("Matrix rain switch", () => {
  it("defaults on, stores off/on, and survives blocked storage", () => {
    const s = fakeStorage();
    expect(readRainEnabled(s)).toBe(true);
    expect(persistRainEnabled(s, false)).toBe(true);
    expect(s.data[RAIN_STORAGE_KEY]).toBe("off");
    expect(readRainEnabled(s)).toBe(false);
    persistRainEnabled(s, true);
    expect(readRainEnabled(s)).toBe(true);
    expect(readRainEnabled(undefined)).toBe(true);
    expect(readRainEnabled(throwing)).toBe(true);
    expect(persistRainEnabled(throwing, false)).toBe(false);
    expect(persistRainEnabled(undefined, false)).toBe(false);
  });
});

describe("memory slash commands", () => {
  it("maps /remember /correct /pin to a kind and pin flag", () => {
    expect(isMemorySlash("remember")).toBe(true);
    expect(isMemorySlash("model")).toBe(false);
    expect(isMemorySlash("toString")).toBe(false);
    expect(parseMemorySlash("remember", "  use pnpm here ")).toEqual({ kind: "note", pinned: false, text: "use pnpm here" });
    expect(parseMemorySlash("correct", "dates are UTC")).toEqual({ kind: "correction", pinned: false, text: "dates are UTC" });
    expect(parseMemorySlash("pin", "my editor is vim")).toEqual({ kind: "note", pinned: true, text: "my editor is vim" });
    expect(parseMemorySlash("pin", "  ")).toEqual({ error: "Usage: /pin <text to keep>" });
    expect(memorySlashDone("correct")).toBe("Saved correction in Memory.");
  });
});

describe("Automations zone note", () => {
  it("names the server zone and flags a browser mismatch", () => {
    expect(zoneNote(undefined, "UTC")).toBeNull();
    expect(zoneNote("UTC", "UTC")).toEqual({ text: "Cron times use the server's timezone (UTC).", mismatch: false });
    const n = zoneNote("Europe/London", "Asia/Tokyo");
    expect(n?.mismatch).toBe(true);
    expect(n?.text).toContain("Europe/London");
    expect(n?.text).toContain("Asia/Tokyo");
  });
});

describe("Retention day parser", () => {
  it("accepts whole days in range only", () => {
    expect(parseDays("0", 0, 3650)).toBe(0);
    expect(parseDays(" 30 ", 0, 3650)).toBe(30);
    expect(parseDays("0", 1, 365)).toBeNull();
    expect(parseDays("366", 1, 365)).toBeNull();
    expect(parseDays("1.5", 0, 3650)).toBeNull();
    expect(parseDays("-1", 0, 3650)).toBeNull();
    expect(parseDays("", 0, 3650)).toBeNull();
  });
});
