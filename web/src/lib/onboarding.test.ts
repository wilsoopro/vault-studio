/**
 * web/src/lib/onboarding.test.ts — S1 onboarding rules: the provider-setup
 * prompt, the budget prompt and its dismissal, the 401 sign-in hint.
 */
import { describe, expect, it } from "vitest";
import { BUDGET_PROMPT_KEY, budgetPromptDismissed, dismissBudgetPrompt, isProviderSetupError, sessionProviderPrompt, showBudgetPrompt, showProviderPrompt, signInHint } from "./onboarding";

function memStorage(): Pick<Storage, "getItem" | "setItem"> {
  const m = new Map<string, string>();
  return { getItem: (k) => (m.has(k) ? m.get(k)! : null), setItem: (k, v) => void m.set(k, String(v)) };
}

describe("provider setup prompt", () => {
  it("shows for the mock provider (the fresh-install default)", () => {
    expect(showProviderPrompt({ providerType: "mock" })).toBe(true);
    expect(showProviderPrompt({ providerType: "bedrock" })).toBe(false);
    expect(showProviderPrompt({})).toBe(false);
  });

  it("shows after a credentials or provider error, not after an ordinary one", () => {
    for (const msg of [
      "No provider is configured. Open Settings → Providers to add one (Bedrock, Anthropic, or an OpenAI-compatible endpoint).",
      "CredentialsProviderError: Could not load credentials from any providers",
      "ExpiredTokenException: The security token included in the request is expired",
      "UnrecognizedClientException: The security token included in the request is invalid.",
      "AccessDeniedException: User is not authorized to perform: bedrock:InvokeModel",
      "401 {\"type\":\"error\",\"error\":{\"type\":\"authentication_error\",\"message\":\"invalid x-api-key\"}}",
      "connect ECONNREFUSED 127.0.0.1:11434",
      "fetch failed",
    ]) {
      expect(isProviderSetupError(msg), msg).toBe(true);
      expect(showProviderPrompt({ providerType: "bedrock", lastError: msg })).toBe(true);
    }
    for (const msg of ["no model selected", "tool read_file failed: ENOENT", "the run was cancelled", undefined]) {
      expect(isProviderSetupError(msg), String(msg)).toBe(false);
    }
  });
});

describe("session provider prompt (open transcript)", () => {
  const cred = "CredentialsProviderError: Could not load credentials from any providers";
  it("shows for an empty mock session, not once it has turns", () => {
    expect(sessionProviderPrompt([], "mock")).toBe(true);
    expect(sessionProviderPrompt([], "bedrock")).toBe(false);
    expect(sessionProviderPrompt([{ kind: "user" }, { kind: "assistant" }], "mock")).toBe(false);
  });

  it("shows while the LAST item is a provider-setup error; a later turn hides it", () => {
    expect(sessionProviderPrompt([{ kind: "user" }, { kind: "error", message: cred }], "bedrock")).toBe(true);
    expect(sessionProviderPrompt([{ kind: "user" }, { kind: "error", message: "no model selected" }], "bedrock")).toBe(false);
    expect(sessionProviderPrompt([{ kind: "error", message: cred }, { kind: "user" }, { kind: "assistant" }], "bedrock")).toBe(false);
  });
});

describe("budget prompt", () => {
  it("shows only while the budget is off and it was not dismissed", () => {
    expect(showBudgetPrompt("off", false)).toBe(true);
    expect(showBudgetPrompt("off", true)).toBe(false);
    expect(showBudgetPrompt("warn", false)).toBe(false);
    expect(showBudgetPrompt("block", false)).toBe(false);
    expect(showBudgetPrompt(undefined, false)).toBe(false);
    // vs-anim: hidden while the setup wizard is open (its Cost step owns the choice).
    expect(showBudgetPrompt("off", false, true)).toBe(false);
    expect(showBudgetPrompt("off", false, false)).toBe(true);
  });

  it("a dismissal persists in storage under the onboarding key", () => {
    const s = memStorage();
    expect(budgetPromptDismissed(s)).toBe(false);
    dismissBudgetPrompt(s);
    expect(s.getItem(BUDGET_PROMPT_KEY)).toBe("1");
    expect(budgetPromptDismissed(s)).toBe(true);
    // Blocked or absent storage never throws.
    expect(budgetPromptDismissed(undefined)).toBe(false);
    const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(budgetPromptDismissed(blocked)).toBe(false);
    expect(() => dismissBudgetPrompt(blocked)).not.toThrow();
  });
});

describe("401 sign-in hint", () => {
  it("names the data home when known, else ~/.vault-studio", () => {
    expect(signInHint()).toBe("Sign in with the link printed in the server terminal, or paste the token from ~/.vault-studio/token");
    expect(signInHint("~/studio-data")).toBe("Sign in with the link printed in the server terminal, or paste the token from ~/studio-data/token");
    expect(signInHint("  ")).toContain("~/.vault-studio/token");
  });
});
