/**
 * web/src/store.ts — the single app store (zustand).
 *
 * It owns: bootstrap/auth, config/agents/providers/models, the session list,
 * per-pane composer selections + draft, the split-pane layout, theme, the YOLO
 * grant lifecycle, and the per-session chat runtime (SSE event application).
 *
 * Each open session has one EventSource; incoming SseEvents are folded into a
 * list of render-ready ChatItems. The store is the only place that talks to the
 * api client, so components stay declarative.
 */
import { create } from "zustand";
import type { AgentSpec, ApprovalMode, AutomationJob, AutomationRun, EvolveConfig, EvolveProposal, Lesson, LessonExport, LessonHealth, LessonImportResult, Model, ModelListResponse, Observation, SessionMeta, SetupStatus, SkillListing, SseEvent, UsageReport, Webhook } from "@shared/types";
import { AUTOMATION_STREAM } from "@shared/types";
import { applyTheme, browserThemeEnv, persistTheme, resolveInitialTheme, type ThemeId } from "./lib/theme";
import { persistRainEnabled, readRainEnabled } from "./lib/matrix";
import { initialView, persistNavCollapsed, readNavCollapsed, rememberView, viewHref, type AppView } from "./lib/views";
import { appHref, initialApp } from "./lib/apps";
import type { StudioProject } from "@shared/projects";
import { activeProjectOf, persistActiveProject, readActiveProject } from "./lib/projects";
import { dismissedIntros, restoreAllIntros, setIntroDismissed } from "./lib/section-intro";
import { budgetPromptDismissed, dismissBudgetPrompt } from "./lib/onboarding";
import { SETUP_LATER_KEY } from "./lib/setup-wizard";
import { addTab, canOpenTab, markSeen, markUnread, moveTab, neighbourAfterClose, persistTabs, readStoredTabs, restoreTabs, type Tab } from "./lib/tabs";
import { createDeltaBatcher } from "./lib/delta-batch";
import {
  EMPTY_MODEL_LIST,
  MODEL_LIST_MAX_AGE_MS,
  nextModelList,
  readPickerPrefs,
  recordPick,
  toggleFavourite,
  writePickerPrefs,
  type ModelListState,
  type PickerPrefs,
} from "./lib/model-picker";
import { agentForProvider, agentLimitsTools } from "./lib/agent-fit";
import { defaultModelSaveBody } from "./lib/provider-drafts";
import { pickModelForProvider } from "@shared/model-select";
import {
  CREATING_CHAT,
  DRAFT_SAVE_DELAY_MS,
  NEW_CHAT_DRAFT,
  collectDraftTexts,
  draftTexts,
  nextStoredDrafts,
  readStoredDrafts,
  stashDraft,
  switchPaneDraft,
  writeStoredDrafts,
  type DraftTexts,
  type StoredDrafts,
} from "./lib/drafts";
import {
  api,
  login,
  subscribeSession,
  type EvolveConfigInput,
  type JobInput,
  type LessonInput,
  type OptimizeResult,
  type PublicConfig,
  type SaveConfigBody,
  type ProviderInput,
  type TestConnectionResult,
  type WebhookInput,
} from "./api/client";

/** A Settings section Settings scrolls to when it opens (see settingsFocus). */
/** "mcp-import": Settings > MCP with the "Import from Kiro" panel open (Tools board shortcut). */
/** "apps": the same Apps section, with no panel opened (the Connections list in Simple view). */
/** "brain": Settings > Workspace at the Vault Brain folders, with the folder picker button focused. */
/** "voice": Settings > Assistant > Advanced at Voice commands (its page links here while it is off). */
/** "skills": Settings > Tools & connections > Advanced at Skills (the Connections Skills row in Simple view). */
export type SettingsFocus = "providers" | "slacker" | "skills" | "mcp-import" | "apps" | "agents" | "brain" | "voice";

/* ----------------------------- chat item model ---------------------------- */

/**
 * Chat window UX: a page-wide id for each chat item (`uid` below), so the
 * item's row keeps its React key when items before it go away. Display only;
 * never saved or sent.
 */
let itemUidSeq = 0;
const nextItemUid = (): number => ++itemUidSeq;

export interface ToolItem {
  kind: "tool";
  uid?: number;
  id: string;
  name: string;
  args: Record<string, unknown>;
  result?: string;
  isError?: boolean;
  /** Fix3 (review W2 NEW 1): the shell tool ran with no OS sandbox (an "unconfined" badge). */
  unconfined?: boolean;
  approvalPending?: boolean;
  decision?: { decision: string; auto: boolean; reason?: string };
}
/*
 * ui-themes: `at` (epoch ms) is display-only, for the message timestamp. It is
 * the persisted turn's `ts` on reload, or the browser clock for a live turn.
 */
export type ChatItem =
  /** images: how many pictures went with the message (shown under its text). */
  | { kind: "user"; uid?: number; text: string; images?: number; at?: number }
  | { kind: "assistant"; uid?: number; text: string; streaming?: boolean; lessonsApplied?: string[]; at?: number }
  | ToolItem
  | { kind: "diff"; uid?: number; path: string; unified: string }
  /** unsent: the text of a message the server never took (its Retry sends exactly that). */
  | { kind: "error"; uid?: number; message: string; live?: boolean; unsent?: string };

export interface ChatState {
  items: ChatItem[];
  streaming: boolean;
  usage?: { in: number; out: number; costUsd?: number };
  /**
   * Item 3: the lesson ids re-injected into the in-flight run (from the
   * `lessons_applied` SSE event). Carried onto each assistant item created for
   * this run so the "lessons applied" chip renders live; the reload equivalent
   * is read from the persisted turn's `lessonsApplied` (see itemsFromTurns).
   */
  pendingLessons?: string[];
  close?: () => void;
  /** Resolves once the SSE connection is open (avoids a send/subscribe race). */
  ready?: Promise<void>;
  /**
   * Overhaul G: the saved transcript was loaded into `items` (openInPane). A
   * tab only subscribed in the background (boot restore) has live events but
   * no history, so it must still be loaded when it is first shown.
   */
  loaded?: boolean;
}

export interface Pane {
  id: string;
  sessionId?: string;
  provider?: string;
  model?: string;
  agent?: string;
  approvalMode: ApprovalMode;
  /** The message box's text: the shown chat's unsent draft (it moves to `drafts` when the pane shows another chat). */
  draft: string;
  /**
   * Chat window UX: the chat this pane is opening (openInPane is loading its
   * transcript). The box already holds that chat's draft, so text typed
   * meanwhile is that chat's, and a send waits for it to open.
   */
  opening?: string;
}

export interface OptimizeModalState {
  paneId: string;
  original: string;
  result: OptimizeResult;
}

type Layout = 1 | 2 | 4;

/**
 * Phase 3: the top-level view. "chat" is the split-pane workspace; the others
 * are full-height views. Overlays (Settings, Automations, …) open on top of
 * whichever view is active. Wave 1 adds Home (first; where a new tab lands)
 * and Panels; the list lives in lib/views.ts so it can be unit-tested.
 */
export { APP_VIEWS, type AppView } from "./lib/views";

/** sessionStorage/localStorage, or undefined outside a browser (unit tests). */
function browserStorage(kind: "session" | "local"): Storage | undefined {
  try {
    if (typeof window === "undefined") return undefined;
    return kind === "session" ? window.sessionStorage : window.localStorage;
  } catch {
    return undefined;
  }
}

export interface StoreState {
  ready: boolean;
  authError?: string;
  config?: PublicConfig;
  agents: AgentSpec[];
  providers: string[];
  /** Each provider's model list as last shown (kept in step with modelLists for Settings, Automations and the setup wizard). */
  modelsByProvider: Record<string, Model[]>;
  /** The composer's model picker: each provider's list and how it was read (lib/model-picker.ts). */
  modelLists: Record<string, ModelListState>;
  /** Favourites, recent picks and the model last used on each provider (this browser). */
  pickerPrefs: PickerPrefs;

  /** ui-themes: one of THEMES (web/src/lib/theme.ts); persisted per browser. */
  theme: ThemeId;
  /** Overhaul W3-H: Matrix theme rain on/off; persisted per browser (lib/matrix.ts). */
  rainEnabled: boolean;
  /** ui-themes: phone layout only: whether the sidebar drawer is open. */
  sidebarOpen: boolean;
  /** Wave 7: phone layout only: whether the navigation drawer is open. */
  navOpen: boolean;
  /** Wave 7: desktop only: the navigation rail shows icons only (persisted per browser). */
  navCollapsed: boolean;
  layout: Layout;
  /** The active top-level view (Home | Chat | Command Centre | Builds | Panels | … | CI Engine | Userscripts | Insights). */
  view: AppView;
  /** Wave 1: the plugin the Panels view shows (set by Home's panel links). */
  panelId?: string | undefined;
  /** Wave 9: the Panels view shows `panelId` full-page as an App (no panel tab row). */
  appView: boolean;
  /** Wave 1 (#2): the views whose SectionIntro the user dismissed (localStorage). */
  introDismissed: AppView[];
  /** Item 7: the build the Builds view shows (set by "Open" in the Command Centre). */
  ciBuildId?: string | undefined;
  /** The one project list (Vault Brain + Builds, one row per folder); undefined until first read. */
  projects?: StudioProject[] | undefined;
  /**
   * The last read of the project list failed. `projects` keeps what the read
   * before it gave (or stays undefined), so a failed read never looks like
   * "no projects yet".
   */
  projectsError: boolean;
  /** The last read worked but the Vault Brain scan behind it failed: notes projects are missing. */
  projectsBrainError: boolean;
  /**
   * The active project's key (persisted per browser); undefined = All projects.
   * New chats, the Projects page and Vault Brain follow it.
   */
  activeProjectKey?: string | undefined;
  /** S4: the file the Files view opens next ("Open in Files" from Artifacts); taken once. */
  filesFocus?: { root: string; path: string } | undefined;
  panes: Pane[];
  activePaneId: string;
  /**
   * Overhaul G (multi-chat): every open chat session, in strip order. Panes
   * still pick their own session; the tabs are the navigator over all open
   * sessions and each stays subscribed, so it streams in the background.
   */
  tabs: Tab[];
  /** The tab shown in the active pane (undefined when that pane is empty). */
  activeTabId?: string;
  paletteOpen: boolean;
  settingsOpen: boolean;
  /**
   * qr-pair: set by the Cmd-K "Log in my phone" entry; Settings' phone
   * section makes a fresh code and clears it (works whether or not Settings
   * was already open). Holds no code itself.
   */
  phonePairPending: boolean;
  /**
   * S1 onboarding: a section Settings / Usage should scroll to when it opens
   * ("Set up a provider" -> providers; "Set a monthly budget" -> budget).
   * The section clears it once it has scrolled.
   */
  settingsFocus?: SettingsFocus | undefined;
  usageFocus?: "budget" | undefined;
  /** S1 onboarding: the "Set a monthly budget" prompt was dismissed in this browser (localStorage). */
  budgetPromptDismissed: boolean;
  /**
   * S7: the setup wizard overlay. Opened at load when GET /api/setup/status
   * says it was never finished (unless "Finish later" was chosen in this tab
   * session, or forced by ?setup=1), and from Settings > Run setup again.
   */
  setupOpen: boolean;
  setupStatus?: SetupStatus | undefined;
  automationsOpen: boolean;
  lessonsOpen: boolean;
  usageOpen: boolean;
  overlayErrors: Partial<Record<"automations" | "lessons" | "usage", string | undefined>>;
  optimizeModal?: OptimizeModalState;

