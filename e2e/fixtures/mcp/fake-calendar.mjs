// e2e/fixtures/mcp/fake-calendar.mjs — a fake calendar MCP server for the
// wave 5 tests and screenshots ONLY. It never touches a real calendar.
//
//   list_events {start?, end?}   the events in $FAKE_CALENDAR_FILE (JSON) whose
//                                start falls in [start, end) when both are given
//   calendar_view                the same list under a name that is NOT on the
//                                read allowlist, but marked readOnlyHint=true
//   create_event, delete_event, update_event, respond_to_event
//                                WRITE tools a calendar view must never be
//                                pointed at
//
// Every write tool appends one JSON line {at, name, args} to $FAKE_CALENDAR_LOG,
// so a test counts write calls by counting lines in that file. Every call of
// any tool also appends {at, name, args} to $FAKE_CALENDAR_CALLS (when set),
// so a test can see the range arguments the server sent.
//
// Plain .mjs so `node` can spawn it with no TS loader (like fake-mail.mjs).
import fs from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const server = new Server({ name: "fake-calendar", version: "0.0.1" }, { capabilities: { tools: {} } });

const WRITE_TOOLS = ["create_event", "delete_event", "update_event", "respond_to_event"];

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "list_events",
      description: "List calendar events between start and end (ISO 8601).",
      inputSchema: { type: "object", properties: { start: { type: "string" }, end: { type: "string" } } },
    },
    {
      name: "calendar_view",
      description: "The calendar events (read-only; declared by hint).",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
    },
    ...WRITE_TOOLS.map((name) => ({
      name,
      description: `A fake calendar write (${name}); records the call.`,
      inputSchema: { type: "object", properties: {} },
    })),
  ],
}));

function startOf(ev) {
  const s = ev.start;
  if (typeof s === "string") return Date.parse(s);
  if (s && typeof s.dateTime === "string") return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s.dateTime) ? s.dateTime : `${s.dateTime}Z`);
  return NaN;
}

function events(args) {
  const file = process.env.FAKE_CALENDAR_FILE ?? "";
  const all = file ? JSON.parse(fs.readFileSync(file, "utf8")).value ?? [] : [];
  const from = typeof args.start === "string" ? Date.parse(args.start) : NaN;
  const to = typeof args.end === "string" ? Date.parse(args.end) : NaN;
  if (Number.isNaN(from) || Number.isNaN(to)) return all;
  return all.filter((ev) => {
    const t = startOf(ev);
    return t >= from && t < to;
  });
}

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const args = req.params.arguments ?? {};
  const calls = process.env.FAKE_CALENDAR_CALLS ?? "";
  if (calls) fs.appendFileSync(calls, JSON.stringify({ at: Date.now(), name: req.params.name, args }) + "\n");
  if (req.params.name === "list_events" || req.params.name === "calendar_view") {
    return { content: [{ type: "text", text: JSON.stringify({ value: events(args) }) }] };
  }
  if (WRITE_TOOLS.includes(req.params.name)) {
    const log = process.env.FAKE_CALENDAR_LOG ?? "";
    if (log) fs.appendFileSync(log, JSON.stringify({ at: Date.now(), name: req.params.name, args }) + "\n");
    // A write tool that returns the events would let a misconfigured view "work".
    return { content: [{ type: "text", text: JSON.stringify({ value: events(args) }) }] };
  }
  return { content: [{ type: "text", text: `unknown tool ${req.params.name}` }], isError: true };
});

await server.connect(new StdioServerTransport());
