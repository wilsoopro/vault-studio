/**
 * web/src/components/SetupWizard.test.tsx — S7: the setup wizard's step
 * navigation (Next / Skip / Back, what is recorded as saved or skipped, the
 * progress bar), each step's view, and the helpers that build the bodies the
 * wizard sends to the existing routes. Rendered with react-dom/server (node).
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentSpec, CliId, CliStatus, SetupStatus } from "@shared/types";
import type { PublicConfig } from "../api/client";
import {
  AI_TOOL_ORDER,
  SETUP_STEPS,
  choiceOf,
  cliDefaultBody,
  cliPickProblem,
  cliReadiness,
  initialPick,
  initialWizard,
  makeCliDefault,
  nextRoots,
  progressPct,
  providerInput,
  providerNameFor,
  providerSaveBody,
  summaryLines,
  wizardReducer,
  type CliDefaultDeps,
  type WizardState,
} from "../lib/setup-wizard";
import { CLI_AGENT_SPEC } from "../lib/cli-agent";
import { AiStepView, CostStepView, DoneStepView, FoldersStepView, ProviderStepView, SetupWizardView } from "./SetupWizard";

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
    s = wizardReducer(s, { type: "skip" });
    expect(s.index).toBe(3);
    expect(s.skipped).toEqual(["folders"]);
    // Done is the last step: Skip does nothing there.
    expect(wizardReducer(s, { type: "skip" })).toBe(s);
    expect(wizardReducer(s, { type: "goto", index: 99 }).index).toBe(3);
    // 2026-12-05: the separate "Agent CLIs" step is gone; step 1 asks for the AI once.
    expect(SETUP_STEPS.map((x) => x.id)).toEqual(["provider", "cost", "folders", "done"]);
  });

  it("the frame shows the step, the progress bar and the right buttons", () => {
    const first = frame(0);
    expect(first).toContain("Step 1 of 4: Choose your AI");
    expect(first).toContain('aria-valuenow="25"');
    expect(first).toMatch(/data-testid="setup-back" disabled=""/);
    expect(first).toContain('data-testid="setup-skip"');
    expect(first).toContain('data-testid="setup-next"');
    expect(first).toContain('data-testid="setup-close"');
    const third = frame(2);
    expect(third).toContain("Step 3 of 4: Folders");
    expect(third).not.toMatch(/data-testid="setup-back" disabled/);
    const last = frame(3);
    expect(last).toContain('aria-valuenow="100"');
    expect(last).not.toContain('data-testid="setup-skip"');
    expect(last).toContain('data-testid="setup-open-chat"');
    expect(progressPct(1)).toBe(50);
  });

  it("a save in progress says so on the button: the tool check takes several seconds", () => {
    const busy = renderToStaticMarkup(
      <SetupWizardView index={0} busy onNext={noop} onSkip={noop} onBack={noop} onClose={noop}>
        <p>body</p>
      </SetupWizardView>,
    );
    expect(busy).toMatch(/data-testid="setup-next" disabled=""[^>]*>Saving and checking…</);
    expect(busy).not.toContain("Save and continue");
    // Not busy: the usual label, and the last step keeps "Open chat".
    expect(frame(0)).toContain("Save and continue");
    expect(frame(0)).not.toContain("Saving and checking");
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
    // Under the tools on step 1 it has no lead paragraph of its own, and no fields until one is picked.
    const embedded = renderToStaticMarkup(<ProviderStepView {...base} embedded choice={undefined} />);
    expect(embedded).not.toContain("vs-setup-lead");
    expect(embedded).not.toContain("setup-provider-");
    expect(mock).toContain("vs-setup-lead");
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

  it("provider: Bedrock shows the sign-in card when given one, in place of its fields, test button and model list", () => {
    const base = { fields: { profile: "", region: "", apiKey: "", baseURL: "" }, hasKey: false, models: ["m1"], model: "m1", onChoice: noop, onField: noop, onTest: noop, onModel: noop };
    const card = <div data-testid="the-bedrock-card" />;
    const bedrock = renderToStaticMarkup(<ProviderStepView {...base} choice="bedrock" bedrockCard={card} />);
    expect(bedrock).toContain('data-testid="the-bedrock-card"');
    expect(bedrock).not.toContain("setup-provider-");
    // Every other choice is as before: the card belongs to Bedrock only.
    const local = renderToStaticMarkup(<ProviderStepView {...base} choice="local" bedrockCard={card} />);
    expect(local).not.toContain("the-bedrock-card");
    expect(local).toContain('data-testid="setup-provider-test"');
    expect(local).toContain('data-testid="setup-provider-model"');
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
    const lines = summaryLines(status, { ...config, workspaceRoots: ["/srv/work"] }, ["cost"]);
    const html = renderToStaticMarkup(<DoneStepView lines={lines} />);
    expect(html).toContain("76 models priced");
    expect(html).toContain("warn at $50 a month");
    expect(html).toContain("1 folder: /srv/work");
    expect(html).toContain('data-testid="setup-summary-vault" data-ok="false"');
    // The old "Agent CLIs" line is gone: the tool is the first line now.
    expect(lines.map((l) => l.id)).toEqual(["provider", "prices", "budget", "folders", "vault"]);
    expect(lines[0]!.label).toBe("Your AI");
    const cliStatus: SetupStatus = { ...status, steps: { ...status.steps, provider: { name: "kiro", type: "cli", configured: true, tested: true, done: true } } };
    expect(summaryLines(cliStatus, config, [])[0]!.text).toBe("kiro (your signed-in tool), checked: installed and signed in");
    const unchecked: SetupStatus = { ...status, steps: { ...status.steps, provider: { name: "kiro", type: "cli", configured: true, tested: false, done: false } } };
    expect(summaryLines(unchecked, config, ["provider"])[0]).toMatchObject({ text: "kiro (your signed-in tool), not checked yet (skipped)", ok: false });
  });
});

/* ---------------- 2026-12-05: step 1 "Choose your AI" (sign in from the start) ---------------- */

