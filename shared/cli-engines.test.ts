/**
 * shared/cli-engines.test.ts — W1-B: the provider picker label for a `cli`
 * provider (unchanged unless the engine runs with the user's own config), the
 * kiro agent-name rule, and the toggle's provider marker.
 */
import { describe, expect, it } from "vitest";
import { CLI_AGENT_NAME_RE, CLI_TOGGLE_MANAGED, cliProviderLabel } from "./cli-engines.js";

describe("cliProviderLabel", () => {
  it("is the provider name unless own config is on", () => {
    expect(cliProviderLabel("mock", { type: "mock" }, {})).toBe("mock");
    expect(cliProviderLabel("kiro", { type: "cli", cli: "kiro" }, {})).toBe("kiro");
    expect(cliProviderLabel("kiro", { type: "cli", cli: "kiro" }, { kiro: { useOwnConfig: false, agentName: "gpu-coder" } })).toBe("kiro");
    expect(cliProviderLabel("kiro", undefined, { kiro: { useOwnConfig: true } })).toBe("kiro");
  });

  it("names the agent for kiro and says 'own agents & plugins' otherwise", () => {
    expect(cliProviderLabel("kiro", { type: "cli", cli: "kiro" }, { kiro: { useOwnConfig: true, agentName: "gpu-coder" } })).toBe("kiro-cli (agent: gpu-coder)");
    expect(cliProviderLabel("kiro", { type: "cli", cli: "kiro" }, { kiro: { useOwnConfig: true } })).toBe("kiro-cli (own agents & plugins)");
    expect(cliProviderLabel("claude", { type: "cli", cli: "claude" }, { claude: { useOwnConfig: true } })).toBe("claude (own agents & plugins)");
    // A hand-named provider keeps its own name.
    expect(cliProviderLabel("my-kiro", { type: "cli", cli: "kiro" }, { kiro: { useOwnConfig: true, agentName: "a" } })).toBe("my-kiro (agent: a)");
  });
});

describe("agent name + marker", () => {
  it("accepts only 1-64 of a-z 0-9 _ -", () => {
    for (const ok of ["gpu-coder", "a", "x_1", "a".repeat(64)]) expect(CLI_AGENT_NAME_RE.test(ok), ok).toBe(true);
    for (const bad of ["", "A", "../x", "a b", "a".repeat(65), "x;rm"]) expect(CLI_AGENT_NAME_RE.test(bad), bad).toBe(false);
    expect(CLI_TOGGLE_MANAGED).toBe("cli-toggle");
  });
});
