/**
 * web/src/api/client.ts — the single HTTP/SSE client for the Vault Studio API.
 *
 * Auth is a same-origin cookie set by GET /login?token=<token>. Every request
 * uses credentials:"include" so the cookie travels; EventSource is same-origin
 * so it sends the cookie too. The token value itself is never read by JS (the
 * cookie is HttpOnly) — the SPA only ever presents it once, via the login URL.
 * (A phone signs in via a one-time pairing link instead — /pair?code=, qr-pair.)
 */
import type {
  AgentSpec,
  BudgetConfig,
  BudgetStatus,
  CalendarConfig,
  CalendarWeek,
  CatalogEntry,
  CliPanelConfig,
  CliRunEvent,
  CliRunSummary,
  CliShellApproval,
  DailySplitResult,
  DigestId,
  DigestsConfig,
  HealthConfig,
  HealthReport,
  QuickNoteResult,
  ServiceEntry,
  ServiceView,
  ServiceList,
  MeetingBrief,
  MemoryItem,
  MemoryKind,
  ScheduleConfig,
  SessionHistoryRow,
  SessionsHistoryCalendar,
  AutomationJob,
  AutomationJobKind,
  AutomationRun,
  BacklogItem,
  BrainSearchHit,
  BrainSnapshot,
  BriefConfig,
  BriefListView,
  BriefProfile,
  BriefSection,
  BriefPendingSend,
  BriefRecord,
  Build,
  BuildEvent,
  BuildProject,
  CreateSpecInput,
  Spec,
  SpecDetail,
  SpecDoc,
  CaptureCandidate,
  CaptureStatus,
  CliStatus,
  CommandCentreSnapshot,
  DeckPreset,
  EnginePreflight,
  EvolveConfig,
  EvolveProposal,
  InboxItem,
  InsightsReport,
  Lesson,
  LessonHealth,
  LessonExport,
  LessonImportResult,
  LessonScope,
  LessonSource,
  McpConnectResult,
  McpImportResult,
  McpImportSource,
  McpPreset,
  McpServerPublic,
  McpTestResult,
  Model,
  ModelListResponse,
  ModelPrice,
  Observation,
  PipelineSnapshot,
  PipelineTraceLine,
  ProjectTemplate,
  RunRecord,
  SavedCommandRunResult,
  SavedCommandView,
  SavedCommandList,
  Schedule,
  SessionArtifact,
  SessionMeta,
  SessionRecord,
  SkillListing,
  SkillImportPreview,
  SkillImportResult,
  SseEvent,
  UnattendedApprovalMode,
  UsageReport,
  UserscriptInfo,
  UserscriptPack,
  UserscriptPackImportResult,
  Webhook,
  CaptureExport,
  CaptureImportResult,
  FileEntry,
  ArtifactItem,
  ArtifactKind,
  FilePreview,
  FileRoot,
  FoldersSaveResult,
  FsDirsResponse,
  FsInsideResponse,
  RootStatus,
  SetupStatus,
  SlackerAnalysis,
  SlackerRecipeSummary,
  SlackerRunEvent,
  SlackerRunRecord,
  SlackerRunSummary,
  SlackerSettingsView,
  SlackerStatus,
} from "@shared/types";
import type { CommConnectorServer, CommDraft, CommInbox, CommOutbox, CommOutboxStatus, CommPendingSend, CommSource, CommStatus, TriagePreview, TriageRule } from "@shared/communications";
import type { DesktopAppId, DesktopAppList, DockGeometry, DockMode, DockSessionView } from "@shared/desktop-apps";
import type { InboxSetupView, SetupAction, SetupActionResult } from "@shared/inbox-setup";
import type { HubAddSourceBody, HubDraft, HubDraftDetail, HubNotifyTestResult, HubPendingSend, HubRemindersView, HubRuleInput, HubSourceStatus, HubSyncResponse, HubView } from "@shared/calendar-hub";
import type { HubDraftTemplate, HubLayer, HubRule } from "@shared/types";
import { SseEnvelopeSchema } from "@shared/types";
import type { BedrockAuthMode, BedrockErrorCode } from "@shared/bedrock";
import type { StudioProject } from "@shared/projects";
import type { SlackerCheckResult } from "@shared/slacker-setup";
import { splitCaptureImport, sumImportResults } from "../lib/capture";
import { readNdjson } from "../lib/wave6";

export interface ProviderPublic {
  type: string;
  region?: string;
  profile?: string;
  roleArn?: string;
  endpoint?: string;
  baseURL?: string;
  /** True when an API key is stored for this provider (the value is never sent). */
  hasApiKey: boolean;
  /** type "bedrock": which sign-in is in use (a mode word; credentials are never sent). */
  bedrockAuth?: BedrockAuthMode;
  /** type "cli": which agent CLI serves this provider. */
  cli?: string;
  /** W1-B: "cli-toggle" when Settings > Agent CLIs "Use for chat" created this entry. */
  managed?: string;
  /** type "cli" (two accounts for one CLI): this entry's own program and config folder. */
  binaryPath?: string;
  configDir?: string;
}

/** POST /api/cli/:id body (W1-B: chat toggle, own-config opt-in, kiro agent). */
export interface CliSaveBody {
  binaryPath?: string | null;
  engineEnabled?: boolean;
  chatEnabled?: boolean;
  useOwnConfig?: boolean;
  agentName?: string | null;
}

/** One CLI's settings as GET /api/config reports them (names / flags only). */
export interface CliToolPublic {
  binaryPath?: string;
  engineEnabled?: boolean;
  chatEnabled?: boolean;
  useOwnConfig?: boolean;
  agentName?: string;
}

/** What the recorder may record (the flat capture rule fields in the config). */
export interface CaptureRulesFields {
  denyHosts: string[];
  siteMode?: "all" | "only";
  allowHosts?: string[];
  denyCategories?: string[];
  desktopApps?: boolean;
  appDetail?: "kind" | "program";
  skipAppKinds?: string[];
  denyApps?: string[];
  /** Sites whose full host and page names are kept ("example.com" = it and its subdomains, ".example.com" = subdomains only). */
  detailHosts?: string[];
}
/** GET /api/capture/rules: the current rules plus what the editor needs to offer. */
export interface CaptureRulesInfo extends Required<CaptureRulesFields> {
  builtInDenyHosts: string[];
  categories: { id: string; label: string; hosts: string[] }[];
  appKinds: string[];
  seen: { tool: string; count: number }[];
  /** Stored events the CURRENT rules refuse (exact). */
  refusedEvents?: number;
}

export interface PublicConfig {
  providers: Record<string, ProviderPublic>;
  defaultProvider: string;
  defaultModel: string | null;
  approvalDefault: string;
  bindHost: string;
  port: number;
  allowRemote: boolean;
  workspaceRoots: string[];
  yolo: { durations: number[]; defaultDuration: number };
  /** Optional per-model prices (item 8); keyed by model id. */
  modelPrices?: Record<string, ModelPrice>;
  /** Phase 3 item 5: the global kill switch (automations paused, new builds refused). */
  killSwitch?: boolean;
  /** Agent-CLI settings (item 4; W1-B chat toggle + own-config opt-in). No secrets. */
  cliTools?: Record<string, CliToolPublic>;
  /** Wave 1 (#2): the Home greeting's name; null = unset (the default). */
  displayName?: string | null;
  /** Wave 1 (#2): IANA zone for the greeting and "today"; null = the browser's zone. */
  timezone?: string | null;
  /** Wave 1 (F2): the notes vault; null = unset (the default). */
  vault?: { root: string; dailyDir: string } | null;
  /** Wave 1 (#1): automation job ids run once per browser session when the intro runs. */
  intro?: { runAutomations: string[] };
  /** Wave 2 (#3): the Morning brief settings (server/tool/channel names; no secrets). null = unset. */
  brief?: BriefConfig | null;
  /** Wave 2 (#5): Vault Brain roots. */
  brain?: { roots: string[] };
  /** Wave 3 (#10a): capture settings (off by default). */
  capture?: CaptureRulesFields & { enabled: boolean; retentionDays: number; hourlyRate?: number };
  /** Wave 3 (#11): which assistant histories Insights reads. */
  insights?: { sources: string[] };
  /** Wave 4 (#6): the repos the Command Centre's sync card reads. */
  sync?: { repos: string[] };
  /** Wave 5: the work schedule (#12, #13), calendar MCP (#13) and usage budget (#17). */
  schedule?: ScheduleConfig;
  calendar?: CalendarConfig | null;
  budget?: BudgetConfig;
  /** Wave 6: the Health probe list (#18) and the CLI panel settings (#20). */
  health?: HealthConfig;
  cliPanel?: CliPanelConfig;
  /** Wave 7 (#16): the digests' folder and Slack read source. */
  digests?: DigestsConfig;
  /** Overhaul W3-H: session retention in days (0 = keep forever). */
  retention?: { sessionsDays: number };
  /** True on first run / misconfig: no usable provider — show a setup prompt. */
  needsSetup: boolean;
}

/** Wave 1: the body of POST /api/config/home. A key left out is unchanged; null clears it. */
export interface HomeSettingsBody {
  displayName?: string | null;
  timezone?: string | null;
  vault?: { root: string; dailyDir?: string } | null;
  intro?: { runAutomations: string[] };
  /** Wave 2. */
  brief?: BriefConfig | null;
  brain?: { roots: string[] };
  /** Wave 5. */
  schedule?: ScheduleConfig;
  calendar?: CalendarConfig | null;
  /** Wave 6. */
  health?: HealthConfig;
  cliPanel?: CliPanelConfig;
  /** Wave 7. */
  digests?: DigestsConfig;
  /** Overhaul W3-H: session retention (capture is saved via saveCapture). */
  retention?: { sessionsDays: number };
}

/** Overhaul W3-H: GET /api/server-info (the cron zone and the data home, user home shown as ~). */
export interface ServerInfo {
  timeZone: string;
  dataHome: string;
}

/** Wave 2 (#3): GET /api/brief, with "no brief yet" as a value rather than an error. */
export type BriefView =
  | { kind: "run"; date: string; markdown: string; record: BriefRecord; send: { enabled: boolean; channel?: string } }
  | { kind: "file"; date: string; markdown: string; file: string; send: { enabled: boolean; channel?: string } }
  | { kind: "none"; date: string; configured: boolean; reason: string; error: string };

/** Wave 2 (#3): one built-in automation template. Wave 7 (#16) adds the digests. */
export interface AutomationTemplate {
  id: string;
  name: string;
  kind: AutomationJobKind;
  /** digest templates: which digest the job runs. */
  digest?: DigestId;
  description: string;
  approvalMode: UnattendedApprovalMode;
  schedule: Schedule;
}

/** Wave 1: one plugin in GET /api/plugins. */
export interface PluginInfo {
  id: string;
  title: string;
  hasPanel: boolean;
  source: "builtin" | "home";
  /** Wave 9: whether GET /api/plugins/:id/summary answers. Absent from an older server. */
  hasSummary?: boolean;
  /** Wave 9: present when the plugin is listed in the Apps group. */
  nav?: { section: "Apps"; icon?: string; order?: number };
}

/** Wave 9: GET /api/plugins/:id/summary (a failing hook already arrives as state "error"). */
export interface PluginSummary {
  state: "ok" | "warn" | "off" | "error";
  headline: string;
  detail?: string;
}

/** Wave 1 (F2): GET /api/notes/daily, with the two expected misses as values rather than errors. */
export type DailyNote =
  | { kind: "note"; date: string; file: string; markdown: string; sections: { level: number; title: string; body: string }[] }
  | { kind: "no-vault"; date: string }
  | { kind: "no-note"; date: string };

