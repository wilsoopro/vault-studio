/**
 * web/src/lib/onboarding.ts — S1 onboarding: the first-run prompts' rules.
 *
 * PURE (no React, no store) so the rules are unit-tested:
 *  - `isProviderSetupError`: a chat send error that means "this provider has
 *    no working credentials / is not set up" (as opposed to a model or tool
 *    error), so the transcript can offer Settings → Providers.
 *  - `showProviderPrompt`: the Chat "Set up a provider" prompt shows while the
 *    pane's provider is the mock (the fresh-install default) or after such an
 *    error.
 *  - the "Set a monthly budget" prompt: shown while the budget is off and the
 *    user has not dismissed it. The dismissal uses the same small per-browser
 *    store the section intros use (localStorage), never config.json.
 */

/** localStorage key holding "1" once the budget prompt was dismissed or acted on. */
export const BUDGET_PROMPT_KEY = "vault-studio.onboarding.budgetPrompted";

/** The text the 401 card shows (the data home name, or ~/.vault-studio when it is not known). */
export function signInHint(dataHome?: string): string {
  const home = dataHome && dataHome.trim() !== "" ? dataHome.trim() : "~/.vault-studio";
  return `Sign in with the link printed in the server terminal, or paste the token from ${home}/token`;
}

// Credential / provider-setup failures across the providers Studio ships:
// the server's own "no provider" text, AWS SDK credential and auth errors,
// API-key errors, and an endpoint (local Ollama) that is not running.
const PROVIDER_ERROR_RE = new RegExp(
  [
    "no provider is configured",
    "unknown provider",
    "credential",
    "security token",
    "expiredtoken",
    "unrecognizedclient",
    "invalidsignature",
    "accessdenied",
    "access denied",
    "not authorized",
    "api[ _-]?key",
    "authentication",
    "unauthorized",
    "\\b401\\b",
    "\\b403\\b",
    "econnrefused",
    "fetch failed",
    "could not resolve",
    "region is missing",
  ].join("|"),
  "i",
);

/** True when a send error means the provider is not set up (credentials, key, endpoint). */
export function isProviderSetupError(message: string | undefined): boolean {
  return typeof message === "string" && PROVIDER_ERROR_RE.test(message);
}

/** Whether the Chat "Set up a provider" prompt shows. */
export function showProviderPrompt(opts: { providerType?: string | undefined; lastError?: string | undefined }): boolean {
  return opts.providerType === "mock" || isProviderSetupError(opts.lastError);
}

/**
 * The same rule for an open session's transcript: an EMPTY session on the
 * mock provider, or a session whose LAST item is a provider-setup error (a
 * later successful turn hides it again).
 */
export function sessionProviderPrompt(items: readonly { kind: string; message?: string }[], providerType: string | undefined): boolean {
  const last = items[items.length - 1];
  return showProviderPrompt({
    providerType: items.length === 0 ? providerType : undefined,
    lastError: last?.kind === "error" ? last.message : undefined,
  });
}

/** True once the user dismissed (or acted on) the budget prompt in this browser. */
export function budgetPromptDismissed(storage: Pick<Storage, "getItem"> | undefined): boolean {
  try {
    return storage?.getItem(BUDGET_PROMPT_KEY) === "1";
  } catch {
    return false;
  }
}

/** Remember the dismissal (storage blocked: it lasts for this page only). */
export function dismissBudgetPrompt(storage: Pick<Storage, "setItem"> | undefined): void {
  try {
    storage?.setItem(BUDGET_PROMPT_KEY, "1");
  } catch {
    /* storage blocked */
  }
}

/**
 * Whether the "Set a monthly budget" prompt shows. vs-anim: never while the
 * setup wizard is open, whose own Cost step owns that choice.
 */
export function showBudgetPrompt(budgetMode: string | undefined, dismissed: boolean, setupOpen = false): boolean {
  return budgetMode === "off" && !dismissed && !setupOpen;
}