  sessions: SessionMeta[];
  /** True once the chat list was read at least once, so an empty list is a fact and not a list still loading. */
  sessionsLoaded: boolean;
  chats: Record<string, ChatState>;
  /**
   * Chat window UX: unsent drafts of chats no pane shows, by session id (and
   * NEW_CHAT_DRAFT for text typed into an empty pane). A shown chat's draft
   * is its pane's box. Saved to this browser (lib/drafts.ts).
   */
  drafts: Record<string, string>;

  /** Automations state: jobs, webhooks, and run history keyed by "<kind>:<id>". */
  jobs: AutomationJob[];
  webhooks: Webhook[];
  runsByOwner: Record<string, AutomationRun[]>;

  /** Learning system: the lessons shown in the Lessons panel. */
  lessons: Lesson[];
  /** Learning system (item 6): per-lesson derived health, keyed by lesson id. */
  lessonHealth: LessonHealth[];
  /**
   * VS-M3: the status line for the lesson import/export + Activate-all flow.
   * Lifted to the store (not local component state) so "Activate all" — rendered
   * separately from the Import/Export controls — can replace the stale "… not
   * applied until you activate them" line with a confirmation. Cleared when the
   * Lessons panel opens.
   */
  lessonTransferStatus?: { ok: boolean; text: string };

  /** Learning system: the observations shown in the Observations tab. */
  observations: Observation[];

  /** Learning system (item 4): the evolve config + staged proposals. */
  evolveConfig?: EvolveConfig;
  proposals: EvolveProposal[];
  /** Review round 1: the skill files and whether each is accepted (injected). */
  skills: SkillListing[];

  /** Item 8: the usage/cost report shown in the Usage view. */
  usageReport?: UsageReport;

  yolo: { active: boolean; remainingSec: number; previousMode: ApprovalMode };

  bootstrap: () => Promise<void>;
  setTheme: (t: ThemeId) => void;
  setRainEnabled: (on: boolean) => void;
  setSidebarOpen: (open: boolean) => void;
  /** Wave 7: open/close the phone navigation drawer. */
  setNavOpen: (open: boolean) => void;
  /** Wave 7: collapse/expand the desktop navigation rail. */
  setNavCollapsed: (collapsed: boolean) => void;
  setLayout: (n: Layout) => void;
  setView: (v: AppView) => void;
  /** Wave 1: open the Panels view on one plugin's panel. */
  openPanel: (id: string) => void;
  /** Wave 9: open one App (a plugin with nav.section "Apps") full-page. */
  openApp: (id: string) => void;
  /** Wave 1 (#2): hide (true) or show again (false) one view's intro. */
  setIntroDismissed: (v: AppView, dismissed: boolean) => void;
  /** Wave 1 (#2): show every view's intro again (Settings → Home). */
  restoreIntros: () => void;
  /** Item 7: show one build in the Builds view (switches to that view). Undefined clears the selection. */
  openBuild: (id: string | undefined) => void;
  /** Read the one project list again (after a project is added, set up or removed). */
  refreshProjects: () => Promise<void>;
  /** Switch the active project (undefined = All projects); remembered in this browser. */
  setActiveProject: (key: string | undefined) => void;
  /** S4: switch to the Files view on one file of a workspace root (by root id). */
  openInFiles: (root: string, path: string) => void;
  /** S4: the Files view took the focus. */
  clearFilesFocus: () => void;
  setActivePane: (id: string) => void;
  setPalette: (open: boolean) => void;
  setSettings: (open: boolean) => void;
  /** Settings has edits the sticky Save has not sent yet (leaving asks first). */
  settingsDirty: boolean;
  setSettingsDirty: (dirty: boolean) => void;
  /**
   * A move away from Settings that waits for the user's answer to "Leave
   * without saving?" (Settings shows the question). Undefined = nothing asked.
   */
  settingsLeave: { run: () => void } | undefined;
  /**
   * Leave Settings: run `go` at once when nothing is unsaved, else ask ONCE
   * and run it only if the user agrees. `go` may close the dialog and change
   * the view: nothing inside it asks a second time.
   */
  leaveSettings: (go: () => void) => void;
  /** The user's answer: true = leave (the edits are dropped), false = stay. */
  answerSettingsLeave: (leave: boolean) => void;
  /** qr-pair: open Settings and make a phone-pairing code (Cmd-K entry). */
  openPhonePair: () => void;
  /** qr-pair: the phone section took the pending request. */
  clearPhonePairPending: () => void;
  /** S1 onboarding: open Settings scrolled to Providers. */
  openProviderSetup: () => void;
  /** Edition 3 polish: open Settings scrolled to one section (the Slacker chip's "Open Settings"). */
  openSettingsAt: (section: SettingsFocus) => void;
  /** S1 onboarding: open Usage on the budget form. */
  openBudgetSetup: () => void;
  /** S1 onboarding: the focused section has scrolled into view. */
  clearOverlayFocus: () => void;
  /** S1 onboarding: hide the budget prompt for good (this browser). */
  dismissBudgetPrompt: () => void;
  /** S7: read the setup status; open the wizard when it was never finished (see setupOpen). */
  loadSetup: () => Promise<void>;
  /** S7: open the wizard (Settings > Run setup again). */
  openSetup: () => void;
  /** S7: close it; `later` = "Finish later" (stays closed for this tab session, setup.json untouched). */
  closeSetup: (later?: boolean) => void;
  setAutomations: (open: boolean) => void;
  setLessons: (open: boolean) => void;
  setUsage: (open: boolean) => void;

  refreshAutomations: () => Promise<void>;
  saveJob: (body: JobInput, id?: string) => Promise<void>;
  deleteJob: (id: string) => Promise<void>;
  runJobNow: (id: string) => Promise<AutomationRun>;
  toggleJob: (job: AutomationJob, enabled: boolean, acknowledgeUnsandboxed?: boolean) => Promise<void>;
  saveWebhook: (body: WebhookInput, id?: string) => Promise<string | undefined>;
  rotateWebhookSecret: (id: string) => Promise<string>;
  deleteWebhook: (id: string) => Promise<void>;
  loadRuns: (ownerKind: "job" | "webhook", id: string) => Promise<void>;
  openRunSession: (sessionId: string) => Promise<void>;

  refreshLessons: () => Promise<void>;
  saveLesson: (body: LessonInput, id?: string) => Promise<void>;
  confirmLesson: (id: string) => Promise<void>;
  contradictLesson: (id: string) => Promise<void>;
  deleteLesson: (id: string) => Promise<void>;
  /** Item 7: fetch the redacted, schema-versioned export of all lessons. */
  exportLessons: () => Promise<LessonExport>;
  /** Item 7: import an export document; returns the created/skipped counts. */
  importLessons: (doc: unknown) => Promise<LessonImportResult>;
  /** VS-M3: preview an import (nothing is written). */
  previewLessonImport: (doc: unknown) => Promise<LessonImportResult>;
  /** VS-M3: activate one pending (imported, unreviewed) lesson. */
  activateLesson: (id: string) => Promise<void>;
  /** VS-M3: activate every pending lesson. */
  activatePendingLessons: () => Promise<void>;
  /** VS-M3: set/clear the import/export + Activate-all status line. */
  setLessonTransferStatus: (status: { ok: boolean; text: string } | undefined) => void;

  refreshObservations: () => Promise<void>;
  clearObservations: () => Promise<void>;

  refreshEvolve: () => Promise<void>;
  saveEvolveConfig: (body: EvolveConfigInput) => Promise<void>;
  runEvolveNow: () => Promise<void>;
  acceptProposal: (id: string) => Promise<void>;
  rejectProposal: (id: string) => Promise<void>;
  /** Review round 1: remove a skill (file + manifest entry). */
  removeSkill: (name: string) => Promise<void>;

  /** Item 8: load the usage/cost report for the Usage view. */
  refreshUsage: () => Promise<void>;

  refreshSessions: () => Promise<void>;
  refreshAgents: () => Promise<void>;
  saveAgent: (spec: AgentSpec) => Promise<void>;
  deleteAgent: (name: string) => Promise<void>;
  newSession: (paneId: string) => Promise<void>;
  openInPane: (paneId: string, sessionId: string) => Promise<void>;
  /** Overhaul G: show a tab (focus the pane showing it, else open it in the active pane). */
  activateTab: (id: string) => Promise<void>;
  /** Overhaul G: open a session as a tab (same as activateTab; adds the tab when new). */
  openTab: (sessionId: string) => Promise<void>;
  /** Overhaul G: stop listening to a tab's session and forget it locally (never deletes the session). */
  closeTab: (id: string) => void;
  /** Overhaul G: move a tab within the strip. */
  reorderTabs: (from: number, to: number) => void;
  /** Overhaul G: a new chat as a new tab, in the active pane. No-op when the strip is full of busy tabs. */
  newTab: () => Promise<void>;
  renameSession: (id: string, title: string) => Promise<void>;
  pinSession: (id: string, pinned: boolean) => Promise<void>;
  forkSession: (id: string) => Promise<void>;
  deleteSession: (id: string) => Promise<void>;
  /** Explicitly end a session (POST /api/sessions/:id/end); refreshes the list. */
  endSession: (id: string) => Promise<void>;

  patchPane: (paneId: string, patch: Partial<Pane>) => void;
  /** Read a provider's model list once (later calls keep the held list). */
  loadModels: (provider: string) => Promise<void>;
  /** Read it again now, after its settings changed (a failed read does not keep the old list). */
  reloadModels: (provider: string) => Promise<Model[]>;
  /**
   * Read a provider's list again, at most one request at a time per provider.
   * maxAgeMs: only when the last read is older than that. A failed read keeps
   * the last good list, marked stale, unless `replace`.
   */
  refreshModels: (provider: string, opts?: { maxAgeMs?: number; replace?: boolean }) => Promise<void>;
  /**
   * The model picker's pick: provider and model in one step (one session
   * settings write). A switch onto an agent CLI moves an agent that limits
   * tools to the "cli" agent; the agent it moved to is returned so the
   * composer can say so.
   */
  selectModel: (paneId: string, provider: string, model: string) => { agentSwitched?: string; agentBlocked?: string };
  /** The agent menu's pick. An agent that names its own provider brings it, with its own model when it pins one. */
  pickAgent: (paneId: string, agent: string) => void;
  toggleFavouriteModel: (provider: string, model: string) => void;
  /** "Use for new chats": saves the default provider and model the way Settings does. */
  setDefaultModel: (provider: string, model: string) => Promise<void>;
  saveConfig: (body: SaveConfigBody) => Promise<void>;
  /** W1-B: re-read GET /api/config (after a route other than /api/config changed providers). */
  refreshConfig: () => Promise<void>;
  testProvider: (name: string, provider?: ProviderInput) => Promise<TestConnectionResult>;

