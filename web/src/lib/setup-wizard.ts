/**
 * web/src/lib/setup-wizard.ts — S7: the setup wizard's pure parts (no DOM,
 * tested in node): the five steps, the step navigation (Next / Back / Skip,
 * which steps were saved or skipped), the provider choices and the bodies the
 * wizard sends to the EXISTING routes, the root-list rule and the Done
 * summary. SetupWizard.tsx renders them.
 */
import type { SetupStatus } from "@shared/types";
import type { ProviderInput, PublicConfig } from "../api/client";

export const SETUP_STEPS = [
  { id: "provider", title: "Model provider" },
  { id: "cost", title: "Cost" },
  { id: "folders", title: "Folders" },
  { id: "clis", title: "Agent CLIs" },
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

/** Percent of the bar to fill on step `index` (step 1 shows 20%, Done 100%). */
export function progressPct(index: number): number {
  return Math.round(((index + 1) / SETUP_STEPS.length) * 100);
}

/* ------------------------------ step 1: provider ------------------------------ */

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

/** Start with a real provider; CLI users can skip this step and configure their CLI. */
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

/* -------------------------------- step 5: done -------------------------------- */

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
      : `${p.name} (${p.type})${p.tested ? ", connection tested" : ", not tested yet"}`;
  const vault = config?.vault?.root;
  return [
    { id: "provider", label: "Provider", text: providerText + skippedNote("provider"), ok: p.done },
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
    {
      id: "clis",
      label: "Agent CLIs",
      text: s.cli.chat.length > 0 ? `used for chat: ${s.cli.chat.join(", ")}` : `none used for chat${skippedNote("clis")}`,
      ok: s.cli.chat.length > 0,
    },
  ];
}
