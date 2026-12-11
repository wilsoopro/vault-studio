/**
 * web/src/lib/provider-drafts.test.ts — "Use for new chats" saves only the
 * default provider and model, through the body Settings sends: no key and no
 * public-only field is sent back.
 */
import { describe, expect, it } from "vitest";
import type { PublicConfig } from "../api/client";
import { defaultModelSaveBody, providerDraftsFrom } from "./provider-drafts";

const config = {
  providers: {
    kiro: { type: "cli", cli: "kiro", hasApiKey: false, managed: "cli-toggle" },
    bedrock: { type: "bedrock", region: "us-east-1", profile: "work", hasApiKey: false },
    keyed: { type: "anthropic", hasApiKey: true },
  },
  defaultProvider: "kiro",
  defaultModel: "default",
  approvalDefault: "trust-reads",
  modelPrices: { "m-1": { inputPer1M: 1, outputPer1M: 2 } },
} as unknown as PublicConfig;

describe("provider-drafts", () => {
  it("keeps each provider's editable fields and nothing else", () => {
    expect(providerDraftsFrom(config)).toEqual({
      kiro: { type: "cli", cli: "kiro" },
      bedrock: { type: "bedrock", region: "us-east-1", profile: "work" },
      keyed: { type: "anthropic" },
    });
  });

  it("the save changes the default and keeps the approval default and prices", () => {
    const body = defaultModelSaveBody(config, "bedrock", "us.anthropic.sonnet-v1:0");
    expect(body.defaultProvider).toBe("bedrock");
    expect(body.defaultModel).toBe("us.anthropic.sonnet-v1:0");
    expect(body.approvalDefault).toBe("trust-reads");
    expect(body.modelPrices).toEqual(config.modelPrices);
    expect(JSON.stringify(body)).not.toMatch(/apiKey|hasApiKey/);
  });
});
