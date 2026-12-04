/**
 * web/src/lib/wave7.test.ts — wave 7: the grouped navigation (DESTINATIONS),
 * the Matrix theme's rain (readability maths, reduced motion) and the quick
 * note's client-side check. All pure, no DOM.
 */
import { describe, it, expect } from "vitest";
import css from "../styles.css?raw";
import { APP_VIEWS, DESTINATIONS, NAV_OVERLAYS, destinationOf, destinationTarget, navShortcut, readDestLast, rememberDestView, shortcutLabel } from "./views";
import { THEMES, isThemeId, themeInfo } from "./theme";
import { contrastRatio, parseHex, relativeLuminance, themeTokensFromCss } from "./contrast";
import { RAIN_GLYPH, RAIN_HEAD, RAIN_MAX_ALPHA, compositeHex, rainColumnCount, rainShouldAnimate } from "./matrix";
import { QUICK_NOTE_MAX, quickNoteProblem } from "./wave7";

describe("destination navigation (Phase B)", () => {
  it("has the eight top-level destinations, in order", () => {
    expect(DESTINATIONS.map((d) => d.label)).toEqual(["Home", "Chat", "Work", "Inbox", "Knowledge", "Activity", "Connections", "Settings"]);
  });

  it("every view is in exactly one destination, and none names an unknown view", () => {
    const grouped = DESTINATIONS.flatMap((d) => d.views);
    expect(new Set(grouped).size).toBe(grouped.length);
    expect([...grouped].sort()).toEqual(APP_VIEWS.map((v) => v.id).sort());
  });

  it("legacy tools stay reachable: every old view maps to a destination", () => {
    for (const v of APP_VIEWS) expect(destinationOf(v.id).views).toContain(v.id);
    expect(destinationOf("pipeline").id).toBe("work");
    expect(destinationOf("brief").id).toBe("inbox");
    expect(destinationOf("calendar").id).toBe("inbox");
    expect(destinationOf("memory").id).toBe("knowledge");
        expect(destinationOf("userscripts").id).toBe("work");
  });

  it("overlays are placed once and the four overlays are all offered", () => {
    expect(DESTINATIONS.flatMap((d) => d.overlays).sort()).toEqual(["automations", "lessons", "usage"]);
    expect(NAV_OVERLAYS.map((o) => o.id)).toEqual(["automations", "lessons", "usage", "settings"]);
  });

  it("legacy keyboard shortcuts are unchanged: the first ten views in APP_VIEWS order keep Alt+1..9, Alt+0", () => {
    expect(navShortcut("home")).toBe("Alt+1");
    expect(navShortcut("chat")).toBe("Alt+2");
    expect(navShortcut("command-centre")).toBe("Alt+3");
    expect(navShortcut("builds")).toBe("Alt+4");
    expect(navShortcut("panels")).toBe("Alt+5");
    expect(navShortcut("insights")).toBe("Alt+0");
    expect(navShortcut("pipeline")).toBeNull();
    expect(navShortcut("inbox")).toBeNull();
    expect(navShortcut("settings")).toBeNull();
  });

  it("shortcut labels use the Option glyph only on Apple platforms", () => {
    expect(shortcutLabel("Alt+3", "MacIntel")).toBe("⌥3");
    expect(shortcutLabel("Alt+3", "Win32")).toBe("Alt+3");
    expect(shortcutLabel("Alt+0", "Linux x86_64")).toBe("Alt+0");
  });

  it("follows the agreed placement: runtime and automations under Work, files and artifacts under Knowledge", () => {
    expect(destinationOf("health").id).toBe("work");
    expect(destinationOf("services").id).toBe("work");
    expect(destinationOf("files").id).toBe("knowledge");
    expect(destinationOf("artifacts").id).toBe("knowledge");
    expect(DESTINATIONS.find((d) => d.id === "work")!.overlays).toEqual(["automations"]);
    expect(DESTINATIONS.find((d) => d.id === "activity")!.overlays).toEqual(["usage"]);
    expect(DESTINATIONS.find((d) => d.id === "knowledge")!.overlays).toEqual(["lessons"]);
  });

  it("a destination lands on its remembered nested view, else its first; hidden views are skipped", () => {
    const work = DESTINATIONS.find((d) => d.id === "work")!;
    expect(destinationTarget(work, undefined)).toBe("command-centre");
    expect(destinationTarget(work, { work: "builds" })).toBe("builds");
    expect(destinationTarget(work, { work: "bogus" })).toBe("command-centre");
    expect(destinationTarget(work, { work: "panels" }, ["panels"])).toBe("command-centre");
    const inbox = DESTINATIONS.find((d) => d.id === "inbox")!;
    expect(destinationTarget(inbox, undefined)).toBe("inbox");
  });

  it("remembering a nested view is per destination and tolerates blocked storage", () => {
    const data: Record<string, string> = {};
    const st = { getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v) };
    rememberDestView(st, "builds");
    rememberDestView(st, "calendar");
    expect(readDestLast(st)).toEqual({ work: "builds", inbox: "calendar" });
    expect(() => rememberDestView({ getItem: () => { throw new Error("x"); }, setItem: () => { throw new Error("x"); } }, "home")).not.toThrow();
    expect(readDestLast({ getItem: () => "not json" })).toEqual({});
  });
});

