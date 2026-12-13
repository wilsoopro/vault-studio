/**
 * shared/types.ts — the single source of truth for data shapes that cross the
 * server <-> web boundary. Everything is defined as a zod schema first; the TS
 * type is inferred from it with z.infer. Both the Express server and the React
 * client import from here so a protocol change is a one-file change.
 *
 * Imports the zod 3 API from "zod/v3" (shipped inside the zod 4 package): the
 * Strands SDK needs zod 4 at the top level, and "zod/v3" keeps every existing
 * schema's parse semantics (nested `.default()`s, single-arg `z.record`)
 * byte-for-byte. New code that hands schemas to Strands uses "zod" (v4).
 */
import { z } from "zod/v3";
import { CLI_AGENT_NAME_RE, CLI_TOGGLE_MANAGED } from "./cli-engines.js";
import { parseLead } from "./calendar-hub.js";

/* ------------------------------------------------------------------ *
 * Provider messages, tool calls and results
 * ------------------------------------------------------------------ */

/** Roles a conversation message can carry. */
export const RoleSchema = z.enum(["system", "user", "assistant", "tool"]);
export type Role = z.infer<typeof RoleSchema>;

/**
 * A single tool invocation requested by the model. `args` is intentionally a
 * permissive record: each tool validates its own args against its JSON schema
 * at dispatch time, so we do not duplicate every tool's shape here.
 */
export const ToolCallSchema = z.object({
  id: z.string(),
  name: z.string(),
  args: z.record(z.unknown()),
});
export type ToolCall = z.infer<typeof ToolCallSchema>;

/** The outcome of running a tool call. */
export const ToolResultSchema = z.object({
  id: z.string(),
  /** Human/model-readable result payload (already stringified by the tool). */
  result: z.string(),
  isError: z.boolean().default(false),
});
export type ToolResult = z.infer<typeof ToolResultSchema>;

/**
 * Fix3 (review W2 NEW 1): the one plain line shown wherever the shell tool's
 * isolation matters (Health "Shell isolation", Settings approval-mode help,
 * the chat card's "unconfined" badge tooltip) when bwrap is not installed.
 */
export const SHELL_UNCONFINED_NOTE =
  "Without bwrap, a shell command runs as your user: it can read any file you can, the server's environment through /proc, and the instance metadata service; install bubblewrap to contain it.";

/**
 * A provider-agnostic conversation message. Assistant turns may carry tool
 * calls; tool turns carry the matching toolCallId + result text.
 */
export const ProviderMessageSchema = z.object({
  role: RoleSchema,
  content: z.string().default(""),
  toolCalls: z.array(ToolCallSchema).optional(),
  toolCallId: z.string().optional(),
  /**
   * Optional per-turn token usage, recorded on an assistant turn. Persisting it
   * lets the UI token chip survive a session reload (D3): token usage is streamed
   * as an ephemeral SSE event, so without this a reloaded session showed no chip.
   * Ignored by the provider message converters (they read role/content/tools).
   */
  usage: z.object({
    in: z.number(),
    out: z.number(),
    costUsd: z.number().optional(),
    /**
     * Wave 5 (#17): the model that produced this turn, so the usage budget
     * prices a turn by what actually ran (a session's stored model can be
     * unset or changed later). Absent on turns saved before wave 5.
     */
    model: z.string().max(200).optional(),
  }).optional(),
  /**
   * Tool-turn enrichment (B1). A persisted `role:"tool"` turn carries only the
   * result text + toolCallId, but a live tool CARD also shows the tool name, the
   * args it was called with, whether it errored, and the approval decision —
   * none of which were persisted, so a reloaded card rendered blank. These
   * OPTIONAL fields let the tool turn carry that full shape so a reload
   * reconstructs the card identically to the live one. They are ignored by the
   * provider message converters (which read role/content/tools) and are absent
   * on older saved sessions, which still load (the UI falls back to the old
   * placeholder name/empty args).
   */
  toolName: z.string().optional(),
  toolArgs: z.record(z.unknown()).optional(),
  isError: z.boolean().optional(),
  /** Fix3 (review W2 NEW 1): the shell tool ran with no OS sandbox; the reloaded card keeps its badge. */
  unconfined: z.boolean().optional(),
  /**
   * The resolved approval for this tool call (auto or human). A compact,
   * self-contained shape (not ApprovalDecisionSchema, which is declared later in
   * this file) carrying exactly what the card's "auto: <decision>" badge needs.
   */
  decision: z
    .object({
      decision: z.enum(["approve", "approve-session", "deny"]),
      auto: z.boolean(),
      reason: z.string().optional(),
    })
    .optional(),
  /**
   * Item 3 (lesson re-injection): the ids of the learned lessons that were
   * re-injected into the system prompt for this assistant turn. Persisted on
   * the assistant turn so the UI "lessons applied" chip survives a session
   * reload (the live chip is driven by the `lessons_applied` SSE event; this is
   * the reload equivalent). Absent on older sessions and on turns with no
   * injection. Ignored by the provider message converters (they read
   * role/content/tools), so it never reaches the model.
   */
  lessonsApplied: z.array(z.string()).optional(),
});
export type ProviderMessage = z.infer<typeof ProviderMessageSchema>;

/**
 * A model advertised by a provider's listModels(). Everything past `id` is
 * optional and only set when the provider reports it (the composer's model
 * picker shows what is there and invents nothing).
 */
export const ModelSchema = z.object({
  id: z.string(),
  /** Optional display label; falls back to id in the UI. Never carries a price. */
  label: z.string().optional(),
  provider: z.string().optional(),
  /** One line from the provider about the model (Kiro: its own description). */
  description: z.string().optional(),
  /** Context window in tokens, when the provider states it. */
  contextWindow: z.number().int().positive().optional(),
  /** Price relative to the provider's baseline (Kiro: credits, Auto = 1.0). */
  creditMultiplier: z.number().positive().optional(),
  /** Model family for grouping in the picker ("Claude", "GPT", ...), when known. */
  family: z.string().optional(),
  /** The provider's own default row ("default" for a CLI, "auto" when offered). */
  isDefault: z.boolean().optional(),
});
export type Model = z.infer<typeof ModelSchema>;

/**
 * How a provider's model list was read (GET /api/models):
 *  - live: the provider answered just now;
 *  - cached: a list held from an earlier answer (a CLI listing is kept ten
 *    minutes and refreshed in the background);
 *  - fallback: the provider could not list its models, so only its own
 *    default is offered (detail says why);
 *  - signed-out: the CLI behind the provider is not signed in (detail is its
 *    own sign-in hint);
 *  - error: the listing failed (detail is the provider's message).
 */
export const ModelListStatusSchema = z.enum(["live", "cached", "fallback", "signed-out", "error"]);
export type ModelListStatus = z.infer<typeof ModelListStatusSchema>;

/** GET /api/models?provider=<name>. */
export const ModelListResponseSchema = z.object({
  models: z.array(ModelSchema),
  status: ModelListStatusSchema,
  /** What went wrong, or the fix (a sign-in command), for any status but live/cached. */
  detail: z.string().optional(),
  /** signed-out: the CLI's own sign-in command, to copy into a terminal ("kiro-cli login"). */
  command: z.string().optional(),
  /** When the list was read from the provider (epoch ms). */
  fetchedAt: z.number().optional(),
});
export type ModelListResponse = z.infer<typeof ModelListResponseSchema>;

/* ------------------------------------------------------------------ *
 * Approval
 * ------------------------------------------------------------------ */

/** The four approval modes (KiroCrew's set). */
export const ApprovalModeSchema = z.enum(["ask", "trust-reads", "trust", "yolo"]);
export type ApprovalMode = z.infer<typeof ApprovalModeSchema>;

/** A decision made for a specific tool call. */
export const ApprovalDecisionSchema = z.object({
  id: z.string(),
  decision: z.enum(["approve", "approve-session", "deny"]),
  /** Optional edited args when the user chose "Edit args". */
  editedArgs: z.record(z.unknown()).optional(),
  /** Whether the engine auto-approved (vs. a human choosing). */
  auto: z.boolean().default(false),
  /** Short reason, e.g. "trust-reads: readOnly tool" or "yolo". */
  reason: z.string().optional(),
});
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

/* ------------------------------------------------------------------ *
 * Agent spec
 * ------------------------------------------------------------------ */

export const AgentSpecSchema = z.object({
  name: z.string(),
  description: z.string().default(""),
  systemPrompt: z.string().default(""),
  /** Optional provider override; falls back to config.defaultProvider. */
  provider: z.string().optional(),
  /** Optional model override; falls back to config.defaultModel / UI pick. */
  model: z.string().optional(),
  /** Tool allowlist. Empty array = no tools; omitted = all built-ins. */
  tools: z.array(z.string()).optional(),
  /**
   * MCP servers this agent may use, by server id (mcp.json name or a Settings
   * > MCP id). ENFORCED in runChat (item 8): only these servers' tools are
   * advertised, and a call to any other server's tool is blocked. Omitted or
   * empty = no MCP tools; ["*"] = every connected server.
   */
  mcpServers: z.array(z.string()).optional(),
  approvalMode: ApprovalModeSchema.default("ask"),
});
export type AgentSpec = z.infer<typeof AgentSpecSchema>;

/**
 * S6: the agent a new chat uses when none is picked (the first built-in, so
 * also `agents[0]`). Settings > MCP's "Make available to the default agent"
 * adds a server id to this agent's MCP allow list.
 */
export const DEFAULT_AGENT_NAME = "general";

/* ------------------------------------------------------------------ *
 * Session records
 * ------------------------------------------------------------------ */

/**
 * Round S1 (A2): a session's history may also hold a saved run ERROR, so the
 * red error box survives a reload / session switch. That turn uses the extra
 * role "error" and is part of the TRANSCRIPT only: it is never conversation
 * history for a model. Keeping it out of ProviderMessage (rather than widening
 * RoleSchema) means a provider can never be handed one by accident — the
 * session history must go through providerHistory() (server/session/store.ts)
 * to become ProviderMessage[], which the type checker enforces.
 */
export const SessionRoleSchema = z.enum(["system", "user", "assistant", "tool", "error"]);
export type SessionRole = z.infer<typeof SessionRoleSchema>;
export const SessionMessageSchema = ProviderMessageSchema.extend({ role: SessionRoleSchema });
export type SessionMessage = z.infer<typeof SessionMessageSchema>;

/** One persisted turn/event line in a session's JSONL file. */
export const SessionTurnSchema = z.object({
  ts: z.number(),
  message: SessionMessageSchema,
});
export type SessionTurn = z.infer<typeof SessionTurnSchema>;

/**
 * Session metadata header (first line of the JSONL file).
 *
 * Round S1 (A1): `provider`, `model` and `agent` are the session's OWN run
 * settings — set when the session is created (from the pane's choice) and
 * whenever a pane showing the session changes a dropdown. A pane that opens the
 * session adopts them, and /api/chat/send falls back to them when the client
 * omits a field. Sessions saved before S1 have none of them and keep the old
 * behaviour (the pane / agent / config default decides).
 */
export const SessionMetaSchema = z.object({
  id: z.string(),
  title: z.string().default("Untitled session"),
  createdAt: z.number(),
  updatedAt: z.number(),
  pinned: z.boolean().default(false),
  /**
   * The chat's group: its project's key (a full folder path) or an older
   * group name. No limit HERE so old records stay readable; POST
   * /api/sessions refuses a new one over SESSION_FOLDER_MAX.
   */
  folder: z.string().optional(),
  agent: z.string().optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  /**
   * Wave 2 review (MAJOR 1): a LOCKED session is a record, not a
   * conversation (a Morning brief run). It can be read but never continued
   * or forked, and it never feeds observations or lessons.
   */
  locked: z.boolean().optional(),
});
export type SessionMeta = z.infer<typeof SessionMetaSchema>;

/** The longest `folder` a new session may carry: room for a deep folder path, not for a payload. */
export const SESSION_FOLDER_MAX = 1024;

/** A fully loaded session (meta + replayed turns). */
export const SessionRecordSchema = z.object({
  meta: SessionMetaSchema,
  turns: z.array(SessionTurnSchema),
});
export type SessionRecord = z.infer<typeof SessionRecordSchema>;

/* ------------------------------------------------------------------ *
 * SSE event protocol (server -> client stream)
 * ------------------------------------------------------------------ */

/**
 * Discriminated union on `type`. The server writes each event as a single
 * `data: <json>\n\n` SSE frame; the client parses and switches on `type`.
 */
export const SseEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), delta: z.string() }),
  // `external` (phase 3, item 4): the tool was run by an EXTERNAL agent CLI
  // (claude / agy / codex / kiro-cli) under that CLI's own permission mode.
  // The orchestrator never executes it; it only shows it as a read-only card
  // and forwards the CLI's matching tool_result.
  z.object({ type: z.literal("tool_call"), id: z.string(), name: z.string(), args: z.record(z.unknown()), external: z.boolean().optional() }),
  // Fix3 (review W2 NEW 1): `unconfined` = the shell tool ran with no OS sandbox (the card's badge).
  z.object({ type: z.literal("tool_result"), id: z.string(), result: z.string(), isError: z.boolean(), unconfined: z.boolean().optional() }),
  z.object({ type: z.literal("approval_request"), id: z.string(), toolCall: ToolCallSchema }),
  z.object({ type: z.literal("approval_resolved"), id: z.string(), decision: ApprovalDecisionSchema }),
  z.object({ type: z.literal("diff"), path: z.string(), unified: z.string() }),
  z.object({ type: z.literal("token_usage"), in: z.number(), out: z.number(), costUsd: z.number().optional() }),
  z.object({ type: z.literal("yolo"), remainingSec: z.number() }),
  // Item 3 (lesson re-injection): emitted ONCE at the start of a run that had
  // lessons re-injected into its system prompt, carrying their ids. The
  // consumer persists them on the assistant turn and the UI shows a "lessons
  // applied" chip. Carries no lesson text (the chip is id/count only), so no
  // lesson content ever flows over the stream here.
  z.object({ type: z.literal("lessons_applied"), ids: z.array(z.string()) }),
  z.object({ type: z.literal("error"), message: z.string() }),
  // Automation run start/finish nudge, broadcast on the AUTOMATION_STREAM
  // pseudo-session. `run` is the AutomationRun shape; it is kept permissive here
  // (defined later in this file) because the Automations view treats the event
  // as a "refresh" signal and re-reads run history from the API.
  z.object({ type: z.literal("automation"), run: z.record(z.unknown()) }),
  // Phase 3 item 6: a CI build changed (record write or a new timeline line),
  // broadcast on the BUILD_STREAM pseudo-session. A NUDGE only — id + status,
  // never titles, output or diffs — so the Command Centre / CI Engine views
  // re-read the build from the token-gated API.
  z.object({ type: z.literal("build"), id: z.string(), status: z.string() }),
  // Wave 2 (#3): the Morning brief changed (a new brief, or a send waiting for
  // / resolved by a human), broadcast on BRIEF_STREAM. A NUDGE only — no mail
  // text — so the Brief view and Home re-read from the token-gated API.
  z.object({ type: z.literal("brief"), what: z.enum(["updated", "send"]) }),
  // Calendar Hub: the hub's events, a fired reminder or a send waiting for a
  // human changed, broadcast on CALENDAR_HUB_STREAM. A NUDGE only — no event
  // text — so the hub page re-reads from the token-gated API.
  z.object({ type: z.literal("calendar-hub"), what: z.enum(["updated", "reminder", "send"]) }),
  z.object({ type: z.literal("done") }),
]);
export type SseEvent = z.infer<typeof SseEventSchema>;

/**
 * The multiplexed stream envelope (B2). The old transport opened one SSE
 * connection PER session; browsers cap HTTP/1.1 at 6 connections per origin, so
 * once ~6 sessions were open the next pane's stream never connected and its
 * replies were lost. The fix multiplexes every session over ONE connection per
 * browser tab: the server wraps each event in `{ session, event }` so the client
 * can fan events out to the right pane. Each frame also carries a per-stream
 * monotonic `id:` line (not part of this JSON) so an auto-reconnect replays
 * missed frames via Last-Event-ID.
 */
export const SseEnvelopeSchema = z.object({
  session: z.string(),
  event: SseEventSchema,
});
export type SseEnvelope = z.infer<typeof SseEnvelopeSchema>;

/* ------------------------------------------------------------------ *
 * Config
 * ------------------------------------------------------------------ */

/**
 * The external agent CLIs Vault Studio can drive (phase 3, item 4). The app
 * only RUNS the user's already-installed, already-logged-in binary: it never
 * offers, collects, stores or relays a login or token for any of them.
 */
export const CLI_IDS = ["claude", "antigravity", "codex", "kiro"] as const;
export const CliIdSchema = z.enum(CLI_IDS);
export type CliId = z.infer<typeof CliIdSchema>;

/**
 * The Gemini CLI was removed on 2026-12-05: Google replaced it with the
 * Antigravity CLI. A saved provider or cliTools entry for it is dropped when
 * the config is loaded (server/config.ts, dropRetiredClis).
 */
export const RETIRED_CLI_IDS = ["gemini"] as const;

/**
 * Fix round F2 (A): what a host CLI WRAPPER (e.g. a tool-manager shim that
 * execs a sandbox launcher) may still reach of the real HOME when the CLI runs
 * under a private one. `home` = HOME-relative paths symlinked into the private
 * HOME for the CLI process only; `env` = env NAMES whose pointer values (an id
 * or an absolute path) are passed. Omitted = auto-detected defaults (see
 * server/providers/cli/passthrough.ts). Credential stores and credential-like
 * names are refused at run time whatever this says. Set in config.json only;
 * Settings shows the effective list read-only.
 */
export const CliPassthroughSchema = z.object({
  home: z.array(z.string().min(1).max(256)).max(16).optional(),
  env: z.array(z.string().min(1).max(64)).max(16).optional(),
});
export type CliPassthroughSettings = z.infer<typeof CliPassthroughSchema>;

/**
 * Per-CLI user settings. `binaryPath` overrides the PATH lookup (for installs
 * outside PATH): an absolute path or a bare program name, never a shell
 * string. `engineEnabled` gates the CLI as a CI build engine (off by default).
 * `passthrough` (fix round F2) is the wrapper passthrough above.
 *
 * W1-B (engines): `chatEnabled` = the Settings "Use for chat" toggle (absent =
 * off); turning it on adds a `providers.<id>` entry marked `managed:
 * "cli-toggle"`. `useOwnConfig` = the OPT-IN "Use my own agents & plugins"
 * (absent = off): the CLI loads the user's own agents / MCP / plugins /
 * extensions, trading away Vault Studio's per-run confinement (docs/CONFIG.md).
 * `agentName` (kiro only) = the `name` of an agent in ~/.kiro/agents to run as.
 * Both booleans are optional rather than defaulted so a config without them
 * parses (and is written back) exactly as before.
 */
export const CliToolSettingsSchema = z.object({
  binaryPath: z.string().min(1).max(1024).optional(),
  engineEnabled: z.boolean().default(false),
  passthrough: CliPassthroughSchema.optional(),
  chatEnabled: z.boolean().optional(),
  useOwnConfig: z.boolean().optional(),
  agentName: z.string().regex(CLI_AGENT_NAME_RE, "agentName must be 1-64 of a-z, 0-9, _ or -").optional(),
});
export type CliToolSettings = z.infer<typeof CliToolSettingsSchema>;

