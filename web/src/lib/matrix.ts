/**
 * web/src/lib/matrix.ts — the Matrix theme's rain (wave 7, #30): constants
 * and pure helpers, unit-tested in node (wave7.test.ts).
 *
 * Readability rule (the owner found an earlier Matrix theme's bright green text
 * hard to read): the rain is BACKGROUND ONLY. It is drawn on one canvas
 * behind the whole app, dim, and never above RAIN_MAX_ALPHA, while windows
 * and panels stay opaque near-black and body text stays neutral grey. Green
 * is the accent (buttons, links, highlights). The unit test composites the
 * brightest rain pixel over --bg and requires --text to keep 7:1 on it, so
 * even text that sits straight on the background stays AAA.
 */
import { parseHex } from "./contrast";

/** The trail glyph colour (dim green). */
export const RAIN_GLYPH = "#1f7a3a";
/** The leading glyph of each drop (the brightest the rain ever gets). */
export const RAIN_HEAD = "#4fd26b";
/** The canvas is never more opaque than this over the page background. */
export const RAIN_MAX_ALPHA = 0.32;
/** Glyph size in CSS pixels; also the column width. */
export const RAIN_FONT_PX = 16;
/** Frames per second while animating (low: it is ambience, not a show). */
export const RAIN_FPS = 18;
/** Upper bound on columns, whatever the screen width. */
const MAX_COLUMNS = 400;
/** Katakana and digits, like the film. */
export const RAIN_CHARS = "ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ0123456789";

/** Straight-alpha blend of `fg` over `bg` (both #rrggbb), as #rrggbb. */
export function compositeHex(fg: string, bg: string, alpha: number): string {
  const f = parseHex(fg);
  const b = parseHex(bg);
  if (!f || !b) throw new Error(`not a hex colour: ${fg} / ${bg}`);
  const a = Math.min(1, Math.max(0, alpha));
  return `#${f.map((c, i) => Math.round(c * a + b[i]! * (1 - a)).toString(16).padStart(2, "0")).join("")}`;
}

/** Animate only with motion allowed and the page visible; otherwise draw one still frame. */
export function rainShouldAnimate(env: { reducedMotion: boolean; hidden: boolean }): boolean {
  return !env.reducedMotion && !env.hidden;
}

/** How many glyph columns fit `width` CSS pixels (bounded). */
export function rainColumnCount(width: number, fontPx: number): number {
  if (!(width > 0) || !(fontPx > 0)) return 0;
  return Math.min(MAX_COLUMNS, Math.floor(width / fontPx));
}

/**
 * Overhaul W3-H: the Matrix theme's "Background animation" switch, stored per
 * browser next to the theme (localStorage). ON by default; only "off" is
 * stored as a choice. Off unmounts the rain canvas entirely (the theme's
 * colours stay). Reduced motion and a hidden tab still stop it when on.
 */
export const RAIN_STORAGE_KEY = "vault-studio.matrix-rain";

/** The subset of Web Storage used here (tests pass a fake). Access may throw. */
export interface RainStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function readRainEnabled(storage: RainStorage | undefined): boolean {
  if (!storage) return true;
  try {
    return storage.getItem(RAIN_STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
}

/** Persist the switch; false when storage is unavailable (never throws). */
export function persistRainEnabled(storage: RainStorage | undefined, on: boolean): boolean {
  if (!storage) return false;
  try {
    storage.setItem(RAIN_STORAGE_KEY, on ? "on" : "off");
    return true;
  } catch {
    return false;
  }
}
