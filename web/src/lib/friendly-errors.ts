/**
 * web/src/lib/friendly-errors.ts — turn a raw server or provider error into
 * plain words and ONE next step a non-technical user can click.
 *
 * Pure (no React, no store) so the rules are unit-tested. The raw message is
 * never hidden: the UI keeps it under "Details" for support.
 */

export type FixAction =
  | "use-cli-agent"
  | "aws-sign-in"
  | "open-providers"
  | "open-budget"
  | "open-command-centre"
  | "retry"
  | "pick-model";

export interface FriendlyError {
  title: string;
  hint: string;
  action?: { kind: FixAction; label: string };
}

interface Rule {
  test: RegExp;
  result: FriendlyError;
}

const RULES: Rule[] = [
  {
    test: /restricts its tools.*controls its own tools/i,
    result: {
      title: "This agent can't run with an agent CLI",
      hint: "Kiro, Claude, Antigravity and Codex CLIs use their own tools. Switch this chat to the cli agent and send again.",
      action: { kind: "use-cli-agent", label: "Switch to cli agent" },
    },
  },
  {
    test: /expiredtoken|token.*expired|expired.*token|security token|unrecognizedclient|credentials? (could not|not) (be )?(loaded|found)|could not load credentials|sso.*(expired|session)/i,
    result: {
      title: "Your AWS sign-in has expired",
      hint: "Sign in again, then press Retry.",
      action: { kind: "aws-sign-in", label: "Refresh AWS sign-in" },
    },
  },
  {
    test: /budget_blocked|monthly budget|over (the|your) budget/i,
    result: {
      title: "You've reached your monthly spending limit",
      hint: "Raise the limit or wait for next month. Nothing more was charged.",
      action: { kind: "open-budget", label: "Change limit" },
    },
  },
  {
    test: /kill switch/i,
    result: {
      title: "Studio is paused",
      hint: "The safety switch is on, so builds and automations do not run. Turn it off in the Command Centre when you're ready.",
      action: { kind: "open-command-centre", label: "Open Command Centre" },
    },
  },
  {
    test: /accessdenied|access denied|not authorized to (perform|invoke)|don't have access to the model|model access/i,
    result: {
      title: "Your account can't use this model",
      hint: "Pick another model, or ask your AWS admin to turn on access to this one in Bedrock.",
      action: { kind: "pick-model", label: "Pick another model" },
    },
  },
  {
    test: /throttl|too many requests|rate exceeded|\b429\b|serviceunavailable|overloaded/i,
    result: {
      title: "The AI service is busy",
      hint: "Wait a few seconds and try again.",
      action: { kind: "retry", label: "Retry" },
    },
  },
  {
    test: /no provider is configured|unknown provider|region is missing|api[ _-]?key|not set up/i,
    result: {
      title: "This AI isn't set up yet",
      hint: "Connect an account in Settings, then send again.",
      action: { kind: "open-providers", label: "Set up" },
    },
  },
  {
    test: /pick a model|no model|model.*(required|missing)/i,
    result: {
      title: "Choose a model first",
      hint: "Pick a model in the chat bar, then send again.",
      action: { kind: "pick-model", label: "Pick a model" },
    },
  },
  {
    // Kiro CLI could not find a home folder inside the private folder Studio
    // gives it per chat. Studio now prepares that folder on Windows, so this
    // is rare; the user's own Kiro settings remain the way round it.
    test: /home directory not found/i,
    result: {
      title: "Kiro CLI couldn't start",
      hint: "Kiro CLI could not start in the private folder Studio gives it for a chat. Open Settings, find Kiro CLI under AI tools on this computer, turn on \"Use my own agents & plugins\", then send again.",
      action: { kind: "open-providers", label: "Open Settings" },
    },
  },
  {
    test: /not installed|enoent|not found on path|spawn .* enoent/i,
    result: {
      title: "That program isn't installed on this computer",
      hint: "Open Settings to install it or choose a different AI.",
      action: { kind: "open-providers", label: "Open Settings" },
    },
  },
  {
    test: /failed to fetch|econnrefused|fetch failed|network/i,
    result: {
      title: "Studio couldn't reach the service",
      hint: "Check Studio is running and you're online, then retry.",
      action: { kind: "retry", label: "Retry" },
    },
  },
  {
    test: /timed? ?out|no reply within/i,
    result: {
      title: "No reply in time",
      hint: "The AI took too long. Try again, or ask for something shorter.",
      action: { kind: "retry", label: "Retry" },
    },
  },
];

/** The plain-language version of an error, or undefined when no rule knows it (show the raw text). */
export function friendlyError(message: string | undefined): FriendlyError | undefined {
  if (!message) return undefined;
  return RULES.find((r) => r.test.test(message))?.result;
}
