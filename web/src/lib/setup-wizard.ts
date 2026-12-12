/**
 * web/src/lib/setup-wizard.ts — S7: the setup wizard's pure parts (no DOM,
 * tested in node): the five steps, the step navigation (Next / Back / Skip,
 * which steps were saved or skipped) and the progress kept between opens,
 * the five AI answers and what the Sign in step signs in to, the sign-in
 * poll, the dropped-folder rule, the safety default, the bodies the wizard
 * sends to the EXISTING routes, and every fixed line it shows.
 * SetupWizard.tsx and SetupSteps.tsx render them.
 *
 * 2026-12-05: step 1 is "Choose your AI". It lists the agent CLIs first
 * (Claude Code, Kiro CLI, Antigravity CLI, Codex CLI) with their sign-in
 * state and a Sign in button, and saving it makes the chosen tool the default
 * for chat. The separate "Agent CLIs" step that came after Folders is gone:
 * it asked the same question again and never changed the default provider.
 */
import type { AgentSpec, CliId, CliStatus } from "@shared/types";
import type { CliSaveBody, ProviderInput, PublicConfig, TestConnectionResult } from "../api/client";
import { CLI_AGENT_SPEC } from "./cli-agent";
import { DEMO_AI_NAME } from "./demo-ai";

/**
 * 2026-12-12: the wizard is five steps, one question each, every one
 * skippable: which AI, sign in, folders, apps, safety level. Then an end
 * screen (not a numbered step). `title` is the short name in the step list;
 * `question` is the screen's heading.
 */
export const SETUP_STEPS = [
  { id: "ai", title: "Your AI", question: "Which AI do you use?" },
  { id: "sign-in", title: "Sign in", question: "Sign in" },
  { id: "folders", title: "Folders", question: "Add your folders" },
  { id: "apps", title: "Apps", question: "Connect apps" },
  { id: "safety", title: "Safety", question: "Safety level" },
] as const;
export type SetupStepId = (typeof SETUP_STEPS)[number]["id"];

/** The index of the end screen, one past the last step. */
export const SETUP_END = SETUP_STEPS.length;

/** sessionStorage key: "Finish later" hides the wizard for this browser tab session only. */
export const SETUP_LATER_KEY = "vault-studio.setup.later";

export interface WizardState {
  /** 0 to 4 are the steps; SETUP_END is the end screen. */
  index: number;
  /** Steps the user moved past with Next (their changes were saved). */
  saved: SetupStepId[];
  /** Steps the user skipped. */
  skipped: SetupStepId[];
}

export type WizardAction =
  | { type: "next" }
  | { type: "skip" }
  /** Move on with the step neither done nor skipped: its answer is only remembered until a later step finishes it. */
  | { type: "pass" }
  /** A step's effect happened while another step was open (the Sign in step finishing "Your AI"). */
  | { type: "done"; id: SetupStepId }
  | { type: "back" }
  | { type: "goto"; index: number }
  | { type: "reset" };

export const initialWizard: WizardState = { index: 0, saved: [], skipped: [] };

const without = (list: SetupStepId[], id: SetupStepId): SetupStepId[] => list.filter((x) => x !== id);

/** Move through the steps. Next and Skip do nothing on the end screen; Back on the first step does nothing. */
export function wizardReducer(s: WizardState, a: WizardAction): WizardState {
  const id = SETUP_STEPS[s.index]?.id;
  switch (a.type) {
    case "next":
      if (!id) return s;
      return { index: s.index + 1, saved: [...without(s.saved, id), id], skipped: without(s.skipped, id) };
    case "skip":
      if (!id) return s;
      return { index: s.index + 1, saved: without(s.saved, id), skipped: [...without(s.skipped, id), id] };
    case "pass":
      if (!id) return s;
      return { index: s.index + 1, saved: without(s.saved, id), skipped: without(s.skipped, id) };
    case "done":
      return { ...s, saved: [...without(s.saved, a.id), a.id], skipped: without(s.skipped, a.id) };
    case "back":
      return { ...s, index: Math.max(0, s.index - 1) };
    case "goto":
      return { ...s, index: Math.max(0, Math.min(SETUP_END, Math.trunc(a.index))) };
    case "reset":
      return initialWizard;
  }
}

