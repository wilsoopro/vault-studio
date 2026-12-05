/**
 * web/src/lib/setup-wizard.ts — S7: the setup wizard's pure parts (no DOM,
 * tested in node): the four steps, the step navigation (Next / Back / Skip,
 * which steps were saved or skipped), the AI choices (an agent CLI you sign
 * in to, or an API provider) and the bodies the wizard sends to the EXISTING
 * routes, the root-list rule and the Done summary. SetupWizard.tsx renders them.
 *
 * 2026-12-05: step 1 is "Choose your AI". It lists the agent CLIs first
 * (Claude Code, Kiro CLI, Antigravity CLI, Codex CLI) with their sign-in
 * state and a Sign in button, and saving it makes the chosen tool the default
 * for chat. The separate "Agent CLIs" step that came after Folders is gone:
 * it asked the same question again and never changed the default provider.
 */
import type { AgentSpec, CliId, CliStatus, SetupStatus } from "@shared/types";
import type { CliSaveBody, ProviderInput, PublicConfig, TestConnectionResult } from "../api/client";
import { CLI_AGENT_SPEC } from "./cli-agent";

export const SETUP_STEPS = [
  { id: "provider", title: "Choose your AI" },
  { id: "cost", title: "Cost" },
  { id: "folders", title: "Folders" },
  { id: "done", title: "Done" },
] as const;
export type SetupStepId = (typeof SETUP_STEPS)[number]["id"];

/** sessionStorage key: "Finish later" hides the wizard for this browser tab session only. */
export const SETUP_LATER_KEY = "vault-studio.setup.later";

export interface WizardState {
  index: number;
  /** Steps the user moved past with Next (their changes were saved). */
  saved: SetupStepId[];
  /** Steps the user skipped. */
  skipped: SetupStepId[];
}

export type WizardAction = { type: "next" } | { type: "skip" } | { type: "back" } | { type: "goto"; index: number };

export const initialWizard: WizardState = { index: 0, saved: [], skipped: [] };

const last = SETUP_STEPS.length - 1;
const without = (list: SetupStepId[], id: SetupStepId): SetupStepId[] => list.filter((x) => x !== id);

/** Move through the steps. Next/Skip on the last step stays there; Back on the first does nothing. */
export function wizardReducer(s: WizardState, a: WizardAction): WizardState {
  const id = SETUP_STEPS[s.index]!.id;
  switch (a.type) {
    case "next":
      return { index: Math.min(s.index + 1, last), saved: [...without(s.saved, id), id], skipped: without(s.skipped, id) };
    case "skip":
      if (s.index === last) return s;
      return { index: s.index + 1, saved: without(s.saved, id), skipped: [...without(s.skipped, id), id] };
    case "back":
      return { ...s, index: Math.max(0, s.index - 1) };
    case "goto":
      return { ...s, index: Math.max(0, Math.min(last, Math.trunc(a.index))) };
  }
}

/** Percent of the bar to fill on step `index` (step 1 shows 25%, Done 100%). */
export function progressPct(index: number): number {
  return Math.round(((index + 1) / SETUP_STEPS.length) * 100);
}

/* ------------------------------ step 1: your AI ------------------------------- */

/** The agent CLIs in the order step 1 shows them. */
export const AI_TOOL_ORDER: readonly CliId[] = ["claude", "kiro", "antigravity", "codex"];

/** One plain line per tool: what it is and which sign-in it uses. */
export const AI_TOOL_NOTE: Readonly<Record<CliId, string>> = Object.freeze({
  claude: "Anthropic's coding assistant. Uses your Claude subscription or your organisation's sign-in.",
  kiro: "The Kiro command-line assistant. Uses your Builder ID or your organisation's sign-in.",
  antigravity: "Google's assistant (it replaced the Gemini CLI). Uses your Google account.",
  codex: "OpenAI's coding assistant. Uses your ChatGPT account.",
});

/** What step 1 has selected: an agent CLI, or one of the API providers. */
export type AiPick = { kind: "cli"; id: CliId } | { kind: "api"; choice: ProviderChoice };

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

/**
 * What step 1 starts on. An agent CLI that is already the default stays
 * selected; so does an API provider whose connection test passed. Otherwise
 * the first tool that is signed in, then one that is installed, and only then
 * an API provider. Nothing is saved by this: it is only the starting selection.
 */
export function initialPick(config: PublicConfig | undefined, clis: readonly CliStatus[] | undefined, providerTested = false): AiPick {
  const current = config?.providers[config.defaultProvider];
  const list = orderedClis(clis ?? []);
  if (current?.type === "cli") {
    const mine = list.find((c) => c.id === current.cli);
    if (mine) return { kind: "cli", id: mine.id };
  }
  if (providerTested && current && current.type !== "cli" && current.type !== "mock") return { kind: "api", choice: choiceOf(config) };
  for (const want of ["ready", "unchecked", "sign-in"] as const) {
    const hit = list.find((c) => cliReadiness(c) === want);
    if (hit) return { kind: "cli", id: hit.id };
  }
  return { kind: "api", choice: choiceOf(config) };
}

