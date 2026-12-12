/**
 * web/src/lib/demo-ai.test.ts — the demo AI reads "Demo AI" / "Demo model";
 * its ids stay "mock" and "mock-small".
 */
import { describe, expect, it } from "vitest";
import { DEMO_AI_HELP, DEMO_AI_NAME, DEMO_MODEL_NAME, demoAiName, demoModelName, isDemoAi, providerTypeWord } from "./demo-ai";
import { modelText, providerDisplayName } from "./model-picker";
import { chatAiLabel, WIZARD_HELP } from "./setup-wizard";

describe("demo AI names", () => {
  it("names the demo provider Demo AI and leaves every other provider alone", () => {
    expect(demoAiName("mock", { type: "mock" })).toBe("Demo AI");
    expect(demoAiName("bedrock", { type: "bedrock" })).toBeUndefined();
    expect(demoAiName("mock", undefined)).toBeUndefined();
    // A demo entry the user renamed keeps their name.
    expect(demoAiName("sandbox", { type: "mock" })).toBeUndefined();
    expect(isDemoAi({ type: "mock" })).toBe(true);
    expect(isDemoAi({ type: "cli" })).toBe(false);
  });

  it.each([
    ["mock-small", "Demo model"],
    ["mock-large", "Demo model (large)"],
    ["claude-x", undefined],
    [undefined, undefined],
  ] as const)("model id %s reads %s", (id, expected) => {
    expect(demoModelName(id)).toBe(expected);
  });

  it("the type chip says demo, not mock", () => {
    expect(providerTypeWord("mock")).toBe("demo");
    expect(providerTypeWord("bedrock")).toBe("bedrock");
  });

  it("has one help line of 12 words or fewer", () => {
    expect(DEMO_AI_HELP).toBe("Echoes your message. Pick a real AI to get answers.");
    expect(DEMO_AI_HELP.split(/\s+/).length).toBeLessThanOrEqual(12);
    expect(DEMO_AI_NAME).toBe("Demo AI");
    expect(DEMO_MODEL_NAME).toBe("Demo model");
  });
});

describe("where a user reads them", () => {
  it("the chat picker's provider name", () => {
    expect(providerDisplayName("mock", { type: "mock" })).toBe("Demo AI");
    expect(providerDisplayName("sandbox", { type: "mock" })).toBe("sandbox");
  });

  it("the chat picker's model name, with or without a loaded list", () => {
    expect(modelText({ id: "mock-small", label: "Demo model", provider: "mock" })).toBe("Demo model");
    expect(modelText(undefined, "mock-small")).toBe("Demo model");
    expect(modelText(undefined, "mock-large")).toBe("Demo model (large)");
    expect(modelText(undefined, "claude-x")).toBe("claude-x");
  });

  it("the wizard's end line and sign-in step", () => {
    const config = { defaultProvider: "mock", providers: { mock: { type: "mock" } } } as unknown as Parameters<typeof chatAiLabel>[0];
    expect(chatAiLabel(config)).toBe("Demo AI");
    expect(WIZARD_HELP.signInDemo).toBe("Demo AI needs no sign-in. Press Next.");
  });
});
