/**
 * server/providers/openai.ts — OpenAI-compatible adapter (baseURL + key).
 *
 * Serves OpenAI itself and any compatible server: Ollama, LM Studio, vLLM. The
 * client is injectable so tests drive a scripted chunk stream with no key or
 * network.
 */
import OpenAI from "openai";
import type { Model, ProviderMessage, SseEvent } from "../../shared/types.js";
import type { Provider, StreamRequest, ToolSpec } from "./base.js";
import { toTokenUsage } from "./base.js";
import type { ProviderConfig } from "../../shared/types.js";

/** Minimal streaming chunk shape consumed by the adapter. */
export interface OpenAIChunk {
  choices?: {
    delta?: {
      content?: string | null;
      tool_calls?: {
        index: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }[];
    };
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
}

export interface OpenAILike {
  chat: {
    completions: {
      create(body: Record<string, unknown>): Promise<AsyncIterable<OpenAIChunk>>;
    };
  };
  models?: { list(): Promise<{ data: { id: string }[] }> };
}

/** An OpenAI chat message, including the assistant tool_calls / tool shapes. */
type OpenAIMessage =
  | { role: "system" | "user"; content: string }
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: {
        id: string;
        type: "function";
        function: { name: string; arguments: string };
      }[];
    }
  | { role: "tool"; content: string; tool_call_id: string };

/**
 * Convert our messages into OpenAI chat messages. An assistant turn that
 * requested tools must carry a `tool_calls` array (with the JSON-stringified
 * arguments), and each tool result is a `role:"tool"` message referencing its
 * tool_call_id. Sending a tool message with no preceding assistant tool_calls
 * is a 400 from OpenAI, which is why the assistant turn must round-trip.
 */
function toOpenAIMessages(messages: ProviderMessage[]): OpenAIMessage[] {
  return messages.map((m): OpenAIMessage => {
    if (m.role === "tool") {
      return { role: "tool", content: m.content, tool_call_id: m.toolCallId ?? "" };
    }
    if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
      return {
        role: "assistant",
        // OpenAI accepts null content on a tool-call-only assistant turn.
        content: m.content ? m.content : null,
        tool_calls: m.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function" as const,
          function: { name: tc.name, arguments: JSON.stringify(tc.args) },
        })),
      };
    }
    if (m.role === "assistant") {
      return { role: "assistant", content: m.content };
    }
    return { role: m.role, content: m.content };
  });
}

/**
 * Model ids chat completions cannot answer with, as OpenAI and the local
 * servers name them: embeddings (text-embedding-3-small, nomic-embed-text),
 * audio (whisper-1, tts-1, gpt-4o-transcribe, gpt-4o-realtime-preview),
 * images (dall-e-3, gpt-image-1) and moderation (omni-moderation-latest).
 * Anything else is offered: a server's own chat model is never hidden.
 */
const NOT_CHAT = /embed|whisper|(^|[-_.:/])tts([-_.:]|$)|transcribe|realtime|dall-e|gpt-image|moderation/i;

/** True for a model id the composer may offer for chat. */
export function openAiChatModel(id: string): boolean {
  return !NOT_CHAT.test(id);
}

function toOpenAITools(tools: ToolSpec[] | undefined) {
  if (!tools || tools.length === 0) return undefined;
  return tools.map((t) => ({
    type: "function" as const,
    function: { name: t.name, description: t.description, parameters: t.inputSchema },
  }));
}

export class OpenAIProvider implements Provider {
  readonly name = "openai";
  private client: OpenAILike;

  constructor(cfg: ProviderConfig = { type: "openai-compatible" }, client?: OpenAILike) {
    if (client) {
      this.client = client;
    } else {
      const opts: { baseURL?: string; apiKey: string } = {
        // OpenAI SDK requires a non-empty apiKey string even for local servers
        // that ignore it; "not-needed" is the community convention.
        apiKey: cfg.apiKey ?? "not-needed",
      };
      if (cfg.baseURL) opts.baseURL = cfg.baseURL;
      this.client = new OpenAI(opts) as unknown as OpenAILike;
    }
  }

  async listModels(): Promise<Model[]> {
    if (!this.client.models?.list) return [];
    const res = await this.client.models.list();
    // /v1/models lists every model the key can use; only the ones chat
    // completions can answer with are offered in the composer.
    return res.data.filter((m) => openAiChatModel(m.id)).map((m) => ({ id: m.id, label: m.id, provider: "openai" }));
  }

  async *stream(req: StreamRequest): AsyncIterable<SseEvent> {
    const body: Record<string, unknown> = {
      model: req.model,
      messages: toOpenAIMessages(req.messages),
      stream: true,
      stream_options: { include_usage: true },
    };
    const tools = toOpenAITools(req.tools);
    if (tools) body["tools"] = tools;

    const streamIt = await this.client.chat.completions.create(body);

    // Tool-call arguments arrive incrementally keyed by `index`; accumulate and
    // flush each completed call at stream end.
    const partial = new Map<number, { id: string; name: string; args: string }>();

    for await (const chunk of streamIt) {
      if (req.signal?.aborted) return;
      const delta = chunk.choices?.[0]?.delta;
      if (delta?.content) {
        yield { type: "text", delta: delta.content };
      }
      for (const tc of delta?.tool_calls ?? []) {
        const slot = partial.get(tc.index) ?? { id: "", name: "", args: "" };
        if (tc.id) slot.id = tc.id;
        if (tc.function?.name) slot.name = tc.function.name;
        if (tc.function?.arguments) slot.args += tc.function.arguments;
        partial.set(tc.index, slot);
      }
      if (chunk.usage) {
        const usage = toTokenUsage(chunk.usage);
        if (usage) {
          yield { type: "token_usage", in: usage.in, out: usage.out };
        }
      }
    }

    for (const slot of partial.values()) {
      if (!slot.name) continue;
      let args: Record<string, unknown> = {};
      try {
        args = slot.args ? (JSON.parse(slot.args) as Record<string, unknown>) : {};
      } catch {
        args = {};
      }
      yield { type: "tool_call", id: slot.id || `openai-${slot.name}`, name: slot.name, args };
    }
  }
}