/** Percent of the bar to fill on step `index` (step 1 shows 20%, step 5 and the end screen 100%). */
export function progressPct(index: number): number {
  return Math.round((Math.min(index + 1, SETUP_STEPS.length) / SETUP_STEPS.length) * 100);
}

/** Where a step stands in the step list. */
export type StepMark = "current" | "saved" | "skipped" | "todo";

export function stepMark(s: WizardState, i: number): StepMark {
  const id = SETUP_STEPS[i]!.id;
  if (i === s.index) return "current";
  if (s.saved.includes(id)) return "saved";
  return s.skipped.includes(id) ? "skipped" : "todo";
}

/* ----------------------------- saved progress ------------------------------ */

/** localStorage key: where the wizard was, so closing and reopening resumes. Cleared when setup is finished. */
export const SETUP_PROGRESS_KEY = "vault-studio.setup.progress";

/** What is kept between opens: the place, and the AI chosen on step 1. */
export interface SavedProgress extends WizardState {
  chosen?: AiChoiceId;
}

const STEP_IDS: readonly string[] = SETUP_STEPS.map((s) => s.id);
const stepList = (v: unknown): SetupStepId[] =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is SetupStepId => typeof x === "string" && STEP_IDS.includes(x)))] : [];

/** Read stored progress. Anything missing, damaged or out of range reads as a fresh start. */
export function parseProgress(raw: string | null | undefined): SavedProgress {
  if (!raw) return initialWizard;
  try {
    const v = JSON.parse(raw) as { index?: unknown; saved?: unknown; skipped?: unknown; chosen?: unknown };
    if (typeof v !== "object" || v === null || typeof v.index !== "number" || !Number.isInteger(v.index) || v.index < 0 || v.index > SETUP_END) return initialWizard;
    const saved = stepList(v.saved);
    const chosen = AI_CHOICES.find((c) => c.id === v.chosen)?.id;
    return { index: v.index, saved, skipped: stepList(v.skipped).filter((id) => !saved.includes(id)), ...(chosen ? { chosen } : {}) };
  } catch {
    return initialWizard;
  }
}

export function serializeProgress(p: SavedProgress): string {
  return JSON.stringify({ index: p.index, saved: p.saved, skipped: p.skipped, ...(p.chosen ? { chosen: p.chosen } : {}) });
}

/** Stored progress moved back to step 1 (choose your AI); what was saved or skipped is kept. */
export function progressAtStepOne(raw: string | null | undefined): string {
  return serializeProgress({ ...parseProgress(raw), index: 0 });
}

/** Where "Set up your AI" goes when no AI exists: the wizard until setup was finished, then Settings > Your AI. */
export function setUpAiTarget(setupComplete: boolean | undefined): "wizard" | "settings" {
  return setupComplete ? "settings" : "wizard";
}

/* ------------------------------ step 1: your AI ------------------------------- */

/** The agent CLIs in the order step 1 shows them. */
export const AI_TOOL_ORDER: readonly CliId[] = ["claude", "kiro", "antigravity", "codex"];

/** The five answers to "Which AI do you use?". */
export type AiChoiceId = "claude" | "codex" | "gemini" | "kiro" | "bedrock";

export interface AiChoice {
  id: AiChoiceId;
  label: string;
  /** One help line, 12 words at most. */
  help: string;
  /** The agent tool this answer signs in to; absent for AWS Bedrock. */
  cli?: CliId;
}

/** In the owner's order. Gemini signs in through Google's Antigravity tool, which replaced the Gemini CLI. */
export const AI_CHOICES: readonly AiChoice[] = [
  { id: "claude", label: "Claude", help: "Uses your Claude plan or your work sign-in.", cli: "claude" },
  { id: "codex", label: "ChatGPT (Codex)", help: "Uses your ChatGPT account.", cli: "codex" },
  { id: "gemini", label: "Gemini", help: "Uses your Google account, through Google's Antigravity tool.", cli: "antigravity" },
  { id: "kiro", label: "Kiro", help: "Uses your Builder ID or your work sign-in.", cli: "kiro" },
  { id: "bedrock", label: "AWS Bedrock", help: "Claude, Nova and Llama on your own AWS account." },
];

export const aiChoice = (id: AiChoiceId | undefined): AiChoice | undefined => AI_CHOICES.find((c) => c.id === id);

