/**
 * web/src/lib/demo-ai.ts — the plain names of the built-in demo AI. Its
 * provider type and id stay "mock" and its models "mock-small" and
 * "mock-large" (config, sessions and tests use them); a user reads "Demo AI"
 * and "Demo model" instead.
 */
export const DEMO_AI_TYPE = "mock";
export const DEMO_AI_NAME = "Demo AI";
export const DEMO_MODEL_NAME = "Demo model";
export const DEMO_AI_HELP = "Echoes your message. Pick a real AI to get answers.";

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

/** What to show for a provider type on a chip: "demo" for the demo AI, else the type. */
export function providerTypeWord(type: string): string {
  return type === DEMO_AI_TYPE ? "demo" : type;
}