/** What Settings > Providers shows for one CLI (GET /api/cli). */
export interface CliStatus {
  id: CliId;
  label: string;
  /** The program that will be spawned (resolved path when installed). */
  binary: string;
  binaryPath?: string;
  installed: boolean;
  version?: string;
  auth: "ok" | "login-needed" | "unknown";
  /** The CLI's OWN login command, run by the user in their terminal. */
  loginHint: string;
  installHint: string;
  engineEnabled: boolean;
  /** W1-B: the "Use for chat" toggle. */
  chatEnabled: boolean;
  /** W1-B: the opt-in "Use my own agents & plugins" (confinement trade-off). */
  useOwnConfig: boolean;
  /** W1-B (kiro): the user's agent to run as when useOwnConfig is on. */
  agentName?: string;
  /** W1-B: the provider name that serves this CLI in chat, when one exists. */
  chatProvider?: string;
  /** W1-B (kiro): agent names found in ~/.kiro/agents, for the dropdown. */
  agents?: string[];
  /**
   * Fix round F2 (A): the effective wrapper passthrough on this host — names
   * only (`~/.x`, env var names), never values or absolute paths. Read-only.
   */
  passthrough?: { source: "config" | "default"; home: string[]; env: string[]; skipped: string[] };
  error?: string;
}

export const ProviderConfigSchema = z.object({
  type: z.enum(["bedrock", "anthropic", "openai-compatible", "mock", "cli"]),
  /** cli: which external agent CLI serves this provider. */
  cli: CliIdSchema.optional(),
  /** Bedrock: AWS region. */
  region: z.string().optional(),
  /** Bedrock: named AWS profile for the default credential chain. */
  profile: z.string().optional(),
  /**
   * Bedrock: optional cross-account IAM role ARN to assume before calling
   * Bedrock. When set, the base credentials (profile / default chain) are used
   * to STS:AssumeRole into this ARN and the resulting temporary credentials
   * drive the Bedrock clients.
   */
  roleArn: z.string().optional(),
  /** Bedrock: optional custom service endpoint (e.g. a VPC/private endpoint). */
  endpoint: z.string().optional(),
  /** openai-compatible: base URL (OpenAI/Ollama/LM Studio/vLLM). */
  baseURL: z.string().optional(),
  /**
   * Optional inline API key. In practice secrets are stored separately in the
   * data home (secrets.json, mode 0600) and merged in at load time; the API
   * never echoes a key back to the browser (it reports a masked indicator).
   */
  apiKey: z.string().optional(),
  /**
   * W1-B: set on a `cli` entry created by Settings > Agent CLIs "Use for
   * chat"; only such an entry is removed when the toggle is turned off.
   */
  managed: z.literal(CLI_TOGGLE_MANAGED).optional(),
  /**
   * cli (2026-11-01, "two accounts for one CLI"): run THIS entry with its own
   * program and/or its own config folder, so two entries for the same CLI can
   * hold two separate sign-ins — e.g. a work Claude Code next to a personal
   * one. `binaryPath` follows the cliTools rules (an absolute path or a bare
   * program name; no shells, no command lines). `configDir` is an absolute
   * folder handed to the CLI as its own config variable (claude:
   * CLAUDE_CONFIG_DIR, codex: CODEX_HOME) and may not
   * sit inside Studio's data home. Absent = the shared cliTools settings.
   * Studio still never performs the sign-in: the user signs in once with the
   * CLI itself, with that folder set, and Studio only points the run at it.
   */
  binaryPath: z.string().max(1024).optional(),
  configDir: z.string().max(1024).optional(),
});
export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;

export const YoloConfigSchema = z.object({
  durations: z.array(z.number().int().positive()).default([15, 30, 60]),
  defaultDuration: z.number().int().positive().default(30),
});
export type YoloConfig = z.infer<typeof YoloConfigSchema>;

/**
 * OPTIONAL, user-supplied per-model prices used ONLY to turn the persisted token
 * counts into a cost estimate in the Usage report (item 8). Prices are a pure
 * user setting keyed by the model id the session recorded — NOTHING is hardcoded
 * (no model id, no price): absent a user entry the Usage report shows token
 * counts only and no cost. The unit is USD per 1,000,000 tokens, chosen because
 * that is how providers publish list prices; the report divides by 1e6.
 */
export const ModelPriceSchema = z.object({
  /** USD per 1,000,000 input (prompt) tokens. */
  inputPerMTok: z.number().nonnegative(),
  /** USD per 1,000,000 output (completion) tokens. */
  outputPerMTok: z.number().nonnegative(),
});
export type ModelPrice = z.infer<typeof ModelPriceSchema>;

/** Map null / "" / whitespace-only to undefined, so "unset" round-trips from GET /api/config (which sends null). */
const unsetIfBlank = (v: unknown): unknown => (v === null || (typeof v === "string" && v.trim() === "") ? undefined : v);

/** True when `tz` is an IANA zone this runtime knows (Intl throws RangeError otherwise). */
export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Wave 1 (F2): the user's notes vault. OPTIONAL and unset by default: no path
 * is ever shipped. `root` must sit inside one of workspaceRoots (checked on
 * save by server/notes.ts vaultRootProblem, and again on every read).
 * `dailyDir` is relative to root ("" = the root itself); the daily note is
 * `<root>/<dailyDir>/<YYYY-MM-DD>.md`.
 */
/** Review m1: a NUL byte makes every fs call throw (a 500), so it is refused at the schema (a 400). */
const noNul = (s: string): boolean => !s.includes("\0");

export const VaultConfigSchema = z.object({
  root: z.string().trim().min(1).refine(noNul, "vault.root must not contain a NUL byte"),
  dailyDir: z.string().trim().refine(noNul, "vault.dailyDir must not contain a NUL byte").optional(),
});
export type VaultConfig = z.infer<typeof VaultConfigSchema>;

/**
 * Wave 1 (#1): the opening intro. The video itself is user-supplied in
 * <home>/intro/ (never in the repo). `runAutomations` lists automation job ids
 * to "Run now" once per browser session when the intro runs; empty by default.
 */
export const IntroConfigSchema = z.object({
  runAutomations: z.array(z.string().trim().min(1)).default([]),
});
export type IntroConfig = z.infer<typeof IntroConfigSchema>;

/** Wave 2: an MCP server id (same rule as McpServerIdSchema below; mcp.json names may also use _ and .). */
const briefServerId = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/, "an MCP server id (letters, digits, - _ .)");
/** Wave 2: an MCP tool name as the server lists it (no spaces, no path characters). */
const briefToolName = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/, "an MCP tool name");
/** Wave 2: an argument NAME for a send tool (e.g. "channel", "text"). */
const briefArgName = z.string().trim().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, "an argument name");

/**
 * Wave 2 (#3): the Morning brief. OPTIONAL and unset by default; nothing here
 * names a real server, channel or person.
 *
 *  - `mail`: the ENABLED MCP server + its list tool the brief reads mail
 *    through (read-only: a tool whose name says it sends is refused).
 *    `args` are passed to that tool as-is; `maxMessages` caps how many are
 *    triaged.
 *  - `slack`: where "Send to Slack" posts an approved draft: the MCP server,
 *    its send tool, the channel, and which argument names carry the channel
 *    and the text. A send ALWAYS needs a human approval card (every mode).
 *  - `file`: an optional brief note to show instead of / before a run, as a
 *    path template with `{date}` (absolute, or relative to vault.root). It
 *    must resolve inside workspaceRoots; checked on every read.
 */
export const BriefConfigSchema = z.object({
  mail: z
    .object({
      server: briefServerId,
      tool: briefToolName,
      args: z.record(z.unknown()).default({}),
      maxMessages: z.number().int().min(1).max(100).default(25),
    })
    .optional(),
  slack: z
    .object({
      server: briefServerId,
      tool: briefToolName,
      channel: z.string().trim().min(1).max(200),
      channelArg: briefArgName.default("channel"),
      textArg: briefArgName.default("text"),
    })
    .optional(),
  file: z.preprocess(unsetIfBlank, z.string().trim().max(1024).refine(noNul, "brief.file must not contain a NUL byte").optional()),
  /**
   * Daily brief: the morning summary posted to your OWN Slack DM, through the
   * `slack` send tool above. OFF by default. This is the one post that does
   * not wait for an approval card, so it is limited to a DM conversation id
   * (`D…`) you enter yourself; it never goes to a channel. Once per day, plus
   * "Send summary now" and sign-in reminders.
   */
  digest: z
    .object({
      enabled: z.boolean().default(false),
      channel: z.string().trim().regex(/^D[A-Z0-9]{6,20}$/, "brief.digest.channel must be your Slack self-DM id (D followed by letters and digits)"),
      /** Your Slack user id, entered in Settings → Home. Used only to search for mentions of you. */
      userId: z.string().trim().regex(/^[UW](?=[A-Z0-9]*\d)[A-Z0-9]{6,20}$/, "brief.digest.userId must be a Slack user id").optional(),
    })
    .optional(),
});
export type BriefConfig = z.infer<typeof BriefConfigSchema>;

/**
 * Wave 2 (#5): Vault Brain. `roots` are folders whose sub-folders are
 * projects (each with STATE.md / FEATURES.md / BACKLOG.md / journal/). Every
 * root must sit inside one of workspaceRoots (checked on save and on every
 * scan, with realpath). A relative root is resolved against the server's
 * working directory, like workspaceRoots. The project inventory (names,
 * tracks, tags) is NOT config: it lives in <home>/brain/inventory.json.
 */
export const BrainConfigSchema = z.object({
  roots: z.array(z.string().trim().min(1).max(1024).refine(noNul, "brain.roots must not contain a NUL byte")).max(20).default([]),
});
export type BrainConfig = z.infer<typeof BrainConfigSchema>;

/**
 * Wave 3 (#10a): workflow capture ("learning from you"). OFF by default:
 * nothing is accepted until the user turns it on in the CI Engine view (the
 * browser sensor asks for its own consent as well).
 *
 *  - `retentionDays`: stored events older than this are pruned (default 30).
 *  - `denyHosts`: extra host substrings whose events are dropped on arrival,
 *    on top of the built-in deny list (banking, password managers, sign-in).
 *  - `hourlyRate`: optional; when set, the ROI note puts a money figure on
 *    the measured time saved. Unset = hours only.
 *  - `detailHosts`: sites whose full host name and page words are kept
 *    (default none). An entry matches the host itself and every subdomain of
 *    it ("example.com" covers "tools.example.com"); a leading dot
 *    (".example.com") matches only the subdomains. Everywhere else a site is
 *    reduced to its registrable domain and unknown path words to {slug}, which
 *    is safe but cannot tell two tools on one company domain apart. Ids,
 *    emails, numbers and query strings are still never kept.
 */
export const DENY_CATEGORY_IDS = ["social", "shopping", "personal-mail", "streaming", "messaging", "dating-adult", "jobs"] as const;
export const APP_BUCKET_NAMES = ["spreadsheet", "documents", "slides", "mail", "notes", "chat", "meeting", "editor", "terminal", "files", "pdf", "browser", "other"] as const;
const CaptureHostListSchema = z.array(z.string().trim().toLowerCase().min(2).max(100).regex(/^[a-z0-9.:-]+$/, "a host or part of one (letters, digits, . : -)")).max(100);
export const CaptureConfigSchema = z.object({
  enabled: z.boolean().default(false),
  retentionDays: z.number().int().min(1).max(365).default(30),
  denyHosts: CaptureHostListSchema.default([]),
  siteMode: z.enum(["all", "only"]).default("all"),
  allowHosts: CaptureHostListSchema.default([]),
  denyCategories: z.array(z.enum(DENY_CATEGORY_IDS)).max(DENY_CATEGORY_IDS.length).default([]),
  desktopApps: z.boolean().default(true),
  appDetail: z.enum(["kind", "program"]).default("kind"),
  skipAppKinds: z.array(z.enum(APP_BUCKET_NAMES)).max(APP_BUCKET_NAMES.length).default([]),
  denyApps: z.array(z.string().trim().toLowerCase().min(1).max(40).regex(/^[a-z0-9._-]+$/, "a program name or part of one (letters, digits, . _ -)")).max(100).default([]),
  detailHosts: CaptureHostListSchema.default([]),
  hourlyRate: z.preprocess((v) => (v === null || v === "" ? undefined : v), z.number().min(0).max(100_000).optional()),
});
export type CaptureConfig = z.infer<typeof CaptureConfigSchema>;
export type CaptureRules = Pick<CaptureConfig, "enabled" | "siteMode" | "allowHosts" | "denyHosts" | "denyCategories" | "desktopApps" | "appDetail" | "skipAppKinds" | "denyApps" | "detailHosts">;
export interface CaptureRulesResponse extends CaptureRules {
  builtInDenyHosts: string[];
  categories: { id: typeof DENY_CATEGORY_IDS[number]; label: string; hosts: string[] }[];
  appKinds: string[];
  seen: { tool: string; count: number }[];
  refusedEvents: number;
}

/**
 * Overhaul W3-H: how long chat sessions are kept. `sessionsDays` 0 (the
 * default) keeps every session forever, as before; N > 0 deletes a session
 * file whose last activity is more than N days old, at start-up and once a
 * day. Pinned sessions are never deleted. Capture keeps its own
 * `capture.retentionDays`; long-term memory is deliberate and never expires.
 */
export const RetentionConfigSchema = z.object({
  sessionsDays: z.number().int().min(0).max(3650).default(0),
});

/**
 * Optional built-in apps. Each is excluded unless switched on here; the
 * switch is read at start-up, so a change applies after a restart.
 *  - `money`: Money, the PIN-locked bank and budget app (docs/MONEY.md).
 *    Off = its routes, panel and Home card are never registered and its
 *    data folder (<home>/money) is left untouched.
 */
export const AppsConfigSchema = z.object({
  money: z.boolean().default(false),
});
export type RetentionConfig = z.infer<typeof RetentionConfigSchema>;

/**
 * S5: sign-in cookie settings. `cookieDays` is how long the browser keeps the
 * sign-in cookie (Max-Age); 0 = a session cookie (gone when the browser
 * closes, the behaviour before S5). Applies to cookies issued after a save.
 */
export const AuthConfigSchema = z.object({
  cookieDays: z.number().int().min(0).max(400).default(30),
});
export type AuthConfig = z.infer<typeof AuthConfigSchema>;

/** Wave 3 (#11): the assistant histories Insights may read (all four by default). */
export const INSIGHTS_SOURCES = ["kiro", "claude", "codex", "gemini"] as const;
export const InsightsSourceSchema = z.enum(INSIGHTS_SOURCES);
export type InsightsSource = z.infer<typeof InsightsSourceSchema>;
export const InsightsConfigSchema = z.object({
  sources: z.array(InsightsSourceSchema).default([...INSIGHTS_SOURCES]),
});
export type InsightsConfig = z.infer<typeof InsightsConfigSchema>;

/**
 * Wave 4 (#6): the Command Centre's "sync" card. `repos` are git checkouts
 * the card reads `git status` of (read-only, hardened: no hooks, no
 * fsmonitor, no optional locks). Each must sit inside one of workspaceRoots
 * (checked on save and again on every read, with realpath). Empty by default.
 */
export const SyncConfigSchema = z.object({
  repos: z.array(z.string().trim().min(1).max(1024).refine(noNul, "sync.repos must not contain a NUL byte")).max(20).default([]),
});
export type SyncConfig = z.infer<typeof SyncConfigSchema>;

/** Wave 5: "HH:MM" on a 24-hour clock. */
const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "a time as HH:MM (24-hour)");

/**
 * Wave 5 (#12, #13): the work schedule. Sessions splits AI time into inside
 * and outside these hours, and the Calendar marks free gaps inside them.
 * `workDays` are ISO weekdays (1 = Monday … 7 = Sunday). Times are read in
 * `timezone` (unset = the server's zone). Default: Monday-Friday 09:00-17:00.
 */
export const ScheduleConfigSchema = z
  .object({
    workDays: z.array(z.number().int().min(1).max(7)).max(7).default([1, 2, 3, 4, 5]),
    start: clockTime.default("09:00"),
    end: clockTime.default("17:00"),
  })
  .refine((s) => s.start < s.end, { message: "schedule.start must be before schedule.end" });
export type ScheduleConfig = z.infer<typeof ScheduleConfigSchema>;
export const DEFAULT_SCHEDULE: ScheduleConfig = { workDays: [1, 2, 3, 4, 5], start: "09:00", end: "17:00" };

/**
 * Wave 5 (#13): the calendar the Calendar view reads, through an MCP server
 * (for example the ms365-outlook preset). OPTIONAL and unset by default.
 *
 *  - `server` / `tool`: an ENABLED MCP server and its list tool. The tool
 *    must pass the same read-only allowlist as the Morning brief's mail tool
 *    (server/approval/outbound.ts isReadOnlyMailTool), on save and again at
 *    every read, so a write tool (create/update/delete/respond) is refused.
 *  - `startArg` / `endArg`: the argument names the tool takes for the range;
 *    the server fills them with the week's ISO start and end. `args` are
 *    passed as well, as-is.
 *  - `maxEvents`: how many events one week read keeps.
 */
export const CalendarConfigSchema = z.object({
  server: briefServerId,
  tool: briefToolName,
  args: z.record(z.unknown()).default({}),
  startArg: briefArgName.default("start"),
  endArg: briefArgName.default("end"),
  /**
   * How the range is written: `iso` (an ISO instant, the default) or
   * `mm-dd-yyyy` (a local date, for calendar tools that take `start_date` /
   * `end_date` that way). With a date format the end is the week's
   * Sunday, inclusive.
   */
  dateFormat: z.enum(["iso", "mm-dd-yyyy"]).default("iso"),
  maxEvents: z.number().int().min(1).max(500).default(200),
});
export type CalendarConfig = z.infer<typeof CalendarConfigSchema>;

/**
 * Wave 5 (#17): the monthly usage budget, counted from the priced usage
 * records in the saved sessions (Settings → model prices) for the calendar
 * month in `timezone`.
 *
 *  - `off`: no budget (the default).
 *  - `warn`: Usage shows the share spent and turns amber at `warnAtPct`, red
 *    at 100%; nothing is ever refused.
 *  - `block`: as warn, and once the month's spend reaches `monthlyUsd` every
 *    metered call is refused (chat, automations, builds, the optimiser, the
 *    Pipeline pick, the meeting brief). It FAILS CLOSED: a spend that cannot
 *    be worked out refuses too, and so does a model with no price (its cost
 *    cannot be counted) unless `allowUnpriced` is set.
 */
export const BudgetModeSchema = z.enum(["off", "warn", "block"]);
export type BudgetMode = z.infer<typeof BudgetModeSchema>;
export const BudgetConfigSchema = z
  .object({
    mode: BudgetModeSchema.default("off"),
    monthlyUsd: z.number().min(0).max(1_000_000).default(0),
    warnAtPct: z.number().int().min(1).max(100).default(80),
    allowUnpriced: z.boolean().default(false),
    /**
     * Wave 5 review (m1): the estimate (USD) each model call IN FLIGHT holds
     * against the budget until its usage is recorded, so parallel calls
     * cannot each pass the check. Also what a priced call that reports no
     * usage is charged.
     */
    reserveUsd: z.number().min(0).max(1_000).default(0.05),
    /**
     * Wave 5 review (M2): a flat cost (USD) charged to the ledger for each
     * build run on an engine that reports no token usage (the agent-CLI
     * engines, keyed by engine id such as "claude-code"). Under a blocking
     * budget such an engine is refused unless it is listed here (or
     * allowUnpriced is set).
     */
    engineRunUsd: z.record(z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/), z.number().min(0).max(10_000)).default({}),
  })
  .refine((b) => b.mode === "off" || b.monthlyUsd > 0, { message: "a warn or block budget needs monthlyUsd above 0" });
