/**
 * server/mcp/allowlist.test.ts — phase 3 item 8: the per-agent MCP allow list
 * (AgentSpec.mcpServers) is ENFORCED in the chat loop. Only the listed
 * servers' tools are advertised to the model, and a call to an unlisted
 * server's tool is blocked even when the model names it anyway (the tool is
 * in the shared registry, so lookup alone would have run it). Omitted / empty
 * = no MCP tools; "*" = every server. Built-in tools keep their own rule.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runChat, toolSpecsForAgent, mcpToolAllowed } from "../sse.js";
import { MockProvider } from "../providers/mock.js";
import { createDefaultRegistry } from "../tools/builtins/index.js";
import { Sandbox } from "../tools/sandbox.js";
import { ApprovalEngine, YoloController } from "../approval/engine.js";
import { AgentSpecSchema, type AgentSpec, type SseEvent } from "../../shared/types.js";
import type { Provider, StreamRequest } from "../providers/base.js";
import type { ToolContext, ToolRegistry } from "../tools/registry.js";

let home: string;
let ctx: ToolContext;
let registry: ToolRegistry;
let ran: string[];

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-mcp-allow-"));
  ctx = { sandbox: new Sandbox([home]), memoryDir: path.join(home, "memory"), todos: { items: [] } };
  ran = [];
  registry = createDefaultRegistry();
  for (const server of ["alpha", "beta"]) {
    registry.register({
      name: `mcp__${server}__ping`,
      description: `ping on ${server}`,
      readOnly: true,
      inputSchema: { type: "object" },
      async run() {
        ran.push(server);
        return { result: `pong from ${server}` };
      },
    });
  }
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const agent = (mcpServers?: string[]): AgentSpec =>
  AgentSpecSchema.parse({ name: "t", systemPrompt: "", tools: ["read_file"], approvalMode: "trust", ...(mcpServers ? { mcpServers } : {}) });

/** A provider that records the tools it was offered, then delegates to the mock. */
class RecordingProvider implements Provider {
  readonly name = "rec";
  offered: string[][] = [];
  private inner = new MockProvider();
  listModels() {
    return this.inner.listModels();
  }
  stream(req: StreamRequest) {
    this.offered.push((req.tools ?? []).map((t) => t.name).sort());
    return this.inner.stream(req);
  }
}

async function run(a: AgentSpec, content: string, provider: Provider = new MockProvider()): Promise<SseEvent[]> {
  const engine = new ApprovalEngine({ auditLogPath: path.join(home, "audit.log"), yolo: new YoloController() });
  const out: SseEvent[] = [];
  for await (const ev of runChat({ provider, registry, engine, toolCtx: ctx, agent: a, model: "mock-small", messages: [{ role: "user", content }], approvalMode: "trust" })) out.push(ev);
  return out;
}

describe("mcp allow list", () => {
  it("mcpToolAllowed: omitted/empty = none, listed ids only, * = all; non-MCP names are not its business", () => {
    expect(mcpToolAllowed(agent(), "mcp__alpha__ping")).toBe(false);
    expect(mcpToolAllowed(agent([]), "mcp__alpha__ping")).toBe(false);
    expect(mcpToolAllowed(agent(["alpha"]), "mcp__alpha__ping")).toBe(true);
    expect(mcpToolAllowed(agent(["alpha"]), "mcp__beta__ping")).toBe(false);
    expect(mcpToolAllowed(agent(["*"]), "mcp__beta__ping")).toBe(true);
    // A prefix of an allowed id is not that id.
    expect(mcpToolAllowed(agent(["alph"]), "mcp__alpha__ping")).toBe(false);
  });

  it("advertises only the allowed servers' tools, alongside the agent's built-ins", async () => {
    expect(toolSpecsForAgent(registry, agent(["alpha"])).map((t) => t.name).sort()).toEqual(["mcp__alpha__ping", "read_file"]);
    expect(toolSpecsForAgent(registry, agent()).map((t) => t.name)).toEqual(["read_file"]);
    const rec = new RecordingProvider();
    await run(agent(["beta"]), "hello", rec);
    expect(rec.offered[0]).toEqual(["mcp__beta__ping", "read_file"]);
  });

  it("an allowed server's tool runs", async () => {
    const evs = await run(agent(["alpha"]), 'CALL:mcp__alpha__ping:{}');
    expect(ran).toEqual(["alpha"]);
    expect(evs.some((e) => e.type === "tool_result" && !e.isError && e.result === "pong from alpha")).toBe(true);
  });

  it("a call to an unlisted server's tool is blocked and never runs, even in trust mode", async () => {
    const evs = await run(agent(["alpha"]), 'CALL:mcp__beta__ping:{}');
    expect(ran).toEqual([]);
    const result = evs.find((e) => e.type === "tool_result");
    expect(result).toMatchObject({ isError: true });
    expect((result as { result: string }).result).toMatch(/not allowed/);
    const resolved = evs.find((e) => e.type === "approval_resolved");
    expect(resolved).toMatchObject({ decision: { decision: "deny" } });
  });

  it("an agent with no allow list cannot run any MCP tool", async () => {
    await run(agent(), 'CALL:mcp__alpha__ping:{}');
    expect(ran).toEqual([]);
  });
});
