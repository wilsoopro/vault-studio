/**
 * web/src/components/BrainFolders.test.tsx — the Vault Brain page's empty
 * state and the line after "Add a folder". Rendered with react-dom/server so
 * it runs in node (no DOM).
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { BrainAddResultView, BrainEmptyView } from "./BrainFolders";

describe("BrainEmptyView", () => {
  it("offers Add a folder right there, with Open Settings as the second choice", () => {
    const html = renderToStaticMarkup(<BrainEmptyView busy={false} onAdd={() => {}} onOpenSettings={() => {}} />);
    expect(html).toContain('data-testid="brain-empty"');
    expect(html).toMatch(/class="vs-btn" data-testid="brain-add-folder">Add a folder</);
    expect(html).toMatch(/class="vs-btn-ghost vs-btn" data-testid="brain-open-settings">Open Settings</);
    // The old text sent the user to Settings by hand.
    expect(html).not.toMatch(/Settings → Home|workspace roots/);
  });

  it("waits while an add runs", () => {
    const html = renderToStaticMarkup(<BrainEmptyView busy onAdd={() => {}} onOpenSettings={() => {}} />);
    expect(html).toMatch(/data-testid="brain-add-folder" disabled="">Adding…</);
  });
});

describe("BrainAddResultView", () => {
  it("shows nothing before an add", () => {
    expect(renderToStaticMarkup(<BrainAddResultView result={undefined} />)).toBe("");
  });

  it("a good add is a status line with what was found", () => {
    const html = renderToStaticMarkup(<BrainAddResultView result={{ ok: true, folder: "/notes", added: true, found: 4 }} />);
    expect(html).toContain('role="status"');
    expect(html).toContain("Found 4 projects.");
    expect(html).toContain("<svg");
    expect(html).not.toContain("var(--danger)");
  });

  it("a failed add is one red line", () => {
    const html = renderToStaticMarkup(<BrainAddResultView result={{ ok: false, error: "Could not allow that folder: no. Pick a different folder." }} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain("color:var(--danger)");
    expect(html).toContain("Could not allow that folder: no. Pick a different folder.");
  });
});
