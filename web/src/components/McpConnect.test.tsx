/**
 * web/src/components/McpConnect.test.tsx — setup brief item 2: the import
 * line always says something (loading, found N, none, failed), the six app
 * cards and every built-in help line stay within 12 words, the search filters
 * by name and help text, a card's state follows its server, and a failed
 * Connect suggests one fix. Rendered with react-dom/server (node).
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { McpPreset, McpServerPublic } from "@shared/types";
import { CONNECT_APPS, HELP_MAX_WORDS, ImportLineView, cardState, connectFix, filterPresets, helpLine, importLineText, presetHelp, shortError, type ImportScan } from "./McpConnect";

const words = (s: string) => s.trim().split(/\s+/).length;
/** The built-in presets, in the order GET /api/mcp/presets lists them (pinned by server/mcp/api.test.ts). */
const BUILT_IN: Pick<McpPreset, "id" | "name" | "description">[] = [
  { id: "ms365-outlook", name: "Microsoft 365 / Outlook", description: "Read your Outlook mail and calendar (read-only) through Microsoft Graph." },
  { id: "ms365-outlook-full", name: "Microsoft 365 / Outlook (full access)", description: "Read, send, reply to and file your Outlook mail, and create or change calendar events and contacts, through Microsoft Graph." },
  { id: "google-workspace", name: "Google Drive, Docs, Sheets", description: "Search and read your Drive files, Docs and Sheets (read-only)." },
  { id: "google", name: "Google: Gmail, Calendar, Drive, Docs, Sheets", description: "Search and read your Gmail, Google Calendar, Drive files, Docs and Sheets. Starts read-only; set Read-only to false to send mail, change events and edit files." },
  { id: "aws-account", name: "Your AWS account", description: "Run AWS CLI commands against your own account (read operations only by default)." },
  { id: "github", name: "GitHub", description: "Your repositories, issues and pull requests through GitHub's hosted MCP server." },
  { id: "slack", name: "Slack", description: "Read channels and threads in your own Slack workspace through your own Slack app." },
];
const line = (scan: ImportScan, done?: string) => renderToStaticMarkup(<ImportLineView scan={scan} done={done} />);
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

describe("the import line", () => {
  it("loading: says it is looking, with no buttons yet", () => {
    const html = line({ kind: "loading" });
    expect(html).toContain('data-state="loading"');
    expect(html).toContain("Looking for apps you already set up…");
    expect(html).not.toContain("<button");
  });

  it("found: names the tool, the count, and offers Add all of them and Choose which", () => {
    const scan: ImportScan = { kind: "done", found: [{ source: "kiro", fresh: 0, total: 0 }, { source: "claude", fresh: 6, total: 6 }] };
    expect(importLineText(scan)).toBe("Found 6 apps already set up in Claude Code. Add them here?");
    const html = line(scan);
    expect(html).toContain('data-state="found"');
    expect(html).toMatch(/data-testid="mcp-import-yes"[^>]*>Add all of them</);
    expect(html).toMatch(/data-testid="mcp-import-open"[^>]*>Choose which</);
    expect(html).not.toContain("mcp-import-rescan");
  });

  it("found in both tools: one total, both names", () => {
    const scan: ImportScan = { kind: "done", found: [{ source: "kiro", fresh: 1, total: 3 }, { source: "claude", fresh: 2, total: 2 }] };
    expect(importLineText(scan)).toBe("Found 3 apps already set up in Kiro and Claude Code. Add them here?");
    expect(importLineText({ kind: "done", found: [{ source: "kiro", fresh: 1, total: 1 }] })).toBe("Found 1 app already set up in Kiro. Add it here?");
  });

  it("none: says no apps were found and offers Look again, never a blank", () => {
    const scan: ImportScan = { kind: "done", found: [{ source: "kiro", fresh: 0, total: 0 }, { source: "claude", fresh: 0, total: 0 }] };
    const html = line(scan);
    expect(html).toContain('data-state="none"');
    expect(html).toContain("No apps found in Kiro or Claude Code.");
    expect(html).toContain('data-testid="mcp-import-rescan"');
    expect(html).toContain("Look again");
    expect(html).not.toContain("mcp-import-yes");
    expect(html).not.toContain("mcp-import-open");
  });

  it("nothing new: says how many are already added and keeps Choose which", () => {
    const scan: ImportScan = { kind: "done", found: [{ source: "kiro", fresh: 0, total: 2 }] };
    expect(importLineText(scan)).toBe("No new apps found. 2 apps already added.");
    const html = line(scan, "Added 2, switched off.");
    expect(html).toContain('data-testid="mcp-import-open"');
    expect(html).toContain('data-testid="mcp-import-rescan"');
    expect(html).toContain("Added 2, switched off.");
  });

  it("failed: a red line with the reason and Look again", () => {
    const html = line({ kind: "error", message: "offline" });
    expect(html).toContain('role="alert"');
    expect(html).toContain("Could not look for your apps: offline");
    expect(html).toContain('data-testid="mcp-import-rescan"');
  });
});

