import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  connectMcpServer,
  connectConfiguredMcpServers,
  registerMcpTools,
  loadMcpConfig,
  mcpToolName,
  type McpConnection,
} from "./stdioClient.js";
import { ToolRegistry } from "../tools/registry.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(here, "__fixtures__", "echo-server.mjs");

let conn: McpConnection | undefined;
afterEach(async () => {
  if (conn) {
    await conn.close();
    conn = undefined;
  }
});

describe("mcp stdioClient", () => {
  it("loadMcpConfig returns empty map when file is absent", () => {
    expect(loadMcpConfig(path.join(here, "nope.json")).mcpServers).toEqual({});
  });

  it("connects to the fixture server, lists and namespaces its tools", async () => {
    conn = await connectMcpServer("echo", { command: process.execPath, args: [fixture] });
    const registry = new ToolRegistry();
    const names = await registerMcpTools(conn, registry);
    expect(names).toContain(mcpToolName("echo", "echo"));
    const tool = registry.get(mcpToolName("echo", "echo"));
    expect(tool).toBeDefined();
    expect(tool!.readOnly).toBe(false);
  });

  it("proxies tools/call through the namespaced tool", async () => {
    conn = await connectMcpServer("echo", { command: process.execPath, args: [fixture] });
    const registry = new ToolRegistry();
    await registerMcpTools(conn, registry);
    const tool = registry.get(mcpToolName("echo", "echo"))!;
    // ctx is unused by MCP proxy tools; pass a minimal object.
    const out = await tool.run({ text: "hi" }, {} as never);
    expect(out.result).toBe("echo: hi");
    expect(out.isError).toBe(false);
  });

  // M4 regression: the server must actually LOAD mcp.json, connect each server,
  // and register its tools. Previously the client existed but nothing called it.
  it("connectConfiguredMcpServers loads mcp.json, connects, and registers tools", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-mcp-wire-"));
    const mcpJson = path.join(dir, "mcp.json");
    fs.writeFileSync(
      mcpJson,
      JSON.stringify({ mcpServers: { echo: { command: process.execPath, args: [fixture] } } }),
    );
    const registry = new ToolRegistry();
    const conns = await connectConfiguredMcpServers(mcpJson, registry);
    try {
      expect(conns.length).toBe(1);
      expect(registry.has(mcpToolName("echo", "echo"))).toBe(true);
    } finally {
      for (const c of conns) await c.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("connectConfiguredMcpServers is a no-op when mcp.json is absent", async () => {
    const registry = new ToolRegistry();
    const conns = await connectConfiguredMcpServers(path.join(here, "nope.json"), registry);
    expect(conns).toEqual([]);
    expect(registry.names().length).toBe(0);
  });
});
