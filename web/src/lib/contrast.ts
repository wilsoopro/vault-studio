/**
 * web/src/lib/contrast.ts — WCAG 2.x contrast maths for theme tokens.
 *
 * Used by the theme unit test to prove every palette keeps body text readable
 * (AA: 4.5:1 for normal text). Accepts #rgb / #rrggbb only: theme tokens are
 * plain hex on purpose so they can be checked statically.
 */

export function parseHex(hex: string): [number, number, number] | undefined {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return undefined;
  let h = m[1]!;
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** WCAG relative luminance of an sRGB colour. */
export function relativeLuminance([r, g, b]: [number, number, number]): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** Contrast ratio (1..21) between two hex colours; NaN if either is not hex. */
export function contrastRatio(a: string, b: string): number {
  const ca = parseHex(a);
  const cb = parseHex(b);
  if (!ca || !cb) return Number.NaN;
  const la = relativeLuminance(ca);
  const lb = relativeLuminance(cb);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Pull `--name: value;` (and `color-scheme`) declarations out of every
 * `[data-theme="<id>"]` rule in a stylesheet. Returns { themeId: { token:
 * value } }. A rule whose
 * selector list names several themes contributes to each of them.
 */
export function themeTokensFromCss(css: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = ruleRe.exec(noComments))) {
    // Drop any at-rule statement (e.g. `@import "tailwindcss";`) that the
    // rule regex swept up in front of the first selector.
    const selector = m[1]!.split(";").pop()!;
    const ids = [...selector.matchAll(/\[data-theme="([a-z-]+)"\]/g)].map((x) => x[1]!);
    // Only plain theme rules (`[data-theme="x"]`, optionally with :root);
    // descendant rules like `[data-theme="x"] .foo` are component overrides.
    const plain = selector.split(",").every((s) => /^\s*(:root|\[data-theme="[a-z-]+"\])\s*$/.test(s));
    if (ids.length === 0 || !plain) continue;
    for (const decl of m[2]!.split(";")) {
      // Custom properties plus `color-scheme` (checked against the registry).
      const d = /^\s*(--[a-z0-9-]+|color-scheme)\s*:\s*(.+?)\s*$/i.exec(decl);
      if (!d) continue;
      for (const id of ids) (out[id] ??= {})[d[1]!] = d[2]!;
    }
  }
  return out;
}
