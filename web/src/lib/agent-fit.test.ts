/**
 * web/src/lib/agent-fit.test.ts — which agents run on which provider (model
 * picker design D13), with the five agents of the installed app.
 */
import { describe, expect, it } from "vitest";
import type { AgentSpec } from "@shared/types";
import { agentFit, agentForProvider, agentLimitsTools, runsOwnTools, toolsLabel } from "./agent-fit";

const agent = (name: string, tools?: string[], extra: Partial<AgentSpec> = {}): AgentSpec => ({
  name,
  description: "",
  systemPrompt: "",
  approvalMode: "ask",
  ...(tools ? { tools } : {}),
  ...extra,
});
const AGENTS: AgentSpec[] = [
  agent("general", ["a", "b", "c", "d", "e", "f", "g"]),
  agent("coder", ["a", "b", "c", "d", "e", "f", "g", "h", "i"]),
  agent("reviewer", ["a", "b", "c", "d"]),
  agent("spec", ["a", "b", "c", "d", "e", "f", "g", "h"]),
  agent("cli"),
];
const KIRO = { type: "cli", cli: "kiro" };
const MOCK = { type: "mock" };

describe("agent-fit", () => {
  it("an agent CLI runs its own tools, so an agent that limits tools does not fit it", () => {
    expect(runsOwnTools(KIRO)).toBe(true);
    expect(runsOwnTools(MOCK)).toBe(false);
    expect(runsOwnTools(undefined)).toBe(false);
    expect(agentFit(AGENTS[0]!, KIRO, "Kiro CLI")).toEqual({ ok: false, reason: "Kiro CLI runs its own tools, so this agent's tool limits cannot apply." });
    expect(agentFit(AGENTS[4]!, KIRO, "Kiro CLI")).toEqual({ ok: true });
    expect(agentFit(AGENTS[0]!, MOCK, "Mock")).toEqual({ ok: true });
    // An MCP allow list is a limit too; ["*"] is not.
    expect(agentLimitsTools(agent("x", undefined, { mcpServers: ["github"] }))).toBe(true);
    expect(agentLimitsTools(agent("x", undefined, { mcpServers: ["*"] }))).toBe(false);
  });

  it("a switch onto a CLI moves a limiting agent to 'cli', and leaves a fitting one", () => {
    expect(agentForProvider(AGENTS, KIRO, "coder")).toBe("cli");
    expect(agentForProvider(AGENTS, KIRO, "cli")).toBe("cli");
    expect(agentForProvider(AGENTS, KIRO, undefined)).toBe("cli");
    expect(agentForProvider(AGENTS, MOCK, "coder")).toBe("coder");
    // No unrestricted "cli" agent: nothing to move to.
    expect(agentForProvider(AGENTS.slice(0, 4), KIRO, "coder")).toBe("coder");
  });

  it("says how many tools an agent has", () => {
    expect(toolsLabel(AGENTS[0]!, MOCK)).toBe("7 tools");
    expect(toolsLabel(AGENTS[4]!, MOCK)).toBe("all tools");
    expect(toolsLabel(AGENTS[4]!, KIRO)).toBe("CLI's own tools");
    expect(toolsLabel(agent("none", []), MOCK)).toBe("no tools");
    expect(toolsLabel(agent("one", ["a"]), MOCK)).toBe("1 tool");
  });
});
