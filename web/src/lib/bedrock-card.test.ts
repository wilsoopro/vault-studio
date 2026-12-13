/**
 * web/src/lib/bedrock-card.test.ts — the Bedrock sign-in card's logic: which
 * entry it edits, what it saves, the model list, and the one line plus one
 * fix shown for every failure code.
 */
import { describe, expect, it } from "vitest";
import { BEDROCK_ANTHROPIC_FORM_URL, type BedrockErrorCode } from "@shared/bedrock";
import type { PublicConfig } from "../api/client";
import {
  awsCliState,
  bedrockDefaultBody,
  bedrockFailure,
  bedrockProviderName,
  bedrockRegionOf,
  bedrockSaveBody,
  choiceForAuth,
  modelChoices,
  removeSavedWords,
} from "./bedrock-card";

describe("removeSavedWords", () => {
  it("says key for one saved key and keys for a saved pair, as the button did", () => {
    expect(removeSavedWords("bearer")).toEqual({
      title: "Remove the saved key?",
      confirmLabel: "Remove saved key",
      body: "It is deleted from this computer. AWS Bedrock stops working in Studio until you sign in again or paste a new key.",
    });
    expect(removeSavedWords("keys")).toEqual({
      title: "Remove the saved AWS keys?",
      confirmLabel: "Remove saved keys",
      body: "They are deleted from this computer. AWS Bedrock stops working in Studio until you sign in again or paste new keys.",
    });
  });
});

function config(over: Partial<PublicConfig> = {}): PublicConfig {
  return {
    providers: { mock: { type: "mock", hasApiKey: false } },
    defaultProvider: "mock",
    defaultModel: "mock-small",
    approvalDefault: "ask",
    workspaceRoots: [],
    needsSetup: false,
    ...over,
  } as PublicConfig;
}

const words = (s: string): number => s.trim().split(/\s+/).length;

describe("bedrockFailure: one line and one fix per code", () => {
  it("pins the wording of the three most common failures", () => {
    expect(bedrockFailure("no-credentials").line).toBe("No credentials found. Press Sign in with AWS or paste keys.");
    expect(bedrockFailure("model-access").line).toBe("Model not enabled in this region. Open Bedrock to turn it on.");
    expect(bedrockFailure("expired").line).toBe("Sign-in expired. Press Sign in with AWS again.");
  });

  it("offers Sign in with AWS for missing and expired credentials", () => {
    expect(bedrockFailure("no-credentials").fix).toEqual({ kind: "sign-in" });
    expect(bedrockFailure("expired").fix).toEqual({ kind: "sign-in" });
  });

  it("links a model that is not enabled to Bedrock in its region, or to the Anthropic form for an Anthropic model", () => {
    expect(bedrockFailure("model-access", { region: "eu-west-1", model: "amazon.nova-pro-v1:0" }).fix).toEqual({
      kind: "link",
      label: "Open Bedrock in the AWS console",
      href: "https://console.aws.amazon.com/bedrock/home?region=eu-west-1",
    });
    expect(bedrockFailure("model-access", { region: "eu-west-1", model: "eu.anthropic.claude-sonnet-4-5" }).fix).toEqual({
      kind: "link",
      label: "Open the Anthropic form in Bedrock",
      href: BEDROCK_ANTHROPIC_FORM_URL,
    });
  });

  const codes: (BedrockErrorCode | undefined)[] = ["no-credentials", "expired", "unrecognized", "model-access", "access-denied", "region", "unknown", undefined];
  it.each(codes)("%s: a single short line", (code) => {
    const { line } = bedrockFailure(code);
    expect(line).not.toContain("\n");
    expect(words(line)).toBeLessThanOrEqual(12);
  });

  it("gives the region and unrecognised-key cases their own lines", () => {
    expect(bedrockFailure("region").line).toMatch(/region/i);
    expect(bedrockFailure("unrecognized").line).toMatch(/keys/i);
    expect(bedrockFailure("region").line).not.toBe(bedrockFailure("unknown").line);
  });
});

describe("which entry the card edits", () => {
  it("prefers the default provider when it is Bedrock, else the first Bedrock entry", () => {
    const two = config({
      providers: { a: { type: "bedrock", hasApiKey: false }, work: { type: "bedrock", hasApiKey: false, region: "eu-west-1" } },
      defaultProvider: "work",
    });
    expect(bedrockProviderName(two)).toBe("work");
    expect(bedrockProviderName(config({ providers: { mock: { type: "mock", hasApiKey: false }, a: { type: "bedrock", hasApiKey: false } } }))).toBe("a");
    expect(bedrockRegionOf(two, "work")).toBe("eu-west-1");
  });

  it("picks a free name for a new entry and never one taken by another type", () => {
    expect(bedrockProviderName(undefined)).toBe("bedrock");
    expect(bedrockProviderName(config())).toBe("bedrock");
    expect(bedrockProviderName(config({ providers: { bedrock: { type: "mock", hasApiKey: false } } }))).toBe("bedrock-2");
    expect(bedrockRegionOf(config(), "bedrock")).toBe("us-east-1");
  });

  it("starts on the choice that matches what is stored", () => {
    expect(choiceForAuth(undefined)).toBe("signin");
    expect(choiceForAuth("chain")).toBe("signin");
    expect(choiceForAuth("keys")).toBe("keys");
    expect(choiceForAuth("bearer")).toBe("apikey");
  });
});

