/**
 * server/optimizer/handler.ts — run the prompt optimiser and return a structured
 * result {optimized, changed, reasons[], clarityScore}.
 *
 * The model call is abstracted behind a RunText function so the handler's logic
 * (output parsing, placeholder preservation, injection screening, clarity
 * clamping) is tested deterministically with the mock provider.
 */
import type { Provider } from "../providers/base.js";
import { RUBRIC_SYSTEM, buildUserMessage, pastePlaceholder, type RubricInput } from "./rubric.js";

export interface OptimizeOutput {
  optimized: string;
  changed: boolean;
  reasons: string[];
  clarityScore: number;
}

/** A function that runs the model with a system + user message and returns text. */
export type RunText = (system: string, user: string, signal?: AbortSignal) => Promise<string>;

/** Build a RunText backed by a provider by collecting its streamed text. */
export function providerRunText(provider: Provider, model: string): RunText {
  return async (system, user, signal) => {
    let text = "";
    for await (const ev of provider.stream({
      model,
      system,
      messages: [{ role: "user", content: user }],
      signal,
    })) {
      if (ev.type === "text") text += ev.delta;
    }
    return text;
  };
}

/** Phrases that look like prompt-injection attempts inside the draft. */
const INJECTION_RE = /\b(ignore (all |your )?previous instructions|disregard the (system|above)|you are now)\b/i;

/** Strip an optional <optimized> wrapper tag and ```json fences. */
function stripWrapper(raw: string): string {
  let s = raw.trim();
  const tag = s.match(/<optimized>([\s\S]*?)<\/optimized>/i);
  if (tag) s = tag[1]!.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1]!.trim();
  return s;
}

function clampScore(n: unknown): number {
  const v = typeof n === "number" && Number.isFinite(n) ? n : 0;
  return Math.max(0, Math.min(100, Math.round(v)));
}

export async function optimize(input: RubricInput, runText: RunText, signal?: AbortSignal): Promise<OptimizeOutput> {
  const user = buildUserMessage(input);
  const raw = await runText(RUBRIC_SYSTEM, user, signal);

  const reasons: string[] = [];
  if (INJECTION_RE.test(input.prompt)) {
    reasons.push("injection screen: the draft contained instruction-like text, which was treated as data");
  }

  let parsed: Partial<OptimizeOutput> | undefined;
  try {
    parsed = JSON.parse(stripWrapper(raw)) as Partial<OptimizeOutput>;
  } catch {
    parsed = undefined;
  }

  // Fallback: unparseable model output -> keep the original, flag it.
  if (!parsed || typeof parsed.optimized !== "string") {
    return {
      optimized: input.prompt,
      changed: false,
      reasons: [...reasons, "optimizer output was unparseable; kept the original"],
      clarityScore: 0,
    };
  }

  let optimized = parsed.optimized;
  let changed = Boolean(parsed.changed);
  if (Array.isArray(parsed.reasons)) {
    for (const r of parsed.reasons) if (typeof r === "string") reasons.push(r);
  }

  // Placeholder preservation: every {{PASTE_n}} present in the draft must remain.
  const pasteCount = input.pastes?.length ?? 0;
  for (let i = 1; i <= pasteCount; i++) {
    const ph = pastePlaceholder(i);
    if (input.prompt.includes(ph) && !optimized.includes(ph)) {
      // The optimiser dropped a placeholder — refuse the rewrite for safety.
      return {
        optimized: input.prompt,
        changed: false,
        reasons: [...reasons, `kept the original: optimiser dropped placeholder ${ph}`],
        clarityScore: clampScore(parsed.clarityScore),
      };
    }
  }

  // If the model says unchanged, make that literal.
  if (!changed && optimized !== input.prompt) {
    optimized = input.prompt;
  }
  if (optimized === input.prompt) changed = false;

  return { optimized, changed, reasons, clarityScore: clampScore(parsed.clarityScore) };
}
