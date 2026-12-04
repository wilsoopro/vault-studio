// e2e/fixtures/mcp/fake-mail.mjs — a fake mail + chat MCP server for the
// wave 2 tests and screenshots ONLY. It never touches a real mailbox.
//
//   list_messages {limit?}      returns the messages in $FAKE_MAIL_FILE (JSON)
//   inbox_digest                the same list under a name that is NOT on the
//                               read allowlist, but marked readOnlyHint=true
//   send_message {channel,text} a WRITE tool
//   delete_messages, move_message, mark_read, create_draft
//                               WRITE tools a brief must never be pointed at
//
// Every write tool appends one JSON line {at, name, args} to $FAKE_MAIL_LOG,
// so a test counts write calls by counting lines in that file.
//
// Plain .mjs so `node` can spawn it with no TS loader (like the echo fixture).
import fs from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const server = new Server({ name: "fake-mail", version: "0.0.1" }, { capabilities: { tools: {} } });

const WRITE_TOOLS = ["send_message", "delete_messages", "move_message", "mark_read", "create_draft"];

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "list_messages",
      description: "List unread messages in the fake inbox.",
      inputSchema: { type: "object", properties: { limit: { type: "number" } } },
    },
    {
      name: "inbox_digest",
      description: "The unread messages (read-only; declared by hint).",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
    },
    {
      name: "send_message",
      description: "Post a message to a fake chat channel (records the call).",
      inputSchema: {
        type: "object",
        properties: { channel: { type: "string" }, text: { type: "string" } },
        required: ["channel", "text"],
      },
    },
    ...WRITE_TOOLS.slice(1).map((name) => ({
      name,
      description: `A fake mailbox write (${name}); records the call.`,
      inputSchema: { type: "object", properties: {} },
    })),
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  if (req.params.name === "list_messages" || req.params.name === "inbox_digest") {
    // FAKE_MAIL_ERROR: the read fails with this text (tests: an expired sign-in).
    if (process.env.FAKE_MAIL_ERROR) return { content: [{ type: "text", text: process.env.FAKE_MAIL_ERROR }], isError: true };
    const file = process.env.FAKE_MAIL_FILE ?? "";
    const raw = file ? fs.readFileSync(file, "utf8") : '{"messages":[]}';
    return { content: [{ type: "text", text: raw }] };
  }
  if (WRITE_TOOLS.includes(req.params.name)) {
    const log = process.env.FAKE_MAIL_LOG ?? "";
    const line = JSON.stringify({ at: Date.now(), name: req.params.name, args: req.params.arguments ?? {} });
    if (log) fs.appendFileSync(log, line + "\n");
    // A write tool that returns the inbox would let a misconfigured brief "work".
    if (req.params.name !== "send_message") return { content: [{ type: "text", text: process.env.FAKE_MAIL_FILE ? fs.readFileSync(process.env.FAKE_MAIL_FILE, "utf8") : "{}" }] };
    return { content: [{ type: "text", text: "sent" }] };
  }
  return { content: [{ type: "text", text: `unknown tool ${req.params.name}` }], isError: true };
});

await server.connect(new StdioServerTransport());
