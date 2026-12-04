import { describe, it, expect } from "vitest";
import { pickModelForProvider } from "./model-select.js";
import type { Model } from "./types.js";

const m = (id: string): Model => ({ id });

describe("pickModelForProvider (D2 composer default selection)", () => {
  it("preselects the saved default for the default provider, even before the list loads", () => {
    // List empty (not yet fetched) — the default must still be chosen.
    expect(pickModelForProvider("bedrock", "bedrock", "some.model.id", [])).toBe("some.model.id");
    expect(pickModelForProvider("bedrock", "bedrock", "some.model.id", undefined)).toBe("some.model.id");
  });

  it("keeps the saved default once the list has loaded (survives list load)", () => {
    const models = [m("some.model.id"), m("other.model")];
    expect(pickModelForProvider("bedrock", "bedrock", "some.model.id", models)).toBe("some.model.id");
  });

  it("keeps the saved default even if the fetched list does not contain it", () => {
    // id missing from the list -> still returned (the composer renders it as a
    // selected option rather than blanking).
    expect(pickModelForProvider("bedrock", "bedrock", "some.model.id", [m("unrelated")])).toBe("some.model.id");
  });

  it("on a provider switch, picks that provider's first listed model when it has no configured default", () => {
    expect(pickModelForProvider("openai", "bedrock", "some.model.id", [m("gpt"), m("gpt-mini")])).toBe("gpt");
  });

  it("returns undefined for a switched-to provider whose list has not loaded yet", () => {
    expect(pickModelForProvider("openai", "bedrock", "some.model.id", undefined)).toBeUndefined();
    expect(pickModelForProvider("openai", "bedrock", "some.model.id", [])).toBeUndefined();
  });

  it("falls back to the first model when no default is configured for the default provider", () => {
    expect(pickModelForProvider("bedrock", "bedrock", null, [m("z")])).toBe("z");
    expect(pickModelForProvider("bedrock", "bedrock", undefined, [m("z")])).toBe("z");
  });

  it("returns undefined when no provider is selected", () => {
    expect(pickModelForProvider(undefined, "bedrock", "some.model.id", [m("z")])).toBeUndefined();
  });
});
