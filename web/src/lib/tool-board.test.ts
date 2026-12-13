import { describe, it, expect } from "vitest";
import type { CliStatus, McpServerPublic } from "@shared/types";
import type { AwsStatus, PublicConfig } from "../api/client";
import { apiProviderTile, bedrockTile, cliTile, extraTiles, mcpTile, plainStatus, rowAction, CLI_TILES, EXTRA_TILES, PLAIN_GROUPS } from "./tool-board";
import { checkClis, onCliStatus, publishCliRow } from "./cli-status";

const meta = CLI_TILES[0]!;
function cli(over: Partial<CliStatus>): CliStatus {
  return { id: "claude", label: "Claude Code", binary: "claude", installed: true, auth: "unknown", loginHint: "", installHint: "", engineEnabled: false, chatEnabled: false, useOwnConfig: false, ...over } as CliStatus;
}
function cfg(providers: PublicConfig["providers"]): PublicConfig {
  return { providers, defaultProvider: Object.keys(providers)[0] ?? "", defaultModel: null } as unknown as PublicConfig;
}

describe("cliTile", () => {
  it("not checked yet: no Install or Sign in offered", () => {
    const t = cliTile(meta, undefined, false, false);
    expect(t.status.label).toBe("Not checked");
    expect(t.install).toBeUndefined();
    expect(t.signIn).toBeUndefined();
  });
  it("not installed: offers Install, not Sign in", () => {
    const t = cliTile(meta, cli({ installed: false }), false, false);
    expect(t.status.label).toBe("Not installed");
    expect(t.install).toBe("cli");
    expect(t.signIn).toBeUndefined();
  });
  it("installed, login unknown or needed: offers Sign in", () => {
    expect(cliTile(meta, cli({ auth: "unknown" }), false, false).signIn).toBe("claude");
    const t = cliTile(meta, cli({ auth: "login-needed" }), false, false);
    expect(t.status).toEqual({ label: "Sign-in needed", tone: "warn" });
    expect(t.signIn).toBe("claude");
  });
  it("logged in: no Sign in; facts show version and chat use", () => {
    const t = cliTile(meta, cli({ auth: "ok", version: "2.1.0", chatEnabled: true }), false, false);
    expect(t.status.tone).toBe("ok");
    expect(t.signIn).toBeUndefined();
    expect(t.facts).toEqual(["2.1.0", "Used for chat"]);
  });
  it("a failed check never offers Install", () => {
    expect(cliTile(meta, cli({ installed: false }), false, true).install).toBeUndefined();
  });
});

describe("the Connections list's words", () => {
  it("names the two groups plainly", () => {
    expect(PLAIN_GROUPS.clis).toBe("AI tools on this computer");
    expect(PLAIN_GROUPS.models).toBe("AI services with a key");
  });

  it("the connected-apps tile is named Apps, as Settings names the page it opens", () => {
    expect(mcpTile(undefined, false).name).toBe("Apps");
  });

  it.each([
    ["Not checked", "Not checked"],
    ["Not installed", "Not installed"],
    ["Signed in", "Ready"],
    ["Model list loads", "Ready"],
    ["Sign-in needed", "Needs sign-in"],
    ["Installed, sign-in not checked", "Not tested yet"],
    ["Saved · not tested", "Not tested yet"],
    // Honest states with no shorter word stay as they are.
    ["Checking", "Checking"],
    ["Check unavailable", "Check unavailable"],
    ["Test failed", "Test failed"],
  ])("%s reads %s", (label, plain) => {
    expect(plainStatus({ label, tone: "neutral" })).toEqual({ label: plain, tone: "neutral" });
  });

  it("keeps the tone, so Ready is only ever said of a passed check", () => {
    expect(plainStatus(cliTile(meta, cli({ auth: "ok" }), false, false).status)).toEqual({ label: "Ready", tone: "ok" });
    expect(plainStatus(cliTile(meta, cli({ auth: "unknown" }), false, false).status)).toEqual({ label: "Not tested yet", tone: "neutral" });
    expect(plainStatus(cliTile(meta, cli({ auth: "login-needed" }), false, false).status)).toEqual({ label: "Needs sign-in", tone: "warn" });
  });

  it("one button per row: Install, else Sign in, else Set up (Open for a page)", () => {
    expect(rowAction(cliTile(meta, cli({ installed: false }), false, false))).toEqual({ kind: "install", label: "Install" });
    expect(rowAction(cliTile(meta, cli({ auth: "login-needed" }), false, false))).toEqual({ kind: "signin", label: "Sign in" });
    expect(rowAction(cliTile(meta, cli({ auth: "ok" }), false, false))).toEqual({ kind: "open", label: "Set up" });
    expect(rowAction(cliTile(meta, undefined, false, false))).toEqual({ kind: "open", label: "Set up" });
    expect(rowAction(EXTRA_TILES.find((t) => t.id === "userscripts")!)).toEqual({ kind: "open", label: "Open" });
  });
});