describe("Matrix theme", () => {
  const tokens = themeTokensFromCss(css)["matrix"] ?? {};

  it("is a registered dark theme", () => {
    expect(isThemeId("matrix")).toBe(true);
    expect(themeInfo("matrix").scheme).toBe("dark");
    expect(THEMES.map((t) => t.id)).toContain("matrix");
  });

  it("windows and panels are black or near-black; body text is neutral grey, not green", () => {
    for (const k of ["--bg", "--bg-elevated", "--bg-inset"]) {
      expect(relativeLuminance(parseHex(tokens[k]!)!), k).toBeLessThan(0.02);
    }
    const [r, g, b] = parseHex(tokens["--text"]!)!;
    // Neutral: green is not the dominant channel by more than a few steps.
    expect(g - Math.max(r, b)).toBeLessThanOrEqual(8);
    expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThanOrEqual(12);
  });

  it("the accent is green and kept for buttons, links and highlights", () => {
    const [r, g, b] = parseHex(tokens["--accent"]!)!;
    expect(g).toBeGreaterThan(r + 60);
    expect(g).toBeGreaterThan(b + 60);
  });

  it("text over the brightest rain pixel still clears AAA (7:1); dim text clears AA", () => {
    // The rain is drawn at most RAIN_MAX_ALPHA over --bg, so the brightest
    // pixel any text can sit on is the head glyph composited at that alpha.
    const worst = compositeHex(RAIN_HEAD, tokens["--bg"]!, RAIN_MAX_ALPHA);
    expect(contrastRatio(tokens["--text"]!, worst)).toBeGreaterThanOrEqual(7);
    expect(contrastRatio(tokens["--text-dim"]!, worst)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(tokens["--text"]!, compositeHex(RAIN_GLYPH, tokens["--bg"]!, RAIN_MAX_ALPHA))).toBeGreaterThanOrEqual(7);
    expect(RAIN_MAX_ALPHA).toBeLessThanOrEqual(0.5);
  });

  it("compositeHex blends straight alpha", () => {
    expect(compositeHex("#ffffff", "#000000", 0)).toBe("#000000");
    expect(compositeHex("#ffffff", "#000000", 1)).toBe("#ffffff");
    expect(compositeHex("#ffffff", "#000000", 0.5)).toBe("#808080");
  });

  it("the rain animates only without prefers-reduced-motion and while the page is visible", () => {
    expect(rainShouldAnimate({ reducedMotion: false, hidden: false })).toBe(true);
    expect(rainShouldAnimate({ reducedMotion: true, hidden: false })).toBe(false);
    expect(rainShouldAnimate({ reducedMotion: false, hidden: true })).toBe(false);
  });

  it("column count follows the width and is bounded", () => {
    expect(rainColumnCount(0, 16)).toBe(0);
    expect(rainColumnCount(1600, 16)).toBe(100);
    expect(rainColumnCount(100_000, 16)).toBeLessThanOrEqual(400);
  });
});

describe("quick note (client check)", () => {
  it("refuses empty and over-long text with a plain message", () => {
    expect(quickNoteProblem("")).toMatch(/type/i);
    expect(quickNoteProblem("   ")).toMatch(/type/i);
    expect(quickNoteProblem("x".repeat(QUICK_NOTE_MAX + 1))).toMatch(/2000/);
    expect(quickNoteProblem("ok")).toBeNull();
    expect(QUICK_NOTE_MAX).toBe(2000);
  });
});
