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
import { CONNECT_APPS, importDoneText, importLineText } from "../components/McpConnect";
import {
  ComingSoonCard,
  PresetCard,
  ServerRow,
  appLookalike,
  appServer,
  fieldsToAsk,
  importCandidates,
  importFound,
  importFoundAll,
  importPlan,
  presetAdded,
  presetFieldInputType,
  presetLaunchLine,
  presetLookalike,
  presetServer,
  runImportPlan,
  switchOnFix,
  usageText,
} from "./McpSettings";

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
const card = (p: McpPreset) => renderToStaticMarkup(<PresetCard preset={p} server={undefined} onChanged={() => {}} />);
/** The first view of a card: everything outside its Details fold. */
const firstView = (html: string) => html.replace(/<details[\s\S]*?<\/details>/g, "");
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

describe("connect cards (setup brief item 2)", () => {
  const google = preset({
    id: "google",
    name: "Google: Gmail, Calendar, Drive, Docs, Sheets",
    description: "Search and read your Gmail, Google Calendar, Drive files, Docs and Sheets.",
    command: "uvx",
    args: ["--from", "workspace-mcp==2.0.1", "workspace-mcp"],
    version: "2.0.1",
    env: [
      { key: "GOOGLE_OAUTH_CLIENT_ID", label: "Your Google Cloud OAuth client id", required: true },
      { key: "WORKSPACE_MCP_READ_ONLY", label: "Read-only", required: false, default: "true" },
    ],
    setupNote: "Create an OAuth client first.",
  });
  const gmail = CONNECT_APPS.find((a) => a.id === "gmail")!;
  const appCard = (s: McpServerPublic | undefined, initialOp?: Parameters<typeof PresetCard>[0]["initialOp"]) =>
    renderToStaticMarkup(<PresetCard preset={google} app={gmail} server={s} onChanged={() => {}} initialOp={initialOp} />);

  it("idle: name, one help line and one Connect button; the package details stay in the fold", () => {
    const html = appCard(undefined);
    const first = firstView(html);
    expect(first).toContain("Gmail");
    expect(first).toContain(gmail.help);
    expect(first.match(/<button/g)).toHaveLength(1);
    expect(first).toContain('data-testid="mcp-app-gmail-connect"');
    for (const hidden of ["workspace-mcp", "licence", "pinned", "Docs:", "OAuth client first"]) expect(first).not.toContain(hidden);
    for (const kept of ["workspace-mcp==2.0.1", "licence: MIT", "version 2.0.1 (pinned)", "Docs:", "OAuth client first"]) expect(html).toContain(kept);
  });

  it("testing: the button is busy and cannot be pressed twice", () => {
    const html = appCard(undefined, { kind: "testing" });
    expect(html).toContain('data-state="testing"');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Connecting…<\/button>/);
  });

  it("connected: a green tick and no Connect button", () => {
    const html = appCard(server({ preset: "google", enabled: true, status: { connected: true, tools: ["a"] } }));
    expect(html).toContain('data-testid="mcp-app-gmail-ok"');
    expect(html).toContain("✓ Connected");
    expect(html).not.toContain("mcp-app-gmail-connect");
  });

  it("failed: one red line, one fix, and Connect to try again", () => {
    const html = appCard(server({ preset: "google" }), { kind: "failed", error: "spawn uvx ENOENT" });
    expect(html).toContain('data-testid="mcp-app-gmail-error"');
    expect(html).toContain("Could not connect: spawn uvx ENOENT");
    expect(html.match(/role="alert"/g)).toHaveLength(1);
    expect(html).toContain("Install uv, then press Connect again.");
    expect(html).toContain('data-testid="mcp-app-gmail-connect"');
    expect(html).not.toContain("mcp-app-gmail-ok");
  });

  it("masks a field unless the preset marks it plain", () => {
    expect(presetFieldInputType({ plain: true })).toBe("text");
    expect(presetFieldInputType({ plain: false })).toBe("password");
    // Unmarked counts as a secret.
    expect(presetFieldInputType({})).toBe("password");
  });

  it("the form asks only for what Connect must have", () => {
    expect(fieldsToAsk(google, undefined).map((f) => f.key)).toEqual(["GOOGLE_OAUTH_CLIENT_ID"]);
    // An added server: only the values it is still missing.
    expect(fieldsToAsk(google, server({ preset: "google" }))).toEqual([]);
    expect(fieldsToAsk(google, server({ preset: "google", missing: ["GOOGLE_OAUTH_CLIENT_ID"] })).map((f) => f.key)).toEqual(["GOOGLE_OAUTH_CLIENT_ID"]);
    const html = appCard(undefined, { kind: "form" });
    expect(html).toContain('data-testid="mcp-preset-field-GOOGLE_OAUTH_CLIENT_ID"');
    expect(html).not.toContain("mcp-preset-field-WORKSPACE_MCP_READ_ONLY");
    // Nothing typed yet: Connect stays off.
    expect(html).toMatch(/data-testid="mcp-app-gmail-submit"[^>]*disabled=""|disabled=""[^>]*data-testid="mcp-app-gmail-submit"/);
  });

  it("an app with no preset is shown as Coming soon, switched off", () => {
    const browser = CONNECT_APPS.find((a) => a.id === "browser")!;
    expect(browser.presetId).toBeUndefined();
    const html = renderToStaticMarkup(<ComingSoonCard app={browser} />);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Coming soon<\/button>/);
    expect(html).not.toContain("<details");
  });

  it("appServer: the app's own preset first, then one that also covers it", () => {
    const drive = CONNECT_APPS.find((a) => a.id === "google-drive")!;
    const presets = [google, preset({ id: "google-workspace" })];
    expect(appServer(drive, presets, [])).toBeUndefined();
    expect(appServer(drive, presets, [server({ id: "gw", preset: "google-workspace" })])?.id).toBe("gw");
    expect(appServer(drive, presets, [server({ id: "gw", preset: "google-workspace" }), server({ id: "g", preset: "google" })])?.id).toBe("g");
    expect(appServer(gmail, presets, [server({ id: "gw", preset: "google-workspace" })])).toBeUndefined();
    expect(presetServer(google, [server({ id: "g", preset: "google" })])?.id).toBe("g");
  });

  it("appLookalike: an app card points to Your apps when only a same-program server exists", () => {
    const slack = CONNECT_APPS.find((a) => a.id === "slack")!;
    const presets = [preset({ id: "slack", command: "slack-mcp", args: [] })];
    const imported = server({ id: "slack-mcp", command: "slack-mcp", source: "claude" });
    expect(appServer(slack, presets, [imported])).toBeUndefined();
    expect(appLookalike(slack, presets, [imported])).toBe(true);
    expect(appLookalike(slack, presets, [imported, server({ id: "own", preset: "slack" })])).toBe(false);
    expect(appLookalike(slack, presets, [])).toBe(false);
  });
});

