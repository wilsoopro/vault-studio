/**
 * server/approval/delegation.ts — the ceiling a delegated (child) agent run
 * inherits from its parent. A child may never hold more than the parent did:
 *   - tools: intersection of the built-in allowlists (omitted = all);
 *   - MCP servers: intersection of the server allow lists ("*" = all);
 *   - approval mode: the stricter of parent-effective and child modes, and a
 *     delegated run never inherits an interactive YOLO grant (it is capped at
 *     "trust", and runChat's `delegated` flag makes the engine ignore YOLO);
 *   - cancellation and deadline: the child stops when the parent aborts or the
 *     parent's wall-clock deadline passes.
 */
import type { AgentSpec, ApprovalMode } from "../../shared/types.js";

/** What the parent run hands to a delegated spawn. */
export interface DelegationScope {
  parent: AgentSpec;
  /** The mode the parent's call was decided under (effective, incl. YOLO). */
  approvalMode: ApprovalMode;
  signal?: AbortSignal;
  /** Epoch ms after which the parent (and so the child) must stop. */
  deadlineAt?: number;
}

export interface ChildRun {
  agent: AgentSpec;
  approvalMode: ApprovalMode;
  signal?: AbortSignal;
  deadlineAt?: number;
}

const RANK: Record<ApprovalMode, number> = { ask: 0, "trust-reads": 1, trust: 2, yolo: 3 };

/** The stricter (lower-privilege) of two modes. */
export function stricterMode(a: ApprovalMode, b: ApprovalMode): ApprovalMode {
  return RANK[a] <= RANK[b] ? a : b;
}

function intersectTools(parent?: string[], child?: string[]): string[] | undefined {
  if (!parent) return child;
  if (!child) return [...parent];
  return child.filter((t) => parent.includes(t));
}

function intersectServers(parent?: string[], child?: string[]): string[] {
  const p = parent ?? [];
  const c = child ?? [];
  if (p.includes("*")) return [...c];
  if (c.includes("*")) return [...p];
  return c.filter((s) => p.includes(s));
}

/**
 * True when the agent narrows the tool set: an explicit built-in `tools` list
 * or an MCP server list other than "*". Omitted `tools` = all; omitted
 * `mcpServers` = no MCP tools via our registry (a CLI's own MCP is not ours).
 * Used to refuse providers (external agent CLIs) that cannot enforce it.
 */
export function agentRestrictsTools(agent: AgentSpec): boolean {
  return agent.tools !== undefined || (agent.mcpServers !== undefined && !agent.mcpServers.includes("*"));
}

export function deriveChildRun(scope: DelegationScope, child: AgentSpec): ChildRun {
  const capped = stricterMode(scope.approvalMode, "trust"); // never inherit YOLO
  return {
    agent: {
      ...child,
      tools: intersectTools(scope.parent.tools, child.tools) ?? undefined,
      mcpServers: intersectServers(scope.parent.mcpServers, child.mcpServers),
    } as AgentSpec,
    approvalMode: stricterMode(capped, child.approvalMode),
    ...(scope.signal ? { signal: scope.signal } : {}),
    ...(scope.deadlineAt !== undefined ? { deadlineAt: scope.deadlineAt } : {}),
  };
}