/** A provider entry as sent back to the server (apiKey optional, routed to the secret store). */
export interface ProviderInput {
  type: string;
  region?: string;
  profile?: string;
  roleArn?: string;
  endpoint?: string;
  baseURL?: string;
  /** type "cli": which agent CLI (claude | antigravity | codex | kiro). */
  cli?: string;
  /**
   * type "cli" (two accounts for one CLI): run this entry with its own program
   * and/or its own config folder (CLAUDE_CONFIG_DIR / CODEX_HOME for Claude
   * Code / Codex CLI). Blank = the shared Agent CLIs settings.
   */
  binaryPath?: string;
  configDir?: string;
  /** Omit or send the mask to keep the stored key; "" clears it; else replaces. */
  apiKey?: string;
}

/** The editable config payload POSTed to /api/config. */
export interface SaveConfigBody {
  providers: Record<string, ProviderInput>;
  defaultProvider: string;
  defaultModel?: string;
  approvalDefault: string;
  bindHost?: string;
  port?: number;
  allowRemote?: boolean;
  workspaceRoots?: string[];
  yolo?: { durations: number[]; defaultDuration: number };
  /** Optional per-model prices (item 8); keyed by model id. */
  modelPrices?: Record<string, ModelPrice>;
}

export interface TestConnectionResult {
  ok: boolean;
  models?: Model[];
  error?: string;
  /** A cli entry: the install + sign-in probe result for THIS entry's program / config folder. */
  detail?: string;
  /** A failed Bedrock test: why, as a code the sign-in card turns into one line and one fix. */
  code?: BedrockErrorCode;
}

/** What the Bedrock sign-in card sends to store (PUT /api/providers/:name/bedrock-credentials). */
export type BedrockCredentialsInput =
  | { mode: "keys"; accessKeyId: string; secretAccessKey: string; sessionToken?: string }
  | { mode: "bearer"; apiKey: string };

/** POST /api/providers/test-chat (server/tools-status.ts chatProbe). */
export interface ChatProbeResult {
  ok: boolean;
  reply?: string;
  usage?: { in: number; out: number };
  error?: string;
  ms: number;
  /** A failed prompt through a Bedrock provider: why, as a code. */
  code?: BedrockErrorCode;
}

/** GET /api/tools/aws (server/tools-status.ts awsStatus). */
export interface AwsStatus {
  cli: { installed: boolean; version?: string; error?: string };
  configFile: "found" | "missing" | "unreadable";
  profiles: string[];
  /** Each profile's configured region, when it has one. */
  regions?: Record<string, string>;
}

/** GET /api/update: never downloads; only says whether a newer version exists. */
export interface UpdateView {
  current: string;
  configured: boolean;
  latest?: string;
  available?: boolean;
  downloadUrl?: string;
  notes?: string;
  error?: string;
}

export interface OptimizeResult {
  optimized: string;
  changed: boolean;
  reasons: string[];
  clarityScore: number;
}

/** Fired on window when the server cannot be reached ("down") or answers again ("up"). */
export const SERVER_REACHABLE_EVENT = "vs-server-reachable";
let serverDown = false;
function setServerDown(down: boolean): void {
  if (down === serverDown) return;
  serverDown = down;
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(SERVER_REACHABLE_EVENT, { detail: { down } }));
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      credentials: "include",
      headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
      ...init,
    });
  } catch (err) {
    // A network failure (not an HTTP error): Studio stopped or restarted.
    if (!(init?.signal?.aborted)) setServerDown(true);
    throw err;
  }
  setServerDown(false);
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      const body = (await res.json()) as { error?: string; message?: string };
      // Wave 5 (#17): a budget refusal carries its reason in `message`.
      if (body.error === "budget_blocked" && body.message) message = `budget_blocked: ${body.message}`;
      else if (body.error) message = body.error;
    } catch {
      /* non-JSON body; keep the status line */
    }
    throw new ApiError(res.status, message);
  }
  // Some endpoints (DELETE/ok) return small JSON; DELETE /api/specs/:id returns 204 with no body.
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Exchange a token (from the ?token= query) for the auth cookie. */
export async function login(token: string): Promise<boolean> {
  const res = await fetch(`/login?token=${encodeURIComponent(token)}`, { credentials: "include" });
  return res.ok;
}

/**
 * qr-pair: a one-time phone-pairing code. `url` is what the QR encodes; it
 * carries only the code (never the login token). Never log or persist it.
 */
export interface PairCode {
  code: string;
  url: string;
  /** Server clock, ms since epoch. */
  expiresAt: number;
  /** Lifetime as issued (ms) — the countdown uses this, so client/server clock skew does not matter. */
  expiresInMs: number;
}

/** S5: one paired device as GET /api/auth/devices lists it (never a token). */
export interface PairedDevice {
  id: string;
  name: string;
  userAgent: string;
  /** ms since epoch. */
  createdAt: number;
  lastSeen: number;
}

/**
 * S5: sign this browser out — POST /logout expires the sign-in cookie (and
 * revokes this device when it is a paired phone) — then go to the sign-in
 * page. When the POST does not succeed (a dev-server origin the server does
 * not list, a network blip) the page navigates to GET /logout instead, which
 * does the same work as a same-origin navigation and lands on /login, so
 * "Log out" never leaves the browser signed in.
 */
export async function logOut(): Promise<void> {
  let ok = false;
  try {
    const res = await fetch("/logout", { method: "POST", credentials: "include", headers: { accept: "application/json" } });
    ok = res.ok;
  } catch {
    ok = false;
  }
  window.location.assign(ok ? "/login" : "/logout");
}

/** When this page sends a request, in ms on a clock that every Studio page on this computer shares (see SentAtSchema). */
function sentAt(): number {
  return performance.timeOrigin + performance.now();
}

