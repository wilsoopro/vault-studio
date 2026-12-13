import { SETTINGS_PATHS as SP } from "@shared/settings-paths";
/**
 * web/src/lib/demo-ai.ts — the plain names of the built-in demo AI. Its
 * provider type and id stay "mock" and its models "mock-small" and
 * "mock-large" (config, sessions and tests use them); a user reads "Demo AI"
 * and "Demo model" instead.
 */
export const DEMO_AI_TYPE = "mock";
export const DEMO_AI_NAME = "Demo AI";
export const DEMO_MODEL_NAME = "Demo model";
// The help line lives in shared/ so the server's model list says the same words.
import { DEMO_AI_HELP } from "@shared/demo-ai";
export { DEMO_AI_HELP };
/**
 * The note on Connections while the demo AI is set up. A plain note, not an
 * alert: the setup wizard itself offers the demo AI as the chat AI.
 */
export const DEMO_AI_NOTE = `${DEMO_AI_NAME} is set up. It echoes your message and gives no real answers. To get answers, pick a real AI in ${SP.ai}.`;

/** Is this provider entry the built-in demo AI? */
export function isDemoAi(pc: { type?: string } | undefined): boolean {
  return pc?.type === DEMO_AI_TYPE;
}

/**
 * The name to show for a provider entry: "Demo AI" for the demo entry under
 * its stock name, undefined for every other provider (the caller keeps its
 * own rule). A demo entry the user renamed keeps the user's name.
 */
export function demoAiName(name: string, pc: { type?: string } | undefined): string | undefined {
  return isDemoAi(pc) && name === DEMO_AI_TYPE ? DEMO_AI_NAME : undefined;
}

/** The name to show for a demo model id, or undefined when the id is not one of the demo AI's. */
export function demoModelName(id: string | undefined): string | undefined {
  if (id === "mock-small") return DEMO_MODEL_NAME;
  if (id === "mock-large") return `${DEMO_MODEL_NAME} (large)`;
  return undefined;
}

/**
 * The one line Settings shows in place of a model box while the demo AI is
 * picked: the model's plain name, then what it does. No raw id.
 */
export function demoModelLine(id: string | undefined): string {
  return `${demoModelName(id) ?? DEMO_MODEL_NAME}. ${DEMO_AI_HELP}`;
}

/** What to show for a provider type on a chip: "demo" for the demo AI, else the type. */
export function providerTypeWord(type: string): string {
  return type === DEMO_AI_TYPE ? "demo" : type;
}
