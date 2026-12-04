/**
 * web/src/lib/theme.test.ts — theme registry, persistence and palette contrast.
 *
 * The contrast block reads the REAL stylesheet (?raw) so a palette edit that
 * makes body text unreadable fails here, not in a screenshot review.
 */
import { describe, expect, it } from "vitest";
import css from "../styles.css?raw";
import { contrastRatio, parseHex, themeTokensFromCss } from "./contrast";
import {
  THEMES,
  THEME_STORAGE_KEY,
  applyTheme,
  isThemeId,
  nextTheme,
  persistTheme,
  readStoredTheme,
  resolveInitialTheme,
  type ThemeStorage,
} from "./theme";

function memoryStorage(initial: Record<string, string> = {}): ThemeStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (k) => (k in data ? data[k]! : null),
    setItem: (k, v) => {
      data[k] = v;
    },
  };
}

const throwingStorage: ThemeStorage = {
  getItem: () => {
    throw new Error("SecurityError: storage disabled");
  },
  setItem: () => {
    throw new Error("QuotaExceededError");
  },
};

describe("theme registry", () => {
  it("keeps Dark and Light and adds at least four more, with unique ids", () => {
    const ids = THEMES.map((t) => t.id);
    expect(ids).toContain("dark");
    expect(ids).toContain("light");
    expect(ids.length).toBeGreaterThanOrEqual(6);
    expect(new Set(ids).size).toBe(ids.length);
    for (const want of ["solarized-light", "nord", "high-contrast"]) expect(ids).toContain(want);
  });

  it("isThemeId accepts known ids only", () => {
    expect(isThemeId("nord")).toBe(true);
    expect(isThemeId("NORD")).toBe(false);
    expect(isThemeId("neon")).toBe(false);
    expect(isThemeId(undefined)).toBe(false);
    expect(isThemeId(3)).toBe(false);
  });

  it("nextTheme visits every theme once and wraps to the first", () => {
    const seen: string[] = [];
    let t = THEMES[0].id as (typeof THEMES)[number]["id"];
    for (let i = 0; i < THEMES.length; i++) {
      seen.push(t);
      t = nextTheme(t);
    }
    expect(seen).toEqual(THEMES.map((x) => x.id));
    expect(t).toBe(THEMES[0].id);
  });

  it("applyTheme sets data-theme on the target", () => {
    const attrs: Record<string, string> = {};
    applyTheme({ setAttribute: (n, v) => (attrs[n] = v) }, "sepia");
    expect(attrs["data-theme"]).toBe("sepia");
  });
});

describe("theme persistence", () => {
  it("a stored valid choice wins over the OS preference", () => {
    const s = memoryStorage({ [THEME_STORAGE_KEY]: "nord" });
    expect(resolveInitialTheme(s, false)).toBe("nord");
    expect(resolveInitialTheme(s, true)).toBe("nord");
  });

  it("first run follows prefers-color-scheme, defaulting to dark", () => {
    expect(resolveInitialTheme(memoryStorage(), false)).toBe("light");
    expect(resolveInitialTheme(memoryStorage(), true)).toBe("dark");
    expect(resolveInitialTheme(memoryStorage(), undefined)).toBe("dark");
    expect(resolveInitialTheme(undefined, false)).toBe("light");
  });

  it("an unknown stored value is ignored (falls back to the OS preference)", () => {
    const s = memoryStorage({ [THEME_STORAGE_KEY]: "removed-theme" });
    expect(readStoredTheme(s)).toBeUndefined();
    expect(resolveInitialTheme(s, false)).toBe("light");
  });

  it("persistTheme round-trips through storage", () => {
    const s = memoryStorage();
    expect(persistTheme(s, "high-contrast")).toBe(true);
    expect(s.data[THEME_STORAGE_KEY]).toBe("high-contrast");
    expect(resolveInitialTheme(s, false)).toBe("high-contrast");
  });

  it("blocked storage never throws: read is 'no choice', write reports false", () => {
    expect(readStoredTheme(throwingStorage)).toBeUndefined();
    expect(resolveInitialTheme(throwingStorage, true)).toBe("dark");
    expect(persistTheme(throwingStorage, "nord")).toBe(false);
    expect(persistTheme(undefined, "nord")).toBe(false);
  });
});

describe("theme palettes (styles.css)", () => {
  const tokens = themeTokensFromCss(css);
  const REQUIRED = [
    "--bg",
    "--bg-elevated",
    "--bg-inset",
    "--border",
    "--text",
    "--text-dim",
    "--text-faint",
    "--accent",
    "--accent-hover",
    "--accent-contrast",
    "--danger",
    "--danger-bg",
    "--warn",
    "--warn-contrast",
    "--ok",
  ];

  for (const theme of THEMES) {
    describe(theme.label, () => {
      const t = tokens[theme.id] ?? {};
      const hc = theme.id === "high-contrast";
      // AA normal text is 4.5:1; the High Contrast theme is held to AAA (7:1)
      // for body text and AA for every secondary tone.
      const body = hc ? 7 : 4.5;
      // --text-faint carries small text (folder labels, "No sessions yet.").
      // Every light palette and High Contrast hold it to AA (4.5:1) on the
      // page AND the elevated surface (sidebar). The three original-style dark
      // palettes are held to 3:1 for now: Dark's value predates this branch.
      const faintMin = hc || theme.scheme === "light" ? 4.5 : 3;

      it("defines every required token as plain hex and the right color-scheme", () => {
        for (const k of REQUIRED) {
          expect(t[k], `${theme.id} ${k}`).toBeDefined();
          expect(parseHex(t[k] ?? ""), `${theme.id} ${k}=${t[k]}`).toBeDefined();
        }
        expect(t["color-scheme"]).toBe(theme.scheme);
      });

      it("body text meets contrast on every surface", () => {
        for (const surface of ["--bg", "--bg-elevated", "--bg-inset"]) {
          expect(contrastRatio(t["--text"]!, t[surface]!), `text on ${surface}`).toBeGreaterThanOrEqual(body);
          expect(contrastRatio(t["--text-dim"]!, t[surface]!), `text-dim on ${surface}`).toBeGreaterThanOrEqual(4.5);
        }
        expect(contrastRatio(t["--text-faint"]!, t["--bg"]!), "text-faint on bg").toBeGreaterThanOrEqual(faintMin);
        expect(contrastRatio(t["--text-faint"]!, t["--bg-elevated"]!), "text-faint on bg-elevated").toBeGreaterThanOrEqual(faintMin);
      });

      it("links, buttons and status colours stay readable", () => {
        expect(contrastRatio(t["--accent"]!, t["--bg"]!), "link on bg").toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(t["--accent-contrast"]!, t["--accent"]!), "button label").toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(t["--danger"]!, t["--bg"]!), "danger on bg").toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(t["--danger"]!, t["--danger-bg"]!), "danger on danger-bg").toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(t["--warn"]!, t["--bg"]!), "warn on bg").toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(t["--warn-contrast"]!, t["--warn"]!), "text on warn").toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(t["--ok"]!, t["--bg"]!), "ok on bg").toBeGreaterThanOrEqual(4.5);
      });

      it("body text is neutral, not accent-coloured (low chroma)", () => {
        // The readability rule: prose is near-grey; colour lives on buttons,
        // links and highlights only. Chroma = (max - min) channel spread.
        const rgb = parseHex(t["--text"]!)!;
        expect((Math.max(...rgb) - Math.min(...rgb)) / 255).toBeLessThanOrEqual(0.25);
      });
    });
  }
});