describe("model tiles", () => {
  const aws: AwsStatus = { cli: { installed: true, version: "aws-cli/2.17.0" }, configFile: "found", profiles: ["default", "vault-bedrock"] };
  it("Bedrock: not set up, then saved-not-tested, then the test result; saved never means working", () => {
    expect(bedrockTile(cfg({}), aws, false, {}, false).status.label).toBe("Not set up");
    const c = cfg({ bedrock: { type: "bedrock", profile: "vault-bedrock", hasApiKey: false } });
    const t = bedrockTile(c, aws, false, {}, false);
    expect(t.status.label).toBe("Saved · not tested");
    expect(t.facts).toEqual(["aws-cli/2.17.0", "2 AWS profiles", "bedrock: vault-bedrock"]);
    expect(bedrockTile(c, aws, false, { bedrock: { ok: true } }, false).status).toEqual({ label: "Model list loads", tone: "ok" });
    expect(bedrockTile(c, aws, false, { bedrock: { ok: false } }, false).status.label).toBe("Test failed");
  });
  it("Bedrock: offers the AWS CLI install page only when the AWS CLI is missing", () => {
    expect(bedrockTile(cfg({}), aws, false, {}, false).install).toBeUndefined();
    const missing = bedrockTile(cfg({}), { ...aws, cli: { installed: false } }, false, {}, false);
    expect(missing.install).toBe("aws");
    expect(missing.facts[0]).toBe("AWS CLI not found");
  });
  it("Anthropic API says it is not Claude Code, and never shows a key value", () => {
    const t = apiProviderTile(cfg({ anthropic: { type: "anthropic", hasApiKey: true } }), "anthropic", {}, false);
    expect(t.blurb).toMatch(/not Claude Code/);
    expect(t.facts).toEqual(["anthropic: key saved"]);
  });
});

describe("mcpTile", () => {
  const s = (over: Partial<McpServerPublic>): McpServerPublic => ({ id: "x", name: "x", transport: "stdio", args: [], envKeys: [], headerKeys: [], enabled: false, builds: false, missing: [], status: { connected: false, tools: [] }, ...over }) as McpServerPublic;
  it("counts added / on / connected / needing values", () => {
    expect(mcpTile(undefined, false).status.label).toBe("Not checked");
    expect(mcpTile([], false).status.label).toBe("None added");
    const t = mcpTile([s({ enabled: true, status: { connected: true, tools: [] } }), s({ id: "y", missing: ["TOKEN"] })], false);
    expect(t.status).toEqual({ label: "1 connected", tone: "ok" });
    expect(t.facts).toEqual(["2 added", "1 on", "1 need values"]);
    expect(mcpTile([s({ enabled: true })], false).status.label).toBe("On · not connected");
  });
  it("extras open their existing pages", () => {
    expect(EXTRA_TILES.map((t) => t.target.kind)).toEqual(["skills", "slacker", "userscripts"]);
  });
  it("the Site Decoder tile shows only when its program is on this computer", () => {
    expect(extraTiles(true).map((t) => t.id)).toEqual(["skills", "slacker", "userscripts"]);
    expect(extraTiles(false).map((t) => t.id)).toEqual(["skills", "userscripts"]);
  });
});

describe("shared CLI check", () => {
  it("joins a check in flight, then probes again next time, and tells every listener", async () => {
    let calls = 0;
    let release!: (v: CliStatus[]) => void;
    const fetcher = () => { calls++; return new Promise<CliStatus[]>((r) => { release = r; }); };
    const heard: number[] = [];
    const off = onCliStatus((l) => heard.push(l.length));
    const a = checkClis(fetcher);
    const b = checkClis(fetcher);
    expect(calls).toBe(1);
    release([cli({})]);
    expect(await a).toEqual(await b);
    expect(heard).toEqual([1]);
    const c = checkClis(async () => { calls++; return []; });
    await c;
    expect(calls).toBe(2);
    publishCliRow(cli({ chatEnabled: true }), [cli({})]);
    expect(heard).toEqual([1, 0, 1]);
    off();
  });
});

describe("mcpTile: Import from Kiro shortcut", () => {
  it("offers a second button that lands on the MCP import panel", () => {
    const t = mcpTile(undefined, false);
    expect(t.extra).toEqual({ label: "Import from Kiro", target: { kind: "mcp", action: "import" } });
    expect(t.target).toEqual({ kind: "mcp" });
  });
});
