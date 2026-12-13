/**
 * web/src/components/SkillsSection.test.tsx — Settings > Skills views
 * (rendered with react-dom/server, node): the list shows source, size,
 * status and the Enabled toggle; the import preview shows name, files,
 * warnings and conflict, and its Import button counts only importable rows.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { SkillImportPreview, SkillImportResult, SkillListing } from "@shared/types";
import { SkillImportPreviewView, SkillImportResultView, SkillsListView, SkippedList, formatBytes } from "./SkillsSection";

const noop = () => {};

describe("SkillsListView", () => {
  it("shows each skill's source, size, status and enabled state", () => {
    const skills: SkillListing[] = [
      { name: "tidy-notes", status: "accepted", source: "imported", enabled: true, bytes: 2048, description: "Short notes." },
      { name: "off-one", status: "accepted", source: "catalog", enabled: false, bytes: 10 },
      { name: "planted", status: "unreviewed", source: "built", bytes: 5 },
    ];
    const html = renderToStaticMarkup(<SkillsListView skills={skills} busy={false} onToggle={noop} onDelete={noop} />);
    expect(html).toContain('data-testid="skills-row-tidy-notes"');
    expect(html).toContain("imported");
    expect(html).toContain("2.0 KiB");
    expect(html).toContain("Short notes.");
    expect(html).toMatch(/data-testid="skills-enabled-tidy-notes"[^>]*checked/);
    expect(html).not.toMatch(/data-testid="skills-enabled-off-one"[^>]*checked/);
    // An unreviewed skill cannot be switched on from here.
    expect(html).toMatch(/data-testid="skills-enabled-planted" disabled/);
    expect(html).toContain("not approved yet (not used)");
    // Each row's delete says what it deletes.
    expect(html).toMatch(/data-testid="skills-delete-tidy-notes"[^>]*>Delete this skill</);
  });

  it("says when there are none", () => {
    expect(renderToStaticMarkup(<SkillsListView skills={[]} busy={false} onToggle={noop} onDelete={noop} />)).toContain("No skills yet.");
  });
});

describe("SkillImportPreviewView", () => {
  const preview: SkillImportPreview = {
    found: [
      { name: "a", dir: "/s/a", bytes: 100, files: ["SKILL.md"], warnings: ["scripts/: not imported: scripts are not run by Studio"], conflict: false, skillMdHead: "---\nname: a\n---\n# Alpha <b>steps</b>" },
      { name: "b", dir: "/s/b", bytes: 200, files: ["SKILL.md", "references/r.md"], warnings: [], conflict: true, skillMdHead: "# B" },
    ],
    skipped: [{ dir: "/s", reason: "1 folder without SKILL.md (not listed)" }],
  };
  const render = (replace: boolean) =>
    renderToStaticMarkup(
      <SkillImportPreviewView preview={preview} selected={new Set(["a", "b"])} replace={replace} busy={false} onSelect={noop} onReplace={noop} onImport={noop} onCancel={noop} />,
    );

  it("lists files, warnings, conflicts and skipped folders", () => {
    const html = render(false);
    expect(html).toContain("Found 2 skills (some folders were skipped, see why below)");
    expect(html).toContain("SKILL.md, references/r.md");
    expect(html).toContain("scripts are not run by Studio");
    expect(html).toContain("yes: tick Replace to add it");
    expect(html).toContain("1 folder without SKILL.md (not listed)");
    // The preview says nothing has been added yet, and names the button that adds.
    expect(html).toContain("Nothing is added until you press Add these skills.");
    // The conflicting row is not counted until Replace is ticked.
    expect(html).toContain("Add these skills (1)<");
    expect(render(true)).toContain("Add these skills (2)<");
    expect(render(true)).toContain("yes: it will be replaced");
  });

  it("shows each SKILL.md's first lines in a collapsed, escaped <details>", () => {
    const html = render(false);
    expect(html).toMatch(/<details[^>]*data-testid="skills-preview-text-a"[^>]*>/);
    expect(html).not.toMatch(/<details[^>]*open[^>]*data-testid="skills-preview-text-a"/);
    expect(html).toContain("Read the skill (first 40 lines of its SKILL.md file)");
    expect(html).toContain("# Alpha &lt;b&gt;steps&lt;/b&gt;");
    expect(html).not.toContain("<b>steps</b>");
  });

  it("formats sizes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KiB");
  });
});

describe("SkillImportResultView", () => {
  it("an import that took nothing says why, with the same skipped list the preview uses", () => {
    const result: SkillImportResult = {
      imported: [],
      found: [],
      skipped: [{ dir: "/home/u/.kiro/skills/tidy-notes", reason: 'a skill named "tidy-notes" already exists (import again with replace)' }],
    };
    const html = renderToStaticMarkup(<SkillImportResultView result={result} />);
    expect(html).toContain("Added 0 skills. Some were skipped; see why below.");
    // Nothing went in: no tick.
    expect(html).not.toContain("✓");
    expect(html).toContain('data-testid="skills-import-skipped"');
    expect(html).toContain("Skipped, and why (1)");
    // The folder's base name is shown (the full path is only the hover title), with the reason.
    expect(html).toMatch(/title="\/home\/u\/\.kiro\/skills\/tidy-notes">tidy-notes<\/span>: a skill named &quot;tidy-notes&quot; already exists/);
    // Same markup as the preview's list.
    expect(renderToStaticMarkup(<SkippedList skipped={result.skipped} testId="x" />)).toContain("<summary>Skipped, and why (1)</summary>");
  });

  it("a clean import has no skipped list", () => {
    const html = renderToStaticMarkup(<SkillImportResultView result={{ imported: ["a"], found: [], skipped: [] }} />);
    expect(html).toContain("✓ Added 1 skill. Your AI reads it from the next chat message.");
    expect(html).not.toContain("<details");
  });
});