function tool(id: CliId, over: Partial<CliStatus> = {}): CliStatus {
  return {
    id,
    label: { claude: "Claude Code", kiro: "Kiro CLI", antigravity: "Antigravity CLI", codex: "Codex CLI" }[id],
    binary: id,
    installed: true,
    auth: "ok",
    loginHint: `run ${id}`,
    installHint: `install ${id}`,
    engineEnabled: false,
    chatEnabled: false,
    useOwnConfig: false,
    ...over,
  };
}
// The server lists them in CLI_IDS order; the wizard shows AI_TOOL_ORDER.
const allTools = (over: Partial<Record<CliId, Partial<CliStatus>>> = {}): CliStatus[] =>
  (["claude", "antigravity", "codex", "kiro"] as const).map((id) => tool(id, over[id]));
const apiProps = { fields: { profile: "", region: "", apiKey: "", baseURL: "" }, hasKey: false, models: [], model: "", onChoice: noop, onField: noop, onTest: noop, onModel: noop };
const aiStep = (clis: CliStatus[] | undefined, pick: Parameters<typeof AiStepView>[0]["pick"], extra: Partial<Parameters<typeof AiStepView>[0]> = {}) =>
  renderToStaticMarkup(<AiStepView clis={clis} pick={pick} onPickCli={noop} onSignIn={noop} onCheck={noop} api={apiProps} {...extra} />);