/** The answer the current chat default stands for; undefined when it is none of the five. */
export function choiceFromConfig(config: PublicConfig | undefined): AiChoiceId | undefined {
  const p = config?.providers[config.defaultProvider];
  if (p?.type === "bedrock") return "bedrock";
  if (p?.type === "cli") return AI_CHOICES.find((c) => c.cli === p.cli)?.id;
  return undefined;
}

/**
 * What the Sign in step signs in to: the answer saved on step 1, else what
 * the chat default already is. `demo` is the built-in demo AI (no sign-in),
 * `key` a provider that uses a pasted key (set in Settings), `none` nothing yet.
 */
export type SignInTarget =
  | { kind: "cli"; choice: AiChoice; cli: CliId }
  | { kind: "bedrock" }
  | { kind: "demo" }
  | { kind: "key"; name: string }
  | { kind: "none" };

export function signInTarget(chosen: AiChoiceId | undefined, config: PublicConfig | undefined): SignInTarget {
  const c = aiChoice(chosen ?? choiceFromConfig(config));
  if (c) return c.cli ? { kind: "cli", choice: c, cli: c.cli } : { kind: "bedrock" };
  const p = config?.providers[config.defaultProvider];
  if (p?.type === "mock") return { kind: "demo" };
  return p && config ? { kind: "key", name: config.defaultProvider } : { kind: "none" };
}

/** The name the end screen and the summary use for the chat default. */
export function chatAiLabel(config: PublicConfig | undefined): string | undefined {
  const c = aiChoice(choiceFromConfig(config));
  if (c) return c.label;
  const p = config?.providers[config.defaultProvider];
  if (!p || !config) return undefined;
  return p.type === "mock" ? DEMO_AI_NAME : config.defaultProvider;
}

/**
 * Where a tool stands, from its OWN install and login check:
 *   ready      installed, and the tool reports a sign-in
 *   unchecked  installed, but it has no login check Studio can run
 *   sign-in    installed, not signed in
 *   missing    not installed (or not checked yet)
 */
export type CliReadiness = "ready" | "unchecked" | "sign-in" | "missing";

export function cliReadiness(c: Pick<CliStatus, "installed" | "auth"> | undefined): CliReadiness {
  if (!c?.installed) return "missing";
  if (c.auth === "ok") return "ready";
  return c.auth === "login-needed" ? "sign-in" : "unchecked";
}

/** The tools in card order (a tool the server lists that the order does not is kept, at the end). */
export function orderedClis(clis: readonly CliStatus[]): CliStatus[] {
  const rank = (id: CliId): number => {
    const i = AI_TOOL_ORDER.indexOf(id);
    return i === -1 ? AI_TOOL_ORDER.length : i;
  };
  return [...clis].sort((a, b) => rank(a.id) - rank(b.id));
}

/** Why Next cannot use this tool yet, in words that say what to press; undefined when it can. */
export function cliPickProblem(c: Pick<CliStatus, "installed" | "auth" | "label"> | undefined): string | undefined {
  if (!c) return "The tools are still being checked. Press Check again.";
  const state = cliReadiness(c);
  // One fix per line, 12 words at most after the tool's name.
  if (state === "missing") return `${c.label} is not installed. Install it, then press Check again.`;
  if (state === "sign-in") return `${c.label} is not signed in. Press Sign in, then Check again.`;
  return undefined;
}

/**
 * What Next does with the answer on step 1, and whether the step counts:
 *   keep          chat already uses this AI: done, nothing to save
 *   make-default  an agent tool that is signed in: it becomes the chat default now (done)
 *   remember      not usable yet (a tool to sign in to, AWS Bedrock before
 *                 its test): only remembered. The chat default is NOT
 *                 changed; the Sign in step changes it once the check passes
 *   missing       a tool that is not installed: remembered, the step is skipped
 */
export type AiStepPlan = "keep" | "make-default" | "remember" | "missing";

export function aiStepPlan(choice: AiChoice, current: AiChoiceId | undefined, tool: Pick<CliStatus, "installed" | "auth"> | undefined): AiStepPlan {
  if (current === choice.id) return "keep";
  // AWS Bedrock follows the tools' rule: never the default before its test passed.
  if (!choice.cli || !tool) return "remember";
  const r = cliReadiness(tool);
  return r === "ready" ? "make-default" : r === "missing" ? "missing" : "remember";
}