  /** images: pasted, dropped or attached pictures (base64), sent with the text. */
  send: (paneId: string, text: string, images?: ChatImagePayload[]) => Promise<SendOutcome>;
  stop: (paneId: string) => void;
  retryLast: (paneId: string) => Promise<void>;
  resolveApproval: (
    sessionId: string,
    id: string,
    decision: "approve" | "approve-session" | "deny",
    editedArgs?: Record<string, unknown>,
  ) => Promise<void>;

  activateYolo: (durationSec: number) => Promise<void>;
  stopYolo: () => Promise<void>;

  optimizeDraft: (paneId: string) => Promise<void>;
  acceptOptimized: () => void;
  closeOptimize: () => void;
}

let yoloTimer: ReturnType<typeof setInterval> | undefined;

/** Model list reads in flight, one per provider: a second ask waits for the first. */
const modelRequests = new Map<string, Promise<void>>();

/**
 * Chat window UX: what a send did. "busy": refused here because the pane's
 * send is still starting or its session is still replying (the server allows
 * one run per session); the text stays in the box. "failed": the server did
 * not take the message; the text is back in the box and an error card says why.
 */
export type SendOutcome = "sent" | "busy" | "empty" | "failed";

/** A picture sent with a message: its MIME type and base64 bytes (lib/chat-images.ts). */
export interface ChatImagePayload {
  mediaType: string;
  data: string;
}

/** Panes whose send is still starting: a second Enter in that window does nothing. */
const sendsInFlight = new Set<string>();

/*
 * When each chat's tab was last closed (a running count). openInPane loads
 * the transcript before showing it; a tab closed while that load runs (say,
 * closing two tabs quickly, the second while the pane falls back to it)
 * must stay closed instead of coming back when the load finishes.
 */
let tabCloseCount = 0;
const tabClosedAt = new Map<string, number>();

/*
 * Chat window UX: a pane switches chats in two steps. Its box moves to the
 * new chat at once (Pane.opening) and its transcript follows once loaded,
 * so text typed during the load is the new chat's, never the old one's.
 */
/** By pane id: a chat still opening there. A send from that pane waits for it. */
const openingPanes = new Map<string, Promise<void>>();

/** The chat a pane's box belongs to: the one it is opening, else the one it shows. */
function boxOwner(p: Pane): string | undefined {
  return p.opening ?? p.sessionId;
}

/** A real session id for the box's chat, or undefined (no chat, or one still being created). */
function boxSession(p: Pane): string | undefined {
  const owner = boxOwner(p);
  return owner === CREATING_CHAT ? undefined : owner;
}

function withoutOpening(p: Pane): Pane {
  const { opening: _settled, ...rest } = p;
  return rest;
}

/** Mark a pane as opening a chat until the returned function is called. */
function trackOpening(paneId: string): () => void {
  let done: () => void = () => undefined;
  const opening = new Promise<void>((resolve) => (done = resolve));
  openingPanes.set(paneId, opening);
  return () => {
    done();
    if (openingPanes.get(paneId) === opening) openingPanes.delete(paneId);
  };
}

/*
 * Chat window UX: drafts are written to this browser at most
 * DRAFT_SAVE_DELAY_MS after a change (and at once when the page is hidden or
 * closed), so a burst of typing is one write.
 */
let storedDrafts: StoredDrafts = readStoredDrafts(browserStorage("local"));
let storedDraftsJson = JSON.stringify(storedDrafts);
let pendingDraftTexts: DraftTexts | undefined;
let draftSaveTimer: ReturnType<typeof setTimeout> | undefined;

function flushDrafts(): void {
  if (draftSaveTimer !== undefined) {
    clearTimeout(draftSaveTimer);
    draftSaveTimer = undefined;
  }
  if (!pendingDraftTexts) return;
  const next = nextStoredDrafts(storedDrafts, pendingDraftTexts, Date.now());
  pendingDraftTexts = undefined;
  const json = JSON.stringify(next);
  if (json === storedDraftsJson) return;
  storedDrafts = next;
  storedDraftsJson = json;
  writeStoredDrafts(browserStorage("local"), next);
}

function scheduleDraftSave(texts: DraftTexts): void {
  pendingDraftTexts = texts;
  draftSaveTimer ??= setTimeout(flushDrafts, DRAFT_SAVE_DELAY_MS);
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("pagehide", flushDrafts);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushDrafts();
  });
}

function newPane(partial?: Partial<Pane>): Pane {
  return { id: crypto.randomUUID(), approvalMode: "ask", draft: "", ...partial };
}

/** Overhaul G: the session ids shown in a pane right now. */
function shownSessions(panes: Pane[]): Set<string> {
  const out = new Set<string>();
  for (const p of panes) if (p.sessionId) out.add(p.sessionId);
  return out;
}

/**
 * Overhaul G: tabs the 12-tab cap must never evict: shown in a pane (other
 * than `exceptPaneId`, whose session is about to be replaced) or streaming.
 */
function busyTabs(state: Pick<StoreState, "panes" | "chats">, exceptPaneId?: string): Set<string> {
  const out = shownSessions(state.panes.filter((p) => p.id !== exceptPaneId));
  for (const [id, chat] of Object.entries(state.chats)) if (chat.streaming) out.add(id);
  return out;
}

/** Overhaul G: whether the strip can take one more tab in the active pane (the + button / Alt+Shift+T). */
export function tabsHaveRoom(state: Pick<StoreState, "tabs" | "panes" | "chats" | "activePaneId">): boolean {
  return canOpenTab(state.tabs, busyTabs(state, state.activePaneId));
}

/** Build initial ChatItems from a loaded session's persisted turns. */
function itemsFromTurns(
  turns: {
    /** Turn timestamp (epoch ms); shown as the message time (ui-themes). */
    ts?: number;
    message: {
      role: string;
      content: string;
      toolCallId?: string;
      toolName?: string;
      toolArgs?: Record<string, unknown>;
      isError?: boolean;
      unconfined?: boolean;
      decision?: { decision: string; auto: boolean; reason?: string };
      lessonsApplied?: string[];
    };
  }[],
): ChatItem[] {
  const items: ChatItem[] = [];
  for (const t of turns) {
    const m = t.message;
    if (m.role === "user") items.push({ kind: "user", uid: nextItemUid(), text: m.content, ...(t.ts !== undefined ? { at: t.ts } : {}) });
    else if (m.role === "assistant") {
      // Item 3: carry any applied-lesson ids onto the assistant item so the
      // "lessons applied" chip survives a reload (persisted on the turn).
      if (m.content.trim().length > 0)
        items.push({
          kind: "assistant",
          uid: nextItemUid(),
          text: m.content,
          ...(m.lessonsApplied && m.lessonsApplied.length > 0 ? { lessonsApplied: m.lessonsApplied } : {}),
          ...(t.ts !== undefined ? { at: t.ts } : {}),
        });
    } else if (m.role === "tool") {
      // B1: reconstruct the full tool card from the enriched tool turn so a
      // reloaded card renders identically to the live one (name + args + result
      // + approval decision). Older saved sessions have none of these extra
      // fields, so fall back to the previous placeholders — they still load,
      // just without the name/args, exactly as before.
      const tool: ToolItem = {
        kind: "tool",
        uid: nextItemUid(),
        id: m.toolCallId ?? crypto.randomUUID(),
        name: m.toolName ?? "tool",
        args: m.toolArgs ?? {},
        result: m.content,
        ...(m.isError !== undefined ? { isError: m.isError } : {}),
        ...(m.unconfined ? { unconfined: true } : {}),
        ...(m.decision ? { decision: m.decision } : {}),
      };
      items.push(tool);
    } else if (m.role === "error") {
      // Round S1 (A2): a saved run error replays as the same red error box the
      // live `error` event showed, so it survives a reload / session switch.
      items.push({ kind: "error", uid: nextItemUid(), message: m.content });
    }
  }
  return items;
}

/**
 * The most recent persisted token usage (the last turn that carried it), used
 * to restore the chat-level token chip after a session reload (D3). Live runs
 * set chat.usage from the token_usage SSE event; this is the reload equivalent.
 */
function usageFromTurns(
  turns: { message: { usage?: { in: number; out: number; costUsd?: number } } }[],
): ChatState["usage"] {
  for (let i = turns.length - 1; i >= 0; i--) {
    const u = turns[i]?.message.usage;
    if (u) return u;
  }
  return undefined;
}

/** The question Settings asks before a move away drops unsaved edits. */
export const SETTINGS_LEAVE_QUESTION = "You have unsaved settings. Leave without saving?";

