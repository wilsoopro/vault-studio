/**
 * web/src/lib/settings-layout.test.ts — the Settings layout rules: tabs and
 * sections, where focus targets live, section ticks, the "Setup X of 5"
 * count, and the unsaved-changes check.
 */
import { describe, expect, it } from "vitest";
import type { SetupStatus } from "@shared/types";
import {
  SETTINGS_TABS,
  UNTICKED_SECTIONS,
  firstSection,
  focusPlace,
  mainFormDirty,
  saveButtonDisabled,
  sectionsDone,
  setupFactsFrom,
  setupProgress,
  tabOfSection,
  toolTargetPlace,
  type MainFormState,
  type SetupFacts,
} from "./settings-layout";
import { SETUP_STEPS } from "./setup-wizard";

const NOTHING: SetupFacts = { aiChosen: false, signedIn: false, foldersAdded: false, appConnected: false, safetyChosen: false, vaultSet: false };
const EVERYTHING: SetupFacts = { aiChosen: true, signedIn: true, foldersAdded: true, appConnected: true, safetyChosen: true, vaultSet: true };

function status(over: { complete?: boolean; type?: "bedrock" | "mock" | null; configured?: boolean; tested?: boolean; folders?: boolean; vault?: boolean; safety?: boolean } = {}): SetupStatus {
  const configured = over.configured ?? true;
  const tested = over.tested ?? false;
  return {
    complete: over.complete ?? false,
    completedAt: null,
    steps: {
      provider: { name: "main", type: over.type === undefined ? "bedrock" : over.type, configured, tested, done: configured && tested },
      prices: { count: 0, done: false },
      budget: { mode: "off", monthlyUsd: 0, done: false },
      folders: { roots: 1, custom: over.folders ?? false, brain: 0, done: over.folders ?? false },
      safety: { chosen: over.safety ?? false, done: over.safety ?? false },
      vault: { set: over.vault ?? false, done: over.vault ?? false },
      cli: { checked: false, loggedIn: [], chat: [], done: false },
    },
  };
}

describe("SETTINGS_TABS", () => {
  it("keeps the four tabs, in order, each with two to five Basics sections", () => {
    expect(SETTINGS_TABS.map((t) => t.title)).toEqual(["Tools & connections", "Workspace", "Assistant", "Look & devices"]);
    expect(SETTINGS_TABS.every((t) => t.sections.length >= 2 && t.sections.length <= 5)).toBe(true);
  });

  it("opens each tab on its first section and finds a section's tab", () => {
    expect(firstSection("tools")).toBe("ai");
    expect(firstSection("assistant")).toBe("safety");
    expect(tabOfSection("notes")).toBe("workspace");
    expect(tabOfSection("phone")).toBe("look");
  });
});

describe("focusPlace", () => {
  it.each([
    ["providers", { tab: "tools", section: "ai", advanced: false }],
    ["mcp-import", { tab: "tools", section: "apps", advanced: false }],
    ["slacker", { tab: "tools", advanced: true }],
    ["skills", { tab: "tools", advanced: true }],
    ["agents", { tab: "assistant", section: "agents", advanced: false }],
    ["brain", { tab: "workspace", section: "notes", advanced: false }],
  ] as const)("puts %s on its tab and section", (focus, place) => {
    expect(focusPlace(focus)).toEqual(place);
  });
});

describe("toolTargetPlace", () => {
  it("opens Advanced for the editors that live there", () => {
    expect(toolTargetPlace({ kind: "cli", id: "claude" })).toEqual({ tab: "tools", advanced: true });
    expect(toolTargetPlace({ kind: "skills" })).toEqual({ tab: "tools", advanced: true });
    expect(toolTargetPlace({ kind: "slacker" })).toEqual({ tab: "tools", advanced: true });
  });

  it("shows the Basics section for providers and apps, and nothing for userscripts", () => {
    expect(toolTargetPlace({ kind: "providers" })).toEqual({ tab: "tools", section: "ai", advanced: false });
    expect(toolTargetPlace({ kind: "mcp", action: "import" })).toEqual({ tab: "tools", section: "apps", advanced: false });
    expect(toolTargetPlace({ kind: "userscripts" })).toBeUndefined();
  });
});

