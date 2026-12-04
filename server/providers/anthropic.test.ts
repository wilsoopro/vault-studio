import { describe, it, expect } from "vitest";
import { AnthropicProvider, type AnthropicLike, type AnthropicStreamEvent } from "./anthropic.js";
import type { SseEvent } from "../../shared/types.js";

async function collect(it: AsyncIterable<SseEvent>): Promise<SseEvent[]> {
  const out: SseEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

function fakeClient(events: AnthropicStreamEvent[]): AnthropicLike {
  return {
    messages: {
      async create() {
        return (async function* () {
          for (const e of events) yield e;
        })();
      },
    },
    models: {
      async list() {
        return { data: [{ id: "model-a", display_name: "Model A" }] };
      },
    },
  };
}

describe("AnthropicProvider", () => {
  it("lists models from the SDK", async () => {
    const p = new AnthropicProvider({ type: "anthropic" }, fakeClient([]));
    const models = await p.listModels();
    expect(models).toEqual([{ id: "model-a", label: "Model A", provider: "anthropic" }]);
  });

  it("maps text deltas and tool_use blocks", async () => {
    const p = new AnthropicProvider(
      { type: "anthropic" },
      fakeClient([
        { type: "content_block_delta", delta: { type: "text_delta", text: "Hi " } },
        { type: "content_block_start", content_block: { type: "tool_use", id: "tu1", name: "grep" } },
        { type: "content_block_delta", delta: { type: "input_json_delta", partial_json: '{"q":' } },
        { type: "content_block_delta", delta: { type: "input_json_delta", partial_json: '"x"}' } },
        { type: "content_block_stop" },
        { type: "message_delta", usage: { input_tokens: 5, output_tokens: 7 } },
      ]),
    );
    const events = await collect(p.stream({ model: "m", messages: [{ role: "user", content: "hi" }] }));
    expect(events.find((e) => e.type === "text")).toMatchObject({ delta: "Hi " });
    expect(events.find((e) => e.type === "tool_call")).toMatchObject({
      id: "tu1",
      name: "grep",
      args: { q: "x" },
    });
    expect(events.find((e) => e.type === "token_usage")).toMatchObject({ in: 5, out: 7 });
  });

  // M1 regression: a tool round-trip must send the assistant turn as a tool_use
  // block and the tool result as a tool_result block in a user turn (Anthropic
  // rejects tool results sent as plain user text).
  it("serializes tool_use (assistant) and tool_result (user) blocks", async () => {
    let body: Record<string, unknown> = {};
    const client: AnthropicLike = {
      messages: {
        async create(b: Record<string, unknown>) {
          body = b;
          return (async function* () {})();
        },
      },
    };
    const p = new AnthropicProvider({ type: "anthropic" }, client);
    await collect(
      p.stream({
        model: "m",
        messages: [
          { role: "user", content: "grep x" },
          {
            role: "assistant",
            content: "",
            toolCalls: [{ id: "tu1", name: "grep", args: { q: "x" } }],
          },
          { role: "tool", content: "match", toolCallId: "tu1" },
        ],
      }),
    );
    const turns = body["messages"] as { role: string; content: unknown }[];
    const assistant = turns.find((t) => t.role === "assistant")!;
    expect(assistant.content).toEqual([{ type: "tool_use", id: "tu1", name: "grep", input: { q: "x" } }]);
    const toolTurn = turns.find(
      (t) => Array.isArray(t.content) && (t.content as { type?: string }[])[0]?.type === "tool_result",
    )!;
    expect(toolTurn.role).toBe("user");
    expect(toolTurn.content).toEqual([{ type: "tool_result", tool_use_id: "tu1", content: "match" }]);
  });
});
