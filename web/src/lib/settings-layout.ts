/**
 * web/src/lib/settings-layout.ts — the Settings layout rules, with no React
 * and no network: the four tabs and their sections, where a focus target
 * lives (tab, and whether it sits under the Advanced fold), when a section
 * counts as done, the Home "Setup X of 5" count, and whether the main form
 * has unsaved changes. Settings.tsx and Home render from these.
 */
import type { SetupStatus } from "@shared/types";
import type { SettingsFocus } from "../store";
import type { ToolTarget } from "./tool-board";

export type SettingsTabId = "tools" | "workspace" | "assistant" | "look";
export type SettingsSectionId = "ai" | "apps" | "folders" | "notes" | "safety" | "agents" | "appearance" | "phone";

export interface SettingsSection {
  id: SettingsSectionId;
  title: string;
}

/** Sections with nothing to finish (a list to manage, a one-off action): they never show a tick. */
export const UNTICKED_SECTIONS: readonly SettingsSectionId[] = ["agents", "phone"];

export interface SettingsTab {
  id: SettingsTabId;
  title: string;
  /** The Basics sections, listed under the tab in the left list. One is shown at a time; the first is the default. */
  sections: readonly SettingsSection[];
}

/** The four Settings tabs, in order. Titles are the owner's and must not change. */
export const SETTINGS_TABS: readonly SettingsTab[] = [
  { id: "tools", title: "Tools & connections", sections: [{ id: "ai", title: "Your AI" }, { id: "apps", title: "Apps" }] },
  { id: "workspace", title: "Workspace", sections: [{ id: "folders", title: "Folders" }, { id: "notes", title: "Home and notes" }] },
  { id: "assistant", title: "Assistant", sections: [{ id: "safety", title: "Safety level" }, { id: "agents", title: "Agents" }] },
  { id: "look", title: "Look & devices", sections: [{ id: "appearance", title: "Appearance" }, { id: "phone", title: "Phone" }] },
];

/** The section a tab opens on. */
export function firstSection(tab: SettingsTabId): SettingsSectionId {
  return SETTINGS_TABS.find((t) => t.id === tab)!.sections[0]!.id;
}

/** The tab a section belongs to. */
export function tabOfSection(section: SettingsSectionId): SettingsTabId {
  return SETTINGS_TABS.find((t) => t.sections.some((s) => s.id === section))!.id;
}

/**
 * A place in Settings: the tab to show, the Basics section to show on it
 * (absent = leave it as it is), and whether its Advanced fold must be open.
 */
export interface SettingsPlace {
  tab: SettingsTabId;
  section?: SettingsSectionId;
  advanced: boolean;
}

/** Where each openSettingsAt target lives. */
export function focusPlace(focus: SettingsFocus): SettingsPlace {
  switch (focus) {
    case "providers": return { tab: "tools", section: "ai", advanced: false };
    case "mcp-import":
    case "apps": return { tab: "tools", section: "apps", advanced: false };
    case "skills":
    case "slacker": return { tab: "tools", advanced: true };
    case "agents": return { tab: "assistant", section: "agents", advanced: false };
    case "brain": return { tab: "workspace", section: "notes", advanced: false };
    case "voice": return { tab: "assistant", advanced: true };
  }
}

/** Where a Tools board tile's editor lives; undefined = it is not in Settings. */
export function toolTargetPlace(t: ToolTarget): SettingsPlace | undefined {
  switch (t.kind) {
    case "providers": return { tab: "tools", section: "ai", advanced: false };
    case "mcp": return { tab: "tools", section: "apps", advanced: false };
    case "cli":
    case "skills":
    case "slacker": return { tab: "tools", advanced: true };
    case "userscripts": return undefined;
  }
}

/** The real state the ticks and the Home bar read. Every field comes from the server. */
export interface SetupFacts {
  /** A default provider is set and it is not the demo one. */
  aiChosen: boolean;
  /** The default provider passed a connection test with its current settings. */
  signedIn: boolean;
  /** The folders are more than the one Studio ships with. */
  foldersAdded: boolean;
  /** At least one MCP server is switched on. */
  appConnected: boolean;
  /** The safety level was chosen by the user (the server's `steps.safety.chosen`, written by the wizard's step 5). */
  safetyChosen: boolean;
  /** A notes vault is set (a Settings tick only; not one of the five setup steps). */
  vaultSet: boolean;
}

