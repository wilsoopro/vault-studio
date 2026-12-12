/**
 * web/src/lib/tool-board.ts — the tiles on Settings > Tools & connections,
 * built from facts only: a CLI check, the AWS check, the saved config and the
 * MCP server list. Saved settings never count as a working login, and a model
 * list never counts as a working chat (same rule as lib/connections.ts).
 * Pure functions, so the tests pin every status word.
 */
import type { CliId, CliStatus, McpServerPublic } from "@shared/types";
import type { AwsStatus, PublicConfig } from "../api/client";
import { connectionState, type ConnectionState } from "./connections";

export type ToolTarget =
  | { kind: "cli"; id: CliId }
  | { kind: "providers"; type?: "bedrock" | "anthropic" | "openai-compatible" }
  | { kind: "mcp"; action?: "import" }
  | { kind: "skills" }
  | { kind: "slacker" }
  | { kind: "userscripts" };

export interface ToolTile {
  id: string;
  name: string;
  /** One short line: what this is. */
  blurb: string;
  status: ConnectionState;
  /** Extra facts, each a few words (version, profile count, chat on). */
  facts: string[];
  /** Show the Install expander (command / official page). */
  install?: "cli" | "aws";
  /** Show the Sign in expander (the CLI's own login command). */
  signIn?: CliId;
  /** A second "Set up" style button: label + where it lands. */
  extra?: { label: string; target: ToolTarget };
  target: ToolTarget;
}

export const CLI_TILES: { id: CliId; name: string; blurb: string }[] = [
  { id: "claude", name: "Claude Code", blurb: "Claude in your terminal" },
  { id: "antigravity", name: "Antigravity CLI", blurb: "Google's coding tool, with your Google account" },
  { id: "kiro", name: "Kiro CLI", blurb: "Kiro in your terminal" },
  { id: "codex", name: "Codex CLI", blurb: "OpenAI's coding tool" },
];

/** A CLI tile. `checked` = a check has finished this visit. */
export function cliTile(meta: { id: CliId; name: string; blurb: string }, cli: CliStatus | undefined, checking: boolean, failed: boolean): ToolTile {
  const status = connectionState(cli, checking, failed);
  const facts: string[] = [];
  if (cli?.version) facts.push(cli.version);
  if (cli?.chatEnabled) facts.push("Used for chat");
  if (cli?.engineEnabled) facts.push("Used for builds");
  const tile: ToolTile = { ...meta, status, facts, target: { kind: "cli", id: meta.id } };
  if (cli && !cli.installed && !checking && !failed) tile.install = "cli";
  if (cli?.installed && cli.auth !== "ok") tile.signIn = meta.id;
  return tile;
}

type Providers = PublicConfig["providers"];
function ofType(providers: Providers | undefined, type: string): [string, Providers[string]][] {
  return Object.entries(providers ?? {}).filter(([, p]) => p.type === type);
}

/** Per-provider results from "Test" on this visit: true = model list loaded. */
export type ProviderTests = Record<string, { ok: boolean } | undefined>;

function providerStatus(names: string[], tests: ProviderTests, checking: boolean): ConnectionState {
  if (names.length === 0) return { label: "Not set up", tone: "neutral" };
  if (checking) return { label: "Checking", tone: "neutral" };
  const results = names.map((n) => tests[n]).filter(Boolean) as { ok: boolean }[];
  if (results.length === 0) return { label: "Saved · not tested", tone: "neutral" };
  if (results.some((r) => r.ok)) return { label: "Model list loads", tone: "ok" };
  return { label: "Test failed", tone: "warn" };
}

export function bedrockTile(config: PublicConfig | undefined, aws: AwsStatus | undefined, awsFailed: boolean, tests: ProviderTests, checking: boolean): ToolTile {
  const named = ofType(config?.providers, "bedrock");
  const facts: string[] = [];
  if (aws) {
    facts.push(aws.cli.installed ? (aws.cli.version ?? "AWS CLI found") : "AWS CLI not found");
    facts.push(aws.configFile === "found" ? `${aws.profiles.length} AWS profile${aws.profiles.length === 1 ? "" : "s"}` : "No AWS config file");
  } else if (awsFailed) facts.push("AWS check unavailable");
  for (const [n, p] of named) if (p.profile) facts.push(`${n}: ${p.profile}`);
  const tile: ToolTile = {
    id: "bedrock",
    name: "AWS Bedrock",
    blurb: "Models through your AWS profile",
    status: providerStatus(named.map(([n]) => n), tests, checking),
    facts,
    target: { kind: "providers", type: "bedrock" },
  };
  if (aws && !aws.cli.installed) tile.install = "aws";
  return tile;
}