/** What Next finds on the Sign in step. */
export interface SignInFacts {
  target: SignInTarget;
  /** The agent tool's own check; undefined while the tools are still being checked. */
  tool?: Pick<CliStatus, "installed" | "auth" | "label"> | undefined;
  /** Chat already uses the AI this step signs in to. */
  isDefault: boolean;
  /** AWS Bedrock passed its connection test. */
  bedrockTested: boolean;
  /** The chat default (a provider with a key) passed its test. */
  providerTested: boolean;
}

/**
 * What Next does on the Sign in step:
 *   done          signed in, and chat uses it
 *   make-default  signed in (or a tool Studio cannot check): make it the chat default, then done
 *   skip          nothing to sign in to, or a tool that is not installed
 *   blocked       not signed in yet: one red line with one fix, the step stays open
 */
export type SignInPlan = { kind: "done" } | { kind: "make-default" } | { kind: "skip" } | { kind: "blocked"; line: string };

export function signInStepPlan(f: SignInFacts): SignInPlan {
  const t = f.target;
  if (t.kind === "none" || t.kind === "demo") return { kind: "skip" };
  if (t.kind === "key") return f.providerTested ? { kind: "done" } : { kind: "skip" };
  if (t.kind === "bedrock") {
    if (!f.bedrockTested) return { kind: "blocked", line: WIZARD_TEXT.bedrockNotTested };
    return f.isDefault ? { kind: "done" } : { kind: "make-default" };
  }
  const problem = cliPickProblem(f.tool);
  // Not installed is not an error: Next moves on and the step counts as skipped.
  if (f.tool && cliReadiness(f.tool) === "missing") return { kind: "skip" };
  // Not signed in blocks Next even when the tool is already the chat default.
  if (problem) return { kind: "blocked", line: problem };
  return f.isDefault ? { kind: "done" } : { kind: "make-default" };
}

/**
 * The POST /api/config body that makes the agent CLI's chat provider `name`
 * the default, on its own default model. The entry itself is sent back as it
 * is (the "Use for chat" switch created it), so nothing else changes.
 */
export function cliDefaultBody(config: PublicConfig, name: string, id: CliId) {
  const existing = providersFromConfig(config)[name];
  return providerSaveBody(config, name, existing ?? { type: "cli", cli: id }, "default");
}

/** The requests makeCliDefault sends, so the wizard, Settings and the tests share one sequence. */
export interface CliDefaultDeps {
  saveCli: (id: CliId, body: CliSaveBody) => Promise<CliStatus>;
  testProvider: (name: string) => Promise<TestConnectionResult>;
  refreshConfig: () => Promise<void>;
  getConfig: () => PublicConfig | undefined;
  saveConfig: (body: ReturnType<typeof cliDefaultBody>) => Promise<void>;
  refreshAgents: () => Promise<void>;
  getAgents: () => readonly AgentSpec[];
  saveAgent: (spec: AgentSpec) => Promise<void>;
}

export interface CliDefaultResult {
  /** The provider name chat now uses. */
  provider: string;
  /** The server's one-line check result ("... is installed and signed in."). */
  detail?: string;
  /** The unrestricted "cli" agent was missing and was created. */
  madeAgent: boolean;
  /** The tool's status after the save (chat is on). */
  cli: CliStatus;
}

/**
 * Make an agent CLI the tool chat uses from now on. In order:
 *   1. turn "Use for chat" on (adds the tool's provider when it is not there);
 *   2. run the provider check (installed and signed in), which also records
 *      the provider as tested for the Done screen. A failed check stops here,
 *      so a tool that is not installed, or that reports it needs a sign-in,
 *      never becomes the default. (A tool whose sign-in state cannot be read
 *      passes with that limit stated: the check is not proof of a reply.);
 *   3. make sure the unrestricted "cli" agent exists: an agent CLI runs its
 *      own tools, and Studio refuses to run one under a tool-limited agent;
 *   4. save it as the default provider, on the tool's own default model.
 * The default is saved LAST: if the agent cannot be made, chat keeps the
 * default it had, instead of pointing at a tool no agent can run.
 */
