/**
 * web/src/lib/bedrock-card.ts — the AWS Bedrock sign-in card's logic, kept
 * apart from the component so it is tested without a browser: which provider
 * entry the card edits, the save body, the model list it shows, and the one
 * line plus one fix shown for each failure code the server answers.
 */
import {
  awsCliSupportsLogin,
  bedrockConsoleUrl,
  friendlyBedrockModelName,
  isAnthropicModel,
  AWS_CLI_INSTALL_URL,
  BEDROCK_ANTHROPIC_FORM_URL,
  BEDROCK_DEFAULT_REGION,
  type BedrockAuthMode,
  type BedrockErrorCode,
} from "@shared/bedrock";
import type { AwsStatus, PublicConfig, SaveConfigBody } from "../api/client";
import { providerSaveBody, providersFromConfig } from "./setup-wizard";

/** The three ways to sign in, in the order the card shows them. */
export type BedrockChoice = "signin" | "keys" | "apikey";

/** The choice that matches what is stored (nothing stored = Sign in with AWS). */
export function choiceForAuth(auth: BedrockAuthMode | undefined): BedrockChoice {
  return auth === "keys" ? "keys" : auth === "bearer" ? "apikey" : "signin";
}

/** The words of the "remove what is saved" confirm: one key or a set of keys, as the button said. */
export function removeSavedWords(saved: BedrockAuthMode | undefined): { title: string; confirmLabel: string; body: string } {
  const after = "AWS Bedrock stops working in Studio until you sign in again or paste";
  return saved === "bearer"
    ? { title: "Remove the saved key?", confirmLabel: "Remove saved key", body: `It is deleted from this computer. ${after} a new key.` }
    : { title: "Remove the saved AWS keys?", confirmLabel: "Remove saved keys", body: `They are deleted from this computer. ${after} new keys.` };
}

/**
 * The config entry the card edits: the default provider when it is Bedrock,
 * else the first Bedrock provider, else a free name for a new one.
 */
export function bedrockProviderName(config: PublicConfig | undefined): string {
  const providers = config?.providers ?? {};
  if (config && providers[config.defaultProvider]?.type === "bedrock") return config.defaultProvider;
  const found = Object.entries(providers).find(([, p]) => p.type === "bedrock")?.[0];
  if (found) return found;
  // "bedrock" may already name a provider of another type; never overwrite that one.
  let name = "bedrock";
  for (let n = 2; providers[name]; n++) name = `bedrock-${n}`;
  return name;
}

/** The region the card starts on: the saved one, else the default. */
export function bedrockRegionOf(config: PublicConfig | undefined, name: string): string {
  const p = config?.providers[name];
  return (p?.type === "bedrock" && p.region) || BEDROCK_DEFAULT_REGION;
}

/**
 * The save that creates or updates the card's Bedrock entry with `region`.
 * With `model` it also makes this provider and model the default for new
 * chats. Without it the current default is kept, unless there is no usable
 * default yet (first run), when this provider becomes it.
 */
export function bedrockSaveBody(config: PublicConfig, name: string, region: string, model?: string): SaveConfigBody {
  const existing = providersFromConfig(config)[name];
  const input = { ...(existing?.type === "bedrock" ? existing : {}), type: "bedrock", region };
  const body: SaveConfigBody = providerSaveBody(config, name, input, model);
  const current = config.providers[config.defaultProvider];
  if (model === undefined && current && config.defaultProvider !== name) {
    body.defaultProvider = config.defaultProvider;
    if (config.defaultModel) body.defaultModel = config.defaultModel;
    else delete body.defaultModel;
  }
  return body;
}

/**
 * The save that makes the card's Bedrock entry the default provider (the
 * setup wizard's Next on the Sign in step, once the card's test passed). Its saved region and, when it already
 * is the default, its model are kept; an entry the card never saved is
 * created on the default region.
 */
export function bedrockDefaultBody(config: PublicConfig, name: string): SaveConfigBody {
  const existing = providersFromConfig(config)[name];
  return providerSaveBody(config, name, { ...(existing?.type === "bedrock" ? existing : {}), type: "bedrock", region: bedrockRegionOf(config, name) });
}

/** Whether "Sign in with AWS" can run: the AWS CLI is there and new enough for the browser sign-in. */
export type AwsCliState = "checking" | "ready" | "missing" | "old";

export function awsCliState(status: AwsStatus | undefined): AwsCliState {
  if (!status) return "checking";
  if (!status.cli.installed) return "missing";
  return awsCliSupportsLogin(status.cli.version) ? "ready" : "old";
}

export interface ModelChoice {
  id: string;
  name: string;
}

/**
 * The plain list a passed test shows: each model once by its short name
 * ("Claude Sonnet 4.5"). Several ids can share a name (one per geography);
 * the first is kept, except that the current default always stays in.
 */
export function modelChoices(models: readonly { id: string; label?: string }[], current?: string): ModelChoice[] {
  const byName = new Map<string, ModelChoice>();
  for (const m of models) {
    const name = friendlyBedrockModelName(m.label, m.id);
    if (!byName.has(name) || m.id === current) byName.set(name, { id: m.id, name });
  }
  return [...byName.values()];
}

/** The one fix offered beside a failure line. */
export type BedrockFix =
  | { kind: "sign-in" }
  | { kind: "link"; label: string; href: string }
  | { kind: "none" };

export interface BedrockFailure {
  line: string;
  fix: BedrockFix;
}

/** One line and one fix per failure code. `model` picks the Anthropic form link for an Anthropic model. */
export function bedrockFailure(code: BedrockErrorCode | undefined, opts: { region?: string; model?: string } = {}): BedrockFailure {
  switch (code) {
    case "no-credentials":
      return { line: "No credentials found. Press Sign in with AWS or paste keys.", fix: { kind: "sign-in" } };
    case "expired":
      return { line: "Sign-in expired. Press Sign in with AWS again.", fix: { kind: "sign-in" } };
    case "model-access":
      return {
        line: "Model not enabled in this region. Open Bedrock to turn it on.",
        fix: isAnthropicModel(opts.model)
          ? { kind: "link", label: "Open the Anthropic form in Bedrock", href: BEDROCK_ANTHROPIC_FORM_URL }
          : { kind: "link", label: "Open Bedrock in the AWS console", href: bedrockConsoleUrl(opts.region) },
      };
    case "unrecognized":
      return { line: "AWS did not accept these keys in this region. Check both.", fix: { kind: "none" } };
    case "region":
      return { line: "Bedrock could not be reached in this region. Pick another region.", fix: { kind: "none" } };
    case "access-denied":
      return {
        line: "This sign-in is not allowed to use Bedrock. Ask your AWS admin.",
        fix: { kind: "link", label: "Open Bedrock in the AWS console", href: bedrockConsoleUrl(opts.region) },
      };
    default:
      return { line: "The test failed. Check your connection, then try again.", fix: { kind: "none" } };
  }
}

/**
 * The line after "Sign in with AWS" (or "Refresh AWS sign-in"): a window
 * opened, or, where Studio cannot open one (not Windows), the command to run
 * in a terminal. The second is a next step, not a failure.
 */
export function awsSignInLine(r: { opened?: boolean; command?: string }): { ok: true; text: string; command?: string } {
  if (r.opened === false && r.command) return { ok: true, text: "Run this in your terminal, then press Check it works:", command: r.command };
  return { ok: true, text: "A sign-in window opened. Finish there, then press Check it works." };
}

export { AWS_CLI_INSTALL_URL };