describe("what the card saves", () => {
  it("creates the provider and keeps a working default as it is", () => {
    const body = bedrockSaveBody(config(), "bedrock", "us-west-2");
    expect(body.providers["bedrock"]).toEqual({ type: "bedrock", region: "us-west-2" });
    expect(body.providers["mock"]).toEqual({ type: "mock" });
    expect(body.defaultProvider).toBe("mock");
    expect(body.defaultModel).toBe("mock-small");
  });

  it("becomes the default on first run, when there is no usable default", () => {
    const body = bedrockSaveBody(config({ providers: {}, defaultProvider: "none", defaultModel: null }), "bedrock", "us-east-1");
    expect(body.defaultProvider).toBe("bedrock");
    expect(body.defaultModel).toBeUndefined();
  });

  it("keeps the entry's other fields and never sends a key", () => {
    const cfg = config({ providers: { work: { type: "bedrock", hasApiKey: false, region: "us-east-1", profile: "team", bedrockAuth: "keys" } }, defaultProvider: "work" });
    const body = bedrockSaveBody(cfg, "work", "eu-west-1");
    expect(body.providers["work"]).toEqual({ type: "bedrock", region: "eu-west-1", profile: "team" });
    expect(JSON.stringify(body)).not.toMatch(/apiKey|accessKey|bedrockAuth/);
  });

  it("ticking a model makes this provider and model the default", () => {
    const body = bedrockSaveBody(config({ providers: { mock: { type: "mock", hasApiKey: false }, bedrock: { type: "bedrock", hasApiKey: false } } }), "bedrock", "us-east-1", "us.anthropic.claude-sonnet-4-5");
    expect(body.defaultProvider).toBe("bedrock");
    expect(body.defaultModel).toBe("us.anthropic.claude-sonnet-4-5");
  });

  it("the wizard's save makes the entry the default on its saved region", () => {
    const cfg = config({ providers: { mock: { type: "mock", hasApiKey: false }, bedrock: { type: "bedrock", hasApiKey: false, region: "eu-west-1" } } });
    const body = bedrockDefaultBody(cfg, "bedrock");
    expect(body.defaultProvider).toBe("bedrock");
    expect(body.providers["bedrock"]).toEqual({ type: "bedrock", region: "eu-west-1" });
    expect(bedrockDefaultBody(config(), "bedrock").providers["bedrock"]).toEqual({ type: "bedrock", region: "us-east-1" });
  });
});

describe("model list and AWS CLI state", () => {
  it("shows each model once by its short name, keeping the current default's id", () => {
    const models = [
      { id: "us.anthropic.claude-sonnet-4-5", label: "US Anthropic Claude Sonnet 4.5" },
      { id: "global.anthropic.claude-sonnet-4-5", label: "Global Anthropic Claude Sonnet 4.5" },
      { id: "amazon.nova-pro-v1:0", label: "Amazon Nova Pro" },
    ];
    expect(modelChoices(models)).toEqual([
      { id: "us.anthropic.claude-sonnet-4-5", name: "Claude Sonnet 4.5" },
      { id: "amazon.nova-pro-v1:0", name: "Nova Pro" },
    ]);
    expect(modelChoices(models, "global.anthropic.claude-sonnet-4-5")[0]).toEqual({ id: "global.anthropic.claude-sonnet-4-5", name: "Claude Sonnet 4.5" });
    expect(modelChoices([])).toEqual([]);
  });

  it("reads the AWS CLI state from the tools check", () => {
    const base = { configFile: "missing" as const, profiles: [] };
    expect(awsCliState(undefined)).toBe("checking");
    expect(awsCliState({ ...base, cli: { installed: false } })).toBe("missing");
    expect(awsCliState({ ...base, cli: { installed: true, version: "aws-cli/2.31.0" } })).toBe("old");
    expect(awsCliState({ ...base, cli: { installed: true } })).toBe("old");
    expect(awsCliState({ ...base, cli: { installed: true, version: "aws-cli/2.32.0" } })).toBe("ready");
  });
});
