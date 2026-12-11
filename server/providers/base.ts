/**
 * server/providers/base.ts — the provider contract every adapter implements.
 *
 * A provider turns a conversation + tool definitions into a stream of SSE
 * events. By convention a provider's stream() emits ONLY the model-produced
 * events: `text`, `tool_call`, `token_usage`, and (on failure) `error`. It does
 * NOT emit `approval_request`, `tool_result`, `diff`, `yolo`, or `done` — those
 * are the orchestrator's job (see server/sse.ts). When a model turn finishes
 * with pending tool_calls the orchestrator runs them and calls stream() again;
 * when a turn finishes with no tool_calls the orchestrator emits `done`.
 *
 * One exception (phase 3, item 4): an external agent-CLI provider
 * (providers/cli) runs tools INSIDE the CLI. It marks those `tool_call`s
 * `external: true` and emits the CLI's own `tool_result` for them; the
 * orchestrator only displays them and never executes them.
 */
import type { Model, ModelListResponse, ProviderMessage, SseEvent } from "../../shared/types.js";

/** A tool advertised to the model: name + description + JSON Schema for args. */
export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema object describing the tool's arguments. */
  inputSchema: Record<string, unknown>;
}

/** A single model-turn request. */
export interface StreamRequest {
  messages: ProviderMessage[];
  system?: string;
  tools?: ToolSpec[];
  model: string;
  /** Caller abort signal (e.g. the user clicked Stop). */
  signal?: AbortSignal;
  /**
   * Cap on the model's reply. Omitted means the provider's own default
   * (Bedrock: the model's maximum; Anthropic: 4096). The Morning brief sets
   * this so a 25-message triage JSON is not cut off mid-object.
   */
  maxTokens?: number;
}

export interface Provider {
  /** Stable provider name (matches the key in config.providers). */
  readonly name: string;
  /** Models this provider can serve (may hit the network for real providers). */
  listModels(): Promise<Model[]>;
  /**
   * The same list plus how it was read, for the composer's model picker
   * (GET /api/models). Optional: a provider without it is "live" when
   * listModels() resolves and "error" when it throws (see listModelsWithStatus).
   */
  listModelsDetailed?(): Promise<ModelListResponse>;
  /** Stream one model turn as SSE events. */
  stream(req: StreamRequest): AsyncIterable<SseEvent>;
}

/**
 * GET /api/models for one provider: its list and how it was read. A listing
 * that throws is an expected outcome (expired credentials, a server that is
 * down), so it answers with status "error" and the provider's own message
 * instead of failing the request.
 */
export async function listModelsWithStatus(provider: Provider, now: () => number = Date.now): Promise<ModelListResponse> {
  try {
    if (provider.listModelsDetailed) return await provider.listModelsDetailed();
    const models = await provider.listModels();
    return { models, status: "live", fetchedAt: now() };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { models: [], status: "error", detail: message || "The provider could not list its models." };
  }
}

/**
 * Normalise a provider's raw usage object into the SSE `{ in, out }` shape.
 *
 * This is the ONE place token usage is read, so every adapter emits the exact
 * same `token_usage` event the UI chip consumes regardless of the upstream
 * field names: Bedrock Converse metadata uses `inputTokens`/`outputTokens`,
 * Anthropic uses `input_tokens`/`output_tokens`, and OpenAI-compatible servers
 * use `prompt_tokens`/`completion_tokens`. Returns undefined when neither a
 * usable input nor output count is present, so a provider only emits a chip
 * when it actually reported usage.
 */
export function toTokenUsage(raw: unknown): { in: number; out: number } | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const u = raw as Record<string, unknown>;
  const pick = (...keys: string[]): number | undefined => {
    for (const k of keys) {
      const v = u[k];
      if (typeof v === "number" && Number.isFinite(v)) return v;
    }
    return undefined;
  };
  const input = pick("inputTokens", "input_tokens", "prompt_tokens", "input");
  const output = pick("outputTokens", "output_tokens", "completion_tokens", "output");
  if (input === undefined && output === undefined) return undefined;
  return { in: input ?? 0, out: output ?? 0 };
}
