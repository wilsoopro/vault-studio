import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadAgents, BUILTIN_AGENTS } from "./loader.js";

let home: string;
let agentsDir: string;
let kiroDir: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-agents-"));
  agentsDir = path.join(home, "agents");
  kiroDir = path.join(home, "kiro-agents");
  fs.mkdirSync(agentsDir, { recursive: true });
  fs.mkdirSync(kiroDir, { recursive: true });
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

describe("loadAgents", () => {
  it("ships the three built-ins plus the spec agent when nothing else is present", () => {
    const agents = loadAgents({ agentsDir, kiroDir: null });
    expect(agents.map((a) => a.name).sort()).toEqual(["coder", "general", "reviewer", "spec"]);
    expect(agents[0]!.name).toBe("general");
    expect(BUILTIN_AGENTS.length).toBe(3);
  });

  it("lets a user agent override a built-in by name", () => {
    fs.writeFileSync(
      path.join(agentsDir, "coder.json"),
      JSON.stringify({ name: "coder", description: "my coder", systemPrompt: "custom" }),
    );
    const agents = loadAgents({ agentsDir, kiroDir: null });
    const coder = agents.find((a) => a.name === "coder")!;
    expect(coder.description).toBe("my coder");
    expect(coder.systemPrompt).toBe("custom");
  });

  it("imports a Kiro-format agent (prompt -> systemPrompt), read-only", () => {
    fs.writeFileSync(
      path.join(kiroDir, "kagent.json"),
      JSON.stringify({ name: "kiro-helper", description: "k", prompt: "kiro system prompt" }),
    );
    const agents = loadAgents({ agentsDir, kiroDir });
    const k = agents.find((a) => a.name === "kiro-helper");
    expect(k).toBeDefined();
    expect(k!.systemPrompt).toBe("kiro system prompt");
  });

  it("ignores invalid json files without throwing", () => {
    fs.writeFileSync(path.join(agentsDir, "broken.json"), "{ not valid");
    const agents = loadAgents({ agentsDir, kiroDir: null });
    expect(agents.length).toBe(4);
  });
});
