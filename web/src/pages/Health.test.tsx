/**
 * web/src/pages/Health.test.tsx — a probe's "why" text on the Health page:
 * the Shell isolation row's technical reason is folded away under the plain
 * line; every other row shows its reason as before.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ProbeWhy } from "./Health";

describe("ProbeWhy", () => {
  it("folds the Shell isolation row's technical reason under a closed Learn more", () => {
    const html = renderToStaticMarkup(<ProbeWhy p={{ kind: "shell", fix: { explanation: "bwrap missing: commands run unconfined." } }} />);
    expect(html).toMatch(/^<details class="vs-health-why" data-testid="health-why-fold">/);
    expect(html).not.toContain("<details open");
    expect(html).toContain("Learn more</summary>");
    expect(html).toContain("bwrap missing: commands run unconfined.");
  });

  it("shows any other row's reason in the open, and nothing when there is none", () => {
    const html = renderToStaticMarkup(<ProbeWhy p={{ kind: "vault", fix: { explanation: "Set vault.root in Settings." } }} />);
    expect(html).toBe('<p class="vs-home-dim vs-health-why">Set vault.root in Settings.</p>');
    expect(renderToStaticMarkup(<ProbeWhy p={{ kind: "shell" }} />)).toBe("");
  });
});
