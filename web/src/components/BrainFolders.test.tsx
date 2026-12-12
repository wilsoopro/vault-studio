/**
 * web/src/components/BrainFolders.test.tsx — the Vault Brain page's empty
 * state and the line after "Add a folder". Rendered with react-dom/server so
 * it runs in node (no DOM).
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { BrainAddResultView, BrainAllowConfirmBody, BrainEmptyView, BrainPathRow, BrainWatchNoteView } from "./BrainFolders";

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

describe("BrainPathRow", () => {
  it("has a labelled path field, an Add button that waits for text, and the Google Drive hint", () => {
    const empty = renderToStaticMarkup(<BrainPathRow value="" busy={false} onChange={() => {}} onAdd={() => {}} />);
    expect(empty).toContain("Or paste a folder path");
    expect(empty).toMatch(/data-testid="brain-path-add" disabled="">Add</);
    expect(empty).toContain("Using Google Drive? Add your G:\\My Drive folder.");
    // The grant is stated by the Add button, before anything is added.
    expect(empty).toMatch(/data-testid="brain-grant-help"[^>]*>Studio can read and write in folders you add\.</);
    const typed = renderToStaticMarkup(<BrainPathRow value="G:\My Drive" busy={false} onChange={() => {}} onAdd={() => {}} />);
    expect(typed).toMatch(/data-testid="brain-path-add">Add</);
    expect(renderToStaticMarkup(<BrainPathRow value="G:\My Drive" busy onChange={() => {}} onAdd={() => {}} />)).toMatch(/data-testid="brain-path-add" disabled=""/);
  });

  it("sits inside the empty state when it is given as its child", () => {
    const html = renderToStaticMarkup(
      <BrainEmptyView busy={false} onAdd={() => {}} onOpenSettings={() => {}}>
        <BrainPathRow value="" busy={false} onChange={() => {}} onAdd={() => {}} />
      </BrainEmptyView>,
    );
    expect(html.indexOf("brain-path-row")).toBeGreaterThan(html.indexOf("brain-add-folder"));
  });
});

describe("BrainEmptyView copy", () => {
  it("the empty-state line is 12 words or fewer", () => {
    const html = renderToStaticMarkup(<BrainEmptyView busy={false} onAdd={() => {}} onOpenSettings={() => {}} />);
    const line = /<p>([^<]+)<\/p>/.exec(html)![1]!;
    expect(line).toBe("Add a notes folder. Each sub-folder with a STATE.md becomes a project.");
    expect(line.split(/\s+/).length).toBeLessThanOrEqual(12);
  });
});

describe("BrainAllowConfirmBody", () => {
  it("states the grant and names the folder, as text", () => {
    const html = renderToStaticMarkup(<BrainAllowConfirmBody folder={'G:\\My Drive\\<b>notes</b>'} />);
    expect(html).toContain("Studio will get read and write access to this folder.");
    expect(html).toContain("G:\\My Drive\\&lt;b&gt;notes&lt;/b&gt;");
  });
});

describe("BrainWatchNoteView", () => {
  it("shows nothing when every folder is watched", () => {
    expect(renderToStaticMarkup(<BrainWatchNoteView roots={[{ root: "notes" }]} />)).toBe("");
  });

  it("names each folder that is too big to watch, with the one fix, never in red", () => {
    const html = renderToStaticMarkup(<BrainWatchNoteView roots={[{ root: "notes" }, { root: "My Drive", watch: "too-big" }]} />);
    expect(html).toContain("My Drive</span>: Too big to watch. Press Refresh after changes.");
    expect(html).not.toContain(">notes<");
    expect(html).not.toContain("var(--danger)");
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
    // Adding a folder also allows it, and the page says so.
    expect(html).toContain("Studio can now read and write in that folder.");
    expect(renderToStaticMarkup(<BrainAddResultView result={{ ok: true, folder: "/notes", added: false, found: 0 }} />)).not.toContain("brain-add-allowed");
    expect(html).toContain("<svg");
    expect(html).not.toContain("var(--danger)");
  });

  it("a folder with no notes yet gets the starter offer; a folder with projects does not", () => {
    const none = { ok: true as const, folder: "/notes", added: true, found: 0 };
    const html = renderToStaticMarkup(<BrainAddResultView result={none} starter={{ busy: false }} onStarter={() => {}} />);
    expect(html).toContain("Found no projects yet.");
    expect(html).toContain("No notes yet?");
    expect(html).toMatch(/data-testid="brain-starter">Make a starter</);
    // No tick for "nothing found".
    expect(html).not.toContain("<svg");
    expect(renderToStaticMarkup(<BrainAddResultView result={{ ...none, found: 2 }} starter={{ busy: false }} onStarter={() => {}} />)).not.toContain("brain-starter");
    expect(renderToStaticMarkup(<BrainAddResultView result={{ ...none, added: false }} starter={{ busy: false }} onStarter={() => {}} />)).not.toContain("brain-starter");
    // While it runs the button waits.
    expect(renderToStaticMarkup(<BrainAddResultView result={none} starter={{ busy: true }} onStarter={() => {}} />)).toMatch(/data-testid="brain-starter" disabled="">Making…</);
  });

  it("after the starter: a tick and the count, and the offer is gone; a failure is one red line and the offer stays", () => {
    const none = { ok: true as const, folder: "/notes", added: true, found: 0 };
    const ok = renderToStaticMarkup(<BrainAddResultView result={none} starter={{ busy: false, done: { ok: true, text: "Starter made. Vault Brain now has 1 project." } }} onStarter={() => {}} />);
    expect(ok).toContain("Starter made. Vault Brain now has 1 project.");
    expect(ok).toContain("<svg");
    expect(ok).not.toContain('data-testid="brain-starter"');
    const bad = renderToStaticMarkup(<BrainAddResultView result={none} starter={{ busy: false, done: { ok: false, text: "Could not make the starter: no. Pick a different folder." } }} onStarter={() => {}} />);
    expect(bad).toMatch(/role="alert" data-testid="brain-starter-result" style="[^"]*color:var\(--danger\)/);
    expect(bad).toContain('data-testid="brain-starter"');
  });

  it("a failed add is one red line", () => {
    const html = renderToStaticMarkup(<BrainAddResultView result={{ ok: false, error: "Could not allow that folder: no. Pick a different folder." }} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain("color:var(--danger)");
    expect(html).toContain("Could not allow that folder: no. Pick a different folder.");
  });
});