describe("server rows: one On/Off switch", () => {
  it("shows the switch and the state, and keeps the rest under Details", () => {
    const off = firstView(row(server()));
    expect(off).toContain('role="switch"');
    expect(off).toContain(">Off</label>");
    expect(off.match(/<button/g)).toBeNull();
    expect(off).not.toContain("mcp-test-s1");
    expect(firstView(row(server({ enabled: true, status: { connected: true, tools: [] } })))).toContain(">On</label>");
    for (const id of ["mcp-test-s1", "mcp-edit-s1", "mcp-remove-s1"]) expect(row(server())).toContain(id);
  });
});

describe("server rows: On runs the test first", () => {
  const failed = (s: McpServerPublic, error: string) => renderToStaticMarkup(<ServerRow s={s} onChanged={() => {}} onEdit={() => {}} initialOnFail={error} />);

  it("a failed switch to On is one red line with one fix, and the row stays Off", () => {
    const html = failed(server({ source: "kiro", command: "uvx" }), "spawn uvx ENOENT\n    at ChildProcess");
    expect(html).toContain('data-testid="mcp-on-error-s1"');
    expect(html).toContain("Could not switch on: spawn uvx ENOENT");
    expect(html).not.toContain("at ChildProcess");
    expect(html).toContain("Install uv, then switch it on again.");
    expect(firstView(html)).toContain(">Off</label>");
  });

  it("the fix follows the error, and never says to press a Connect button the row does not have", () => {
    expect(switchOnFix(server(), "HTTP 401 Unauthorized")).toBe("Under Your apps, open Details, press Edit this app, retype the key.");
    expect(switchOnFix(server(), "request timed out")).toBe("Check your internet connection, then switch it on again.");
    expect(switchOnFix(server(), "something else")).toBe("Open Details to check the setup, then switch it on again.");
    for (const e of ["ENOENT", "401", "timed out", "x", "fill in KEY"]) expect(switchOnFix(server(), e)).not.toContain("Connect");
  });

  it("no failure: no red line", () => {
    expect(row(server())).not.toContain("mcp-on-error-s1");
  });
});