export type BudgetConfig = z.infer<typeof BudgetConfigSchema>;
export const DEFAULT_BUDGET: BudgetConfig = { mode: "off", monthlyUsd: 0, warnAtPct: 80, allowUnpriced: false, reserveUsd: 0.05, engineRunUsd: {} };

/**
 * Wave 6 (#18): the Health view's probe list. Every probe is READ-ONLY: it
 * looks at state Vault Studio already has (the provider's model list, the MCP
 * manager's connection state, a CLI's version/login check, the vault folder,
 * free disk space) and never changes anything. The kinds are a closed
 * allowlist; an unknown kind or field is refused at the schema (400).
 *
 *  - `provider`: list the models of `provider` (unset = the default provider).
 *  - `mcp`: the connection state of `server` (unset = every ENABLED server).
 *  - `cli`: install + login state of `cli` (unset = every CLI this config
 *    uses: a `type: "cli"` provider or an enabled CLI build engine).
 *  - `vault`: vault.root is set, inside workspaceRoots, readable; today's note.
 *  - `disk`: free space on the disk holding `path` (unset = the data home).
 *    `path` must sit inside workspaceRoots or be the data home (checked on
 *    save and on every probe). Warning / error below the given percentages.
 */
const healthProbeId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "an id of lower-case letters, digits and dashes");
const healthLabel = z.string().trim().min(1).max(80);
export const HEALTH_PROBE_KINDS = ["provider", "mcp", "cli", "vault", "disk"] as const;
export const HealthProbeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("provider"), id: healthProbeId.optional(), label: healthLabel.optional(), provider: z.string().trim().min(1).max(100).optional() }).strict(),
  z.object({ kind: z.literal("mcp"), id: healthProbeId.optional(), label: healthLabel.optional(), server: briefServerId.optional() }).strict(),
  z.object({ kind: z.literal("cli"), id: healthProbeId.optional(), label: healthLabel.optional(), cli: CliIdSchema.optional() }).strict(),
  z.object({ kind: z.literal("vault"), id: healthProbeId.optional(), label: healthLabel.optional() }).strict(),
  z
    .object({
      kind: z.literal("disk"),
      id: healthProbeId.optional(),
      label: healthLabel.optional(),
      path: z.string().trim().min(1).max(1024).refine(noNul, "a disk probe path must not contain a NUL byte").optional(),
      warnBelowPct: z.number().min(0).max(100).default(10),
      errorBelowPct: z.number().min(0).max(100).default(5),
    })
    .strict(),
]);
export type HealthProbe = z.infer<typeof HealthProbeSchema>;
export const DEFAULT_HEALTH_PROBES: HealthProbe[] = [
  { kind: "provider" },
  { kind: "mcp" },
  { kind: "cli" },
  { kind: "vault" },
  { kind: "disk", warnBelowPct: 10, errorBelowPct: 5 },
];
export const HealthConfigSchema = z
  .object({ probes: z.array(HealthProbeSchema).max(32).default(DEFAULT_HEALTH_PROBES) })
  .refine((h) => h.probes.every((p) => p.kind !== "disk" || p.errorBelowPct <= p.warnBelowPct), { message: "a disk probe's errorBelowPct must not be above its warnBelowPct" });
export type HealthConfig = z.infer<typeof HealthConfigSchema>;

/**
 * Wave 6 (#20): the CLI panel (an embedded terminal).
 *
 *  - It runs an ARGV array, never a shell string, by default. Every argv run
 *    passes the approval engine's denylist, the argv typo guard and the
 *    saved-command argv rule (no shell or inline interpreter behind any
 *    launcher); the human's Run click is the approval, audited fail-closed.
 *  - `allowShell` (off by default): a free-form shell string MAY be run, but
 *    only after the user approves that exact string in its own card, once,
 *    within two minutes. That approval is minted by the server and is never
 *    granted by an approval mode: YOLO, trust and "approve for session" do
 *    not apply to it.
 *  - `programs`: optional allowlist of program names; empty = any program
 *    that passes the argv rule.
 *  - `timeoutSec` / `maxOutputKb` bound every run.
 */
export const CliPanelConfigSchema = z.object({
  allowShell: z.boolean().default(false),
  timeoutSec: z.number().int().min(1).max(600).default(60),
  maxOutputKb: z.number().int().min(16).max(1024).default(256),
  programs: z.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/, "a program name (no path, no spaces)")).max(100).default([]),
});
export type CliPanelConfig = z.infer<typeof CliPanelConfigSchema>;
export const DEFAULT_CLI_PANEL: CliPanelConfig = { allowShell: false, timeoutSec: 60, maxOutputKb: 256, programs: [] };

/** Wave 7 (#26): the longest quick note accepted (characters, after trimming). */
export const QUICK_NOTE_MAX = 2000;

/**
 * Wave 7 (#16): the built-in DIGEST automations. Each is a job of kind
 * "digest" whose `digest` names one of these. A digest writes one markdown
 * file inside vault.root and NEVER sends anything:
 *  - daily-overview: counts today's daily note (no model, no tools);
 *  - session-index: lists this workbench's chat sessions (no model, no tools);
 *  - email-draft: reads mail through brief.mail (read-only allowlist) and
 *    drafts replies with a model that is offered no tools;
 *  - slack-digest: reads Slack through digests.slack (read-only allowlist) and
 *    summarises it with a model that is offered no tools;
 *  - task-grooming: open tasks carried across the last `taskDays` daily notes
 *    (no model, no tools).
 */
export const DIGEST_IDS = ["daily-overview", "session-index", "email-draft", "slack-digest", "task-grooming"] as const;
export const DigestIdSchema = z.enum(DIGEST_IDS);
export type DigestId = z.infer<typeof DigestIdSchema>;

/** A folder path relative to vault.root with no `..` segment and no NUL. */
const vaultRelFolder = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine(noNul, "must not contain a NUL byte")
  .refine((s) => !s.startsWith("/") && !s.startsWith("\\") && !/^[A-Za-z]:/.test(s), "must be relative to vault.root")
  .refine((s) => !s.split(/[\\/]/).includes(".."), "must not contain ..");

/**
 * Wave 7 (#16): digest settings. Unset fields keep their defaults.
 *  - `folder`: where digests are written, relative to vault.root ("Digests").
 *  - `slack`: the ENABLED MCP server + READ tool the Slack digest reads (the
 *    tool must pass the same read-only allowlist as the brief's mail tool,
 *    checked on save and again at run time). Unset = no Slack digest.
 *  - `taskDays`: how many daily notes back task grooming looks (default 7).
 */
export const DigestsConfigSchema = z.object({
  folder: vaultRelFolder.default("Digests"),
  slack: z
    .object({
      server: briefServerId,
      tool: briefToolName,
      args: z.record(z.unknown()).default({}),
      maxMessages: z.number().int().min(1).max(200).default(50),
    })
    .optional(),
  taskDays: z.number().int().min(1).max(60).default(7),
});
export type DigestsConfig = z.infer<typeof DigestsConfigSchema>;
export const DEFAULT_DIGESTS: DigestsConfig = { folder: "Digests", taskDays: 7 };

/* ------------------------------------------------------------------ *
 * Calendar Hub (design phases 1-4). Defined here, after vaultRelFolder,
 * because the drafts folder reuses it (a const is not usable before its line).
 * ------------------------------------------------------------------ */

/** The hub's five layers. Every source feeds exactly one. */
export const HUB_LAYERS = ["work", "personal", "people", "tasks", "site"] as const;
export const HubLayerSchema = z.enum(HUB_LAYERS);
export type HubLayer = z.infer<typeof HubLayerSchema>;
/** What an event is, for rules and the agenda's tag. */
export const HUB_EVENT_KINDS = ["event", "birthday", "anniversary", "task", "site"] as const;
export const HubEventKindSchema = z.enum(HUB_EVENT_KINDS);
export type HubEventKind = z.infer<typeof HubEventKindSchema>;
export const HUB_IMPORTANCE = ["high", "normal", "low"] as const;
export type HubImportance = (typeof HUB_IMPORTANCE)[number];
/** The deterministic markdown draft templates (no model needed). */
export const HUB_DRAFT_TEMPLATES = ["birthday-note", "anniversary-note", "meeting-prep", "weekly-review", "shift-handover", "ooo-cover"] as const;
export type HubDraftTemplate = (typeof HUB_DRAFT_TEMPLATES)[number];
/** The secret-store ref prefix an ICS source's address lives under. */
export const HUB_ICS_REF_PREFIX = "secret://calendar-hub/ics/";

const HUB_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const hubId = z.string().regex(HUB_ID_RE, "an id of lower-case letters, digits and dashes (up to 32)");
const hubDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "a date as YYYY-MM-DD");
/** A file path relative to vault.root (same rules as vaultRelFolder). */
const vaultRelFile = vaultRelFolder;

/** A site-rhythm pattern (D17): a weekly or on/off cycle of shifts, meetings, reviews. */
export const HubRhythmPatternSchema = z.object({
  id: hubId,
  title: z.string().trim().min(1).max(80),
  kind: z.enum(["shift", "meeting", "review", "peak", "other"]),
  start: clockTime,
  /** end <= start means the pattern runs overnight. */
  end: clockTime,
  repeat: z.discriminatedUnion("type", [
    z.object({ type: z.literal("weekly"), days: z.array(z.number().int().min(1).max(7)).min(1).max(7), everyWeeks: z.number().int().min(1).max(8).default(1), anchor: hubDate.optional() }),
    z.object({ type: z.literal("cycle"), on: z.number().int().min(1).max(14), off: z.number().int().min(1).max(14), anchor: hubDate }),
  ]),
});
export type HubRhythmPattern = z.infer<typeof HubRhythmPatternSchema>;

const hubSourceBase = {
  id: hubId,
  label: z.string().trim().min(1).max(60),
  layer: HubLayerSchema,
  enabled: z.boolean().default(true),
};

/**
 * One hub source (read-only into Studio). An ICS source keeps ONLY a secret
 * ref (`secret://calendar-hub/ics/<id>`): the address lives in secrets.json.
 * There is no `url` field, so a hand-edited one is stripped here.
 */
export const HubSourceSchema = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("mcp"), ...hubSourceBase, calendar: CalendarConfigSchema.optional() }),
    z.object({ kind: z.literal("ics"), ...hubSourceBase, urlRef: z.string().regex(/^secret:\/\/calendar-hub\/ics\/[a-z0-9][a-z0-9-]{0,31}$/, "an ICS source keeps only a secret://calendar-hub/ics/<id> ref") }),
    z.object({ kind: z.literal("roster"), ...hubSourceBase, file: vaultRelFile.default("People/roster.csv") }),
    z.object({ kind: z.literal("tasks"), ...hubSourceBase }),
    z.object({ kind: z.literal("rhythm"), ...hubSourceBase, patterns: z.array(HubRhythmPatternSchema).max(20).default([]) }),
  ])
  .refine((s) => s.kind !== "ics" || s.urlRef === `${HUB_ICS_REF_PREFIX}${s.id}`, { message: "an ICS source's urlRef must be secret://calendar-hub/ics/<its id>" });
export type HubSource = z.infer<typeof HubSourceSchema>;
export type HubSourceKind = HubSource["kind"];

/**
 * One importance / reminder / draft rule (D9). Every given condition must
 * match (AND); inside a list any entry may match (OR). Leads use the
 * grammar in shared/calendar-hub.ts parseLead (D10).
 */
export const HubRuleSchema = z
  .object({
    id: hubId,
    name: z.string().trim().min(1).max(80),
    enabled: z.boolean().default(true),
    when: z
      .object({
        keywords: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
        organizer: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
        layers: z.array(HubLayerSchema).max(5).optional(),
        kinds: z.array(HubEventKindSchema).max(5).optional(),
        minAttendees: z.number().int().min(0).max(10_000).optional(),
        maxAttendees: z.number().int().min(0).max(10_000).optional(),
      })
      .default({}),
    importance: z.enum(HUB_IMPORTANCE).default("normal"),
    reminders: z.array(z.string().trim().refine((s) => !("error" in parseLead(s)), "a reminder lead such as 30m, 2h, 1d or 1d 09:00")).max(5).default([]),
    draft: z.enum(HUB_DRAFT_TEMPLATES).optional(),
  })
  .refine(
    (r) => Boolean(r.when.keywords?.length || r.when.organizer?.length || r.when.layers?.length || r.when.kinds?.length || r.when.minAttendees !== undefined || r.when.maxAttendees !== undefined),
    { message: "a rule needs at least one condition" },
  );
export type HubRule = z.infer<typeof HubRuleSchema>;

export const HubNotifySchema = z.object({ desktop: z.boolean().default(true), browser: z.boolean().default(true), slack: z.boolean().default(false) });

/**
 * Calendar Hub settings. Edited only through the /api/calendar-hub routes
 * (persisted with persistConfigPatch); POST /api/config always keeps the
 * value in force, and it is not in HOME_KEYS or the public config.
 */
export const CalendarHubConfigSchema = z.object({
  sources: z
    .array(HubSourceSchema)
    .max(20)
    .default([])
    .refine((s) => new Set(s.map((x) => x.id)).size === s.length, { message: "calendarHub.sources ids must be unique" }),
  hiddenLayers: z.array(HubLayerSchema).max(5).default([]),
  rules: z
    .array(HubRuleSchema)
    .max(50)
    .default([])
    .refine((r) => new Set(r.map((x) => x.id)).size === r.length, { message: "calendarHub.rules ids must be unique" }),
  notify: HubNotifySchema.default({ desktop: true, browser: true, slack: false }),
  syncMinutes: z.number().int().min(5).max(1440).default(30),
  window: z.object({ pastDays: z.number().int().min(0).max(60).default(7), futureDays: z.number().int().min(7).max(400).default(60) }).default({ pastDays: 7, futureDays: 60 }),
  drafts: z.object({ folder: vaultRelFolder.default("Drafts"), aheadDays: z.number().int().min(0).max(14).default(2) }).default({ folder: "Drafts", aheadDays: 2 }),
});
export type CalendarHubConfig = z.infer<typeof CalendarHubConfigSchema>;
export const DEFAULT_CALENDAR_HUB: CalendarHubConfig = {
  sources: [],
  hiddenLayers: [],
  rules: [],
  notify: { desktop: true, browser: true, slack: false },
  syncMinutes: 30,
  window: { pastDays: 7, futureDays: 60 },
  drafts: { folder: "Drafts", aheadDays: 2 },
};

/**
 * Edition 3 (package A): the Slacker tab, a wrapper around an EXTERNAL
 * site reverse-engineering CLI (server/slacker.ts). Off and unset by default.
 *  - `command`: the CLI (an absolute path, "~/..." or a bare program name).
 *  - `home`: the CLI's own state folder Studio reads recipes from (default ~/.slacker).
 *  - `model`: passed as `-m <model>`; a run refuses until it is set.
 *  - `envKeys`: names of extra env vars for the CLI. Their VALUES are secrets
 *    and live in secrets.json (secret://slacker/env/<KEY>), never here.
 *  - `extraArgs`: appended to every run's argv (never a shell string).
 */
export const SlackerConfigSchema = z.object({
  enabled: z.boolean().default(false),
  command: z.preprocess(unsetIfBlank, z.string().trim().max(1024).optional()),
  home: z.preprocess(unsetIfBlank, z.string().trim().max(1024).optional()),
  // The model follows `-m` in argv, so it must not start with "-" (it would read as a flag).
  model: z.preprocess(unsetIfBlank, z.string().trim().max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/, "model: starts with a letter or digit, then letters, digits and . _ : / @ - only").optional()),
  envKeys: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/, "an env name: letters, digits and _")).max(32).default([]),
  extraArgs: z.array(z.string().max(512).refine((s) => !/[\0\r\n]/.test(s), "an argument must not contain a control character")).max(32).default([]),
});
export type SlackerConfig = z.infer<typeof SlackerConfigSchema>;
export const DEFAULT_SLACKER: SlackerConfig = { enabled: false, envKeys: [], extraArgs: [] };

/** GET /api/slacker/status. `reason`/`fix` are set whenever a run would be refused. */
export interface SlackerStatus {
  configured: boolean;
  /** Setup checklist: a command is saved (`configured` is the same) / a model is saved (optional: none = the program's own). */
  hasCommand?: boolean;
  hasModel?: boolean;
  /** A Slacker install was found on this machine (offered as a "Use detected install" preset). */
  detected?: boolean;
  installed: boolean;
  enabled: boolean;
  ready: boolean;
  reason?: string;
  fix?: string;
  recipesDir: string;
  running: boolean;
  runningId?: string;
  lastRun?: SlackerRunSummary;
  /** Configured env names that have no value yet (a run refuses until they do). */
  missingEnv: string[];
}

/** One recipe in <home>/recipes. Only programmatic ones export as a standalone MCP server. */
export interface SlackerRecipeSummary {
  name: string;
  file: string;
  type: string;
  description: string;
  exportable: boolean;
  createdAt?: string;
  steps: number;
}

export type SlackerStage = "orient" | "capture" | "prove" | "freeze";
export const SLACKER_STAGES: readonly SlackerStage[] = ["orient", "capture", "prove", "freeze"];

/** One NDJSON line of POST /api/slacker/run. */
export type SlackerRunEvent =
  | { stream: "start"; id: string; recipeName?: string }
  | { stream: "stdout" | "stderr"; text: string }
  | { stream: "stage"; stage: SlackerStage }
  | { stream: "error"; text: string }
  | { stream: "end"; code: number; id: string; aborted?: boolean };

export interface SlackerRunSummary {
  id: string;
  site?: string;
  goal: string;
  recipeName?: string;
  startedAt: string;
  endedAt?: string;
  exitCode?: number | null;
  aborted?: boolean;
  /** The furthest stage the run reached (heuristic, from its output). */
  stage?: SlackerStage;
}

/** A stored run: the summary plus its log chunks (o = stdout, e = stderr; capped). */
export interface SlackerRunRecord extends SlackerRunSummary {
  log: { s: "o" | "e"; t: string }[];
  logTruncated?: boolean;
  recipeBefore: string[];
  recipeAfter: string[];
}

/** GET /api/slacker/analysis/:runId — everything is DERIVED from the run log and recipe. */
export interface SlackerAnalysis {
  runId: string;
  uiMap: { label: string; path?: string; source: "recipe" | "log" }[];
  apis: { method: string; url: string; source: "recipe" | "log" }[];
  recipe: (SlackerRecipeSummary & { stepList: { tool: string; intent: string }[] }) | null;
  impact: string | null;
}

/** GET /api/slacker/settings: env values are never sent, only whether each is set. */
export interface SlackerSettingsView {
  enabled: boolean;
  command: string;
  home: string;
  model: string;
  extraArgs: string[];
  env: { key: string; set: boolean }[];
  presets: SlackerPreset[];
}

/** A preset a plugin offers for Settings > Slacker (fills the form; nothing is saved until Save). */
export interface SlackerPreset {
  id: string;
  label: string;
  description?: string;
  command?: string;
  home?: string;
  model?: string;
  extraArgs?: string[];
  /** Env names with a suggested value; "" = the user must fill it in. */
  env?: Record<string, string>;
}

