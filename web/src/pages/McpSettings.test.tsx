/**
 * web/src/pages/McpSettings.test.tsx — S6 Settings > MCP: a preset's
 * deprecated flag is shown, a hosted (http) preset shows its URL and no
 * pinned version, each server row says which agents use it and warns when an
 * enabled server reaches none (with the one-click fix), the enable step
 * offers the default agent (checked) only while that agent does not use the
 * server, and the import preview shows conflicts and errors. Rendered with
 * react-dom/server (node).
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { McpImportResult, McpPreset, McpServerPublic } from "@shared/types";
import { PresetCard, ServerRow, importCandidates, presetAdded, presetLaunchLine, usageText } from "./McpSettings";

const preset = (over: Partial<McpPreset> = {}): McpPreset => ({
  id: "p",
  name: "P",
  description: "d",
  transport: "stdio",
  command: "npx",
  args: ["-y", "pkg@1.0.0"],
  version: "1.0.0",
  env: [],
  licence: "MIT",
  docsUrl: "https://example.com",
  docsText: "docs",
  ...over,
});
const server = (over: Partial<McpServerPublic> = {}): McpServerPublic => ({
  id: "s1",
  name: "S1",
  transport: "stdio",
  command: "node",
  args: [],
  envKeys: [],
  headerKeys: [],
  enabled: false,
  builds: false,
  missing: [],
  status: { connected: false, tools: [] },
  ...over,
});
const card = (p: McpPreset) => renderToStaticMarkup(<PresetCard preset={p} added={false} onAdded={() => {}} />);
const row = (s: McpServerPublic) => renderToStaticMarkup(<ServerRow s={s} onChanged={() => {}} onEdit={() => {}} />);

describe("preset cards", () => {
  it("show the deprecated flag and note only when set", () => {
    expect(card(preset())).not.toContain("mcp-preset-deprecated-p");
    const html = card(preset({ deprecated: "archived; use X instead" }));
    expect(html).toContain('data-testid="mcp-preset-deprecated-p"');
    expect(html).toContain("Deprecated: archived; use X instead");
  });

  it("shows a Local pack badge only for a local-pack preset", () => {
    expect(card(preset())).not.toContain("mcp-preset-local-p");
    expect(card(preset({ source: "local" }))).toContain('data-testid="mcp-preset-local-p"');
  });

  it("omits the Docs line when a local preset has no docs url", () => {
    expect(card(preset({ source: "local", docsUrl: "", docsText: "" }))).not.toContain("Docs:");
    expect(card(preset())).toContain("Docs:");
  });

  it("a hosted preset shows its URL and no pinned version", () => {
    const p = preset({ transport: "http", url: "https://api.example.com/mcp/", args: [], version: undefined, command: undefined });
    expect(presetLaunchLine(p)).toBe("https://api.example.com/mcp/");
    const html = card(p);
    expect(html).toContain('data-testid="mcp-preset-hosted-p"');
    expect(html).not.toContain("mcp-preset-version-p");
    expect(card(preset())).toContain("version 1.0.0 (pinned)");
  });
});

describe("server rows: used by", () => {
  it("names the agents, or warns when an enabled server reaches none", () => {
    expect(usageText(server())).toBeUndefined();
    expect(usageText(server({ usedBy: ["general", "coder"] }))).toEqual({ text: "Used by: general, coder", warn: false });
    expect(usageText(server({ usedBy: [] }))?.warn).toBe(false);
    const warn = usageText(server({ usedBy: [], enabled: true }))!;
    expect(warn.warn).toBe(true);
    expect(warn.text).toMatch(/^Switched on but no agent uses it/);
    const html = row(server({ usedBy: [], enabled: true }));
    expect(html).toContain('data-testid="mcp-add-default-s1"');
    expect(html).toContain("Switched on but no agent uses it");
  });

  it("offers the default agent (checked) before enabling, only while it does not use the server", () => {
    const off = row(server({ usedBy: [] }));
    expect(off).toMatch(/data-testid="mcp-default-agent-s1"[^>]*checked=""|checked=""[^>]*data-testid="mcp-default-agent-s1"/);
    expect(off).toContain("Make available to the default agent");
    expect(row(server({ usedBy: ["general"] }))).not.toContain("mcp-default-agent-s1");
    expect(row(server({ usedBy: [], enabled: true }))).not.toContain("mcp-default-agent-s1");
    expect(row(server())).not.toContain("mcp-default-agent-s1");
  });

  it("shows a deprecated launch line", () => {
    expect(row(server({ deprecated: "pkg is archived" }))).toContain("Deprecated: pkg is archived");
  });
});

describe("import checklist rows (merge of S6 preview + wave 9 checklist)", () => {
  const base = { referencedBy: 0, inSettings: true, variants: 1, alreadyAdded: false, from: "~/.kiro/settings/mcp.json", disabledInSource: false, warnings: [] as string[] };
  const result: McpImportResult = {
    source: "kiro",
    dryRun: true,
    files: ["~/.kiro/settings/mcp.json"],
    found: [
      { ...base, id: "a", name: "A", transport: "stdio", command: "node", args: ["x.js"], envKeys: ["TOKEN"], headerKeys: [], alreadyAdded: true },
      { ...base, id: "b", name: "B", transport: "stdio", command: "sh", args: [], envKeys: [], headerKeys: [], error: "bad command" },
      { ...base, id: "c", name: "C", transport: "stdio", command: "c", args: [], envKeys: [], headerKeys: [] },
      { ...base, id: "c", name: "C!", transport: "stdio", command: "c2", args: [], envKeys: [], headerKeys: [] },
      { ...base, id: "c", name: "C", transport: "stdio", command: "c3", args: [], envKeys: [], headerKeys: [], from: "/w/.kiro/settings/mcp.json" },
    ],
    conflicts: [
      { id: "a", reason: "already exists" },
      { id: "c", reason: "two entries map to the id" },
    ],
  };

  it("keeps an existing server as Already added, errors a later id clash, and lists a name once", () => {
    const rows = importCandidates(result);
    expect(rows.map((r) => r.name)).toEqual(["A", "B", "C", "C!"]);
    const by = Object.fromEntries(rows.map((r) => [r.name, r]));
    expect(by["A"]!.error).toBeUndefined();
    expect(by["B"]!.error).toBe("bad command");
    expect(by["C"]!.error).toBeUndefined();
    expect(by["C!"]!.error).toBe("two entries map to the id");
  });
});

describe("presets that launch a program by name", () => {
  const bare = (over: Partial<McpPreset> = {}): McpPreset =>
    preset({ id: "my-tool", name: "My tool", command: "my-tool-mcp", args: [], version: undefined, source: "local", licence: "", docsUrl: "", docsText: "", ...over });

  it("the card says whether the program is on this machine, with no licence or pinned chip", () => {
    const found = card(bare({ installed: true }));
    expect(found).toContain('data-testid="mcp-preset-local-my-tool"');
    expect(found).toContain("Found on this machine");
    expect(found).not.toContain("licence:");
    expect(found).not.toContain("pinned");
    expect(card(bare({ installed: false }))).toContain("Not found on this machine");
    expect(card(bare())).not.toContain("on this machine");
  });

  it("presetAdded: created from the preset, or a Kiro import that launches the same program", () => {
    const p = bare();
    expect(presetAdded(p, undefined)).toBe(false);
    expect(presetAdded(p, [server({ command: "node" })])).toBe(false);
    expect(presetAdded(p, [server({ preset: "my-tool" })])).toBe(true);
    expect(presetAdded(p, [server({ id: "my-tool-mcp", command: "my-tool-mcp" })])).toBe(true);
    expect(presetAdded(p, [server({ id: "my-tool-mcp", command: "/home/me/.local/bin/my-tool-mcp" })])).toBe(true);
    expect(presetAdded(p, [server({ id: "my-tool-mcp", command: "node-wrapper", args: ["my-tool-mcp"] })])).toBe(true); // wrapper, Kiro name
    // An npx preset never matches by program (every npx server would).
    expect(presetAdded(preset(), [server({ command: "npx" })])).toBe(false);
  });
});
