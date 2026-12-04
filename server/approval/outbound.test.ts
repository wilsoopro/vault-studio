/**
 * server/approval/outbound.test.ts — wave 2: a tool that SENDS (a message, a
 * mail, a post) always needs a human approval card — in every mode, with a
 * YOLO grant active, and even after "Approve for session". The denylist still
 * wins over it.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ApprovalEngine, YoloController } from "./engine.js";
import { isOutboundTool, isReadOnlyMailTool } from "./outbound.js";
import { AgentSpecSchema, type ApprovalDecision, type ApprovalMode, type ToolCall } from "../../shared/types.js";
import { ToolRegistry } from "../tools/registry.js";
import { Sandbox } from "../tools/sandbox.js";
import { MockProvider } from "../providers/mock.js";
import { runChat } from "../sse.js";

const call = (name: string): ToolCall => ({ id: "c1", name, args: {} });

describe("isOutboundTool", () => {
  it("matches send/reply/forward/post/publish words in MCP tool names", () => {
    for (const n of ["mcp__slack__send_message", "mcp__mail__reply_all", "mcp__mail__forward-email", "mcp__chat__chat.postMessage", "mcp__x__publish", "mcp__mail__sendMail"]) {
      expect(isOutboundTool(n), n).toBe(true);
    }
    for (const n of ["mcp__mail__list_messages", "mcp__mail__get_message", "read_file", "shell", "mcp__mail__create_draft", "mcp__mail__search_threads", "list_dir"]) {
      expect(isOutboundTool(n), n).toBe(false);
    }
  });
  it("review MAJOR 5: substring over the normalised tool part — compounds, case and separators", () => {
    for (const n of [
      "mcp__slack__sendmessage",
      "mcp__mail__sendemail",
      "mcp__chat__postmessage",
      "mcp__slack__conversations_add_message",
      "mcp__chat__create_message",
      "mcp__chat__addMessage",
      "mcp__chat__notify",
      "mcp__push__notify_user",
      "mcp__x__PUBLISH_POST",
      "mcp__mail__Send-Mail",
      "mcp__mail__reply.all",
      "mcp__mail__forwardMessage",
      "mcp__chat__broadcast",
      "mcp__gh__create_comment",
      // Fail closed: a read whose name merely contains a send word also asks.
      "mcp__blog__get_posts",
      "mcp__x__resend_count_report_reader",
    ]) {
      expect(isOutboundTool(n), n).toBe(true);
    }
  });
  it("also matches configured names exactly", () => {
    expect(isOutboundTool("mcp__chat__ping", ["mcp__chat__ping"])).toBe(true);
  });
});

describe("isReadOnlyMailTool (review MAJOR 3: an allowlist)", () => {
  it("accepts read-prefixed names with no write verb, or readOnlyHint=true", () => {
    for (const n of ["list_messages", "list-mail-messages", "getMessages", "search_mail", "read_inbox", "fetch_unread", "get.message"]) {
      expect(isReadOnlyMailTool(n, undefined), n).toBe(true);
    }
    expect(isReadOnlyMailTool("inbox_digest", true)).toBe(true);
    for (const n of ["email_inbox", "email_search", "email_read", "email_list_folders", "email_folders", "email_attachments"]) {
      expect(isReadOnlyMailTool(n, undefined), n).toBe(true);
    }
    // calendar reads and a Slack server's message search (Daily brief).
    for (const n of ["calendar_view", "calendar_search", "calendar_availability", "search"]) {
      expect(isReadOnlyMailTool(n, undefined), n).toBe(true);
    }
  });
  it("refuses the calendar tools that create or change things", () => {
    for (const n of ["calendar_meeting", "calendar_room_booking", "calendar_shared_list_update", "calendar_delete", "searchanddestroy"]) {
      expect(isReadOnlyMailTool(n, undefined), n).toBe(false);
    }
  });
  it("refuses delete_messages, move_message, mark_read, create_draft and any read name with a write verb", () => {
    for (const n of ["delete_messages", "move_message", "mark_read", "create_draft", "inbox_digest", "list_and_delete", "get_then_move", "fetch_and_mark_read", "send_message", "listdelete", "read_and_archive"]) {
      expect(isReadOnlyMailTool(n, undefined), n).toBe(false);
    }
    // readOnlyHint=false never helps, and a hint does not rescue a write verb.
    expect(isReadOnlyMailTool("list_messages", false)).toBe(false);
    expect(isReadOnlyMailTool("delete_messages", true)).toBe(false);
    for (const n of ["email_send", "email_reply", "email_forward", "email_draft", "email_move", "email_update", "enable_write_tools"]) {
      expect(isReadOnlyMailTool(n, undefined), n).toBe(false);
      expect(isReadOnlyMailTool(n, true), n).toBe(false);
    }
    expect(isReadOnlyMailTool("email_folder_manage", undefined)).toBe(false);
  });
});

describe("runChat: a human decision fails closed (review MAJOR 4)", () => {
  it("runs a tool only on exactly approve / approve-session", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vs-decision-"));
    try {
      for (const [decision, runs] of [["approve", 1], ["approve-session", 1], ["deny", 0], ["Deny", 0], ["reject", 0], ["", 0], ["APPROVE", 0]] as const) {
        let ran = 0;
        const registry = new ToolRegistry();
        registry.register({ name: "poke", description: "test", readOnly: false, inputSchema: { type: "object" }, run: async () => { ran++; return { result: "ok" }; } });
        const engine = new ApprovalEngine({ auditLogPath: path.join(tmp, "audit.log"), yolo: new YoloController() });
        const events = runChat({
          provider: new MockProvider(),
          registry,
          engine,
          toolCtx: { sandbox: new Sandbox([tmp]), memoryDir: tmp, todos: { items: [] } },
          agent: AgentSpecSchema.parse({ name: "t", tools: ["poke"] }),
          model: "mock-small",
          messages: [{ role: "user", content: "CALL:poke:{}" }],
          approvalMode: "ask",
          // A decision value outside the schema, as a buggy or hostile client could send.
          waitForApproval: async (r) => JSON.parse(JSON.stringify({ id: r.id, decision, auto: false })) as ApprovalDecision,
        });
        for await (const _ev of events) {
          /* drain */
        }
        expect(ran, decision).toBe(runs);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("ApprovalEngine: sends always ask", () => {
  let tmp: string;
  let auditLogPath: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vs-outbound-"));
    auditLogPath = path.join(tmp, "audit.log");
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("needs approval in trust, trust-reads, ask and yolo, and with a session grant", () => {
    const yolo = new YoloController();
    const eng = new ApprovalEngine({ auditLogPath, yolo });
    for (const mode of ["ask", "trust-reads", "trust", "yolo"] as ApprovalMode[]) {
      const d = eng.decide(call("mcp__slack__send_message"), mode, { readOnly: false, sessionTrusted: true });
      expect(d.disposition, mode).toBe("needs-approval");
      expect(d.reason).toMatch(/sends/);
    }
    yolo.activate(600, "trust");
    expect(eng.decide(call("mcp__slack__send_message"), "trust", { readOnly: true }).disposition).toBe("needs-approval");
    // Nothing else changed: a non-sending tool still auto-approves under yolo.
    expect(eng.decide(call("mcp__slack__list_channels"), "trust", { readOnly: false }).disposition).toBe("auto-approve");
    yolo.stop();
  });

  it("a configured outbound name is caught too", () => {
    const eng = new ApprovalEngine({ auditLogPath, yolo: new YoloController(), outboundTools: () => ["mcp__chat__ping"] });
    expect(eng.decide(call("mcp__chat__ping"), "trust", { readOnly: false }).disposition).toBe("needs-approval");
  });
});
