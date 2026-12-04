/**
 * server/tools/registry.ts — the Tool contract and a simple registry.
 *
 * Each tool declares a JSON Schema for its args and a `readOnly` flag that the
 * approval engine uses (trust-reads auto-approves readOnly tools). Tools are
 * stateless objects; per-request state (sandbox, memory dir, todo list, the
 * subagent spawner, an injectable fetch) is passed in via ToolContext so the
 * registry itself holds no caller data.
 */
import type { Sandbox } from "./sandbox.js";
import type { MemoryStore } from "../memory/store.js";
import type { SandboxInfo } from "../builds/sandbox.js";
import type { DelegationScope } from "../approval/delegation.js";

/** Structured output of a tool run. */
export interface ToolOutput {
  result: string;
  isError?: boolean;
  /** Optional unified diff the orchestrator forwards as an SSE `diff` event. */
  diff?: { path: string; unified: string };
  /**
   * Fix3 (review W2 NEW 1): the `shell` tool ran the command WITHOUT an OS
   * sandbox (no bwrap). Forwarded on the SSE `tool_result` event and the saved
   * tool turn, so the card carries an "unconfined" badge.
   */
  unconfined?: boolean;
}

/** Per-request context handed to every tool run. */
export interface ToolContext {
  sandbox: Sandbox;
  /** Directory for the `memory` note store (inside the data home). */
  memoryDir: string;
  /**
   * Wave 5 (#14): the long-term memory store (<home>/memory.db) the `memory`
   * tool reads and writes, the same one the Memory view browses. Absent (a
   * bare test context): the tool reports that memory is not available.
   */
  memory?: MemoryStore;
  /**
   * Wave 5 review (M1): whether the `memory` tool may WRITE in this context.
   * Only the interactive chat context says "interactive" (the human there
   * approves each write card, see approval/engine.ts). Every other context —
   * subagents, automations, the Morning brief, the Calendar, builds — is
   * unattended, so absent (the default) means writes are refused.
   */
  memoryWrites?: "interactive" | "deny";
  /** Mutable per-session todo list for the `todo` tool. */
  todos: { items: { text: string; done: boolean }[] };
  /** Injectable fetch for `web_fetch` (tests pass a fake; defaults to guarded HTTP(S)). */
  fetchImpl?: typeof fetch;
  /**
   * Opt-in that lets `web_fetch` reach loopback/link-local/private hosts. OFF by
   * default so the tool cannot be steered into an SSRF (e.g. the cloud metadata
   * endpoint) by a bad model or injected content. An operator who genuinely
   * needs a private target sets this deliberately.
   */
  allowPrivateFetch?: boolean;
  /**
   * The run's cancellation/deadline signal. Tools that can block (shell, fetch)
   * should honour it; runChat also stops WAITING for a tool that ignores it.
   */
  signal?: AbortSignal;
  /** Optional spawner for `spawn_subagent`; absent means the tool is disabled. */
  spawnSubagent?: (agent: string, prompt: string, scope?: DelegationScope) => Promise<string>;
  /**
   * Fix2 (review W1 MAJOR 2): what the `shell` tool hides from a command.
   * HOME always points at a per-run scratch folder; when `sandbox()` reports
   * bwrap, the credential folders and the data home are masked too. Absent
   * (a bare test context): the scratch HOME only, against the real user home.
   */
  shellIsolation?: { dataHome?: string; userHome?: string; sandbox?: () => SandboxInfo };
}

export interface Tool {
  name: string;
  description: string;
  readOnly: boolean;
  inputSchema: Record<string, unknown>;
  /**
   * Wave 2 review (MAJOR 3): the MCP tool annotations the server declared,
   * kept as reported. Only `readOnlyHint` is read, and only by the Morning
   * brief's mail-tool allowlist (server/approval/outbound.ts); it never
   * changes `readOnly`, so it cannot widen what trust-reads auto-approves.
   */
  annotations?: { readOnlyHint?: boolean };
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutput>;
}

export class ToolRegistry {
  private tools = new Map<string, Tool>();

  register(tool: Tool): void {
    if (this.tools.has(tool.name)) {
      throw new Error(`tool already registered: ${tool.name}`);
    }
    this.tools.set(tool.name, tool);
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  /** Remove a tool (phase 3 item 8: a disabled / removed MCP server's tools). True if it existed. */
  unregister(name: string): boolean {
    return this.tools.delete(name);
  }

  list(): Tool[] {
    return [...this.tools.values()];
  }

  /** Names of all registered tools. */
  names(): string[] {
    return [...this.tools.keys()];
  }
}
