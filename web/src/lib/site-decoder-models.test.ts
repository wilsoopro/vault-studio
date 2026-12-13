/**
 * web/src/lib/site-decoder-models.test.ts — the AI choices of the Site
 * Decoder setup: which services count, when "Same as my chat" is offered,
 * and which names are dropped.
 */
import { describe, expect, it } from "vitest";
import { SAME_AS_CHAT, aiChoices, isOwnChoice, selectedChoice, usableServices } from "./site-decoder-models";

const HAIKU = { id: "anthropic.claude-3-haiku-20240307-v1:0", label: "Claude 3 Haiku" };
const NOVA = { id: "amazon.nova-lite-v1:0" };

describe("aiChoices", () => {
  it("no AWS Bedrock service: nothing to choose from, whatever else is set up", () => {
    const c = aiChoices({ providers: { mock: { type: "mock" }, openai: { type: "openai-compatible" }, kiro: { type: "cli" } }, defaultProvider: "mock", defaultModel: "mock-small", lists: { mock: { models: [{ id: "mock-small" }] } } });
    expect(c).toEqual({ hasService: false, groups: [] });
  });

  it("lists each Bedrock service's models with friendly names, the id when there is none", () => {
    const c = aiChoices({ providers: { bedrock: { type: "bedrock" }, work: { type: "bedrock" } }, defaultProvider: "bedrock", defaultModel: null, lists: { bedrock: { models: [HAIKU, NOVA] }, work: { models: [NOVA] } } });
    expect(c.hasService).toBe(true);
    expect(c.sameAsChat).toBeUndefined();
    expect(c.groups).toEqual([
      { service: "AWS Bedrock", models: [{ id: HAIKU.id, label: "Claude 3 Haiku" }, { id: NOVA.id, label: NOVA.id }] },
      { service: "work", models: [{ id: NOVA.id, label: NOVA.id }] },
    ]);
  });

  it("offers Same as my chat only when the chat's AI is a Bedrock model", () => {
    const providers = { bedrock: { type: "bedrock" }, openai: { type: "openai-compatible" } };
    expect(aiChoices({ providers, defaultProvider: "bedrock", defaultModel: HAIKU.id, lists: {} }).sameAsChat).toEqual({ id: HAIKU.id, label: "Same as my chat" });
    expect(aiChoices({ providers, defaultProvider: "openai", defaultModel: "gpt-x", lists: {} }).sameAsChat).toBeUndefined();
    expect(aiChoices({ providers, defaultProvider: "bedrock", defaultModel: "", lists: {} }).sameAsChat).toBeUndefined();
  });

  it("drops a name the program could read as an option", () => {
    const c = aiChoices({ providers: { bedrock: { type: "bedrock" } }, defaultProvider: "bedrock", defaultModel: "-x", lists: { bedrock: { models: [{ id: "--help" }, { id: "has space" }, NOVA] } } });
    expect(c.sameAsChat).toBeUndefined();
    expect(c.groups[0]?.models.map((m) => m.id)).toEqual([NOVA.id]);
  });

  it("a service with an empty list still counts as set up", () => {
    expect(aiChoices({ providers: { bedrock: { type: "bedrock" } }, defaultProvider: "bedrock", defaultModel: null, lists: {} })).toEqual({ hasService: true, groups: [] });
    expect(usableServices({ a: { type: "anthropic" }, b: { type: "bedrock" } })).toEqual(["b"]);
  });
});

describe("the select's value", () => {
  const c = aiChoices({ providers: { bedrock: { type: "bedrock" } }, defaultProvider: "bedrock", defaultModel: HAIKU.id, lists: { bedrock: { models: [HAIKU, NOVA] } } });

  it("nothing saved is the empty choice; the chat's AI reads as Same as my chat", () => {
    expect(selectedChoice(c, "")).toBe("");
    expect(selectedChoice(c, HAIKU.id)).toBe(SAME_AS_CHAT);
    expect(selectedChoice(c, NOVA.id)).toBe(NOVA.id);
  });

  it("a typed name that is in no list gets a row of its own", () => {
    expect(isOwnChoice(c, "my.custom-model")).toBe(true);
    expect(isOwnChoice(c, NOVA.id)).toBe(false);
    expect(isOwnChoice(c, HAIKU.id)).toBe(false);
    expect(isOwnChoice(c, "")).toBe(false);
  });
});