export function apiProviderTile(config: PublicConfig | undefined, type: "anthropic" | "openai-compatible", tests: ProviderTests, checking: boolean): ToolTile {
  const named = ofType(config?.providers, type);
  const facts = named.map(([n, p]) => `${n}: ${p.hasApiKey ? "key saved" : type === "anthropic" ? "no key" : (p.baseURL ? "URL set" : "no URL")}`);
  return type === "anthropic"
    ? { id: "anthropic", name: "Anthropic API", blurb: "Claude with an API key (not Claude Code)", status: providerStatus(named.map(([n]) => n), tests, checking), facts, target: { kind: "providers", type } }
    : { id: "openai", name: "OpenAI / local", blurb: "OpenAI, Ollama, LM Studio, vLLM", status: providerStatus(named.map(([n]) => n), tests, checking), facts, target: { kind: "providers", type } };
}

export function mcpTile(servers: McpServerPublic[] | undefined, failed: boolean): ToolTile {
  let status: ConnectionState;
  const facts: string[] = [];
  if (failed) status = { label: "Check unavailable", tone: "warn" };
  else if (!servers) status = { label: "Not checked", tone: "neutral" };
  else if (servers.length === 0) status = { label: "None added", tone: "neutral" };
  else {
    const on = servers.filter((s) => s.enabled);
    const live = on.filter((s) => s.status.connected);
    facts.push(`${servers.length} added`, `${on.length} on`);
    const missing = servers.filter((s) => s.missing.length > 0).length;
    if (missing) facts.push(`${missing} need values`);
    status = live.length > 0 ? { label: `${live.length} connected`, tone: "ok" } : on.length > 0 ? { label: "On · not connected", tone: "warn" } : { label: "Added · all off", tone: "neutral" };
  }
  return {
    id: "mcp",
    name: "MCP tools",
    blurb: "Outlook, Google, Slack, AWS, GitHub",
    status,
    facts,
    target: { kind: "mcp" },
    // One click to the import checklist: the quickest way to add the servers Kiro already has.
    extra: { label: "Import from Kiro", target: { kind: "mcp", action: "import" } },
  };
}

/* ------------------------- the Connections page's list ------------------------- */

/** The group names on the Connections page (Settings keeps its own board titles). */
export const PLAIN_GROUPS = { clis: "AI tools on this computer", models: "AI services with a key", extras: "Other tools" } as const;

/** The longer status words, said the short way the Connections list uses. Words not listed are already plain. */
const PLAIN_STATUS: Record<string, string> = {
  "Signed in": "Ready",
  "Model list loads": "Ready",
  "Sign-in needed": "Needs sign-in",
  "Installed, sign-in not checked": "Not tested yet",
  "Saved · not tested": "Not tested yet",
};

/** Tile names said the way the Connections list and Settings say them. Names not listed are already plain. */
const PLAIN_NAMES: Record<string, string> = { "MCP tools": "Apps" };

/** A tile's name in the Connections list's words. */
export function plainName(name: string): string {
  return PLAIN_NAMES[name] ?? name;
}

/** A tile's status in the Connections list's words. The tone (and so the evidence rule) is unchanged. */
export function plainStatus(state: ConnectionState): ConnectionState {
  return { ...state, label: PLAIN_STATUS[state.label] ?? state.label };
}

export interface RowAction {
  kind: "install" | "signin" | "open";
  label: string;
}

/**
 * The ONE button a Connections row shows: the next step for that tool.
 * Install when it is missing, Sign in when it is installed but not signed
 * in, else Set up (Open for a page that only opens).
 */
export function rowAction(tile: Pick<ToolTile, "install" | "signIn" | "target">): RowAction {
  if (tile.install) return { kind: "install", label: "Install" };
  if (tile.signIn) return { kind: "signin", label: "Sign in" };
  return { kind: "open", label: tile.target.kind === "userscripts" ? "Open" : "Set up" };
}

/** The extras to show: the Site Decoder tile only when its program is on this computer. */
export function extraTiles(siteDecoder: boolean): ToolTile[] {
  return EXTRA_TILES.filter((t) => siteDecoder || t.id !== "slacker");
}

export const EXTRA_TILES: ToolTile[] = [
  { id: "skills", name: "Skills", blurb: "Reviewed SKILL.md folders", status: { label: "Open to manage", tone: "neutral" }, facts: [], target: { kind: "skills" } },
  { id: "slacker", name: "Site Decoder CLI", blurb: "The Site Decoder tab's CLI", status: { label: "Open to manage", tone: "neutral" }, facts: [], target: { kind: "slacker" } },
  { id: "userscripts", name: "Userscripts", blurb: "Tampermonkey scripts and capture", status: { label: "Open to manage", tone: "neutral" }, facts: [], target: { kind: "userscripts" } },
];