export async function makeCliDefault(id: CliId, deps: CliDefaultDeps): Promise<CliDefaultResult> {
  const cli = await deps.saveCli(id, { chatEnabled: true });
  const name = cli.chatProvider ?? id;
  const test = await deps.testProvider(name);
  if (!test.ok) throw new Error(test.error ?? `${cli.label} did not pass its check.`);
  await deps.refreshConfig();
  const config = deps.getConfig();
  if (!config?.providers[name]) throw new Error(`The settings do not list "${name}" yet. Press Check again and retry.`);
  await deps.refreshAgents();
  const existing = deps.getAgents().find((a) => a.name === CLI_AGENT_SPEC.name);
  // An agent named "cli" the user has limited cannot run an agent CLI, and it
  // is theirs: it is not overwritten. Say so instead of saving a default that
  // could not answer.
  if (existing && (existing.tools !== undefined || (existing.mcpServers !== undefined && !existing.mcpServers.includes("*")))) {
    throw new Error(`Your agent named "${CLI_AGENT_SPEC.name}" limits its tools, and ${cli.label} needs one that does not. Remove that limit (or rename the agent) under Agents, then try again.`);
  }
  const madeAgent = !existing;
  if (madeAgent) await deps.saveAgent(CLI_AGENT_SPEC);
  await deps.saveConfig(cliDefaultBody(config, name, id));
  return { provider: name, ...(test.detail ? { detail: test.detail } : {}), madeAgent, cli };
}

/* ----------------------------- config save bodies ----------------------------- */

/** Every provider in config as POST /api/config takes it (non-secret fields; omitted keys stay stored). */
export function providersFromConfig(config: PublicConfig): Record<string, ProviderInput> {
  const out: Record<string, ProviderInput> = {};
  for (const [name, p] of Object.entries(config.providers)) {
    out[name] = {
      type: p.type,
      ...(p.region ? { region: p.region } : {}),
      ...(p.profile ? { profile: p.profile } : {}),
      ...(p.roleArn ? { roleArn: p.roleArn } : {}),
      ...(p.endpoint ? { endpoint: p.endpoint } : {}),
      ...(p.baseURL ? { baseURL: p.baseURL } : {}),
      ...(p.cli ? { cli: p.cli } : {}),
      // A second account's own program and sign-in folder: left out, a save would wipe them.
      ...(p.binaryPath ? { binaryPath: p.binaryPath } : {}),
      ...(p.configDir ? { configDir: p.configDir } : {}),
    };
  }
  return out;
}

/**
 * The POST /api/config body that makes `name` (entry `input`) the default.
 * It carries what the Settings provider form carries (providers, default,
 * model, approval, prices) plus the listener fields and YOLO durations: that
 * route resets an omitted bindHost / port / allowRemote / yolo to the schema
 * default, so they are sent back as they are and the save changes nothing
 * else. `model` unset keeps the current default model only when the default
 * provider is unchanged.
 */
export function providerSaveBody(config: PublicConfig, name: string, input: ProviderInput, model?: string) {
  const sameDefault = config.defaultProvider === name;
  const defaultModel = model ?? (sameDefault ? (config.defaultModel ?? undefined) : undefined);
  return {
    providers: { ...providersFromConfig(config), [name]: input },
    defaultProvider: name,
    ...(defaultModel ? { defaultModel } : {}),
    approvalDefault: config.approvalDefault,
    modelPrices: config.modelPrices ?? {},
    ...(config.bindHost !== undefined ? { bindHost: config.bindHost } : {}),
    ...(config.port !== undefined ? { port: config.port } : {}),
    ...(config.allowRemote !== undefined ? { allowRemote: config.allowRemote } : {}),
    ...(config.yolo !== undefined ? { yolo: config.yolo } : {}),
  };
}

/* ------------------------------ step 2: sign in ------------------------------- */

/** After the Sign in button: ask again every 3 seconds, for 3 minutes at most. */
export const SIGN_IN_POLL_MS = 3000;
export const SIGN_IN_POLL_MAX_MS = 3 * 60 * 1000;

