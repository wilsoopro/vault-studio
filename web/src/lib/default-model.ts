/**
 * web/src/lib/default-model.ts — the choices for "Which model?" in Settings >
 * Your AI. The list shows friendly names; the raw model id is only ever in
 * the value that is saved and in the "Type the model's exact name instead" fold.
 */
import type { Model } from "@shared/types";
import { friendlyBedrockModelName } from "@shared/bedrock";

export interface ModelOption {
  id: string;
  label: string;
}

/**
 * The name "Which AI should new chats use?" shows for a saved AI service. The
 * stock AWS Bedrock entry is saved under the id "bedrock"; a reader sees
 * "AWS Bedrock". An entry the user named keeps the user's name.
 */
export function aiServiceName(name: string, type: string | undefined): string {
  return name === "bedrock" && type === "bedrock" ? "AWS Bedrock" : name;
}

/** The first choice: no model saved, so each chat picks its own. */
export const NO_DEFAULT_MODEL_LABEL = "Choose in each chat";

export interface ModelOptionsInput {
  /** The chosen AI's models as last read ("Show my models"); empty before that. */
  models: readonly Pick<Model, "id" | "label">[];
  /** The model in the form ("" = none). */
  current: string;
  /** The chosen AI is AWS Bedrock, whose names carry a region and a vendor word. */
  bedrock: boolean;
}

/**
 * The dropdown's rows: "Choose in each chat", then the current model when the
 * list does not hold it (not loaded yet, or typed in), then the list.
 */
export function modelOptions(input: ModelOptionsInput): ModelOption[] {
  const name = (label: string | undefined, id: string): string => (input.bedrock ? friendlyBedrockModelName(label, id) : (label ?? "").trim() || id);
  const listed = input.models.map((m) => ({ id: m.id, label: name(m.label, m.id) }));
  const current = input.current.trim();
  const own = current && !listed.some((m) => m.id === current) ? [{ id: current, label: name(undefined, current) }] : [];
  return [{ id: "", label: NO_DEFAULT_MODEL_LABEL }, ...own, ...listed];
}