/** Why "Save and continue" cannot use this tool yet, in words that say what to press; undefined when it can. */
export function cliPickProblem(c: Pick<CliStatus, "installed" | "auth" | "label"> | undefined): string | undefined {
  if (!c) return "The tools are still being checked. Wait a moment, or press Check again.";
  const state = cliReadiness(c);
  if (state === "missing") return `${c.label} is not installed on this computer yet. Install it and press Check again, or pick another option.`;
  if (state === "sign-in") return `${c.label} is not signed in yet. Press Sign in, finish in the window that opens, then press Check again.`;
  return undefined;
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

/* --------------------------- step 1: an API provider -------------------------- */

export type ProviderChoice = "mock" | "bedrock" | "anthropic" | "local";

/** The provider `type` each choice writes, and the name used when config has none of that type. */
const CHOICE_TYPE: Record<ProviderChoice, string> = { mock: "mock", bedrock: "bedrock", anthropic: "anthropic", local: "openai-compatible" };

/** The local Ollama server's OpenAI-compatible URL (as in config.example.json). */
export const OLLAMA_URL = "http://localhost:11434/v1";

/** The fields a choice asks for (only the ones that choice uses are sent). */
export interface ProviderFields {
  profile: string;
  region: string;
  apiKey: string;
  baseURL: string;
}

/** The API provider the "or use an API provider" group starts on (never the mock). */
export function choiceOf(config: PublicConfig | undefined): ProviderChoice {
  const t = config?.providers[config.defaultProvider]?.type;
  if (t === "bedrock" || t === "anthropic") return t;
  if (t === "openai-compatible") return "local";
  return "bedrock";
}

/**
 * The config name the choice is saved under: the default provider when it
 * already has that type, else the first provider of that type, else the
 * choice's own name (the names config.example.json ships).
 */
export function providerNameFor(config: PublicConfig | undefined, choice: ProviderChoice): string {
  const type = CHOICE_TYPE[choice];
  const providers = config?.providers ?? {};
  if (config && providers[config.defaultProvider]?.type === type) return config.defaultProvider;
  const found = Object.entries(providers).find(([, p]) => p.type === type)?.[0];
  return found ?? choice;
}

/** The form's starting values, from the provider the choice would save to. */
export function initialFields(config: PublicConfig | undefined, choice: ProviderChoice): ProviderFields {
  const p = config?.providers[providerNameFor(config, choice)];
  return { profile: p?.profile ?? "", region: p?.region ?? "", apiKey: "", baseURL: p?.baseURL ?? (choice === "local" ? OLLAMA_URL : "") };
}

/** The provider entry to test / save for a choice. An empty key field leaves a stored key as it is. */
export function providerInput(choice: ProviderChoice, f: ProviderFields, existing?: ProviderInput): ProviderInput {
  const keep: ProviderInput = { ...(existing ?? { type: CHOICE_TYPE[choice] }), type: CHOICE_TYPE[choice] };
  delete keep.apiKey;
  const set = (k: "profile" | "region" | "baseURL", v: string): void => {
    if (v.trim()) keep[k] = v.trim();
    else delete keep[k];
  };
  if (choice === "bedrock") {
    set("profile", f.profile);
    set("region", f.region);
  } else if (choice === "anthropic") {
    if (f.apiKey.trim()) keep.apiKey = f.apiKey.trim();
  } else if (choice === "local") {
    set("baseURL", f.baseURL);
  }
  return keep;
}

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

/* ------------------------------ step 3: folders ------------------------------ */

/** The new root list: a picked folder replaces the shipped repo default, else it is added. */
export function nextRoots(current: readonly string[], picked: string, custom: boolean): string[] {
  if (!custom) return [picked];
  return current.includes(picked) ? [...current] : [...current, picked];
}

/* -------------------------------- step 4: done -------------------------------- */

export interface SummaryLine {
  id: string;
  label: string;
  text: string;
  ok: boolean;
}

const usd = (n: number): string => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;

/** One line per thing the wizard sets up, from the server's status (what is really in force). */
export function summaryLines(status: SetupStatus, config: PublicConfig | undefined, skipped: readonly SetupStepId[]): SummaryLine[] {
  const s = status.steps;
  const skippedNote = (id: SetupStepId): string => (skipped.includes(id) ? " (skipped)" : "");
  const p = s.provider;
  const providerText = !p.configured
    ? `"${p.name}" is not configured`
    : p.type === "mock"
      ? `${p.name}: the offline mock (echoes your message; no cost)`
      : p.type === "cli"
        ? `${p.name} (your signed-in tool)${p.tested ? ", checked: installed and signed in" : ", not checked yet"}`
        : `${p.name} (${p.type})${p.tested ? ", connection tested" : ", not tested yet"}`;
  const vault = config?.vault?.root;
  return [
    { id: "provider", label: "Your AI", text: providerText + skippedNote("provider"), ok: p.done },
    { id: "prices", label: "Prices", text: s.prices.count > 0 ? `${s.prices.count} models priced` : `none loaded${skippedNote("cost")}`, ok: s.prices.done },
    {
      id: "budget",
      label: "Budget",
      text: s.budget.mode === "off" ? `off${skippedNote("cost")}` : `${s.budget.mode} at ${usd(s.budget.monthlyUsd)} a month`,
      ok: s.budget.done,
    },
    {
      id: "folders",
      label: "Folders",
      text: s.folders.custom ? `${s.folders.roots} folder${s.folders.roots === 1 ? "" : "s"}: ${(config?.workspaceRoots ?? []).join(", ")}` : `only the Studio folder itself${skippedNote("folders")}`,
      ok: s.folders.done,
    },
    { id: "vault", label: "Notes vault", text: vault ?? "not set (optional)", ok: s.vault.done },
  ];
}