export const ConfigSchema = z.object({
  /**
   * Wave 1 (#2): the name the Home greeting uses ("Good morning, <name>.").
   * Unset by default: the greeting then reads "Good morning." with no name.
   */
  displayName: z.preprocess(unsetIfBlank, z.string().trim().max(80).optional()),
  /**
   * Wave 1 (#2): IANA timezone for the greeting, the Home date and "today" in
   * the notes reader. Unset by default = the browser's zone (server: its own).
   */
  timezone: z.preprocess(unsetIfBlank, z.string().refine(isValidTimeZone, "timezone must be an IANA zone such as Europe/London").optional()),
  /** Wave 1 (F2): the notes vault; see VaultConfigSchema. Unset by default. */
  vault: z.preprocess((v) => (v === null ? undefined : v), VaultConfigSchema.optional()),
  /** Wave 1 (#1): the opening intro; see IntroConfigSchema. */
  intro: IntroConfigSchema.default({ runAutomations: [] }),
  /** Wave 2 (#3): the Morning brief; see BriefConfigSchema. Unset by default. */
  brief: z.preprocess((v) => (v === null ? undefined : v), BriefConfigSchema.optional()),
  /** Wave 2 (#5): Vault Brain roots; see BrainConfigSchema. Empty by default. */
  brain: BrainConfigSchema.default({ roots: [] }),
  /** Wave 3 (#10a): workflow capture; see CaptureConfigSchema. Off by default. */
  capture: CaptureConfigSchema.default({}),
  /** Overhaul W3-H: session retention; see RetentionConfigSchema. Keep forever by default. */
  retention: RetentionConfigSchema.default({ sessionsDays: 0 }),
  /** Optional built-in apps (Money); see AppsConfigSchema. All excluded by default. */
  apps: AppsConfigSchema.default({ money: false }),
  /** S5: sign-in cookie lifetime; see AuthConfigSchema. 30 days by default. */
  auth: AuthConfigSchema.default({ cookieDays: 30 }),
  /** Wave 3 (#11): which assistant histories Insights reads. */
  insights: InsightsConfigSchema.default({ sources: [...INSIGHTS_SOURCES] }),
  /** Wave 4 (#6): repos the Command Centre's sync card reads; see SyncConfigSchema. */
  sync: SyncConfigSchema.default({ repos: [] }),
  /** Wave 5 (#12, #13): work days and hours; see ScheduleConfigSchema. */
  schedule: ScheduleConfigSchema.default(DEFAULT_SCHEDULE),
  /** Wave 5 (#13): the calendar MCP the Calendar view reads; see CalendarConfigSchema. Unset by default. */
  calendar: z.preprocess((v) => (v === null ? undefined : v), CalendarConfigSchema.optional()),
  /** Wave 5 (#17): the monthly usage budget; see BudgetConfigSchema. Off by default. */
  budget: BudgetConfigSchema.default(DEFAULT_BUDGET),
  /** Wave 6 (#18): the Health view's probes; see HealthConfigSchema. */
  health: HealthConfigSchema.default({ probes: DEFAULT_HEALTH_PROBES }),
  /** Wave 6 (#20): the CLI panel; see CliPanelConfigSchema. Shell strings are off by default. */
  cliPanel: CliPanelConfigSchema.default(DEFAULT_CLI_PANEL),
  /** Wave 7 (#16): digest automations' output folder and Slack source; see DigestsConfigSchema. */
  digests: DigestsConfigSchema.default(DEFAULT_DIGESTS),
  /** Edition 3 (package A): the Slacker tab; see SlackerConfigSchema. Off by default. */
  slacker: SlackerConfigSchema.default(DEFAULT_SLACKER),
  /**
   * Edition 3 (package B): JARVIS. `desktopAgentPort` is the Windows desktop
   * agent's port, always reached on 127.0.0.1 (loopback only). Unset = 8765.
   */
  jarvis: z.preprocess((v) => (v === null ? undefined : v), z.object({ desktopAgentPort: z.number().int().min(1).max(65535).optional(), aiAssist: z.boolean().optional() }).optional()),
  /** Calendar Hub: sources, layers, rules, notifications; see CalendarHubConfigSchema. Empty by default. */
  calendarHub: CalendarHubConfigSchema.default(DEFAULT_CALENDAR_HUB),
  providers: z.record(ProviderConfigSchema).default({}),
  defaultProvider: z.string().default("bedrock"),
  /**
   * NEVER defaulted to a hardcoded model id. When absent the UI lists the
   * provider's reported models and asks the user to pick.
   *
   * Accepts null or "" and normalises them to "no default": GET /api/config
   * serialises an absent default as `null`, so a straight round-trip POST would
   * otherwise be rejected by a bare `z.string().optional()` (null is neither a
   * string nor undefined). Normalising here keeps the round-trip lossless (D2).
   */
  defaultModel: z.preprocess((v) => (v === null || v === "" ? undefined : v), z.string().optional()),
  approvalDefault: ApprovalModeSchema.default("ask"),
  bindHost: z.string().default("127.0.0.1"),
  port: z.number().int().positive().default(5480),
  allowRemote: z.boolean().default(false),
  workspaceRoots: z.array(z.string()).default(["."]),
  yolo: YoloConfigSchema.default({ durations: [15, 30, 60], defaultDuration: 30 }),
  /**
   * OPTIONAL per-model prices (item 8), keyed by model id, used only to turn the
   * persisted token counts into a cost estimate in the Usage report. Empty by
   * default: with no entry, the report shows token counts and no cost. No model
   * id or price is ever hardcoded — this is entirely user-supplied in Settings.
   */
  modelPrices: z.record(ModelPriceSchema).default({}),
  /** Per-CLI settings (binary override + engine toggle), keyed by CliId. */
  cliTools: z.record(CliToolSettingsSchema).default({}),
  /**
   * Phase 3 item 5: the global KILL SWITCH. When true every automation
   * (scheduled jobs incl. self-build, manual "Run now", webhooks, the evolve
   * schedule) is paused and the build runner refuses to queue or start a build.
   * A build already running is left to finish (cancel it explicitly).
   */
  killSwitch: z.boolean().default(false),
});
export type Config = z.infer<typeof ConfigSchema>;

/* ------------------------------------------------------------------ *
 * Automations — scheduled jobs and webhooks
 * ------------------------------------------------------------------ */

/**
 * Approval modes allowed for UNATTENDED runs (scheduled jobs + webhooks). YOLO
 * is deliberately excluded: an automation runs with no human present, so an
 * unbounded auto-approve would be unsafe. The API rejects "yolo" explicitly, and
 * this schema is the type-level guarantee that a stored automation never carries
 * it. In every mode the denylist still applies, and in `ask` a tool that needs
 * approval is auto-DENIED (there is no human to ask).
 */
export const UnattendedApprovalModeSchema = z.enum(["ask", "trust-reads", "trust"]);
export type UnattendedApprovalMode = z.infer<typeof UnattendedApprovalModeSchema>;

/**
 * A job's schedule: either a 5-field cron expression or an every-N-minutes
 * interval. Mirrors shared/cron.ts's Schedule type (kept as a zod schema here so
 * stored/transported jobs are validated). The cron string is validated for
 * fire-ability at the API layer (parseCron), not in the schema, so the API can
 * return a precise field-level error message.
 */
export const ScheduleSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("cron"), expr: z.string().min(1) }),
  z.object({ kind: z.literal("every"), minutes: z.number().int().positive() }),
]);
export type Schedule = z.infer<typeof ScheduleSchema>;

/**
 * A job's type (phase 3, item 5). `prompt` (the default, every job before this
 * field existed) runs `prompt` as an unattended chat. `self-build` takes the
 * top queued backlog item of `projectId` and starts a CI build with that
 * project's chosen engine; it never accepts a build (a human does).
 */
export const AutomationJobKindSchema = z.enum(["prompt", "self-build", "morning-brief", "digest"]);
export type AutomationJobKind = z.infer<typeof AutomationJobKindSchema>;

/**
 * A scheduled job. `enabled` defaults to false: new jobs are created DISABLED so
 * nothing fires until the operator reviews it. `provider`/`model` are optional —
 * absent means "use the configured default". `agent` selects which agent runs.
 */
export const AutomationJobSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  kind: AutomationJobKindSchema.default("prompt"),
  /** self-build: the build project whose backlog the job drains. */
  projectId: z.string().optional(),
  /** Wave 7 (#16) digest jobs: which digest runs (fixed at creation). */
  digest: DigestIdSchema.optional(),
  prompt: z.string().default(""),
  agent: z.string().optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  schedule: ScheduleSchema,
  approvalMode: UnattendedApprovalModeSchema.default("trust-reads"),
  enabled: z.boolean().default(false),
  /**
   * Fix round F1 (M3): when (epoch ms) the operator acknowledged that this
   * self-build job runs model-written code WITHOUT an OS sandbox (no bwrap on
   * the host). Enabling such a job is refused until this is set.
   */
  unsandboxedAcknowledgedAt: z.number().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type AutomationJob = z.infer<typeof AutomationJobSchema>;

/**
 * A webhook. The one-time secret is NEVER part of this (public) shape — only its
 * salted hash is stored server-side (see server/automations/store.ts). A webhook
 * fires when POSTed with its bearer secret; the JSON body is available to the
 * prompt template via {{body}} / {{body.field}}.
 */
export const WebhookSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  prompt: z.string().default(""),
  agent: z.string().optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  approvalMode: UnattendedApprovalModeSchema.default("trust-reads"),
  /** Max triggers accepted per rolling minute (per webhook). */
  rateLimitPerMin: z.number().int().positive().default(10),
  enabled: z.boolean().default(true),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Webhook = z.infer<typeof WebhookSchema>;

/** How an automation run was triggered. */
export const RunTriggerSchema = z.enum(["schedule", "manual", "webhook"]);
export type RunTrigger = z.infer<typeof RunTriggerSchema>;

/**
 * The terminal (or in-flight) status of a run:
 *  - running      : the run is in progress.
 *  - ok           : completed without error or denied tools.
 *  - error        : the provider or orchestrator raised an error.
 *  - denied-tools : a tool needed approval and was auto-denied (no human).
 *  - skipped      : the scheduler skipped this fire (overlap / global cap /
 *                   missed while the server was down).
 */
