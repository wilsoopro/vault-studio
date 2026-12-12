/**
 * web/src/components/SetupWizard.test.tsx — S7: the setup wizard's frame
 * (Step X of 5, Back / Skip for now / Next, the step list's marks), each of
 * the five step views in its states (idle, working, tick, fail, skipped),
 * the end screen, and makeCliDefault (the tool is checked before it becomes
 * the chat default). Rendered with react-dom/server (node). The reducer and
 * the other pure rules are tested in lib/setup-wizard.test.ts.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentSpec, CliId, CliStatus } from "@shared/types";
import type { PublicConfig } from "../api/client";
import {
  AI_CHOICES,
  AI_TOOL_ORDER,
  SETUP_END,
  WIZARD_HELP,
  WIZARD_TEXT,
  cliDefaultBody,
  cliPickProblem,
  cliReadiness,
  initialSafety,
  makeCliDefault,
  signInTarget,
  type CliDefaultDeps,
  type SignInPhase,
  type SignInTarget,
  type WizardState,
} from "../lib/setup-wizard";
import { CLI_AGENT_SPEC } from "../lib/cli-agent";
import { SetupWizardView } from "./SetupWizard";
import { AiStepView, AppsStepView, EndStepView, FoldersStepView, SafetyStepView, SignInStepView, signInHelp } from "./SetupSteps";

const noop = () => {};
const frame = (index: number, over: Partial<WizardState> = {}, busy = false, aiLabel?: string) =>
  renderToStaticMarkup(
    <SetupWizardView state={{ index, saved: [], skipped: [], ...over }} busy={busy} aiLabel={aiLabel} onNext={noop} onSkip={noop} onBack={noop} onClose={noop}>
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

describe("the wizard frame", () => {
  it("shows Step X of 5 with the question, the progress bar and Back / Skip for now / Next", () => {
    const first = frame(0);
    expect(first).toContain("Step 1 of 5: Which AI do you use?");
    expect(first).toContain('aria-valuenow="20"');
    expect(first).toContain('aria-label="Step 1 of 5"');
    expect(first).toMatch(/data-testid="setup-back" disabled=""/);
    expect(first).toMatch(/data-testid="setup-skip">Skip for now</);
    expect(first).toMatch(/data-testid="setup-next">Next</);
    expect(first).toContain('data-testid="setup-close"');
    const third = frame(2);
    expect(third).toContain("Step 3 of 5: Add your folders");
    expect(third).not.toMatch(/data-testid="setup-back" disabled/);
    expect(frame(1)).toContain("Step 2 of 5: Sign in");
    expect(frame(3)).toContain("Step 4 of 5: Connect apps");
    expect(frame(4)).toContain("Step 5 of 5: Safety level");
  });

  it("the end screen has no step number and no Skip: its main button is Start a chat", () => {
    const end = frame(SETUP_END);
    expect(end).toContain('aria-valuenow="100"');
    expect(end).not.toContain("Step 6");
    expect(end).not.toContain('data-testid="setup-skip"');
    expect(end).not.toContain('data-testid="setup-next"');
    expect(end).toMatch(/data-testid="setup-start-chat">Start a chat</);
    expect(end).toContain('data-testid="setup-step-end"');
  });

  it("the end screen's heading and buttons follow the count of steps done", () => {
    const none = frame(SETUP_END, {}, false, "Demo AI");
    expect(none).toMatch(/data-testid="setup-step-title"[^>]*>Nothing is set up yet</);
    expect(none).not.toContain("You are set up");
    expect(none).toMatch(/data-testid="setup-back">Go back</);
    expect(none).toMatch(/data-testid="setup-start-chat">Try the Demo AI</);

    const some = frame(SETUP_END, { saved: ["folders", "safety"] }, false, "Demo AI");
    expect(some).toMatch(/data-testid="setup-step-title"[^>]*>Setup saved</);
    expect(some).toMatch(/data-testid="setup-back">Back</);
    expect(some).toMatch(/data-testid="setup-start-chat">Start a chat</);

    const all = frame(SETUP_END, { saved: ["ai", "sign-in", "folders", "apps", "safety"] }, false, "Claude");
    expect(all).toMatch(/data-testid="setup-step-title"[^>]*>You are set up</);
    expect(all).toMatch(/data-testid="setup-start-chat">Start a chat</);
  });

  it("a save in progress says so on the button and holds Back, Skip and Next", () => {
    const busy = frame(1, {}, true);
    expect(busy).toMatch(/data-testid="setup-next" disabled="">Saving…</);
    expect(busy).toMatch(/data-testid="setup-skip" disabled=""/);
    expect(busy).toMatch(/data-testid="setup-back" disabled=""/);
    expect(frame(1)).not.toContain("Saving…");
  });

  it("the step list marks the current, saved and skipped steps", () => {
    const html = frame(2, { saved: ["ai"], skipped: ["sign-in"] });
    expect(html).toMatch(/data-mark="saved" data-testid="setup-steps-ai">Your AI</);
    expect(html).toMatch(/data-mark="skipped" data-testid="setup-steps-sign-in">Sign in<span[^>]*> \(skipped\)</);
    expect(html).toMatch(/aria-current="step" data-mark="current" data-testid="setup-steps-folders"/);
    expect(html).toMatch(/data-mark="todo" data-testid="setup-steps-apps"/);
  });

  it("vs-anim: the step panel wraps a focusable heading and does not slide on first mount", () => {
    const html = frame(1);
    // The heading is the focus target on every step change (tabIndex -1, not in the tab order).
    expect(html).toMatch(/<div class="vs-setup-panel" data-dir="none" data-testid="setup-step-panel"><h3 tabindex="-1"[^>]*data-testid="setup-step-title"/);
    expect(html).toContain('data-testid="setup-step-sign-in"');
  });

  it("a failed save is one red line", () => {
    const html = renderToStaticMarkup(
      <SetupWizardView state={{ index: 0, saved: [], skipped: [] }} error={WIZARD_TEXT.noPick} onNext={noop} onSkip={noop} onBack={noop} onClose={noop}>
        <p>body</p>
      </SetupWizardView>,
    );
    expect(html).toMatch(/role="alert" data-testid="setup-error"[^>]*>Pick an AI, or press Skip for now\.</);
  });
});

describe("step 1: which AI do you use", () => {
  it("lists the five answers in the owner's order, as one list, one help line each", () => {
    const html = renderToStaticMarkup(<AiStepView pick={undefined} onPick={noop} />);
    const order = [...html.matchAll(/data-testid="setup-ai-(claude|codex|gemini|kiro|bedrock)"/g)].map((m) => m[1]);
    expect(order).toEqual(["claude", "codex", "gemini", "kiro", "bedrock"]);
    for (const c of AI_CHOICES) {
      expect(html).toContain(`<strong>${c.label}</strong>`);
      expect(html).toContain(c.help.replace(/'/g, "&#x27;"));
    }
    // A list of rows, not a grid of cards; nothing is selected before a pick.
    expect(html).toContain('class="vs-setup-list" role="radiogroup"');
    expect(html).not.toContain("vs-card");
    expect(html).not.toContain('data-selected="true"');
    // No field collects a password or key on this step.
    expect(html).not.toMatch(/type="password"|type="text"/);
  });

  it("marks the picked answer, and only it", () => {
    const html = renderToStaticMarkup(<AiStepView pick="bedrock" onPick={noop} />);
    expect(html).toContain('data-testid="setup-ai-bedrock" data-selected="true"');
    expect(html.match(/data-selected="true"/g)).toHaveLength(1);
    expect(html.match(/<input[^>]*checked=""[^>]*>/g)).toHaveLength(1);
    expect(html).toMatch(/<input[^>]*data-testid="setup-ai-radio-bedrock"[^>]*checked=""|<input[^>]*checked=""[^>]*data-testid="setup-ai-radio-bedrock"/);
  });
});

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

const claudeTarget = signInTarget("claude", config);
const signIn = (target: SignInTarget, phase: SignInPhase, extra: Partial<Parameters<typeof SignInStepView>[0]> = {}) =>
  renderToStaticMarkup(<SignInStepView target={target} phase={phase} onSignIn={noop} onCheck={noop} installUrl="https://example.com/install" bedrockCard={<div data-testid="the-bedrock-card" />} {...extra} />);

describe("step 2: sign in", () => {
  it("idle: one Sign in button, Check again, and the help line; no field for a password", () => {
    const html = signIn(claudeTarget, "idle");
    expect(html).toContain('data-target="cli" data-phase="idle"');
    expect(html).toContain("<strong>Claude</strong>");
    expect(html).toMatch(/class="vs-btn" data-testid="setup-signin-button">Sign in</);
    expect(html).toMatch(/data-testid="setup-signin-check">Check again</);
    expect(html).toContain(WIZARD_HELP.signIn);
    expect(html).not.toContain("setup-signin-ok");
    expect(html).not.toMatch(/<input/);
    expect(html).not.toContain("the-bedrock-card");
  });

  it("working: the first check says Checking and holds the buttons; an open window says Studio keeps checking", () => {
    const checking = signIn(claudeTarget, "working");
    expect(checking).toMatch(/aria-busy="true"[^>]*data-testid="setup-signin-checking">Checking…</);
    expect(checking).toMatch(/data-testid="setup-signin-button" disabled=""/);
    const waiting = signIn(claudeTarget, "working", { waiting: true });
    expect(waiting).toContain(WIZARD_HELP.signInWaiting);
    expect(waiting).not.toContain("setup-signin-checking");
    // While a window is open the buttons stay live: Sign in again, or Check again now.
    expect(waiting).not.toMatch(/data-testid="setup-signin-(button|check)" disabled/);
    expect(signInHelp({ phase: "working", waiting: true })).toBe(WIZARD_HELP.signInWaiting);
  });

  it("opening: the Sign in button is off while its window is being opened, in every phase", () => {
    for (const phase of ["idle", "done", "failed"] as const) {
      expect(signIn(claudeTarget, phase, { opening: true, error: "x" })).toMatch(/data-testid="setup-signin-button" disabled=""/);
    }
    // Also when a press comes while an earlier window is still open.
    expect(signIn(claudeTarget, "working", { waiting: true, opening: true })).toMatch(/data-testid="setup-signin-button" disabled=""/);
    // Check again stays live: it is how a stuck window is left.
    expect(signIn(claudeTarget, "idle", { opening: true })).not.toMatch(/data-testid="setup-signin-check" disabled/);
  });

  it("tick: a green Signed in line, and Sign in again as the quiet button", () => {
    const html = signIn(claudeTarget, "done");
    expect(html).toMatch(/role="status" class="vs-setup-tick" data-testid="setup-signin-ok">.*Signed in</);
    expect(html).toContain("var(--ok)");
    expect(html).toMatch(/class="vs-btn-ghost vs-btn" data-testid="setup-signin-button">Sign in again</);
    expect(html).not.toContain("setup-signin-error");
  });

  it("fail: one red line with its fix", () => {
    const html = signIn(claudeTarget, "failed", { error: WIZARD_TEXT.signInTimeout });
    expect(html).toMatch(/role="alert" class="vs-setup-fail" data-testid="setup-signin-error">Not signed in yet\. Finish in the sign-in window, then press Check again\.</);
    expect(html.match(/role="alert"/g)).toHaveLength(1);
    expect(html).not.toContain("setup-signin-ok");
  });

  it("not installed: grey Not installed and one Install link, never red, no Sign in button", () => {
    const html = signIn(claudeTarget, "missing");
    expect(html).toMatch(/class="vs-chip" data-testid="setup-signin-missing">Not installed</);
    expect(html).toMatch(/data-testid="setup-signin-install" href="https:\/\/example.com\/install" target="_blank"[^>]*>Install</);
    expect(html).not.toContain("setup-signin-button");
    expect(html).not.toContain("var(--danger)");
    expect(html).not.toContain("vs-setup-fail");
    expect(html).not.toContain('role="alert"');
  });

  it("a tool Studio cannot check says so; Next is the way on", () => {
    expect(signIn(claudeTarget, "unchecked")).toContain(WIZARD_HELP.signInUnchecked);
  });

  it("AWS Bedrock mounts the sign-in card under its own tick line", () => {
    const idle = signIn({ kind: "bedrock" }, "idle");
    expect(idle).toContain("<strong>AWS Bedrock</strong>");
    expect(idle).toContain('data-testid="the-bedrock-card"');
    expect(idle).not.toContain("setup-signin-button");
    expect(idle).toContain('data-testid="setup-signin-check"');
    expect(signIn({ kind: "bedrock" }, "done")).toContain('data-testid="setup-signin-ok"');
  });

  it("skipped step 1: says to go back or skip, with nothing to press; the demo AI needs no sign-in", () => {
    const none = signIn({ kind: "none" }, "idle");
    expect(none).toContain(WIZARD_HELP.signInNone);
    expect(none).not.toMatch(/<button|<a /);
    expect(signIn({ kind: "demo" }, "idle")).toContain(WIZARD_HELP.signInDemo);
    const key = signIn({ kind: "key", name: "anthropic" }, "done");
    expect(key).toContain(WIZARD_HELP.signInKey);
    expect(key).toContain('data-testid="setup-signin-ok"');
  });
});

describe("the agent tools the wizard signs in to", () => {
  it("readiness follows the tool's own check", () => {
    expect(AI_TOOL_ORDER).toEqual(["claude", "kiro", "antigravity", "codex"]);
    expect(cliReadiness(undefined)).toBe("missing");
    expect(cliReadiness({ installed: false, auth: "ok" })).toBe("missing");
    expect(cliReadiness({ installed: true, auth: "ok" })).toBe("ready");
    expect(cliReadiness({ installed: true, auth: "login-needed" })).toBe("sign-in");
    expect(cliReadiness({ installed: true, auth: "unknown" })).toBe("unchecked");
  });

  it("says what to press when the picked tool cannot be used yet", () => {
    expect(cliPickProblem(undefined)).toMatch(/still being checked/);
    expect(cliPickProblem(tool("kiro", { installed: false }))).toBe("Kiro CLI is not installed. Install it, then press Check again.");
    expect(cliPickProblem(tool("kiro", { auth: "login-needed" }))).toBe("Kiro CLI is not signed in. Press Sign in, then Check again.");
    expect(cliPickProblem(tool("kiro"))).toBeUndefined();
    expect(cliPickProblem(tool("antigravity", { auth: "unknown" }))).toBeUndefined();
  });

  it("each red line gives ONE fix, in 12 words at most", () => {
    for (const row of [undefined, tool("kiro", { installed: false }), tool("kiro", { auth: "login-needed" })]) {
      const line = cliPickProblem(row)!;
      // The fix is the last sentence; no "or ..." second way out.
      const fix = line.split(". ").at(-1)!;
      expect(fix.split(/\s+/).length).toBeLessThanOrEqual(12);
      expect(line).not.toMatch(/, or | or pick /);
    }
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

describe("step 3: add your folders", () => {
  const folders = (extra: Partial<Parameters<typeof FoldersStepView>[0]> = {}) =>
    renderToStaticMarkup(
      <FoldersStepView folders={[]} onAdd={noop} {...extra}>
        <p data-testid="the-path-row" />
      </FoldersStepView>,
    );

  it("idle: the drop area with Add a folder, then the paste row; no folder list yet", () => {
    const html = folders();
    expect(html).toContain(WIZARD_HELP.folders);
    expect(html).toMatch(/data-testid="setup-drop" data-over="false"/);
    expect(html).toContain(WIZARD_HELP.drop.replace(/'/g, "&#x27;"));
    expect(html).toMatch(/data-testid="setup-add-folder">Add a folder</);
    expect(html).toContain('data-testid="the-path-row"');
    expect(html).not.toContain("setup-folders");
    expect(html).not.toContain("setup-drop-note");
  });

  it("working: the button waits and says Adding; a drag over the area is marked", () => {
    expect(folders({ busy: true })).toMatch(/data-testid="setup-add-folder" disabled="">Adding…</);
    expect(folders({ over: true })).toContain('data-over="true"');
  });

  it("a drop with no path says drag is not supported and what to press", () => {
    expect(folders({ dropUnsupported: true })).toMatch(/role="status"[^>]*data-testid="setup-drop-note">Drag is not supported here\. Press Add a folder\.</);
  });

  it("lists the folders that were added", () => {
    const html = folders({ folders: ["/home/u/notes", "G:\\My Drive"] });
    expect(html).toContain('data-testid="setup-folders"');
    expect(html).toContain("/home/u/notes");
    expect(html).toContain("G:\\My Drive");
  });
});

describe("step 4: connect apps", () => {
  const apps = (extra: Partial<Parameters<typeof AppsStepView>[0]> = {}) =>
    renderToStaticMarkup(<AppsStepView importLine={<p data-testid="the-import-line" />} cards={<li data-testid="the-cards" />} more={<li data-testid="the-more" />} connected={0} {...extra} />);

  it("idle: the import line on top, the cards, and the rest folded under More apps", () => {
    const html = apps();
    expect(html.indexOf("the-import-line")).toBeLessThan(html.indexOf("the-cards"));
    expect(html).toMatch(/<details data-testid="setup-more-apps"><summary>More apps<\/summary>/);
    expect(html.indexOf("the-cards")).toBeLessThan(html.indexOf("the-more"));
    expect(html).toContain(WIZARD_HELP.apps);
    expect(html).not.toContain("setup-apps-ok");
  });

  it("working: a real loading line, with the import line still shown", () => {
    const html = apps({ loading: true });
    expect(html).toMatch(/aria-busy="true"[^>]*data-testid="setup-apps-loading">Loading apps…</);
    expect(html).toContain("the-import-line");
    expect(html).not.toContain("the-cards");
  });

  it("tick: says how many apps are connected", () => {
    expect(apps({ connected: 1 })).toMatch(/data-testid="setup-apps-ok">.*1 app connected</);
    expect(apps({ connected: 2 })).toContain("2 apps connected");
  });

  it("fail: one red line with Try again, and no loading line beside it", () => {
    const html = apps({ loading: true, error: "the server did not answer" });
    expect(html).toMatch(/role="alert"[^>]*data-testid="setup-apps-error">Could not load the apps: the server did not answer/);
    expect(html).toMatch(/data-testid="setup-apps-retry">Try again</);
    expect(html).not.toContain("setup-apps-loading");
  });
});

describe("step 5 and the end screen", () => {
  it("safety: three levels as one list, safest first, the chosen one marked", () => {
    const html = renderToStaticMarkup(<SafetyStepView value="trust-reads" onChange={noop} />);
    const order = [...html.matchAll(/data-testid="setup-safety-(ask|trust-reads|trust)"/g)].map((m) => m[1]);
    expect(order).toEqual(["ask", "trust-reads", "trust"]);
    for (const label of ["Ask me", "Ask before changes", "Don&#x27;t ask"]) expect(html).toContain(`<strong>${label}</strong>`);
    expect(html).toContain('data-testid="setup-safety-trust-reads" data-selected="true"');
    expect(html.match(/data-selected="true"/g)).toHaveLength(1);
    // Plain words only: no raw mode id is shown, and YOLO is not offered here.
    expect(html).not.toMatch(/>trust-reads<|YOLO/);
  });

  it("safety: a user on Don't ask sees Don't ask preselected", () => {
    const html = renderToStaticMarkup(<SafetyStepView value={initialSafety("trust")} onChange={noop} />);
    expect(html).toContain('data-testid="setup-safety-trust" data-selected="true"');
    expect(html.match(/data-selected="true"/g)).toHaveLength(1);
  });

  it("safety: until the settings have loaded there is a loading line and nothing is preselected", () => {
    const html = renderToStaticMarkup(<SafetyStepView value={undefined} onChange={noop} />);
    expect(html).toMatch(/role="status" aria-busy="true"[^>]*data-testid="setup-safety-loading">Reading your safety level…</);
    expect(html).not.toContain("setup-safety-list");
    expect(html).not.toContain("data-selected");
  });

  it("end: one summary line; a loading line while the last save is read back", () => {
    const html = renderToStaticMarkup(<EndStepView line="3 of 5 steps done. Claude is your chat AI." />);
    expect(html).toMatch(/data-testid="setup-summary">3 of 5 steps done\. Claude is your chat AI\.</);
    expect(html).toContain(WIZARD_HELP.end);
    expect(html).not.toContain("setup-left");
    expect(renderToStaticMarkup(<EndStepView line="3 of 5 steps done. Claude is your chat AI." leftLine="Left to do: Folders, Apps." />)).toMatch(/data-testid="setup-left">Left to do: Folders, Apps\.</);
    expect(renderToStaticMarkup(<EndStepView line={undefined} />)).toContain('data-testid="setup-end-loading"');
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
