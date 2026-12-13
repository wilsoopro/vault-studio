import { describe, it, expect } from "vitest";
import { MockProvider } from "./mock.js";
import type { SseEvent } from "../../shared/types.js";
import { DEMO_AI_HELP } from "../../shared/demo-ai.js";

async function collect(it: AsyncIterable<SseEvent>): Promise<SseEvent[]> {
  const out: SseEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

describe("MockProvider", () => {
  const p = new MockProvider();

  it("lists models without creds or network", async () => {
    const models = await p.listModels();
    expect(models.length).toBeGreaterThan(0);
    expect(models[0]!.id).toBe("mock-small");
  });

  it("describes each demo model with the help line the pages show (shared/demo-ai.ts)", async () => {
    const models = await p.listModels();
    expect(models.map((m) => m.description)).toEqual([DEMO_AI_HELP, DEMO_AI_HELP]);
  });

  it("echoes a plain user message as streamed text", async () => {
    const events = await collect(
      p.stream({ model: "mock-small", messages: [{ role: "user", content: "hi", toolCalls: undefined }] }),
    );
    const text = events
      .filter((e): e is Extract<SseEvent, { type: "text" }> => e.type === "text")
      .map((e) => e.delta)
      .join("");
    expect(text).toBe("echo: hi");
    expect(events.some((e) => e.type === "token_usage")).toBe(true);
  });

  it("emits a scripted tool_call for a CALL: message", async () => {
    const events = await collect(
      p.stream({
        model: "mock-small",
        messages: [{ role: "user", content: 'CALL:read_file:{"path":"a.txt"}' }],
      }),
    );
    const call = events.find((e): e is Extract<SseEvent, { type: "tool_call" }> => e.type === "tool_call");
    expect(call).toBeDefined();
    expect(call!.name).toBe("read_file");
    expect(call!.args).toEqual({ path: "a.txt" });
  });

  it("produces a final answer after a tool result", async () => {
    const events = await collect(
      p.stream({
        model: "mock-small",
        messages: [
          { role: "user", content: 'CALL:read_file:{"path":"a.txt"}' },
          { role: "tool", content: "file contents", toolCallId: "mock-call-1" },
        ],
      }),
    );
    const text = events
      .filter((e): e is Extract<SseEvent, { type: "text" }> => e.type === "text")
      .map((e) => e.delta)
      .join("");
    expect(text).toContain("file contents");
  });
});