export interface PollOptions {
  /** One check; true = signed in (the poll stops). A check that throws counts as "not yet". */
  check: () => Promise<boolean>;
  onDone: () => void;
  /** The time ran out with no sign-in. */
  onGiveUp: () => void;
  everyMs?: number;
  maxMs?: number;
  /** Timers, replaceable in tests. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * Check every `everyMs` until `check` answers true (onDone) or `maxMs` has
 * passed (onGiveUp). One check runs at a time. Returns stop(), after which
 * neither callback fires.
 */
export function startSignInPoll(o: PollOptions): () => void {
  const every = o.everyMs ?? SIGN_IN_POLL_MS;
  const tries = Math.max(1, Math.floor((o.maxMs ?? SIGN_IN_POLL_MAX_MS) / every));
  const setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = o.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let stopped = false;
  let handle: unknown;
  let done = 0;
  const tick = (): void => {
    handle = setTimer(() => {
      if (stopped) return;
      done += 1;
      void o.check().catch(() => false).then((ok) => {
        if (stopped) return;
        if (ok) return o.onDone();
        if (done >= tries) return o.onGiveUp();
        tick();
      });
    }, every);
  };
  tick();
  return () => {
    stopped = true;
    clearTimer(handle);
  };
}

/** Starts a poll and returns its stop(); startSignInPoll in the app, a fake in tests. */
export type PollStarter = (o: PollOptions) => () => void;

/**
 * One poll at a time. start() stops the poll before it, so a handle is
 * never lost and a restart ("Check again") cannot leave two running.
 */
export function pollSlot(startPoll: PollStarter = startSignInPoll): { start: (o: PollOptions) => void; stop: () => void } {
  let stop: (() => void) | undefined;
  const end = (): void => {
    stop?.();
    stop = undefined;
  };
  return {
    start: (o) => {
      end();
      stop = startPoll(o);
    },
    stop: end,
  };
}

export interface SignInFlowDeps {
  /** Open the tool's own sign-in window (POST /api/cli/:id/login). */
  login: () => Promise<unknown>;
  /** One check; true = the tool reports a sign-in. */
  check: () => Promise<boolean>;
  /** The login call is in flight: the Sign in button is disabled. */
  onOpening: (opening: boolean) => void;
  /** A sign-in window is open and the tool is being asked every few seconds. */
  onWaiting: (waiting: boolean) => void;
  /** The one red line, or undefined to clear it. */
  onError: (line: string | undefined) => void;
  startPoll?: PollStarter;
}

/**
 * The Sign in button's flow: open the window, then poll until the tool
 * reports a sign-in. A second press while the window is still opening does
 * nothing, so two polls never run. cancel() (the wizard closed, the step
 * changed, Check again) stops the poll, and also holds when it lands while
 * the login call is still in flight: no poll starts after it.
 */
export function createSignInFlow(deps: SignInFlowDeps): { signIn: () => Promise<void>; cancel: () => void } {
  const slot = pollSlot(deps.startPoll);
  let opening = false;
  // Bumped by cancel(): a login call that returns under an older number was cancelled.
  let run = 0;
  const cancel = (): void => {
    run += 1;
    slot.stop();
    deps.onWaiting(false);
  };
  const signIn = async (): Promise<void> => {
    if (opening) return;
    cancel();
    const mine = run;
    opening = true;
    deps.onOpening(true);
    deps.onError(undefined);
    try {
      await deps.login();
    } catch (e) {
      if (mine === run) deps.onError(signInOpenFailedLine(e));
      return;
    } finally {
      opening = false;
      deps.onOpening(false);
    }
    if (mine !== run) return;
    deps.onWaiting(true);
    slot.start({
      check: deps.check,
      onDone: cancel,
      onGiveUp: () => {
        cancel();
        deps.onError(WIZARD_TEXT.signInTimeout);
      },
    });
  };
  return { signIn, cancel };
}

/**
 * What the Sign in step shows:
 *   idle       nothing pressed yet
 *   working    a window is open or a check is running
 *   done       signed in (the green tick)
 *   failed     one red line with one fix
 *   missing    the tool is not installed (grey, with an Install link; never red)
 *   unchecked  installed, but it has no sign-in check Studio can run
 */
export type SignInPhase = "idle" | "working" | "done" | "failed" | "missing" | "unchecked";

/** The phase a tool's own check gives, before any button was pressed. */
export function phaseOfCli(c: Pick<CliStatus, "installed" | "auth"> | undefined): SignInPhase {
  if (!c) return "working";
  const r = cliReadiness(c);
  return r === "ready" ? "done" : r === "missing" ? "missing" : r === "unchecked" ? "unchecked" : "idle";
}

/* ------------------------------ step 3: folders ------------------------------- */

/** What a drop hands over, as much of DataTransfer as the rule reads. */
export interface DroppedData {
  getData: (type: string) => string;
  /** A desktop shell adds a `path` to each dropped file; a plain browser does not. */
  files?: ArrayLike<object> | null;
}

const isAbsPath = (p: string): boolean => p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p);