describe("cards that share one preset share one Connect state", () => {
  const google = preset({ id: "google", env: [{ key: "GOOGLE_OAUTH_CLIENT_ID", label: "Client id", required: true }] });
  const apps = CONNECT_APPS.filter((a) => a.presetId === "google");
  const three = (op: Parameters<typeof PresetCard>[0]["op"]) =>
    apps.map((app) => renderToStaticMarkup(<PresetCard preset={google} app={app} server={undefined} onChanged={() => {}} op={op} onOp={() => {}} />));

  it("there are three such cards", () => {
    expect(apps.map((a) => a.id)).toEqual(["gmail", "google-drive", "calendar"]);
  });

  it("while one connects, all three wait: none can start a second server", () => {
    for (const html of three({ kind: "testing" })) expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Connecting…<\/button>/);
  });

  it("the form and a failure show only on the card that asked", () => {
    const forms = three({ kind: "form", card: "mcp-app-google-drive" });
    expect(forms.map((h) => h.includes("mcp-preset-field-GOOGLE_OAUTH_CLIENT_ID"))).toEqual([false, true, false]);
    const fails = three({ kind: "failed", error: "no", card: "mcp-app-calendar" });
    expect(fails.map((h) => h.includes('role="alert"'))).toEqual([false, false, true]);
    // The other two offer Connect again, with no false red line.
    expect(fails[0]).toContain('data-testid="mcp-app-gmail-connect"');
  });
});

describe("Yes on the import line: one id is added once", () => {
  const base = { referencedBy: 0, inSettings: true, variants: 1, alreadyAdded: false, disabledInSource: false, warnings: [] as string[], transport: "stdio" as const, command: "x", args: [], envKeys: [], headerKeys: [] };
  const scan = (source: "kiro" | "claude", ids: string[]): McpImportResult => ({
    source,
    dryRun: true,
    files: ["f"],
    found: ids.map((id) => ({ ...base, id, name: id, from: source === "kiro" ? "~/.kiro/settings/mcp.json" : "~/.claude.json" })),
    conflicts: [],
  });
  const both = [scan("kiro", ["mail", "files"]), scan("claude", ["files", "notes"])];

  it("the same id in Kiro and Claude Code is counted and sent for the first tool only", () => {
    expect(importPlan(both)).toEqual([
      { source: "kiro", ids: ["mail", "files"], total: 2 },
      { source: "claude", ids: ["notes"], total: 2 },
    ]);
    expect(importFoundAll(both)).toEqual([
      { source: "kiro", fresh: 2, total: 2 },
      { source: "claude", fresh: 1, total: 2 },
    ]);
    // So the line says 3, which is what Yes can add.
    expect(importLineText({ kind: "done", found: importFoundAll(both) })).toBe("Found 3 apps already set up in Kiro and Claude Code. Add them here?");
  });

  it("adds each tool's ids and reports the total", async () => {
    const sent: string[] = [];
    const r = await runImportPlan(importPlan(both), async (source, ids) => {
      sent.push(`${source}:${ids.join(",")}`);
      return ids.length;
    });
    expect(sent).toEqual(["kiro:mail,files", "claude:notes"]);
    expect(r).toEqual({ added: 3 });
    expect(importDoneText(r.added, r.failure)).toBe("Added 3, switched off. Switch on the ones you want below.");
  });

  it("a failure on the second tool still reports what the first one added", async () => {
    const r = await runImportPlan(importPlan(both), async (source, ids) => {
      if (source === "claude") throw new Error("could not read the file");
      return ids.length;
    });
    expect(r).toEqual({ added: 2, failure: "could not read the file" });
    expect(importDoneText(r.added, r.failure)).toBe("Added 2, switched off. Switch on the ones you want below. Could not add the rest: could not read the file. Press Look again.");
    expect(importDoneText(0, "no")).toBe("Nothing was added. Could not add the rest: no. Press Look again.");
  });

  it("a tool with nothing new is not called", async () => {
    const sent: string[] = [];
    await runImportPlan(importPlan([scan("kiro", ["a"]), scan("claude", ["a"])]), async (source, ids) => {
      sent.push(source);
      return ids.length;
    });
    expect(sent).toEqual(["kiro"]);
  });
});

