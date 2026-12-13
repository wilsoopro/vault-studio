/**
 * web/src/components/SetupWizard.tsx — S7: the first-run setup wizard, an
 * overlay that takes a new install to a working chat with no config.json
 * edit. 2026-12-12: five steps, one question each, every one skippable:
 * (1) which AI do you use, (2) sign in, (3) add your folders, (4) connect
 * apps, (5) safety level; then an end screen with one summary line and
 * "Start a chat". Where the wizard was is kept in the browser, so closing
 * and reopening it (from the Home "Setup X of 5" bar or from Settings)
 * resumes on the same step.
 *
 * Every save goes through a route that already exists (POST /api/config,
 * /api/providers/test, /api/cli/:id, /api/cli/:id/login, /api/agents, PUT
 * /api/config/roots, /api/config/home, the MCP routes); step 5 also records
 * the choice through POST /api/setup/safety, and finishing writes
 * <home>/setup.json through POST /api/setup/complete, after which the wizard
 * no longer opens by itself. "Finish later" closes it for this tab session only.
 *
 * The frame here and the step views (SetupSteps.tsx) are stateless, so the
 * tests render them with react-dom/server; SetupWizard owns the state and
 * the requests.
 */
import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import type { CliId, CliStatus, SetupStatus } from "@shared/types";
// Relative (not the @shared alias): vitest renders the views without the vite alias.
import { CLI_INSTALL } from "../../../shared/cli-engines";
import { api } from "../api/client";
import { useStore } from "../store";
import { BedrockSignInCard } from "./BedrockSignInCard";
import { bedrockDefaultBody, bedrockProviderName } from "../lib/bedrock-card";
import {
  SETUP_END,
  SETUP_PROGRESS_KEY,
  SETUP_STEPS,
  WIZARD_TEXT,
  advanceKind,
  aiChoice,
  aiStepPlan,
  chatAiLabel,
  choiceFromConfig,
  cliPickProblem,
  cliReadiness,
  createSignInFlow,
  initialSafety,
  makeCliDefault,
  parseProgress,
  phaseOfCli,
  pollSlot,
  progressPct,
  safetySaveBody,
  serializeProgress,
  signInStepPlan,
  signInTarget,
  stepMark,
  endScreen,
  summaryLine,
  wizardReducer,
  type AiChoiceId,
  type AiStepPlan,
  type SafetyMode,
  type SavedProgress,
  type SignInPhase,
  type SignInPlan,
  type WizardState,
} from "../lib/setup-wizard";
import { stepDirection } from "../lib/motion";
import { checkClis, publishCliRow } from "../lib/cli-status";
import { SetupAppsStep } from "./SetupAppsStep";
import { SetupFoldersStep } from "./SetupFoldersStep";
import { AiStepView, EndStepView, SafetyStepView, SignInStepView } from "./SetupSteps";

export interface SetupWizardViewProps {
  /** Where the wizard is, and which steps were saved or skipped. */
  state: WizardState;
  busy?: boolean;
  error?: string | undefined;
  onNext: () => void;
  onSkip: () => void;
  onBack: () => void;
  onClose: () => void;
  /** The chat AI's name, for the end screen's main button ("Try the Demo AI" when nothing was set up). */
  aiLabel?: string | undefined;
  children: ReactNode;
}

