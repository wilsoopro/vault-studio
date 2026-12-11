import { describe, it, expect } from "vitest";
import { OpenAIProvider, type OpenAILike, type OpenAIChunk } from "./openai.js";
import type { SseEvent } from "../../shared/types.js";

async function collect(it: AsyncIterable<SseEvent>): Promise<SseEvent[]> {
  const out: SseEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

function fakeClient(chunks: OpenAIChunk[]): OpenAILike {
  return {
    chat: {
      completions: {
        async create() {
          return (async function* () {
            for (const c of chunks) yield c;
          })();
        },
      },
    },
    models: {
      async list() {
        return { data: [{ id: "gpt-x" }, { id: "llama-local" }] };
      },
    },
  };
}

describe("OpenAIProvider", () => {
  it("lists models from the compatible endpoint", async () => {
    const p = new OpenAIProvider({ type: "openai-compatible" }, fakeClient([]));
    const models = await p.listModels();
    expect(models.map((m) => m.id)).toEqual(["gpt-x", "llama-local"]);
  });

  it("offers only models chat completions can answer with (no embedding, audio, image or moderation ids)", async () => {
    const ids = [
      "gpt-5.1", "gpt-4o-mini", "o4-mini", "llama3.2:latest", "qwen3:8b", "llava:13b", "gpt-4o-search-preview",
      "text-embedding-3-small", "nomic-embed-text:latest", "mxbai-embed-large", "whisper-1", "tts-1-hd", "gpt-4o-mini-tts",
      "gpt-4o-transcribe", "gpt-4o-realtime-preview", "dall-e-3", "gpt-image-1", "omni-moderation-latest",
    ];
    const client = { ...fakeClient([]), models: { async list() { return { data: ids.map((id) => ({ id })) }; } } };
    const p = new OpenAIProvider({ type: "openai-compatible" }, client);
    expect((await p.listModels()).map((m) => m.id)).toEqual(["gpt-5.1", "gpt-4o-mini", "o4-mini", "llama3.2:latest", "qwen3:8b", "llava:13b", "gpt-4o-search-preview"]);
  });

  it("streams content and assembles tool_calls across chunks", async () => {
    const p = new OpenAIProvider(
      { type: "openai-compatible" },
      fakeClient([
        { choices: [{ delta: { content: "Hey" } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: "c0", function: { name: "list_dir" } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"path"' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ':"."}' } }] } }] },
        { usage: { prompt_tokens: 11, completion_tokens: 4 } },
      ]),
    );
    const events = await collect(p.stream({ model: "m", messages: [{ role: "user", content: "ls" }] }));
    expect(events.find((e) => e.type === "text")).toMatchObject({ delta: "Hey" });
    expect(events.find((e) => e.type === "token_usage")).toMatchObject({ in: 11, out: 4 });
    expect(events.find((e) => e.type === "tool_call")).toMatchObject({
      id: "c0",
      name: "list_dir",
      args: { path: "." },
    });
  });

  // M1 regression: a tool result (role:"tool") must be preceded by an assistant
  // message carrying tool_calls, or OpenAI returns 400. Serialize the assistant
  // turn's toolCalls with JSON-stringified arguments.
  it("serializes assistant tool_calls before the tool result message", async () => {
    let body: Record<string, unknown> = {};
    const client: OpenAILike = {
      chat: {
        completions: {
          async create(b: Record<string, unknown>) {
            body = b;
            return (async function* () {})();
          },
        },
      },
    };
    const p = new OpenAIProvider({ type: "openai-compatible" }, client);
    await collect(
      p.stream({
        model: "m",
        messages: [
          { role: "user", content: "ls" },
          {
            role: "assistant",
            content: "",
            toolCalls: [{ id: "c0", name: "list_dir", args: { path: "." } }],
          },
          { role: "tool", content: "a\nb", toolCallId: "c0" },
        ],
      }),
    );
    const msgs = body["messages"] as { role: string; content: unknown; tool_calls?: unknown; tool_call_id?: string }[];
    const assistant = msgs.find((m) => m.role === "assistant")!;
    expect(assistant.tool_calls).toEqual([
      { id: "c0", type: "function", function: { name: "list_dir", arguments: JSON.stringify({ path: "." }) } },
    ]);
    expect(assistant.content).toBeNull();
    const toolMsg = msgs.find((m) => m.role === "tool")!;
    expect(toolMsg).toMatchObject({ content: "a\nb", tool_call_id: "c0" });
    expect(msgs.indexOf(toolMsg)).toBeGreaterThan(msgs.indexOf(assistant));
  });
});
