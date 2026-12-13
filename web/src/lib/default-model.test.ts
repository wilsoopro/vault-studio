/**
 * web/src/lib/default-model.test.ts — the rows of "Which model?" in Settings:
 * friendly names as labels, the raw id only as the saved value.
 */
import { describe, expect, it } from "vitest";
import { NO_DEFAULT_MODEL_LABEL, aiServiceName, modelOptions } from "./default-model";

const SONNET = { id: "us.anthropic.claude-sonnet-4-5-v1:0", label: "US Anthropic Claude Sonnet 4.5" };
const NOVA = { id: "amazon.nova-pro-v1:0", label: "Amazon Nova Pro" };

describe("aiServiceName", () => {
  it.each([
    ["bedrock", "bedrock", "AWS Bedrock"],
    ["work-aws", "bedrock", "work-aws"],
    ["bedrock", "openai-compatible", "bedrock"],
    ["anthropic", "anthropic", "anthropic"],
    ["bedrock", undefined, "bedrock"],
  ] as const)("%s of type %s reads %s", (name, type, shown) => {
    expect(aiServiceName(name, type)).toBe(shown);
  });
});

describe("modelOptions", () => {
  it("starts with Choose in each chat, saved as no model", () => {
    expect(modelOptions({ models: [], current: "", bedrock: false })).toEqual([{ id: "", label: NO_DEFAULT_MODEL_LABEL }]);
  });

  it("AWS Bedrock models are listed by their short names", () => {
    const rows = modelOptions({ models: [SONNET, NOVA], current: SONNET.id, bedrock: true });

    expect(rows).toEqual([
      { id: "", label: NO_DEFAULT_MODEL_LABEL },
      { id: SONNET.id, label: "Claude Sonnet 4.5" },
      { id: NOVA.id, label: "Nova Pro" },
    ]);
  });

  it("another AI's models keep the name their service gives, or the id when it gives none", () => {
    const rows = modelOptions({ models: [{ id: "gpt-x", label: "GPT X" }, { id: "plain-id" }], current: "", bedrock: false });

    expect(rows.slice(1)).toEqual([{ id: "gpt-x", label: "GPT X" }, { id: "plain-id", label: "plain-id" }]);
  });

  it("before the models are loaded the current model has a row of its own, so the list can show it", () => {
    const rows = modelOptions({ models: [], current: NOVA.id, bedrock: true });

    expect(rows).toEqual([{ id: "", label: NO_DEFAULT_MODEL_LABEL }, { id: NOVA.id, label: NOVA.id }]);
  });

  it("a typed-in model that the list does not hold is kept above the list, once", () => {
    const rows = modelOptions({ models: [NOVA], current: " my-own-model ", bedrock: true });

    expect(rows.map((r) => r.id)).toEqual(["", "my-own-model", NOVA.id]);
    expect(modelOptions({ models: [NOVA], current: NOVA.id, bedrock: true }).map((r) => r.id)).toEqual(["", NOVA.id]);
  });
});
