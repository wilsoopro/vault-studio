/**
 * web/src/lib/jarvis.ts — Edition 3 (B): the browser side of JARVIS that is
 * not React: per-browser preferences, the Ctrl+Alt+J predicate, the window
 * events another package uses to open the HUD, and Web Speech detection.
 *
 * Preferences live in this browser (localStorage), like the Matrix rain
 * switch: the floating orb, the hotkey and voice can each be switched off
 * in Settings > JARVIS. A change is broadcast as `vs:jarvis-prefs` so the
 * orb host picks it up without a reload.
 */

export const JARVIS_PREFS_KEY = "vault-studio.jarvis";
/** `window.dispatchEvent(new CustomEvent(JARVIS_OPEN_EVENT))` opens the HUD overlay from anywhere (package C's dock). */
export const JARVIS_OPEN_EVENT = "vs:jarvis-open";
export const JARVIS_PREFS_EVENT = "vs:jarvis-prefs";

export interface JarvisPrefs {
  orb: boolean;
  hotkey: boolean;
  voice: boolean;
}
export const DEFAULT_JARVIS_PREFS: JarvisPrefs = { orb: true, hotkey: true, voice: true };

/** The subset of Web Storage used here (tests pass a fake). Access may throw. */
export interface PrefsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const browserStorage = (): PrefsStorage | undefined => {
  try {
    return typeof window !== "undefined" ? window.localStorage : undefined;
  } catch {
    return undefined;
  }
};

export function readJarvisPrefs(storage: PrefsStorage | undefined = browserStorage()): JarvisPrefs {
  try {
    const raw = storage?.getItem(JARVIS_PREFS_KEY);
    if (!raw) return { ...DEFAULT_JARVIS_PREFS };
    const j = JSON.parse(raw) as Partial<Record<keyof JarvisPrefs, unknown>>;
    return {
      orb: j.orb !== false,
      hotkey: j.hotkey !== false,
      voice: j.voice !== false,
    };
  } catch {
    return { ...DEFAULT_JARVIS_PREFS };
  }
}

/**
 * Whether a JARVIS launcher shows in this browser: the floating orb and the
 * quick-launch dock's Start JARVIS button read the SAME switch (Settings >
 * JARVIS > floating orb). JARVIS has no server-side on/off.
 */
export function jarvisLauncherShown(storage: PrefsStorage | undefined = browserStorage()): boolean {
  return readJarvisPrefs(storage).orb;
}

/** Persist and broadcast; false when storage is unavailable (never throws). */
export function writeJarvisPrefs(prefs: JarvisPrefs, storage: PrefsStorage | undefined = browserStorage()): boolean {
  let ok = false;
  try {
    storage?.setItem(JARVIS_PREFS_KEY, JSON.stringify(prefs));
    ok = storage !== undefined;
  } catch {
    ok = false;
  }
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(JARVIS_PREFS_EVENT));
  return ok;
}

/** Ctrl+Alt+J (the desktop agent's own hotkey), on the physical key so layouts and macOS Option do not matter. */
export function isJarvisHotkey(e: Pick<KeyboardEvent, "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "code">): boolean {
  return e.ctrlKey && e.altKey && !e.shiftKey && !e.metaKey && e.code === "KeyJ";
}

/** Minimal Web Speech recognition shape (not in lib.dom for every TS target). */
export interface SpeechRec {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start(): void;
  stop(): void;
}
export type SpeechRecCtor = new () => SpeechRec;

/** The browser's speech recognition constructor, or null (Firefox has none). */
export function speechRecognition(w: unknown = typeof window !== "undefined" ? window : undefined): SpeechRecCtor | null {
  const g = w as { SpeechRecognition?: SpeechRecCtor; webkitSpeechRecognition?: SpeechRecCtor } | undefined;
  return g?.SpeechRecognition ?? g?.webkitSpeechRecognition ?? null;
}

export const VOICE_MISSING = "Voice needs Chrome, Edge or Safari: this browser has no speech recognition. Typing works everywhere.";

/**
 * Drop the wake word ("studio, open files" -> "open files"); null when the utterance does not start with it.
 * "studio" is the advertised word; the two older words are still accepted so a habit keeps working.
 */
export function stripWakeWord(text: string): string | null {
  const t = text.trim().toLowerCase();
  if (!/^(studio|javas|jarvis)\b/.test(t)) return null;
  return t.replace(/^(studio|javas|jarvis)[,\s]*/, "").trim();
}

/** Only http(s) links are opened by the browser (the server already refuses others; this is belt and braces). */
export function safeOpenUrl(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export const DESKTOP_ONLINE_TEXT = "Desktop agent online (Windows)";
export const DESKTOP_OFFLINE_TEXT = "Desktop agent offline — launch/PowerShell intents need your Windows laptop";

/** True when an intent runs on the Windows desktop agent (mirrors server/jarvis.ts runsInStudio). */
const DESKTOP_BUILTINS = new Set(["vpn_status", "start_shift", "start_workplace", "restart_crew", "add_task", "list_tasks", "complete_task", "clear_tasks"]);
export function desktopOnlyIntent(i: { type: string; builtin?: string }): boolean {
  return i.type === "launch" || i.type === "powershell" || (i.type === "builtin" && DESKTOP_BUILTINS.has(i.builtin ?? ""));
}
