/**
 * web/src/components/McpImportList.test.tsx — wave 9: the plain-language
 * parts of Settings > MCP. The "Import from Kiro" checklist (rendered with
 * react-dom/server, so it runs in node) shows each server's name, a plain
 * description for known names, "used by N agents", an "Already added"
 * badge, and cannot tick a server that is added or cannot be imported. A
 * server row's single state word, the how-it-connects labels, the filter,
 * and the known-id descriptions are checked as pure functions.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { McpImportCandidate, McpServerPublic } from "../../../shared/types";
import { KNOWN_MCP_DESCRIPTIONS, UNKNOWN_MCP_DESCRIPTION, describeMcpServer } from "../../../shared/mcp-known";
import { ImportList, canImport, filterCandidates, serverStateWord, transportLabel, usedByText } from "./McpImportList";

const cand = (over: Partial<McpImportCandidate>): McpImportCandidate => ({
  name: "x",
  id: "x",
  transport: "stdio",
  command: "x-mcp",
  args: [],
  envKeys: [],
  headerKeys: [],
  referencedBy: 0,
  inSettings: false,
  variants: 1,
  alreadyAdded: false,
  from: "~/.kiro/settings/mcp.json",
  disabledInSource: false,
  warnings: [],
  ...over,
});

const servers: McpImportCandidate[] = [
  cand({ name: "playwright-mcp", id: "playwright-mcp", referencedBy: 24, inSettings: true, envKeys: ["UPLOAD_DIRS"] }),
  cand({ name: "docs-mcp", id: "docs-mcp", referencedBy: 1, alreadyAdded: true }),
  cand({ name: "my_thing", id: "my-thing", referencedBy: 3, warnings: ["an SSE server: imported on the streamable-HTTP transport"] }),
  cand({ name: "old", id: "old", transport: "sse", url: "https://sse.example.test", error: "uses the older SSE connection" }),
];

describe("ImportList", () => {
  const html = renderToStaticMarkup(<ImportList servers={servers} selected={new Set(["playwright-mcp", "docs-mcp"])} onToggle={() => {}} />);
  const item = (name: string) => {
    const start = html.indexOf(`data-testid="mcp-import-item-${name}"`);
    const end = html.indexOf("</li>", start);
    return html.slice(start, end);
  };

  it("lists every server with a checkbox and its name", () => {
    expect(html).toContain('data-testid="mcp-import-list"');
    expect(html.match(/type="checkbox"/g)?.length).toBe(servers.length);
    for (const s of servers) expect(item(s.name)).toContain(`>${s.name}</label>`);
  });

  it("shows a plain description, or 'No description yet' for an unknown name", () => {
    expect(item("playwright-mcp")).toContain(KNOWN_MCP_DESCRIPTIONS["playwright-mcp"]);
    expect(item("my_thing")).toContain(UNKNOWN_MCP_DESCRIPTION);
  });

  it("says how many agents use it", () => {
    expect(item("playwright-mcp")).toContain("used by 24 agents · in your Kiro settings");
    expect(item("docs-mcp")).toContain("used by 1 agent<");
    expect(item("my_thing")).toContain("used by 3 agents");
  });

  it("badges only the servers already added, and they cannot be ticked", () => {
    expect(html.match(/Already added/g)?.length).toBe(1);
    expect(item("docs-mcp")).toContain('data-testid="mcp-import-added-docs-mcp"');
    expect(item("docs-mcp")).toMatch(/type="checkbox"[^>]*disabled=""/);
    expect(item("docs-mcp")).not.toContain('checked=""');
  });

  it("ticks the selected server, names the values that go to the private file, and shows notes", () => {
    expect(item("playwright-mcp")).toContain('checked=""');
    expect(item("playwright-mcp")).toContain("Its sign-in details are copied to a private file on this computer: UPLOAD_DIRS");
    expect(item("my_thing")).not.toContain('checked=""');
    expect(item("my_thing")).toContain("Note: an SSE server");
    expect(item("playwright-mcp")).toContain("~/.kiro/settings/mcp.json");
  });

  it("hides the Kiro agent usage for a source that has no agents (Claude Code)", () => {
    const claude = renderToStaticMarkup(<ImportList servers={servers} selected={new Set()} onToggle={() => {}} showUsage={false} />);
    expect(claude).not.toContain("mcp-import-used-");
    expect(claude).not.toContain("used by");
  });

  it("explains why a server cannot be added", () => {
    expect(item("old")).toContain("Cannot add: uses the older SSE connection");
    expect(item("old")).toMatch(/type="checkbox"[^>]*disabled=""/);
    expect(item("old")).toContain("Web address (older SSE kind)");
  });
});

describe("plain-language helpers", () => {
  const srv = (over: Partial<McpServerPublic>): McpServerPublic => ({
    id: "s", name: "S", transport: "stdio", args: [], envKeys: [], headerKeys: [], enabled: false, builds: false, missing: [], status: { connected: false, tools: [] }, ...over,
  });

  it("gives each server one state word", () => {
    expect(serverStateWord(srv({})).text).toBe("Off");
    expect(serverStateWord(srv({ enabled: true })).text).toBe("On");
    expect(serverStateWord(srv({ enabled: true, status: { connected: true, tools: ["a"] } })).text).toBe("Working");
    expect(serverStateWord(srv({ missing: ["API_KEY", "REGION"] })).text).toBe("Needs a value: API_KEY, REGION");
    expect(serverStateWord(srv({}), { ok: false, error: "spawn ENOENT", durationMs: 3 }).text).toBe("Not working: spawn ENOENT");
    expect(serverStateWord(srv({ enabled: true, status: { connected: false, tools: [], error: "timed out" } })).text).toBe("Not working: timed out");
    // A passed test does not switch a server on.
    expect(serverStateWord(srv({}), { ok: true, tools: [], durationMs: 3 }).text).toBe("Off");
    // A live connection outranks an older failed test.
    expect(serverStateWord(srv({ enabled: true, status: { connected: true, tools: [] } }), { ok: false, error: "old", durationMs: 1 }).text).toBe("Working");
  });

  it("names how a server connects without jargon", () => {
    expect(transportLabel("stdio")).toBe("Runs a program on this computer");
    expect(transportLabel("http")).toBe("Web address");
  });

  it("filters by name or description and knows what can be imported", () => {
    expect(filterCandidates(servers, "BROWSER").map((c) => c.name)).toEqual(["playwright-mcp"]);
    expect(filterCandidates(servers, "  ").length).toBe(servers.length);
    expect(servers.filter(canImport).map((c) => c.name)).toEqual(["playwright-mcp", "my_thing"]);
    expect(usedByText({ referencedBy: 0, inSettings: false })).toBe("not used by any agent");
  });

  it("describes every known id in one line", () => {
    for (const id of ["kirocrew-core", "kirocrew-cron", "kirocrew-dashboard", "kirocrew-work", "kirocrew-aim", "playwright-mcp", "github"]) {
      const d = describeMcpServer(id);
      expect(d).not.toBe(UNKNOWN_MCP_DESCRIPTION);
      expect(d).not.toContain("\n");
      expect(d.length).toBeLessThan(120);
    }
    expect(describeMcpServer("GitHub")).toBe(KNOWN_MCP_DESCRIPTIONS["github"]);
    expect(describeMcpServer("something-else")).toBe("No description yet");
  });
});
