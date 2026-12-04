/**
 * web/src/components/SetupWizard.test.tsx — S7: the setup wizard's step
 * navigation (Next / Skip / Back, what is recorded as saved or skipped, the
 * progress bar), each step's view, and the helpers that build the bodies the
 * wizard sends to the existing routes. Rendered with react-dom/server (node).
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { SetupStatus } from "@shared/types";
import type { PublicConfig } from "../api/client";
import {
  SETUP_STEPS,
  choiceOf,
  initialWizard,
  nextRoots,
  progressPct,
  providerInput,
  providerNameFor,
  providerSaveBody,
  summaryLines,
  wizardReducer,
  type WizardState,
} from "../lib/setup-wizard";
import { CostStepView, DoneStepView, FoldersStepView, ProviderStepView, SetupWizardView } from "./SetupWizard";

const noop = () => {};
const frame = (index: number) =>
  renderToStaticMarkup(
    <SetupWizardView index={index} onNext={noop} onSkip={noop} onBack={noop} onClose={noop}>
      <p>body</p>
    </SetupWizardView>,
  );

const config = {
  providers: {
    mock: { type: "mock", hasApiKey: false },
    bedrock: { type: "bedrock", region: "us-east-1", hasApiKey: false },
    claude: { type: "cli", cli: "claude", managed: "cli-toggle", hasApiKey: false },
  },
  defaultProvider: "mock",
  defaultModel: "mock-small",
  approvalDefault: "ask",
  workspaceRoots: ["."],
  bindHost: "127.0.0.1",
  port: 5611,
  allowRemote: false,
  yolo: { durations: [10, 20], defaultDuration: 10 },
  modelPrices: { "m-1": { inputPerMTok: 1, outputPerMTok: 2 } },
  needsSetup: false,
} as unknown as PublicConfig;

describe("S7 wizard navigation", () => {
  it("Next and Skip move forward and record the step; Back moves back; the ends hold", () => {
    let s: WizardState = initialWizard;
    s = wizardReducer(s, { type: "back" });
    expect(s.index).toBe(0);
    s = wizardReducer(s, { type: "next" });
    expect(s).toEqual({ index: 1, saved: ["provider"], skipped: [] });
    s = wizardReducer(s, { type: "skip" });
    expect(s).toEqual({ index: 2, saved: ["provider"], skipped: ["cost"] });
    s = wizardReducer(s, { type: "back" });
    expect(s.index).toBe(1);
    // Saving a step that was skipped before un-skips it.
    s = wizardReducer(s, { type: "next" });
    expect(s).toEqual({ index: 2, saved: ["provider", "cost"], skipped: [] });
    s = wizardReducer(wizardReducer(s, { type: "skip" }), { type: "skip" });
    expect(s.index).toBe(4);
    expect(s.skipped).toEqual(["folders", "clis"]);
    // Done is the last step: Skip does nothing there.
    expect(wizardReducer(s, { type: "skip" })).toBe(s);
    expect(wizardReducer(s, { type: "goto", index: 99 }).index).toBe(4);
    expect(SETUP_STEPS.map((x) => x.id)).toEqual(["provider", "cost", "folders", "clis", "done"]);
  });

  it("the frame shows the step, the progress bar and the right buttons", () => {
    const first = frame(0);
    expect(first).toContain("Step 1 of 5: Model provider");
    expect(first).toContain('aria-valuenow="20"');
    expect(first).toMatch(/data-testid="setup-back" disabled=""/);
    expect(first).toContain('data-testid="setup-skip"');
    expect(first).toContain('data-testid="setup-next"');
    expect(first).toContain('data-testid="setup-close"');
    const third = frame(2);
    expect(third).toContain("Step 3 of 5: Folders");
    expect(third).not.toMatch(/data-testid="setup-back" disabled/);
    const last = frame(4);
    expect(last).toContain('aria-valuenow="100"');
    expect(last).not.toContain('data-testid="setup-skip"');
    expect(last).toContain('data-testid="setup-open-chat"');
    expect(progressPct(1)).toBe(40);
  });

  it("vs-anim: the step panel wraps a focusable heading and does not slide on first mount", () => {
    const html = frame(1);
    // The heading is the focus target on every step change (tabIndex -1, not in the tab order).
    expect(html).toMatch(/<div class="vs-setup-panel" data-dir="none" data-testid="setup-step-panel"><h3 tabindex="-1"[^>]*data-testid="setup-step-title"/);
    expect(html).toContain('data-testid="setup-step-cost"');
  });

  it("vs-anim: Done's summary lines carry their stagger slot for the checkmarks", () => {
    const html = renderToStaticMarkup(
      <DoneStepView lines={[0, 1, 2].map((i) => ({ id: `l${i}`, label: `L${i}`, text: "t", ok: true }))} />,
    );
    expect(html.match(/style="--vs-i:(\d)"/g)).toEqual(['style="--vs-i:0"', 'style="--vs-i:1"', 'style="--vs-i:2"']);
  });
});

describe("S7 wizard steps", () => {
  it("fresh or CLI setup never selects a synthetic provider", () => {
    expect(choiceOf(undefined)).toBe("bedrock");
    expect(choiceOf({ ...config, providers: {}, defaultProvider: "bedrock" })).toBe("bedrock");
    expect(choiceOf({ ...config, defaultProvider: "claude" })).toBe("bedrock");
  });

  it("provider: real choices only; each shows only its own fields", () => {
    const base = { fields: { profile: "", region: "", apiKey: "", baseURL: "" }, hasKey: false, models: [], model: "", onChoice: noop, onField: noop, onTest: noop, onModel: noop };
    const mock = renderToStaticMarkup(<ProviderStepView {...base} choice="mock" />);
    for (const c of ["bedrock", "anthropic", "local"]) expect(mock).toContain(`data-testid="setup-choice-${c}"`);
    expect(mock).not.toContain("setup-choice-mock");
    expect(mock).not.toContain("setup-provider-test");
    const bedrock = renderToStaticMarkup(<ProviderStepView {...base} choice="bedrock" />);
    expect(bedrock).toContain('data-testid="setup-provider-profile"');
    expect(bedrock).toContain('data-testid="setup-provider-region"');
    expect(bedrock).toContain('data-testid="setup-provider-test"');
    const anthropic = renderToStaticMarkup(<ProviderStepView {...base} choice="anthropic" hasKey />);
    expect(anthropic).toMatch(/data-testid="setup-provider-apiKey" type="password"/);
    expect(anthropic).toContain("a key is stored");
    const local = renderToStaticMarkup(<ProviderStepView {...base} choice="local" models={["llama3"]} model="llama3" test={{ ok: true, text: "Connected: 1 model available." }} />);
    expect(local).toContain('data-testid="setup-provider-baseURL"');
    expect(local).toContain('data-testid="setup-provider-model"');
    expect(local).toContain("Connected: 1 model available.");
  });

  it("cost, folders and done views", () => {
    const cost = renderToStaticMarkup(<CostStepView priceCount={0} amount="50" mode="warn" onLoadPrices={noop} onAmount={noop} onMode={noop} />);
    expect(cost).toContain('data-testid="setup-load-prices"');
    expect(cost).toContain('value="50"');
    expect(cost).toContain('<option value="warn" selected="">');
    const folders = renderToStaticMarkup(<FoldersStepView roots={["/srv/repo"]} custom={false} onPickRoot={noop} onPickVault={noop} />);
    expect(folders).toContain("Studio may only read and write inside these folders");
    expect(folders).toContain("Pick a workspace folder");
    expect(folders).toContain("A folder you pick replaces it");
    expect(renderToStaticMarkup(<DoneStepView lines={undefined} />)).toContain("Reading what is set");
  });
});

describe("S7 wizard request bodies", () => {
  it("names a choice after the provider config already has, else after the choice", () => {
    expect(providerNameFor(config, "mock")).toBe("mock");
    expect(providerNameFor(config, "bedrock")).toBe("bedrock");
    expect(providerNameFor(config, "local")).toBe("local");
  });

  it("a provider save keeps every other provider, the approval mode and the prices; no key unless typed", () => {
    const input = providerInput("bedrock", { profile: " work ", region: "eu-west-1", apiKey: "ignored", baseURL: "" }, { type: "bedrock", region: "us-east-1" });
    expect(input).toEqual({ type: "bedrock", profile: "work", region: "eu-west-1" });
    const body = providerSaveBody(config, "bedrock", input, "model-x");
    expect(body.defaultProvider).toBe("bedrock");
    expect(body.defaultModel).toBe("model-x");
    expect(body.approvalDefault).toBe("ask");
    expect(body.modelPrices).toEqual(config.modelPrices);
    // POST /api/config resets omitted listener fields, so they go back unchanged.
    expect(body).toMatchObject({ bindHost: "127.0.0.1", port: 5611, allowRemote: false, yolo: { durations: [10, 20], defaultDuration: 10 } });
    expect(Object.keys(body.providers)).toEqual(["mock", "bedrock", "claude"]);
    expect(body.providers.claude).toEqual({ type: "cli", cli: "claude" });
    expect(JSON.stringify(body)).not.toContain("apiKey");
    // A new default with no model chosen drops the old provider's model.
    expect(providerSaveBody(config, "bedrock", input).defaultModel).toBeUndefined();
    expect(providerInput("anthropic", { profile: "", region: "", apiKey: "sk-test", baseURL: "" }).apiKey).toBe("sk-test");
    expect(providerInput("anthropic", { profile: "", region: "", apiKey: "  ", baseURL: "" })).toEqual({ type: "anthropic" });
  });

  it("a picked root replaces the shipped default and is added otherwise", () => {
    expect(nextRoots(["."], "/srv/work", false)).toEqual(["/srv/work"]);
    expect(nextRoots(["/a"], "/srv/work", true)).toEqual(["/a", "/srv/work"]);
    expect(nextRoots(["/a"], "/a", true)).toEqual(["/a"]);
  });

  it("the Done summary reads the server's status and marks skipped steps", () => {
    const status: SetupStatus = {
      complete: false,
      completedAt: null,
      steps: {
        provider: { name: "mock", type: "mock", configured: true, tested: true, done: true },
        prices: { count: 76, done: true },
        budget: { mode: "warn", monthlyUsd: 50, done: true },
        folders: { roots: 1, custom: true, done: true },
        vault: { set: false, done: false },
        cli: { checked: false, loggedIn: [], chat: [], done: false },
      },
    };
    const lines = summaryLines(status, { ...config, workspaceRoots: ["/srv/work"] }, ["clis"]);
    const html = renderToStaticMarkup(<DoneStepView lines={lines} />);
    expect(html).toContain("76 models priced");
    expect(html).toContain("warn at $50 a month");
    expect(html).toContain("1 folder: /srv/work");
    expect(html).toContain("none used for chat (skipped)");
    expect(html).toContain('data-testid="setup-summary-vault" data-ok="false"');
  });
});
