/**
 * shared/mcp-known.ts — one-line, plain-language descriptions for MCP server
 * names people commonly have in their Kiro configuration (wave 9). Shown in
 * Settings > MCP's "Import from Kiro" checklist so a non-technical owner can
 * tell what each server does before switching it on.
 *
 * Keep each line short and generic: this repo is open source, so no internal
 * endpoint, host name, account id or token may appear here (the leak scan in
 * `npm test` enforces part of that).
 */

/** Server name (as Kiro names it) -> what it does, in plain words. */
export const KNOWN_MCP_DESCRIPTIONS: Readonly<Record<string, string>> = {
  "kirocrew-core": "Kiro Crew's main toolbox: chat history, memory, artifacts, notifications and sub-agents.",
  "kirocrew-cron": "Kiro Crew's scheduler: create, list and run timed jobs.",
  "kirocrew-dashboard": "Kiro Crew's dashboard: read and update what the dashboard shows.",
  "kirocrew-work": "Kiro Crew's work tracker: tasks and progress for longer jobs.",
  "kirocrew-aim": "Kiro Crew's agent manager: install and update agents and their skills.",
  "playwright-mcp": "Drives a web browser: open pages, click, type and take screenshots.",
  github: "GitHub: read repositories, issues and pull requests.",
};

/** Shown when a server name is not in the list above. */
export const UNKNOWN_MCP_DESCRIPTION = "No description yet";

/** The plain description for a server name (case-insensitive), or "No description yet". */
export function describeMcpServer(name: string): string {
  return KNOWN_MCP_DESCRIPTIONS[name] ?? KNOWN_MCP_DESCRIPTIONS[name.toLowerCase()] ?? UNKNOWN_MCP_DESCRIPTION;
}

/**
 * The program a stdio launch command runs: the last path part without a
 * Windows extension (`/x/y/my-tool-mcp` -> `my-tool-mcp`, `my-tool-mcp.exe` ->
 * `my-tool-mcp`). Undefined for generic launchers (npx, uvx, uv, node, python)
 * whose program is in the arguments, so they never match a preset by name.
 * One copy for the server (`installed` flag) and the web (dedup).
 */
export function programOf(command: string | undefined): string | undefined {
  if (!command) return undefined;
  const name = (command.split(/[\\/]/).pop() ?? command).replace(/\.(exe|cmd|bat)$/i, "");
  return name && !["npx", "uvx", "uv", "node", "python", "python3"].includes(name) ? name : undefined;
}
