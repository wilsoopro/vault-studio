/**
 * server/providers/cli/adapters.ts — the registry of agent-CLI adapters, in
 * the order Settings lists them.
 */
import type { CliId } from "../../../shared/types.js";
import type { CliAdapter } from "./types.js";
import { claudeAdapter } from "./claude.js";
import { geminiAdapter } from "./gemini.js";
import { antigravityAdapter } from "./antigravity.js";
import { codexAdapter } from "./codex.js";
import { kiroAdapter } from "./kiro.js";

export const CLI_ADAPTERS: Readonly<Record<CliId, CliAdapter>> = {
  claude: claudeAdapter,
  gemini: geminiAdapter,
  antigravity: antigravityAdapter,
  codex: codexAdapter,
  kiro: kiroAdapter,
};
