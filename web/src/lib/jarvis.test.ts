/**
 * web/src/lib/jarvis.test.ts — Edition 3 (B): the browser-side JARVIS helpers
 * (per-browser prefs, the Ctrl+Alt+J predicate, wake word, Web Speech
 * detection, link filter).
 */
import { describe, it, expect } from "vitest";
import {
  DEFAULT_JARVIS_PREFS,
  JARVIS_PREFS_KEY,
  isJarvisHotkey,
  jarvisHotkeyActive,
  jarvisLauncherShown,
  readJarvisPrefs,
  safeOpenUrl,
  speechRecognition,
  stripWakeWord,
  writeJarvisPrefs,
  type PrefsStorage,
} from "./jarvis";

function memStorage(init: Record<string, string> = {}): PrefsStorage & { data: Record<string, string> } {
  const data = { ...init };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => void (data[k] = v) };
}

describe("JARVIS prefs", () => {
  it("Voice commands is off for a new user; only a stored on turns it on; junk falls back", () => {
    expect(DEFAULT_JARVIS_PREFS).toEqual({ orb: false, hotkey: true, voice: true });
    expect(readJarvisPrefs(undefined)).toEqual(DEFAULT_JARVIS_PREFS);
    expect(readJarvisPrefs(memStorage())).toEqual(DEFAULT_JARVIS_PREFS);
    expect(readJarvisPrefs(memStorage({ [JARVIS_PREFS_KEY]: '{"orb":false}' }))).toEqual({ orb: false, hotkey: true, voice: true });
    // A browser that stored "on" before keeps it.
    expect(readJarvisPrefs(memStorage({ [JARVIS_PREFS_KEY]: '{"orb":true,"hotkey":true,"voice":true}' }))).toEqual({ orb: true, hotkey: true, voice: true });
    // A stored record with no choice for the main switch is not an "on".
    expect(readJarvisPrefs(memStorage({ [JARVIS_PREFS_KEY]: '{"hotkey":false}' }))).toEqual({ orb: false, hotkey: false, voice: true });
    expect(jarvisLauncherShown(memStorage())).toBe(false);
    expect(jarvisLauncherShown(memStorage({ [JARVIS_PREFS_KEY]: '{"orb":true}' }))).toBe(true);
    expect(readJarvisPrefs(memStorage({ [JARVIS_PREFS_KEY]: "not json" }))).toEqual(DEFAULT_JARVIS_PREFS);
    const thrower: PrefsStorage = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(readJarvisPrefs(thrower)).toEqual(DEFAULT_JARVIS_PREFS);
    expect(writeJarvisPrefs(DEFAULT_JARVIS_PREFS, thrower)).toBe(false);
  });

  it("round-trips through storage", () => {
    const s = memStorage();
    expect(writeJarvisPrefs({ orb: true, hotkey: false, voice: false }, s)).toBe(true);
    expect(readJarvisPrefs(s)).toEqual({ orb: true, hotkey: false, voice: false });
  });

  it("the hotkey needs Voice commands on and its own switch on", () => {
    expect(jarvisHotkeyActive({ orb: true, hotkey: true, voice: true })).toBe(true);
    expect(jarvisHotkeyActive({ orb: false, hotkey: true, voice: true })).toBe(false);
    expect(jarvisHotkeyActive({ orb: true, hotkey: false, voice: true })).toBe(false);
  });
});

describe("JARVIS keys and voice", () => {
  const k = (over: Partial<KeyboardEvent>) => ({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, code: "", ...over });
  it("Ctrl+Alt+J only", () => {
    expect(isJarvisHotkey(k({ ctrlKey: true, altKey: true, code: "KeyJ" }))).toBe(true);
    expect(isJarvisHotkey(k({ ctrlKey: true, code: "KeyJ" }))).toBe(false);
    expect(isJarvisHotkey(k({ ctrlKey: true, altKey: true, shiftKey: true, code: "KeyJ" }))).toBe(false);
    expect(isJarvisHotkey(k({ ctrlKey: true, altKey: true, code: "KeyK" }))).toBe(false);
  });

  it("wake word, speech detection and the link filter", () => {
    expect(stripWakeWord("Studio, open files")).toBe("open files");
    // the older wake words keep working
    expect(stripWakeWord("Jarvis, open files")).toBe("open files");
    expect(stripWakeWord("javas what time is it")).toBe("what time is it");
    expect(stripWakeWord("open files")).toBeNull();
    expect(speechRecognition({})).toBeNull();
    class Fake {}
    expect(speechRecognition({ webkitSpeechRecognition: Fake })).toBe(Fake);
    expect(safeOpenUrl("https://example.org/a")).toBe("https://example.org/a");
    expect(safeOpenUrl("javascript:alert(1)")).toBeNull();
    expect(safeOpenUrl(undefined)).toBeNull();
  });
});