export const RunStatusSchema = z.enum(["running", "ok", "error", "denied-tools", "skipped"]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

/** One run record. `ownerKind`+`ownerId` link it back to the job or webhook. */
export const AutomationRunSchema = z.object({
  id: z.string(),
  ownerKind: z.enum(["job", "webhook"]),
  ownerId: z.string(),
  trigger: RunTriggerSchema,
  status: RunStatusSchema,
  startedAt: z.number(),
  endedAt: z.number().optional(),
  sessionId: z.string().optional(),
  error: z.string().optional(),
  /** self-build runs: the build the run queued and started. */
  buildId: z.string().optional(),
  /** Task runs (brief/digest): what ran, mail-free. Shown in the Automations run viewer. */
  summary: z.string().optional(),
  /** Task runs: counts and where the result is, mail-free. */
  note: z.string().optional(),
  /** Digest runs: the file written, relative to vault.root. */
  outputFile: z.string().optional(),
  /** Morning brief runs: the brief's date (YYYY-MM-DD), for the Brief view link. */
  briefDate: z.string().optional(),
});
export type AutomationRun = z.infer<typeof AutomationRunSchema>;

/**
 * The well-known pseudo-session the server broadcasts automation run start/finish
 * events on, over the SAME multiplexed SSE stream a browser tab already holds.
 * The Automations view subscribes to it (like any session) to live-refresh run
 * history; it is not a real chat session and never persists turns.
 */
export const AUTOMATION_STREAM = "__automations__";

/**
 * Phase 3 item 6: the pseudo-session CI build changes are broadcast on (same
 * multiplexed stream, same token auth). Like AUTOMATION_STREAM it never
 * persists turns; the views treat each `build` event as "re-read this build".
 */
export const BUILD_STREAM = "__builds__";

/**
 * Wave 2 (#3): the pseudo-session Morning brief changes are nudged on (a new
 * brief, a send waiting for approval, a send resolved). Never persists turns.
 */
export const BRIEF_STREAM = "__brief__";

/**
 * Calendar Hub: the pseudo-session hub changes are nudged on (a sync changed
 * events, a reminder fired, a draft send waits for approval). Never persists turns.
 */
export const CALENDAR_HUB_STREAM = "__calendar_hub__";

/* ------------------------------------------------------------------ *
 * Learning system — lessons
 * ------------------------------------------------------------------ */

/**
 * A lesson's scope. `project` lessons apply to the whole data home (one
 * project per home today); `agent` lessons apply only when the named agent is
 * the one running (the agent name is carried in `agent`).
 */
export const LessonScopeSchema = z.enum(["project", "agent"]);
export type LessonScope = z.infer<typeof LessonScopeSchema>;

/**
 * Where a lesson came from. `import` (item 7) marks a lesson created by the
 * JSON import path: imported lessons always carry this source so an operator
 * can tell a shared/imported lesson apart from one this project learned, and
 * they start at a deliberately lower confidence (see server/lessons/store.ts).
 */
export const LessonSourceSchema = z.enum(["user-correction", "observation", "manual", "import"]);
export type LessonSource = z.infer<typeof LessonSourceSchema>;

/**
 * A lesson's injection state. `active` lessons are eligible for re-injection
 * (item 3); a lesson whose confidence has fallen below the dormancy threshold
 * is `dormant` and is never injected (but is kept, so later evidence can revive
 * it). `pending` (VS-M3) is an IMPORTED lesson nobody has reviewed yet: it is
 * never injected — into chat or automations — until the user activates it in
 * the Lessons panel. The field is DERIVED (from `pendingReview`, then from
 * confidence) and recomputed on every change.
 */
export const LessonStatusSchema = z.enum(["active", "dormant", "pending"]);
export type LessonStatus = z.infer<typeof LessonStatusSchema>;

/**
 * VS-M3: per-field length caps for a lesson's text, enforced on create, edit
 * and import. A lesson is one short rule: the whole injected block is budgeted
 * at 1200 chars (server/lessons/inject.ts), so a longer field can only crowd
 * out other lessons or carry a payload. Stored lessons are not re-validated
 * against these (an older, longer lesson still loads).
 */
export const LESSON_TRIGGER_MAX_LEN = 200;
export const LESSON_ACTION_MAX_LEN = 600;

/**
 * Confidence band shared by the store and the UI. New/edited lessons live in
 * [MIN, MAX]; confirmations raise confidence (capped at MAX so a lesson is
 * never treated as certain), corrections lower it, and once it falls BELOW MIN
 * the lesson goes dormant and stops being injected.
 */
export const LESSON_CONFIDENCE_MIN = 0.3;
export const LESSON_CONFIDENCE_MAX = 0.9;

/**
 * A single learned lesson. `trigger` is when it applies, `action` is the rule
 * (what to do); `negative` marks a "do NOT" rule. `confidence` is persisted as
 * its value at the last evidence event (create/confirm/contradict); time decay
 * is computed forward from `updatedAt` by the store, so it is never stored
 * twice (see server/lessons/store.ts).
 */
export const LessonSchema = z.object({
  id: z.string(),
  trigger: z.string().default(""),
  action: z.string().default(""),
  negative: z.boolean().default(false),
  scope: LessonScopeSchema.default("project"),
  agent: z.string().optional(),
  confidence: z.number().min(0).max(1),
  evidenceCount: z.number().int().nonnegative().default(0),
  /**
   * Item 3: how many times this lesson has been re-injected into a prompt (one
   * increment per reply it was applied to). Separate from `evidenceCount`
   * (confirm/contradict) and from confidence — being applied is not evidence,
   * so it never moves confidence or re-anchors the decay clock. Defaults to 0
   * so lessons saved before this field still parse.
   */
  appliedCount: z.number().int().nonnegative().default(0),
  source: LessonSourceSchema.default("manual"),
  status: LessonStatusSchema.default("active"),
  /**
   * VS-M3: true while an IMPORTED lesson awaits the user's review. A pending
   * lesson is never injected and does not decay; activating it clears this
   * flag and starts its decay clock. Defaults to false, so every lesson saved
   * before this field existed loads as reviewed (no behaviour change).
   */
  pendingReview: z.boolean().default(false),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Lesson = z.infer<typeof LessonSchema>;

/**
 * Item 6 (lesson health): one row per (lesson, application) — a durable record
 * that a given lesson was re-injected into a prompt, in which session, and
 * when. This is the join key between a lesson and the correction observations
 * that followed it in the same session: a correction AFTER a lesson's
 * application counts as a "hurt" for that lesson. Written by the store's
 * `markApplied` (one line per applied id) to an append-only JSONL log, so it is
 * never a field on the lesson itself (and older lesson records are unaffected).
 */
export const LessonApplicationSchema = z.object({
  id: z.string(),
  lessonId: z.string(),
  session: z.string().default(""),
  ts: z.number(),
  /**
   * VS-M5: the 1-based user turn the lesson was injected for. A correction row
   * names the turn it corrects, so health can hurt exactly the applications of
   * that turn. Absent on older rows and on automation runs.
   */
  turn: z.number().int().positive().optional(),
});
export type LessonApplication = z.infer<typeof LessonApplicationSchema>;

/**
 * Item 6: a lesson's DERIVED health, recomputed on every read (never stored, so
 * it needs no migration and reflects the latest observations). `appliedCount`
 * is the lesson's lifetime applied count (item 3); `helped`/`hurt` are counted
 * over the retained application + observation window, so `helped + hurt` can be
 * fewer than `appliedCount`. `healthScore` is a bounded [0,1] blend of
 * confidence and the helped/hurt signal, minus a staleness penalty;
 * `needsReview` drives the "Needs review" list in the Lessons panel. The math
 * lives in server/lessons/health.ts.
 */
export const LessonHealthSchema = z.object({
  lessonId: z.string(),
  status: LessonStatusSchema,
  confidence: z.number(),
  appliedCount: z.number().int().nonnegative(),
  helped: z.number().int().nonnegative(),
  hurt: z.number().int().nonnegative(),
  lastAppliedAt: z.number().optional(),
  stale: z.boolean(),
  healthScore: z.number(),
  needsReview: z.boolean(),
});
export type LessonHealth = z.infer<typeof LessonHealthSchema>;

/* ---------------------------- export / import (item 7) --------------------- */

/**
 * The on-the-wire discriminator for a lessons export file, and the schema
 * version it carries. The import path REQUIRES both (an export whose `schema`
 * literal or `version` number does not match is rejected as malformed before
 * any lesson is created), so the format can evolve without silently
 * mis-reading an older or foreign file.
 */
export const LESSON_EXPORT_SCHEMA = "vault-studio/lessons" as const;
export const LESSON_EXPORT_VERSION = 1;

/**
 * The maximum confidence an IMPORTED lesson may start at. Imported lessons are
 * never trusted at their source's confidence: they start at min(original, this)
 * (then clamped into the active band by the store), so a shared lesson has to
 * earn confidence here through confirmation rather than arriving pre-trusted.
 */
export const LESSON_IMPORT_MAX_CONFIDENCE = 0.5;

/**
 * One lesson as it appears in an export file. Only the portable, editable
 * fields travel: identity, timestamps, evidence/applied counts and the derived
 * status are store-owned and are re-created on import. Every field defaults so
 * a hand-written or older file still parses. `trigger`/`action` are re-redacted
 * on export (the store already redacts on write; this is defence in depth) and
 * again on import.
 */
export const LessonExportEntrySchema = z.object({
  trigger: z.string().min(1),
  action: z.string().min(1),
  negative: z.boolean().default(false),
  scope: LessonScopeSchema.default("project"),
  agent: z.string().optional(),
  confidence: z.number().min(0).max(1).default(LESSON_IMPORT_MAX_CONFIDENCE),
  source: LessonSourceSchema.default("manual"),
});
export type LessonExportEntry = z.infer<typeof LessonExportEntrySchema>;

/**
 * A full lessons export: the schema discriminator, its version, the time it was
 * produced, and the portable lesson entries. Exports are redacted; imports are
 * validated against this schema, size-capped and de-duplicated by trigger+action
 * (see server/lessons/transfer.ts and the store's import method).
 */
export const LessonExportSchema = z.object({
  schema: z.literal(LESSON_EXPORT_SCHEMA),
  version: z.number().int(),
  exportedAt: z.number(),
  lessons: z.array(LessonExportEntrySchema),
});
export type LessonExport = z.infer<typeof LessonExportSchema>;

/**
 * The result the import path returns: how many were created vs. de-duplicated.
 * VS-M3: `rejected` counts entries refused for an over-long field (the HTTP
 * route rejects such a file outright; this is the store's own backstop), and
 * `dryRun` is true when nothing was written (the preview). Imported lessons
 * arrive `pending` until the user activates them.
 */
export const LessonImportResultSchema = z.object({
  imported: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  rejected: z.number().int().nonnegative().default(0),
  dryRun: z.boolean().default(false),
  lessons: z.array(LessonSchema),
});
export type LessonImportResult = z.infer<typeof LessonImportResultSchema>;

/* --------------------------- accepted skills (VS-M6) --------------------------- */

/**
 * The most accepted skills injected into one prompt (alphabetical by name).
 * Shared so the Lessons panel states the real limit (review round 1).
 */
export const SKILL_INJECT_TOP_N = 4;

/**
 * Review round 1: a file in `<home>/skills/` as the Lessons panel lists it.
 * Only `accepted` skills are injected:
 *  - accepted: recorded by Accept in the manifest, and the file still matches
 *    the recorded sha256;
 *  - modified: recorded, but the file changed since (or is no longer a plain
 *    readable file); NOT injected until removed and accepted again;
 *  - unreviewed: a file nobody accepted (hand-dropped or planted); NOT injected;
 *  - missing: recorded, but the file is gone.
 */
export const SkillStatusSchema = z.enum(["accepted", "modified", "unreviewed", "missing"]);
export type SkillStatus = z.infer<typeof SkillStatusSchema>;

/**
 * Where an accepted skill came from: `built` (Evolve Accept, one
 * `skills/<name>.md` file), `imported` (Settings > Skills > Import, a
 * `skills/<name>/` folder) or `catalog` (imported from the bundled catalogue).
 */
export const SkillSourceSchema = z.enum(["built", "imported", "catalog"]);
export type SkillSource = z.infer<typeof SkillSourceSchema>;

export const SkillListingSchema = z.object({
  name: z.string(),
  status: SkillStatusSchema,
  acceptedAt: z.number().optional(),
  /** Import my skills: where it came from (absent on an unreviewed entry = a `.md` file is `built`, a folder `imported`). */
  source: SkillSourceSchema.optional(),
  /** Import my skills: false = kept on disk but NOT injected (default true). */
  enabled: z.boolean().optional(),
  /** Import my skills: bytes of prompt-visible text on disk (SKILL.md + imported .md files, or the .md file). */
  bytes: z.number().optional(),
  /** Import my skills: the SKILL.md frontmatter description, when recorded at import. */
  description: z.string().optional(),
});
export type SkillListing = z.infer<typeof SkillListingSchema>;

/** Import my skills: total bytes of imported skill text injected into one prompt (newest accepted first). */
export const IMPORTED_SKILLS_INJECT_MAX_BYTES = 64 * 1024;

/** Import my skills: one skill folder a dry run (or an import) found. */
export interface SkillImportFound {
  name: string;
  /** The folder it was read from (absolute, real path). */
  dir: string;
  description?: string;
  /** Bytes of prompt-visible text that would be imported. */
  bytes: number;
  /** The files that would be imported, relative to the skill folder (SKILL.md first). */
  files: string[];
  /** What is NOT imported and why (scripts, other files), plus soft notes. */
  warnings: string[];
  /** A skill of this name already exists in Studio (import needs `replace`). */
  conflict: boolean;
  /** The first lines of its SKILL.md (SKILL_IMPORT_PREVIEW_LINES, at most SKILL_IMPORT_PREVIEW_MAX_CHARS), so the review shows the text. */
  skillMdHead: string;
}

/** Import my skills: lines of SKILL.md shown in the review. */
export const SKILL_IMPORT_PREVIEW_LINES = 40;
/** Import my skills: most characters of SKILL.md shown in the review. */
export const SKILL_IMPORT_PREVIEW_MAX_CHARS = 4000;

/** Import my skills: a folder that was not imported, and why. */
export interface SkillImportSkipped {
  dir: string;
  reason: string;
}

/** POST /api/skills/import?dryRun=1 (and the preview half of a real import). */
export interface SkillImportPreview {
  found: SkillImportFound[];
  skipped: SkillImportSkipped[];
}

/** POST /api/skills/import (no dry run). */
export interface SkillImportResult extends SkillImportPreview {
  imported: string[];
}

/* ------------------------------- observations ------------------------------- */

/** The outcome of one captured tool round. */
export const ObservationOutcomeSchema = z.enum(["ok", "err", "denied"]);
export type ObservationOutcome = z.infer<typeof ObservationOutcomeSchema>;

/**
 * One observation: the learning system's raw signal, captured INSIDE the agent
 * loop after a tool round (server/chat-run.ts via its `observe` hook), never
 * from a shell hook. `args` and `result` are redacted + size-capped summaries
 * (server/redact.ts) — never the raw payloads — so no secret in a tool argument
 * ever reaches disk. `outcome` is ok | err | denied. Observations are stored as
 * append-only JSONL and the file is size-capped with a single rotated
 * generation (server/observations/store.ts).
 *
 * VS-M5: a user correction is about the PREVIOUS assistant turn (the mistake),
 * not the tool rounds run in reply to it (the fix). So `kind` separates:
 *  - "tool": one tool round, tagged with the 1-based user `turn` it ran in;
 *  - "correction": one TURN-LEVEL row written when the user's message in `turn`
 *    looks like a correction. It names the turn it corrects (`correctedTurn`),
 *    that turn's tools (`correctedTools`, possibly empty) and the lessons that
 *    were injected for it (`correctedLessonIds`). It stores no user text.
 * `correction` is true on a correction row. On a TOOL row it is legacy: older
 * builds set it on the correcting turn's own rounds (the mis-attribution this
 * fixes), so the clusterer and the health evaluator ignore it there.
 */
export const ObservationKindSchema = z.enum(["tool", "correction"]);
export type ObservationKind = z.infer<typeof ObservationKindSchema>;

export const ObservationSchema = z.object({
  id: z.string(),
  ts: z.number(),
  session: z.string().default(""),
  agent: z.string().optional(),
  kind: ObservationKindSchema.default("tool"),
  /** VS-M5: the 1-based user turn this row was written in (absent on older rows). */
  turn: z.number().int().positive().optional(),
  tool: z.string().default(""),
  outcome: ObservationOutcomeSchema,
  args: z.string().default(""),
  result: z.string().default(""),
  correction: z.boolean().default(false),
  /** VS-M5, correction rows: the turn the user corrected. */
  correctedTurn: z.number().int().positive().optional(),
  /** VS-M5, correction rows: the tools that turn ran (empty when it ran none). */
  correctedTools: z.array(z.string()).default([]),
  /** VS-M5, correction rows: the lessons injected for that turn. */
  correctedLessonIds: z.array(z.string()).default([]),
});
export type Observation = z.infer<typeof ObservationSchema>;

/* ------------------------------------------------------------------ *
 * Learning system — evolve (staging-only proposals)
 * ------------------------------------------------------------------ */

/**
 * The single evolve job's configuration. `enabled` defaults to false: an
 * unattended evolve run never fires until the operator deliberately turns it on
 * (the same "created disabled" rule the automations jobs follow). `schedule`
 * reuses the automations Schedule shape (so the same scheduler drives it);
 * `llmSummary` opts into an OPTIONAL, best-effort LLM title refinement that is
 * never required and always falls back to the deterministic title. `lastRunAt`
 * is the wall-clock of the last completed run (display only).
 */
export const EvolveConfigSchema = z.object({
  enabled: z.boolean().default(false),
  schedule: ScheduleSchema.default({ kind: "every", minutes: 1440 }),
  llmSummary: z.boolean().default(false),
  lastRunAt: z.number().optional(),
});
export type EvolveConfig = z.infer<typeof EvolveConfigSchema>;

/** What a proposal becomes once a human Accepts it: a lesson or a skill file. */
export const EvolveProposalKindSchema = z.enum(["lesson", "skill"]);
export type EvolveProposalKind = z.infer<typeof EvolveProposalKindSchema>;

/**
 * The evidence behind a proposal: how many observations formed the cluster, how
 * many were corrections/errors, which tools were involved, and a few redacted
 * sample snippets. All text is redacted before it is written to the staging
 * area (same shared redactor as lessons/observations).
 */
export const EvolveEvidenceSchema = z.object({
  observationCount: z.number().int().nonnegative().default(0),
  correctionCount: z.number().int().nonnegative().default(0),
  errorCount: z.number().int().nonnegative().default(0),
  tools: z.array(z.string()).default([]),
  samples: z.array(z.string()).default([]),
});
export type EvolveEvidence = z.infer<typeof EvolveEvidenceSchema>;

/**
 * One PROPOSED lesson or skill produced by an evolve run. A proposal lives ONLY
 * in the staging area (one JSON file per proposal under the data home) until a
 * human Accepts it (promote → a live lesson, or a skill file) or Rejects it
 * (discard the staging file). Nothing here is live. `clusterKey` is the
 * deterministic grouping key the clusterer derived; `id` is derived
 * deterministically FROM it, so re-running evolve never stages the same cluster
 * twice (the runner skips a clusterKey already present in staging).
 */
export const EvolveProposalSchema = z.object({
  id: z.string(),
  kind: EvolveProposalKindSchema,
  clusterKey: z.string(),
  title: z.string().default(""),
  // Lesson fields (meaningful when kind === "lesson").
  trigger: z.string().default(""),
  action: z.string().default(""),
  negative: z.boolean().default(false),
  scope: LessonScopeSchema.default("project"),
  agent: z.string().optional(),
  /** Suggested starting confidence if accepted (proposals start low). */
  suggestedConfidence: z.number().min(0).max(1).default(LESSON_CONFIDENCE_MIN),
  // Skill fields (meaningful when kind === "skill").
  skillName: z.string().optional(),
  body: z.string().default(""),
  evidence: EvolveEvidenceSchema.default({
    observationCount: 0,
    correctionCount: 0,
    errorCount: 0,
    tools: [],
    samples: [],
  }),
  createdAt: z.number(),
});
export type EvolveProposal = z.infer<typeof EvolveProposalSchema>;

/* ------------------------------------------------------------------ *
 * Usage / cost report (item 8)
 * ------------------------------------------------------------------ */

/**
 * Aggregated token usage for one grouping key (a session, agent, model,
 * provider, or day). Built entirely from the usage records already persisted on
 * assistant turns — nothing new is written for the report.
 *
 *  - `inTokens`/`outTokens` are the SUM of the `usage.in`/`usage.out` fields of
 *    the assistant turns in this group that carried a usage record.
 *  - `turnsWithUsage` is how many turns contributed those tokens; `turnsUnknown`
 *    is assistant turns in this group with NO usage record. An unknown turn is
 *    counted as unknown — never as a zero-cost / zero-token turn — so it never
 *    silently deflates an average or a cost.
 *  - `costUsd` is present ONLY when the user configured a price for the relevant
 *    model(s) in Settings; `costPartial` is true when some turns in the group
 *    could not be priced (no configured price, or an unknown-usage turn), so the
 *    cost shown is a lower bound rather than the whole group.
 */
export const UsageTotalsSchema = z.object({
  inTokens: z.number(),
  outTokens: z.number(),
  turns: z.number(),
  turnsWithUsage: z.number(),
  turnsUnknown: z.number(),
  costUsd: z.number().optional(),
  costPartial: z.boolean().optional(),
});
export type UsageTotals = z.infer<typeof UsageTotalsSchema>;

/** One row of a report breakdown: a grouping key + optional human label + totals. */
export const UsageGroupSchema = UsageTotalsSchema.extend({
  /** The grouping value: session id, agent, model id, provider, or YYYY-MM-DD. */
  key: z.string(),
  /** An optional friendlier label (e.g. a session's title). */
  label: z.string().optional(),
});
export type UsageGroup = z.infer<typeof UsageGroupSchema>;

/**
 * The full report: overall totals plus one breakdown per dimension. Within each
 * breakdown every assistant turn is attributed to exactly one group (an absent
 * agent/model/provider falls into the "(unknown)" group), so the sum of a
 * breakdown's token counts always equals the overall totals. `hasPrices` reflects
 * whether ANY per-model price is configured; when false, no `costUsd` is set
 * anywhere and the UI shows token counts only. Days are bucketed in UTC.
 */
export const UsageReportSchema = z.object({
  totals: UsageTotalsSchema,
  bySession: z.array(UsageGroupSchema),
  byAgent: z.array(UsageGroupSchema),
  byModel: z.array(UsageGroupSchema),
  byProvider: z.array(UsageGroupSchema),
  byDay: z.array(UsageGroupSchema),
  hasPrices: z.boolean(),
  /**
   * Overhaul W1-A: models seen in the sessions or the usage ledger that have
   * no price — the exact `count` and the first 20 `ids` (sorted). Set by
   * GET /api/usage; computeUsageReport itself leaves it out.
   */
  unpricedModels: z.object({ count: z.number().int().nonnegative(), ids: z.array(z.string()) }).optional(),
});
export type UsageReport = z.infer<typeof UsageReportSchema>;

/** The key used for an absent agent/model/provider in a report breakdown. */
export const USAGE_UNKNOWN_KEY = "(unknown)";

/* ------------------------------------------------------------------ *
 * Builds / CI engine (phase 3, item 2)
 * ------------------------------------------------------------------ */

/**
 * A build's lifecycle. The happy path is
 *   queued -> planning -> building -> verifying -> reviewing -> ready
 * and a human then moves `ready` to `accepted` or `rejected`. `failed` and
 * `cancelled` are reachable from every non-terminal state. The legal edges live
 * in ONE table (server/builds/store.ts BUILD_TRANSITIONS); nothing else may move
 * a build.
 */
export const BuildStatusSchema = z.enum([
  "queued",
  "planning",
  "building",
  "verifying",
  "reviewing",
  "ready",
  "accepted",
  "rejected",
  "failed",
  "cancelled",
]);
export type BuildStatus = z.infer<typeof BuildStatusSchema>;

/** The states in which an engine/verify step is actively running. */
export const BUILD_RUNNING_STATES: readonly BuildStatus[] = ["planning", "building", "verifying", "reviewing"];

/**
 * A command line as an argv ARRAY (never a shell string): argv[0] is the
 * program, the rest are its arguments, passed to spawn() with shell:false.
 */
export const ArgvSchema = z.array(z.string().min(1)).min(1);

/**
 * A project the CI engine may build. `repoPath` is an absolute path to a git
 * checkout; every build gets its own worktree on branch `vs-build/<id>` cut
 * from `baseBranch`. `verify` is run in the worktree as the unattended gate;
 * `setup` (optional) runs once after the worktree is created (e.g. install
 * dependencies). `allowedPaths` are worktree-relative prefixes the engine may
 * write under ("." = anywhere in the worktree except .git).
 */
export const BuildProjectSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  name: z.string().min(1).max(120),
  repoPath: z.string().min(1),
  baseBranch: z.string().min(1).default("main"),
  verify: ArgvSchema,
  setup: ArgvSchema.optional(),
  verifyTimeoutSec: z.number().int().positive().max(7200).default(600),
  allowedPaths: z.array(z.string().min(1)).min(1).default(["."]),
  /** Extra env var NAMES passed through to setup/verify (secret-looking names are still dropped). */
  envPassthrough: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).default([]),
  /** The engine a self-build job uses for this project (item 5); a manual build may name any engine. */
  engine: z.string().min(1).max(64).optional(),
});
export type BuildProject = z.infer<typeof BuildProjectSchema>;
export type BuildProjectInput = z.input<typeof BuildProjectSchema>;

/** The captured result of one verify (or setup) run. Output is redacted + size-capped. */
export const VerifyResultSchema = z.object({
  argv: z.array(z.string()),
  exitCode: z.number().nullable(),
  signal: z.string().nullable(),
  timedOut: z.boolean(),
  durationMs: z.number(),
  output: z.string(),
  truncated: z.boolean(),
  ok: z.boolean(),
});
export type VerifyResult = z.infer<typeof VerifyResultSchema>;

/** A reviewer's verdict on a finished build. */
export const BuildReviewSchema = z.object({
  verdict: z.enum(["approve", "changes", "reject"]),
  notes: z.string(),
  by: z.string(),
});
export type BuildReview = z.infer<typeof BuildReviewSchema>;

export const BuildSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  title: z.string().min(1).max(200),
  description: z.string().max(20_000).default(""),
  engine: z.string(),
  status: BuildStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  error: z.string().optional(),
  branch: z.string(),
  baseBranch: z.string(),
  baseSha: z.string().optional(),
  headSha: z.string().optional(),
  /** Absolute worktree path while one exists; cleared once it is removed. */
  worktreePath: z.string().optional(),
  plan: z.string().optional(),
  summary: z.string().optional(),
  verify: VerifyResultSchema.optional(),
  review: BuildReviewSchema.optional(),
  /** Set on accept: whether the branch was merged into the base checkout. */
  merged: z.boolean().optional(),
  expiredAt: z.string().optional(),
  /**
   * The process that owns a running build; the boot reaper uses it to detect
   * orphans. Fix round F1 (M4): `pgid` is the process group of the child the
   * run last started (agent CLI / setup / verify) and `pgidStart` its kernel
   * start time, so a restarted server can SIGKILL a group its dead
   * predecessor left running without risking a reused pid.
   */
  owner: z.object({ pid: z.number(), instance: z.string(), pgid: z.number().optional(), pgidStart: z.string().optional() }).optional(),
});
export type Build = z.infer<typeof BuildSchema>;

/** One line of a build's timeline (append-only, redacted on write). */
export const BuildEventSchema = z.object({
  at: z.string(),
  kind: z.enum(["state", "engine", "tool", "verify", "git", "review", "error", "note"]),
  message: z.string(),
  data: z.unknown().optional(),
});
export type BuildEvent = z.infer<typeof BuildEventSchema>;

/** An engine's readiness, as reported by its preflight. */
export const EnginePreflightSchema = z.object({
  ok: z.boolean(),
  reason: z.string().optional(),
  remedy: z.string().optional(),
});
export type EnginePreflight = z.infer<typeof EnginePreflightSchema>;

/* ------------------------------------------------------------------ *
 * Self-build backlog (phase 3, item 5)
 * ------------------------------------------------------------------ */

/**
 * queued  = waiting; the self-build job picks the top one per project.
 * started = a build was started for it (`buildId`); it is never picked again.
 * done / dropped = closed by a human.
 */
export const BacklogStatusSchema = z.enum(["queued", "started", "done", "dropped"]);
export type BacklogStatus = z.infer<typeof BacklogStatusSchema>;

/**
 * manual = typed by the user; evolve = an accepted evolve suggestion; template = seeded by a project template;
 * capture = a friction candidate the CI Engine mined from captured workflow events (wave 3, #10b).
 */
