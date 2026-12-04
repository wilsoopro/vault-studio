/**
 * server/providers/anthropic.ts — Anthropic Messages API adapter (API key).
 *
 * The client is injectable; tests pass a fake that yields a scripted event
 * stream, so no real API key or network is needed.
 */
import Anthropic from "@anthropic-ai/sdk";
import type { Model, ProviderMessage, SseEvent } from "../../shared/types.js";
import type { Provider, StreamRequest, ToolSpec } from "./base.js";
import { toTokenUsage } from "./base.js";
import type { ProviderConfig } from "../../shared/types.js";

/** Minimal shape of the Anthropic streaming events the adapter consumes. */
export interface AnthropicStreamEvent {
  type: string;
  index?: number;
  content_block?: { type?: string; id?: string; name?: string };
  delta?: { type?: string; text?: string; partial_json?: string };
  usage?: { input_tokens?: number; output_tokens?: number };
  message?: { usage?: { input_tokens?: number; output_tokens?: number } };
}

/** Narrow client contract the adapter calls (the real SDK satisfies it). */
export interface AnthropicLike {
  messages: {
    create(body: Record<string, unknown>): Promise<AsyncIterable<AnthropicStreamEvent>>;
  };
  models?: {
    list(): Promise<{ data: { id: string; display_name?: string }[] }>;
  };
}

/** Anthropic content blocks the adapter emits for a tool round-trip. */
type AnthropicContentBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content: string };

type AnthropicTurn = { role: "user" | "assistant"; content: string | AnthropicContentBlock[] };

/**
 * Convert our messages into Anthropic Messages turns.
 *
 * Assistant turns that requested tools serialize to a content-block array: an
 * optional text block plus one tool_use block per call. Tool-result messages
 * become a tool_result block in a USER turn keyed by tool_use_id (Anthropic
 * requires tool_result blocks to be in a user message). Consecutive user turns
 * (several tool results from one assistant turn) are merged, as Anthropic
 * expects alternating roles.
 */
function toAnthropicMessages(messages: ProviderMessage[]): {
  system: string | undefined;
  turns: AnthropicTurn[];
} {
  let system: string | undefined;
  const turns: AnthropicTurn[] = [];

  const pushBlocks = (role: "user" | "assistant", blocks: AnthropicContentBlock[]): void => {
    const prev = turns[turns.length - 1];
    if (prev && prev.role === role && Array.isArray(prev.content)) {
      prev.content.push(...blocks);
    } else {
      turns.push({ role, content: blocks });
    }
  };

  for (const m of messages) {
    if (m.role === "system") {
      system = system ? `${system}\n${m.content}` : m.content;
    } else if (m.role === "assistant") {
      if (m.toolCalls && m.toolCalls.length > 0) {
        const blocks: AnthropicContentBlock[] = [];
        if (m.content) blocks.push({ type: "text", text: m.content });
        for (const tc of m.toolCalls) {
          blocks.push({ type: "tool_use", id: tc.id, name: tc.name, input: tc.args });
        }
        pushBlocks("assistant", blocks);
      } else {
        turns.push({ role: "assistant", content: m.content });
      }
    } else if (m.role === "tool") {
      pushBlocks("user", [
        { type: "tool_result", tool_use_id: m.toolCallId ?? "", content: m.content },
      ]);
    } else {
      turns.push({ role: "user", content: m.content });
    }
  }
  return { system, turns };
}

function toAnthropicTools(tools: ToolSpec[] | undefined) {
  if (!tools || tools.length === 0) return undefined;
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.inputSchema,
  }));
}

export class AnthropicProvider implements Provider {
  readonly name = "anthropic";
  private injected?: AnthropicLike;
  private cfg: ProviderConfig;
  private cached?: AnthropicLike;

  constructor(cfg: ProviderConfig = { type: "anthropic" }, client?: AnthropicLike) {
    this.cfg = cfg;
    this.injected = client;
  }

  /**
   * Resolve the client lazily. The real SDK throws at construction if no API
   * key is available, so we only build it on first use (and never in tests,
   * which inject a fake). The SDK reads ANTHROPIC_API_KEY from env when apiKey
   * is omitted.
   */
  private client(): AnthropicLike {
    if (this.injected) return this.injected;
    if (!this.cached) {
      this.cached = new Anthropic(
        this.cfg.apiKey ? { apiKey: this.cfg.apiKey } : {},
      ) as unknown as AnthropicLike;
    }
    return this.cached;
  }

  async listModels(): Promise<Model[]> {
    const client = this.client();
    if (!client.models?.list) return [];
    const res = await client.models.list();
    return res.data.map((m) => ({ id: m.id, label: m.display_name ?? m.id, provider: "anthropic" }));
  }

  async *stream(req: StreamRequest): AsyncIterable<SseEvent> {
    const { system, turns } = toAnthropicMessages(req.messages);
    const body: Record<string, unknown> = {
      model: req.model,
      max_tokens: req.maxTokens ?? 4096,
      messages: turns,
      stream: true,
    };
    if (system) body["system"] = system;
    const tools = toAnthropicTools(req.tools);
    if (tools) body["tools"] = tools;

    const streamIt = await this.client().messages.create(body);

    // Track the currently open tool_use content block, if any.
    let toolId = "";
    let toolName = "";
    let toolInput = "";

    for await (const ev of streamIt) {
      if (req.signal?.aborted) return;

      if (ev.type === "content_block_start" && ev.content_block?.type === "tool_use") {
        toolId = ev.content_block.id ?? "";
        toolName = ev.content_block.name ?? "";
        toolInput = "";
      } else if (ev.type === "content_block_delta") {
        if (ev.delta?.type === "text_delta" && ev.delta.text) {
          yield { type: "text", delta: ev.delta.text };
        } else if (ev.delta?.type === "input_json_delta" && ev.delta.partial_json) {
          toolInput += ev.delta.partial_json;
        }
      } else if (ev.type === "content_block_stop" && toolName) {
        let args: Record<string, unknown> = {};
        try {
          args = toolInput ? (JSON.parse(toolInput) as Record<string, unknown>) : {};
        } catch {
          args = {};
        }
        yield { type: "tool_call", id: toolId || `anthropic-${toolName}`, name: toolName, args };
        toolName = "";
        toolInput = "";
      } else if (ev.type === "message_delta" || ev.type === "message_stop") {
        const usage = toTokenUsage(ev.usage ?? ev.message?.usage);
        if (usage) {
          yield { type: "token_usage", in: usage.in, out: usage.out };
        }
      }
    }
  }
}
