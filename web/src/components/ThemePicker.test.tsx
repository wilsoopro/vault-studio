/**
 * web/src/components/ThemePicker.test.tsx — the Settings theme picker renders
 * one labelled radio per theme, marks the current one, and previews each in
 * its own palette. Rendered with react-dom/server so it runs in node (no DOM).
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { THEMES } from "../lib/theme";
import { ThemePicker } from "./ThemePicker";

describe("ThemePicker", () => {
  const html = renderToStaticMarkup(<ThemePicker value="nord" onChange={() => {}} />);

  it("is a labelled radio group with one radio per theme", () => {
    expect(html).toMatch(/<fieldset[^>]*data-testid="theme-picker"/);
    expect(html).toContain("<legend");
    expect(html.match(/type="radio"/g)?.length).toBe(THEMES.length);
    for (const t of THEMES) {
      expect(html).toContain(`data-testid="theme-option-${t.id}"`);
      expect(html).toContain(`value="${t.id}"`);
      expect(html).toContain(t.label);
    }
  });

  it("checks only the current theme", () => {
    expect(html.match(/checked=""/g)?.length).toBe(1);
    expect(html).toMatch(/value="nord"[^>]*checked=""|checked=""[^>]*value="nord"/);
  });

  it("previews each option in its own palette via a scoped data-theme", () => {
    for (const t of THEMES) expect(html).toContain(`data-theme="${t.id}"`);
  });
});