describe("help lines", () => {
  it("the six app cards, in order, each with a help line of 12 words at most", () => {
    expect(CONNECT_APPS.map((a) => a.name)).toEqual(["Gmail", "Google Drive", "Calendar", "Outlook", "Slack", "Browser"]);
    expect(CONNECT_APPS.filter((a) => words(a.help) > HELP_MAX_WORDS)).toEqual([]);
  });

  it("every app card uses a built-in preset: Google and Outlook on their read-only ones", () => {
    const used = CONNECT_APPS.flatMap((a) => [a.presetId, ...(a.also ?? [])]).filter((id): id is string => id !== undefined);
    expect(used.filter((id) => !BUILT_IN.some((p) => p.id === id))).toEqual([]);
    const preset = (id: string) => CONNECT_APPS.find((a) => a.id === id)!.presetId;
    // "google" starts read-only (WORKSPACE_MCP_READ_ONLY defaults to true); "ms365-outlook" runs with --read-only.
    expect([preset("gmail"), preset("google-drive"), preset("calendar")]).toEqual(["google", "google", "google"]);
    expect(preset("outlook")).toBe("ms365-outlook");
    expect(preset("slack")).toBe("slack");
  });

  it("every built-in preset has its own short help line", () => {
    expect(BUILT_IN.filter((p) => words(presetHelp(p)) > HELP_MAX_WORDS).map((p) => p.id)).toEqual([]);
    // A built-in never falls back to its (long) description.
    expect(BUILT_IN.filter((p) => presetHelp(p) === helpLine(p.description)).map((p) => p.id)).toEqual([]);
  });

  it("a local preset's description is cut to its first sentence and 12 words", () => {
    expect(helpLine("Reads notes. Then does more things.")).toBe("Reads notes.");
    expect(helpLine("one two three four five six seven eight nine ten eleven twelve thirteen fourteen")).toBe("one two three four five six seven eight nine ten eleven twelve…");
    expect(helpLine("  ")).toBe("No description yet.");
    expect(presetHelp({ id: "mine", description: "My own notes server." })).toBe("My own notes server.");
  });
});

describe("search over the preset list", () => {
  const list = BUILT_IN;
  it("matches the name or the help text, in any case", () => {
    expect(filterPresets(list, "")).toHaveLength(list.length);
    expect(filterPresets(list, "  SLACK ").map((p) => p.id)).toEqual(["slack"]);
    expect(filterPresets(list, "pull requests").map((p) => p.id)).toEqual(["github"]);
    expect(filterPresets(list, "outlook").map((p) => p.id)).toEqual(["ms365-outlook", "ms365-outlook-full"]);
  });
  it("no match is an empty list", () => {
    expect(filterPresets(list, "no-such-app-xyz")).toEqual([]);
  });
});