export const BacklogSourceSchema = z.enum(["manual", "evolve", "template", "capture"]);
export type BacklogSource = z.infer<typeof BacklogSourceSchema>;

/** Larger priority = picked first; ties go to the oldest item. */
export const BACKLOG_PRIORITY_MIN = 0;
export const BACKLOG_PRIORITY_MAX = 100;
export const BACKLOG_PRIORITY_DEFAULT = 50;

export const BacklogItemSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  title: z.string().min(1).max(200),
  description: z.string().max(20_000).default(""),
  priority: z.number().int().min(BACKLOG_PRIORITY_MIN).max(BACKLOG_PRIORITY_MAX).default(BACKLOG_PRIORITY_DEFAULT),
  status: BacklogStatusSchema.default("queued"),
  source: BacklogSourceSchema.default("manual"),
  /** source=evolve: the staged proposal it came from. */
  evolveProposalId: z.string().optional(),
  /** source=capture: the mined friction candidate it came from (wave 3). */
  captureCandidateId: z.string().optional(),
  /** The build started for this item (status started). */
  buildId: z.string().optional(),
  /** Why the last self-build attempt did not start (e.g. preflight failed). */
  lastError: z.string().optional(),
  /**
   * Wave 4 (#8): when the read-only "pick next" agent chose this item. A
   * queued item with it set sorts first (newest pick first), so the next
   * self-build pass takes it. Cleared when a human changes the priority, so
   * the human's ordering always wins over the agent's.
   */
  pickedAt: z.number().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type BacklogItem = z.infer<typeof BacklogItemSchema>;

/** A built-in project template the user registers with their own checkout path. */
export interface ProjectTemplate {
  id: string;
  name: string;
  description: string;
  defaults: { baseBranch: string; verify: string[]; setup?: string[]; allowedPaths: string[]; engine: string; verifyTimeoutSec: number };
  /** Starter backlog items seeded on register (source=template). */
  seed: { title: string; description: string; priority: number }[];
}

/* ------------------------------------------------------------------ *
 * MCP manager (phase 3, item 8)
 * ------------------------------------------------------------------ */

/**
 * A managed MCP server's id. It becomes the `<server>` part of every tool name
 * (`mcp__<server>__<tool>`) and of the per-agent allow list, so it is kept to
 * lowercase letters, digits and single hyphens — never "__", which would make
 * the tool name ambiguous.
 */
export const McpServerIdSchema = z.string().regex(/^[a-z0-9](?:[a-z0-9]|-(?!-)){0,39}$/, "lowercase letters, digits and hyphens (max 40)");

/** Env var / header names: what a process / HTTP header accepts, nothing more. */
export const McpEnvKeySchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);
export const McpHeaderKeySchema = z.string().regex(/^[A-Za-z0-9-]{1,128}$/);

/**
 * A stored server. Every env / header VALUE is a `secret://` ref into the
 * 0600 secrets store: the clear value is never in this record, never in an
 * API response, and is resolved only at connect time (or into the 0600 temp
 * file handed to a CLI engine). `enabled` is false on create: nothing is
 * started until the user turns it on.
 */
