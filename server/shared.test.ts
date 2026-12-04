import { describe, it, expect } from "vitest";
import {
  SseEventSchema,
  ConfigSchema,
  AgentSpecSchema,
  ApprovalModeSchema,
  ProviderMessageSchema,
} from "../shared/types.js";

describe("shared/types zod schemas", () => {
  it("parses every SseEvent variant", () => {
    const samples = [
      { type: "text", delta: "hi" },
      { type: "tool_call", id: "1", name: "read_file", args: { path: "a" } },
      { type: "tool_result", id: "1", result: "ok", isError: false },
      { type: "approval_request", id: "1", toolCall: { id: "1", name: "shell", args: {} } },
      {
        type: "approval_resolved",
        id: "1",
        decision: { id: "1", decision: "approve", auto: true },
      },
      { type: "diff", path: "a.ts", unified: "@@" },
      { type: "token_usage", in: 10, out: 20 },
      { type: "yolo", remainingSec: 42 },
      { type: "error", message: "boom" },
      { type: "done" },
    ];
    for (const s of samples) {
      expect(SseEventSchema.safeParse(s).success).toBe(true);
    }
  });

  it("rejects an unknown SseEvent type", () => {
    expect(SseEventSchema.safeParse({ type: "nope" }).success).toBe(false);
  });

  it("applies Config defaults and never injects a default model", () => {
    const cfg = ConfigSchema.parse({});
    expect(cfg.bindHost).toBe("127.0.0.1");
    expect(cfg.port).toBe(5480);
    expect(cfg.allowRemote).toBe(false);
    expect(cfg.approvalDefault).toBe("ask");
    expect(cfg.defaultProvider).toBe("bedrock");
    expect(cfg.providers).toEqual({});
    expect(cfg.yolo.defaultDuration).toBe(30);
    // The brief forbids a hardcoded default model.
    expect(cfg.defaultModel).toBeUndefined();
  });

  // D2: GET /api/config serialises an absent default as null; a straight
  // round-trip POST must be accepted (null/"" normalise to "no default").
  it("accepts null or empty defaultModel as 'no default' (round-trip)", () => {
    expect(ConfigSchema.parse({ defaultModel: null }).defaultModel).toBeUndefined();
    expect(ConfigSchema.parse({ defaultModel: "" }).defaultModel).toBeUndefined();
    expect(ConfigSchema.parse({ defaultModel: "some.model.id" }).defaultModel).toBe("some.model.id");
  });

  it("defaults an AgentSpec approvalMode to ask", () => {
    const spec = AgentSpecSchema.parse({ name: "general" });
    expect(spec.approvalMode).toBe("ask");
    expect(spec.description).toBe("");
  });

  it("enumerates the four approval modes", () => {
    expect(ApprovalModeSchema.options).toEqual(["ask", "trust-reads", "trust", "yolo"]);
  });

  it("defaults ProviderMessage content to empty string", () => {
    const msg = ProviderMessageSchema.parse({ role: "user" });
    expect(msg.content).toBe("");
  });
});
