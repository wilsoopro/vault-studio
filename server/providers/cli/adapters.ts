/**
 * server/providers/cli/adapters.ts — the registry of agent-CLI adapters, in
 * the order Settings lists them.
 */
import type { CliId } from "../../../shared/types.js";
import type { CliAdapter } from "./types.js";
import { claudeAdapter } from "./claude.js";
import { antigravityAdapter } from "./antigravity.js";
import { codexAdapter } from "./codex.js";
import { kiroAdapter } from "./kiro.js";

/**
 * Agent CLIs Studio no longer drives but that may still be installed. They
 * still make model calls the server cannot meter, so a run that names one
 * from the CLI panel or a service stays budget-gated and charged under its
 * old engine id (server/argv-gate.ts agentCliEngine, cli-run.ts shellAgentEngine).
 */
export const RETIRED_AGENT_PROGRAMS: readonly { program: string; engineId: string }[] = [
  { program: "gemini", engineId: "gemini-cli" },
];

export const CLI_ADAPTERS: Readonly<Record<CliId, CliAdapter>> = {
  claude: claudeAdapter,
  antigravity: antigravityAdapter,
  codex: codexAdapter,
  kiro: kiroAdapter,
};
