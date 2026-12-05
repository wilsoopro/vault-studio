import { describe, expect, it } from "vitest";
import { dropRetiredClis } from "./config.js";

describe("dropRetiredClis", () => {
  it("drops retired CLI providers without removing a non-CLI provider named gemini", () => {
    const raw = {
      providers: {
        old: { type: "cli", cli: "gemini" },
        gemini: { type: "mock" },
        current: { type: "cli", cli: "codex" },
      },
      defaultProvider: "current",
      defaultModel: "current-model",
    };
    const cleaned = dropRetiredClis(raw);
    expect(cleaned.providers).toEqual({ gemini: { type: "mock" }, current: { type: "cli", cli: "codex" } });
    expect(cleaned).toMatchObject({ defaultProvider: "current", defaultModel: "current-model" });
    expect(raw.providers.old).toEqual({ type: "cli", cli: "gemini" });
  });

  it("drops cliTools.gemini and preserves current CLI settings", () => {
    const raw = { cliTools: { gemini: { engineEnabled: true }, antigravity: { chatEnabled: true } } };
    expect(dropRetiredClis(raw)).toEqual({ cliTools: { antigravity: { chatEnabled: true } } });
    expect(raw.cliTools.gemini).toEqual({ engineEnabled: true });
  });

  it("moves a retired default to the Antigravity CLI provider ahead of the first remaining provider and clears its model", () => {
    const raw = {
      providers: {
        first: { type: "mock" },
        old: { type: "cli", cli: "gemini" },
        google: { type: "cli", cli: "antigravity" },
      },
      cliTools: { gemini: { engineEnabled: true }, antigravity: { engineEnabled: true } },
      defaultProvider: "old",
      defaultModel: "retired-model",
    };
    const cleaned = dropRetiredClis(raw);
    expect(cleaned).toEqual({
      providers: { first: { type: "mock" }, google: { type: "cli", cli: "antigravity" } },
      cliTools: { antigravity: { engineEnabled: true } },
      defaultProvider: "google",
    });
    expect(cleaned).not.toHaveProperty("defaultModel");
  });

  it("falls back to the first remaining provider when no Antigravity CLI provider exists and clears the model", () => {
    const raw = {
      providers: {
        old: { type: "cli", cli: "gemini" },
        first: { type: "cli", cli: "claude" },
        second: { type: "mock" },
      },
      defaultProvider: "old",
      defaultModel: "retired-model",
    };
    const cleaned = dropRetiredClis(raw);
    expect(cleaned.defaultProvider).toBe("first");
    expect(cleaned).not.toHaveProperty("defaultModel");
  });

  it("drops the retired default name too when no other provider remains", () => {
    const cleaned = dropRetiredClis({
      providers: { old: { type: "cli", cli: "gemini" } },
      defaultProvider: "old",
      defaultModel: "retired-model",
    });
    expect(cleaned.providers).toEqual({});
    expect(cleaned).not.toHaveProperty("defaultProvider");
    expect(cleaned).not.toHaveProperty("defaultModel");
  });

  it("returns the identical object when no retired entries exist", () => {
    const raw = {
      providers: { current: { type: "cli", cli: "antigravity" } },
      cliTools: { claude: { engineEnabled: false } },
      defaultProvider: "current",
      defaultModel: "current-model",
    };
    expect(dropRetiredClis(raw)).toBe(raw);
  });

  it.each([[null], [undefined], ["gemini"], [42], [true], [[]]])("leaves non-object input %j unchanged without throwing", (raw) => {
    expect(dropRetiredClis(raw as unknown as Record<string, unknown>)).toBe(raw);
  });
});
