/**
 * server/mcp/stdioClient.ts — load MCP servers from mcp.json (the Kiro/Claude
 * `mcpServers` format), speak JSON-RPC over stdio via the official MCP SDK, and
 * merge each server's tools into our ToolRegistry under a namespaced name
 * `mcp__<server>__<tool>`. Calling such a tool proxies to `tools/call`.
 */
import fs from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Tool, ToolRegistry } from "../tools/registry.js";

export interface McpServerConfig {
  command: string;
  args?: string[];
  env?: Record<string, string>;
}
export interface McpConfig {
  mcpServers: Record<string, McpServerConfig>;
}

export interface McpConnection {
  name: string;
  client: Client;
  close(): Promise<void>;
}

/** Build the namespaced registry name for an MCP tool. */
export function mcpToolName(server: string, tool: string): string {
  return `mcp__${server}__${tool}`;
}

/**
 * Load mcp.json, connect every configured server, and register its tools into
 * the registry. Returns the live connections so the caller can close them on
 * shutdown. A server that fails to spawn/handshake is logged and skipped rather
 * than aborting startup (one bad MCP entry must not take the whole server down).
 */
export async function connectConfiguredMcpServers(
  mcpJsonPath: string,
  registry: ToolRegistry,
): Promise<McpConnection[]> {
  const cfg = loadMcpConfig(mcpJsonPath);
  const connections: McpConnection[] = [];
  for (const [name, serverCfg] of Object.entries(cfg.mcpServers)) {
    try {
      const conn = await connectMcpServer(name, serverCfg);
      await registerMcpTools(conn, registry);
      connections.push(conn);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn(`[vault-studio] MCP server "${name}" failed to connect: ${(err as Error).message}`);
    }
  }
  return connections;
}

/** Read mcp.json, returning an empty server map if the file is absent. */
export function loadMcpConfig(mcpJsonPath: string): McpConfig {
  try {
    const parsed = JSON.parse(fs.readFileSync(mcpJsonPath, "utf8"));
    const servers = (parsed?.mcpServers ?? {}) as Record<string, McpServerConfig>;
    return { mcpServers: servers };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { mcpServers: {} };
    throw err;
  }
}

/** Spawn one MCP server and complete the initialize handshake. */
export async function connectMcpServer(name: string, cfg: McpServerConfig): Promise<McpConnection> {
  const transport = new StdioClientTransport({
    command: cfg.command,
    args: cfg.args ?? [],
    ...(cfg.env ? { env: cfg.env } : {}),
  });
  const client = new Client({ name: "vault-studio", version: "0.1.0" }, { capabilities: {} });
  await client.connect(transport);
  return {
    name,
    client,
    async close() {
      await client.close();
    },
  };
}

/** Normalise an MCP tools/call result's content array into a single string. */
function contentToString(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((c) => {
      const block = c as { type?: string; text?: string };
      return block.type === "text" && typeof block.text === "string" ? block.text : "";
    })
    .filter((s) => s.length > 0)
    .join("\n");
}

/**
 * List a connected server's tools and register each as a namespaced Tool that
 * proxies tools/call. Returns the namespaced names that were registered.
 */
export async function registerMcpTools(conn: McpConnection, registry: ToolRegistry): Promise<string[]> {
  const listed = await conn.client.listTools();
  const names: string[] = [];
  for (const t of listed.tools) {
    const nsName = mcpToolName(conn.name, t.name);
    const tool: Tool = {
      name: nsName,
      description: t.description ?? `MCP tool ${t.name} from ${conn.name}`,
      // MCP tools can have side effects; default to requiring approval.
      readOnly: false,
      inputSchema: (t.inputSchema as Record<string, unknown>) ?? { type: "object" },
      // Wave 2 review (MAJOR 3): keep the server's own read-only hint (only a
      // literal boolean) for the Morning brief's mail-tool allowlist.
      ...(typeof t.annotations?.readOnlyHint === "boolean" ? { annotations: { readOnlyHint: t.annotations.readOnlyHint } } : {}),
      async run(args) {
        const res = (await conn.client.callTool({ name: t.name, arguments: args })) as {
          content?: unknown;
          isError?: boolean;
        };
        return { result: contentToString(res.content), isError: Boolean(res.isError) };
      },
    };
    if (!registry.has(nsName)) {
      registry.register(tool);
      names.push(nsName);
    }
  }
  return names;
}