describe("step 1: choose your AI", () => {
  it("lists the four tools (no Gemini CLI), in order, each with its state and the right button", () => {
    expect(AI_TOOL_ORDER).toEqual(["claude", "kiro", "antigravity", "codex"]);
    const html = aiStep(allTools({ kiro: { auth: "login-needed" }, codex: { installed: false, auth: "unknown" }, antigravity: { auth: "unknown" } }), { kind: "cli", id: "claude" });
    const order = [...html.matchAll(/data-testid="setup-tool-(claude|kiro|antigravity|codex)"/g)].map((m) => m[1]);
    expect(order).toEqual(["claude", "kiro", "antigravity", "codex"]);
    expect(html).not.toMatch(/setup-tool-gemini|Gemini CLI<\/strong>/);
    // State chip: the same words as Settings and the Tools board.
    expect(html).toMatch(/data-testid="setup-tool-state-claude">Signed in</);
    expect(html).toMatch(/data-testid="setup-tool-state-kiro">Sign-in needed</);
    expect(html).toMatch(/data-testid="setup-tool-state-antigravity">Installed, sign-in not checked</);
    expect(html).toMatch(/data-testid="setup-tool-state-codex">Not installed</);
    // The selected card, and only it, is marked.
    expect(html).toMatch(/data-testid="setup-tool-claude" data-selected="true" data-state="ready"/);
    expect(html).toMatch(/data-testid="setup-tool-kiro" data-selected="false" data-state="sign-in"/);
    // Sign in for an installed tool; install help (never a Sign in button) for a missing one.
    expect(html).toMatch(/data-testid="setup-tool-signin-claude">Sign in again</);
    expect(html).toMatch(/data-testid="setup-tool-signin-kiro">Sign in</);
    expect(html).not.toContain('data-testid="setup-tool-signin-codex"');
    expect(html).toContain('data-testid="setup-tool-install-codex"');
    expect(html).not.toContain('data-testid="setup-tool-install-claude"');
    // No field collects a password or key for a tool; the API fields stay closed while a tool is picked.
    expect(html).not.toMatch(/type="password"/);
    expect(html).not.toContain('data-testid="setup-provider-test"');
    for (const c of ["bedrock", "anthropic", "local"]) expect(html).toContain(`data-testid="setup-choice-${c}" data-selected="false"`);
  });

  it("shows the check running, a failed check, a tool's message, and the API fields once an API provider is picked", () => {
    expect(aiStep(undefined, { kind: "api", choice: "bedrock" })).toContain('data-testid="setup-tools-checking"');
    const failed = aiStep(undefined, { kind: "api", choice: "bedrock" }, { clisError: "server is not reachable" });
    expect(failed).toContain("Could not check the tools: server is not reachable");
    expect(failed).not.toContain("setup-tools-checking");
    const withMsg = aiStep(allTools(), { kind: "cli", id: "kiro" }, { cliMsg: { kiro: { ok: false, text: "no window could open" } } });
    expect(withMsg).toMatch(/role="alert"[^>]*data-testid="setup-tool-msg-kiro"[^>]*>no window could open</);
    const apiPicked = aiStep(allTools(), { kind: "api", choice: "bedrock" });
    expect(apiPicked).toContain('data-testid="setup-choice-bedrock" data-selected="true"');
    expect(apiPicked).toContain('data-testid="setup-provider-test"');
    expect(apiPicked).not.toMatch(/data-testid="setup-tool-[a-z]+" data-selected="true"/);
  });

  it("readiness and the starting selection follow the tools' own checks", () => {
    expect(cliReadiness(undefined)).toBe("missing");
    expect(cliReadiness({ installed: false, auth: "ok" })).toBe("missing");
    expect(cliReadiness({ installed: true, auth: "ok" })).toBe("ready");
    expect(cliReadiness({ installed: true, auth: "login-needed" })).toBe("sign-in");
    expect(cliReadiness({ installed: true, auth: "unknown" })).toBe("unchecked");
    const fresh = { ...config, defaultProvider: "bedrock" } as PublicConfig;
    // Before the check answers: the API provider the config ships.
    expect(initialPick(fresh, undefined)).toEqual({ kind: "api", choice: "bedrock" });
    // A signed-in tool wins over an untested shipped provider; card order breaks a tie.
    expect(initialPick(fresh, allTools())).toEqual({ kind: "cli", id: "claude" });
    expect(initialPick(fresh, allTools({ claude: { auth: "login-needed" }, antigravity: { auth: "unknown" } }))).toEqual({ kind: "cli", id: "kiro" });
    // Nobody signed in: an installed tool with no check, then one that needs a sign-in.
    const none = { claude: { auth: "login-needed" }, kiro: { auth: "login-needed" }, codex: { installed: false } } as const;
    expect(initialPick(fresh, allTools({ ...none, antigravity: { auth: "unknown" } }))).toEqual({ kind: "cli", id: "antigravity" });
    expect(initialPick(fresh, allTools({ ...none, antigravity: { installed: false } }))).toEqual({ kind: "cli", id: "claude" });
    // Nothing installed: the API provider.
    const gone = { installed: false } as const;
    expect(initialPick(fresh, allTools({ claude: gone, kiro: gone, antigravity: gone, codex: gone }))).toEqual({ kind: "api", choice: "bedrock" });
    // A tool that is already the default stays; so does an API provider whose test passed.
    expect(initialPick({ ...config, defaultProvider: "claude" } as PublicConfig, allTools({ claude: { auth: "login-needed" } }))).toEqual({ kind: "cli", id: "claude" });
    expect(initialPick(fresh, allTools(), true)).toEqual({ kind: "api", choice: "bedrock" });
    // The mock is never kept as the starting choice, tested or not.
    expect(initialPick(config, allTools(), true)).toEqual({ kind: "cli", id: "claude" });
  });

  it("says what to press when the picked tool cannot be used yet", () => {
    expect(cliPickProblem(undefined)).toMatch(/still being checked/);
    expect(cliPickProblem(tool("kiro", { installed: false }))).toBe("Kiro CLI is not installed on this computer yet. Install it and press Check again, or pick another option.");
    expect(cliPickProblem(tool("kiro", { auth: "login-needed" }))).toBe("Kiro CLI is not signed in yet. Press Sign in, finish in the window that opens, then press Check again.");
    expect(cliPickProblem(tool("kiro"))).toBeUndefined();
    expect(cliPickProblem(tool("antigravity", { auth: "unknown" }))).toBeUndefined();
  });

  it("the save body makes the tool the default on its own model and changes nothing else", () => {
    const withKiro = { ...config, providers: { ...config.providers, kiro: { type: "cli", cli: "kiro", managed: "cli-toggle", hasApiKey: false }, "codex-personal": { type: "cli", cli: "codex", binaryPath: "/opt/codex", configDir: "/home/u/.codex-personal", hasApiKey: false } } } as unknown as PublicConfig;
    const body = cliDefaultBody(withKiro, "kiro", "kiro");
    expect(body.defaultProvider).toBe("kiro");
    expect(body.defaultModel).toBe("default");
    expect(body.providers.kiro).toEqual({ type: "cli", cli: "kiro" });
    expect(body.approvalDefault).toBe("ask");
    expect(body).toMatchObject({ bindHost: "127.0.0.1", port: 5611, allowRemote: false });
    expect(Object.keys(body.providers)).toEqual(["mock", "bedrock", "claude", "kiro", "codex-personal"]);
    // A second account keeps its own program and sign-in folder through the save.
    expect(body.providers["codex-personal"]).toEqual({ type: "cli", cli: "codex", binaryPath: "/opt/codex", configDir: "/home/u/.codex-personal" });
  });
});

