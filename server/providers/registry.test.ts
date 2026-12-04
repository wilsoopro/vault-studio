import { describe, it, expect } from "vitest";
import { createProvider, providerConfigOf, resolveProviderName } from "./registry.js";
import { ConfigSchema } from "../../shared/types.js";
import { MockProvider } from "./mock.js";

const cfg = ConfigSchema.parse({
  providers: {
    mock: { type: "mock" },
    bedrock: { type: "bedrock", region: "us-east-1" },
    anthropic: { type: "anthropic" },
    local: { type: "openai-compatible", baseURL: "http://localhost:11434/v1" },
  },
  defaultProvider: "mock",
});

describe("provider registry", () => {
  it("builds a mock provider", () => {
    expect(createProvider("mock", cfg)).toBeInstanceOf(MockProvider);
  });

  it("builds each configured provider by type", () => {
    expect(createProvider("bedrock", cfg).name).toBe("bedrock");
    expect(createProvider("anthropic", cfg).name).toBe("anthropic");
    expect(createProvider("local", cfg).name).toBe("openai");
  });

  it("throws on an unknown provider", () => {
    expect(() => createProvider("nope", cfg)).toThrow(/unknown provider/);
  });

  // Round S2 (#5): a provider name is looked up as an OWN key only, so a name
  // inherited from Object.prototype is not a configured provider.
  it("treats names inherited from Object.prototype as unknown", () => {
    for (const name of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      expect(providerConfigOf(cfg, name), name).toBeUndefined();
      expect(() => createProvider(name, cfg), name).toThrow(/unknown provider/);
    }
    expect(providerConfigOf(cfg, "mock")).toEqual({ type: "mock" });
  });

  it("builds an agent-CLI provider for type cli, honouring the binary override in cliTools", () => {
    const c = ConfigSchema.parse({
      providers: { k: { type: "cli", cli: "kiro" }, bad: { type: "cli" } },
      cliTools: { kiro: { binaryPath: "/opt/kiro/bin/kiro-cli" } },
    });
    const p = createProvider("k", c);
    expect(p.name).toBe("cli:kiro");
    expect(() => createProvider("bad", c)).toThrow(/cli/);
  });

  it("resolves the default provider or an override", () => {
    expect(resolveProviderName(cfg)).toBe("mock");
    expect(resolveProviderName(cfg, "bedrock")).toBe("bedrock");
  });
});