export const useStore = create<StoreState>((set, get) => {
  /**
   * Settings holds unsaved edits and the user is moving away: hold the move
   * (`run`) until they answer the question Settings shows. True = held; false
   * = nothing is unsaved, go ahead. A second move while the question is open
   * does not ask again: it replaces what "Leave" will do.
   */
  function holdForUnsaved(run: () => void): boolean {
    if (!get().settingsDirty) return false;
    set({ settingsLeave: { run } });
    return true;
  }
  const overlayRequests = { automations: 0, lessons: 0, usage: 0 };
  function setOverlayError(key: "automations" | "lessons" | "usage", error?: unknown): void {
    set((state) => ({ overlayErrors: { ...state.overlayErrors, [key]: error === undefined ? undefined : error instanceof Error ? error.message : String(error) } }));
  }
  function refreshOverlay(key: "automations" | "lessons" | "usage", refresh: () => Promise<void>): void {
    setOverlayError(key);
    const pending = refresh();
    const request = overlayRequests[key];
    void pending.catch((error: unknown) => {
      if (request === overlayRequests[key]) setOverlayError(key, error);
    });
  }

  /**
   * Chat window UX: streamed text is applied once per frame (lib/delta-batch.ts).
   * Any other event of a chat applies that chat's queued text first, so the
   * order of a reply never changes. Outside a browser (unit tests) and while
   * the page is hidden, every event applies at once, as before.
   */
  function applyEvent(sessionId: string, ev: SseEvent): void {
    if (ev.type === "text") {
      if (deltaBatcher.push(sessionId, ev.delta)) return;
    } else if (deltaBatcher.has(sessionId)) {
      deltaBatcher.flush();
    }
    applyEventNow(sessionId, ev);
  }
  const deltaBatcher = createDeltaBatcher({
    schedule: (cb) => {
      if (typeof requestAnimationFrame !== "function" || typeof document === "undefined" || document.visibilityState === "hidden") return null;
      const id = requestAnimationFrame(cb);
      return () => cancelAnimationFrame(id);
    },
    apply: (sessionId, delta) => applyEventNow(sessionId, { type: "text", delta }),
  });
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    // No frames run in a hidden page: what is queued is applied now.
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") deltaBatcher.flush();
    });
  }

  function applyEventNow(sessionId: string, ev: SseEvent): void {
    set((state) => {
      const prev = state.chats[sessionId] ?? { items: [], streaming: false };
      const items = prev.items.slice();
      const chat: ChatState = { ...prev, items };
      const yolo = state.yolo;

      const findTool = (id: string): ToolItem | undefined => {
        for (let i = items.length - 1; i >= 0; i--) {
          const it = items[i];
          if (it && it.kind === "tool" && it.id === id) return it;
        }
        return undefined;
      };

      switch (ev.type) {
        case "text": {
          const last = items[items.length - 1];
          if (last && last.kind === "assistant" && last.streaming) {
            items[items.length - 1] = { ...last, text: last.text + ev.delta };
          } else {
            items.push({ kind: "assistant", uid: nextItemUid(), text: ev.delta, streaming: true, at: Date.now(), ...(chat.pendingLessons && chat.pendingLessons.length > 0 ? { lessonsApplied: chat.pendingLessons } : {}) });
          }
          chat.streaming = true;
          break;
        }
        case "tool_call":
          items.push({ kind: "tool", uid: nextItemUid(), id: ev.id, name: ev.name, args: ev.args });
          break;
        case "approval_request": {
          const t = findTool(ev.id);
          if (t) {
            const idx = items.indexOf(t);
            items[idx] = { ...t, approvalPending: true };
          } else {
            items.push({ kind: "tool", uid: nextItemUid(), id: ev.id, name: ev.toolCall.name, args: ev.toolCall.args, approvalPending: true });
          }
          break;
        }
        case "approval_resolved": {
          const t = findTool(ev.id);
          if (t) {
            const idx = items.indexOf(t);
            items[idx] = {
              ...t,
              approvalPending: false,
              decision: { decision: ev.decision.decision, auto: ev.decision.auto, ...(ev.decision.reason ? { reason: ev.decision.reason } : {}) },
            };
          }
          break;
        }
        case "tool_result": {
          const t = findTool(ev.id);
          if (t) {
            const idx = items.indexOf(t);
            items[idx] = { ...t, result: ev.result, isError: ev.isError, ...(ev.unconfined ? { unconfined: true } : {}), approvalPending: false };
          }
          break;
        }
        case "diff":
          items.push({ kind: "diff", uid: nextItemUid(), path: ev.path, unified: ev.unified });
          break;
        case "token_usage":
          chat.usage = { in: ev.in, out: ev.out, ...(ev.costUsd !== undefined ? { costUsd: ev.costUsd } : {}) };
          break;
        case "lessons_applied":
          // Item 3: remember the applied lesson ids for this run; the next
          // assistant item (and the live chip) picks them up. The ids are also
          // persisted server-side, so a reload restores the chip from the turn.
          chat.pendingLessons = ev.ids;
          break;
        case "yolo":
          if (yolo.active) return { yolo: { ...yolo, remainingSec: ev.remainingSec }, chats: { ...state.chats, [sessionId]: chat } };
          break;
        case "error":
          // live: true marks an error that just happened in this tab, so the
          // transcript announces it (role="alert"); errors replayed from saved
          // turns (itemsFromTurns) carry no flag and stay silent on load.
          items.push({ kind: "error", uid: nextItemUid(), message: ev.message, live: true });
          chat.streaming = false;
          break;
        case "done": {
          const last = items[items.length - 1];
          if (last && last.kind === "assistant") items[items.length - 1] = { ...last, streaming: false };
          chat.streaming = false;
          // Overhaul G: a run that finished in a tab no pane shows gets the
          // unread dot (cleared when the tab is next shown).
          if (!state.panes.some((p) => p.sessionId === sessionId)) {
            const tabs = markUnread(state.tabs, sessionId);
            if (tabs !== state.tabs) return { tabs, chats: { ...state.chats, [sessionId]: chat } };
          }
          break;
        }
      }
      return { chats: { ...state.chats, [sessionId]: chat } };
    });
  }

  /**
   * Re-read a session's persisted transcript and replace its rendered items.
   * Used on a `resync`, when live events were lost and cannot be replayed; the
   * persisted transcript is authoritative. The subscription (close/ready) is
   * kept. A run still streaming keeps its `streaming` flag so later live events
   * continue to append; anything streamed but not yet persisted before the gap
   * is unrecoverable either way.
   */
  async function reloadTranscript(sessionId: string): Promise<void> {
    let record;
    try {
      record = await api.loadSession(sessionId);
    } catch {
      return; // deleted or unreachable — leave the pane as it is
    }
    // Text queued before the reload belongs to the items being replaced (it
    // was wiped with them before batching, too).
    deltaBatcher.drop(sessionId);
    set((state) => {
      const prev = state.chats[sessionId];
      if (!prev) return {};
      return {
        chats: {
          ...state.chats,
          [sessionId]: { ...prev, items: itemsFromTurns(record.turns), usage: usageFromTurns(record.turns) },
        },
      };
    });
  }

  function ensureStream(sessionId: string): void {
    const existing = get().chats[sessionId];
    if (existing?.close) return;
    // One shared EventSource per tab fans events out to each session's
    // listener; `ready` resolves once the stream is open AND this session is
    // subscribed server-side, so a send never races ahead of its events.
    const sub = subscribeSession(
      sessionId,
      (ev) => applyEvent(sessionId, ev),
      // The server could not replay events this tab missed (buffer overflow,
      // server restart, or the stream was GC'd): reload the transcript.
      () => void reloadTranscript(sessionId),
    );
    set((state) => ({
      chats: {
        ...state.chats,
        [sessionId]: { ...existing, items: existing?.items ?? [], streaming: existing?.streaming ?? false, close: sub.close, ready: sub.ready },
      },
    }));
  }

  /**
   * Overhaul G: rebuild the tab strip from sessionStorage at boot. Only ids
   * the server still lists come back; each is subscribed (background stream)
   * and the active one opens in the first pane. Best-effort: a failure here
   * leaves the strip empty and never blocks the app from loading.
   */
  /**
   * openInPane's second step: load the chat's transcript, then show it in the
   * pane (unless a newer open in that pane took over: then only its tab is
   * added), make it a tab and subscribe it. The box already holds this chat's
   * draft (the first step moved it).
   */
  async function openInPaneLoaded(paneId: string, sessionId: string, startedAt: number): Promise<void> {
    let record: Awaited<ReturnType<typeof api.loadSession>>;
    try {
      record = await api.loadSession(sessionId);
    } catch (err) {
      // It could not be opened: the box goes back to the chat the pane shows.
      settleFailedOpen(paneId, sessionId, false);
      throw err;
    }
    if ((tabClosedAt.get(sessionId) ?? -1) > startedAt) {
      // Its tab was closed while the transcript loaded: it stays closed, and
      // a pane left empty because of it shows another open chat instead.
      const s = get();
      const pane = s.panes.find((p) => p.id === paneId);
      if (!pane || pane.opening !== sessionId) return;
      const taken = shownSessions(s.panes);
      const next = !pane.sessionId ? s.tabs.find((t) => !taken.has(t.id)) : undefined;
      settleFailedOpen(paneId, sessionId, next !== undefined);
      if (next) await get().openInPane(paneId, next.id);
      return;
    }
    // Round S1 (A1): the pane adopts the session's stored provider / model /
    // agent. A field the session does not carry (a session saved before S1)
    // or a provider / agent that no longer exists leaves the pane's own
    // value unchanged — today's behaviour. A stored model is only taken with
    // a provider the pane can use.
    const { providers, agents } = get();
    const meta = record.meta;
    const adopt: Partial<Pane> = {};
    if (meta.provider && providers.includes(meta.provider)) {
      adopt.provider = meta.provider;
      // A session that names a provider but no model gets the Composer's
      // usual preselect (model cleared), not the previous provider's model.
      adopt.model = meta.model;
    }
    if (meta.agent && agents.some((a) => a.name === meta.agent)) adopt.agent = meta.agent;
    let evictedClose: (() => void) | undefined;
    set((state) => {
      // A newer open in this pane wins over this one.
      const target = state.panes.find((p) => p.id === paneId);
      const showHere = target !== undefined && (target.opening === undefined || target.opening === sessionId);
      const panes = state.panes.map((p) => (p.id === paneId && showHere ? { ...withoutOpening(p), ...adopt, sessionId } : p));
      const prev = state.chats[sessionId];
      // Overhaul G: a session still streaming in the background (an open tab)
      // keeps its live items; the saved transcript does not yet hold the
      // in-flight reply, so reloading would drop what has streamed so far.
      // Only for a chat whose history was loaded: a tab restored at boot is
      // subscribed but empty, so it loads (and stays marked streaming).
      const chat: ChatState = prev?.streaming && prev.close && prev.loaded
        ? prev
        : { items: itemsFromTurns(record.turns), streaming: prev?.streaming ?? false, usage: usageFromTurns(record.turns), close: prev?.close, ...(prev?.ready ? { ready: prev.ready } : {}), loaded: true };
      // Overhaul G: the session becomes (or stays) a tab. At the 12-tab cap
      // the least recently seen idle tab not in a pane is evicted (and
      // unsubscribed below); when every tab is busy the cap is exceeded
      // rather than refuse to open what the user asked for.
      const pane = panes.find((p) => p.id === paneId);
      const tab: Tab = { id: sessionId, sessionId, title: meta.title, ...(pane?.provider ? { provider: pane.provider } : {}), unread: false, lastSeenAt: Date.now() };
      const added = addTab(state.tabs, tab, busyTabs({ panes, chats: state.chats }));
      const tabs = markSeen(added.ok ? added.tabs : [...state.tabs, tab], shownSessions(panes), Date.now());
      const chats = { ...state.chats, [sessionId]: chat };
      if (added.ok && added.evicted) {
        deltaBatcher.drop(added.evicted.id);
        evictedClose = chats[added.evicted.id]?.close;
        delete chats[added.evicted.id];
      }
      const activeTabId = panes.find((p) => p.id === state.activePaneId)?.sessionId;
      return { panes, chats, tabs, activeTabId };
    });
    evictedClose?.();
    if (adopt.provider) void get().loadModels(adopt.provider);
    ensureStream(sessionId);
  }

  /**
   * A chat a pane was opening will not be shown (it failed to load, or its
   * tab was closed meanwhile). What was typed for it stays with it, and the
   * box goes back to the chat the pane shows; `clearBox`: the pane opens
   * another chat next, which brings its own draft.
   */
  function settleFailedOpen(paneId: string, sessionId: string, clearBox: boolean): void {
    set((state) => {
      const p = state.panes.find((x) => x.id === paneId);
      if (!p || p.opening !== sessionId) return {};
      if (clearBox) return { drafts: stashDraft(state.drafts, sessionId, p.draft), panes: state.panes.map((x) => (x.id === paneId ? { ...withoutOpening(x), draft: "" } : x)) };
      const moved = switchPaneDraft(state.drafts, sessionId, p.sessionId, p.draft);
      return { drafts: moved.stash, panes: state.panes.map((x) => (x.id === paneId ? { ...withoutOpening(x), draft: moved.box } : x)) };
    });
  }

  /**
   * Chat window UX: + New chat and Fork empty the box for the chat being
   * created at once (the chat the pane showed keeps its draft; text typed
   * into an empty pane comes along), so what is typed while the server
   * creates it is the new chat's. Returns the step that ends the creation:
   * call it with false when the chat could not be created.
   */
  function beginNewChat(paneId: string): (created: boolean) => void {
    const done = trackOpening(paneId);
    let leftDraft = "";
    set((state) => {
      const p = state.panes.find((x) => x.id === paneId);
      if (!p || boxOwner(p) === CREATING_CHAT) return {};
      const owner = boxSession(p);
      if (owner === undefined) return { panes: state.panes.map((x) => (x.id === paneId ? { ...x, opening: CREATING_CHAT } : x)) };
      leftDraft = p.draft;
      return { drafts: stashDraft(state.drafts, owner, p.draft), panes: state.panes.map((x) => (x.id === paneId ? { ...x, opening: CREATING_CHAT, draft: "" } : x)) };
    });
    return (created) => {
      if (!created) {
        // Not created: the box goes back to the chat the pane shows, unless
        // the user already typed something new into it.
        set((state) => {
          const p = state.panes.find((x) => x.id === paneId);
          if (!p || p.opening !== CREATING_CHAT) return {};
          const restore = !p.draft.trim() && p.sessionId !== undefined;
          const drafts = restore ? stashDraft(state.drafts, p.sessionId!, "") : state.drafts;
          return { drafts, panes: state.panes.map((x) => (x.id === paneId ? { ...withoutOpening(x), draft: restore ? leftDraft : x.draft } : x)) };
        });
      }
      done();
    };
  }

  /**
   * Chat window UX: the stashed new-chat draft (text typed into an empty pane)
   * moves into the first empty pane whose box is empty, if there is one.
   */
  function showNewChatDraft(): void {
    set((state) => {
      const text = state.drafts[NEW_CHAT_DRAFT];
      const target = text ? state.panes.find((p) => !p.sessionId && !p.opening && !p.draft.trim()) : undefined;
      if (!text || !target) return {};
      const drafts = { ...state.drafts };
      delete drafts[NEW_CHAT_DRAFT];
      return { drafts, panes: state.panes.map((p) => (p.id === target.id ? { ...p, draft: text } : p)) };
    });
  }

  async function restoreOpenTabs(): Promise<void> {
    const { tabs, active } = restoreTabs(readStoredTabs(browserStorage("session")), get().sessions, Date.now());
    if (tabs.length === 0) return;
    set({ tabs });
    for (const t of tabs) ensureStream(t.sessionId);
    const pane = get().panes[0];
    if (!active || !pane) return;
    try {
      await get().openInPane(pane.id, active);
    } catch {
      get().closeTab(active);
    }
  }

  return {
    ready: false,
    agents: [],
    providers: [],
    modelsByProvider: {},
    modelLists: {},
    pickerPrefs: readPickerPrefs(browserStorage("local")),
    // Stored choice, else prefers-color-scheme, else dark (resolveInitialTheme).
    theme: resolveInitialTheme(browserThemeEnv().storage, browserThemeEnv().prefersDark),
    rainEnabled: readRainEnabled(browserThemeEnv().storage),
    sidebarOpen: false,
    navOpen: false,
    navCollapsed: readNavCollapsed(browserStorage("local")),
    activeProjectKey: readActiveProject(browserStorage("local")),
    projectsError: false,
    projectsBrainError: false,
    layout: 1,
    view: initialView(typeof window === "undefined" ? "" : window.location.search, browserStorage("session")),
    // Wave 9: `?view=panels&app=<id>` opens that App full-page.
    ...initialApp(typeof window === "undefined" ? "" : window.location.search),
    introDismissed: dismissedIntros(browserStorage("local")),
    panes: [newPane()],
    activePaneId: "",
    tabs: [],
    paletteOpen: false,
    settingsOpen: false,
    phonePairPending: false,
    settingsDirty: false,
    budgetPromptDismissed: budgetPromptDismissed(browserStorage("local")),
    setupOpen: false,
    overlayErrors: {},
    automationsOpen: false,
    lessonsOpen: false,
    usageOpen: false,
    sessions: [],
    sessionsLoaded: false,
    chats: {},
    drafts: draftTexts(storedDrafts),
    jobs: [],
    webhooks: [],
    runsByOwner: {},
    lessons: [],
    lessonHealth: [],
    observations: [],
    proposals: [],
    skills: [],
    yolo: { active: false, remainingSec: 0, previousMode: "ask" },

    async bootstrap() {
      const url = new URL(window.location.href);
      const token = url.searchParams.get("token");
      if (token) {
        await login(token);
        url.searchParams.delete("token");
        window.history.replaceState({}, "", url.toString());
      }
      try {
        const [config, agents, providers] = await Promise.all([api.getConfig(), api.getAgents(), api.getProviders()]);
        const defaultAgent = agents[0]?.name;
        const approvalDefault = (config.approvalDefault as ApprovalMode) ?? "ask";
        set((state) => {
          const panes = state.panes.map((p) => ({
            ...p,
            provider: p.provider ?? config.defaultProvider,
            model: p.model ?? config.defaultModel ?? undefined,
            agent: p.agent ?? defaultAgent,
            approvalMode: approvalDefault,
          }));
          return {
            ready: true,
            config,
            agents,
            providers: providers.providers,
            panes,
            activePaneId: panes[0]!.id,
            yolo: { ...state.yolo, previousMode: approvalDefault },
          };
        });
        // S7: the setup wizard opens over the app when setup was never finished.
        void get().loadSetup();
        // The left menu names the active project, so the list is read at start (in the background).
        void get().refreshProjects();
        await get().refreshSessions();
        await get().loadModels(config.defaultProvider);
        // Model picker D9: every other provider's list is read in the
        // background, so switching to it shows its models at once.
        for (const p of providers.providers) if (p !== config.defaultProvider) void get().loadModels(p);
        // A list older than a minute is read again when the window comes back
        // (only the providers a pane uses; the server keeps a CLI's listing).
        if (typeof window.addEventListener === "function") {
          window.addEventListener("focus", () => {
            const used = new Set(get().panes.map((p) => p.provider).filter((p): p is string => Boolean(p)));
            for (const p of used) void get().refreshModels(p, { maxAgeMs: MODEL_LIST_MAX_AGE_MS });
          });
        }
        // Overhaul G: reopen this browser tab's chat tabs (sessionStorage) whose
        // sessions still exist; each is subscribed so it streams in the
        // background, and the active one is shown in the first pane.
        await restoreOpenTabs();
        // Chat window UX: a pane still empty after that shows the draft typed
        // into an empty pane before the reload.
        showNewChatDraft();
        // Subscribe the tab's shared SSE stream to the automations pseudo-session
        // so a run start/finish refreshes the open run-history list.
        subscribeSession(
          AUTOMATION_STREAM,
          (ev) => {
            if (ev.type !== "automation") return;
            const run = ev.run as unknown as AutomationRun;
            void get().loadRuns(run.ownerKind, run.ownerId);
          },
          // Missed automation nudges cannot be replayed: re-read every run
          // history the view has loaded (keys are "<kind>:<id>").
          () => {
            for (const key of Object.keys(get().runsByOwner)) {
              const [kind, id] = key.split(":");
              if ((kind === "job" || kind === "webhook") && id) void get().loadRuns(kind, id);
            }
          },
        );
      } catch (err) {
        set({ ready: true, authError: (err as Error).message });
      }
    },

    setTheme(t) {
      applyTheme(document.documentElement, t);
      // Per-browser persistence; a blocked storage just means it won't stick.
      persistTheme(browserThemeEnv().storage, t);
      set({ theme: t });
    },

    setRainEnabled(on) {
      persistRainEnabled(browserThemeEnv().storage, on);
      set({ rainEnabled: on });
    },

    setSidebarOpen(open) {
      set({ sidebarOpen: open });
    },

    setNavOpen(open) {
      set({ navOpen: open });
    },

    setNavCollapsed(collapsed) {
      persistNavCollapsed(browserStorage("local"), collapsed);
      set({ navCollapsed: collapsed });
    },

    setLayout(n) {
      set((state) => {
        const panes = state.panes.slice(0, n);
        // Chat window UX: a pane that goes away keeps its unsent draft (with
        // its chat, or as the new-chat draft).
        let drafts = state.drafts;
        for (const gone of state.panes.slice(n)) {
          if (gone.draft.trim()) drafts = stashDraft(drafts, boxSession(gone) ?? NEW_CHAT_DRAFT, gone.draft);
        }
        while (panes.length < n) {
          const base = state.config;
          panes.push(
            newPane({
              provider: base?.defaultProvider,
              model: base?.defaultModel ?? undefined,
              agent: state.agents[0]?.name,
              approvalMode: (base?.approvalDefault as ApprovalMode) ?? "ask",
            }),
          );
        }
        const activePaneId = panes.some((p) => p.id === state.activePaneId) ? state.activePaneId : panes[0]!.id;
        return { layout: n, panes, drafts, activePaneId, activeTabId: panes.find((p) => p.id === activePaneId)?.sessionId };
      });
      showNewChatDraft();
    },

    setActivePane(id) {
      set((state) => ({ activePaneId: id, activeTabId: state.panes.find((p) => p.id === id)?.sessionId }));
    },
    setPalette(open) {
      set({ paletteOpen: open });
    },
    setSettings(open) {
      // Closing the dialog with unsaved changes: ask first.
      // (On the Settings page the dialog flag is only dropped, nothing is left, so no question.)
      if (!open && get().settingsOpen && get().view !== "settings" && holdForUnsaved(() => get().setSettings(false))) return;
      set({ settingsOpen: open });
    },
    setSettingsDirty(dirty) {
      // Nothing unsaved any more (saved, or Settings is gone): an open question has nothing to ask.
      if (get().settingsDirty !== dirty) set(dirty ? { settingsDirty: true } : { settingsDirty: false, settingsLeave: undefined });
    },
    settingsLeave: undefined,
    leaveSettings(go) {
      if (!holdForUnsaved(go)) go();
    },
    answerSettingsLeave(leave) {
      const pending = get().settingsLeave;
      if (!pending) return;
      if (!leave) {
        set({ settingsLeave: undefined });
        return;
      }
      // The user agreed to drop the edits: the move itself must not ask again.
      set({ settingsLeave: undefined, settingsDirty: false });
      pending.run();
    },
    openPhonePair() {
      set({ settingsOpen: true, phonePairPending: true });
    },
    clearPhonePairPending() {
      set({ phonePairPending: false });
    },
    openProviderSetup() {
      set({ settingsOpen: true, settingsFocus: "providers" });
    },
    openSettingsAt(section) {
      set({ settingsOpen: true, settingsFocus: section });
    },
    openBudgetSetup() {
      set({ usageFocus: "budget" });
      get().setUsage(true);
    },
    clearOverlayFocus() {
      set({ settingsFocus: undefined, usageFocus: undefined });
    },
    dismissBudgetPrompt() {
      dismissBudgetPrompt(browserStorage("local"));
      set({ budgetPromptDismissed: true });
    },
    async loadSetup() {
      try {
        const status = await api.getSetupStatus();
        const force = new URLSearchParams(window.location.search).get("setup") === "1";
        let later = false;
        try {
          later = browserStorage("session")?.getItem(SETUP_LATER_KEY) === "1";
        } catch {
          /* blocked storage: the wizard just opens */
        }
        set((s) => ({ setupStatus: status, setupOpen: s.setupOpen || force || (!status.complete && !later) }));
      } catch {
        // No status (an older server, a network blip): never block the app on the wizard.
      }
    },
    openSetup() {
      // The wizard closes the Settings dialog: ask first when it holds unsaved changes.
      if (get().settingsOpen && get().view !== "settings" && holdForUnsaved(() => get().openSetup())) return;
      set({ setupOpen: true, settingsOpen: false });
    },
    closeSetup(later = false) {
      if (later) {
        try {
          browserStorage("session")?.setItem(SETUP_LATER_KEY, "1");
        } catch {
          /* blocked storage: it may open again on reload */
        }
      }
      set({ setupOpen: false });
    },
    setAutomations(open) {
      set({ automationsOpen: open });
      if (open) refreshOverlay("automations", get().refreshAutomations);
      else {
        ++overlayRequests.automations;
        setOverlayError("automations");
      }
    },

    setLessons(open) {
      set({ lessonsOpen: open });
      // A freshly opened panel starts with no transfer status line.
      if (open) {
        set({ lessonTransferStatus: undefined });
        refreshOverlay("lessons", get().refreshLessons);
      } else {
        ++overlayRequests.lessons;
        setOverlayError("lessons");
      }
    },

    setUsage(open) {
      set({ usageOpen: open });
      if (open) refreshOverlay("usage", get().refreshUsage);
      else {
        ++overlayRequests.usage;
        setOverlayError("usage");
      }
    },

    setView(v) {
      // Leaving the Settings page with unsaved changes: ask first.
      if (v !== get().view && holdForUnsaved(() => get().setView(v))) return;
      // Remembered per TAB (sessionStorage): a reload returns here, a new tab opens Home.
      rememberView(browserStorage("session"), v);
      // Wave 7: the address bar follows the view (`?view=<id>`, other
      // parameters kept), so the URL a user copies deep-links to it.
      if (typeof window !== "undefined") {
        try {
          window.history.replaceState(window.history.state, "", viewHref(window.location.search, v) + window.location.hash);
        } catch {
          /* a sandboxed frame may refuse; the view still changes */
        }
      }
      set({ view: v, appView: false });
    },

    openPanel(id) {
      rememberView(browserStorage("session"), "panels");
      // Wave 9: leaving an App for the Panels view drops `app=` from the URL,
      // so a reload does not reopen the App full-page.
      if (typeof window !== "undefined") {
        try {
          window.history.replaceState(window.history.state, "", viewHref(window.location.search, "panels") + window.location.hash);
        } catch {
          /* a sandboxed frame may refuse; the panel still opens */
        }
      }
      set({ panelId: id, view: "panels", appView: false });
    },
    openApp(id) {
      rememberView(browserStorage("session"), "panels");
      if (typeof window !== "undefined") {
        try {
          window.history.replaceState(window.history.state, "", appHref(window.location.search, id) + window.location.hash);
        } catch {
          /* a sandboxed frame may refuse; the app still opens */
        }
      }
      set({ panelId: id, view: "panels", appView: true });
    },
    setIntroDismissed(v, dismissed) {
      set({ introDismissed: setIntroDismissed(browserStorage("local"), v, dismissed) });
    },
    restoreIntros() {
      restoreAllIntros(browserStorage("local"));
      set({ introDismissed: [] });
    },
    openBuild(id) {
      // Wave 3: the build viewer is the "Builds" view now.
      if (id) rememberView(browserStorage("session"), "builds");
      set(id ? { ciBuildId: id, view: "builds" } : { ciBuildId: undefined });
    },
    async refreshProjects() {
      try {
        const r = await api.listProjects();
        set({ projects: r.projects, projectsError: false, projectsBrainError: r.brainError });
      } catch {
        // The list could not be read: keep what was there and say so (never an empty list).
        set({ projectsError: true });
      }
    },
    setActiveProject(key) {
      persistActiveProject(browserStorage("local"), key);
      set({ activeProjectKey: key });
    },
    openInFiles(root, path) {
      set({ filesFocus: { root, path } });
      get().setView("files");
    },
    clearFilesFocus() {
      set({ filesFocus: undefined });
    },

    async refreshAutomations() {
      const request = ++overlayRequests.automations;
      const [jobs, webhooks] = await Promise.all([api.listJobs(), api.listWebhooks()]);
      if (request !== overlayRequests.automations) return;
      set({ jobs, webhooks });
      setOverlayError("automations");
    },

    async saveJob(body, id) {
      if (id) await api.updateJob(id, body);
      else await api.createJob(body);
      await get().refreshAutomations();
    },

    async deleteJob(id) {
      await api.deleteJob(id);
      await get().refreshAutomations();
    },

    async runJobNow(id) {
      const run = await api.runJob(id);
      // The run is async server-side; give it a moment then refresh history.
      await get().loadRuns("job", id);
      return run;
    },

    async toggleJob(job, enabled, acknowledgeUnsandboxed) {
      await api.updateJob(job.id, {
        name: job.name,
        prompt: job.prompt,
        ...(job.agent ? { agent: job.agent } : {}),
        ...(job.provider ? { provider: job.provider } : {}),
        ...(job.model ? { model: job.model } : {}),
        schedule: job.schedule,
        approvalMode: job.approvalMode,
        enabled,
        ...(acknowledgeUnsandboxed ? { acknowledgeUnsandboxed: true } : {}),
      });
      await get().refreshAutomations();
    },

    async saveWebhook(body, id) {
      if (id) {
        await api.updateWebhook(id, body);
        await get().refreshAutomations();
        return undefined;
      }
      const { secret } = await api.createWebhook(body);
      await get().refreshAutomations();
      return secret;
    },

    async rotateWebhookSecret(id) {
      const secret = await api.rotateWebhook(id);
      await get().refreshAutomations();
      return secret;
    },

    async deleteWebhook(id) {
      await api.deleteWebhook(id);
      await get().refreshAutomations();
    },

    async loadRuns(ownerKind, id) {
      const runs = ownerKind === "job" ? await api.jobRuns(id) : await api.webhookRuns(id);
      set((state) => ({ runsByOwner: { ...state.runsByOwner, [`${ownerKind}:${id}`]: runs } }));
    },

    async openRunSession(sessionId) {
      // The run's session may be new; refresh the list so it appears, then open
      // it in the active pane (closing Automations so the chat is visible).
      // 24 Oct 2026: also switch to the Chat view. Automations opens as an
      // overlay above whatever view is behind it (usually Work), and the pane
      // only shows inside Chat, so without this the session opened unseen.
      await get().refreshSessions();
      set({ automationsOpen: false });
      if (get().view !== "chat") get().setView("chat");
      await get().openInPane(get().activePaneId, sessionId);
    },

    async refreshLessons() {
      // Item 6: load the lessons and their derived health together, so the
      // "Needs review" list and the per-lesson health chip stay in sync.
      const request = ++overlayRequests.lessons;
      const [lessons, lessonHealth] = await Promise.all([api.listLessons(), api.getLessonsHealth()]);
      if (request !== overlayRequests.lessons) return;
      set({ lessons, lessonHealth });
      setOverlayError("lessons");
    },

    async saveLesson(body, id) {
      if (id) await api.updateLesson(id, body);
      else await api.createLesson(body);
      await get().refreshLessons();
    },

    async confirmLesson(id) {
      await api.confirmLesson(id);
      await get().refreshLessons();
    },

    async contradictLesson(id) {
      await api.contradictLesson(id);
      await get().refreshLessons();
    },

    async deleteLesson(id) {
      await api.deleteLesson(id);
      await get().refreshLessons();
    },

    async exportLessons() {
      return api.exportLessons();
    },

    async importLessons(doc) {
      const result = await api.importLessons(doc);
      // New lessons (and their health) may have landed — refresh the panel.
      await get().refreshLessons();
      return result;
    },

    async previewLessonImport(doc) {
      return api.importLessons(doc, true);
    },

    async activateLesson(id) {
      await api.activateLesson(id);
      await get().refreshLessons();
    },

    async activatePendingLessons() {
      try {
        const lessons = await api.activatePendingLessons();
        await get().refreshLessons();
        // Replace the stale "… not applied until you activate them" import line
        // (set by the Import flow) with a short confirmation naming the count.
        set({ lessonTransferStatus: { ok: true, text: `Activated ${lessons.length} lesson(s).` } });
      } catch (e) {
        // On failure keep an error on the same status line.
        set({ lessonTransferStatus: { ok: false, text: (e as Error).message } });
        throw e;
      }
    },

    setLessonTransferStatus(status) {
      set({ lessonTransferStatus: status });
    },

    async refreshObservations() {
      const observations = await api.listObservations();
      set({ observations });
    },
    async clearObservations() {
      await api.clearObservations();
      await get().refreshObservations();
    },

    async refreshEvolve() {
      // Review round 2: the Accepted skills list is loaded alongside, but a
      // failed /api/skills call must not take the whole Evolve tab down — the
      // config and proposals still show and the last known list is kept.
      const [{ config }, proposals] = await Promise.all([api.getEvolve(), api.listProposals()]);
      set({ evolveConfig: config, proposals });
      try {
        set({ skills: await api.listSkills() });
      } catch (e) {
        console.warn(`[evolve] could not load the skills list: ${(e as Error).message}`);
      }
    },
    async saveEvolveConfig(body) {
      const config = await api.saveEvolveConfig(body);
      set({ evolveConfig: config });
    },
    async runEvolveNow() {
      await api.runEvolve();
      await get().refreshEvolve();
    },
    async acceptProposal(id) {
      await api.acceptProposal(id);
      await get().refreshEvolve();
      await get().refreshLessons();
    },
    async rejectProposal(id) {
      await api.rejectProposal(id);
      await get().refreshEvolve();
    },
    async removeSkill(name) {
      await api.removeSkill(name);
      await get().refreshEvolve();
    },

    async refreshUsage() {
      const request = ++overlayRequests.usage;
      const usageReport = await api.getUsageReport();
      if (request !== overlayRequests.usage) return;
      set({ usageReport });
      setOverlayError("usage");
    },

    async refreshSessions() {
      const sessions = await api.listSessions();
      // Overhaul G: tab titles follow renames (and the server's auto-title).
      set((state) => {
        const byId = new Map(sessions.map((s) => [s.id, s]));
        let changed = false;
        const tabs = state.tabs.map((t) => {
          const title = byId.get(t.id)?.title;
          if (title === undefined || title === t.title) return t;
          changed = true;
          return { ...t, title };
        });
        return changed ? { sessions, sessionsLoaded: true, tabs } : { sessions, sessionsLoaded: true };
      });
    },

    async refreshAgents() {
      const agents = await api.getAgents();
      set({ agents });
    },

    async saveAgent(spec) {
      await api.saveAgent(spec);
      await get().refreshAgents();
    },

    async deleteAgent(name) {
      await api.deleteAgent(name);
      await get().refreshAgents();
    },

    async newSession(paneId) {
      // Round S1 (A1): the new session takes the pane's current provider /
      // model / agent as its own, so it keeps them in whichever pane opens it.
      // Round S2 (#5): the server refuses (400) a provider / agent it does not
      // know, so only one it lists is sent. A pane can hold a stale value (a
      // provider removed since, or the first-run default with no provider
      // configured); the session then simply has none of its own.
      const { panes, providers, agents } = get();
      const pane = panes.find((p) => p.id === paneId);
      const provider = pane?.provider && providers.includes(pane.provider) ? pane.provider : undefined;
      // A chat has no working folder of its own, so a new chat is filed under
      // the active project's KEY (the sidebar groups chats by this field and
      // shows the project's name): a rename keeps the chats, and two projects
      // with one name stay apart.
      const project = activeProjectOf(get().projects ?? [], get().activeProjectKey);
      // Chat window UX: the box is the new chat's from now on (see beginNewChat).
      const finish = beginNewChat(paneId);
      let created = false;
      try {
        const meta = await api.createSession({
          title: "New chat",
          ...(provider ? { provider } : {}),
          ...(provider && pane?.model ? { model: pane.model } : {}),
          ...(pane?.agent && agents.some((a) => a.name === pane.agent) ? { agent: pane.agent } : {}),
          ...(project ? { folder: project.key } : {}),
        });
        created = true;
        await get().refreshSessions();
        await get().openInPane(paneId, meta.id);
      } finally {
        finish(created);
      }
    },

    async openInPane(paneId, sessionId) {
      const startedAt = tabCloseCount;
      // Chat window UX: the box switches to the opened chat's draft at once,
      // while its transcript loads, so what the user types meanwhile is that
      // chat's (and a send from this pane waits for the open; see send).
      set((state) => {
        const p = state.panes.find((x) => x.id === paneId);
        if (!p || boxOwner(p) === sessionId) return {};
        const owner = boxOwner(p);
        // A chat being created (+ New chat) is this one: its box is already this chat's.
        if (owner === CREATING_CHAT) return { panes: state.panes.map((x) => (x.id === paneId ? { ...x, opening: sessionId } : x)) };
        const moved = switchPaneDraft(state.drafts, owner, sessionId, p.draft);
        return { drafts: moved.stash, panes: state.panes.map((x) => (x.id === paneId ? { ...x, opening: sessionId, draft: moved.box } : x)) };
      });
      const done = trackOpening(paneId);
      try {
        await openInPaneLoaded(paneId, sessionId, startedAt);
      } finally {
        done();
      }
    },

    async activateTab(id) {
      const { panes } = get();
      const shown = panes.find((p) => p.id === get().activePaneId && p.sessionId === id) ?? panes.find((p) => p.sessionId === id);
      if (shown) {
        get().setActivePane(shown.id);
        return;
      }
      try {
        await get().openInPane(get().activePaneId, id);
      } catch {
        // The session is gone (deleted elsewhere) or unreachable: drop its tab.
        get().closeTab(id);
      }
    },

    openTab(sessionId) {
      return get().activateTab(sessionId);
    },

    closeTab(id) {
      const state = get();
      if (!state.tabs.some((t) => t.id === id)) return;
      tabClosedAt.set(id, ++tabCloseCount);
      // Text queued for this frame would bring the closed chat's state back.
      deltaBatcher.drop(id);
      // Closing is not deleting: the run (if any) stops updating here and the
      // session is unsubscribed; the server still saves whatever it finishes.
      const close = state.chats[id]?.close;
      // Each pane that showed it falls back to the next open tab not already
      // in another pane (right neighbour first), else becomes empty.
      const taken = shownSessions(state.panes.filter((p) => p.sessionId !== id));
      const fallbacks: { paneId: string; sessionId: string }[] = [];
      for (const p of state.panes) {
        // A pane already switching to another chat needs no fallback.
        if (p.sessionId !== id || (p.opening !== undefined && p.opening !== id)) continue;
        const next = neighbourAfterClose(state.tabs, id, taken);
        if (next) {
          taken.add(next.id);
          fallbacks.push({ paneId: p.id, sessionId: next.id });
        }
      }
      set((s) => {
        const chats = { ...s.chats };
        delete chats[id];
        // Chat window UX: the closed chat keeps its unsent draft. A pane that
        // falls back to a neighbour gets that chat's draft when it opens; one
        // left empty shows the new-chat draft.
        let drafts = s.drafts;
        const panes = s.panes.map((p) => {
          if (p.sessionId !== id) return p;
          // Its box already belongs to the chat it is opening: leave it.
          if (p.opening !== undefined && p.opening !== id) return { ...p, sessionId: undefined };
          if (fallbacks.some((f) => f.paneId === p.id)) {
            drafts = stashDraft(drafts, id, p.draft);
            return { ...p, sessionId: undefined, draft: "" };
          }
          const moved = switchPaneDraft(drafts, id, undefined, p.draft);
          drafts = moved.stash;
          return { ...p, sessionId: undefined, draft: moved.box };
        });
        return { tabs: s.tabs.filter((t) => t.id !== id), chats, panes, drafts, activeTabId: panes.find((p) => p.id === s.activePaneId)?.sessionId };
      });
      close?.();
      for (const f of fallbacks) void get().openInPane(f.paneId, f.sessionId).catch(() => undefined);
    },

    reorderTabs(from, to) {
      set((s) => {
        const tabs = moveTab(s.tabs, from, to);
        return tabs === s.tabs ? {} : { tabs };
      });
    },

    async newTab() {
      if (!tabsHaveRoom(get())) return;
      await get().newSession(get().activePaneId);
    },

    async renameSession(id, title) {
      await api.renameSession(id, title);
      await get().refreshSessions();
    },
    async pinSession(id, pinned) {
      await api.pinSession(id, pinned);
      await get().refreshSessions();
    },
    async forkSession(id) {
      const paneId = get().activePaneId;
      // Chat window UX: the box is the fork's from now on (see beginNewChat).
      const finish = beginNewChat(paneId);
      let created = false;
      try {
        const meta = await api.forkSession(id);
        created = true;
        await get().refreshSessions();
        await get().openInPane(paneId, meta.id);
      } finally {
        finish(created);
      }
    },
    async deleteSession(id) {
      await api.deleteSession(id);
      deltaBatcher.drop(id);
      // Overhaul G: a deleted session's tab goes too (and is unsubscribed).
      const close = get().chats[id]?.close;
      set((state) => {
        // Chat window UX: a deleted chat's unsent draft goes with it; a pane
        // left empty shows the new-chat draft.
        let drafts = stashDraft(state.drafts, id, "");
        const panes = state.panes.map((p) => {
          if (p.sessionId !== id) return p;
          // Its box already belongs to the chat it is opening: leave it.
          if (p.opening !== undefined && p.opening !== id) return { ...p, sessionId: undefined };
          const moved = switchPaneDraft(drafts, id, undefined, "");
          drafts = moved.stash;
          return { ...p, sessionId: undefined, draft: moved.box };
        });
        if (!state.tabs.some((t) => t.id === id)) return { panes, drafts };
        const chats = { ...state.chats };
        delete chats[id];
        return { panes, drafts, chats, tabs: state.tabs.filter((t) => t.id !== id), activeTabId: panes.find((p) => p.id === state.activePaneId)?.sessionId };
      });
      close?.();
      await get().refreshSessions();
    },

    async endSession(id) {
      await api.endSession(id);
      await get().refreshSessions();
    },

    patchPane(paneId, patch) {
      const before = get().panes.find((p) => p.id === paneId);
      set((state) => ({
        panes: state.panes.map((p) => (p.id === paneId ? { ...p, ...patch } : p)),
        // Overhaul G: the tab's engine badge follows the pane's provider.
        ...(patch.provider && before?.sessionId
          ? { tabs: state.tabs.map((t) => (t.id === before.sessionId ? { ...t, provider: patch.provider } : t)) }
          : {}),
      }));
      // Round S1 (A1): a provider / model / agent change in a pane that shows a
      // session is saved ON THAT SESSION, so the session keeps it when another
      // pane opens it. Drafts and approval mode stay pane-only. Best-effort: a
      // failed save leaves the pane as chosen (the send carries it anyway).
      const sessionId = before?.sessionId;
      if (!sessionId || !before) return;
      const settings: { provider?: string; model?: string | null; agent?: string } = {};
      if (patch.provider && patch.provider !== before.provider) {
        settings.provider = patch.provider;
        // A provider switch always sends the model too: null (clear) when the
        // new provider's list has not supplied one yet, so the session never
        // keeps the previous provider's model.
        settings.model = patch.model ?? null;
      } else if ("model" in patch && patch.model !== before.model) {
        settings.model = patch.model ?? null;
      }
      if (patch.agent && patch.agent !== before.agent) settings.agent = patch.agent;
      if (Object.keys(settings).length > 0) void api.setSessionSettings(sessionId, settings).catch(() => undefined);
    },

    async loadModels(provider) {
      if (get().modelLists[provider]?.checkedAt !== undefined) return;
      await get().refreshModels(provider);
    },

    // Always re-fetch (unlike loadModels, which reads once) — used after a
    // provider's connection settings change, when the held list may belong
    // to the old settings, so a failed read does not keep it.
    async reloadModels(provider) {
      await get().refreshModels(provider, { replace: true });
      return get().modelLists[provider]?.models ?? [];
    },

    refreshModels(provider, opts = {}) {
      const held = get().modelLists[provider];
      if (opts.maxAgeMs !== undefined && held?.checkedAt !== undefined && Date.now() - held.checkedAt < opts.maxAgeMs) return Promise.resolve();
      const running = modelRequests.get(provider);
      if (running) return running;
      set((state) => ({ modelLists: { ...state.modelLists, [provider]: { ...(state.modelLists[provider] ?? EMPTY_MODEL_LIST), loading: true } } }));
      const read = (async () => {
        let res: ModelListResponse;
        try {
          res = await api.getModelList(provider);
        } catch (err) {
          // An unknown provider (400) or a request that never arrived.
          res = { models: [], status: "error", detail: (err as Error).message || "The model list could not be read." };
        }
        set((state) => {
          const next = nextModelList(state.modelLists[provider], res, Date.now(), opts.replace === true);
          return {
            modelLists: { ...state.modelLists, [provider]: next },
            modelsByProvider: { ...state.modelsByProvider, [provider]: next.models },
          };
        });
      })().finally(() => modelRequests.delete(provider));
      modelRequests.set(provider, read);
      return read;
    },

    selectModel(paneId, provider, model) {
      const { panes, agents, config } = get();
      const pane = panes.find((p) => p.id === paneId);
      if (!pane) return {};
      const agent = agentForProvider(agents, config?.providers[provider], pane.agent);
      get().patchPane(paneId, { provider, model, ...(agent !== pane.agent ? { agent } : {}) });
      const pickerPrefs = recordPick(get().pickerPrefs, { provider, model });
      writePickerPrefs(browserStorage("local"), pickerPrefs);
      set({ pickerPrefs });
      if (provider !== pane.provider) void get().loadModels(provider);
      if (agent && agent !== pane.agent) return { agentSwitched: agent };
      // No unrestricted agent to move to: say which agent cannot run here.
      const spec = agents.find((a) => a.name === agent);
      const pc = config?.providers[provider];
      return pc?.type === "cli" && spec && agentLimitsTools(spec) ? { agentBlocked: spec.name } : {};
    },

    pickAgent(paneId, name) {
      const { panes, agents, config, modelsByProvider, pickerPrefs } = get();
      const pane = panes.find((p) => p.id === paneId);
      const spec = agents.find((a) => a.name === name);
      if (!pane || !spec) return;
      const patch: Partial<Pane> = { agent: name };
      // AgentSpec.provider / .model: the agent's own run settings, when it names them.
      const own = spec.provider && config?.providers[spec.provider] ? spec.provider : undefined;
      if (own && own !== pane.provider) patch.provider = own;
      if (spec.model) patch.model = spec.model;
      else if (patch.provider) {
        patch.model = pickModelForProvider(patch.provider, config?.defaultProvider, config?.defaultModel, modelsByProvider[patch.provider], pickerPrefs.lastUsed[patch.provider]);
      }
      get().patchPane(paneId, patch);
      if (patch.provider) void get().loadModels(patch.provider);
    },

    toggleFavouriteModel(provider, model) {
      const pickerPrefs = toggleFavourite(get().pickerPrefs, { provider, model });
      writePickerPrefs(browserStorage("local"), pickerPrefs);
      set({ pickerPrefs });
    },

    async setDefaultModel(provider, model) {
      const config = get().config;
      if (!config) return;
      await get().saveConfig(defaultModelSaveBody(config, provider, model));
    },

    async saveConfig(body) {
      const { config } = await api.saveConfig(body);
      set((state) => {
        // A provider's settings may have changed: each held list is read
        // again the next time it is wanted, and a removed provider's is dropped.
        const modelLists: Record<string, ModelListState> = {};
        for (const [name, list] of Object.entries(state.modelLists)) {
          if (!config.providers[name]) continue;
          const { checkedAt: _read, ...rest } = list;
          modelLists[name] = rest;
        }
        return {
          config,
          providers: Object.keys(config.providers),
          modelLists,
          // If a pane pointed at a provider that no longer exists, fall back to
          // the (possibly new) default so the composer stays usable.
          panes: state.panes.map((p) => ({
            ...p,
            provider: p.provider && config.providers[p.provider] ? p.provider : config.defaultProvider,
          })),
        };
      });
      if (config.providers[config.defaultProvider]) await get().reloadModels(config.defaultProvider);
    },

    async refreshConfig() {
      const config = await api.getConfig();
      set((state) => ({
        config,
        providers: Object.keys(config.providers),
        // Same fallback as saveConfig: a pane on a removed provider moves to the default.
        panes: state.panes.map((p) => ({
          ...p,
          provider: p.provider && config.providers[p.provider] ? p.provider : config.defaultProvider,
        })),
      }));
    },

    testProvider(name, provider) {
      return api.testProvider(name, provider);
    },

    async send(paneId, text, images) {
      const trimmed = text.trim();
      const pics = images ?? [];
      // A picture on its own is a message too.
      if (!trimmed && pics.length === 0) return "empty";
      if (!get().panes.some((p) => p.id === paneId)) return "empty";
      // Chat window UX: one send at a time per pane, and never over a reply
      // that is still running (the server refuses it with 409, which used to
      // lose the text and split the running reply in two).
      if (sendsInFlight.has(paneId)) return "busy";
      sendsInFlight.add(paneId);
      try {
        // A chat still opening in this pane (a tab just picked, + New chat)
        // is the one this message was typed for: wait until it is shown. If
        // it could not be opened, the text stays with that chat's draft and
        // nothing is sent to the chat the pane falls back to.
        const opening = openingPanes.get(paneId);
        if (opening) {
          const typedInBox = get().panes.find((p) => p.id === paneId)?.draft.trim() === trimmed;
          await opening;
          const now = get().panes.find((p) => p.id === paneId);
          if (typedInBox && now?.draft.trim() !== trimmed) return "failed";
        }
        const first = get().panes.find((p) => p.id === paneId);
        if (!first) return "empty";
        if (first.sessionId && get().chats[first.sessionId]?.streaming) return "busy";
        // The box empties at once, so a quick second Enter has nothing to send,
        // and gets the text back if the send fails (unless something new was
        // typed meanwhile). Retry sends an older message and leaves the box alone.
        const fromBox = first.draft.trim() === trimmed;
        const restoreDraft = (): void => {
          if (!fromBox) return;
          set((state) => ({ panes: state.panes.map((p) => (p.id === paneId && !p.draft.trim() ? { ...p, draft: text } : p)) }));
        };
        if (fromBox) set((state) => ({ panes: state.panes.map((p) => (p.id === paneId ? { ...p, draft: "" } : p)) }));
        let pane = first;
        if (!pane.sessionId) {
          try {
            await get().newSession(paneId);
          } catch (err) {
            restoreDraft();
            throw err;
          }
          pane = get().panes.find((p) => p.id === paneId) ?? pane;
        }
        const sessionId = pane.sessionId;
        if (!sessionId) {
          restoreDraft();
          return "failed";
        }
        ensureStream(sessionId);
        // Wait (bounded) for the SSE connection so we don't miss early events.
        const ready = get().chats[sessionId]?.ready;
        if (ready) await Promise.race([ready, new Promise<void>((r) => setTimeout(r, 2000))]);
        const userItem: ChatItem = { kind: "user", uid: nextItemUid(), text: trimmed, ...(pics.length > 0 ? { images: pics.length } : {}), at: Date.now() };
        set((state) => {
          const chat = state.chats[sessionId] ?? { items: [], streaming: false };
          return { chats: { ...state.chats, [sessionId]: { ...chat, items: [...chat.items, userItem], streaming: true } } };
        });
        try {
          await api.send({
            session: sessionId,
            content: trimmed,
            ...(pics.length > 0 ? { images: pics } : {}),
            ...(pane.agent ? { agent: pane.agent } : {}),
            ...(pane.provider ? { provider: pane.provider } : {}),
            ...(pane.model ? { model: pane.model } : {}),
            approvalMode: get().yolo.active ? "yolo" : pane.approvalMode,
          });
          return "sent";
        } catch (err) {
          // The server never took the message: its bubble goes, the text goes
          // back in the box, and an error card says why. The card keeps the
          // text, so its Retry sends exactly what failed.
          const message = (err as Error).message;
          set((state) => {
            const chat = state.chats[sessionId];
            if (!chat) return {};
            const items: ChatItem[] = [...chat.items.filter((i) => i !== userItem), { kind: "error", uid: nextItemUid(), message, live: true, unsent: trimmed }];
            return { chats: { ...state.chats, [sessionId]: { ...chat, items, streaming: false } } };
          });
          restoreDraft();
          return "failed";
        }
      } finally {
        sendsInFlight.delete(paneId);
      }
    },

    async stop(paneId) {
      const pane = get().panes.find((p) => p.id === paneId);
      if (!pane?.sessionId) return;
      const sessionId = pane.sessionId;
      try {
        await api.cancelChat(sessionId);
        applyEvent(sessionId, { type: "done" });
      } catch (err) {
        const message = `Stop failed: ${(err as Error).message}. The run may still be active.`;
        set((state) => {
          const chat = state.chats[sessionId];
          if (!chat) return {};
          return { chats: { ...state.chats, [sessionId]: { ...chat, items: [...chat.items, { kind: "error", uid: nextItemUid(), message }] } } };
        });
      }
    },

    async retryLast(paneId) {
      const pane = get().panes.find((p) => p.id === paneId);
      if (!pane?.sessionId) return;
      const items = get().chats[pane.sessionId]?.items ?? [];
      // A message the server never took (its bubble was removed) is the one
      // to retry; otherwise the last message that was sent.
      const last = items[items.length - 1];
      if (last?.kind === "error" && last.unsent) {
        await get().send(paneId, last.unsent);
        return;
      }
      const lastUser = [...items].reverse().find((i) => i.kind === "user") as { text: string } | undefined;
      if (lastUser) await get().send(paneId, lastUser.text);
    },

    async resolveApproval(sessionId, id, decision, editedArgs) {
      set((state) => {
        const chat = state.chats[sessionId];
        if (!chat) return {};
        const items = chat.items.map((i) => (i.kind === "tool" && i.id === id ? { ...i, approvalPending: false } : i));
        return { chats: { ...state.chats, [sessionId]: { ...chat, items } } };
      });
      await api.resolveApproval(id, decision, editedArgs);
    },

    async activateYolo(durationSec) {
      const pane = get().panes.find((p) => p.id === get().activePaneId);
      const previousMode = (pane?.approvalMode ?? get().config?.approvalDefault ?? "ask") as ApprovalMode;
      await api.yolo("activate", { durationSec, previousMode });
      if (yoloTimer) clearInterval(yoloTimer);
      set((state) => ({
        yolo: { active: true, remainingSec: durationSec, previousMode },
        panes: state.panes.map((p) => ({ ...p, approvalMode: "yolo" as ApprovalMode })),
      }));
      yoloTimer = setInterval(() => {
        const y = get().yolo;
        const remainingSec = y.remainingSec - 1;
        if (remainingSec <= 0) void get().stopYolo();
        else set({ yolo: { ...y, remainingSec } });
      }, 1000);
    },

    async stopYolo() {
      if (yoloTimer) {
        clearInterval(yoloTimer);
        yoloTimer = undefined;
      }
      const previousMode = get().yolo.previousMode;
      try {
        await api.yolo("stop");
      } catch {
        /* best-effort; local revert still happens */
      }
      set((state) => ({
        yolo: { active: false, remainingSec: 0, previousMode },
        panes: state.panes.map((p) => (p.approvalMode === "yolo" ? { ...p, approvalMode: previousMode } : p)),
      }));
    },

    async optimizeDraft(paneId) {
      const pane = get().panes.find((p) => p.id === paneId);
      if (!pane || !pane.draft.trim()) return;
      const result = await api.optimize({
        prompt: pane.draft,
        ...(pane.provider ? { provider: pane.provider } : {}),
        ...(pane.model ? { model: pane.model } : {}),
      });
      set({ optimizeModal: { paneId, original: pane.draft, result } });
    },

    acceptOptimized() {
      const modal = get().optimizeModal;
      if (!modal) return;
      set((state) => ({
        panes: state.panes.map((p) => (p.id === modal.paneId ? { ...p, draft: modal.result.optimized } : p)),
        optimizeModal: undefined,
      }));
    },

    closeOptimize() {
      set({ optimizeModal: undefined });
    },
  };
});

// Overhaul G: keep this browser tab's open chat tabs (ids, order, active) in
// sessionStorage, so a reload reopens them (bootstrap -> restoreOpenTabs).
// Written only after bootstrap, so the empty boot state never wipes the saved
// list before it is read.
useStore.subscribe((state, prev) => {
  if (!state.ready) return;
  if (state.tabs === prev.tabs && state.activeTabId === prev.activeTabId) return;
  persistTabs(browserStorage("session"), state.tabs, state.activeTabId);
});

// Chat window UX: keep every unsent draft (the stash plus each pane's box) in
// this browser's localStorage, so a draft survives a reload. Also only after
// bootstrap, for the same reason as the tabs above.
useStore.subscribe((state, prev) => {
  if (!state.ready) return;
  if (state.panes === prev.panes && state.drafts === prev.drafts) return;
  scheduleDraftSave(collectDraftTexts(state.drafts, state.panes));
});
