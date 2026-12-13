/**
 * web/src/lib/site-decoder-models.ts — the choices for the setup's second
 * question, "Which AI should it use?", built from the user's own AI services.
 *
 * The question is optional. Site Decoder's program has its own default
 * model, used when nothing is saved (the list's first choice). It also takes
 * any AWS Bedrock model name when it starts, so the user's AWS Bedrock
 * services are offered below that; any other name can still be typed under
 * "Type the model's exact name instead". "Same as my chat" is offered when the AI for
 * new chats is itself a Bedrock model.
 */
import type { Model } from "@shared/types";

/** The names the server accepts (shared/types.ts SlackerConfigSchema.model): they follow a flag, so no leading "-". */
export const AI_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,199}$/;
/** The select value that stands for "Same as my chat". */
export const SAME_AS_CHAT = "__same_as_chat__";
export const SAME_AS_CHAT_LABEL = "Same as my chat";

export interface AiChoice {
  id: string;
  label: string;
}

export interface AiChoices {
  /** An AI service Site Decoder can use is set up. */
  hasService: boolean;
  /** The AI for new chats, when the program can use it. */
  sameAsChat?: AiChoice;
  /** One group per service, in the order the services are saved. */
  groups: { service: string; models: AiChoice[] }[];
}

export interface AiChoiceInput {
  providers: Readonly<Record<string, { type: string }>>;
  defaultProvider: string;
  defaultModel: string | null | undefined;
  /** Each service's model list as the app last read it. */
  lists: Readonly<Record<string, { models: readonly Model[] } | undefined>>;
}

/** The services whose models the program can be given. */
export function usableServices(providers: AiChoiceInput["providers"]): string[] {
  return Object.keys(providers).filter((name) => providers[name]?.type === "bedrock");
}

export function aiChoices(input: AiChoiceInput): AiChoices {
  const services = usableServices(input.providers);
  const groups = services
    .map((service) => ({
      service: service === "bedrock" ? "AWS Bedrock" : service,
      models: (input.lists[service]?.models ?? []).filter((m) => AI_NAME_RE.test(m.id)).map((m) => ({ id: m.id, label: m.label ?? m.id })),
    }))
    .filter((g) => g.models.length > 0);
  const chat = input.defaultModel ?? "";
  const same = services.includes(input.defaultProvider) && AI_NAME_RE.test(chat);
  return { hasService: services.length > 0, ...(same ? { sameAsChat: { id: chat, label: SAME_AS_CHAT_LABEL } } : {}), groups };
}

/** The select's value for the saved AI: "Same as my chat" when it is the chat's, else its own name ("" = none yet). */
export function selectedChoice(choices: AiChoices, saved: string): string {
  if (!saved) return "";
  return choices.sameAsChat?.id === saved ? SAME_AS_CHAT : saved;
}

/** The saved AI is not in any list (it was typed in), so the select needs a row of its own for it. */
export function isOwnChoice(choices: AiChoices, saved: string): boolean {
  if (!saved || choices.sameAsChat?.id === saved) return false;
  return !choices.groups.some((g) => g.models.some((m) => m.id === saved));
}