describe("the import line counts", () => {
  it("importFound: what can still be added, and everything found", () => {
    const base = { referencedBy: 0, inSettings: true, variants: 1, from: "~/.claude.json", disabledInSource: false, warnings: [] as string[], transport: "stdio" as const, command: "x", args: [], envKeys: [], headerKeys: [] };
    const found = importFound({
      source: "claude",
      dryRun: true,
      files: ["~/.claude.json"],
      found: [
        { ...base, id: "a", name: "A", alreadyAdded: true },
        { ...base, id: "b", name: "B", alreadyAdded: false },
        { ...base, id: "c", name: "C", alreadyAdded: false, error: "bad" },
      ],
      conflicts: [{ id: "a", reason: "exists" }],
    });
    expect(found).toEqual({ source: "claude", fresh: 1, total: 3 });
  });
});

describe("server rows: used by", () => {
  it("names the agents, or warns when an enabled server reaches none", () => {
    expect(usageText(server())).toBeUndefined();
    expect(usageText(server({ usedBy: ["general", "coder"] }))).toEqual({ text: "Used by: general, coder", warn: false });
    expect(usageText(server({ usedBy: [] }))?.warn).toBe(false);
    const warn = usageText(server({ usedBy: [], enabled: true }))!;
    expect(warn.warn).toBe(true);
    expect(warn.text).toBe("On, but no agent may use it yet, so no chat can reach it.");
    const html = row(server({ usedBy: [], enabled: true }));
    expect(html).toContain('data-testid="mcp-add-default-s1"');
    expect(html).toContain("On, but no agent may use it yet");
  });

  it("offers the default agent (checked) before enabling, only while it does not use the server", () => {
    const off = row(server({ usedBy: [] }));
    expect(off).toMatch(/data-testid="mcp-default-agent-s1"[^>]*checked=""|checked=""[^>]*data-testid="mcp-default-agent-s1"/);
    expect(off).toContain("Let the default agent use it");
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

  it("a server that only launches the same program is never the card's own server", () => {
    const p = bare();
    const imported = server({ id: "my-tool-mcp", command: "my-tool-mcp", source: "kiro" });
    expect(presetServer(p, [imported])).toBeUndefined();
    expect(presetLookalike(p, [imported])?.id).toBe("my-tool-mcp");
    // The preset's own server wins, and then nothing is a look-alike.
    const own = server({ id: "own", preset: "my-tool" });
    expect(presetServer(p, [imported, own])?.id).toBe("own");
    expect(presetLookalike(p, [imported, own])).toBeUndefined();
    // A server made from ANOTHER preset is not a look-alike either.
    expect(presetLookalike(p, [server({ id: "x", command: "my-tool-mcp", preset: "other" })])).toBeUndefined();
  });

  it("the card for a look-alike says Already added, see Your apps: no Connect, no form, no tick", () => {
    const imported = server({ id: "my-tool-mcp", command: "my-tool-mcp", source: "kiro", enabled: true, status: { connected: true, tools: [] } });
    const p = bare({ env: [{ key: "API_KEY", label: "Key", required: true }] });
    const html = renderToStaticMarkup(<PresetCard preset={p} server={presetServer(p, [imported])} lookalike={presetLookalike(p, [imported]) !== undefined} onChanged={() => {}} />);
    expect(html).toContain('data-state="already"');
    expect(html).toContain("Already added, see Your apps");
    expect(firstView(html)).not.toContain("<button");
    expect(html).not.toContain("mcp-preset-field-");
    expect(html).not.toContain("✓ Connected");
    // Even an op left over from before cannot bring the form back.
    const forced = renderToStaticMarkup(<PresetCard preset={p} server={undefined} lookalike initialOp={{ kind: "form" }} onChanged={() => {}} />);
    expect(forced).toContain('data-state="already"');
    expect(forced).not.toContain("mcp-preset-field-");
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