export const api = {
  /** qr-pair: mint a one-time phone-pairing code (Settings > Log in my phone). */
  createPairCode: () => req<PairCode>("/api/pair", { method: "POST" }),
  /** S5: the paired devices (`current` = this browser when it is one of them). */
  listDevices: () => req<{ devices: PairedDevice[]; current: string | null }>("/api/auth/devices"),
  /** S5: revoke a paired device; its next request is refused. */
  revokeDevice: (id: string) => req<{ ok: boolean }>(`/api/auth/devices/${encodeURIComponent(id)}`, { method: "DELETE" }),
  getConfig: () => req<PublicConfig>("/api/config"),
  /** Overhaul W3-H: the server's cron zone and data home. */
  getServerInfo: () => req<ServerInfo>("/api/server-info"),
  /** S7: whether the setup wizard was finished, and each step's state (`probeCli` also runs each CLI's login check). */
  getSetupStatus: (probeCli = false) => req<SetupStatus>(`/api/setup/status${probeCli ? "?cli=1" : ""}`),
  /** S7: mark the setup wizard finished (<home>/setup.json). */
  completeSetup: () => req<SetupStatus>("/api/setup/complete", { method: "POST", body: "{}" }),
  /** The wizard's step 5: record that the user chose a safety level. */
  markSafetyChosen: () => req<SetupStatus>("/api/setup/safety", { method: "POST", body: "{}" }),
  saveConfig: (body: SaveConfigBody) =>
    req<{ ok: boolean; config: PublicConfig }>("/api/config", { method: "POST", body: JSON.stringify(body) }),
  testProvider: (name: string, provider?: ProviderInput) =>
    req<TestConnectionResult>("/api/providers/test", {
      method: "POST",
      body: JSON.stringify({ name, ...(provider ? { provider } : {}) }),
    }),
  /** One REAL short prompt through a SAVED provider (may cost money; the UI asks first). */
  testProviderChat: (name: string, model: string) =>
    req<ChatProbeResult>("/api/providers/test-chat", { method: "POST", body: JSON.stringify({ name, model }) }),
  /** AWS CLI on PATH + profile NAMES from the AWS config file (no values). */
  getAwsStatus: () => req<AwsStatus>("/api/tools/aws"),
  checkUpdate: () => req<UpdateView>("/api/update"),
  /** Opens the AWS sign-in (aws sso login or aws configure) in a window on this computer. Sends no credentials. */
  awsLogin: (profile?: string, browser = false) =>
    // `opened: false`: no window could be opened on this computer; `command` is what to run in a terminal.
    req<{ ok: boolean; opened?: boolean; command?: string }>("/api/tools/aws/login", {
      method: "POST",
      // `browser`: ask for the browser sign-in (aws login) rather than aws configure.
      body: JSON.stringify({ ...(profile ? { profile } : {}), ...(browser ? { browser: true } : {}) }),
    }),
  /** Bedrock card: store pasted access keys or a Bedrock API key (private secrets file; never echoed back). */
  saveBedrockCredentials: (name: string, creds: BedrockCredentialsInput) =>
    req<{ ok: boolean; config: PublicConfig }>(`/api/providers/${encodeURIComponent(name)}/bedrock-credentials`, { method: "PUT", body: JSON.stringify(creds) }),
  /** Bedrock card: remove the stored keys, back to the AWS sign-in. */
  removeBedrockCredentials: (name: string) =>
    req<{ ok: boolean; config: PublicConfig }>(`/api/providers/${encodeURIComponent(name)}/bedrock-credentials`, { method: "DELETE" }),
  getAgents: () => req<{ agents: AgentSpec[] }>("/api/agents").then((r) => r.agents),
  saveAgent: (spec: AgentSpec) =>
    req<{ agent: AgentSpec }>("/api/agents", { method: "POST", body: JSON.stringify(spec) }).then((r) => r.agent),
  deleteAgent: (name: string) =>
    req<{ ok: boolean }>(`/api/agents/${encodeURIComponent(name)}`, { method: "DELETE" }),
  getProviders: () =>
    req<{ providers: string[]; defaultProvider: string }>("/api/providers"),
  getModels: (provider?: string) =>
    req<{ models: Model[] }>(`/api/models${provider ? `?provider=${encodeURIComponent(provider)}` : ""}`).then(
      (r) => r.models,
    ),
  /** The composer's model picker: the list and how it was read (status, detail, sign-in command, when). */
  getModelList: (provider: string) =>
    req<ModelListResponse>(`/api/models?provider=${encodeURIComponent(provider)}`),

  // Agent CLIs (phase 3, item 4). Only a binary override and the engine toggle
  // are ever sent: the app never collects a login or token for these CLIs.
  getClis: () => req<{ clis: CliStatus[] }>("/api/cli").then((r) => r.clis),
  /** Opens the CLI's own sign-in in a terminal window on this computer. Sends no credentials. */
  cliLogin: (id: string) => req<{ ok: boolean }>(`/api/cli/${encodeURIComponent(id)}/login`, { method: "POST", body: "{}" }),
  /**
   * Two accounts for one CLI (2026-11-01), self-serve. Step 1 makes the
   * account's own config folder and opens the CLI's sign-in there (501 with a
   * copy-paste `command` where no window can open); step 2 checks that folder's
   * sign-in and adds the provider `<cli>-<label>`. Studio sees no credential.
   */
  cliAccountSignIn: (id: string, body: { label: string; binaryPath?: string }) =>
    req<{ ok: boolean; configDir: string; name: string }>(`/api/cli/${encodeURIComponent(id)}/accounts/sign-in`, { method: "POST", body: JSON.stringify(body) }),
  cliAccountAdd: (id: string, body: { label: string; binaryPath?: string }) =>
    req<{ ok: boolean; name: string; configDir: string; auth: string; version?: string }>(`/api/cli/${encodeURIComponent(id)}/accounts`, { method: "POST", body: JSON.stringify(body) }),
  saveCli: (id: string, body: CliSaveBody) =>
    req<{ cli: CliStatus }>(`/api/cli/${encodeURIComponent(id)}`, { method: "POST", body: JSON.stringify(body) }).then((r) => r.cli),

  listSessions: () => req<{ sessions: SessionMeta[] }>("/api/sessions").then((r) => r.sessions),
  createSession: (meta: Partial<SessionMeta>) =>
    req<SessionMeta>("/api/sessions", { method: "POST", body: JSON.stringify(meta) }),
  loadSession: (id: string) => req<SessionRecord>(`/api/sessions/${encodeURIComponent(id)}`),
  renameSession: (id: string, title: string) =>
    req<SessionMeta>(`/api/sessions/${encodeURIComponent(id)}/rename`, {
      method: "POST",
      body: JSON.stringify({ title }),
    }),
  pinSession: (id: string, pinned: boolean) =>
    req<SessionMeta>(`/api/sessions/${encodeURIComponent(id)}/pin`, {
      method: "POST",
      body: JSON.stringify({ pinned }),
    }),
  forkSession: (id: string) =>
    req<SessionMeta>(`/api/sessions/${encodeURIComponent(id)}/fork`, { method: "POST" }),
  deleteSession: (id: string) =>
    req<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}`, { method: "DELETE" }),
  endSession: (id: string) =>
    req<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}/end`, { method: "POST" }),
  /** Round S1 (A1): save the session's provider / model / agent (only the fields sent change). */
  setSessionSettings: (id: string, settings: { provider?: string; model?: string | null; agent?: string }) =>
    req<SessionMeta>(`/api/sessions/${encodeURIComponent(id)}/settings`, {
      method: "POST",
      body: JSON.stringify(settings),
    }),

  yolo: (action: "activate" | "stop", opts?: { durationSec?: number; previousMode?: string }) =>
    req<{ active: boolean; remainingSec?: number; previousMode?: string | null }>("/api/yolo", {
      method: "POST",
      body: JSON.stringify({ action, ...opts }),
    }),

  send: (body: {
    session: string;
    content: string;
    agent?: string;
    provider?: string;
    model?: string;
    approvalMode?: string;
    images?: { mediaType: string; data: string }[];
  }) => req<{ ok: boolean }>("/api/chat/send", { method: "POST", body: JSON.stringify(body) }),

  cancelChat: (session: string) => req<{ ok: boolean; cancelled: boolean }>("/api/chat/cancel", { method: "POST", body: JSON.stringify({ session }) }),

  resolveApproval: (id: string, decision: "approve" | "approve-session" | "deny", editedArgs?: Record<string, unknown>) =>
    req<{ ok: boolean }>(`/api/approvals/${encodeURIComponent(id)}`, {
      method: "POST",
      body: JSON.stringify({ decision, ...(editedArgs ? { editedArgs } : {}) }),
    }),

  optimize: (body: { prompt: string; context?: string; pastes?: string[]; provider?: string; model?: string }) =>
    req<OptimizeResult>("/api/optimizer/optimize", { method: "POST", body: JSON.stringify(body) }),

  getPlugins: () => req<{ plugins: PluginInfo[] }>("/api/plugins"),
  getPluginSummary: (id: string) => req<PluginSummary>(`/api/plugins/${encodeURIComponent(id)}/summary`),
  /** Wave 1: save only the Home/notes/intro settings. */
  saveHomeSettings: (body: HomeSettingsBody) =>
    req<{ ok: boolean; config: PublicConfig }>("/api/config/home", { method: "POST", body: JSON.stringify(body) }),
  /** Wave 1 (#1): which intro assets the data home has. */
  getIntroManifest: () => req<{ webm: boolean; mp4: boolean; poster: boolean }>("/api/assets/intro"),
  /** Review m3: start intro.runAutomations; the server allows one burst per 10 minutes across tabs. */
  runIntroAutomations: () =>
    req<{ ran: boolean; started: string[]; failed: { id: string; error: string }[]; nextAllowedAt?: number }>("/api/intro/run-automations", { method: "POST", body: "{}" }),
  /** Wave 1 (F2): the daily note for `date` (default: today in the configured zone). */
  async getDailyNote(date?: string): Promise<DailyNote> {
    const res = await fetch(`/api/notes/daily${date ? `?date=${encodeURIComponent(date)}` : ""}`, { credentials: "include" });
    const body = (await res.json().catch(() => ({}))) as { reason?: string; error?: string; date?: string } & Record<string, unknown>;
    if (res.ok) return { kind: "note", ...(body as Omit<Extract<DailyNote, { kind: "note" }>, "kind">) };
    if (res.status === 404 && (body.reason === "no-vault" || body.reason === "no-note")) return { kind: body.reason, date: body.date ?? date ?? "" };
    throw new ApiError(res.status, body.error ?? `${res.status} ${res.statusText}`);
  },

  /* ------------------------- wave 2: brief / inbox / brain ------------------------- */

  /** Wave 2 (#3): the day's brief (default: the newest), or brief.file, or "none". */
  async getBrief(date?: string): Promise<BriefView> {
    const res = await fetch(`/api/brief${date ? `?date=${encodeURIComponent(date)}` : ""}`, { credentials: "include" });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok && body["source"] === "run") return { kind: "run", ...(body as Omit<Extract<BriefView, { kind: "run" }>, "kind">) };
    if (res.ok && body["source"] === "file") return { kind: "file", ...(body as Omit<Extract<BriefView, { kind: "file" }>, "kind">) };
    if (res.status === 404) {
      return { kind: "none", date: String(body["date"] ?? date ?? ""), configured: Boolean(body["configured"]), reason: String(body["reason"] ?? "no-brief"), error: String(body["error"] ?? "") };
    }
    throw new ApiError(res.status, String(body["error"] ?? `${res.status} ${res.statusText}`));
  },
  briefDates: () => req<{ dates: string[] }>("/api/brief/dates").then((r) => r.dates),
  /** Ask to send one draft: this only creates an approval card (202). */
  briefSend: (body: { date: string; itemId: string; text?: string }) =>
    req<{ pending: boolean; approvalId: string; toolCall: { id: string; name: string; args: Record<string, unknown> }; expiresAt: number }>("/api/brief/send", { method: "POST", body: JSON.stringify(body) }),
  briefSends: () => req<{ pending: BriefPendingSend[] }>("/api/brief/sends").then((r) => r.pending),
  /** Daily brief: the tracked, ranked list (and the hold and self-DM summary state). */
  briefList: () => req<BriefListView>("/api/brief/list"),
  briefAct: (id: string, body: { action: "done" | "reopen" } | { action: "snooze"; until: string } | { action: "move"; section: BriefSection | "" }) =>
    req<{ ok: boolean; list: BriefListView }>(`/api/brief/list/${encodeURIComponent(id)}`, { method: "POST", body: JSON.stringify(body) }).then((r) => r.list),
  briefUndo: () => req<{ ok: boolean; list: BriefListView }>("/api/brief/list/undo", { method: "POST", body: "{}" }).then((r) => r.list),
  briefSaveProfile: (profile: BriefProfile) => req<{ ok: boolean; list: BriefListView }>("/api/brief/profile", { method: "PUT", body: JSON.stringify(profile) }).then((r) => r.list),
  /** Posts your list to your own Slack DM now (only that DM; set in Settings → Home → Daily brief). */
  briefSendSummary: () => req<{ ok: boolean }>("/api/brief/digest", { method: "POST", body: "{}" }),
  listTemplates: () => req<{ templates: AutomationTemplate[] }>("/api/automations/templates").then((r) => r.templates),
  createFromTemplate: (id: string) =>
    req<{ job: AutomationJob }>(`/api/automations/templates/${encodeURIComponent(id)}`, { method: "POST", body: "{}" }).then((r) => r.job),
  /** Wave 7 (#26): one line under `## Quick Capture` in the daily note. */
  quickNote: (body: { text: string; date?: string }) => req<QuickNoteResult>("/api/notes/quick", { method: "POST", body: JSON.stringify(body) }),
  /** Wave 7 (#26): each `##` section of the daily note into its own file. */
  splitDailyNote: (date?: string) => req<DailySplitResult>("/api/notes/split", { method: "POST", body: JSON.stringify(date ? { date } : {}) }),
  /** Wave 7 (#27): the read-only skills/steering catalogue. */
  listCatalog: () => req<{ version: string; entries: CatalogEntry[]; problems: string[] }>("/api/catalog"),
  catalogText: (id: string) => req<{ entry: CatalogEntry; text: string }>(`/api/catalog/${encodeURIComponent(id)}`),
  /** Wave 2 (#4). */
  getInbox: (date?: string) =>
    req<{ date: string; note: string; items: InboxItem[]; dismissed: InboxItem[] }>(`/api/inbox${date ? `?date=${encodeURIComponent(date)}` : ""}`),
  dismissInbox: (date: string, id: string) => req<{ ok: boolean }>("/api/inbox/dismiss", { method: "POST", body: JSON.stringify({ date, id }) }),
  undoInbox: (date: string, id: string) => req<{ ok: boolean }>("/api/inbox/undo", { method: "POST", body: JSON.stringify({ date, id }) }),
  /** Wave 2 (#5). */
  getBrain: () => req<BrainSnapshot>("/api/brain"),
  /** Rescan. `folders`: per Brain folder as configured, how many projects it gave. */
  rebuildBrain: () =>
    req<{ ok: boolean; projects: number; generatedAt: number; truncated: boolean; folders?: { folder: string; projects: number }[] }>("/api/brain/rebuild", { method: "POST", body: "{}" }),
  /** Write a short starter STATE.md into `folder` (inside the allowed folders; never over an existing one), then rescan. */
  makeBrainStarter: (folder: string) => req<{ ok: boolean; file: string; projects: number }>("/api/brain/starter", { method: "POST", body: JSON.stringify({ folder }) }),
  searchBrain: (q: string) => req<{ q: string; hits: BrainSearchHit[]; total: number }>(`/api/brain/search?q=${encodeURIComponent(q)}`),

  /* ---------------- wave 3: capture / CI Engine / userscripts / insights ---------------- */

  captureStatus: () => req<CaptureStatus>("/api/capture/status"),
  /**
   * Change capture settings. The current capture block is read first and the
   * change merged in, so turning capture on or off never resets the
   * retention, deny list or hourly rate to their defaults.
   */
  async saveCapture(patch: Partial<NonNullable<PublicConfig["capture"]>>): Promise<{ ok: boolean; config: PublicConfig }> {
    const current = (await req<PublicConfig>("/api/config")).capture;
    return req<{ ok: boolean; config: PublicConfig }>("/api/config/home", { method: "POST", body: JSON.stringify({ capture: { ...(current ?? {}), ...patch } }) });
  },
  captureRules: () => req<CaptureRulesInfo>("/api/capture/rules"),
  /** Delete stored events the current rules refuse. */
  applyCaptureRules: () => req<{ removed: number }>("/api/capture/rules/apply", { method: "POST", body: "{}" }),
  revokeCaptureInstalls: () => req<{ revoked: number }>("/api/capture/installs/revoke", { method: "POST", body: "{}" }),
  /** Review m6: revoke one sensor install. */
  revokeCaptureInstall: (id: string) => req<{ ok: boolean }>(`/api/capture/installs/${encodeURIComponent(id)}`, { method: "DELETE" }),
  /** Review M1: each *.user.js a build adds, with its @match/@connect/@grant, for the Accept screen. */
  buildUserscripts: (id: string) =>
    req<{ userscripts: { file: string; name: string | null; matches: string[]; connects: string[]; grants: string[]; requires: string[]; problem: string | null }[] }>(
      `/api/builds/${encodeURIComponent(id)}/userscripts`,
    ).then((r) => r.userscripts),
  purgeCaptureEvents: () => req<{ ok: boolean }>("/api/capture/events", { method: "DELETE" }),
  captureCandidates: () => req<{ candidates: CaptureCandidate[]; events: number; truncated: boolean; early?: CaptureCandidate[] }>("/api/capture/candidates"),
  /** Plain words for one candidate (rules, or the user's model when one is set). */
  explainCandidate: (id: string) =>
    req<{ summary: string; idea: string; build: "userscript" | "desktop-script" | "shortcut" | "none"; ai: boolean }>(`/api/capture/candidates/${encodeURIComponent(id)}/explain`, { method: "POST", body: "{}" }),
  /** The desktop sensor script as text; every call mints a NEW capture secret for that copy. */
  async desktopSensor(): Promise<string> {
    const res = await fetch("/api/capture/desktop-sensor", { method: "POST", credentials: "include" });
    if (!res.ok) throw new ApiError(res.status, `${res.status} ${res.statusText}`);
    return res.text();
  },
  candidateAction: (id: string, action: "dismiss" | "restore" | "live" | "verify", body: Record<string, unknown> = {}) =>
    req<Record<string, unknown>>(`/api/capture/candidates/${encodeURIComponent(id)}/${action}`, { method: "POST", body: JSON.stringify(body) }),
  backlogFromCapture: (id: string, projectId: string) =>
    req<{ item: BacklogItem }>(`/api/backlog/from-capture/${encodeURIComponent(id)}`, { method: "POST", body: JSON.stringify({ projectId }) }),
  listUserscripts: () => req<{ scripts: UserscriptInfo[] }>("/api/userscripts").then((r) => r.scripts),
  /** The same list plus whether this is the desktop app (whose window cannot run a sensor). */
  userscriptsInfo: () => req<{ scripts: UserscriptInfo[]; desktopApp?: boolean }>("/api/userscripts"),
  /**
   * A one-hour link that installs the capture sensor in ANY browser on this
   * computer, without signing that browser in. `open` asks the desktop app to
   * open it in the default browser (`opened` says whether it did).
   */
  createSensorInstallLink: (open = false) =>
    req<{ url: string; expiresAt: number; opened?: boolean }>("/api/capture/install-links", { method: "POST", body: JSON.stringify({ open }) }),
  /** The raw script text (for "Copy"); the bundled sensor carries a new capture secret each time. */
  async fetchUserscript(href: string): Promise<string> {
    const res = await fetch(href, { credentials: "include" });
    if (!res.ok) throw new ApiError(res.status, `${res.status} ${res.statusText}`);
    return res.text();
  },
  /** Package E: your registry + build scripts as one shareable pack (never the bundled sensor). */
  exportUserscriptPack: () => req<UserscriptPack>("/api/userscripts/pack"),
  /** Package E: import a pack; dryRun reports what would happen and writes nothing. */
  importUserscriptPack: (pack: unknown, opts: { dryRun: boolean; replace: boolean }) =>
    req<UserscriptPackImportResult>(`/api/userscripts/pack/import?dryRun=${opts.dryRun ? 1 : 0}&replace=${opts.replace ? 1 : 0}`, {
      method: "POST",
      body: JSON.stringify(pack),
    }),
  getInsights: (days: number) => req<InsightsReport>(`/api/insights?days=${encodeURIComponent(String(days))}`),
  insightsSources: () => req<{ sources: { source: string; root: string; enabled: boolean }[] }>("/api/insights/sources").then((r) => r.sources),
  saveInsightSkill: (name: string, days: number) =>
    req<{ proposal: EvolveProposal; existing?: boolean }>("/api/insights/save-skill", { method: "POST", body: JSON.stringify({ name, days }) }),

  /* ---- wave 5: Sessions (#12), Calendar (#13), Memory (#14), budget (#17) ---- */
  sessionsCalendar: (days: number, end?: string) =>
    req<SessionsHistoryCalendar>(`/api/sessions-history/calendar?days=${encodeURIComponent(String(days))}${end ? `&end=${encodeURIComponent(end)}` : ""}`),
  sessionsRecent: (days: number, limit = 50, end?: string) =>
    req<{ sessions: SessionHistoryRow[]; truncated: boolean }>(`/api/sessions-history/recent?days=${encodeURIComponent(String(days))}&limit=${limit}${end ? `&end=${encodeURIComponent(end)}` : ""}`),
  calendarWeek: (start?: string) => req<CalendarWeek>(`/api/calendar/week${start ? `?start=${encodeURIComponent(start)}` : ""}`),
  meetingBrief: (id: string) => req<{ brief: MeetingBrief }>(`/api/calendar/brief?id=${encodeURIComponent(id)}`).then((r) => r.brief),
  draftMeetingBrief: (id: string) => req<{ brief: MeetingBrief }>("/api/calendar/brief", { method: "POST", body: JSON.stringify({ id }) }).then((r) => r.brief),

  /* ---- Calendar Hub ---- */
  calendarHub: (from?: string, days?: number) => {
    const q = new URLSearchParams();
    if (from) q.set("from", from);
    if (days) q.set("days", String(days));
    const s = q.toString();
    return req<HubView>(`/api/calendar-hub${s ? `?${s}` : ""}`);
  },
  calendarHubSync: (sourceId?: string) => req<HubSyncResponse>("/api/calendar-hub/sync", { method: "POST", body: JSON.stringify(sourceId ? { sourceId } : {}) }),
  calendarHubAddSource: (body: HubAddSourceBody) => req<{ source: HubSourceStatus }>("/api/calendar-hub/sources", { method: "POST", body: JSON.stringify(body) }).then((r) => r.source),
  calendarHubPatchSource: (id: string, body: { label?: string; layer?: HubLayer; enabled?: boolean; url?: string }) =>
    req<{ source: HubSourceStatus }>(`/api/calendar-hub/sources/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) }).then((r) => r.source),
  calendarHubRemoveSource: (id: string) => req<{ ok: true }>(`/api/calendar-hub/sources/${encodeURIComponent(id)}`, { method: "DELETE" }),
  calendarHubLayers: (hidden: HubLayer[]) => req<{ hiddenLayers: HubLayer[] }>("/api/calendar-hub/layers", { method: "PUT", body: JSON.stringify({ hidden }) }).then((r) => r.hiddenLayers),
  calendarHubRules: (rules: HubRuleInput[]) => req<{ rules: HubRule[] }>("/api/calendar-hub/rules", { method: "PUT", body: JSON.stringify({ rules }) }).then((r) => r.rules),
  calendarHubReminders: (since?: number) => req<HubRemindersView>(`/api/calendar-hub/reminders${since !== undefined ? `?since=${encodeURIComponent(String(Math.max(0, Math.floor(since))))}` : ""}`),
  calendarHubNotify: (patch: Partial<HubView["notify"]>) => req<{ notify: HubView["notify"] }>("/api/calendar-hub/notify", { method: "PUT", body: JSON.stringify(patch) }).then((r) => r.notify),
  calendarHubNotifyTest: () => req<HubNotifyTestResult>("/api/calendar-hub/notify/test", { method: "POST", body: "{}" }),
  calendarHubDrafts: () => req<{ drafts: HubDraft[]; send: { enabled: boolean; channel?: string } }>("/api/calendar-hub/drafts"),
  calendarHubDraft: (id: string) => req<HubDraftDetail>(`/api/calendar-hub/drafts/${encodeURIComponent(id)}`),
  calendarHubCreateDraft: (eventId: string, template?: HubDraftTemplate) =>
    req<HubDraftDetail>("/api/calendar-hub/drafts", { method: "POST", body: JSON.stringify(template ? { eventId, template } : { eventId }) }),
  calendarHubRegenerateDraft: (id: string) => req<HubDraftDetail>(`/api/calendar-hub/drafts/${encodeURIComponent(id)}/regenerate`, { method: "POST", body: "{}" }),
  calendarHubPrepBrief: (id: string) => req<HubDraftDetail>(`/api/calendar-hub/drafts/${encodeURIComponent(id)}/prep-brief`, { method: "POST", body: "{}" }),
  /** Only ASKS: the server creates an approval card; nothing is sent until a human approves it. */
  calendarHubSendDraft: (id: string, text?: string) =>
    req<{ pending: true; approvalId: string; expiresAt: number }>(`/api/calendar-hub/drafts/${encodeURIComponent(id)}/send`, { method: "POST", body: JSON.stringify(text ? { text } : {}) }),
  calendarHubSends: () => req<{ pending: HubPendingSend[] }>("/api/calendar-hub/sends").then((r) => r.pending),
  commStatus: () => req<CommStatus>("/api/communications/status"),
  commConnectors: () => req<{ servers: CommConnectorServer[] }>("/api/communications/connectors").then((r) => r.servers),
  commSources: () => req<{ sources: CommSource[] }>("/api/communications/sources").then((r) => r.sources),
  commSaveSources: (sources: CommSource[]) => req<{ sources: CommSource[] }>("/api/communications/sources", { method: "PUT", body: JSON.stringify({ sources }) }).then((r) => r.sources),
  commRules: () => req<{ rules: TriageRule[] }>("/api/communications/rules").then((r) => r.rules),
  commSaveRules: (rules: TriageRule[]) => req<{ rules: TriageRule[] }>("/api/communications/rules", { method: "PUT", body: JSON.stringify({ rules }) }).then((r) => r.rules),
  commInbox: (source?: string) => req<CommInbox>(`/api/communications/inbox${source ? `?source=${encodeURIComponent(source)}` : ""}`),
  commPreview: (source?: string) => req<{ preview: TriagePreview }>("/api/communications/preview", { method: "POST", body: JSON.stringify({ source }) }).then((r) => r.preview),
  commPreviews: () => req<{ previews: TriagePreview[] }>("/api/communications/previews").then((r) => r.previews),
  commDrafts: () => req<{ drafts: CommDraft[] }>("/api/communications/drafts").then((r) => r.drafts),
  commSaveDraft: (itemId: string, text: string) => req<{ draft: CommDraft }>("/api/communications/drafts", { method: "POST", body: JSON.stringify({ itemId, text }) }).then((r) => r.draft),
  commDeleteDraft: (id: string) => req<{ ok: boolean }>(`/api/communications/drafts/${encodeURIComponent(id)}`, { method: "DELETE" }),
  commOutbox: () => req<CommOutboxStatus>("/api/communications/outbox"),
  commSaveOutbox: (outbox: CommOutbox | null) => req<CommOutboxStatus>("/api/communications/outbox", { method: "PUT", body: JSON.stringify({ outbox }) }),
  commSends: () => req<{ pending: CommPendingSend[] }>("/api/communications/sends").then((r) => r.pending),
  commSendDraft: (id: string, to: string, subject?: string) =>
    req<{ pending: CommPendingSend }>(`/api/communications/drafts/${encodeURIComponent(id)}/send`, { method: "POST", body: JSON.stringify({ to, ...(subject ? { subject } : {}) }) }).then((r) => r.pending),
  listMemory: (q: { q?: string; kind?: MemoryKind; pinned?: boolean }) => {
    const p = new URLSearchParams();
    if (q.q) p.set("q", q.q);
    if (q.kind) p.set("kind", q.kind);
    if (q.pinned !== undefined) p.set("pinned", q.pinned ? "1" : "0");
    return req<{ items: MemoryItem[]; total: number; backend: string; limits: { maxText: number; maxQuery: number; maxTags: number } }>(`/api/memory?${p.toString()}`);
  },
  addMemory: (body: { text: string; kind?: MemoryKind; tags?: string[]; pinned?: boolean }) =>
    req<{ item: MemoryItem }>("/api/memory", { method: "POST", body: JSON.stringify(body) }).then((r) => r.item),
  updateMemory: (id: string, body: { text?: string; kind?: MemoryKind; tags?: string[]; pinned?: boolean }) =>
    req<{ item: MemoryItem }>(`/api/memory/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) }).then((r) => r.item),
  deleteMemory: (id: string) => req<{ ok: boolean }>(`/api/memory/${encodeURIComponent(id)}`, { method: "DELETE" }),
  getBudget: () => req<{ budget: BudgetStatus }>("/api/usage/budget").then((r) => r.budget),
  /** Wave 5 re-review (m-a): drop the ledger's corrupt lines (409 without a valid checkpoint). */
  repairLedger: () => req<{ dropped: number; budget: BudgetStatus }>("/api/usage/ledger/repair", { method: "POST", body: "{}" }).then((r) => r.budget),
  /** A field left out keeps its saved value (wave 5 review). */
  saveBudget: (b: Partial<BudgetConfig>) => req<{ budget: BudgetStatus }>("/api/usage/budget", { method: "POST", body: JSON.stringify(b) }).then((r) => r.budget),

  /* ---- wave 6: Health (#18), Services (#19), CLI panel (#20) ---- */

  healthProbes: () => req<HealthReport>("/api/health/probes"),
  listServices: () => req<ServiceList>("/api/services"),
  /** A 428 (needs a confirm), 403 (refused), 409 (blocked / already up) is thrown as an ApiError. */
  startService: (id: string, confirm = false) =>
    req<{ started: boolean; pid: number; startTimeoutSec: number }>(`/api/services/${encodeURIComponent(id)}/start`, { method: "POST", body: JSON.stringify({ confirm }) }),
  stopService: (id: string) => req<{ stopping: boolean }>(`/api/services/${encodeURIComponent(id)}/stop`, { method: "POST", body: "{}" }),

  /** Desktop apps (Windows only): Claude desktop, the Antigravity IDE and Chrome, in their own window, inside the view, or docked over it. */
  listDesktopApps: (refresh = false) => req<DesktopAppList>(`/api/desktop-apps${refresh ? "?refresh=1" : ""}`),
  openDesktopApp: (id: DesktopAppId) => req<{ opened: boolean; already: boolean }>(`/api/desktop-apps/${id}/open`, { method: "POST", body: "{}" }),
  /** `embed` makes the app's window part of the Studio window; `dock` keeps it a separate window over the pane. */
  dockDesktopApp: (id: DesktopAppId, mode: DockMode = "embed") => req<DockSessionView>(`/api/desktop-apps/${id}/dock`, { method: "POST", body: JSON.stringify({ mode }) }),
  /**
   * Take an embedded app out of the Studio window (`embed: false`, before the page unloads) or put it back.
   * These three carry when they were sent (`at`), so a late one from a page that has since reloaded is dropped.
   */
  desktopDockEmbed: (id: DesktopAppId, session: string, embed: boolean, keepalive = false) =>
    req<void>(`/api/desktop-apps/${id}/dock/embed`, { method: "POST", body: JSON.stringify({ session, embed, at: sentAt() }), keepalive }),
  desktopDockStatus: (id: DesktopAppId) => req<DockSessionView>(`/api/desktop-apps/${id}/dock`),
  desktopDockGeometry: (id: DesktopAppId, g: DockGeometry) => req<void>(`/api/desktop-apps/${id}/dock/geometry`, { method: "POST", body: JSON.stringify({ ...g, at: sentAt() }) }),
  /** `keepalive` lets the "hidden" call finish while the view unmounts or the page unloads. */
  desktopDockVisibility: (id: DesktopAppId, session: string, visible: boolean, keepalive = false) =>
    req<void>(`/api/desktop-apps/${id}/dock/visibility`, { method: "POST", body: JSON.stringify({ session, visible, at: sentAt() }), keepalive }),
  releaseDesktopDock: (id: DesktopAppId, session: string) => req<DockSessionView>(`/api/desktop-apps/${id}/dock/release`, { method: "POST", body: JSON.stringify({ session }) }),

  /** Inbox set up: where each step stands. */
  inboxSetup: () => req<InboxSetupView>("/api/inbox-setup"),
  /** One set up step. A refused or failed step still answers with the updated view, so the page can show both. */
  async inboxSetupAction(action: SetupAction, body: Record<string, unknown> = {}): Promise<SetupActionResult> {
    let res: Response;
    try {
      res = await fetch(`/api/inbox-setup/${action}`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    } catch (err) {
      setServerDown(true);
      throw err;
    }
    setServerDown(false);
    const data = (await res.json().catch(() => ({}))) as Partial<SetupActionResult> & { error?: string };
    if (data.view && typeof data.message === "string") return { ok: res.ok && data.ok === true, message: data.message, view: data.view };
    throw new ApiError(res.status, data.error ?? `${res.status} ${res.statusText}`);
  },
  serviceLog: (id: string) => req<{ output: string; running: boolean; exitCode?: number | null }>(`/api/services/${encodeURIComponent(id)}/log`),
  /** S3: the Services editor. The entry comes back with its argv redacted; an element sent back unchanged keeps its stored value. */
  getServiceEntry: (id: string) => req<{ entry: ServiceEntry }>(`/api/services/${encodeURIComponent(id)}/entry`).then((r) => r.entry),
  createService: (entry: ServiceEntry) =>
    req<{ service: ServiceEntry }>("/api/services", { method: "POST", body: JSON.stringify(entry) }).then((r) => r.service),
  updateService: (id: string, entry: Omit<ServiceEntry, "id">) =>
    req<{ service: ServiceEntry }>(`/api/services/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(entry) }).then((r) => r.service),
  deleteService: (id: string) => req<{ ok: boolean }>(`/api/services/${encodeURIComponent(id)}`, { method: "DELETE" }),
  listCliRuns: () => req<{ runs: CliRunSummary[] }>("/api/cli/runs").then((r) => r.runs),
  saveCliRun: (runId: string, path?: string) =>
    req<{ ok: boolean; file: string; path: string; bytes: number }>("/api/cli/save", { method: "POST", body: JSON.stringify(path ? { runId, path } : { runId }) }),
  /**
   * Start a CLI panel run and feed each NDJSON event to `onEvent` as it
   * arrives. A non-stream answer (403 refused, 428 approval needed, 409 busy,
   * 400) resolves as `{ status, body }` instead; nothing ran for those.
   */
  async cliRun(
    body: { argv: string[]; cwd?: string } | { shell: string; cwd?: string } | { approval: string },
    onEvent: (ev: CliRunEvent) => void,
    signal?: AbortSignal,
  ): Promise<{ streamed: true } | { streamed: false; status: number; body: { error?: string; reason?: string; approval?: CliShellApproval } }> {
    const res = await fetch("/api/cli/run", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body), ...(signal ? { signal } : {}) });
    if (!res.ok || !res.body || !res.headers.get("content-type")?.includes("ndjson")) {
      const parsed = (await res.json().catch(() => ({}))) as { error?: string; reason?: string; approval?: CliShellApproval };
      return { streamed: false, status: res.status, body: parsed };
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let rest = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const r = readNdjson(rest, dec.decode(value, { stream: true }));
      rest = r.rest;
      r.events.forEach(onEvent);
    }
    readNdjson(rest, `${dec.decode()}\n`).events.forEach(onEvent);
    return { streamed: true };
  },

  /* ----------------------------- automations ----------------------------- */

  /* ---- wave 4: Command Centre (#6), Command Deck (#7), Pipeline (#8) ---- */

  getCommandCentre: () => req<CommandCentreSnapshot>("/api/command-centre/snapshot"),
  listCommands: () => req<SavedCommandList>("/api/commands"),
  /** Run one saved command. A 428 (needs a confirm), 403 (refused) or 409 (blocked) is thrown as an ApiError. */
  runCommand: (id: string, confirm = false) =>
    req<SavedCommandRunResult>(`/api/commands/${encodeURIComponent(id)}/run`, { method: "POST", body: JSON.stringify({ confirm }) }),
  listPresets: (agent?: string) =>
    req<{ presets: DeckPreset[]; problems: string[] }>(`/api/presets${agent ? `?agent=${encodeURIComponent(agent)}` : ""}`),
  listRuns: (session?: string) => req<{ runs: RunRecord[] }>(`/api/runs${session ? `?session=${encodeURIComponent(session)}` : ""}`).then((r) => r.runs),
  pruneRuns: (body: { keep?: number; olderThanDays?: number }) => req<{ removed: number; kept: number }>("/api/runs/prune", { method: "POST", body: JSON.stringify(body) }),
  sessionArtifacts: (id: string) => req<{ artifacts: SessionArtifact[] }>(`/api/sessions/${encodeURIComponent(id)}/artifacts`).then((r) => r.artifacts),
  sessionArtifactFile: (id: string, path: string) =>
    req<{ path: string; bytes: number; truncated: boolean; content: string }>(`/api/sessions/${encodeURIComponent(id)}/artifacts/file?path=${encodeURIComponent(path)}`),
  exportSession: (id: string, body: { path?: string; overwrite?: boolean } = {}) =>
    req<{ ok: boolean; file: string; path: string; bytes: number }>(`/api/sessions/${encodeURIComponent(id)}/export`, { method: "POST", body: JSON.stringify(body) }),
  getPipeline: () => req<PipelineSnapshot>("/api/pipeline"),
  pipelineTrace: () => req<{ lines: PipelineTraceLine[] }>("/api/pipeline/trace").then((r) => r.lines),
  pipelinePick: () => req<{ decision: { chosen: string; reason: string }; item: BacklogItem }>("/api/pipeline/pick", { method: "POST", body: "{}" }),

  listJobs: () => req<{ jobs: AutomationJob[] }>("/api/automations/jobs").then((r) => r.jobs),
  createJob: (body: JobInput) =>
    req<{ job: AutomationJob }>("/api/automations/jobs", { method: "POST", body: JSON.stringify(body) }).then((r) => r.job),
  updateJob: (id: string, body: JobInput) =>
    req<{ job: AutomationJob }>(`/api/automations/jobs/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(body),
    }).then((r) => r.job),
  deleteJob: (id: string) =>
    req<{ ok: boolean }>(`/api/automations/jobs/${encodeURIComponent(id)}`, { method: "DELETE" }),
  runJob: (id: string) =>
    req<{ run: AutomationRun }>(`/api/automations/jobs/${encodeURIComponent(id)}/run`, { method: "POST" }).then((r) => r.run),
  runOutput: (runId: string) => req<{ file: string; markdown: string }>(`/api/automations/runs/${encodeURIComponent(runId)}/output`),
  jobRuns: (id: string) =>
    req<{ runs: AutomationRun[] }>(`/api/automations/jobs/${encodeURIComponent(id)}/runs`).then((r) => r.runs),

  listWebhooks: () => req<{ webhooks: Webhook[] }>("/api/automations/webhooks").then((r) => r.webhooks),
  createWebhook: (body: WebhookInput) =>
    req<{ webhook: Webhook; secret: string }>("/api/automations/webhooks", { method: "POST", body: JSON.stringify(body) }),
  updateWebhook: (id: string, body: WebhookInput) =>
    req<{ webhook: Webhook }>(`/api/automations/webhooks/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(body),
    }).then((r) => r.webhook),
  rotateWebhook: (id: string) =>
    req<{ secret: string }>(`/api/automations/webhooks/${encodeURIComponent(id)}/rotate`, { method: "POST" }).then((r) => r.secret),
  deleteWebhook: (id: string) =>
    req<{ ok: boolean }>(`/api/automations/webhooks/${encodeURIComponent(id)}`, { method: "DELETE" }),
  webhookRuns: (id: string) =>
    req<{ runs: AutomationRun[] }>(`/api/automations/webhooks/${encodeURIComponent(id)}/runs`).then((r) => r.runs),

  /* ------------------------------- lessons ------------------------------- */

  listLessons: () => req<{ lessons: Lesson[] }>("/api/lessons").then((r) => r.lessons),
  createLesson: (body: LessonInput) =>
    req<{ lesson: Lesson }>("/api/lessons", { method: "POST", body: JSON.stringify(body) }).then((r) => r.lesson),
  updateLesson: (id: string, body: Partial<LessonInput>) =>
    req<{ lesson: Lesson }>(`/api/lessons/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(body) }).then((r) => r.lesson),
  confirmLesson: (id: string) =>
    req<{ lesson: Lesson }>(`/api/lessons/${encodeURIComponent(id)}/confirm`, { method: "POST" }).then((r) => r.lesson),
  contradictLesson: (id: string) =>
    req<{ lesson: Lesson }>(`/api/lessons/${encodeURIComponent(id)}/contradict`, { method: "POST" }).then((r) => r.lesson),
  deleteLesson: (id: string) =>
    req<{ ok: boolean }>(`/api/lessons/${encodeURIComponent(id)}`, { method: "DELETE" }),
  // Item 6: per-lesson derived health (applied count, helped/hurt, stale, score,
  // needs-review). Computed server-side on read; nothing new is persisted.
  getLessonsHealth: () => req<{ health: LessonHealth[] }>("/api/lessons/health").then((r) => r.health),
  // Item 7: export all lessons as a schema-versioned, redacted JSON document,
  // and import an export back (validated + de-duped + lowered-confidence server-side).
  // VS-M3: `dryRun` returns the preview without writing; a real import lands
  // every new lesson PENDING review until it is activated.
  exportLessons: () => req<LessonExport>("/api/lessons/export"),
  importLessons: (doc: unknown, dryRun = false) =>
    req<LessonImportResult>(`/api/lessons/import${dryRun ? "?dryRun=1" : ""}`, { method: "POST", body: JSON.stringify(doc) }),
  activateLesson: (id: string) =>
    req<{ lesson: Lesson }>(`/api/lessons/${encodeURIComponent(id)}/activate`, { method: "POST" }).then((r) => r.lesson),
  activatePendingLessons: () =>
    req<{ lessons: Lesson[] }>("/api/lessons/activate-pending", { method: "POST" }).then((r) => r.lessons),

  /* ---------------------------- observations ---------------------------- */

  listObservations: (limit?: number) =>
    req<{ observations: Observation[] }>(`/api/observations${limit ? `?limit=${limit}` : ""}`).then((r) => r.observations),
  clearObservations: () => req<{ ok: boolean }>("/api/observations", { method: "DELETE" }),

  /* ------------------------------- evolve ------------------------------- */

  getEvolve: () => req<{ config: EvolveConfig; proposalCount: number }>("/api/evolve"),
  saveEvolveConfig: (body: EvolveConfigInput) =>
    req<{ config: EvolveConfig }>("/api/evolve", { method: "PUT", body: JSON.stringify(body) }).then((r) => r.config),
  runEvolve: () => req<{ result: EvolveRunResult }>("/api/evolve/run", { method: "POST" }).then((r) => r.result),
  listProposals: () => req<{ proposals: EvolveProposal[] }>("/api/evolve/proposals").then((r) => r.proposals),
  acceptProposal: (id: string) =>
    req<{ ok: boolean; kind: string }>(`/api/evolve/proposals/${encodeURIComponent(id)}/accept`, { method: "POST" }),
  rejectProposal: (id: string) =>
    req<{ ok: boolean }>(`/api/evolve/proposals/${encodeURIComponent(id)}/reject`, { method: "POST" }),
  // Review round 1: the Accepted skills list (with whether each is injected)
  // and Remove (deletes the file and its manifest entry).
  listSkills: () => req<{ skills: SkillListing[] }>("/api/skills").then((r) => r.skills),
  removeSkill: (name: string) => req<{ ok: boolean }>(`/api/skills/${encodeURIComponent(name)}`, { method: "DELETE" }),
  /** Import my skills: scan a skills folder (writes nothing). */
  previewSkillImport: (dir: string) =>
    req<SkillImportPreview>("/api/skills/import?dryRun=1", { method: "POST", body: JSON.stringify({ dir }) }),
  /** Import my skills: copy the chosen skills into Studio and accept them. */
  importSkills: (dir: string, names: string[], replace: boolean) =>
    req<SkillImportResult>("/api/skills/import", { method: "POST", body: JSON.stringify({ dir, names, replace }) }),
  /** Import my skills: keep a skill but stop (or restart) injecting it. */
  setSkillEnabled: (name: string, enabled: boolean) =>
    req<{ ok: boolean; skills: SkillListing[] }>(`/api/skills/${encodeURIComponent(name)}/enable`, { method: "POST", body: JSON.stringify({ enabled }) }),
  /** Import my skills: the usual skill folders that exist on this machine. */
  skillLocations: () => req<{ locations: { path: string; label: string }[] }>("/api/skills/import/locations").then((r) => r.locations),

  /* -------------------------------- usage -------------------------------- */

  // Item 8: the token-usage / cost report, aggregated server-side from the usage
  // records already persisted on assistant turns. Read-only; nothing is written.
  getUsageReport: () => req<{ report: UsageReport }>("/api/usage").then((r) => r.report),
  /**
   * Overhaul W1-A: import a price file (Vault Studio `modelPrices`, the
   * dashboard `usage.prices`, or a bare map). Merged over the saved prices
   * server-side; `prices` is the imported entries, converted.
   */
  importPrices: (file: unknown) =>
    req<{ imported: number; total: number; shape: string; prices: Record<string, ModelPrice> }>("/api/usage/prices/import", { method: "POST", body: JSON.stringify(file) }),
  /** S1 onboarding: the bundled public price file ({asOf, source, modelPrices}); post it to importPrices to apply. */
  getBundledPrices: () => req<{ asOf?: string; source?: string; modelPrices: Record<string, ModelPrice> }>("/api/usage/prices/bundled"),

  /* --------------------------- builds (phase 3) --------------------------- */

  listBuilds: () => req<{ builds: Build[] }>("/api/builds").then((r) => r.builds),
  getBuild: (id: string) => req<{ build: Build; timeline: BuildEvent[] }>(`/api/builds/${encodeURIComponent(id)}`),
  getBuildDiff: (id: string) => req<{ diff: string }>(`/api/builds/${encodeURIComponent(id)}/diff`).then((r) => r.diff),
  queueBuild: (body: { projectId: string; title: string; description?: string; engine?: string }) =>
    req<{ build: Build }>("/api/builds", { method: "POST", body: JSON.stringify(body) }).then((r) => r.build),
  runBuild: (id: string) => req<{ build: Build }>(`/api/builds/${encodeURIComponent(id)}/run`, { method: "POST" }).then((r) => r.build),
  cancelBuild: (id: string) => req<{ build: Build }>(`/api/builds/${encodeURIComponent(id)}/cancel`, { method: "POST" }).then((r) => r.build),
  acceptBuild: (id: string) => req<{ build: Build }>(`/api/builds/${encodeURIComponent(id)}/accept`, { method: "POST" }).then((r) => r.build),
  rejectBuild: (id: string) => req<{ build: Build }>(`/api/builds/${encodeURIComponent(id)}/reject`, { method: "POST" }).then((r) => r.build),
  rerunBuild: (id: string) =>
    req<{ build: Build; started: boolean; error?: string; remedy?: string }>(`/api/builds/${encodeURIComponent(id)}/rerun`, { method: "POST" }),
  listBuildProjects: () => req<{ projects: BuildProject[] }>("/api/builds/projects").then((r) => r.projects),
  /** The one project list: Vault Brain projects and Builds projects, one row per folder. */
  /** `brainError`: the Vault Brain scan failed, so only the Builds projects are listed. */
  listProjects: () => req<{ projects: StudioProject[]; brainError?: boolean }>("/api/projects").then((r) => ({ projects: r.projects, brainError: r.brainError === true })),
  /** S3: register a repository (id, default branch and verify command are worked out by the server when omitted). */
  /** Creates a starter git repo in the workspace and registers it as a build project. */
  newBuildProject: (p: { name: string; engine?: string; template?: string }) =>
    req<{ project: BuildProject }>("/api/builds/projects/new", { method: "POST", body: JSON.stringify(p) }).then((r) => r.project),
  registerBuildProject: (body: { name: string; repoPath: string; defaultBranch?: string; verifyCommand?: string[]; engine?: string }) =>
    req<{ project: BuildProject }>("/api/builds/projects", { method: "POST", body: JSON.stringify(body) }).then((r) => r.project),
  /** S3: edit a project; `null` clears setup / engine. */
  updateBuildProject: (
    id: string,
    body: { name?: string; repoPath?: string; baseBranch?: string; verify?: string[]; setup?: string[] | null; engine?: string | null },
  ) => req<{ project: BuildProject }>(`/api/builds/projects/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) }).then((r) => r.project),
  /** S3: a 409 while a build of the project is queued, running or waiting for review. */
  deleteBuildProject: (id: string) => req<{ ok: boolean }>(`/api/builds/projects/${encodeURIComponent(id)}`, { method: "DELETE" }),
  /** Engines; `preflight: false` lists ids + labels without probing any engine. */
  listEngines: (preflight = true) =>
    req<{ engines: { id: string; label: string; preflight?: EnginePreflight }[] }>(
      `/api/builds/engines${preflight ? "" : "?preflight=false"}`,
    ).then((r) => r.engines),
  /** Fix round F1 (M3): the OS sandbox build setup/verify run under on this host. */
  getBuildSandbox: () => req<{ mode: "bwrap" | "none"; description: string; platform?: string }>("/api/builds/sandbox"),

  /* --------------------------- backlog (phase 3) -------------------------- */

  listBacklog: (projectId?: string) =>
    req<{ items: BacklogItem[] }>(`/api/backlog${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`).then((r) => r.items),
  createBacklogItem: (body: { projectId: string; title: string; description?: string; priority?: number }) =>
    req<{ item: BacklogItem }>("/api/backlog", { method: "POST", body: JSON.stringify(body) }).then((r) => r.item),
  updateBacklogItem: (id: string, body: { title?: string; description?: string; priority?: number; status?: "queued" | "done" | "dropped" }) =>
    req<{ item: BacklogItem }>(`/api/backlog/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(body) }).then((r) => r.item),
  deleteBacklogItem: (id: string) => req<{ ok: boolean }>(`/api/backlog/${encodeURIComponent(id)}`, { method: "DELETE" }),
  listProjectTemplates: () => req<{ templates: ProjectTemplate[] }>("/api/backlog/templates").then((r) => r.templates),
  registerTemplate: (id: string, body: { repoPath: string; baseBranch?: string; engine?: string }) =>
    req<{ project: BuildProject; items: BacklogItem[] }>(`/api/backlog/templates/${encodeURIComponent(id)}/register`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  /* ------------------------ specs (Spec Builder) -------------------------- */

  listSpecs: (projectId?: string, all = false) => {
    const q = new URLSearchParams();
    if (projectId) q.set("projectId", projectId);
    if (all) q.set("all", "1");
    const qs = q.toString();
    return req<{ specs: Spec[] }>(`/api/specs${qs ? `?${qs}` : ""}`).then((r) => r.specs);
  },
  createSpec: (body: CreateSpecInput) =>
    req<{ spec: Spec; detail: SpecDetail; chatError?: string }>("/api/specs", { method: "POST", body: JSON.stringify(body) }),
  getSpec: (id: string) => req<SpecDetail>(`/api/specs/${encodeURIComponent(id)}`),
  approveSpecDoc: (id: string, doc: SpecDoc, approved: boolean) =>
    req<SpecDetail>(`/api/specs/${encodeURIComponent(id)}/approve`, { method: "POST", body: JSON.stringify({ doc, approved }) }),
  answerSpecDecision: (id: string, decisionId: string, answer: string) =>
    req<SpecDetail>(`/api/specs/${encodeURIComponent(id)}/answer`, { method: "POST", body: JSON.stringify({ decisionId, answer }) }),
  buildSpec: (id: string) => req<{ spec: Spec; build: Build }>(`/api/specs/${encodeURIComponent(id)}/build`, { method: "POST", body: "{}" }),
  archiveSpec: (id: string) => req<{ spec: Spec }>(`/api/specs/${encodeURIComponent(id)}/archive`, { method: "POST", body: "{}" }).then((r) => r.spec),
  deleteSpec: (id: string) => req<void>(`/api/specs/${encodeURIComponent(id)}`, { method: "DELETE" }),

  /* ------------------------- kill switch (phase 3) ------------------------ */

  getKillSwitch: () => req<{ engaged: boolean }>("/api/kill-switch").then((r) => r.engaged),
  setKillSwitch: (engaged: boolean) =>
    req<{ engaged: boolean }>("/api/kill-switch", { method: "POST", body: JSON.stringify({ engaged }) }).then((r) => r.engaged),

  /* ------------------------------ MCP (item 8) ---------------------------- */

  // Values (env / header) are only ever SENT: every response carries their
  // names, never the values (the server stores them as secret:// refs).
  listMcpServers: () => req<{ servers: McpServerPublic[] }>("/api/mcp/servers").then((r) => r.servers),
  listMcpPresets: () => req<{ presets: McpPreset[] }>("/api/mcp/presets").then((r) => r.presets),
  createMcpServer: (body: McpServerInput) =>
    req<{ server: McpServerPublic }>("/api/mcp/servers", { method: "POST", body: JSON.stringify(body) }).then((r) => r.server),
  createMcpFromPreset: (presetId: string, body: { id?: string; name?: string; env?: Record<string, string>; headers?: Record<string, string> }) =>
    req<{ server: McpServerPublic }>(`/api/mcp/presets/${encodeURIComponent(presetId)}`, { method: "POST", body: JSON.stringify(body) }).then((r) => r.server),
  updateMcpServer: (id: string, body: Partial<Omit<McpServerInput, "id" | "transport">>) =>
    req<{ server: McpServerPublic }>(`/api/mcp/servers/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(body) }).then((r) => r.server),
  deleteMcpServer: (id: string) => req<{ ok: boolean }>(`/api/mcp/servers/${encodeURIComponent(id)}`, { method: "DELETE" }),
  testMcpServer: (id: string) => req<McpTestResult>(`/api/mcp/servers/${encodeURIComponent(id)}/test`, { method: "POST" }),
  enableMcpServer: (id: string, enabled: boolean, defaultAgent?: boolean) =>
    req<{ server: McpServerPublic }>(`/api/mcp/servers/${encodeURIComponent(id)}/enable`, {
      method: "POST",
      body: JSON.stringify({ enabled, ...(defaultAgent !== undefined ? { defaultAgent } : {}) }),
    }).then((r) => r.server),
  /** "Connect an app": the server tests it and switches it on only if the test passes. */
  connectMcpServer: (id: string, defaultAgent?: boolean) =>
    req<McpConnectResult>(`/api/mcp/servers/${encodeURIComponent(id)}/connect`, {
      method: "POST",
      body: JSON.stringify(defaultAgent === undefined ? {} : { defaultAgent }),
    }),
  /** S6: add / remove a server on the default agent's MCP allow list. */
  setMcpDefaultAgent: (id: string, add: boolean) =>
    req<{ server: McpServerPublic }>(`/api/mcp/servers/${encodeURIComponent(id)}/default-agent`, { method: "POST", body: JSON.stringify({ add }) }).then((r) => r.server),
  /** S6: preview (dryRun, the default) or import servers from a Kiro / Claude Code config. */
  importMcp: (source: McpImportSource, body: { dryRun: boolean; ids?: string[] }) =>
    req<McpImportResult>(`/api/mcp/import?source=${encodeURIComponent(source)}`, { method: "POST", body: JSON.stringify(body) }),

  /* ---------------- overhaul W2-D: Files view, knowledge import, capture import/export ---------------- */

  fileRoots: () => req<FileRootsResponse>("/api/files/roots"),
  fileTree: (root: string, path: string) =>
    req<{ root: string; path: string; entries: FileEntry[]; hidden: number; truncated: boolean }>(`/api/files/tree?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`),
  fileRead: (root: string, path: string) => req<FilePreview>(`/api/files/read?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`),
  fileMkdir: (root: string, path: string, name: string) => req<{ path: string }>("/api/files/mkdir", { method: "POST", body: JSON.stringify({ root, path, name }) }),
  fileDelete: (root: string, path: string) => req<{ ok: boolean }>(`/api/files?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}`, { method: "DELETE" }),
  /** Upload one file's raw bytes into `path` of `root`, reporting progress (0..1). */
  fileUpload: (root: string, path: string, file: File, opts: { overwrite?: boolean; onProgress?: (fraction: number) => void } = {}) =>
    sendRaw<{ path: string; size: number }>(
      `/api/files/upload?root=${encodeURIComponent(root)}&path=${encodeURIComponent(path)}&name=${encodeURIComponent(file.name)}${opts.overwrite ? "&overwrite=1" : ""}`,
      file,
      opts.onProgress,
    ),
  /** A .md/.txt file into a Brain root (then a rescan) or into Memory as notes. */
  importKnowledge: (target: "brain" | "memory", file: File, opts: { brainRoot?: string; overwrite?: boolean } = {}) =>
    sendRaw<KnowledgeImportResult>(
      `/api/files/import-knowledge?target=${target}&name=${encodeURIComponent(file.name)}${opts.brainRoot ? `&root=${encodeURIComponent(opts.brainRoot)}` : ""}${opts.overwrite ? "&overwrite=1" : ""}`,
      file,
    ),
  /** A capture export (Studio's, or the older ci_events envelope), already parsed. */
  importCapture: (doc: unknown) => req<CaptureImportResult>("/api/capture/import", { method: "POST", body: JSON.stringify(doc) }),
  /**
   * Import a capture export of any size: a file over the server's 8 MB body
   * limit is sent in pieces (splitCaptureImport) and the results are added up.
   * `onPiece` reports progress ("2 of 5").
   */
  async importCaptureFile(doc: unknown, onPiece?: (done: number, total: number) => void): Promise<CaptureImportResult & { pieces: number }> {
    const pieces = splitCaptureImport(doc);
    const results: CaptureImportResult[] = [];
    for (const [i, piece] of pieces.entries()) {
      results.push(await req<CaptureImportResult>("/api/capture/import", { method: "POST", body: JSON.stringify(piece) }));
      onPiece?.(i + 1, pieces.length);
    }
    const sum = sumImportResults(results);
    const dropped = { invalid: 0, denied: 0, duplicate: 0, stale: 0, overCap: 0, ...sum.dropped } as CaptureImportResult["dropped"];
    return { shape: results[0]?.shape ?? "studio", accepted: sum.accepted, dropped, pieces: pieces.length };
  },
  exportCapture: () => req<CaptureExport>("/api/capture/export"),

  /* ---------------- S2: Settings > Folders (live roots, folder picker, sync repos) ---------------- */

  folderRoots: () => req<{ roots: RootStatus[]; problems: string[] }>("/api/config/roots"),
  /** Replace the workspace roots; applied live (no restart). */
  saveFolderRoots: (workspaceRoots: string[]) =>
    req<FoldersSaveResult & { config: PublicConfig }>("/api/config/roots", { method: "PUT", body: JSON.stringify({ workspaceRoots }) }),
  /** Replace sync.repos (each a git top level inside a root). */
  saveSyncRepos: (repos: string[]) => req<FoldersSaveResult & { config: PublicConfig }>("/api/config/sync", { method: "PUT", body: JSON.stringify({ repos }) }),
  /** One level of sub-folders for the picker (scope "roots" stays inside the workspace roots). */
  listDirs: (path: string | undefined, scope: "home" | "roots" = "home", files = false) =>
    req<FsDirsResponse>(`/api/fs/dirs?scope=${scope}${files ? "&files=1" : ""}${path ? `&path=${encodeURIComponent(path)}` : ""}`),
  /** Whether a folder is already an allowed folder or inside one; `path` comes back resolved. */
  folderInside: (path: string) => req<FsInsideResponse>(`/api/fs/inside?path=${encodeURIComponent(path)}`),
  /* ---------------- S4: Artifacts view ---------------- */

  /** Every file chat runs, builds and CLI saves made, newest first (optionally only some kinds). */
  artifacts: (opts: { kinds?: readonly ArtifactKind[]; since?: number } = {}) => {
    const q = new URLSearchParams();
    if (opts.kinds && opts.kinds.length > 0) q.set("kind", opts.kinds.join(","));
    if (opts.since !== undefined) q.set("since", String(opts.since));
    const s = q.toString();
    return req<{ artifacts: ArtifactItem[]; truncated: boolean }>(`/api/artifacts${s ? `?${s}` : ""}`);
  },

  /* ---------------- Edition 3 (B): JARVIS ---------------- */

  jarvisCommand: (body: { text: string; source?: "text" | "voice"; token?: string; desktopToken?: string }) =>
    req<JarvisCommandReply>("/api/jarvis/command", { method: "POST", body: JSON.stringify(body) }),
  jarvisStatus: () => req<JarvisStatus>("/api/jarvis/status"),
  /** Which optional HUD backdrop files exist in <home>/jarvis (none by default: the built-in glow is used). */
  jarvisBackdrop: () => req<{ webm: boolean; mp4: boolean; poster: boolean }>("/api/assets/jarvis"),
  jarvisActions: () => req<{ intents: JarvisIntentView[]; source: "user" | "example"; problem?: string }>("/api/jarvis/actions"),
  /** Copy an actions.json (same schema as the desktop agent's) into <home>/jarvis; the path must be inside a workspace root. */
  jarvisImport: (path: string) =>
    req<{ imported: number; desktopOnly: number; source: "user" }>("/api/jarvis/actions/import", { method: "POST", body: JSON.stringify({ path }) }),
  jarvisLog: () => req<{ entries: JarvisLogEntry[] }>("/api/jarvis/log").then((r) => r.entries),
  /* ---------------- Edition 3 (package A): the Slacker tab ---------------- */

  slackerStatus: () => req<SlackerStatus>("/api/slacker/status"),
  slackerSettings: () => req<SlackerSettingsView>("/api/slacker/settings"),
  /** env: the whole list of NAME -> value; the mask keeps a stored value, "" clears it, a name left out is removed. */
  saveSlackerSettings: (body: { enabled: boolean; command: string; home: string; model: string; extraArgs: string[]; env: Record<string, string> }) =>
    req<SlackerSettingsView>("/api/slacker/settings", { method: "PUT", body: JSON.stringify(body) }),
  /** Save only the fields given (the guided setup saves each answer as it is made). */
  patchSlackerSettings: (body: Partial<{ enabled: boolean; command: string; home: string; model: string; extraArgs: string[]; env: Record<string, string> }>) =>
    req<SlackerSettingsView>("/api/slacker/settings", { method: "PUT", body: JSON.stringify(body) }),
  /** "Check it works": the server asks the program for its version once and names the cause if it fails. */
  slackerCheck: () => req<SlackerCheckResult>("/api/slacker/check", { method: "POST", body: "{}" }),
  slackerRecipes: () => req<{ recipes: SlackerRecipeSummary[]; dir: string }>("/api/slacker/recipes"),
  slackerRuns: () => req<{ runs: SlackerRunSummary[] }>("/api/slacker/runs"),
  slackerRun: (id: string) => req<{ run: SlackerRunRecord; running: boolean }>(`/api/slacker/runs/${encodeURIComponent(id)}`),
  slackerAnalysis: (id: string) => req<SlackerAnalysis>(`/api/slacker/analysis/${encodeURIComponent(id)}`),
  slackerAbort: () => req<{ aborting: boolean; id: string }>("/api/slacker/run/abort", { method: "POST", body: "{}" }),
  slackerExport: (names: string[]) =>
    req<{ ok: true; created: { name: string; bytes: number }[]; dir: string; log: string; mcpServers: Record<string, { command: string; args: string[] }> }>("/api/slacker/export", { method: "POST", body: JSON.stringify({ names }) }),
  slackerAddToMcp: (file: string) => req<{ server: McpServerPublic }>("/api/slacker/export/add-to-mcp", { method: "POST", body: JSON.stringify({ file }) }),
  /**
   * Start a Slacker run and feed each NDJSON event to `onEvent`. A refusal
   * (400 bad input, 429 busy, 503 not ready) resolves as `{ streamed: false }`
   * with the server's reason and fix; nothing ran for those.
   */
  async slackerStart(
    body: { site?: string; goal?: string; recipeName?: string; prompt?: string; browser: boolean; incognito: boolean; importCookies: boolean },
    onEvent: (ev: SlackerRunEvent) => void,
  ): Promise<{ streamed: true } | { streamed: false; status: number; error: string; fix?: string }> {
    const res = await fetch("/api/slacker/run", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!res.ok || !res.body || !res.headers.get("content-type")?.includes("ndjson")) {
      const parsed = (await res.json().catch(() => ({}))) as { error?: string; fix?: string };
      return { streamed: false, status: res.status, error: parsed.error ?? `${res.status} ${res.statusText}`, ...(parsed.fix ? { fix: parsed.fix } : {}) };
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let rest = "";
    const feed = (chunk: string): void => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop() ?? "";
      for (const l of lines) {
        if (!l.trim()) continue;
        try {
          onEvent(JSON.parse(l) as SlackerRunEvent);
        } catch {
          /* a malformed line is skipped, never thrown */
        }
      }
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      feed(dec.decode(value, { stream: true }));
    }
    feed(`${dec.decode()}\n`);
    return { streamed: true };
  },
};

/** Edition 3 (B): server/jarvis.ts shapes, as the browser sees them. */
export interface JarvisResult {
  ok: boolean;
  message: string;
  navigate?: string;
  openUrl?: string;
  unsupported?: "windows-desktop" | "no-studio-route";
  hint?: string;
  via?: "studio" | "desktop";
  needsConfirm?: boolean;
  token?: string;
  desktopToken?: string;
  signed?: boolean;
  unmatched?: boolean;
  /** The understanding tier read the words as this known command. */
  understood?: string;
  /** The understanding tier read the words as these commands, in order (waiting for confirm). */
  steps?: string[];
  /** Known command phrases to offer as buttons. */
  suggestions?: string[];
  /** The message is the model's own sentence, not a command result. */
  ai?: boolean;
}
export interface JarvisCommandReply {
  matched: { name: string; type: string; phrase: string } | null;
  result: JarvisResult;
}
export interface JarvisStatus {
  desktopAgent: "online" | "offline";
  actions: number;
  source: "user" | "example";
  problem?: string;
  voice: "browser";
  desktopPort: number;
  /** The understanding tier: asked when no phrase matches (the user's default model, no tools). */
  assist?: { state: "on"; model: string } | { state: "off" | "unavailable"; detail: string };
}
export interface JarvisIntentView {
  name: string;
  phrases: string[];
  type: string;
  builtin?: string;
}
export interface JarvisLogEntry {
  at: number;
  text: string;
  source: "text" | "voice";
  intent?: string;
  ok: boolean;
  message: string;
  signed?: string;
}

/** Overhaul W2-D: GET /api/files/roots. */
export interface FileRootsResponse {
  roots: FileRoot[];
  brainRoots: { id: string; name: string }[];
  limits: { uploadBytes: number; knowledgeBytes: number; previewBytes: number };
}

/** Overhaul W2-D: POST /api/files/import-knowledge. */
export type KnowledgeImportResult =
  | { target: "memory"; notes: number }
  | { target: "brain"; path: string; rebuilt: { projects: number; truncated: boolean } | null };

/**
 * Overhaul W2-D: POST a file's raw bytes (no multipart, no JSON) with XHR so
 * upload progress can be shown. Same cookie auth and error shape as req().
 */
function sendRaw<T>(url: string, file: Blob, onProgress?: (fraction: number) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.withCredentials = true;
    xhr.setRequestHeader("content-type", "application/octet-stream");
    if (onProgress) {
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total);
      };
    }
    xhr.onerror = () => reject(new ApiError(0, "the upload failed (network error)"));
    xhr.onload = () => {
      let body: unknown;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        body = undefined;
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(body as T);
      const msg = (body as { error?: string } | undefined)?.error ?? `${xhr.status} ${xhr.statusText}`;
      reject(new ApiError(xhr.status, msg));
    };
    xhr.send(file);
  });
}

/** A server as typed in Settings > MCP. env/headers: string = set, null = remove, omitted = keep. */
export interface McpServerInput {
  id: string;
  name: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string | null>;
  headers?: Record<string, string | null>;
  builds?: boolean;
}

/** The editable fields of a scheduled job (the server owns id/timestamps). */
export interface JobInput {
  name: string;
  prompt: string;
  /** Phase 3 item 5: "prompt" (default) or "self-build" (fixed at creation). */
  kind?: AutomationJobKind;
  /** self-build jobs: the build project whose backlog the job drains. */
  projectId?: string;
  agent?: string;
  provider?: string;
  model?: string;
  schedule: Schedule;
  approvalMode: UnattendedApprovalMode;
  /** Ignored on create (jobs are always created disabled); honoured on update. */
  enabled?: boolean;
  /**
   * Fix round F1 (M3): required (true) to ENABLE a self-build job on a host
   * with no OS sandbox — the operator's explicit "run it unsandboxed".
   */
  acknowledgeUnsandboxed?: boolean;
}

/** The editable fields of a webhook. */
export interface WebhookInput {
  name: string;
  prompt: string;
  agent?: string;
  provider?: string;
  model?: string;
  approvalMode: UnattendedApprovalMode;
  rateLimitPerMin?: number;
  enabled?: boolean;
}

/** The editable fields of a lesson (the server owns id/confidence/timestamps). */
export interface LessonInput {
  trigger: string;
  action: string;
  negative?: boolean;
  scope?: LessonScope;
  agent?: string;
  source?: LessonSource;
  confidence?: number;
}

/** The editable fields of the evolve config (schedule optional on each PUT). */
export interface EvolveConfigInput {
  enabled?: boolean;
  llmSummary?: boolean;
  schedule?: Schedule;
}

/** The summary a manual/scheduled evolve run returns. */
export interface EvolveRunResult {
  created: number;
  skipped: number;
  totalClusters: number;
  lastRunAt: number;
}

/**
 * One multiplexed SSE connection PER browser tab (B2).
 *
 * The old client opened one EventSource per session; browsers cap HTTP/1.1 at 6
 * connections per origin, so once ~6 sessions were open the next pane's stream
 * never connected and its replies were lost. Instead we open a SINGLE
 * EventSource for the tab (identified by a stable, client-generated streamId),
 * subscribe/unsubscribe individual sessions over control routes, and fan the
 * `{ session, event }` envelopes out to each session's listeners. EventSource's
 * built-in auto-reconnect resends Last-Event-ID, and the server replays any
 * frames missed while disconnected, so a dropped stream never loses a reply.
 *
 * Two things a reconnect alone cannot recover, handled here:
 *  - Server-side subscriptions do not survive a server restart or the server's
 *    60s grace GC of a disconnected stream, so EVERY `open` (the first connect
 *    and each auto-reconnect) re-POSTs /chat/subscribe for every session this
 *    tab is listening to.
 *  - When the frames this tab missed are no longer buffered server-side, the
 *    server sends a `resync` event instead of replaying; each subscription's
 *    `onResync` then reloads that session's transcript from the API.
 */
const streamId = crypto.randomUUID();
let eventSource: EventSource | undefined;
let eventSourceOpen: Promise<void> | undefined;
const sessionListeners = new Map<string, Set<(ev: SseEvent) => void>>();
/** Per-session resync handlers (reload the transcript), alongside sessionListeners. */
const resyncListeners = new Map<string, Set<() => void>>();

/** Register this tab's stream for one session's events. Idempotent server-side. */
function postSubscribe(session: string): Promise<unknown> {
  return req<{ ok: boolean }>("/api/chat/subscribe", {
    method: "POST",
    body: JSON.stringify({ stream: streamId, session }),
  }).catch(() => undefined);
}

/** Lazily open the tab's single EventSource, resolving once it is connected. */
function ensureEventSource(): Promise<void> {
  if (eventSource && eventSourceOpen) return eventSourceOpen;
  eventSourceOpen = new Promise<void>((resolve) => {
    // withCredentials sends the HttpOnly auth cookie; the stream stays as
    // token-gated as every other request (same Origin + requireAuth).
    const es = new EventSource(`/api/chat/stream?stream=${encodeURIComponent(streamId)}`, {
      withCredentials: true,
    });
    eventSource = es;
    es.onopen = () => {
      // Fires on the FIRST connect and on EVERY auto-reconnect. A reconnect may
      // land on a server that no longer knows this stream (restart, or the 60s
      // grace GC ran while we were away), in which case it has no record of our
      // subscriptions and would silently send us nothing — so re-register every
      // session we still listen to. On the first open this duplicates the POST
      // subscribeSession already made, which is harmless (subscribe is
      // idempotent).
      for (const session of sessionListeners.keys()) void postSubscribe(session);
      resolve();
    };
    es.onmessage = (msg) => {
      try {
        const parsed = SseEnvelopeSchema.safeParse(JSON.parse(msg.data));
        if (!parsed.success) return; // ignore keep-alive comments / malformed frames
        const set = sessionListeners.get(parsed.data.session);
        if (set) for (const fn of set) fn(parsed.data.event);
      } catch {
        /* ignore non-JSON keep-alive comments */
      }
    };
    // The server could not replay what we missed (its buffer overflowed, or it
    // lost the stream's state): reload every session we listen to from the API,
    // where the persisted transcript is the source of truth.
    es.addEventListener("resync", () => {
      for (const handlers of resyncListeners.values()) for (const fn of handlers) fn();
    });
    // On error EventSource auto-reconnects (resending Last-Event-ID); onopen
    // then re-subscribes and the server replays or asks us to resync, so there
    // is nothing to do here.
  });
  return eventSourceOpen;
}

export interface SessionSubscription {
  /** Resolves once the stream is open AND the server has registered the sub. */
  ready: Promise<void>;
  /** Remove this listener; unsubscribes the session server-side when it was the last. */
  close: () => void;
}

/**
 * Subscribe to a session's events over the tab's shared stream. Each parsed,
 * schema-valid SseEvent for this session is handed to onEvent. `ready` resolves
 * once the connection is open and the server has registered the subscription,
 * so a caller can avoid POSTing a message before it would receive the events.
 * `onResync`, when given, is called if the server signals that missed events
 * could not be replayed — the caller should reload the session from the API.
 */
export function subscribeSession(
  session: string,
  onEvent: (ev: SseEvent) => void,
  onResync?: () => void,
): SessionSubscription {
  let set = sessionListeners.get(session);
  if (!set) {
    set = new Set();
    sessionListeners.set(session, set);
  }
  set.add(onEvent);
  if (onResync) {
    let rs = resyncListeners.get(session);
    if (!rs) {
      rs = new Set();
      resyncListeners.set(session, rs);
    }
    rs.add(onResync);
  }

  const open = ensureEventSource();
  const subscribed = postSubscribe(session);
  const ready = Promise.all([open, subscribed]).then(() => undefined);

  return {
    ready,
    close() {
      const current = sessionListeners.get(session);
      current?.delete(onEvent);
      if (onResync) {
        const rs = resyncListeners.get(session);
        rs?.delete(onResync);
        if (rs && rs.size === 0) resyncListeners.delete(session);
      }
      // Only tell the server to stop sending this session when no pane wants it.
      if (current && current.size === 0) {
        sessionListeners.delete(session);
        void req<{ ok: boolean }>("/api/chat/unsubscribe", {
          method: "POST",
          body: JSON.stringify({ stream: streamId, session }),
        }).catch(() => undefined);
      }
    },
  };
}
