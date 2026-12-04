/**
 * server/specs/agent.test.ts — the `spec` agent's prompt is the
 * spec-workflow method without its frontmatter or app-specific wording.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadSpecSystemPrompt, specPromptFromSource, SPEC_WORKFLOW_SOURCE } from "./agent.js";
import { loadAgents } from "../agents/loader.js";

describe("spec agent prompt", () => {
  const prompt = loadSpecSystemPrompt();

  it("drops the frontmatter and every Spec Builder app / KiroCrew / worker slot mention", () => {
    expect(prompt.startsWith("# Kiro Spec Workflow")).toBe(true);
    expect(prompt).not.toMatch(/^---/m);
    expect(prompt).not.toMatch(/spec builder app/i);
    expect(prompt).not.toMatch(/kiro ?crew/i);
    expect(prompt).not.toMatch(/worker slot/i);
    expect(prompt).toContain("You are acting as the **Kiro Spec agent**. You transform a");
  });

  it("keeps the method itself", () => {
    const src = fs.readFileSync(SPEC_WORKFLOW_SOURCE, "utf8");
    for (const heading of ["## Ground rules", "## Spec types", "## Structured state (`.spec-state.json`) — REQUIRED", "## Phase 1 — Requirements (`requirements.md`)", "## Phase 2 — Design (`design.md`)", "## Phase 3 — Tasks (`tasks.md`)"]) {
      expect(src).toContain(heading);
      expect(prompt).toContain(heading);
    }
    expect(prompt).toContain("WHEN <event> THE SYSTEM SHALL <response>");
  });

  it("strips CRLF frontmatter and other wording forms", () => {
    const out = specPromptFromSource("---\r\nname: x\r\n---\r\n\r\n# T\r\nRuns in a KiroCrew worker slot for the Spec Builder app.\r\n");
    expect(out.startsWith("# T\nRuns in a ")).toBe(true);
    expect(out).not.toMatch(/\r|---|kiro ?crew|worker slot|spec builder/i);
  });

  it("replaces the in-session Execution loop with this app's Builds-page handoff", () => {
    const out = prompt;
    expect(out).toContain("## Execution (handoff)");
    expect(out).toContain("You do NOT build.");
    expect(out).toContain("Builds page");
    expect(out).not.toContain("arms a bounded autonomous loop");
    expect(out).not.toContain("mark its checkbox");
  });
  it("falls back to a short prompt when the source is missing", () => {
    const p = loadSpecSystemPrompt(path.join(os.tmpdir(), "no-such-spec-workflow.md"));
    expect(p).toMatch(/Kiro Spec agent/);
  });

  it("is a built-in agent: file tools, no shell, trust-reads, after general", () => {
    const agents = loadAgents({ agentsDir: path.join(os.tmpdir(), "vs-no-agents-dir"), kiroDir: null });
    expect(agents[0]!.name).toBe("general");
    const spec = agents.find((a) => a.name === "spec")!;
    expect(spec.systemPrompt).toBe(prompt);
    expect(spec.tools).toEqual(["read_file", "write_file", "edit_file", "list_dir", "glob", "grep", "todo", "memory"]);
    expect(spec.tools).not.toContain("shell");
    expect(spec.approvalMode).toBe("trust-reads");
  });
});