/**
 * The folder path a drop carries, when the browser exposes one: a desktop
 * shell adds `path` to the dropped file, and some file managers send a
 * file:// address as text. A plain web browser gives neither (it hides
 * paths), so the answer is undefined and the page says to press Add a folder.
 */
export function droppedFolderPath(dt: DroppedData | null | undefined): string | undefined {
  if (!dt) return undefined;
  const own = (dt.files?.[0] as { path?: unknown } | undefined)?.path;
  if (typeof own === "string" && isAbsPath(own)) return own;
  for (const type of ["text/uri-list", "text/plain"]) {
    let text = "";
    try {
      text = dt.getData(type);
    } catch {
      /* a type the browser refuses to read: try the next */
    }
    const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith("#"));
    if (!line) continue;
    if (line.startsWith("file://")) {
      try {
        const p = decodeURIComponent(new URL(line).pathname);
        // file:///C:/Notes arrives as "/C:/Notes".
        const win = /^\/[A-Za-z]:\//.test(p) ? p.slice(1) : p;
        if (isAbsPath(win)) return win;
      } catch {
        /* not an address after all */
      }
    } else if (isAbsPath(line)) return line;
  }
  return undefined;
}

/* ------------------------------ step 5: safety -------------------------------- */

export type SafetyMode = "ask" | "trust-reads" | "trust";

/**
 * The choice step 5 opens on: the level IN FORCE, so Next never loosens it
 * unpicked. YOLO (set under Advanced) is not one of the three, and opens on
 * "Don't ask", the nearest level that is not looser. With no value it opens
 * on "Ask me": the server's own default is `ask` (ConfigSchema), and "Ask
 * before changes" would be looser than that.
 */
export function initialSafety(current: string | undefined): SafetyMode {
  if (current === "ask" || current === "trust-reads" || current === "trust") return current;
  return current === "yolo" ? "trust" : "ask";
}

/** The POST /api/config body that sets the safety level and changes nothing else. */
export function safetySaveBody(config: PublicConfig, mode: SafetyMode) {
  const name = config.defaultProvider;
  const input = providersFromConfig(config)[name];
  const body = providerSaveBody(config, name, input ?? { type: "mock" });
  // An unconfigured default stays unconfigured: only real entries are sent back.
  if (!input) body.providers = providersFromConfig(config);
  return { ...body, approvalDefault: mode };
}

/* ------------------------------- Next or skip --------------------------------- */

/** What Next finds when it is pressed on a step, after its save ran. */
export interface AdvanceFacts {
  /** Step 1: what was done with the answer. */
  ai?: AiStepPlan;
  /** Step 2: what was done about the sign-in (never "blocked": that stops Next). */
  signIn?: Exclude<SignInPlan["kind"], "blocked">;
  /** Vault Brain folders set. */
  folders: number;
  /** Apps switched on. */
  apps: number;
}

/**
 * How Next leaves a step. A step counts as done ("next") only when its
 * effect really happened: chat uses the picked AI, the sign-in shows its
 * tick, a folder is set, an app is on, the safety level is saved. So the end
 * screen and the step list never call a step done that changed nothing:
 *   skip  nothing was done (a tool that is not installed, which is not an
 *         error and shows no red line; no AI to sign in to; no folder; no app)
 *   pass  the AI answer is only remembered: the Sign in step finishes it
 */
export function advanceKind(step: SetupStepId, facts: AdvanceFacts): "next" | "skip" | "pass" {
  if (step === "ai") return facts.ai === "keep" || facts.ai === "make-default" ? "next" : facts.ai === "missing" ? "skip" : "pass";
  if (step === "sign-in") return facts.signIn === "done" || facts.signIn === "make-default" ? "next" : "skip";
  if (step === "folders" && facts.folders === 0) return "skip";
  if (step === "apps" && facts.apps === 0) return "skip";
  return "next";
}

