/**
 * web/src/lib/agent-fit.ts — which agents can run on which provider (design
 * 2026-12-11, D13). An agent CLI (Kiro, Claude Code, Antigravity, Codex) runs
 * its own tools, so the server refuses an agent that limits tools or MCP
 * servers there. The agent menu greys such an agent with the reason instead of
 * letting it be picked and then swapped back, and a provider switch moves the
 * chat to the unrestricted "cli" agent and says so.
 */
import type { AgentSpec } from "@shared/types";

/** Enough of a provider's config to tell whether it runs its own tools. */
export interface ProviderKind {
  type: string;
  cli?: string;
}

export function runsOwnTools(pc: ProviderKind | undefined): boolean {
  return pc?.type === "cli";
}

/** The agent limits tools or MCP servers (an omitted list means "all"). */
export function agentLimitsTools(a: AgentSpec): boolean {
  return a.tools !== undefined || (a.mcpServers !== undefined && !a.mcpServers.includes("*"));
}

export type AgentFit = { ok: true } | { ok: false; reason: string };

/** Can this agent run on that provider? `providerLabel` names it in the reason. */
export function agentFit(agent: AgentSpec, pc: ProviderKind | undefined, providerLabel: string): AgentFit {
  if (runsOwnTools(pc) && agentLimitsTools(agent)) {
    return { ok: false, reason: `${providerLabel} runs its own tools, so this agent's tool limits cannot apply.` };
  }
  return { ok: true };
}

/**
 * The agent a chat should use on this provider: the current one when it fits,
 * else the unrestricted "cli" agent when one exists (the setup wizard and the
 * transcript's CLI banner create it), else the current one unchanged (the
 * server then explains the refusal on send).
 */
export function agentForProvider(agents: readonly AgentSpec[], pc: ProviderKind | undefined, current: string | undefined): string | undefined {
  if (!runsOwnTools(pc)) return current;
  const cli = agents.find((a) => a.name === "cli" && !agentLimitsTools(a));
  if (!cli) return current;
  const spec = agents.find((a) => a.name === current);
  return !spec || agentLimitsTools(spec) ? cli.name : current;
}

/** The tool count on an agent row: "7 tools", "no tools", "all tools", or the CLI's own. */
export function toolsLabel(agent: AgentSpec, pc: ProviderKind | undefined): string {
  if (agent.tools === undefined) return runsOwnTools(pc) ? "CLI's own tools" : "all tools";
  if (agent.tools.length === 0) return "no tools";
  return agent.tools.length === 1 ? "1 tool" : `${agent.tools.length} tools`;
}