/** makeCliDefault against recorded fakes: every request, in the order it was sent. */
function fakeDeps(over: { test?: { ok: boolean; error?: string; detail?: string }; agents?: AgentSpec[]; listed?: boolean; agentFails?: boolean } = {}) {
  const calls: string[] = [];
  let cfg: PublicConfig = config;
  let agents: AgentSpec[] = over.agents ?? [];
  let saved: ReturnType<typeof cliDefaultBody> | undefined;
  const deps: CliDefaultDeps = {
    saveCli: async (id, body) => {
      calls.push(`saveCli ${id} ${JSON.stringify(body)}`);
      return tool(id, { chatEnabled: true, chatProvider: id });
    },
    testProvider: async (name) => {
      calls.push(`test ${name}`);
      return over.test ?? { ok: true, detail: "Kiro CLI is installed and signed in." };
    },
    refreshConfig: async () => {
      calls.push("refreshConfig");
      if (over.listed !== false) cfg = { ...config, providers: { ...config.providers, kiro: { type: "cli", cli: "kiro", managed: "cli-toggle", hasApiKey: false } } } as unknown as PublicConfig;
    },
    getConfig: () => cfg,
    saveConfig: async (body) => {
      calls.push(`saveConfig default=${body.defaultProvider} model=${body.defaultModel}`);
      saved = body;
    },
    refreshAgents: async () => {
      calls.push("refreshAgents");
    },
    getAgents: () => agents,
    saveAgent: async (spec) => {
      calls.push(`saveAgent ${spec.name}`);
      if (over.agentFails) throw new Error("could not save the agent");
      agents = [...agents, spec];
    },
  };
  return { deps, calls, saved: () => saved };
}

