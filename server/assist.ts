/**
 * server/assist.ts — one short question to the user's own model, with NO
 * tools, for the places where Studio needs to *understand* something rather
 * than do something (JARVIS: "which of my commands did that sentence mean?";
 * the CI Engine: "explain this repeated pattern in plain words").
 *
 * The same rules as the meeting brief and the mail triage (calendar/api.ts,
 * brief/api.ts):
 *  - only plain API provider types (TRIAGE_PROVIDER_TYPES, an allow-list): an
 *    agent CLI runs its own tools, so `tools: []` would not disarm it;
 *  - `tools: []`: the model is offered nothing it could call, and a tool call
 *    it emits anyway is ignored (named in the log, never run);
 *  - asked through the metered provider and the budget gate, so the call
 *    shows in Usage and stops at the monthly cap;
 *  - a hard timeout and a reply cap; errors are redacted and one line.
 *
 * The caller owns the prompt and MUST treat the reply as untrusted text: it
 * parses and validates it against its own data and never executes it.
 */
import type { Config } from "../shared/types.js";
import { TRIAGE_PROVIDER_TYPES } from "./brief/api.js";
import type { Provider } from "./providers/base.js";
import { providerConfigOf, resolveProviderName } from "./providers/registry.js";
import { redactString, secretList, type SecretSource } from "./redact.js";
import type { GateResult } from "./usage/budget.js";
import { SETTINGS_PATHS as SP } from "../shared/settings-paths.js";

export type AssistUnavailable = "no-provider" | "provider-type" | "no-model" | "budget" | "failed";

export type AssistReply = { ok: true; text: string; model: string } | { ok: false; reason: AssistUnavailable; message: string };

export interface AssistDeps {
  config: Config;
  makeProvider: (name: string) => Provider;
  budgetGate: (model?: string) => GateResult;
  secrets?: SecretSource;
  log?: (msg: string) => void;
  timeoutMs?: number;
  maxChars?: number;
}

export interface Assist {
  /** Whether a question could be asked right now (no model call is made). */
  available(): { ok: true; model: string } | { ok: false; reason: AssistUnavailable; message: string };
  ask(what: string, system: string, user: string): Promise<AssistReply>;
}

export const ASSIST_TIMEOUT_MS = 20_000;
export const ASSIST_MAX_CHARS = 4_000;

export function createAssist(deps: AssistDeps): Assist {
  const log = deps.log ?? ((m: string) => console.warn(m));
  const timeoutMs = deps.timeoutMs ?? ASSIST_TIMEOUT_MS;
  const maxChars = deps.maxChars ?? ASSIST_MAX_CHARS;
  const redact = (s: string): string => redactString(s, { secrets: secretList(deps.secrets) });

  function resolve(): { ok: true; provider: string; model: string } | { ok: false; reason: AssistUnavailable; message: string } {
    let provider: string;
    try {
      provider = resolveProviderName(deps.config);
    } catch {
      return { ok: false, reason: "no-provider", message: `no provider is configured (${SP.ai})` };
    }
    const pc = providerConfigOf(deps.config, provider);
    if (!pc) return { ok: false, reason: "no-provider", message: `no provider is configured (${SP.ai})` };
    if (!TRIAGE_PROVIDER_TYPES.has(pc.type)) {
      return { ok: false, reason: "provider-type", message: `this needs a plain API provider (${[...TRIAGE_PROVIDER_TYPES].join(", ")}), not "${pc.type}": an agent CLI runs its own tools` };
    }
    const model = deps.config.defaultModel ?? "";
    if (!model) return { ok: false, reason: "no-model", message: `no default model is set (${SP.ai})` };
    return { ok: true, provider, model };
  }

  function available(): ReturnType<Assist["available"]> {
    const r = resolve();
    return r.ok ? { ok: true, model: r.model } : r;
  }

  async function ask(what: string, system: string, user: string): Promise<AssistReply> {
    const r = resolve();
    if (!r.ok) return r;
    const budget = deps.budgetGate(r.model);
    if (budget.blocked) return { ok: false, reason: "budget", message: budget.message };
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    timer.unref?.();
    let text = "";
    let error: string | undefined;
    let toolCalls = 0;
    try {
      // tools: [] — the model is offered nothing it could call.
      for await (const e of deps.makeProvider(r.provider).stream({ model: r.model, system, messages: [{ role: "user", content: user }], tools: [], signal: ac.signal })) {
        if (e.type === "text") text += e.delta;
        else if (e.type === "tool_call") toolCalls++;
        else if (e.type === "error") error = e.message;
        if (text.length > maxChars) break;
      }
    } catch (err) {
      error = ac.signal.aborted ? `timed out after ${Math.round(timeoutMs / 1000)} s` : (err as Error).message;
    } finally {
      clearTimeout(timer);
    }
    if (toolCalls > 0) log(`[assist] the ${what} model asked to use ${toolCalls} tool(s); ignored — it has no tools`);
    if (!text.trim()) {
      const why = redact(error ?? "the model returned nothing").replace(/\s+/g, " ").slice(0, 200);
      log(`[assist] ${what} failed: ${why}`);
      return { ok: false, reason: "failed", message: why };
    }
    return { ok: true, text: text.slice(0, maxChars), model: r.model };
  }

  return { available, ask };
}

/**
 * The first JSON object in a model reply (models wrap JSON in prose or a code
 * fence). Returns undefined when there is none or it does not parse.
 */
export function firstJsonObject(text: string): Record<string, unknown> | undefined {
  const start = text.indexOf("{");
  if (start === -1) return undefined;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        try {
          const v: unknown = JSON.parse(text.slice(start, i + 1));
          return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
        } catch {
          return undefined;
        }
      }
    }
  }
  return undefined;
}
