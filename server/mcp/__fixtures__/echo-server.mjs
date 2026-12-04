// Fixture MCP server for tests only. Exposes a single `echo` tool that returns
// its `text` argument. Run over stdio by the mcp stdioClient test. Plain .mjs so
// it can be spawned directly by `node` without a TS loader.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const server = new Server({ name: "echo-fixture", version: "0.0.1" }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "echo",
      description: "Echoes the provided text.",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
      },
    },
    // Phase 3 item 8: lets a test prove a secret:// env ref was RESOLVED into
    // this process's env at connect time (the stored record holds only the ref).
    {
      name: "read_env",
      description: "Returns the value of one environment variable (test fixture only).",
      inputSchema: {
        type: "object",
        properties: { name: { type: "string" } },
        required: ["name"],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  if (req.params.name === "read_env") {
    const name = String(req.params.arguments?.name ?? "");
    return { content: [{ type: "text", text: process.env[name] ?? "" }] };
  }
  const text = String(req.params.arguments?.text ?? "");
  return { content: [{ type: "text", text: `echo: ${text}` }] };
});

const transport = new StdioServerTransport();
await server.connect(transport);
