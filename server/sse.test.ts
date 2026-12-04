import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runChat, sseFrame, toolSpecsFor } from "./sse.js";
import { MockProvider } from "./providers/mock.js";
import { createDefaultRegistry } from "./tools/builtins/index.js";
import { Sandbox } from "./tools/sandbox.js";
import { ApprovalEngine, YoloController } from "./approval/engine.js";
import { BUILTIN_AGENTS } from "./agents/loader.js";
import type { SseEvent, AgentSpec, ApprovalDecision } from "../shared/types.js";
import type { ToolContext } from "./tools/registry.js";

let root: string;
let home: string;
let ctx: ToolContext;

const coder = BUILTIN_AGENTS.find((a) => a.name === "coder")!;
const general = BUILTIN_AGENTS.find((a) => a.name === "general")!;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-sse-"));
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-sse-home-"));
  ctx = { sandbox: new Sandbox([root]), memoryDir: path.join(home, "memory"), todos: { items: [] } };
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

async function collect(agent: AgentSpec, content: string, extra: Partial<Parameters<typeof runChat>[0]> = {}) {
  const engine = new ApprovalEngine({ auditLogPath: path.join(home, "audit.log"), yolo: new YoloController() });
  const events: SseEvent[] = [];
  for await (const ev of runChat({
    provider: new MockProvider(),
    registry: createDefaultRegistry(),
    engine,
    toolCtx: ctx,
    agent,
    model: "mock-small",
    messages: [{ role: "user", content }],
    approvalMode: agent.approvalMode,
    ...extra,
  })) {
    events.push(ev);
  }
  return events;
}

describe("sseFrame", () => {
  it("wraps an event as a data: frame", () => {
    expect(sseFrame({ type: "done" })).toBe('data: {"type":"done"}\n\n');
  });
});

describe("toolSpecsFor", () => {
  it("honours an agent tool allowlist", () => {
    const specs = toolSpecsFor(createDefaultRegistry(), ["read_file", "grep"]);
    expect(specs.map((s) => s.name).sort()).toEqual(["grep", "read_file"]);
  });
});

describe("runChat over mock provider", () => {
  it("streams text then done for a plain message", async () => {
    const events = await collect(general, "hello");
    const text = events
      .filter((e): e is Extract<SseEvent, { type: "text" }> => e.type === "text")
      .map((e) => e.delta)
      .join("");
    expect(text).toBe("echo: hello");
    expect(events[events.length - 1]).toEqual({ type: "done" });
  });

  it("runs a tool round-trip with human approval (ask mode)", async () => {
    // Pre-create the file the mock will ask to read.
    fs.writeFileSync(path.join(root, "a.txt"), "FILE DATA");
    const approvals: string[] = [];
    const waitForApproval = async (req: { id: string }): Promise<ApprovalDecision> => {
      approvals.push(req.id);
      return { id: req.id, decision: "approve", auto: false };
    };
    const events = await collect(coder, 'CALL:read_file:{"path":"a.txt"}', { waitForApproval });

    const types = events.map((e) => e.type);
    expect(types).toContain("tool_call");
    expect(types).toContain("approval_request");
    expect(types).toContain("approval_resolved");
    expect(types).toContain("tool_result");
    expect(types[types.length - 1]).toBe("done");

    const result = events.find((e): e is Extract<SseEvent, { type: "tool_result" }> => e.type === "tool_result");
    expect(result!.result).toContain("FILE DATA");
    expect(approvals.length).toBe(1);
  });

  it("auto-approves a readOnly tool under trust-reads (no human needed)", async () => {
    fs.writeFileSync(path.join(root, "b.txt"), "B");
    const events = await collect(general, 'CALL:read_file:{"path":"b.txt"}', {
      approvalMode: "trust-reads",
    });
    const resolved = events.find((e): e is Extract<SseEvent, { type: "approval_resolved" }> => e.type === "approval_resolved");
    expect(resolved!.decision.auto).toBe(true);
    // No approval_request should be emitted when auto-approved.
    expect(events.some((e) => e.type === "approval_request")).toBe(false);
  });

  it("emits a yolo countdown event when auto-approving under YOLO", async () => {
    fs.writeFileSync(path.join(root, "c.txt"), "C");
    const yolo = new YoloController();
    yolo.activate(30, "ask");
    const engine = new ApprovalEngine({ auditLogPath: path.join(home, "audit.log"), yolo });
    const events: SseEvent[] = [];
    for await (const ev of runChat({
      provider: new MockProvider(),
      registry: createDefaultRegistry(),
      engine,
      toolCtx: ctx,
      agent: coder,
      model: "mock-small",
      messages: [{ role: "user", content: 'CALL:read_file:{"path":"c.txt"}' }],
      approvalMode: "ask",
      yolo,
    })) {
      events.push(ev);
    }
    const y = events.find((e): e is Extract<SseEvent, { type: "yolo" }> => e.type === "yolo");
    expect(y).toBeDefined();
    expect(y!.remainingSec).toBeGreaterThan(0);
  });
});