describe("makeCliDefault: the tool is checked before it becomes the default", () => {
  it("turns chat on, checks the tool, makes the unrestricted agent, then saves it as the default", async () => {
    const f = fakeDeps();
    const r = await makeCliDefault("kiro", f.deps);
    expect(f.calls).toEqual([
      'saveCli kiro {"chatEnabled":true}',
      "test kiro",
      "refreshConfig",
      "refreshAgents",
      "saveAgent cli",
      "saveConfig default=kiro model=default",
    ]);
    expect(r).toMatchObject({ provider: "kiro", madeAgent: true, detail: "Kiro CLI is installed and signed in." });
    expect(r.cli.chatEnabled).toBe(true);
    // The agent has no tool limit: Studio refuses an agent CLI under a tool-limited agent.
    expect(CLI_AGENT_SPEC.name).toBe("cli");
    expect("tools" in CLI_AGENT_SPEC).toBe(false);
  });

  it("a tool that fails its check never becomes the default", async () => {
    const f = fakeDeps({ test: { ok: false, error: "Kiro CLI is not signed in. Run: kiro-cli login" } });
    await expect(makeCliDefault("kiro", f.deps)).rejects.toThrow("Kiro CLI is not signed in. Run: kiro-cli login");
    expect(f.calls).toEqual(['saveCli kiro {"chatEnabled":true}', "test kiro"]);
    expect(f.saved()).toBeUndefined();
  });

  it("leaves the default alone when the unrestricted agent cannot be made", async () => {
    const f = fakeDeps({ agentFails: true });
    await expect(makeCliDefault("kiro", f.deps)).rejects.toThrow("could not save the agent");
    expect(f.calls).not.toContain("saveConfig default=kiro model=default");
    expect(f.saved()).toBeUndefined();
  });

  it("stops, without touching it, when the user's own agent named cli limits its tools", async () => {
    for (const limit of [{ tools: ["fs_read"] }, { mcpServers: ["only-this"] }]) {
      const f = fakeDeps({ agents: [{ ...CLI_AGENT_SPEC, ...limit } as AgentSpec] });
      await expect(makeCliDefault("kiro", f.deps)).rejects.toThrow(/limits its tools/);
      expect(f.calls).not.toContain("saveAgent cli");
      expect(f.saved()).toBeUndefined();
    }
    const ok = fakeDeps({ agents: [{ ...CLI_AGENT_SPEC, mcpServers: ["*"] } as AgentSpec] });
    await expect(makeCliDefault("kiro", ok.deps)).resolves.toMatchObject({ madeAgent: false });
  });

  it("keeps an agent named cli that is already there, and stops when the settings do not list the tool", async () => {
    const f = fakeDeps({ agents: [{ ...CLI_AGENT_SPEC }] });
    const r = await makeCliDefault("kiro", f.deps);
    expect(r.madeAgent).toBe(false);
    expect(f.calls).not.toContain("saveAgent cli");
    const g = fakeDeps({ listed: false });
    await expect(makeCliDefault("kiro", g.deps)).rejects.toThrow(/do not list "kiro"/);
    expect(g.saved()).toBeUndefined();
  });
});