describe("setupFactsFrom", () => {
  it("reads nothing as done before the server has answered", () => {
    expect(setupFactsFrom(undefined, undefined, undefined)).toEqual(NOTHING);
  });

  it("does not count the demo provider as a chosen or signed-in AI", () => {
    const facts = setupFactsFrom(status({ type: "mock", tested: true }), "ask", []);
    expect(facts.aiChosen).toBe(false);
    expect(facts.signedIn).toBe(false);
  });

  it("counts a real provider as chosen, and as signed in only after its test passed", () => {
    expect(setupFactsFrom(status({ tested: false }), "ask", [])).toMatchObject({ aiChosen: true, signedIn: false });
    expect(setupFactsFrom(status({ tested: true }), "ask", [])).toMatchObject({ aiChosen: true, signedIn: true });
  });

  it("counts an app only when a server is switched on", () => {
    expect(setupFactsFrom(status(), "ask", [{ enabled: false }]).appConnected).toBe(false);
    expect(setupFactsFrom(status(), "ask", [{ enabled: false }, { enabled: true }]).appConnected).toBe(true);
  });

  it("counts the safety level from the server's own flag, whatever else the status says", () => {
    expect(setupFactsFrom(status(), "ask", []).safetyChosen).toBe(false);
    expect(setupFactsFrom(status({ safety: true }), "ask", []).safetyChosen).toBe(true);
    // The flag decides: a finished setup whose safety step was skipped is not counted.
    expect(setupFactsFrom(status({ complete: true }), "ask", []).safetyChosen).toBe(false);
    expect(setupFactsFrom(status(), "trust-reads", []).safetyChosen).toBe(false);
  });

  it("a server from before the flag falls back to the older rule", () => {
    const old = (complete: boolean) => {
      const s = status({ complete });
      delete (s.steps as Partial<SetupStatus["steps"]>).safety;
      return s;
    };
    expect(setupFactsFrom(old(false), "ask", []).safetyChosen).toBe(false);
    expect(setupFactsFrom(old(true), "ask", []).safetyChosen).toBe(true);
    expect(setupFactsFrom(old(false), "trust-reads", []).safetyChosen).toBe(true);
  });

  it("reads folders and the notes vault from the setup status", () => {
    expect(setupFactsFrom(status({ folders: true, vault: true }), "ask", [])).toMatchObject({ foldersAdded: true, vaultSet: true });
  });
});

describe("sectionsDone", () => {
  it("ticks only Appearance when nothing is set up", () => {
    const done = sectionsDone(NOTHING);
    expect(Object.entries(done).filter(([, v]) => v).map(([k]) => k)).toEqual(["appearance"]);
  });

  it("needs a tested provider for Your AI", () => {
    expect(sectionsDone({ ...NOTHING, aiChosen: true }).ai).toBe(false);
    expect(sectionsDone({ ...NOTHING, aiChosen: true, signedIn: true }).ai).toBe(true);
  });

  it("ticks every section that has a rule when all is done, and never the others", () => {
    const done = sectionsDone(EVERYTHING);
    expect(done).toMatchObject({ ai: true, apps: true, folders: true, notes: true, safety: true, appearance: true });
    expect(UNTICKED_SECTIONS.map((s) => done[s])).toEqual([false, false]);
  });
});

describe("setupProgress", () => {
  it("counts 0 of 5 with nothing done", () => {
    expect(setupProgress(NOTHING)).toMatchObject({ done: 0, total: 5, finished: false });
  });

  it("counts each step from its own fact", () => {
    const p = setupProgress({ ...NOTHING, aiChosen: true, foldersAdded: true });
    expect(p.done).toBe(2);
    expect(p.steps.filter((s) => s.done).map((s) => s.id)).toEqual(["ai", "folders"]);
  });

  it("lists the steps in the wizard's own order, whatever is done", () => {
    const wizardOrder = SETUP_STEPS.map((s) => s.id);
    expect(setupProgress(NOTHING).steps.map((s) => s.id)).toEqual(wizardOrder);
    expect(setupProgress(EVERYTHING).steps.map((s) => s.id)).toEqual(wizardOrder);
  });

  // A later step can be done before an earlier one (folders added in Settings
  // before an AI is chosen): the count is the number done, and only that step is marked.
  it("counts a later step done on its own as 1, marked at its own place", () => {
    const p = setupProgress({ ...NOTHING, foldersAdded: true });
    expect(p.done).toBe(1);
    expect(p.steps.map((s) => s.done)).toEqual([false, false, true, false, false]);
  });

  it("is finished at 5 of 5; the notes vault is not one of the five", () => {
    expect(setupProgress({ ...EVERYTHING, vaultSet: false })).toMatchObject({ done: 5, total: 5, finished: true });
  });
});

describe("mainFormDirty", () => {
  const saved: MainFormState = {
    providers: { main: { type: "bedrock", region: "us-east-1" } },
    defaultProvider: "main",
    defaultModel: "m1",
    approvalDefault: "ask",
    modelPrices: {},
  };

  it("is clean when nothing changed, whatever the key order or padding", () => {
    expect(mainFormDirty(saved, { ...saved, providers: { main: { region: "us-east-1", type: "bedrock" } }, defaultModel: " m1 " })).toBe(false);
  });

  it("treats an unset field and a missing field as the same", () => {
    expect(mainFormDirty(saved, { ...saved, providers: { main: { type: "bedrock", region: "us-east-1", apiKey: undefined } } })).toBe(false);
  });

  it.each([
    ["a provider field", { providers: { main: { type: "bedrock", region: "eu-west-1" } } }],
    ["the default provider", { defaultProvider: "other" }],
    ["the model", { defaultModel: "m2" }],
    ["the safety level", { approvalDefault: "trust" }],
    ["a price", { modelPrices: { m1: { inputPerMTok: 1, outputPerMTok: 2 } } }],
  ])("is dirty after a change to %s", (_what, change) => {
    expect(mainFormDirty(saved, { ...saved, ...change })).toBe(true);
  });
});

describe("saveButtonDisabled", () => {
  it.each([
    ["clean", true],
    ["dirty", false],
    ["saving", true],
    ["saved", true],
    ["error", false],
  ] as const)("%s -> disabled %s", (state, disabled) => {
    expect(saveButtonDisabled(state)).toBe(disabled);
  });
});