/** The red line when the tool's sign-in window could not be opened: the reason, then the fix. */
export function signInOpenFailedLine(e: unknown): string {
  const reason = (e instanceof Error ? e.message : String(e)).split("\n")[0]!.trim().replace(/[.\s]+$/, "");
  return reason ? `The sign-in window did not open: ${reason.slice(0, 160)}. Press Sign in again.` : WIZARD_TEXT.signInOpenFailed;
}

/* -------------------------------- end screen ---------------------------------- */

/** The one line on the end screen: how many steps were done, and which AI chat now uses. */
export function summaryLine(saved: readonly SetupStepId[], aiLabel: string | undefined): string {
  const count = `${saved.length} of ${SETUP_STEPS.length} steps done.`;
  return aiLabel ? `${count} ${aiLabel} is your chat AI.` : `${count} No chat AI is set yet.`;
}

/** What the end screen says and offers; it follows how many steps were really done. */
export interface EndScreen {
  heading: string;
  /** The steps not done, by their short names, in step order (empty at 5 of 5). */
  left: string[];
  /** One line naming what is left; undefined when nothing is, or when nothing was done (the heading says it). */
  leftLine: string | undefined;
  backLabel: string;
  primaryLabel: string;
}

/**
 * The end screen for the steps that were saved. Nothing done: it says so and
 * offers the demo AI (when that is what chat is on). Some done: "Setup saved"
 * and what is left. All five: "You are set up".
 */
export function endScreen(saved: readonly SetupStepId[], aiLabel: string | undefined): EndScreen {
  const done = new Set(saved);
  const left = SETUP_STEPS.filter((s) => !done.has(s.id)).map((s) => s.title);
  if (left.length === 0) return { heading: "You are set up", left, leftLine: undefined, backLabel: "Back", primaryLabel: "Start a chat" };
  if (left.length === SETUP_STEPS.length) {
    return { heading: "Nothing is set up yet", left, leftLine: undefined, backLabel: "Go back", primaryLabel: aiLabel === DEMO_AI_NAME ? "Try the Demo AI" : "Start a chat" };
  }
  return { heading: "Setup saved", left, leftLine: `Left to do: ${left.join(", ")}.`, backLabel: "Back", primaryLabel: "Start a chat" };
}

/* ---------------------------------- copy -------------------------------------- */

export const HELP_MAX_WORDS = 12;

/** Every help line the wizard shows under a control or a question (12 words at most each; tested). */
export const WIZARD_HELP = {
  ai: "Pick the one you already pay for or use at work.",
  signIn: "The tool opens its own window. Studio never sees your password.",
  signInDemo: "Demo AI needs no sign-in. Press Next.",
  signInKey: "This AI uses a key. Change it in Settings.",
  signInNone: "Go back and pick an AI first, or skip this step.",
  signInUnchecked: "Studio cannot check this tool. Sign in, then press Next.",
  signInWaiting: "Finish in the window that opened. Studio checks every few seconds.",
  folders: "Notes folders become Vault Brain, the notes your AI can read.",
  drop: "Drag a folder here, or press Add a folder.",
  dropUnsupported: "Drag is not supported here. Press Add a folder.",
  apps: "Apps give your AI extra tools. Google starts read-only.",
  moreApps: "Outlook, Slack and other apps.",
  safety: "How often Studio asks before your AI acts.",
  safetyLoading: "Reading your safety level…",
  end: "Change anything later in Settings.",
} as const;

/** The other fixed lines: status words, and failures that end with one fix. */
export const WIZARD_TEXT = {
  noPick: "Pick an AI, or press Skip for now.",
  signedIn: "Signed in",
  notInstalled: "Not installed",
  checking: "Checking…",
  signInTimeout: "Not signed in yet. Finish in the sign-in window, then press Check again.",
  signInOpenFailed: "The sign-in window did not open. Press Sign in again.",
  checkFailed: "Could not check the tool. Press Check again.",
  bedrockNotTested: "Not signed in yet. Press Test connection, or press Skip for now.",
} as const;