/** The shipped approval mode; anything else means the user picked one. */
export const DEFAULT_APPROVAL_MODE = "ask";

/**
 * Build the facts from what the server reports. `status` undefined (not loaded
 * yet, or an older server) reads as nothing done, never as done.
 */
export function setupFactsFrom(
  status: Pick<SetupStatus, "complete" | "steps"> | undefined,
  approvalDefault: string | undefined,
  mcpServers: readonly { enabled: boolean }[] | undefined,
): SetupFacts {
  const provider = status?.steps.provider;
  const aiChosen = Boolean(provider?.configured) && provider?.type !== "mock";
  return {
    aiChosen,
    signedIn: aiChosen && Boolean(provider?.tested),
    foldersAdded: Boolean(status?.steps.folders.done),
    appConnected: Boolean(mcpServers?.some((s) => s.enabled)),
    // The server's own flag (the wizard's step 5 records it). A server from
    // before the flag does not report it: the older rule stands in for it.
    safetyChosen: status?.steps.safety ? status.steps.safety.chosen : Boolean(status?.complete) || (approvalDefault !== undefined && approvalDefault !== DEFAULT_APPROVAL_MODE),
    vaultSet: Boolean(status?.steps.vault.done),
  };
}

/** When each listed section shows its tick. Sections in UNTICKED_SECTIONS are always false. */
export function sectionsDone(facts: SetupFacts): Record<SettingsSectionId, boolean> {
  return {
    // Usable and tested: a chosen provider that passed its test.
    ai: facts.aiChosen && facts.signedIn,
    apps: facts.appConnected,
    folders: facts.foldersAdded,
    notes: facts.vaultSet,
    safety: facts.safetyChosen,
    agents: false,
    // Every theme is a valid choice, so an untouched theme is done too.
    appearance: true,
    phone: false,
  };
}

export interface SetupProgressStep {
  id: "ai" | "sign-in" | "folders" | "apps" | "safety";
  label: string;
  /** What to do next, for the "Next:" line. */
  todo: string;
  done: boolean;
}

export interface SetupProgress {
  steps: SetupProgressStep[];
  done: number;
  total: number;
  /** True at 5 of 5: the Home bar hides. */
  finished: boolean;
}

/** The five wizard steps, counted from real state (the Home "Setup X of 5" bar). */
export function setupProgress(facts: SetupFacts): SetupProgress {
  const steps: SetupProgressStep[] = [
    { id: "ai", label: "AI chosen", todo: "choose your AI", done: facts.aiChosen },
    { id: "sign-in", label: "Signed in", todo: "sign in", done: facts.signedIn },
    { id: "folders", label: "Folders added", todo: "add your folders", done: facts.foldersAdded },
    { id: "apps", label: "App connected", todo: "connect an app", done: facts.appConnected },
    { id: "safety", label: "Safety level chosen", todo: "choose a safety level", done: facts.safetyChosen },
  ];
  const done = steps.filter((s) => s.done).length;
  return { steps, done, total: steps.length, finished: done === steps.length };
}

/** What the main Save sends, in a comparable shape. */
export interface MainFormState {
  providers: Record<string, object>;
  defaultProvider: string;
  defaultModel: string;
  approvalDefault: string;
  modelPrices: Record<string, object>;
}

/** Key order does not matter to "changed", so sort keys before comparing. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** True when the form differs from what was loaded (a trimmed model id is the same id). */
export function mainFormDirty(saved: MainFormState, current: MainFormState): boolean {
  const norm = (f: MainFormState) => stable({ ...f, defaultModel: f.defaultModel.trim() });
  return norm(saved) !== norm(current);
}

export type SaveBarState = "clean" | "dirty" | "saving" | "saved" | "error";

/** How long "Saved" stays up. */
export const SAVED_NOTE_MS = 2000;

/** The Save button is live only when there is something to save. */
export function saveButtonDisabled(state: SaveBarState): boolean {
  return state === "clean" || state === "saving" || state === "saved";
}