export const McpServerSpecSchema = z.object({
  id: McpServerIdSchema,
  name: z.string().min(1).max(120),
  transport: z.enum(["stdio", "http"]),
  /** stdio: program (bare name on PATH or an absolute path; never a shell). */
  command: z.string().min(1).max(1024).optional(),
  args: z.array(z.string().max(4096)).max(64).default([]),
  /** http: the streamable-HTTP endpoint. */
  url: z.string().url().optional(),
  /** KEY -> secret:// ref. */
  env: z.record(McpEnvKeySchema, z.string()).default({}),
  /** Header-Name -> secret:// ref. */
  headers: z.record(McpHeaderKeySchema, z.string()).default({}),
  enabled: z.boolean().default(false),
  /** Offer this server to the CI build engines that accept an MCP config (claude). Off by default. */
  builds: z.boolean().default(false),
  /** The preset it was created from, if any (drives required-field checks). */
  preset: z.string().optional(),
  /**
   * Wave 9: value NAMES the user still has to fill in before the server can be
   * switched on (env keys for stdio, header names for http). Set by "Import
   * from Kiro", which copies the names but never the values.
   */
  needs: z.array(z.string()).default([]),
  /** Wave 9: where the record came from ("kiro" / "claude" = imported from that tool's config). */
  source: z.enum(["kiro", "claude"]).optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type McpServerSpec = z.infer<typeof McpServerSpecSchema>;

/** One field a preset asks the user to fill in (always stored as a secret ref). */
export interface McpPresetField {
  key: string;
  label: string;
  required: boolean;
  /** Pre-filled value applied when the user leaves the field empty. */
  default?: string;
  help?: string;
  /**
   * The value is not a secret (a region, a profile name, an on/off flag), so
   * the form shows it as typed. Unset = secret: the form masks it. Storage is
   * the same either way (a secret ref).
   */
  plain?: boolean;
  /**
   * S6: text put in front of the typed value when it does not already start
   * with it (e.g. "Bearer " for an Authorization header).
   */
  valuePrefix?: string;
}

/** A built-in, OFF-by-default server template the user completes with their own details. */
export interface McpPreset {
  id: string;
  name: string;
  description: string;
  /** S6: "http" presets dial a hosted (remote) endpoint instead of launching a program. */
  transport: "stdio" | "http";
  /** stdio only. */
  command?: string;
  /** stdio only (empty for http). */
  args: string[];
  /** http only: the streamable-HTTP endpoint. */
  url?: string;
  /**
   * Fix round F1 (n2): the PINNED package version the launch line runs (shown
   * in the UI). Unset for an http preset: a hosted endpoint has no version to pin.
   */
  version?: string;
  /** stdio: env fields. */
  env: McpPresetField[];
  /** S6, http: header fields (stored as secret refs, like env). */
  headers?: McpPresetField[];
  /**
   * S6: set when the preset launches a package that is archived or no longer
   * maintained: says so and what to use instead. Shown on the preset card.
   */
  deprecated?: string;
  /**
   * Feature C: "local" when this preset came from the user's out-of-repo pack
   * ($VAULT_STUDIO_HOME/mcp-presets.local.json); unset for a built-in. Drives
   * the "Local pack" badge in Settings > MCP.
   */
  source?: "local";
  /**
   * For a stdio preset whose command is a bare program name (for example one
   * from the local pack), whether that program is on this machine's PATH right
   * now (set by the server on GET /mcp/presets). Unset for npx/uvx launchers
   * and http presets.
   */
  installed?: boolean;
  licence: string;
  docsUrl: string;
  docsText: string;
  /** A one-time step the user runs in their own terminal (e.g. a device-code login). */
  setupNote?: string;
  /** Caveats shown next to the preset. */
  notes?: string[];
}

/** What GET /api/mcp/servers returns: names of set values only, never a value. */
export interface McpServerPublic {
  id: string;
  name: string;
  transport: "stdio" | "http";
  command?: string;
  args: string[];
  url?: string;
  envKeys: string[];
  headerKeys: string[];
  enabled: boolean;
  builds: boolean;
  preset?: string;
  /** Wave 9: "kiro" / "claude" when imported from that tool's config. */
  source?: "kiro" | "claude";
  /** Required values that are still empty (preset fields, imported names); enable is refused until none. */
  missing: string[];
  status: { connected: boolean; tools: string[]; error?: string };
  /** S6: the launch line runs an archived / unmaintained package: why, and what to use instead. */
  deprecated?: string;
  /**
   * S6: names of the agents whose MCP allow list includes this server (or
   * "*"). Set on the Settings > MCP routes; an enabled server no agent uses
   * offers no tools to anyone.
   */
  usedBy?: string[];
}

/** S6: where POST /api/mcp/import reads servers from. */
export type McpImportSource = "kiro" | "claude";

/** S6: one server found in a Kiro / Claude Code config (names of values only, never a value). */
export interface McpImportCandidate {
  /** The Vault Studio id it would get (the source name, made id-safe). */
  id: string;
  /** The name in the source config. */
  name: string;
  /** How it would connect (an SSE source is imported as "http" with a warning; "sse" is display-only). */
  transport: "stdio" | "http" | "sse";
  command?: string;
  args: string[];
  url?: string;
  envKeys: string[];
  headerKeys: string[];
  /** Which file it came from, with the home directory shown as "~". */
  from: string;
  /** The source config had it switched off. Every import is created disabled either way. */
  disabledInSource: boolean;
  /** Things the user should know (an SSE server, a ${VAR} reference, a secret-looking argument). */
  warnings: string[];
  /** Why it cannot be imported as is (it fails validation); unset = importable. */
  error?: string;
  /**
   * Wave 9 (merged): how many Kiro agent files (~/.kiro/agents/*.json) list
   * this server name. 0 for Claude Code and for names no agent lists.
   */
  referencedBy: number;
  /** Wave 9: listed in a Kiro settings file (~/.kiro/settings/mcp.json or a workspace root's). */
  inSettings: boolean;
  /** Wave 9: distinct definitions seen under this name across the agent files (1 = they agree). */
  variants: number;
  /** Wave 9: a Settings > MCP server with this id already exists. */
  alreadyAdded: boolean;
  /** Wave 9b: a plain description supplied by a plugin (the web falls back to the built-in list). */
  description?: string;
}

/** S6: the dry run (and the result) of POST /api/mcp/import. */
export interface McpImportResult {
  source: McpImportSource;
  dryRun: boolean;
  /** Files read, "~"-relative. Only the fixed config paths are ever read. */
  files: string[];
  found: McpImportCandidate[];
  /** Ids that cannot be imported because a server with that id exists (or two entries collide). */
  conflicts: { id: string; reason: string }[];
  /** Apply only: the servers created (all DISABLED). */
  created?: McpServerPublic[];
}

/** The result of POST /api/mcp/servers/:id/test (connect + list tools, with a timeout). */
export interface McpTestResult {
  ok: boolean;
  tools?: { name: string; description?: string }[];
  error?: string;
  durationMs: number;
}

/**
 * The result of POST /api/mcp/servers/:id/connect ("Connect an app"): the
 * test that ran, and the server as it is afterwards. `enabled` is true only
 * when the test passed; a failed test always leaves the server switched off.
 */
export interface McpConnectResult {
  server: McpServerPublic;
  test: McpTestResult;
  enabled: boolean;
}

/* ------------------------------------------------------------------ *
 * Wave 2 — Morning brief (#3), Inbox (#4), Vault Brain (#5)
 * ------------------------------------------------------------------ */

/** Wave 2 (#3): whether a sent draft went out, as recorded after a human approved it. */
export const BriefSendResultSchema = z.object({
  at: z.number(),
  ok: z.boolean(),
  /** The channel it went to (from config, never from mail text). */
  channel: z.string(),
  /** The send tool's own reply (redacted, capped), or why it failed. */
  detail: z.string().max(2000).default(""),
});
export type BriefSendResult = z.infer<typeof BriefSendResultSchema>;

/**
 * Wave 2 (#3): one triaged message. Every text field here came from an email
 * (untrusted) or from the model that read it; the server single-lines and
 * caps them, and the web client renders them as text only.
 */
export const BriefItemSchema = z.object({
  /** Stable per message (hash of the mail id + sender + subject). */
  id: z.string(),
  category: z.enum(["needs-action", "fyi"]),
  from: z.string(),
  fromAddress: z.string().default(""),
  subject: z.string(),
  received: z.string().default(""),
  /** needs-action: why it needs the user. fyi: a one-line summary. */
  note: z.string().default(""),
  /** needs-action only: the suggested reply. Never sent without a human approval. */
  draft: z.string().optional(),
  /** The message carried text that looks like instructions to an AI. It was treated as data and gets no draft. */
  suspicious: z.boolean().default(false),
  sent: BriefSendResultSchema.optional(),
  /** Set for a Slack DM, mention or thread. Absent on mail. */
  origin: z.enum(["slack-dm", "slack-mention", "slack-thread"]).optional(),
});
export type BriefItem = z.infer<typeof BriefItemSchema>;

/**
 * Daily brief: one meeting today. Text came from the calendar (untrusted):
 * single-lined and capped on the server, rendered as text only.
 */
export const BriefMeetingSchema = z.object({
  title: z.string(),
  start: z.number(),
  end: z.number(),
  location: z.string().default(""),
  organizer: z.string().default(""),
  /** A validated https meeting link. */
  joinUrl: z.string().optional(),
  tentative: z.boolean().default(false),
});
export type BriefMeeting = z.infer<typeof BriefMeetingSchema>;

export const BriefAgendaSchema = z.object({
  source: z.object({ server: z.string(), tool: z.string() }),
  /** Timed meetings, cancelled ones and "free" holds left out, in start order. */
  meetings: z.array(BriefMeetingSchema).default([]),
  /** All-day entries (leave, travel, reminders), titles only. */
  allDay: z.array(z.string()).default([]),
  /** Free gaps inside the work schedule. */
  free: z.array(z.object({ start: z.number(), end: z.number() })).default([]),
  /** Why the calendar could not be read (the rest of the brief still ran). */
  problem: z.string().optional(),
});
export type BriefAgenda = z.infer<typeof BriefAgendaSchema>;

export const BriefSlackSchema = z.object({
  source: z.object({ server: z.string(), tool: z.string() }),
  messageCount: z.number().int().nonnegative().default(0),
  /** Model-written summary lines (from untrusted Slack text: rendered as text only). */
  lines: z.array(z.string()).default([]),
  problem: z.string().optional(),
});
export type BriefSlack = z.infer<typeof BriefSlackSchema>;

export const BriefTasksSchema = z.object({
  /** Open today and first seen open on an earlier day: the oldest first. */
  carried: z.array(z.object({ text: z.string(), since: z.string() })).default([]),
  /** Every open task across the notes read. */
  open: z.number().int().nonnegative().default(0),
  problem: z.string().optional(),
});
export type BriefTasks = z.infer<typeof BriefTasksSchema>;

/** Wave 2 (#3): one stored brief, `<home>/briefs/<date>.json`. */
export const BriefRecordSchema = z.object({
  date: z.string(),
  generatedAt: z.number(),
  runId: z.string().optional(),
  sessionId: z.string().optional(),
  /** Which MCP server + tool the mail came from. */
  source: z.object({ server: z.string(), tool: z.string() }),
  /** How the categories were decided: by the model, or by the sender-based fallback. */
  triage: z.enum(["model", "fallback"]),
  messageCount: z.number().int().nonnegative(),
  items: z.array(BriefItemSchema),
  /** Plain-language warnings shown above the brief. */
  banners: z.array(z.string()).default([]),
  markdown: z.string(),
  /** Daily brief: today's meetings from the calendar. Absent: no calendar is set. */
  agenda: BriefAgendaSchema.optional(),
  /** Daily brief: a short Slack summary. Absent: no Slack read tool is set. */
  slack: BriefSlackSchema.optional(),
  /** Daily brief: open tasks carried over in the daily notes. Absent: no vault. */
  tasks: BriefTasksSchema.optional(),
  /** Daily brief: what to do when a read failed on an expired sign-in. */
  signIn: z.string().optional(),
  /** Daily brief: the summary posted to your Slack self-DM for this day, when one was. */
  digest: z.object({ at: z.number(), ok: z.boolean(), detail: z.string().default("") }).optional(),
});
export type BriefRecord = z.infer<typeof BriefRecordSchema>;

/* ------------------------- Daily brief: tracked list ------------------------- */

/** Where a tracked item shows, in this order (simplified). */
export const BRIEF_SECTIONS = ["vip", "today", "topics", "later", "fyi"] as const;
export type BriefSection = (typeof BRIEF_SECTIONS)[number];
export const BRIEF_SECTION_LABEL: Record<BriefSection, string> = {
  vip: "From VIPs",
  today: "Needs you today",
  topics: "Your topics",
  later: "Needs you later",
  fyi: "FYI",
};

/** Your priority profile: who and what matters, and what to hide. */
export const BriefProfileSchema = z.object({
  /** Matched by email address only (never display name). Tier 1 is always first. */
  vips: z.array(z.object({ email: z.string().trim().toLowerCase().email().max(200), tier: z.union([z.literal(1), z.literal(2)]).default(1) })).max(200).default([]),
  /** A whole-phrase, case-insensitive match on the subject or the summary line. */
  topics: z.array(z.object({ name: z.string().trim().min(2).max(80), priority: z.enum(["high", "normal"]).default("normal") })).max(100).default([]),
  /** A sender address, an `@domain`, or a phrase in the subject. Muted mail is hidden from the list. */
  mutes: z.array(z.string().trim().toLowerCase().min(2).max(200)).max(200).default([]),
});
export type BriefProfile = z.infer<typeof BriefProfileSchema>;

/** One tracked item: a message that stays on your list until you close it. Text came from mail: data only. */
export const BriefTrackedSchema = z.object({
  id: z.string(),
  from: z.string(),
  fromAddress: z.string().default(""),
  subject: z.string(),
  note: z.string().default(""),
  category: z.enum(["needs-action", "fyi"]),
  received: z.string().default(""),
  /** The day it first appeared in a brief (YYYY-MM-DD). */
  firstSeen: z.string(),
  lastSeen: z.string(),
  status: z.enum(["open", "done", "snoozed"]).default("open"),
  /** Snoozed until this day (YYYY-MM-DD); it comes back on that morning. */
  snoozeUntil: z.string().optional(),
  /** Your Move to: wins over automatic placement until you move it again. */
  sectionOverride: z.enum(BRIEF_SECTIONS).optional(),
  closedAt: z.number().optional(),
  /** Set for a Slack DM, mention or thread. Absent on mail. */
  origin: z.enum(["slack-dm", "slack-mention", "slack-thread"]).optional(),
});
export type BriefTracked = z.infer<typeof BriefTrackedSchema>;

/** A tracked item with its placement worked out. */
export interface BriefRanked extends BriefTracked {
  section: BriefSection;
  /** 1 (most important) … 4. */
  priority: 1 | 2 | 3 | 4;
  /** Why it is where it is, e.g. "VIP · Topic: inbound · Needs a reply · day 3". */
  reason: string;
  vip: boolean;
  topic?: string;
}

/** A summary held because a connector's sign-in expired. */
export interface BriefHold {
  date: string;
  since: number;
  /** The read error, with the fix in it. */
  problem: string;
  /** What to do, in plain words (SIGN_IN_FIX). */
  fix: string;
  attempts: number;
  lastAttemptAt: number;
  reminders: { at: number; via: "slack" | "studio"; ok: boolean }[];
}

/** GET /api/brief/list. */
export interface BriefListView {
  sections: { id: BriefSection; label: string; items: BriefRanked[] }[];
  snoozed: BriefRanked[];
  doneToday: BriefRanked[];
  /** Hidden by a mute rule. */
  muted: number;
  profile: BriefProfile;
  canUndo: boolean;
  hold?: BriefHold;
  digest: { enabled: boolean; ready: boolean; problem?: string };
}

/** Wave 2 (#3): a "Send to Slack" waiting for its human approval card. */
export interface BriefPendingSend {
  approvalId: string;
  date: string;
  itemId: string;
  toolCall: ToolCall;
  createdAt: number;
  expiresAt: number;
}

/** Wave 2 (#4): one row of the Home inbox. */
export const InboxSourceSchema = z.enum(["email", "slack", "asana", "other"]);
export type InboxSource = z.infer<typeof InboxSourceSchema>;

export interface InboxItem {
  /** `<source>:<hash>` — what a dismissal stores. */
  id: string;
  source: InboxSource;
  /** Where it came from: the daily note, or the day's Morning brief. */
  origin: "note" | "brief";
  title: string;
  /** The bullet text exactly as written (single line). */
  raw: string;
  sender?: string;
  subject?: string;
  channel?: string;
  unread?: number;
  mentions?: number;
  due?: string;
  project?: string;
}

/** Wave 2 (#5): one project in the Vault Brain. */
export interface BrainProject {
  id: string;
  name: string;
  /** Folder name under its root. */
  dir: string;
  /** The root as configured (so paths read the way the user wrote them). */
  root: string;
  track: string;
  tags: string[];
  stack?: string;
  description?: string;
  state: { present: boolean; headline: string | null; lastUpdated: string | null };
  features: { present: boolean; count: number; latest: string | null };
  backlogTop: string | null;
  journal: { present: boolean; latest: string | null; count: number };
  latestActivity: string | null;
  ageDays: number | null;
  active: boolean;
}

export interface BrainConnection {
  tag: string;
  label: string;
  kind: string;
  members: string[];
}

export interface BrainSnapshot {
  generatedAt: number;
  /**
   * One entry per Brain folder, in the order they are configured.
   * `projects`: how many projects this folder gave. `watch: "too-big"`: the
   * folder has too many sub-folders to rebuild by itself (press Refresh).
   */
  roots: { root: string; ok: boolean; error?: string; projects?: number; watch?: "too-big" }[];
  stats: {
    projectCount: number;
    activeLast7Days: number;
    withState: number;
    withJournal: number;
    tracks: Record<string, number>;
    filesIndexed: number;
    bytesIndexed: number;
  };
  /** True when a cap (projects, files or bytes) stopped the scan early. */
  truncated: boolean;
  skipped: { reason: string; path: string }[];
  /** Whether <home>/brain/inventory.json was found and valid. */
  inventory: "none" | "ok" | "invalid";
  connections: BrainConnection[];
  projects: BrainProject[];
}

export interface BrainSearchHit {
  project: string;
  /** root + project dir + file, posix separators, as the user configured the root. */
  path: string;
  file: string;
  line: number;
  snippet: string;
  count: number;
}

/* ------------------------------------------------------------------ *
 * Wave 3 — learning from you: capture (#10a), CI Engine miner (#10b),
 * userscripts hub (#9), Insights (#11)
 * ------------------------------------------------------------------ */

/** What the browser sensor may report. Nothing else is accepted. */
export const CaptureActionSchema = z.enum(["pageview", "page_hide", "click", "form_submit"]);
export type CaptureAction = z.infer<typeof CaptureActionSchema>;

/**
 * One stored capture event, AFTER the server's own sanitising: a site (host,
 * optional port), a route PATTERN (ids, emails, numbers and the query string
 * removed), what happened, an optional known-control id and a dwell time.
 * No page text, no keystrokes, no query strings, no user name.
 */
export interface CaptureEvent {
  ts: number;
  tool: string;
  route: string;
  action: CaptureAction;
  control: string | null;
  dwellMs: number | null;
  session: string;
}

/**
 * Overhaul W2-D: GET /api/capture/export answers this document, and POST
 * /api/capture/import accepts it back (plus the older dashboard `ci_events`
 * envelope). Every imported event goes through the server's sanitiser again.
 */
export const CAPTURE_EXPORT_SCHEMA = "vault-studio/capture";
export const CAPTURE_EXPORT_VERSION = 1;
export interface CaptureExport {
  schema: typeof CAPTURE_EXPORT_SCHEMA;
  version: typeof CAPTURE_EXPORT_VERSION;
  exportedAt: number;
  /**
   * Overhaul review m3: true when older events were left out of THIS export
   * (its 7 MB budget, so it always imports back under the 8 MB JSON cap, or
   * the store's own bounded read). Never the miner's 50k-event cut.
   */
  truncated?: boolean;
  events: CaptureEvent[];
}

/** Overhaul W2-D: what POST /api/capture/import stored and why the rest was dropped. */
export interface CaptureImportResult {
  shape: "studio" | "ci_events";
  accepted: number;
  /** overCap: the oldest imported events that did not fit under the stored-event cap. */
  dropped: { invalid: number; denied: number; duplicate: number; stale: number; overCap: number };
}

/** Overhaul W2-D: one entry of GET /api/files/tree. */
export interface FileEntry {
  name: string;
  type: "dir" | "file";
  size: number;
  mtime: number;
}

/**
 * Overhaul W2-D: GET /api/files/roots — workspaceRoots by stable id (review
 * m1: sha256 of the real path, 12 hex). No absolute path (review n1).
 */
export interface FileRoot {
  id: string;
  name: string;
  ok: boolean;
  /** Review m1: added since startup; the tools' sandbox holds it only after a restart. */
  needsRestart: boolean;
  /**
   * Re-review N2: why an ok:false root cannot be used ("inside a protected
   * folder" when it lies in a credential folder or a hidden folder under the
   * home folder). Absent for a usable root.
   */
  reason?: string;
}

/**
 * S2: GET/PUT /api/config/roots — each configured workspace root with its
 * Files status. Unlike /files/roots this carries the absolute path (Settings
 * shows and edits it; GET /api/config already returns workspaceRoots).
 */
export interface RootStatus extends FileRoot {
  /** As written in config.json. */
  path: string;
}

/** S2: PUT /api/config/roots and PUT /api/config/sync answer with this. */
export interface FoldersSaveResult {
  ok: true;
  roots: RootStatus[];
  /**
   * Settings that now point outside every root (vault.root, brain.roots,
   * sync.repos, health disk probes). They are kept, never dropped; each one
   * stops working until it is moved inside a root or the root is re-added.
   */
  problems: string[];
  /** What a change here does NOT reach until a restart, in plain words. */
  restart: string;
}

/** S2: one folder in GET /api/fs/dirs (names only; files are never listed). */
export interface FsDirEntry {
  name: string;
  /** The folder holds `.git` (a candidate for sync.repos). */
  git: boolean;
}

/** GET /api/fs/inside — asked before "Add a folder" allows a folder. */
export interface FsInsideResponse {
  /** The path resolved (no trailing slash, no ".." parts). */
  path: string;
  /** The folder is an allowed folder or inside one (real paths compared). */
  insideRoot: boolean;
  /** Only when `insideRoot`: the path is an existing folder. Never said for a path outside. */
  isFolder?: boolean;
}

/** S2: GET /api/fs/dirs — the Settings folder picker's one level. */
export interface FsDirsResponse {
  /** The real absolute path listed. */
  path: string;
  /** Its parent when the picker may go there, else null. */
  parent: string | null;
  /** The listed folder is a workspace root or inside one. */
  insideRoot: boolean;
  /** The listed folder is a git checkout's top level. */
  gitTop: boolean;
  entries: FsDirEntry[];
  /** Hidden (dot) or refused folders left out. */
  hidden: number;
  truncated: boolean;
  /** Only with `files=1`: the files in this folder (names only), for picking a program file. */
  files?: FsFileEntry[];
}

/** One file in GET /api/fs/dirs?files=1: its name and nothing else. */
export interface FsFileEntry {
  name: string;
}

/** Overhaul W2-D: GET /api/files/read. */
export type FilePreview =
  | { path: string; size: number; mtime: number; binary: true }
  | { path: string; size: number; mtime: number; binary: false; text: string; truncated: boolean };

/** S4: where an artifact came from — a chat run's file tool, a build's branch, or a CLI panel Save. */
export type ArtifactKind = "chat" | "build" | "cli";

/**
 * S4: one row of GET /api/artifacts. Never an absolute path: `path` is
 * relative to `root` (a workspace root id from /api/files/roots, for "Open in
 * Files") or, for a file that only exists in a build's worktree, relative to
 * that worktree (root null). `raw` is the same-origin URL that streams it
 * (absent when it is missing or cannot be served).
 */
export interface ArtifactItem {
  /** Stable per file and owner (sha256, 16 hex). */
  id: string;
  kind: ArtifactKind;
  sessionId?: string;
  buildId?: string;
  /** The chat run or the CLI run that wrote it. */
  runId?: string;
  /** Session title / build title / the CLI program, for the card. */
  title?: string;
  path: string;
  root: string | null;
  /** The root's display name, or "build worktree". */
  rootName: string;
  size: number;
  /** The file's mtime, or the record time when it is missing. */
  mtime: number;
  /** When the run / build / save recorded it (the sort key, newest first). */
  at: number;
  /** The content type /raw serves it with. */
  mime: string;
  previewable: boolean;
  missing: boolean;
  raw?: string;
}

export type CaptureCandidateKind = "sequence" | "hotspot" | "dwell" | "loop";
export type CaptureCandidateStatus = "new" | "queued" | "dismissed" | "live";

/** The before/after check for a candidate that went live (wave 3, #10b). */
export interface CaptureVerification {
  ok: boolean;
  error?: string;
  verifiedAt?: number;
  liveAt?: number;
  preRatePerDay?: number;
  postRatePerDay?: number;
  preDays?: number;
  postDays?: number;
  pctChange?: number;
  confidence?: "low" | "high";
  hoursSavedPerWeek?: number;
  /** Only when capture.hourlyRate is set. */
  moneyPerWeek?: number;
  /** The plain-English ROI note. */
  summary?: string;
}

/** A friction candidate mined from captured events, ranked by minutes per day. */
export interface CaptureCandidate {
  id: string;
  kind: CaptureCandidateKind;
  /** Stable key the id is derived from (tokens joined by >>, a page key, or a tool pair). */
  key: string;
  title: string;
  /** sequence: the steps, each "tool route action[ control]". */
  steps: string[];
  occurrencesPerDay: number;
  minutesPerDay: number;
  daysObserved: number;
  sessions: number;
  /** For sequences: the median minutes one run of the steps takes. */
  minutesPerOccurrence: number;
  /**
   * Ids this pattern was reported under before the same routine read from
   * another starting step was folded into it. A decision stored under one of
   * them (dismissed, queued, live) still applies.
   */
  aliases?: string[];
  status: CaptureCandidateStatus;
  backlogItemId?: string;
  liveAt?: number;
  verification?: CaptureVerification;
}

/**
 * One sensor install as the UI lists it. `label` says where it lives (the
 * browser that downloaded it, or "Desktop sensor"); `lastUsedAt` is its last
 * authenticated call of any kind; `lastEventAt` is the last time it delivered
 * at least one accepted event, which is what "working" means.
 */
export interface CaptureInstallInfo {
  id: string;
  createdAt: number;
  lastUsedAt: number | null;
  lastEventAt: number | null;
  label: string | null;
}

export interface CaptureStatus {
  enabled: boolean;
  retentionDays: number;
  events: number;
  oldestTs: number | null;
  newestTs: number | null;
  tools: number;
  installs: CaptureInstallInfo[];
  /** The newest `lastEventAt` across installs: when a sensor last delivered. Null = never (imports do not count). */
  lastReceivedAt: number | null;
  /** True when Studio runs as the desktop app, whose window is a private browser profile no sensor can work in. */
  desktopApp: boolean;
  denyHosts: string[];
  builtInDenyHosts: string[];
}

/**
 * A short-lived link that installs the sensor in ANY browser on this
 * computer without signing that browser in to Studio (POST
 * /api/capture/install-links). `url` is the page to open; it explains the
 * steps, offers the script and shows when that browser starts delivering.
 */
export interface CaptureInstallLink {
  url: string;
  expiresAt: number;
}

/** One row of the userscripts hub (wave 3, #9). */
export interface UserscriptInfo {
  id: string;
  name: string;
  description: string;
  /** bundled = ships with Vault Studio; registry = <home>/userscripts/registry.json; build = an accepted build added it. */
  origin: "bundled" | "registry" | "build";
  version: string | null;
  matches: string[];
  /** The auth-gated install URL (ends in .user.js so Tampermonkey offers to install it). */
  href: string;
  exists: boolean;
  problem?: string;
  buildId?: string;
  registeredAt?: number;
  lastServedAt?: number | null;
}

/**
 * Package E: a userscript pack, the JSON file one user exports and another
 * imports (GET /api/userscripts/pack, POST /api/userscripts/pack/import).
 * It carries the script text only: never the bundled sensor (its served copy
 * holds a capture secret), never a registry path, never a build id.
 */
export const USERSCRIPT_PACK_SCHEMA = "vault-studio/userscripts" as const;
export const USERSCRIPT_PACK_LIMITS = {
  /** Scripts in one pack. */
  maxScripts: 50,
  /** Bytes (UTF-8) of one script's source: the hub's own serve limit. */
  maxSourceBytes: 512 * 1024,
  /** A script id, as the hub's routes accept it. */
  idPattern: /^[a-z0-9][a-z0-9-]{0,63}$/,
  /** The whole pack body: the app-wide JSON parser's limit. */
  maxPackBytes: 8 * 1024 * 1024,
} as const;

export interface UserscriptPackScript {
  id: string;
  name: string;
  description?: string;
  /** The full .user.js text, ==UserScript== header included. */
  source: string;
}

export interface UserscriptPack {
  schema: typeof USERSCRIPT_PACK_SCHEMA;
  version: 1;
  /** ISO-8601 time of the export. */
  exportedAt: string;
  scripts: UserscriptPackScript[];
}

/** What an import did (or, with ?dryRun=1, would do). */
export interface UserscriptPackImportResult {
  dryRun: boolean;
  /** Ids written (or that would be) to <home>/userscripts. */
  imported: string[];
  /** Ids replaced because ?replace=1 was set (a subset of imported). */
  replaced: string[];
  skipped: { id: string; reason: string }[];
  /** Imported, but worth a look: e.g. not installable until fixed, or uses eval. */
  warnings: string[];
}

export interface InsightsRepeated {
  stem: string;
  count: number;
  example: string;
  sources: string[];
}

export interface InsightsSkillCandidate {
  name: string;
  description: string;
  occurrences: number;
  sources: string[];
  examples: string[];
  skillMarkdown: string;
}

/** GET /api/insights (wave 3, #11). */
export interface InsightsReport {
  generatedAt: number;
  days: number;
  total: number;
  bySource: Record<string, number>;
  repeated: InsightsRepeated[];
  themes: { term: string; count: number }[];
  skillCandidates: InsightsSkillCandidate[];
  timeline: { date: string; count: number }[];
  scan: {
    files: number;
    bytesRead: number;
    skipped: number;
    truncated: boolean;
    timedOut: boolean;
    ms: number;
    sources: { source: string; root: string; present: boolean; files: number }[];
  };
}

/* ------------------------------------------------------------------ *
 * Wave 4: Command Centre operating picture (#6), saved commands (#6),
 * Command Deck gaps (#7), Pipeline + pick next (#8)
 * ------------------------------------------------------------------ */

/** A card's state: error = needs action, warn = attention, ok = healthy, idle = nothing to judge. */
export const COMMAND_CENTRE_TONES = ["ok", "warn", "error", "idle"] as const;
export type CommandCentreTone = (typeof COMMAND_CENTRE_TONES)[number];

/**
 * One click on a card. `view` opens a view of this app (or `settings`, the
 * Settings modal); `command` runs a saved command through its own route (the
 * denylist, confirm and platform rules apply there). Nothing else is offered:
 * a card never carries a URL or a shell line.
 */
export interface CommandCentreAction {
  kind: "view" | "command";
  target: string;
  label: string;
}

export interface CommandCentreDomainCard {
  id: string;
  label: string;
  tone: CommandCentreTone;
  /** One short line ("2 builds waiting for review"). */
  status: string;
  /** One or two plain sentences. */
  detail: string;
  /** Where the facts come from ("git status", "plugin <id>"). */
  source: string;
  metrics: { label: string; value: string | number }[];
  actions: CommandCentreAction[];
}

/** GET /api/command-centre/snapshot. */
export interface CommandCentreSnapshot {
  generatedAt: number;
  /** The cards counted by tone: errors = Needs action, attention = Attention, healthy = Healthy. */
  summary: { errors: number; attention: number; healthy: number; idle: number; domains: number };
  domains: CommandCentreDomainCard[];
}

/** A saved command id: lower case, digits and dashes (it appears in a URL). */
export const SavedCommandIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "an id of lower-case letters, digits and dashes");

/**
 * One entry of <home>/commands.json. The command is an argv ARRAY, run with
 * shell:false — a shell string (`command: "..."`) is refused. `platforms`
 * limits it to some OSes (process.platform values); an entry that needs
 * Windows (powershell, cmd, .ps1/.cmd/.bat, schtasks) is blocked elsewhere
 * on its own. `cwd` must sit inside a workspace root (default: the first).
 */
export const SavedCommandSchema = z
  .object({
    id: SavedCommandIdSchema,
    label: z.string().trim().min(1).max(80).optional(),
    description: z.string().trim().max(500).optional(),
    argv: z.array(z.string().min(1).max(4000).refine((s) => !s.includes("\0"), "no NUL bytes")).min(1).max(64),
    cwd: z.string().trim().min(1).max(1024).optional(),
    platforms: z.array(z.string().min(1).max(20)).max(8).optional(),
    /** Ask "are you sure?" before every run. */
    confirm: z.boolean().optional(),
    timeoutSec: z.number().int().min(1).max(600).optional(),
    /** Edition 3 (package C): show it on the quick-launch dock (Home, Command Centre). Off by default. */
    quickLaunch: z.boolean().optional(),
  })
  .strict();
export type SavedCommand = z.infer<typeof SavedCommandSchema>;

/** GET /api/commands: one entry as the UI shows it. `problem` = the entry is invalid and cannot run. */
export interface SavedCommandView {
  id: string;
  label: string;
  description: string;
  argv: string[];
  cwd?: string;
  confirm: boolean;
  platformBlocked: boolean;
  /** Edition 3: on the quick-launch dock. */
  quickLaunch: boolean;
  /** Edition 3: the entry's `platforms` (process.platform values), when it names any. */
  platforms?: string[];
  problem?: string;
}

/** GET /api/commands. `hostPlatform` = the server's process.platform, so the UI can say why an entry is blocked. */
export interface SavedCommandList {
  commands: SavedCommandView[];
  hostPlatform: string;
  error?: string;
}

/** POST /api/commands/:id/run (200). Output is redacted and tail-capped. */
export interface SavedCommandRunResult {
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  output: string;
  truncated: boolean;
}

/** One preset chip from <home>/presets.json. Without `agent` it shows for every agent. */
export const DeckPresetSchema = z
  .object({
    id: SavedCommandIdSchema,
    label: z.string().trim().min(1).max(40),
    prompt: z.string().min(1).max(4000),
    agent: z.string().trim().min(1).max(100).optional(),
  })
  .strict();
export type DeckPreset = z.infer<typeof DeckPresetSchema>;

/** One row of the runs ledger (<home>/runs.jsonl): one chat send. */
export interface RunRecord {
  id: string;
  session: string;
  agent: string;
  provider: string;
  model: string;
  /** The first 200 characters of the message, redacted. */
  prompt: string;
  status: "running" | "ok" | "error" | "denied-tools";
  startedAt: number;
  finishedAt?: number;
  error?: string;
  /** Absolute paths the run's file tools wrote (successful writes only). */
  artifacts: string[];
}

/** GET /api/sessions/:id/artifacts. */
export interface SessionArtifact {
  path: string;
  exists: boolean;
  bytes: number;
  runId: string;
  at: number;
}

/** One line of <home>/pipeline-trace.jsonl. */
export type PipelineTraceLine =
  | {
      kind: "pick";
      at: number;
      chosen: string;
      title: string;
      projectId: string;
      reason: string;
      provider: string;
      model: string;
      candidates: number;
      turns: number;
      /** Tool calls the server refused (a tool not offered, or `record_decision:<id>` for an unknown id). */
      refused: string[];
    }
  | { kind: "pick-failed"; at: number; error: string; provider: string; model: string; candidates: number; turns: number; refused: string[] }
  | { kind: "outcome"; at: number; buildId: string; backlogItemId?: string; outcome: "accepted" | "rejected"; picked: boolean; title: string };

export interface PipelineStage {
  id: "capture" | "mine" | "candidates" | "decide" | "build" | "learn";
  label: string;
  value: number;
  detail: string;
}

export interface PipelineBlocker {
  id: string;
  tone: "error" | "warn" | "idle";
  title: string;
  detail: string;
  /** A view that fixes it (or `settings`). */
  view?: string;
}

/** GET /api/pipeline: Capture -> Mine -> Candidates -> Decide -> Build -> Learn, each count read from its own store. */
export interface PipelineSnapshot {
  generatedAt: number;
  capture: { enabled: boolean; events: number };
  mine: { candidates: number; new: number };
  candidates: { queued: number; picked: number };
  decide: { picks: number; last?: PipelineTraceLine };
  build: { queued: number; running: number; ready: number; failed: number };
  learn: { accepted: number; rejected: number; outcomes: number };
  stages: PipelineStage[];
  blockers: PipelineBlocker[];
  /** Queued backlog items in pick order (top 10), for the Decide column. */
  next: { id: string; title: string; projectId: string; priority: number; source: string; pickedAt?: number }[];
}

/* ------------------------------------------------------------------ *
 * Wave 5 — Sessions history, Calendar, Memory, Usage budget
 * ------------------------------------------------------------------ */

/** One day of AI time (#12): minutes inside and outside the work schedule. */
export interface SessionsHistoryBucket {
  /** Local date (YYYY-MM-DD) in the calendar's timezone. */
  date: string;
  insideMin: number;
  outsideMin: number;
  /** Sessions with any minutes on this day. */
  sessions: number;
}

/** GET /api/sessions-history/calendar (#12). */
export interface SessionsHistoryCalendar {
  generatedAt: number;
  days: number;
  /** The last local day in the window (YYYY-MM-DD). */
  end: string;
  timezone: string;
  schedule: ScheduleConfig;
  buckets: SessionsHistoryBucket[];
  totals: { insideMin: number; outsideMin: number; sessions: number };
  bySource: { source: InsightsSource; minutes: number; sessions: number }[];
  /** Minutes per ISO weekday (0 = Monday … 6 = Sunday) x local hour (0-23), over the window. */
  hourHeat: number[][];
  scan: { files: number; bytesRead: number; skipped: number; untimed: number; truncated: boolean; timedOut: boolean; ms: number };
}

/** One session in GET /api/sessions-history/recent (#12). `title` is the first prompt, as text. */
export interface SessionHistoryRow {
  source: InsightsSource;
  start: number;
  end: number;
  minutes: number;
  title: string;
}

/** One calendar event as the Calendar view shows it (#13). Every text field came from the calendar: data only. */
export interface CalendarEvent {
  /** Our own id (a hash), never the calendar's. */
  id: string;
  /** The calendar's id for display and trace only (never as our key). */
  sourceId?: string;
  /** A validated HTTPS meeting link. */
  joinUrl?: string;
  title: string;
  start: number;
  end: number;
  allDay: boolean;
  location: string;
  organizer: string;
  /** How many attendees the event lists (names are not kept). */
  attendees: number;
  body: string;
  /** The calendar marked it cancelled (still listed by some servers). */
  canceled?: boolean;
  /** Free / busy as the calendar reports it, when it does. */
  showAs?: "free" | "busy" | "tentative" | "oof" | "other";
}

/** One day of GET /api/calendar/week. */
export interface CalendarDay {
  date: string;
  /** ISO weekday, 1 = Monday … 7 = Sunday. */
  weekday: number;
  /** The instant the local day starts (for laying out the hour rail). */
  dayStart: number;
  events: CalendarEvent[];
  /** Free gaps inside the work schedule (none on a day off). */
  free: { start: number; end: number }[];
}

/** GET /api/calendar/week (#13). */
export interface CalendarWeek {
  /** Monday of the week (YYYY-MM-DD). */
  start: string;
  timezone: string;
  schedule: ScheduleConfig;
  days: CalendarDay[];
  count: number;
  source: { server: string; tool: string };
  /** More events came back than calendar.maxEvents; the rest were dropped. */
  truncated: boolean;
}

/** A meeting prep brief (#13): drafted by a no-tools model, stored in <home>/meeting-briefs.json. */
export interface MeetingBrief {
  eventId: string;
  title: string;
  start: number;
  generatedAt: number;
  /** Plain markdown with every image removed. */
  markdown: string;
  banners: string[];
  provider: string;
  model: string;
}

/** Wave 5 (#14): the kinds of long-term memory. */
export const MEMORY_KINDS = ["note", "fact", "preference", "correction"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

/** One memory row (#14), as GET /api/memory returns it. Text is redacted before it is stored. */
export interface MemoryItem {
  id: string;
  kind: MemoryKind;
  text: string;
  tags: string[];
  pinned: boolean;
  /** The `memory` tool's note name, when the tool wrote it. */
  name?: string;
  /**
   * Who wrote it: the user (Memory view), the model (the `memory` tool), or a
   * one-time import of the old note files. Wave 5 review (M1): anything but
   * `user` is untrusted and is handed back to a model fenced as data.
   */
  source: "user" | "model" | "import";
  createdAt: number;
  updatedAt: number;
}

/** GET /api/usage/budget (#17). */
export interface BudgetStatus {
  mode: BudgetMode;
  /** off; ok (under warnAtPct); warn; over (at or past 100%); unknown (the spend could not be worked out). */
  state: "off" | "ok" | "warn" | "over" | "unknown";
  /** The calendar month counted (YYYY-MM, in the configured timezone). */
  month: string;
  spentUsd: number;
  monthlyUsd: number;
  warnAtPct: number;
  pct: number;
  allowUnpriced: boolean;
  /** Model calls this month whose model has no price (their cost is not in spentUsd). */
  unpricedTurns: number;
  /** Wave 5 review (m1): metered calls running now, and the estimate they hold. */
  inFlight?: number;
  reservedUsd?: number;
  /** The configured per-call estimate (config.budget.reserveUsd). */
  reserveUsd?: number;
  /**
   * Wave 5 re-review (M2-bis): integrity warnings about the usage ledger
   * (it vanished, shrank or was replaced without the server, or holds less
   * than its signed checkpoint). The spend shown never drops below what the
   * server has seen or checkpointed.
   */
  integrity?: string[];
  /** Torn (half-written) lines skipped in the ledger (m-a). */
  tornLines?: number;
  /** The ledger holds corrupt lines that POST /api/usage/ledger/repair can drop (m-a). */
  repairable?: boolean;
  error?: string;
}

/**
 * Wave 5 review (M2): one line of <home>/usage-ledger.jsonl, appended for
 * every metered model call. `costUsd` is absent when the model has no price
 * (the call counts as unpriced); `estimated` marks a call charged the
 * per-call estimate because its provider reported no usage.
 */
export interface UsageLedgerEntry {
  ts: number;
  what: string;
  model: string;
  in: number;
  out: number;
  costUsd?: number;
  estimated?: boolean;
  /**
   * Wave 5 re-review (m-b): a SUMMARY row stands for `count` calls of one
   * model on one local day, collapsed when a month's raw rows passed their
   * cap. `in`/`out`/`costUsd` are the sums; `ts` is the newest call's time.
   */
  summary?: true;
  count?: number;
  /** On a summary row: how many of its calls had no price. */
  unpriced?: number;
}

/* ------------------------------------------------------------------ *
 * Wave 6 — Health (#18), Services (#19), CLI panel (#20)
 * ------------------------------------------------------------------ */

/** Wave 6 (#18): one probe's verdict. */
export type HealthStatus = "ok" | "warning" | "error";

/**
 * Wave 6 (#18): one row of GET /api/health/probes. `fix.command` is plain
 * text for the user to COPY (the browser copies it; the server never runs
 * it). It is built from fixed templates in server code, never from a
 * probe's own output.
 */
export interface HealthProbeResult {
  id: string;
  /** Fix3 (review W2 NEW 1): "shell" is the built-in Shell isolation row (not a configurable probe). */
  kind: (typeof HEALTH_PROBE_KINDS)[number] | "shell";
  label: string;
  status: HealthStatus;
  /** One line, redacted, at most 300 characters. */
  detail: string;
  fix?: { command?: string; explanation: string };
  durationMs: number;
}

/** Wave 6 (#18): GET /api/health/probes. */
export interface HealthReport {
  generatedAt: number;
  elapsedMs: number;
  summary: Record<HealthStatus, number>;
  probes: HealthProbeResult[];
}

/**
 * Wave 6 (#19): one entry of <home>/services.json, a local companion app.
 * There is deliberately no `host` field: the probe always connects to
 * 127.0.0.1, and the Open link is built by the server as
 * `<scheme>://127.0.0.1:<port><path>`. The optional launcher is an ARGV
 * array, judged exactly like a saved command (denylist, typo guard, argv
 * rule, cwd inside a workspace root and outside the data home).
 */
export const ServiceEntrySchema = z
  .object({
    id: SavedCommandIdSchema,
    label: z.string().trim().min(1).max(80).optional(),
    description: z.string().trim().max(500).optional(),
    port: z.number().int().min(1).max(65535),
    scheme: z.enum(["http", "https"]).optional(),
    /** The Open link's path (default "/"): starts with one "/", URL-safe characters only. */
    path: z.string().max(200).regex(/^\/(?!\/)[A-Za-z0-9._~\/%?=&+#-]*$/, "a path starting with a single /").optional(),
    argv: z.array(z.string().min(1).max(4000).refine((s) => !s.includes("\0"), "no NUL bytes")).min(1).max(64).optional(),
    cwd: z.string().trim().min(1).max(1024).optional(),
    platforms: z.array(z.string().min(1).max(20)).max(8).optional(),
    confirm: z.boolean().optional(),
    /** How long the UI waits for the port to come up after Start (default 20 s). */
    startTimeoutSec: z.number().int().min(1).max(120).optional(),
  })
  .strict();
export type ServiceEntry = z.infer<typeof ServiceEntrySchema>;

/** Wave 6 (#19): GET /api/services, one tile. */
export interface ServiceView {
  id: string;
  label: string;
  description: string;
  port: number;
  url: string;
  /** What Start runs (argv, redacted), empty when the entry has no launcher. */
  argv: string[];
  online: boolean;
  launchable: boolean;
  confirm: boolean;
  platformBlocked: boolean;
  /**
   * Polish: the entry cannot run on this OS, yet something answers on its
   * port here (another program). `online` stays false for such an entry.
   */
  portAnsweredElsewhere?: boolean;
  /** Edition 3: the entry's `platforms` (process.platform values), when it names any. */
  platforms?: string[];
  startTimeoutSec: number;
  /** Started from this Vault Studio and still running (it can be stopped here). */
  running: boolean;
  /** The last launch from here ended with this code (null = killed by a signal). */
  exitCode?: number | null;
  /** The entry is invalid and cannot be probed or started. */
  problem?: string;
}

/** GET /api/services. `hostPlatform` = the server's process.platform ("linux" on a dev box, "win32" on the laptop). */
export interface ServiceList {
  services: ServiceView[];
  hostPlatform: string;
  error?: string;
}

/** Wave 6 (#20): one NDJSON line of POST /api/cli/run. All text is redacted. */
export type CliRunEvent =
  | { type: "start"; runId: string; argv: string[]; cwd: string; shell: boolean }
  | { type: "out"; stream: "stdout" | "stderr"; text: string }
  | { type: "notice"; text: string }
  | { type: "end"; runId: string; code: number | null; signal: string | null; timedOut: boolean; truncated: boolean; durationMs: number };

/** Wave 6 (#20): the 428 a shell string gets: approve THIS string, once, before it expires. */
export interface CliShellApproval {
  id: string;
  command: string;
  cwd: string;
  expiresAt: number;
}

/** Wave 6 (#20): GET /api/cli/runs, a run the panel can save into the vault. */
export interface CliRunSummary {
  runId: string;
  argv: string[];
  shell: boolean;
  cwd: string;
  startedAt: number;
  code: number | null;
  timedOut: boolean;
  truncated: boolean;
  bytes: number;
}

/* ------------------------------------------------------------------ *
 * Wave 7: quick note + daily split (#26), catalogue (#27)
 * ------------------------------------------------------------------ */

/** Wave 7 (#26): POST /api/notes/quick. */
export interface QuickNoteResult {
  ok: true;
  date: string;
  /** The daily note, relative to vault.root ("/" separators). */
  file: string;
  /** The exact line appended under `## Quick Capture`. */
  line: string;
  /** True when the note did not exist and was created. */
  created: boolean;
}

/** Wave 7 (#26): POST /api/notes/split. */
export interface DailySplitResult {
  ok: true;
  date: string;
  folder: string;
  written: { title: string; file: string }[];
  skipped: { file: string; reason: string }[];
  index: string;
}

/** Wave 7 (#27): one entry of the read-only skills/steering catalogue. */
export interface CatalogEntry {
  id: string;
  kind: "skill" | "steering";
  title: string;
  description: string;
  bytes: number;
  sha256: string;
  /** The file on disk matches the manifest's sha256 (and is a regular file inside the catalogue). */
  verified: boolean;
  /** Why it is not verified (never the file's text). */
  problem?: string;
}

/**
 * S7: GET /api/setup/status — whether the first-run setup wizard has been
 * finished (<home>/setup.json carries `completedAt`) and where each of its
 * steps stands, worked out from the live config. `done` is the step's own
 * "nothing left to do" flag; every step can be skipped, so the wizard is
 * complete once it was finished, whatever the steps say.
 */
export interface SetupStatus {
  complete: boolean;
  /** ISO time the wizard was last finished; null = never. */
  completedAt: string | null;
  steps: {
    /** The default provider: configured, and tested since its settings last changed (mock needs no test). */
    provider: { name: string; type: ProviderConfig["type"] | null; configured: boolean; tested: boolean; done: boolean };
    /** How many models have a price. */
    prices: { count: number; done: boolean };
    /** The monthly budget (off = not set). */
    budget: { mode: BudgetMode; monthlyUsd: number; done: boolean };
    /**
     * The workspace roots; `custom` = not just the repo folder Studio ships
     * with. `brain` = how many Vault Brain folders are set. Done when either
     * the roots are custom or a Brain folder was added (the wizard's step 3).
     */
    folders: { roots: number; custom: boolean; brain: number; done: boolean };
    /**
     * The safety level (approval mode) was chosen by the user: the wizard's
     * step 5 recorded it, or setup was finished by the older wizard, or the
     * mode is not the shipped one.
     */
    safety: { chosen: boolean; done: boolean };
    /** The notes vault is set. */
    vault: { set: boolean; done: boolean };
    /**
     * Agent CLIs. `chat` = CLIs with "Use for chat" on (from config, no probe).
     * `loggedIn` is probed only for ?cli=1 (it runs each CLI's own check);
     * otherwise `checked` is false and `loggedIn` empty.
     */
    cli: { checked: boolean; loggedIn: CliId[]; chat: CliId[]; done: boolean };
  };
}

/* ------------------------------------------------------------------
 * Specs (Spec Builder, native): idea -> requirements.md -> design.md ->
 * tasks.md -> one build. Files live in <project.repoPath>/.kiro/specs/<name>/
 * so a spec is portable to Kiro IDE / Kiro CLI. The spec agent writes the
 * files in a normal chat session; the human approves each file here; the
 * build is an ordinary Builds entry that still waits for Accept.
 * ------------------------------------------------------------------ */

export const SPEC_TYPES = ["feature", "bug", "quick"] as const;
export const SpecTypeSchema = z.enum(SPEC_TYPES);
export type SpecType = z.infer<typeof SpecTypeSchema>;

/** The three documents, in order. `quick` specs skip `design`. */
export const SPEC_DOCS = ["requirements", "design", "tasks"] as const;
export const SpecDocSchema = z.enum(SPEC_DOCS);
export type SpecDoc = z.infer<typeof SpecDocSchema>;
export const SPEC_DOC_FILE: Record<SpecDoc, string> = {
  requirements: "requirements.md",
  design: "design.md",
  tasks: "tasks.md",
};

/**
 * Where the spec is. Derived by the server from which docs exist and are
 * approved, plus the build state; the web never sets it.
 *   requirements -> design -> tasks  : the agent is writing / you are reviewing that doc
 *   ready    : every needed doc is approved; "Start building" is allowed
 *   building : a build was queued for it (see buildId)
 *   done     : that build was accepted
 *   archived : hidden from the list; files kept
 */
export const SPEC_PHASES = ["requirements", "design", "tasks", "ready", "building", "done", "archived"] as const;
export const SpecPhaseSchema = z.enum(SPEC_PHASES);
export type SpecPhase = z.infer<typeof SpecPhaseSchema>;

/** Folder name under .kiro/specs/: lower-case, digits and dashes. */
export const SPEC_NAME_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export const SpecSchema = z.object({
  id: z.string(),
  /** A Builds project (BuildProject.id); the spec files live in its repoPath. */
  projectId: z.string(),
  /** Folder name under <repoPath>/.kiro/specs/. Unique per project. */
  name: z.string().regex(SPEC_NAME_RE),
  title: z.string().min(1).max(200),
  type: SpecTypeSchema.default("feature"),
  /** The idea the human typed when creating it (the seed). */
  idea: z.string().max(20_000).default(""),
  phase: SpecPhaseSchema.default("requirements"),
  /** Which docs the human has approved here. Approval is per doc, never implied. */
  approved: z.object({
    requirements: z.boolean().default(false),
    design: z.boolean().default(false),
    tasks: z.boolean().default(false),
  }).default({}),
  /** The chat session the spec agent writes in (SessionMeta.id). */
  sessionId: z.string().optional(),
  /** The build queued from tasks.md (Build.id), once "Start building" ran. */
  buildId: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Spec = z.infer<typeof SpecSchema>;

/** One choice the spec agent asked in chat; the app shows it as a card. */
export const SpecDecisionSchema = z.object({
  id: z.string().min(1).max(64),
  title: z.string().min(1).max(200),
  options: z.array(z.string().min(1).max(200)).min(1).max(8),
  recommended: z.string().max(200).optional(),
  answer: z.string().max(200).nullable().default(null),
});
export type SpecDecision = z.infer<typeof SpecDecisionSchema>;

/** <specDir>/.spec-state.json, written by the agent (per its skill) and read by the app. */
export const SpecStateSchema = z.object({
  decisions: z.array(SpecDecisionSchema).default([]),
  /** One plain sentence: what the agent is waiting on, or what comes next. */
  blocking: z.string().max(400).nullable().default(null),
  context: z.record(z.string(), z.string().max(400)).default({}),
});
export type SpecState = z.infer<typeof SpecStateSchema>;

/** GET /api/specs/:id -> the spec plus everything the page shows. */
export interface SpecDetail {
  spec: Spec;
  /** Document text by doc; absent = the agent has not written it yet. */
  docs: Partial<Record<SpecDoc, string>>;
  state: SpecState;
  /** Which docs this spec type needs (quick skips design). */
  needs: SpecDoc[];
  /** Absolute folder the files live in (shown so the user can find them). */
  dir: string;
}

export interface CreateSpecInput {
  projectId: string;
  title: string;
  type?: SpecType;
  idea: string;
}

export const SPEC_STREAM = "__specs__";