/** The frame: title, step list, progress bar, the step, then Back / Skip for now / Next. */
export function SetupWizardView(p: SetupWizardViewProps) {
  const index = p.state.index;
  const step = SETUP_STEPS[index];
  const isEnd = index >= SETUP_END;
  const total = SETUP_STEPS.length;
  const pct = progressPct(index);
  const panelKey = step?.id ?? "end";
  // The end screen's heading and buttons follow the count of steps really done.
  const end = endScreen(p.state.saved, p.aiLabel);
  // vs-anim: which way the step panel slides in (Back slides from the left).
  // Recorded only when the step changes (idempotent in render), so a
  // re-render mid-step (a status read) keeps the direction and the animation.
  const nav = useRef<{ index: number; dir: ReturnType<typeof stepDirection> }>({ index, dir: "none" });
  if (nav.current.index !== index) nav.current = { index, dir: stepDirection(nav.current.index, index) };
  const dir = nav.current.dir;
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // Keyboard focus follows the step: its heading takes focus on every
    // change, so a screen reader announces the new step (autoFocus alone
    // covers only the first mount).
    headingRef.current?.focus({ preventScroll: true });
  }, [index]);
  return (
    <div
      className="vs-modal-backdrop vs-setup-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="vs-setup-title"
      data-testid="setup-wizard"
      onKeyDown={(e) => {
        // Escape is the wizard's own: it never reaches App's layer handler.
        // Typed in a field it does nothing, so a half-typed key is not lost.
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        const t = e.target as HTMLElement;
        if (!/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) p.onClose();
      }}
    >
      <div className="vs-card vs-scroll vs-setup-card">
        <div className="vs-setup-head">
          <h2 id="vs-setup-title" style={{ margin: 0, flex: 1, fontSize: 18 }}>Set up Vault Studio</h2>
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="setup-close" onClick={p.onClose}>
            Finish later
          </button>
        </div>
        <ol className="vs-setup-steps" aria-label="Setup steps">
          {SETUP_STEPS.map((s, i) => {
            const mark = stepMark(p.state, i);
            return (
              <li key={s.id} aria-current={mark === "current" ? "step" : undefined} data-mark={mark} data-testid={`setup-steps-${s.id}`}>
                {s.title}
                {mark === "skipped" && <span className="vs-setup-step-skipped"> (skipped)</span>}
              </li>
            );
          })}
        </ol>
        <div
          className="vs-setup-progress"
          role="progressbar"
          aria-label={isEnd ? "Setup finished" : `Step ${index + 1} of ${total}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
          data-testid="setup-progress"
        >
          <span style={{ width: `${pct}%` }} />
        </div>
        {/* vs-anim: the step panel is keyed by step, so each change re-mounts it and plays the slide-in. */}
        <div key={panelKey} className="vs-setup-panel" data-dir={dir} data-testid="setup-step-panel">
          {/* Each step's question takes focus when the step opens, so a screen reader announces it. */}
          <h3 ref={headingRef} tabIndex={-1} autoFocus data-testid="setup-step-title" className="vs-setup-step-title">
            {step ? `Step ${index + 1} of ${total}: ${step.question}` : end.heading}
          </h3>
          <div data-testid={`setup-step-${panelKey}`}>{p.children}</div>
        </div>
        {p.error && (
          <p role="alert" data-testid="setup-error" className="vs-setup-fail">
            {p.error}
          </p>
        )}
        <div className="vs-setup-foot">
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="setup-back" disabled={index === 0 || p.busy} onClick={p.onBack}>
            {isEnd ? end.backLabel : "Back"}
          </button>
          <span style={{ flex: 1 }} />
          {!isEnd && (
            <button type="button" className="vs-btn-ghost vs-btn" data-testid="setup-skip" disabled={p.busy} onClick={p.onSkip}>
              Skip for now
            </button>
          )}
          <button type="button" className="vs-btn" data-testid={isEnd ? "setup-start-chat" : "setup-next"} disabled={p.busy} onClick={p.onNext}>
            {isEnd ? end.primaryLabel : p.busy ? "Saving…" : "Next"}
          </button>
        </div>
      </div>
    </div>
  );
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The progress kept in this browser; a blocked or damaged store reads as a fresh start. */
function readProgress(): SavedProgress {
  try {
    return parseProgress(window.localStorage.getItem(SETUP_PROGRESS_KEY));
  } catch {
    return parseProgress(undefined);
  }
}

function writeProgress(p: SavedProgress | undefined): void {
  try {
    if (p) window.localStorage.setItem(SETUP_PROGRESS_KEY, serializeProgress(p));
    else window.localStorage.removeItem(SETUP_PROGRESS_KEY);
  } catch {
    /* blocked storage: the wizard just starts at step 1 next time */
  }
}

/** The overlay, mounted by App; renders nothing while closed. */
export function SetupWizard() {
  const open = useStore((s) => s.setupOpen);
  return open ? <SetupWizardInner /> : null;
}

function SetupWizardInner() {
  const config = useStore((s) => s.config);
  // Resume where the wizard was closed (step, what was saved or skipped, the AI chosen).
  const [resumed] = useState(readProgress);
  const [w, dispatch] = useReducer(wizardReducer, resumed, (p): WizardState => ({ index: p.index, saved: p.saved, skipped: p.skipped }));
  /** The answer saved on step 1 (Next was pressed on it). */
  const [chosen, setChosen] = useState<AiChoiceId | undefined>(resumed.chosen);
  /** The row selected on step 1; nothing is saved until Next. */
  const [pick, setPick] = useState<AiChoiceId | undefined>(() => resumed.chosen ?? choiceFromConfig(config));
  const [status, setStatus] = useState<SetupStatus | undefined>(() => useStore.getState().setupStatus);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  // Step 2: the agent tools' own install and sign-in state.
  const [clis, setClis] = useState<CliStatus[] | undefined>();
  const [checking, setChecking] = useState(false);
  /** A sign-in window is open: the tool is asked again every few seconds. */
  const [waiting, setWaiting] = useState(false);
  const [signInError, setSignInError] = useState<string | undefined>();
  /** The sign-in window is being opened (the login call is in flight). */
  const [opening, setOpening] = useState(false);
  /** The tool the Sign in button last opened a window for. */
  const signInCli = useRef<CliId | undefined>(undefined);
  // One flow for the wizard's life: it holds the one poll handle and refuses
  // a second press while the window is opening (lib/setup-wizard.ts).
  const [flow] = useState(() =>
    createSignInFlow({
      login: () => api.cliLogin(signInCli.current!),
      check: async () => {
        const list = await checkClis();
        setClis(list);
        return cliReadiness(list.find((c) => c.id === signInCli.current)) === "ready";
      },
      onOpening: setOpening,
      onWaiting: setWaiting,
      onError: setSignInError,
    }),
  );
  /** The AWS Bedrock card's last connection test passed (while this wizard is open). */
  const [bedrockPassed, setBedrockPassed] = useState(false);
  // The Bedrock status poll: one at a time; "Check again" starts it afresh.
  const [bedrockPoll] = useState(() => pollSlot());
  const [bedrockPollRun, setBedrockPollRun] = useState(0);
  // Step 5. Undefined until the settings have loaded: the level in force is
  // not known before that, so nothing is preselected.
  const [safety, setSafety] = useState<SafetyMode | undefined>(() => (config ? initialSafety(config.approvalDefault) : undefined));
  /** The user picked a level: a later settings read no longer moves the selection. */
  const safetyPicked = useRef(false);
  const inForce = config?.approvalDefault;
  useEffect(() => {
    if (!safetyPicked.current && inForce !== undefined) setSafety(initialSafety(inForce));
  }, [inForce]);
  const step = SETUP_STEPS[w.index]?.id;
  const target = signInTarget(chosen, config);

  useEffect(() => {
    writeProgress({ ...w, ...(chosen ? { chosen } : {}) });
  }, [w, chosen]);

  const readStatus = useCallback(async (): Promise<SetupStatus> => {
    const s = await api.getSetupStatus();
    setStatus(s);
    useStore.setState({ setupStatus: s });
    return s;
  }, []);

  // The status is re-read on every step, so each screen shows what is in force.
  useEffect(() => {
    let live = true;
    readStatus().catch((e: unknown) => live && setError(errText(e)));
    return () => {
      live = false;
    };
  }, [w.index, readStatus]);

  /** Stop a running sign-in poll; a login call still in flight starts none after this. */
  const endPoll = flow.cancel;

  /** Ask every tool for its install and sign-in state (a few short process runs). */
  const checkTools = useCallback(async (): Promise<CliStatus[] | undefined> => {
    setChecking(true);
    try {
      const list = await checkClis();
      setClis(list);
      return list;
    } catch {
      setSignInError(WIZARD_TEXT.checkFailed);
      return undefined;
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void checkTools();
    // Closing the wizard stops a running sign-in poll, and one about to start.
    return () => flow.cancel();
  }, [checkTools, flow]);

  // Leaving the Sign in step stops its poll and clears its red line.
  useEffect(() => {
    if (step === "sign-in") return;
    endPoll();
    setSignInError(undefined);
  }, [step, endPoll]);

  const providerTested = Boolean(status?.steps.provider.tested);
  // Signed in to AWS Bedrock: the card's test passed just now, or Bedrock is
  // the chat default and the server has its passing test on record.
  const bedrockDone = target.kind === "bedrock" && (bedrockPassed || (status?.steps.provider.type === "bedrock" && providerTested));
  // AWS Bedrock: the card has its own buttons, so the status is asked again
  // every few seconds while the step is open, until the test has passed. The
  // poll gives up after 3 minutes; "Check again" (bedrockPollRun) restarts
  // it, and the card's own onTested keeps ticking either way.
  useEffect(() => {
    if (step !== "sign-in" || target.kind !== "bedrock" || bedrockDone) return;
    bedrockPoll.start({
      check: async () => {
        const s = await readStatus();
        return s.steps.provider.type === "bedrock" && s.steps.provider.tested;
      },
      onDone: () => undefined,
      onGiveUp: () => undefined,
    });
    return bedrockPoll.stop;
  }, [step, target.kind, bedrockDone, readStatus, bedrockPoll, bedrockPollRun]);

  const cliRow = target.kind === "cli" ? clis?.find((c) => c.id === target.cli) : undefined;

  /** Open the tool's own sign-in window, then ask the tool every 3 seconds (3 minutes at most) until it reports a sign-in. */
  async function signIn(): Promise<void> {
    if (target.kind !== "cli") return;
    signInCli.current = target.cli;
    await flow.signIn();
  }

  /** "Check again": one fresh read, with any running poll stopped (the Bedrock status poll starts afresh). */
  async function checkAgain(): Promise<void> {
    endPoll();
    setSignInError(undefined);
    if (target.kind === "cli") return void (await checkTools());
    if (target.kind === "bedrock") setBedrockPollRun((n) => n + 1);
    await readStatus().catch(() => setSignInError(WIZARD_TEXT.checkFailed));
  }

  let phase: SignInPhase = "idle";
  if (signInError) phase = "failed";
  else if (target.kind === "cli") phase = waiting && cliReadiness(cliRow) !== "ready" ? "working" : checking && !waiting ? "working" : phaseOfCli(cliRow);
  else if (target.kind === "bedrock") phase = bedrockDone ? "done" : "idle";
  else if (target.kind === "key") phase = providerTested ? "done" : "idle";

  async function run(fn: () => Promise<void>): Promise<void> {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  /** Make the agent tool the chat default, the same way Settings > Make default does. */
  async function makeDefault(row: CliStatus | undefined): Promise<void> {
    const problem = cliPickProblem(row);
    if (problem || !row) throw new Error(problem ?? WIZARD_TEXT.checkFailed);
    const done = await makeCliDefault(row.id, {
      saveCli: (cid, body) => api.saveCli(cid, body),
      testProvider: (name) => api.testProvider(name),
      refreshConfig: () => useStore.getState().refreshConfig(),
      getConfig: () => useStore.getState().config,
      saveConfig: (body) => useStore.getState().saveConfig(body),
      refreshAgents: () => useStore.getState().refreshAgents(),
      getAgents: () => useStore.getState().agents,
      saveAgent: (spec) => useStore.getState().saveAgent(spec),
    });
    setClis((list) => list?.map((c) => (c.id === row.id ? done.cli : c)));
    // The Tools board and Settings rows show "Used for chat" at once.
    publishCliRow(done.cli, clis);
  }

  /** What Next saves on each step. Answers whether the step counts as done or as skipped. */
  async function saveStep(): Promise<"next" | "skip" | "pass"> {
    const s = useStore.getState();
    const cfg = s.config;
    if (!cfg || !step) throw new Error("The settings are not loaded yet. Wait a moment, then press Next.");
    let apps = 0;
    let ai: AiStepPlan | undefined;
    let signedIn: Exclude<SignInPlan["kind"], "blocked"> | undefined;
    if (step === "ai") {
      const c = aiChoice(pick);
      if (!c) throw new Error(WIZARD_TEXT.noPick);
      // A tool that is already signed in becomes the default now. Anything
      // else (a tool to sign in to, AWS Bedrock before its test, a tool that
      // is not installed) is only remembered and the chat default is left
      // alone: the Sign in step finishes the job once the check passes.
      const row = c.cli ? clis?.find((x) => x.id === c.cli) : undefined;
      ai = aiStepPlan(c, choiceFromConfig(cfg), row);
      if (ai === "make-default") await makeDefault(row);
      setChosen(c.id);
    } else if (step === "sign-in") {
      const isDefault = target.kind === "cli" ? choiceFromConfig(cfg) === target.choice.id : target.kind === "bedrock" && choiceFromConfig(cfg) === "bedrock";
      const plan = signInStepPlan({ target, tool: cliRow, isDefault, bedrockTested: bedrockDone, providerTested });
      if (plan.kind === "blocked") throw new Error(plan.line);
      if (plan.kind === "make-default") {
        // The check passed: only now does chat switch to the picked AI.
        // (AWS Bedrock keeps its saved region; its entry was made by the card's test.)
        if (target.kind === "cli") await makeDefault(cliRow);
        else await s.saveConfig(bedrockDefaultBody(cfg, bedrockProviderName(cfg)));
        // "Your AI" was only remembered on step 1; its effect has happened now.
        dispatch({ type: "done", id: "ai" });
      }
      signedIn = plan.kind;
    } else if (step === "apps") {
      apps = (await api.listMcpServers()).filter((x) => x.enabled).length;
    } else if (step === "safety") {
      if (!safety) throw new Error("The settings are not loaded yet. Wait a moment, then press Next.");
      if (cfg.approvalDefault !== safety) await s.saveConfig(safetySaveBody(cfg, safety));
      // The explicit record that a level was chosen (the Home bar and the Settings tick read it).
      const next = await api.markSafetyChosen();
      setStatus(next);
      useStore.setState({ setupStatus: next });
    }
    return advanceKind(step, { ai, signIn: signedIn, folders: useStore.getState().config?.brain?.roots.length ?? 0, apps });
  }

  /** The end screen's button: mark setup finished and open a new chat on the chat default. */
  async function finish(): Promise<void> {
    const done = await api.completeSetup();
    writeProgress(undefined);
    const s = useStore.getState();
    useStore.setState({ setupStatus: done });
    const cfg = s.config;
    if (cfg) {
      for (const p of s.panes) {
        if (!p.sessionId) s.patchPane(p.id, { provider: cfg.defaultProvider, model: cfg.defaultModel ?? undefined });
      }
      void s.loadModels(cfg.defaultProvider);
      // A pane that already shows a chat gets a NEW chat on the chat default;
      // the chat it showed keeps its own AI. Best effort: a failure here
      // still closes the wizard on the chat page.
      const active = s.panes.find((p) => p.id === s.activePaneId);
      if (active?.sessionId) {
        const before = active.sessionId;
        await s.newTab().catch(() => undefined);
        const now = useStore.getState().panes.find((p) => p.id === active.id);
        if (now?.sessionId && now.sessionId !== before) useStore.getState().patchPane(active.id, { provider: cfg.defaultProvider, model: cfg.defaultModel ?? undefined });
      }
    }
    s.closeSetup();
    s.setView("chat");
  }

  let body: ReactNode;
  if (step === "ai") {
    body = (
      <AiStepView
        pick={pick}
        onPick={(id) => {
          setError(undefined);
          setPick(id);
        }}
      />
    );
  } else if (step === "sign-in") {
    body = (
      <SignInStepView
        target={target}
        phase={phase}
        waiting={waiting}
        opening={opening}
        error={signInError}
        installUrl={target.kind === "cli" ? CLI_INSTALL[target.cli].docs : undefined}
        onSignIn={() => void signIn()}
        onCheck={() => void checkAgain()}
        bedrockCard={
          <BedrockSignInCard
            onTested={(ok) => {
              // The tick follows the card's own test, with or without the status poll.
              setBedrockPassed(ok);
              void readStatus().catch(() => undefined);
            }}
          />
        }
      />
    );
  } else if (step === "folders") {
    body = <SetupFoldersStep />;
  } else if (step === "apps") {
    body = <SetupAppsStep />;
  } else if (step === "safety") {
    body = (
      <SafetyStepView
        value={safety}
        onChange={(mode) => {
          safetyPicked.current = true;
          setSafety(mode);
        }}
      />
    );
  } else {
    body = <EndStepView line={status ? summaryLine(w.saved, chatAiLabel(config)) : undefined} leftLine={endScreen(w.saved, chatAiLabel(config)).leftLine} />;
  }

  return (
    <SetupWizardView
      state={w}
      busy={busy}
      error={error}
      onBack={() => {
        setError(undefined);
        dispatch({ type: "back" });
      }}
      onSkip={() => {
        setError(undefined);
        dispatch({ type: "skip" });
      }}
      onNext={() => void run(async () => (w.index >= SETUP_END ? finish() : dispatch({ type: await saveStep() })))}
      onClose={() => useStore.getState().closeSetup(true)}
      aiLabel={chatAiLabel(config)}
    >
      {body}
    </SetupWizardView>
  );
}
