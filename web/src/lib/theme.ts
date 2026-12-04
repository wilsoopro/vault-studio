/**
 * web/src/lib/theme.ts — the colour-theme registry and its pure helpers.
 *
 * A theme is ONLY a set of CSS custom properties in web/src/styles.css, scoped
 * by `[data-theme="<id>"]`. This module owns which ids exist, their labels,
 * which shiki palette highlights code in each, and how the choice is picked on
 * first run and persisted per browser (localStorage). It touches no DOM unless
 * a caller hands it one, so it is unit-tested in node (theme.test.ts).
 *
 * Resolution order on load: a valid stored choice wins; otherwise the
 * browser's `prefers-color-scheme` picks Dark or Light; with no signal at all
 * we fall back to Dark (the app's historical default).
 */

export interface ThemeInfo {
  id: string;
  label: string;
  /** Light or dark surface: drives `color-scheme` and the first-run default. */
  scheme: "dark" | "light";
  /** The bundled shiki theme whose token colours suit this palette. */
  shiki: string;
  /** One-line description shown in the Settings picker. */
  description: string;
}

export const THEMES = [
  { id: "dark", label: "Dark", scheme: "dark", shiki: "github-dark", description: "Neutral charcoal, blue accents." },
  { id: "light", label: "Light", scheme: "light", shiki: "github-light", description: "White surfaces, blue accents." },
  { id: "solarized-light", label: "Solarized Light", scheme: "light", shiki: "solarized-light", description: "Low-glare cream from the Solarized palette." },
  { id: "nord", label: "Nord", scheme: "dark", shiki: "nord", description: "Muted arctic slate with frost accents." },
  { id: "high-contrast", label: "High Contrast", scheme: "dark", shiki: "github-dark-high-contrast", description: "Black and white, strongest text contrast." },
  { id: "sepia", label: "Sepia", scheme: "light", shiki: "rose-pine-dawn", description: "Warm paper tones for long reading." },
  { id: "ocean", label: "Ocean", scheme: "dark", shiki: "material-theme-ocean", description: "Deep navy with soft sea-blue accents." },
  // Wave 7 (#30): animated rain in the BACKGROUND only (components/MatrixRain);
  // black panels, neutral grey text, green kept for buttons, links and highlights.
  { id: "matrix", label: "Matrix", scheme: "dark", shiki: "github-dark", description: "Black panels over a dim green digital rain; grey text, green accents." },
] as const satisfies readonly ThemeInfo[];

export type ThemeId = (typeof THEMES)[number]["id"];

export const DEFAULT_DARK: ThemeId = "dark";
export const DEFAULT_LIGHT: ThemeId = "light";

/** localStorage key for the per-browser theme choice. */
export const THEME_STORAGE_KEY = "vault-studio.theme";

/** The subset of the Web Storage API we need (so tests can pass a fake). */
export interface ThemeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === "string" && THEMES.some((t) => t.id === value);
}

export function themeInfo(id: ThemeId): ThemeInfo {
  // isThemeId guards every entry point, so the lookup always succeeds; the
  // fallback keeps the return type total without a non-null assertion.
  return THEMES.find((t) => t.id === id) ?? THEMES[0];
}

/**
 * Read the stored choice. Storage access can THROW (Safari private mode,
 * disabled cookies, a sandboxed iframe), and a stale or hand-edited value may
 * name a theme that no longer exists; both read as "no choice".
 */
export function readStoredTheme(storage: ThemeStorage | undefined): ThemeId | undefined {
  if (!storage) return undefined;
  try {
    const v = storage.getItem(THEME_STORAGE_KEY);
    return isThemeId(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Persist the choice; returns false when storage is unavailable (never throws). */
export function persistTheme(storage: ThemeStorage | undefined, id: ThemeId): boolean {
  if (!storage) return false;
  try {
    storage.setItem(THEME_STORAGE_KEY, id);
    return true;
  } catch {
    return false;
  }
}

/**
 * First-load theme: stored choice, else the OS preference, else Dark.
 * `prefersDark` is undefined when the browser exposes no matchMedia.
 */
export function resolveInitialTheme(storage: ThemeStorage | undefined, prefersDark: boolean | undefined): ThemeId {
  const stored = readStoredTheme(storage);
  if (stored) return stored;
  if (prefersDark === false) return DEFAULT_LIGHT;
  return DEFAULT_DARK;
}

/** The theme after `id` in picker order (the topbar button cycles with this). */
export function nextTheme(id: ThemeId): ThemeId {
  const i = THEMES.findIndex((t) => t.id === id);
  return THEMES[(i + 1) % THEMES.length]!.id;
}

/** Apply a theme to the document root (or any element-like target). */
export function applyTheme(root: { setAttribute(name: string, value: string): void }, id: ThemeId): void {
  root.setAttribute("data-theme", id);
}

/** Read the live browser environment; safe outside a browser (returns undefineds). */
export function browserThemeEnv(): { storage: ThemeStorage | undefined; prefersDark: boolean | undefined } {
  if (typeof window === "undefined") return { storage: undefined, prefersDark: undefined };
  let storage: ThemeStorage | undefined;
  try {
    storage = window.localStorage;
  } catch {
    storage = undefined; // access itself can throw when storage is blocked
  }
  const prefersDark = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)").matches : undefined;
  return { storage, prefersDark };
}
