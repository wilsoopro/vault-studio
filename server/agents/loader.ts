/**
 * server/agents/loader.ts — assemble the available agents.
 *
 * Sources, in increasing precedence:
 *  1. three shipped built-ins (general, coder, reviewer), plus the `spec`
 *     agent the Spec Builder uses (prompt built at load time),
 *  2. best-effort, read-only import of Kiro-format agents (~/.kiro/agents/*.json),
 *  3. the user's own agents ($VAULT_STUDIO_HOME/agents/*.json).
 *
 * A later source with the same name overrides an earlier one. Nothing is ever
 * written back to the Kiro directory — the import is read-only.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AgentSpecSchema, DEFAULT_AGENT_NAME, type AgentSpec } from "../../shared/types.js";
import { SPEC_AGENT_NAME, loadSpecSystemPrompt } from "../specs/agent.js";

/**
 * S6: the agent a new chat uses when none is picked (DEFAULT_AGENT_NAME,
 * shared with the web). loadAgents keeps the built-ins' insertion order, so
 * it is also `agents[0]` (what the chat UI and POST /api/chat fall back to).
 */
export { DEFAULT_AGENT_NAME };

/** Three built-in example agents. Approval modes stay conservative. */
export const BUILTIN_AGENTS: AgentSpec[] = [
  AgentSpecSchema.parse({
    name: "general",
    description: "A general-purpose assistant with read tools.",
    systemPrompt: "You are a helpful, concise general-purpose assistant.",
    tools: ["read_file", "list_dir", "glob", "grep", "web_fetch", "todo", "memory"],
    approvalMode: "trust-reads",
  }),
  AgentSpecSchema.parse({
    name: "coder",
    description: "A coding agent that can read, write and run code.",
    systemPrompt: "You are a careful software engineer. Read before you write; keep diffs small.",
    tools: ["read_file", "write_file", "edit_file", "list_dir", "glob", "grep", "shell", "todo", "memory"],
    approvalMode: "ask",
  }),
  AgentSpecSchema.parse({
    name: "reviewer",
    description: "A read-only code reviewer.",
    systemPrompt: "You review code for correctness, security and clarity. You do not modify files.",
    tools: ["read_file", "list_dir", "glob", "grep"],
    approvalMode: "trust-reads",
  }),
];

/**
 * Specs: the built-in `spec` agent the Spec Builder's sessions use. Its
 * system prompt is the spec-workflow method (server/specs/agent.ts), built
 * when the agents are loaded. File tools only, no shell: it writes the three
 * spec docs and .spec-state.json. "trust-reads" keeps reads silent while
 * every write still goes through the normal approval card.
 */
export function specAgent(): AgentSpec {
  return AgentSpecSchema.parse({
    name: SPEC_AGENT_NAME,
    description: "Writes a spec (requirements.md, design.md, tasks.md) one reviewed phase at a time.",
    systemPrompt: loadSpecSystemPrompt(),
    tools: ["read_file", "write_file", "edit_file", "list_dir", "glob", "grep", "todo", "memory"],
    approvalMode: "trust-reads",
  });
}

function readJsonFiles(dir: string): { file: string; data: unknown }[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return []; // dir absent -> no agents from this source
  }
  const out: { file: string; data: unknown }[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    try {
      out.push({ file: name, data: JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) });
    } catch {
      // Skip an unreadable/invalid file rather than failing the whole load.
    }
  }
  return out;
}

/** Map a Kiro-format agent object to our AgentSpec (best effort). */
function fromKiro(data: unknown): AgentSpec | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const o = data as Record<string, unknown>;
  const name = typeof o["name"] === "string" ? (o["name"] as string) : undefined;
  if (!name) return undefined;
  // Kiro specs use `prompt` for the system prompt; tools may be an object map.
  const systemPrompt =
    typeof o["prompt"] === "string"
      ? (o["prompt"] as string)
      : typeof o["systemPrompt"] === "string"
        ? (o["systemPrompt"] as string)
        : "";
  const tools = Array.isArray(o["tools"]) ? (o["tools"] as unknown[]).filter((t): t is string => typeof t === "string") : undefined;
  const parsed = AgentSpecSchema.safeParse({
    name,
    description: typeof o["description"] === "string" ? o["description"] : "",
    systemPrompt,
    ...(tools ? { tools } : {}),
    ...(typeof o["model"] === "string" ? { model: o["model"] } : {}),
  });
  return parsed.success ? parsed.data : undefined;
}

export interface LoadAgentsOptions {
  /** $VAULT_STUDIO_HOME/agents directory. */
  agentsDir: string;
  /** Kiro agents directory; defaults to ~/.kiro/agents. Pass null to skip. */
  kiroDir?: string | null;
}

export function loadAgents(opts: LoadAgentsOptions): AgentSpec[] {
  const byName = new Map<string, AgentSpec>();

  // 1. built-ins
  for (const a of BUILTIN_AGENTS) byName.set(a.name, a);
  // Specs: after the three, so `general` stays agents[0] (the default).
  const spec = specAgent();
  byName.set(spec.name, spec);

  // 2. Kiro import (read-only, best effort)
  const kiroDir = opts.kiroDir === undefined ? path.join(os.homedir(), ".kiro", "agents") : opts.kiroDir;
  if (kiroDir) {
    for (const { data } of readJsonFiles(kiroDir)) {
      const spec = fromKiro(data);
      if (spec) byName.set(spec.name, spec);
    }
  }

  // 3. user agents (highest precedence)
  for (const { data } of readJsonFiles(opts.agentsDir)) {
    const parsed = AgentSpecSchema.safeParse(data);
    if (parsed.success) byName.set(parsed.data.name, parsed.data);
  }

  return [...byName.values()];
}

/** Only simple agent names map to a file; keeps writes inside agentsDir. */
const AGENT_NAME_RE = /^[A-Za-z0-9._-]+$/;

/**
 * Persist a user agent spec to $VAULT_STUDIO_HOME/agents/<name>.json. The spec
 * is validated and the name is checked so it cannot escape the agents dir.
 * Built-in names are allowed (the saved file then overrides the built-in).
 */
export function saveUserAgent(agentsDir: string, spec: AgentSpec): AgentSpec {
  const parsed = AgentSpecSchema.parse(spec);
  if (!AGENT_NAME_RE.test(parsed.name)) {
    throw new Error(`invalid agent name: ${parsed.name}`);
  }
  fs.mkdirSync(agentsDir, { recursive: true });
  fs.writeFileSync(path.join(agentsDir, `${parsed.name}.json`), JSON.stringify(parsed, null, 2), "utf8");
  return parsed;
}

/** Delete a user agent file. Returns true if a file was removed. */
export function deleteUserAgent(agentsDir: string, name: string): boolean {
  if (!AGENT_NAME_RE.test(name)) throw new Error(`invalid agent name: ${name}`);
  const file = path.join(agentsDir, `${name}.json`);
  if (!fs.existsSync(file)) return false;
  fs.rmSync(file);
  return true;
}