describe("card state and the one fix", () => {
  it("follows the running Connect first, then the server", () => {
    expect(cardState(undefined, undefined)).toEqual({ kind: "idle" });
    expect(cardState(undefined, undefined, false)).toEqual({ kind: "soon" });
    expect(cardState(server(), { kind: "testing" })).toEqual({ kind: "testing" });
    // Added but switched off: Connect is offered again.
    expect(cardState(server(), undefined)).toEqual({ kind: "idle" });
    expect(cardState(server({ enabled: true, status: { connected: true, tools: [] } }), undefined)).toEqual({ kind: "connected" });
    expect(cardState(server({ enabled: true, status: { connected: false, tools: [], error: "boom" } }), undefined)).toEqual({ kind: "failed", error: "boom" });
  });

  it("picks one fix from the error", () => {
    const uvx = { transport: "stdio" as const, command: "uvx" };
    expect(connectFix(uvx, "spawn uvx ENOENT")).toBe("Install uv, then press Connect again.");
    expect(connectFix({ transport: "stdio", command: "npx" }, "spawn npx ENOENT")).toBe("Install Node.js, then press Connect again.");
    expect(connectFix({ transport: "stdio", command: "my-tool" }, "my-tool: not found")).toBe("Install my-tool, then press Connect again.");
    expect(connectFix({ transport: "http" }, "HTTP 401 Unauthorized")).toBe("Under Your apps, open Details, press Edit this app, retype the key.");
    expect(connectFix(uvx, "timed out after 15 s")).toBe("Check your internet connection, then press Connect again.");
    expect(connectFix({ ...uvx, setupNote: "Sign in once." }, "Connection closed")).toBe("Open Details and do the one-time sign-in, then press Connect again.");
    expect(connectFix(uvx, "Connection closed")).toBe("Open Details to check the setup, then press Connect again.");
  });

  it("every fix line is 12 words or fewer", () => {
    const uvx = { transport: "stdio" as const, command: "uvx" };
    const lines = [
      connectFix(uvx, "fill in KEY"),
      connectFix(uvx, "spawn uvx ENOENT"),
      connectFix({ transport: "http" }, "HTTP 401 Unauthorized"),
      connectFix(uvx, "timed out"),
      connectFix({ ...uvx, setupNote: "Sign in once." }, "closed"),
      connectFix(uvx, "closed"),
    ];
    expect(lines.map((l) => l.split(/\s+/).length <= HELP_MAX_WORDS)).toEqual([true, true, true, true, true, true]);
  });

  it("a server that only launches the same program makes the card point to Your apps, whatever else is going on", () => {
    expect(cardState(undefined, undefined, true, { lookalike: true })).toEqual({ kind: "already" });
    expect(cardState(undefined, { kind: "form" }, true, { lookalike: true })).toEqual({ kind: "already" });
    expect(cardState(undefined, { kind: "testing" }, true, { lookalike: true })).toEqual({ kind: "already" });
    // The card's own server always wins over a look-alike.
    expect(cardState(server({ enabled: true, status: { connected: true, tools: [] } }), undefined, true, { lookalike: true })).toEqual({ kind: "connected" });
  });

  it("a form or a failure belongs to the card that asked; testing shows on every card of the preset", () => {
    const form = { kind: "form" as const, card: "mcp-app-gmail" };
    expect(cardState(undefined, form, true, { card: "mcp-app-gmail" })).toEqual(form);
    expect(cardState(undefined, form, true, { card: "mcp-app-calendar" })).toEqual({ kind: "idle" });
    const failed = { kind: "failed" as const, error: "no", card: "mcp-app-gmail" };
    expect(cardState(undefined, failed, true, { card: "mcp-app-calendar" })).toEqual({ kind: "idle" });
    expect(cardState(undefined, { kind: "testing" }, true, { card: "mcp-app-calendar" })).toEqual({ kind: "testing" });
  });

  it("keeps the red line to one short line", () => {
    expect(shortError("first\nsecond")).toBe("first");
    expect(shortError("x".repeat(400))).toHaveLength(158);
    expect(shortError("")).toBe("the test did not pass");
  });
});
