/**
 * web/src/lib/composer-keys.test.ts — the chat window keys (styles.css, "chat
 * window keys") stay readable on every theme.
 *
 * The composer's keys keep their faces on each theme's own surface tokens and
 * mix only Send's gradient and the lips. This reads the REAL stylesheet, works
 * out each `--vs-key-*` colour per theme exactly as CSS color-mix(in srgb, …)
 * does (a per-channel blend of the encoded values), and holds every label on
 * every face it can sit on to WCAG AA (4.5:1), at rest and on hover.
 */
import { describe, expect, it } from "vitest";
import css from "../styles.css?raw";
import { contrastRatio, parseHex, themeTokensFromCss } from "./contrast";
import { THEMES } from "./theme";

type Rgb = [number, number, number];

const toHex = ([r, g, b]: Rgb): string => `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;

/** The declarations of every top-level rule whose selector is exactly `selector`, joined. */
function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [...css.matchAll(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`, "g"))].map((m) => m[1] ?? "").join("\n");
}

/** `--vs-key-*` custom properties of the composer's key rule. */
function keyTokens(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of ruleBody(".vs-composer").matchAll(/(--vs-key-[a-z-]+)\s*:\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
  return out;
}

/** Resolve `var(--x)` or `#hex` against one theme's tokens and the key tokens. */
function resolve(value: string, theme: Record<string, string>, keys: Record<string, string>): Rgb {
  const v = value.trim();
  const ref = v.match(/^var\((--[a-z0-9-]+)\)$/);
  if (ref) {
    const name = ref[1]!;
    if (keys[name]) return resolve(keys[name]!, theme, keys);
    const hex = theme[name];
    if (!hex) throw new Error(`no ${name} in this theme`);
    return resolve(hex, theme, keys);
  }
  const mix = v.match(/^color-mix\(in srgb,\s*(.+?)\s+(\d+(?:\.\d+)?)%,\s*(.+)\)$/);
  if (mix) {
    const a = resolve(mix[1]!, theme, keys);
    const p = Number(mix[2]) / 100;
    const b = resolve(mix[3]!, theme, keys);
    return [0, 1, 2].map((i) => a[i]! * p + b[i]! * (1 - p)) as Rgb;
  }
  const rgb = parseHex(v);
  if (!rgb) throw new Error(`cannot read colour "${v}"`);
  return rgb;
}

describe("chat window keys (styles.css)", () => {
  const tokens = themeTokensFromCss(css);
  const keys = keyTokens();

  it("defines the key colours the composer uses", () => {
    for (const name of ["--vs-key-lip", "--vs-key-send-top", "--vs-key-send-hover-top", "--vs-key-send-lip", "--vs-key-stop-lip"]) {
      expect(keys[name], name).toMatch(/^color-mix\(in srgb, /);
    }
    const scope = ":is(.vs-composer-actions, .vs-composer-locked)";
    // Send's face runs from its lit top to the theme's own accent.
    expect(ruleBody(`${scope} .vs-btn`)).toContain("linear-gradient(180deg, var(--vs-key-send-top) 0%, var(--accent) 100%)");
    // The plain keys and Stop stand on the theme's raised surface, not a mixed one.
    expect(ruleBody(`${scope} .vs-btn-ghost`)).toContain("background: var(--bg-elevated);");
    expect(ruleBody(`${scope} .vs-btn-danger`)).toContain("background: var(--bg-elevated);");
    // The Enter cap states its own colours: body text on the raised surface.
    const hint = ruleBody(".vs-key-hint");
    expect(hint).toContain("background: var(--bg-elevated);");
    expect(hint).toContain("color: var(--text);");
  });

  for (const theme of THEMES) {
    describe(theme.label, () => {
      const t = tokens[theme.id] ?? {};
      const hex = (value: string) => toHex(resolve(value, t, keys));
      const ratio = (fg: string, bg: string) => contrastRatio(hex(fg), hex(bg));

      it("Send's label is readable across its gradient, at rest and on hover", () => {
        for (const stop of ["var(--vs-key-send-top)", "var(--accent)"]) {
          expect(ratio("var(--accent-contrast)", stop), `Send on ${stop}`).toBeGreaterThanOrEqual(4.5);
        }
        for (const stop of ["var(--vs-key-send-hover-top)", "var(--accent-hover)"]) {
          expect(ratio("var(--accent-contrast)", stop), `Send on hover ${stop}`).toBeGreaterThanOrEqual(4.5);
        }
      });

      it("attach, optimise, retry and Stop are readable on their keys", () => {
        expect(ratio("var(--accent)", "var(--bg-elevated)"), "plain key").toBeGreaterThanOrEqual(4.5);
        expect(ratio("var(--danger)", "var(--bg-elevated)"), "Stop").toBeGreaterThanOrEqual(4.5);
        expect(ratio("var(--danger)", "var(--danger-bg)"), "Stop on hover").toBeGreaterThanOrEqual(4.5);
      });

      it("the chips' text is readable closed and held open", () => {
        const open = "color-mix(in srgb, var(--accent) 14%, var(--bg-elevated))";
        for (const face of ["var(--bg-elevated)", open]) {
          expect(ratio("var(--text)", face), `chip text on ${face}`).toBeGreaterThanOrEqual(4.5);
          expect(ratio("var(--text-dim)", face), `chip provider on ${face}`).toBeGreaterThanOrEqual(4.5);
        }
      });

      it("Send's lip is darker than its face, so the key reads as raised", () => {
        expect(ratio("var(--vs-key-send-lip)", "var(--accent)"), "lip against face").toBeGreaterThan(1.5);
      });
    });
  }
});
