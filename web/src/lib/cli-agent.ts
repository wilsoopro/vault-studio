/**
 * web/src/lib/cli-agent.ts — the unrestricted agent an agent CLI chat needs.
 * Gemini, Kiro, Claude and Codex CLIs run their own tools, so Studio refuses
 * an agent with a tools/MCP restriction; this one has none. Created on demand
 * (the error card's "Switch to cli agent") when it does not exist yet.
 */
import type { AgentSpec } from "@shared/types";

export const CLI_AGENT_SPEC: AgentSpec = {
  name: "cli",
  description: "For Gemini, Kiro and Claude CLIs. The CLI uses its own tools and asks its own permissions.",
  systemPrompt: "You are a helpful, concise assistant.",
  approvalMode: "ask",
} as AgentSpec;
