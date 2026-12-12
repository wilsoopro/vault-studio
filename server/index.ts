/**
 * server/index.ts — the Express application wiring.
 *
 * createApp() builds the app and all singletons from a Config and data-home
 * paths; it does NOT listen. The process only binds a port when this module is
 * run directly (npm run start:api) — importing it (e.g. in tests) never starts a
 * server. This keeps the "never auto-started as a service" rule intact.
 *
 * Security: every /api route is behind requireAuth (token + Origin). The chat
 * SSE channel takes its token from the query string because EventSource cannot
 * set headers. A non-loopback bind is refused unless allowRemote is set.
 */
import express, { type Express, type Request, type Response } from "express";
import fs from "node:fs";
import type { Server } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import type { ApprovalDecision, ApprovalMode, Build, Config, ProviderConfig, ProviderMessage, SessionTurn, SseEvent } from "../shared/types.js";
import { AgentSpecSchema, BUILD_STREAM, CLI_IDS, ConfigSchema, SESSION_FOLDER_MAX } from "../shared/types.js";
import { loadConfig, studioPaths, resolveHome, writeConfigAtomic, type StudioPaths } from "./config.js";
import {
  ensureToken,
  requireAuth,
  resolveListen,
  buildAllowedOrigins,
  DEV_ORIGINS,
} from "./auth.js";
import { registerDevicesApi, registerLoginRoutes, registerPairApi } from "./login.js";
import { createDeviceStore } from "./devices.js";
import { createFailureLimiter, createPairingStore } from "./pairing.js";
import { isEntryPoint } from "./entry.js";
import { bedrockCredentialsProblem, bedrockSecretValues, parseBedrockCredentials, readSecrets, readSecretRefs, setProviderApiKey, setProviderBedrockCredentials, usageCheckpointKey, writeSecrets, SECRET_MASK } from "./secrets.js";
import { awsCliSupportsLogin, bedrockErrorCode, AWS_LOGIN_MIN_VERSION, type BedrockAuthMode } from "../shared/bedrock.js";
import { agentRestrictsTools } from "./approval/delegation.js";
import { createProviderFromConfig, providerConfigOf, resolveProviderName } from "./providers/registry.js";
import { binaryPathProblem, configDirProblem, createCli, isLoopback, openSignInWindow } from "./providers/cli/api.js";
import { CLI_ADAPTERS } from "./providers/cli/adapters.js";
import { createBacklog } from "./backlog/api.js";
import { createSpecs } from "./specs/api.js";
import { listModelsWithStatus, type Provider } from "./providers/base.js";
import { createDefaultRegistry } from "./tools/builtins/index.js";
import { Sandbox } from "./tools/sandbox.js";
import { createFsDeny } from "./fs-deny.js";
import { protectedDataHomePaths } from "./builds/guard.js";
import type { ToolContext, ToolRegistry } from "./tools/registry.js";
import { deriveChildRun, type DelegationScope } from "./approval/delegation.js";
import { ApprovalEngine, YoloController } from "./approval/engine.js";
import { SessionLockedError, SessionStore, providerHistory, type SessionRunSettings, validateSessionId } from "./session/store.js";
import { loadAgents, saveUserAgent, deleteUserAgent } from "./agents/loader.js";
import { runChat, sseEnvelopeFrame } from "./sse.js";
import { consumeChatRun } from "./chat-run.js";
import { redactString, secretList } from "./redact.js";
import { createDailySources, type DailySources } from "./brief/daily.js";
import { createKeeper, type Keeper } from "./brief/keeper.js";
import { todayInZone } from "./notes.js";
import { awsSignInCommand, awsStatus, chatProbe, chatProbeTimeoutMs } from "./tools-status.js";
import { createAutomations } from "./automations/api.js";
import type { Scheduler } from "./automations/scheduler.js";
import { createLessons } from "./lessons/api.js";
import { buildLessonInjection } from "./lessons/inject.js";
import { buildSkillInjection, joinSuffixBlocks } from "./evolve/skills.js";
import { createObservations } from "./observations/api.js";
import { detectCorrectionSignal } from "./observations/store.js";
import { summarizeTurns } from "./observations/turns.js";
import { createEvolve } from "./evolve/api.js";
import type { EvolveJob } from "./evolve/store.js";
import { createUsage } from "./usage/api.js";
import { createBuilds, type Builds } from "./builds/api.js";
import type { BuildEngine } from "./builds/engines/types.js";
import { detectSandbox, type SandboxInfo } from "./builds/sandbox.js";
import { killTrackedChildren } from "./builds/children.js";
import { sweepStaleTempDirs } from "./providers/cli/mcp.js";
import { createStrandsEngine } from "./builds/engines/strands.js";
import { SessionLifecycle } from "./session/lifecycle.js";
import { optimize, providerRunText } from "./optimizer/handler.js";
import { PluginRegistry } from "./plugins/api.js";
import { loadHomePlugins, type LoadReport } from "./plugins/loader.js";
import { registerNotesRoutes, vaultRootProblem } from "./notes.js";
import { registerCatalogRoutes } from "./catalog.js";
import { registerSkillImportRoutes } from "./skills-import.js";
import { createDigests, digestsConfigProblem } from "./digests.js";
import { registerIntroAssetRoutes } from "./intro-assets.js";
import { registerJarvisAssetRoutes } from "./jarvis-assets.js";
import { IntroAutomationGate, registerIntroAutomationRoute } from "./intro-automations.js";
import { connectConfiguredMcpServers } from "./mcp/stdioClient.js";
import { createMcp, type Mcp } from "./mcp/api.js";
import { briefConfigProblem, createBrief, type ReadHintLookup, type ServerState } from "./brief/api.js";
import { DismissalStore, registerInboxRoutes } from "./inbox.js";
import { brainRootsProblem, registerBrainRoutes } from "./brain.js";
import { registerProjectRoutes } from "./projects.js";
import { createCapture } from "./capture/api.js";
import { createUserscripts } from "./userscripts.js";
import { createInsights } from "./insights/api.js";
import { createCommands } from "./commands.js";
import { createCommandCentre, syncReposProblem } from "./command-centre.js";
import { createDeck } from "./deck.js";
import { createPipeline } from "./pipeline.js";
import { appendAudit } from "./approval/audit.js";
import { createSessionsHistory } from "./sessions-history.js";
import { MemoryStore } from "./memory/store.js";
import { registerMemoryRoutes } from "./memory/api.js";
import { createFiles } from "./files/api.js";
import { checkWorkspaceRoots, folderGuard, registerFolderRoutes } from "./folders.js";
import { ArtifactLog, createArtifacts } from "./artifacts/api.js";
import { calendarConfigProblem, createCalendar } from "./calendar/api.js";
import { createCalendarHub, type CalendarHub, type HubDesktopNotifier } from "./calendar-hub/api.js";
import { createCommunications } from "./communications/api.js";
import { createOutbox } from "./communications/outbox.js";
import { budgetBody, createBudget, type Budget, type MeteredCall } from "./usage/budget.js";
import { UsageCheckpoint, UsageLedger, meterProvider } from "./usage/ledger.js";
import { zoneOf } from "./zone.js";
import { serverInfo } from "./server-info.js";
import { registerLicenceRoutes } from "./licence.js";
import { loginBanner } from "./login-banner.js";
import { startSessionRetention } from "./session/retention.js";
import { createHealth, healthConfigProblem } from "./health.js";
import { createServices } from "./services.js";
import { createDesktopApps } from "./desktop-apps.js";
import { createInboxSetup } from "./inbox-setup.js";
import { createAssist } from "./assist.js";
import { createJarvis } from "./jarvis.js";
import { createSlacker } from "./slacker.js";
import { createSiteDecoderTool } from "./tools/builtins/site-decoder.js";
import { createBuiltinMoney } from "./money/builtin.js";
import { createCliRun } from "./cli-run.js";
import { createSetup } from "./setup.js";
import { parseImages, saveImages, withImageNotes } from "./attachments.js";

/**
 * In-memory fan-out of session SSE events, multiplexed per browser TAB (B2).
 *
 * The browser opens ONE connection per tab, identified by a client-generated
 * `streamId`, and subscribes/unsubscribes individual sessions over control
 * routes. `broadcast(session, event)` writes an enveloped, id-stamped frame to
 * every stream currently subscribed to that session. Each stream keeps a bounded
 * ring of its recent frames so an auto-reconnect (same streamId, carrying
 * Last-Event-ID) can replay anything it missed while disconnected — a dropped
 * stream therefore never loses a reply.
 *
 * When replay is NOT possible — the reconnect's Last-Event-ID is older than the
 * oldest frame still buffered (the 256-frame ring overflowed), or the stream's
 * state is gone entirely (server restart, or the 60s grace GC ran) — the hub
 * sends a `resync` event instead, and the client reloads its sessions'
 * transcripts from the API (the persisted transcript is the source of truth).
 *
 * Exported for unit tests (server/chat-hub.test.ts); createApp owns the single
 * production instance.
 */
export class ChatHub {
  /** The live response for each connected stream (absent while reconnecting). */
  private conns = new Map<string, Response>();
  /** Sessions each stream is subscribed to; survives a brief reconnect gap. */
  private subs = new Map<string, Set<string>>();
  /**
   * Bounded per-stream replay buffer, keyed by streamId. `evictedThrough` is
   * the highest frame id shifted out of the ring (0 = nothing evicted yet), so
   * a Last-Event-ID below it means the client missed frames we no longer hold.
   */
  private buffers = new Map<string, { nextId: number; evictedThrough: number; frames: { id: number; frame: string }[] }>();
  /** Pending GC timers for streams with no live connection (keyed by streamId). */
  private gcTimers = new Map<string, ReturnType<typeof setTimeout>>();

  /** Keep at most this many frames per stream for Last-Event-ID replay. */
  static readonly BUFFER_LIMIT = 256;
  /** How long to retain a disconnected stream's subs/buffer for a reconnect. */
  static readonly GRACE_MS = 60_000;

  private ensureState(streamId: string): void {
    if (!this.subs.has(streamId)) this.subs.set(streamId, new Set());
    if (!this.buffers.has(streamId)) this.buffers.set(streamId, { nextId: 1, evictedThrough: 0, frames: [] });
  }

  /**
   * Start (or restart) the grace-window GC for a stream that has no live
   * connection. Used both when a connection drops AND when a subscribe arrives
   * for a stream that is not connected — otherwise a stream id that subscribes
   * but never connects (a tab closed mid-boot, a stray client) would keep its
   * subs + buffer in memory forever, and every broadcast would keep filling it.
   */
  private scheduleGc(streamId: string): void {
    const pending = this.gcTimers.get(streamId);
    if (pending) clearTimeout(pending);
    const timer = setTimeout(() => {
      // A connection that arrived in the meantime cancels this timer, but guard
      // anyway: never GC a stream that is live.
      if (this.conns.has(streamId)) return;
      this.subs.delete(streamId);
      this.buffers.delete(streamId);
      this.gcTimers.delete(streamId);
    }, ChatHub.GRACE_MS);
    timer.unref?.();
    this.gcTimers.set(streamId, timer);
  }

  /** True while the hub holds any state (subs/buffer) for a stream. */
  hasStream(streamId: string): boolean {
    return this.subs.has(streamId) || this.buffers.has(streamId);
  }

  /**
   * Attach a live connection for a stream. On a reconnect that carries a
   * Last-Event-ID, replay every buffered frame newer than it — or, when the
   * frames it needs are no longer buffered, send a `resync` event instead.
   */
  connect(streamId: string, res: Response, lastEventId?: number): void {
    // A reconnect arrived — cancel any pending GC for this stream.
    const pending = this.gcTimers.get(streamId);
    if (pending) {
      clearTimeout(pending);
      this.gcTimers.delete(streamId);
    }
    // Was there state for this stream BEFORE this connect? A reconnect (it
    // carries Last-Event-ID) to a stream we hold nothing for means the server
    // restarted or the grace GC ran: whatever the client missed is unrecoverable
    // from the buffer.
    const known = this.buffers.has(streamId);
    this.ensureState(streamId);
    this.conns.set(streamId, res);

    if (lastEventId !== undefined) {
      const buf = this.buffers.get(streamId)!;
      // Replay is impossible when:
      //  - the stream's state was gone (restart / GC), or
      //  - the ring overflowed past the client's position (frames evicted), or
      //  - the client holds an id this buffer never issued (the buffer was
      //    re-created, e.g. a subscribe re-created it after a GC/restart before
      //    the EventSource reconnected), so its numbering restarted.
      const gap =
        (!known && lastEventId > 0) || lastEventId < buf.evictedThrough || lastEventId >= buf.nextId;
      if (gap) {
        // Tell the client to reload from the persisted transcripts. Replaying
        // the partial ring on top of a reload would duplicate items, so skip it.
        res.write(`event: resync\ndata: ${JSON.stringify({ sessions: [...this.subs.get(streamId)!] })}\n\n`);
      } else {
        for (const f of buf.frames) {
          if (f.id > lastEventId) res.write(f.frame);
        }
      }
    }

    res.on("close", () => {
      // Ignore if a faster reconnect already replaced this response.
      if (this.conns.get(streamId) !== res) return;
      this.conns.delete(streamId);
      // Retain subs + buffer briefly so an EventSource auto-reconnect (same
      // streamId) can resume; GC them if the tab never comes back.
      this.scheduleGc(streamId);
    });
  }

  subscribe(streamId: string, session: string): void {
    this.ensureState(streamId);
    this.subs.get(streamId)!.add(session);
    // A subscribe for a stream with no live connection (it never connected, or
    // is between reconnects) must still expire. A later connect cancels it.
    if (!this.conns.has(streamId) && !this.gcTimers.has(streamId)) this.scheduleGc(streamId);
  }

  unsubscribe(streamId: string, session: string): void {
    this.subs.get(streamId)?.delete(session);
  }

  close(): void {
    for (const timer of this.gcTimers.values()) clearTimeout(timer);
    for (const response of this.conns.values()) response.end();
    this.gcTimers.clear();
    this.conns.clear();
    this.subs.clear();
    this.buffers.clear();
  }

  broadcast(session: string, event: SseEvent): void {
    for (const [streamId, sessions] of this.subs) {
      if (!sessions.has(session)) continue;
      const buf = this.buffers.get(streamId)!;
      const id = buf.nextId++;
      const frame = sseEnvelopeFrame(id, session, event);
      buf.frames.push({ id, frame });
      if (buf.frames.length > ChatHub.BUFFER_LIMIT) {
        // Remember how far we evicted so a reconnect behind it gets `resync`.
        const evicted = buf.frames.shift()!;
        buf.evictedThrough = evicted.id;
      }
      this.conns.get(streamId)?.write(frame);
    }
  }
}

/** Pending human approvals keyed by tool-call id. */
class ApprovalWaiter {
  private pending = new Map<string, (d: ApprovalDecision) => void>();

  wait(id: string, signal?: AbortSignal): Promise<ApprovalDecision> {
    if (signal?.aborted) return Promise.resolve({ id, decision: "deny", auto: true, reason: "run cancelled" });
    return new Promise((resolve) => {
      const abort = (): void => { this.resolve(id, { id, decision: "deny", auto: true, reason: "run cancelled" }); };
      const timer = setTimeout(() => this.resolve(id, { id, decision: "deny", auto: true, reason: "approval expired after five minutes" }), 5 * 60_000);
      timer.unref?.();
      this.pending.set(id, (decision) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        resolve(decision);
      });
      signal?.addEventListener("abort", abort, { once: true });
    });
  }

  close(): void {
    for (const id of this.pending.keys()) this.resolve(id, { id, decision: "deny", auto: true, reason: "server shutting down" });
  }

  resolve(id: string, decision: ApprovalDecision): boolean {
    const r = this.pending.get(id);
    if (!r) return false;
    this.pending.delete(id);
    r(decision);
    return true;
  }
}

export interface AppContext {
  app: Express;
  config: Config;
  paths: StudioPaths;
  token: string;
  /** The shared tool registry; MCP tools are registered into it at boot. */
  registry: ToolRegistry;
  /**
   * The automations scheduler. createApp builds it but does NOT start it (so
   * unit tests that build the app never leak a ticking timer); the caller that
   * actually binds a port (main/e2e boot) calls scheduler.start().
   */
  scheduler: Scheduler;
  /**
   * The learning-system EVOLVE scheduler (same `Scheduler` class, driving the
   * single evolve job). Built but NOT started by createApp, like `scheduler`;
   * main()/the e2e boot start it. Separate instance so an evolve run goes
   * through the deterministic evolve runner, never the chat/automation runner.
   */
  evolveScheduler: Scheduler<EvolveJob>;
  /** Daily brief: catch-up and sign-in retry (brief/keeper.ts). Not started by createApp. */
  briefKeeper: Keeper;
  /**
   * The learning-system SESSION LIFECYCLE (item 5): arms per-session idle-end
   * timers (on chat activity) and extracts candidate lessons on session
   * end/idle. createApp builds it; main()/the e2e boot call `.stop()` on
   * shutdown so no idle timer outlives the server. Its timers are unref'd, so a
   * unit test that builds the app but never shuts it down does not hang.
   */
  sessionLifecycle: SessionLifecycle;
  /**
   * Phase 3: the CI build store + runner. createApp reaps orphaned running
   * builds at construction; main() also runs the ready-expiry sweep.
   */
  builds: Builds;
  /**
   * Phase 3 item 8: the Settings > MCP manager. createApp builds it but never
   * launches a server; the caller that binds a port calls `connectEnabled()`
   * and `closeAll()` on shutdown.
   */
  mcp: Mcp;
  /**
   * Wave 1 (F1): settles once the data-home plugins (<home>/plugins) have been
   * loaded (or rejected). The routes exist immediately; a caller that wants
   * them listed before it accepts traffic (main/e2e boot) awaits this.
   */
  pluginsReady: Promise<LoadReport>;
  /** The chat session store (wave 5: tests drive sends and read turns through it). */
  sessions: SessionStore;
  /** The interactive tool context (sandbox, memory store, spawn). */
  toolCtx: ToolContext;
  /** Wave 5 review (M2/m1): the usage budget (tests read its in-flight count). */
  budget: Budget;
  /** Calendar Hub: the event store, sources and sync (server/calendar-hub/api.ts). */
  calendarHub: CalendarHub;
  /** Close the Vault Brain's folder watchers (also done by `close`). */
  stopBrainWatch: () => void;
  close: () => Promise<void>;
}

export interface CreateAppOptions {
  config: Config;
  paths: StudioPaths;
  /** Allowed Origins; defaults derived from bind host + port. */
  allowedOrigins?: Set<string>;
  /**
   * qr-pair: VAULT_STUDIO_PUBLIC_URL (an exact origin, from resolveListen) —
   * the base of phone-pairing links. Unset = the requesting page's origin.
   */
  publicUrl?: string | undefined;
  /**
   * Kiro agents directory for best-effort import. Omit to use loadAgents' own
   * default (~/.kiro/agents); pass null to disable the import (tests use this
   * for hermeticity).
   */
  kiroAgentsDir?: string | null;
  /**
   * The shipped default intro video folder (`<repo>/assets/intro`), used when
   * `<home>/intro` has no video. Unset = no default (tests stay hermetic).
   */
  bundledIntroDir?: string | null;
  /**
   * S6: the home directory whose ~/.kiro (settings and agents) and
   * ~/.claude.json the Settings > MCP import reads. Omit for os.homedir() —
   * or, wave 9 merge (main's rule), for no import at all when `kiroAgentsDir`
   * is null (hermetic tests). null turns the import off; tests pass a temp dir.
   */
  mcpImportHome?: string | null;
  /**
   * Directory of the built web SPA (dist/). When set and present on disk, the
   * app serves it statically with an SPA fallback. Omitted in unit tests (which
   * only exercise the API).
   */
  webDistDir?: string;
  /**
   * Factory that builds a Provider from a resolved provider config. Defaults to
   * the real adapters (createProviderFromConfig). Tests inject a fake so the
   * provider boundary — including Bedrock's AWS SDK calls — is mocked and no
   * real credentials or network are needed (e.g. the test-connection error
   * path drives a fake whose listModels() rejects).
   */
  providerFactory?: (pc: ProviderConfig, name: string) => Provider;
  /**
   * The AWS CLI lookups and the window opener behind POST /tools/aws/login.
   * Defaults to the real ones. Tests inject fakes so no program is looked up
   * or started.
   */
  awsSignIn?: { status?: typeof awsStatus; command?: typeof awsSignInCommand; open?: typeof openSignInWindow };
  /**
   * Wave 1: where startup notices from the plugin loader go (default
   * console.warn). Tests capture it to assert "plugin rejected".
   */
  log?: (msg: string) => void;
  /**
   * Phase 3: the CI build engines. Defaults to the Strands engine (item 3),
   * whose model comes from Settings. Tests inject a fake engine so a build can
   * run end to end with no model or network.
   */
  buildEngines?: BuildEngine[];
  /**
   * Item 6: engines APPENDED to the defaults (unlike `buildEngines`, which
   * replaces them). The e2e server adds an offline fake engine this way so the
   * Command Centre / CI Engine views can drive a build to `ready` with no
   * model or network while the real engines are still listed.
   */
  extraBuildEngines?: BuildEngine[];
  /**
   * Phase 3 item 4: the env the agent-CLI probes / runs are scrubbed FROM
   * (default process.env). Tests pass a PATH with no real CLI on it so no
   * installed binary is ever probed.
   */
  cliBaseEnv?: NodeJS.ProcessEnv;
  /**
   * Fix round F1 (M3): the OS sandbox in force for build setup/verify.
   * Default: detect bwrap on PATH. Tests pin it so they behave the same on
   * every host.
   */
  sandbox?: () => SandboxInfo;
  /**
   * Wave 3 (#11): whose AI-assistant histories Insights reads (~/.kiro,
   * ~/.claude, ~/.codex, legacy ~/.gemini under this folder). Default: the OS home
   * of the user running the server. Tests point it at a fixture home.
   */
  historyHome?: string;
  /**
   * Overhaul review M1: the user home whose credential folders (.ssh, .aws,
   * ...) the Files view refuses. Default: the OS home of the user running
   * the server. Tests point it at a fixture home inside the workspace root.
   */
  userHome?: string;
  /**
   * The home the folder SAFETY rules are judged against: which folder may
   * become a workspace root, what the folder picker walks and refuses, the
   * agent tools' read deny list and the shell tool's masks. Default:
   * `userHome`. The desktop entry sets `userHome` to an empty folder so
   * nothing is imported from the real home on its own; the rules that keep
   * .ssh, .aws and the home itself out of reach must still be judged against
   * the REAL home, so it passes that here. Never used to import anything.
   */
  guardHome?: string;
  /** Wave 4 review (m1): the pick agent's deadline per pick (default 60 s). Tests shorten it. */
  pickTimeoutMs?: number;
  /** Wave 6 (#18): each health probe's deadline (default 5 s). Tests shorten it. */
  healthProbeTimeoutMs?: number;
  /** Edition 3 (A): a Slacker run's / export's cap (default 20 min). Tests shorten it. */
  slackerTimeoutMs?: number;
  /** Wave 6 (#20): how long a CLI panel shell-string approval stays usable (default 2 min). Tests shorten it. */
  cliApprovalTtlMs?: number;
  /**
   * Wave 7 (#16, #26): the clock the digests and the notes routes read for
   * "today" and the HH:MM stamp (default: real time). Tests pin it.
   */
  clock?: () => Date;
  /**
   * Calendar Hub: allow plain http://127.0.0.1 ICS feeds. Tests and the e2e
   * server only; no environment variable turns it on. Default off.
   */
  icsAllowLoopbackHttp?: boolean;
  /** Calendar Hub: the desktop notifier (default: the per-OS one). Tests and the e2e server record instead. */
  desktopNotifier?: HubDesktopNotifier;
  /**
   * True when this is the desktop app (server/desktop.ts). Its window is a
   * private browser profile, so the recorder views offer an install link for
   * the user's own browser instead of an in-window install.
   */
  desktopApp?: boolean;
  /** The desktop app: open a sensor install link in the default browser (true = started). */
  openInBrowser?: (url: string) => boolean;
}

/**
 * Wave 4 review (m2): the provider types the Pipeline's pick agent may run on.
 * An allowlist: plain API providers whose tool calls come back to this server
 * (never an agent CLI, which runs tools itself). A new type is refused by default.
 */
const PICK_PROVIDER_TYPES: readonly ProviderConfig["type"][] = ["bedrock", "anthropic", "openai-compatible", "mock"];

/**
 * Merge stored API-key secrets into an in-memory provider config. A stored
 * secret wins; a provider with neither a stored secret nor an inline key (a
 * hand-edited config.json may still carry one) is left without a key.
 */
function applySecretsToConfig(config: Config, secretsPath: string): void {
  const secrets = readSecrets(secretsPath);
  const modes: Record<string, BedrockAuthMode> = {};
  for (const [name, p] of Object.entries(config.providers)) {
    const stored = secrets[name]?.apiKey;
    if (stored) p.apiKey = stored;
    if (p.type === "bedrock") modes[name] = secrets[name]?.bedrock?.mode ?? "chain";
  }
  bedrockAuthByConfig.set(config, modes);
}

/**
 * How each Bedrock provider signs in ("chain", "keys" or "bearer"), noted
 * whenever secrets are merged into a config. Only the mode is kept here: the
 * credentials themselves stay in the secrets store and are read by the
 * adapter when it builds a client. publicConfig() reports the mode so the
 * browser can say "Saved" without ever receiving a value.
 */
const bedrockAuthByConfig = new WeakMap<Config, Record<string, BedrockAuthMode>>();

/** Remove secret entries for providers that no longer exist in the config. */
function pruneOrphanSecrets(secretsPath: string, keep: string[]): void {
  const store = readSecrets(secretsPath);
  let changed = false;
  for (const name of Object.keys(store)) {
    if (!keep.includes(name)) {
      delete store[name];
      changed = true;
    }
  }
  if (changed) writeSecrets(secretsPath, store);
}

/**
 * Apply a new config onto the existing in-memory object IN PLACE so every
 * closure that captured the config reference (provider construction, default
 * resolution) sees the change without a restart.
 */
function applyConfigInPlace(target: Config, next: Config): void {
  target.providers = next.providers;
  target.defaultProvider = next.defaultProvider;
  if (next.defaultModel !== undefined) target.defaultModel = next.defaultModel;
  else delete (target as { defaultModel?: string }).defaultModel;
  target.approvalDefault = next.approvalDefault;
  target.workspaceRoots = next.workspaceRoots;
  target.bindHost = next.bindHost;
  target.port = next.port;
  target.allowRemote = next.allowRemote;
  target.yolo = next.yolo;
  target.modelPrices = next.modelPrices;
  target.cliTools = next.cliTools;
  target.killSwitch = next.killSwitch;
  // Wave 1: Home + notes + intro settings (all optional; unset = absent).
  if (next.displayName !== undefined) target.displayName = next.displayName;
  else delete target.displayName;
  if (next.timezone !== undefined) target.timezone = next.timezone;
  else delete target.timezone;
  if (next.vault !== undefined) target.vault = next.vault;
  else delete target.vault;
  target.intro = next.intro;
  // Wave 2: Morning brief + Vault Brain settings.
  if (next.brief !== undefined) target.brief = next.brief;
  else delete target.brief;
  target.brain = next.brain;
  // Wave 3: capture (#10a) and Insights (#11) settings, read live by their routes.
  target.capture = next.capture;
  target.insights = next.insights;
  // Overhaul W3-H: session retention, read live by the daily sweep.
  target.retention = next.retention;
  // Wave 4: the Command Centre's sync repos, read live by the snapshot.
  target.sync = next.sync;
  // Wave 5: the work schedule, the calendar MCP and the usage budget.
  target.schedule = next.schedule;
  if (next.calendar !== undefined) target.calendar = next.calendar;
  else delete target.calendar;
  target.budget = next.budget;
  // Wave 6: the Health probes and the CLI panel, read live by their routes.
  target.health = next.health;
  target.cliPanel = next.cliPanel;
  // Wave 7: the digests' folder and Slack source, read live by each run.
  target.digests = next.digests;
  // Calendar Hub: changed only through its own routes; applied live.
  target.calendarHub = next.calendarHub;
}

/**
 * Wave 1: the keys a save may OMIT without clearing them. The Settings
 * provider form does not send them, so a provider save must leave them alone
 * (as with cliTools/killSwitch). Sending a key as null clears it.
 * Wave 2 adds the Morning brief and Vault Brain settings; wave 3 capture and Insights;
 * wave 4 the sync repos; wave 5 the work schedule and the calendar MCP;
 * wave 6 the Health probes and the CLI panel; wave 7 the digests; overhaul W3-H
 * the session retention; the optional-apps switches (apps.money).
 */
const HOME_KEYS = ["displayName", "timezone", "vault", "intro", "brief", "brain", "capture", "retention", "apps", "insights", "sync", "schedule", "calendar", "health", "cliPanel", "digests"] as const;

/** Copy every HOME_KEYS value the request body did not mention from `current` onto `next`. */
function keepOmittedHomeKeys(body: unknown, next: Config, current: Config): void {
  const sent = typeof body === "object" && body !== null ? body : {};
  for (const k of HOME_KEYS) {
    if (k in sent) continue;
    if (k === "intro") next.intro = current.intro;
    else if (k === "brain") next.brain = current.brain;
    else if (k === "capture") next.capture = current.capture;
    else if (k === "retention") next.retention = current.retention;
    else if (k === "apps") next.apps = current.apps;
    else if (k === "insights") next.insights = current.insights;
    else if (k === "sync") next.sync = current.sync;
    else if (k === "schedule") next.schedule = current.schedule;
    else if (k === "health") next.health = current.health;
    else if (k === "cliPanel") next.cliPanel = current.cliPanel;
    else if (k === "digests") next.digests = current.digests;
    else if (current[k] === undefined) delete next[k];
    else if (k === "vault") next.vault = current.vault;
    else if (k === "brief") next.brief = current.brief;
    else if (k === "calendar") next.calendar = current.calendar;
    else next[k] = current[k];
  }
}

/**
 * Wave 1 + 2: the folder rules a save must pass, against the workspace roots
 * in THAT save (the ones that will be in force): the notes vault, the brief's
 * mail tool / file, and the Vault Brain roots. Wave 4 adds the sync repos;
 * wave 5 the calendar tool (the same read-only allowlist as the mail tool);
 * wave 6 the Health disk probes (inside the roots, or the data home).
 * S2: every problem is listed, one per vault / brain root / sync repo /
 * other check (empty when all are fine), so a save can be refused only for
 * a problem it ADDS: a root removed in Settings > Folders leaves the vault,
 * Brain or sync folders that pointed into it as they were (reported, never
 * dropped), and a later save that does not touch them is not refused.
 */
function homeSettingsProblems(next: Config, hintOf: ReadHintLookup | undefined, dataHome: string): string[] {
  return [
    vaultRootProblem(next.vault, next.workspaceRoots),
    briefConfigProblem(next, hintOf),
    calendarConfigProblem(next, hintOf),
    ...next.brain.roots.map((r) => brainRootsProblem([r], next.workspaceRoots)),
    ...next.sync.repos.map((r) => syncReposProblem([r], next.workspaceRoots)),
    healthConfigProblem(next, dataHome),
    // Wave 7 (#16): the Slack digest's read tool must be on the read allowlist.
    digestsConfigProblem(next, hintOf),
  ].filter((p): p is string => p !== null);
}

/** S2: the first problem `next` has that `current` (the config in force) does not, or null. */
function newHomeSettingsProblem(next: Config, current: Config, hintOf: ReadHintLookup | undefined, dataHome: string): string | null {
  const before = new Set(homeSettingsProblems(current, hintOf, dataHome));
  return homeSettingsProblems(next, hintOf, dataHome).find((p) => !before.has(p)) ?? null;
}

/**
 * Wave 2 review (MAJOR 2): the CSP the app's HTML is served with. Only
 * `img-src` is set: images may come from this server (the intro poster, any
 * bundled asset) or be data:/blob: URLs, never from another host, so a
 * markdown image in model or mail-derived text can never phone home (the
 * markdown renderer also turns images into links). Every other directive is
 * left at the browser default so shiki and the app's own scripts keep
 * working. Plugin panels are served by their own route with a stricter CSP.
 */
export const APP_CSP = "img-src 'self' data: blob:";

/**
 * Serialize config for the browser. API keys are NEVER included: each provider
 * carries only its non-secret fields plus a `hasApiKey` flag. `needsSetup` is
 * true when there is no usable provider (empty map, or the default provider is
 * absent), which the UI turns into a first-run setup prompt.
 */
function publicConfig(config: Config): Record<string, unknown> {
  const providers = Object.fromEntries(
    Object.entries(config.providers).map(([name, p]) => [
      name,
      {
        type: p.type,
        ...(p.region ? { region: p.region } : {}),
        ...(p.profile ? { profile: p.profile } : {}),
        ...(p.roleArn ? { roleArn: p.roleArn } : {}),
        ...(p.endpoint ? { endpoint: p.endpoint } : {}),
        ...(p.baseURL ? { baseURL: p.baseURL } : {}),
        ...(p.cli ? { cli: p.cli } : {}),
        ...(p.managed ? { managed: p.managed } : {}),
        // Two accounts for one CLI: the entry's own program / config folder (paths, not secrets).
        ...(p.binaryPath ? { binaryPath: p.binaryPath } : {}),
        ...(p.configDir ? { configDir: p.configDir } : {}),
        hasApiKey: Boolean(p.apiKey),
        // Bedrock: which sign-in is in use. A mode word only, never a credential.
        ...(p.type === "bedrock" ? { bedrockAuth: bedrockAuthByConfig.get(config)?.[name] ?? "chain" } : {}),
      },
    ]),
  );
  const needsSetup =
    Object.keys(config.providers).length === 0 || providerConfigOf(config, config.defaultProvider) === undefined;
  return {
    providers,
    defaultProvider: config.defaultProvider,
    defaultModel: config.defaultModel ?? null,
    approvalDefault: config.approvalDefault,
    bindHost: config.bindHost,
    port: config.port,
    allowRemote: config.allowRemote,
    workspaceRoots: config.workspaceRoots,
    yolo: config.yolo,
    // The user's optional per-model prices (item 8). Not a secret; the Usage
    // report uses them to turn token counts into a cost estimate.
    modelPrices: config.modelPrices,
    // Agent-CLI settings (item 4): binary overrides + engine toggles. No secrets.
    cliTools: config.cliTools,
    // Item 5: the global kill switch (automations paused, new builds refused).
    killSwitch: config.killSwitch,
    // Wave 1: Home greeting, notes vault and intro. null = unset (the default).
    displayName: config.displayName ?? null,
    timezone: config.timezone ?? null,
    vault: config.vault ? { root: config.vault.root, dailyDir: config.vault.dailyDir ?? "" } : null,
    intro: config.intro,
    // Wave 2: Morning brief + Vault Brain. Names only (server, tool, channel,
    // file template, roots) — no secret lives in either block.
    brief: config.brief ?? null,
    brain: config.brain,
    // Wave 3: capture settings (no secret: capture secrets are per install,
    // hashed, and never part of config) and the Insights sources.
    capture: config.capture,
    // Overhaul W3-H: session retention (days; 0 = keep forever).
    retention: config.retention,
    // Optional built-in apps (apps.money). Booleans only; read at start-up.
    apps: config.apps,
    // S5: sign-in cookie lifetime in days (0 = session cookie). No secret.
    auth: config.auth,
    insights: config.insights,
    // Wave 4: the repos the Command Centre's sync card reads (paths only).
    sync: config.sync,
    // Wave 5: work schedule, calendar MCP (names only) and the usage budget.
    schedule: config.schedule,
    calendar: config.calendar ?? null,
    budget: config.budget,
    // Wave 6: the Health probe list and the CLI panel settings (no secrets).
    health: config.health,
    cliPanel: config.cliPanel,
    // Wave 7: the digests' folder and Slack read source (names only, no secret).
    digests: config.digests,
    needsSetup,
  };
}

export function createApp(opts: CreateAppOptions): AppContext {
  const { config, paths } = opts;
  const token = ensureToken(paths.token);

  // Merge stored API-key secrets (secrets.json, mode 0600) into the in-memory
  // provider config so adapters can use them. Secrets never live in config.json
  // and are never returned to the browser (the API reports only a masked flag).
  applySecretsToConfig(config, paths.secretsJson);

  // Fix round F1 (m1): ONE live secret list for every redactor in the app.
  // It used to be a boot-time snapshot ([token] in most stores, token +
  // provider keys for builds), so a key saved in Settings afterwards — or any
  // MCP secret-ref value — was never scrubbed. `liveSecrets` is a single
  // shared array that every store holds by reference; allSecrets() refreshes
  // it IN PLACE from the 0600 secrets store (re-read only when its mtime
  // changes) plus the in-memory provider keys. It runs on every /api request,
  // at each CLI turn / build run (they take the function), and at boot.
  const liveSecrets: string[] = [token];
  let secretsStamp = "";
  const allSecrets = (): string[] => {
    // Time, size and file identity: every write replaces the file (a new
    // inode), so a second write inside one tick of a coarse clock still shows.
    let mtime = "-1";
    try {
      const st = fs.statSync(paths.secretsJson);
      mtime = `${st.mtimeMs}:${st.size}:${st.ino}`;
    } catch {
      /* no secrets file yet */
    }
    const inline = Object.values(config.providers).flatMap((p) => (p.apiKey ? [p.apiKey] : []));
    const stamp = `${mtime}|${inline.length}|${inline.join("\u0000").length}`;
    if (stamp === secretsStamp) return liveSecrets;
    secretsStamp = stamp;
    // Pasted Bedrock access keys and API keys are scrubbed like every other secret.
    const stored = Object.values(readSecrets(paths.secretsJson)).flatMap((s) => [...(s.apiKey ? [s.apiKey] : []), ...bedrockSecretValues(s.bedrock)]);
    const refs = Object.values(readSecretRefs(paths.secretsJson));
    const next = [...new Set([token, ...inline, ...stored, ...refs].filter((v) => typeof v === "string" && v.length >= 4))];
    liveSecrets.splice(0, liveSecrets.length, ...next);
    return liveSecrets;
  };
  /**
   * After a route wrote the secrets store: re-read it now, whatever the
   * file's time says. Two writes inside one tick of the file system's clock
   * carry the same mtime, and the second key would stay out of the scrub
   * list until some later write.
   */
  const refreshSecrets = (): string[] => {
    secretsStamp = "";
    return allSecrets();
  };
  allSecrets();

  // Persist a slice of settings changed by a dedicated route (agent-CLI
  // settings, the kill switch) WITHOUT the in-memory API keys, which are merged
  // in from the 0600 secret store and must never reach config.json.
  const persistConfigPatch = (patch: Partial<Config>): void => {
    const onDisk = structuredClone(config);
    for (const p of Object.values(onDisk.providers)) delete p.apiKey;
    writeConfigAtomic(paths.configJson, { ...onDisk, ...patch });
  };
  // Phase 3 item 5: the global kill switch, read live everywhere it applies.
  const killSwitchOn = (): boolean => config.killSwitch === true;
  // Review round 1: an unreviewed or edited skill file is skipped at injection
  // and reported (once per name + content) on the server log.
  const skillLog = (msg: string): void => console.warn(msg);
  // Fix round F1 (M3): the OS sandbox for build setup/verify (bwrap when installed).
  const sandboxInfo = opts.sandbox ?? (() => detectSandbox());

  // Phase 3 item 4: the agent CLIs (claude / antigravity / codex / kiro-cli). Their
  // settings (binary override, engine toggle) live in config.cliTools and are
  // persisted on their own route WITHOUT the in-memory API keys (which are
  // merged in from the 0600 secret store and must never reach config.json).
  // The app never handles a login for these CLIs — it runs the user's own.
  const cli = createCli({
    config,
    persist: (cliTools, providers) => {
      // W1-B: the chat toggle adds / removes a provider entry; the in-memory
      // providers carry API keys merged from the 0600 secret store, so strip
      // them before anything reaches config.json.
      if (!providers) return persistConfigPatch({ cliTools });
      const onDisk = structuredClone(providers);
      for (const p of Object.values(onDisk)) delete p.apiKey;
      persistConfigPatch({ cliTools, providers: onDisk });
    },
    // W1-B: the user's kiro agents (names only) for "Use my own agents & plugins".
    ...(opts.kiroAgentsDir !== undefined ? { kiroAgentsDir: opts.kiroAgentsDir } : {}),
    ...(opts.cliBaseEnv ? { baseEnv: opts.cliBaseEnv } : {}),
    // m1/M5: the LIVE secret list, refreshed on every CLI turn / build run.
    secrets: allSecrets,
    // M5: a path-scoped chat CLI (kiro) is denied the data home.
    dataHome: paths.home,
    // Item 8: enabled Settings > MCP servers for CLIs that take an MCP config
    // file (claude). Resolved lazily (the manager is built below, once the
    // tool registry exists); the provider narrows chat to the agent's allow list.
    mcp: {
      chat: () => mcp.manager.resolved({ enabledOnly: true }),
      builds: () => mcp.manager.resolved({ enabledOnly: true, buildsOnly: true }),
    },
  });

  // S7: the setup wizard's state (<home>/setup.json) and per-step status.
  // `log` is declared further down; these closures only call it per request.
  const setup = createSetup({
    config,
    file: paths.setupJson,
    probeClis: () => Promise.all(CLI_IDS.map((id) => cli.status(id))),
    log: (m) => log(m),
  });

  // The single provider-construction boundary. Overridable in tests so the
  // Bedrock AWS SDK calls can be mocked with a fake (no real creds / network).
  const providerFactory =
    opts.providerFactory ??
    ((pc: ProviderConfig, name: string) =>
      pc.type === "cli"
        ? cli.provider(pc)
        : // A Bedrock provider reads its pasted keys / API key from the secrets store each time it builds a client.
          createProviderFromConfig(pc, { bedrockCredentials: () => readSecrets(paths.secretsJson)[name]?.bedrock }));
  // Wave 5 review (M2): every provider the server builds is wrapped ONCE in
  // the metering decorator (server/usage/ledger.ts): it asks the usage
  // budget before every model round, holds a reserved estimate while the
  // round runs, and appends each round's usage to <home>/usage-ledger.jsonl,
  // which is what the budget sums. `what` says which kind of call it is.
  // `log` is declared further down; these closures only call it later.
  // Re-review M2-bis: the ledger keeps a monotonic floor and an HMAC'd
  // checkpoint, keyed by a per-install secret ref in secrets.json (created
  // here, at boot, so no build is running when secrets.json is written).
  const checkpointKey = usageCheckpointKey(paths.secretsJson);
  const usageLedger = new UsageLedger(paths.usageLedgerJsonl, {
    log: (m: string) => log(m),
    zone: () => zoneOf(config.timezone),
    checkpoint: new UsageCheckpoint(paths.usageCheckpointJson, () => checkpointKey),
  });
  const budget = createBudget({ config, ledger: usageLedger, log: (m: string) => log(m) });
  const makeProvider = (name: string, what: MeteredCall = "chat"): Provider => {
    const pc = providerConfigOf(config, name);
    if (!pc) throw new Error(`no provider configured (unknown provider "${name}")`);
    return meterProvider(providerFactory(pc, name), {
      what,
      ledger: usageLedger,
      budget,
      prices: () => config.modelPrices,
      estimateUsd: () => config.budget.reserveUsd,
    });
  };
  // Resolve once so every loadAgents call in this app uses the same source set.
  const loadAgentsOpts = {
    agentsDir: paths.agentsDir,
    ...(opts.kiroAgentsDir !== undefined ? { kiroDir: opts.kiroAgentsDir } : {}),
  };

  const allowedOrigins =
    opts.allowedOrigins ?? buildAllowedOrigins(config.bindHost, config.port, config.allowRemote);

  const registry = createDefaultRegistry();
  // Wave 2 review (MAJOR 3): the read-only hint a CONNECTED MCP server
  // declared for a tool, for the Morning brief's mail-tool allowlist on save.
  const readHintOf: ReadHintLookup = (server, tool) => registry.get(`mcp__${server}__${tool}`)?.annotations?.readOnlyHint;
  // Phase 3 item 8: the MCP manager behind Settings > MCP. Server records hold
  // only `secret://` refs; values live in the 0600 secrets store. Enabled
  // servers register `mcp__<id>__<tool>` tools into the shared registry; which
  // agent may use them is the per-agent allow list enforced in runChat.
  // createApp never launches a server: main() / the e2e boot call
  // mcp.connectEnabled() once listening.
  const mcp = createMcp({
    file: paths.mcpServersJson,
    secretsFile: paths.secretsJson,
    registry,
    secrets: liveSecrets,
    // S6: Settings > MCP shows which agents use a server and can add it to
    // the default agent (saved as a user agent, so it survives a restart).
    agents: { list: () => loadAgents(loadAgentsOpts), save: (spec) => saveUserAgent(paths.agentsDir, spec) },
    // Undefined = the OS home (createMcp's default); null = import off.
    ...(opts.mcpImportHome !== undefined
      ? { importHome: () => opts.mcpImportHome ?? null }
      : opts.kiroAgentsDir === null
        ? { importHome: () => null }
        : {}),
    workspaceRoots: () => config.workspaceRoots,
    // Wave 9b: read at request time; `plugins` is created below and loaded at boot.
    descriptions: () => plugins.mcpDescriptions(log),
  });
  const sessions = new SessionStore(paths.sessionsDir);
  // Wave 5 (#17): the monthly usage budget (built with makeProvider above),
  // read live from config.budget. `budgetGate` is asked before every metered
  // call starts (see server/usage/budget.ts); the decorator asks again
  // before every model round.
  const budgetGate = (what: MeteredCall) => (model?: string) => budget.gate({ what, ...(model !== undefined ? { model } : {}) });
  // Wave 5 (#14): long-term memory in <home>/memory.db, one store for the
  // Memory view and the `memory` tool. Opened lazily on first use, so a Node
  // without node:sqlite only loses this feature. Secrets are redacted with
  // the live list on every write; the old note folder is imported once.
  const memoryStore = new MemoryStore(paths.memoryDb, { secrets: allSecrets, legacyDir: paths.memoryDir, log: (m: string) => log(m) });
  const yolo = new YoloController();
  // Wave 2: the configured Slack send target counts as a sending tool (read
  // live, so a Settings edit applies at once); name-based detection applies
  // to every other tool. A sending tool always needs a human (outbound.ts).
  const outboundTools = (): string[] => (config.brief?.slack ? [`mcp__${config.brief.slack.server}__${config.brief.slack.tool}`] : []);
  const engine = new ApprovalEngine({
    auditLogPath: paths.auditLog,
    yolo,
    // Review round 2: a shell command naming the data home is denied too.
    denylistOptions: { tokenPath: paths.token, dataHome: paths.home },
    outboundTools,
  });
  const hub = new ChatHub();
  const waiter = new ApprovalWaiter();
  const activeChats = new Map<string, { controller: AbortController; done: Promise<void> }>();
  let closing = false;
  // Tool names the user has "Approved for session", keyed by session id. Passed
  // into runChat so an approve-session grant persists across a session's sends.
  const sessionTrust = new Map<string, Set<string>>();
  const plugins = new PluginRegistry();
  // Money, the optional built-in bank and budget app (docs/MONEY.md). Excluded
  // unless config apps.money is true (read at start-up). Registered before the
  // home loader so an old <home>/plugins/money copy is skipped and never
  // imported; its data stays in <home>/money.
  const money = config.apps?.money ? createBuiltinMoney(paths.home) : undefined;
  if (money) plugins.register(money.plugin);
  // Wave 1 (F1): plugins from <home>/plugins. Loading is async (ES module
  // import); the router looks plugins up per request, so ones that finish
  // loading after createApp returns are still served. Never rejects.
  const log = opts.log ?? ((m: string) => console.warn(m));
  const pluginsReady = loadHomePlugins(paths.pluginsDir, plugins, log).catch((err: unknown): LoadReport => {
    log(`[vault-studio] plugin rejected: <all>: the loader failed: ${(err as Error).message}`);
    return { loaded: [], rejected: [] };
  });
  // Review m3: one window per server process for intro.runAutomations.
  const introGate = new IntroAutomationGate();

  // Review round 2: file-writing tools may never write the data home's guarded
  // files (settings, secrets, token, agents, lessons, skills, skills manifest),
  // even when a workspace root contains the data home, in any approval mode.
  // Wave 3: nor the capture store (install hashes, events). (Not in the build
  // tamper guard: the server itself writes it while a build runs, e.g. ingest
  // appends events.) userscripts/ is in DATA_HOME_FILES since review M2.
  // Wave 4: nor the runs ledger (it names the files the artifacts panel may
  // open) or the pipeline trace (the pick agent's record). Like capture, the
  // server writes both while a build may be running, so they are kept out of
  // the build tamper guard; commands.json and presets.json ARE in it.
  // S4: the artifacts log (CLI saves) is protected the same way, for the same reason.
  // S7: setup.json too (server-written; an agent must not mark setup finished or a provider tested).
  // The home the folder safety rules use (see CreateAppOptions.guardHome).
  const guardHome = opts.guardHome ?? opts.userHome;
  const sandbox = new Sandbox(config.workspaceRoots, {
    protectedPaths: [...protectedDataHomePaths(paths.home), paths.captureDir, paths.runsJsonl, paths.artifactsJsonl, paths.pipelineTraceJsonl, paths.devicesJson, paths.setupJson],
    // S5 (gap 4): the agent's READ path refuses what the Files view refuses
    // (credential folders, data-home guarded files, home dot entries) — one
    // helper, server/fs-deny.ts. devices.json is in both lists.
    deny: createFsDeny({ dataHome: paths.home, userHome: guardHome }),
  });
  // S2: the rules a NEW workspace root must pass (Settings > Folders and the
  // full settings save): not /, not the home or above it, no credential or
  // hidden home folder. The sandbox above is swapped live by setRoots.
  const rootRules = folderGuard(paths.home, guardHome);
  // Build a tool context. `allowSpawn` wires the spawn_subagent tool to a real
  // child run; a spawned child gets a context WITHOUT spawn so a subagent
  // cannot recursively spawn further agents (prevents unbounded fan-out).
  const makeToolCtx = (allowSpawn: boolean): ToolContext => {
    const ctx: ToolContext = {
      sandbox,
      memoryDir: paths.memoryDir,
      memory: memoryStore,
      // Wave 5 review (M1): only the interactive chat context may write
      // memory (a human approves each write there); subagents, automations,
      // the brief, the Calendar and builds get the unattended context.
      memoryWrites: allowSpawn ? "interactive" : "deny",
      todos: { items: [] },
      // Fix2 (review W1 MAJOR 2): the shell tool's scratch HOME, and its bwrap
      // masks (credential folders + the data home) when bwrap is installed.
      shellIsolation: { dataHome: paths.home, ...(guardHome !== undefined ? { userHome: guardHome } : {}), sandbox: sandboxInfo },
    };
    if (allowSpawn) {
      ctx.spawnSubagent = async (agentName: string, prompt: string, scope?: DelegationScope): Promise<string> => {
        if (!scope) return "subagent refused: missing parent permission scope";
        if (scope.signal?.aborted) return "subagent cancelled";
        const all = loadAgents(loadAgentsOpts);
        const child = all.find((a) => a.name === agentName);
        if (!child) return `unknown agent: ${agentName}`;
        const childRun = deriveChildRun(scope, child);
        const childProviderName = resolveProviderName(config, child.provider);
        if (providerConfigOf(config, childProviderName)?.type === "cli") {
          return `subagent refused: external agent CLI \"${childProviderName}\" controls its own tools and cannot inherit the parent's permission ceiling`;
        }
        const childModel = child.model ?? config.defaultModel ?? "";
        if (!childModel) return `no model configured for subagent "${agentName}"`;
        // Wave 5 (#17): a subagent is another metered run.
        const gate = budget.gate({ what: "subagent", model: childModel });
        if (gate.blocked) return gate.message;
        const childProvider = makeProvider(childProviderName, "subagent");
        let out = "";
        for await (const ev of runChat({
          provider: childProvider,
          registry,
          engine,
          toolCtx: makeToolCtx(false),
          agent: childRun.agent,
          model: childModel,
          messages: [{ role: "user", content: prompt }],
          approvalMode: childRun.approvalMode,
          signal: childRun.signal,
          deadlineAt: childRun.deadlineAt,
          delegated: true,
        })) {
          if (ev.type === "text") out += ev.delta;
          else if (ev.type === "error") return `subagent failed: ${ev.message}`;
        }
        return out.trim();
      };
    }
    return ctx;
  };
  const baseToolCtx: ToolContext = makeToolCtx(true);

  // The learning system's observation store (item 2): one row per tool round,
  // captured INSIDE the agent loop (consumeChatRun's `observe` hook below), not
  // from a shell hook. args/result are redacted + size-capped before they reach
  // disk, the JSONL file is size-capped with one rotated generation, and the
  // login token is passed as an extra literal secret so it is scrubbed from any
  // captured arg. The read/clear routes reuse the token auth like the rest of /api.
  // Built BEFORE lessons so the lesson-health read (item 6) can correlate a
  // lesson's applications with the corrections that followed them.
  const observations = createObservations({ observationsFile: paths.observationsJson, secrets: liveSecrets });

  // The learning system's lesson store (project-scoped, under the data home).
  // The login token is passed as an extra literal secret so it is scrubbed from
  // lesson text on write; lesson routes reuse the token auth like the rest of
  // /api (no separate credential). Built BEFORE automations so the automation
  // runner can re-inject lessons into unattended runs too (item 3). It also owns
  // the lesson-application log (item 6): markApplied records which lesson was
  // applied in which session, which the health read joins against observations.
  const lessons = createLessons({
    lessonsFile: paths.lessonsJson,
    applicationsFile: paths.lessonApplicationsJson,
    observations: observations.store,
    secrets: liveSecrets,
  });

  // Automations (scheduled jobs + webhooks). They run UNATTENDED, so they use a
  // dedicated ApprovalEngine built with a DORMANT YoloController that is never
  // activated: a globally-active interactive YOLO grant must never cause an
  // automation to auto-approve (YOLO is not allowed for automations). The
  // automation tool context has NO spawn_subagent (automations do not fan out).
  const automationEngine = new ApprovalEngine({
    auditLogPath: paths.auditLog,
    yolo: new YoloController(),
    denylistOptions: { tokenPath: paths.token, dataHome: paths.home },
    outboundTools,
  });
  // Wave 2 (#3): the Morning brief. Its run reads mail through the configured
  // mail MCP (decided by the yolo-free automations engine above) and offers
  // the triage model no tools; its "Send to Slack" waits on the SAME human
  // approval route as chat (POST /api/approvals/:id). See server/brief/api.ts.
  // Where an MCP server stands, for the Morning brief and the Calendar
  // ("is the server enabled and connected?").
  const serverState = (id: string): ServerState => {
    const s = mcp.manager.get(id);
    if (s) return { managed: true, enabled: s.enabled, connected: s.status.connected };
    // An mcp.json server (connected at boot, no Settings record): live if it registered tools.
    return { managed: false, enabled: true, connected: registry.names().some((n) => n.startsWith(`mcp__${id}__`)) };
  };
  // Daily brief: the calendar, Slack and task sources are built once the
  // calendar and digests exist (below); a run before then reads mail only.
  let dailySources: DailySources | undefined;
  const brief = createBrief({
    config,
    briefsDir: paths.briefsDir,
    registry,
    serverState,
    engine: automationEngine,
    makeProvider: (n) => makeProvider(n, "brief-triage"),
    approvals: waiter,
    broadcast: (session, ev) => hub.broadcast(session, ev),
    toolCtx: makeToolCtx(false),
    secrets: allSecrets,
    log,
    daily: { gather: (date, ctx) => (dailySources ? dailySources.gather(date, ctx) : Promise.resolve({ banners: [] })) },
    appUrl: () => (config.port ? `http://127.0.0.1:${config.port}/?view=brief` : undefined),
  });
  // Wave 7 (#16): the five digest automations. Reads go through the same
  // yolo-free engine and read-only allowlist as the brief; nothing sends;
  // each model call is metered as "digest" and asks the budget first.
  const digests = createDigests({
    config,
    dataHome: paths.home,
    registry,
    serverState,
    engine: automationEngine,
    makeProvider: (n) => makeProvider(n, "digest"),
    sessions,
    toolCtx: makeToolCtx(false),
    secrets: allSecrets,
    budgetGate: budgetGate("digest"),
    log,
    ...(opts.clock ? { now: opts.clock } : {}),
  });
  const automations = createAutomations({
    config,
    automationsFile: paths.automationsJson,
    sessions,
    registry,
    engine: automationEngine,
    toolCtx: makeToolCtx(false),
    makeProvider: (n) => makeProvider(n, "automation"),
    loadAgentsOpts,
    broadcast: (session, ev) => hub.broadcast(session, ev),
    // Item 3: unattended runs get the same lesson re-injection an interactive
    // turn does (same store), so a learned lesson shapes automation prompts too.
    lessons: lessons.store,
    // VS-M6: accepted skills join an unattended run's prompt too, but only
    // because that run also gets lessons (the runner calls this inside its
    // lesson-injection guard). The kill switch already refuses every run;
    // the check here keeps the rule explicit.
    skills: () =>
      killSwitchOn()
        ? ""
        : buildSkillInjection(paths.skillsDir, paths.skillsManifestJson, { redact: { secrets: allSecrets }, log: skillLog }).block,
    // Item 5: the kill switch pauses every automation run (423 on refusal),
    // and the `self-build` job type drains a build project's backlog. Both
    // closures resolve `builds` / `backlog` lazily (they are built below).
    paused: killSwitchOn,
    selfBuild: {
      hasProject: (id) => builds.store.getProject(id) !== undefined,
      run: (projectId) => backlog.selfBuild(projectId),
      buildStatus: (id) => builds.store.get(id)?.status,
    },
    // Fix round F1 (M3): enabling a self-build job on a host without bwrap needs an acknowledgement.
    sandboxMode: () => sandboxInfo().mode,
    // Round S1 (A2): an unattended run's saved error is scrubbed with the live list.
    secrets: allSecrets,
    // Wave 2 (#3): the `morning-brief` job type (template "Morning brief").
    morningBrief: { run: (ctx) => brief.run(ctx) },
    // Wave 7 (#16): the `digest` job type (the five digest templates).
    digests: { run: (id, ctx) => digests.run(id, ctx) },
    // Wave 5 (#17): every automation run asks the budget first.
    budgetGate: budgetGate("automation"),
  });
  // Daily brief: catch up a missed slot and retry a summary held on a sign-in.
  // Built here, started only by a caller that binds a port (like the scheduler).
  const briefKeeper = createKeeper({
    listJobs: () => automations.store.listJobs(),
    listRuns: (id) => automations.store.listRuns("job", id),
    runJobNow: (id) => automations.runJobNow(id),
    hasBrief: (date) => brief.store.get(date) !== undefined,
    hold: (date) => brief.holds.get(date),
    today: () => todayInZone(new Date(), config.timezone),
    log,
  });

  // The learning system's EVOLVE feature (item 4): a scheduled-job (reusing the
  // automations Scheduler, created DISABLED) plus a manual "Evolve now" that
  // clusters observations/lessons into PROPOSED lessons/skills in a staging area
  // under the data home. A scheduled/unattended run writes ONLY to staging; the
  // live lesson store is written solely when a human Accepts a proposal (its
  // route calls lessons.store.create). No LLM is required — the clustering is
  // deterministic — and the login token is scrubbed from proposal text on write.
  const evolve = createEvolve({
    evolveFile: paths.evolveJson,
    stagingDir: paths.evolveStagingDir,
    skillsDir: paths.skillsDir,
    skillsManifestJson: paths.skillsManifestJson,
    lessons: lessons.store,
    observations: observations.store,
    secrets: liveSecrets,
    paused: killSwitchOn,
  });

  // The learning system's USAGE / COST report (item 8): read-only aggregation of
  // the token-usage records already persisted on assistant turns, grouped per
  // session / agent / model / provider / day. It writes nothing. Prices are read
  // fresh per request from the in-memory config (applied in place without a
  // restart), so a per-model price edited in Settings is reflected at once; with
  // no price configured the report shows token counts only and no cost.
  const usage = createUsage({
    sessions,
    prices: () => config.modelPrices,
    // Overhaul W1-A: the ledger's models feed the unpriced list, and a price
    // import is persisted (without API keys) then applied in place.
    ledger: usageLedger,
    savePrices: (modelPrices) => {
      persistConfigPatch({ modelPrices });
      config.modelPrices = modelPrices;
    },
    log,
  });

  // Phase 3: the CI BUILD engine (item 2). Each build gets its own git worktree
  // under <home>/builds on branch vs-build/<id>; the runner moves the state
  // machine, commits, runs the project's verify argv (no shell, timeout,
  // scrubbed env, redacted output) and only merges into the base checkout on a
  // human Accept when that checkout is clean. A project's repo must lie under
  // a configured workspace root. The login token and provider keys are
  // scrubbed from every record, timeline line and error — through the LIVE
  // list (fix round F1, m1), so a key saved after boot is scrubbed too.
  const buildSecrets = liveSecrets;
  // Item 3: the Strands engine is the default. Its model is resolved from
  // Settings on EVERY call (default provider + default model, through the same
  // makeProvider as chat, so Bedrock profile/region/role apply), so a Settings
  // edit takes effect without a restart. The SDK itself is lazy-imported on
  // first preflight/run, so a broken install cannot stop the server starting.
  const defaultBuildEngines: BuildEngine[] = [
    createStrandsEngine({
      resolveModel: () => {
        const providerName = resolveProviderName(config);
        const pc = providerConfigOf(config, providerName);
        return {
          providerName,
          providerType: pc?.type ?? "unknown",
          ...(config.defaultModel ? { modelId: config.defaultModel } : {}),
          provider: makeProvider(providerName, "build"),
        };
      },
      secrets: buildSecrets,
    }),
    // Item 4: one engine per agent CLI, each OFF until enabled in Settings
    // (its preflight refuses until then, so a queued build is never burned).
    ...cli.engines(),
  ];
  // Item 6: every build write nudges the views over the shared SSE stream on
  // the BUILD_STREAM pseudo-session. Coalesced per build (latest status wins,
  // one frame per ~150 ms) so a chatty engine's timeline cannot flood the
  // per-tab replay ring that chat sessions share.
  const buildNudges = new Map<string, { status: string; timer: ReturnType<typeof setTimeout> }>();
  const nudgeBuild = (b: Build): void => {
    const pending = buildNudges.get(b.id);
    if (pending) {
      pending.status = b.status;
      return;
    }
    const timer = setTimeout(() => {
      const latest = buildNudges.get(b.id);
      buildNudges.delete(b.id);
      if (latest) hub.broadcast(BUILD_STREAM, { type: "build", id: b.id, status: latest.status });
    }, 150);
    timer.unref?.();
    buildNudges.set(b.id, { status: b.status, timer });
  };
  const builds = createBuilds({
    buildsDir: paths.buildsDir,
    engines: opts.buildEngines ?? [...defaultBuildEngines, ...(opts.extraBuildEngines ?? [])],
    allowedRoots: () => config.workspaceRoots.map((r) => path.resolve(r)),
    secrets: buildSecrets,
    // Item 5: while the kill switch is on, queue/run are refused (423).
    killSwitch: killSwitchOn,
    onChange: (b) => nudgeBuild(b),
    // Fix round F1 (C1/M3): the data home's settings/secrets are tamper-guarded
    // around every model-driven step and hidden inside bwrap.
    dataHome: paths.home,
    sandbox: sandboxInfo,
    // Wave 5 (#17): a blocking budget refuses queue/start (402, fail-closed).
    // Review M2: with the engine's model (Strands runs on the default model)
    // or, for an engine that reports no usage, its per-run price.
    budgetGate: (engine) =>
      engine === undefined
        ? budget.gate({ what: "build" })
        : engine === "strands"
          ? budget.gate({ what: "build", ...(config.defaultModel ? { model: config.defaultModel } : { engine }) })
          : budget.gate({ what: "build", engine }),
    // Review M2: an engine that reports no usage is charged its per-run
    // price (unpriced when none is set) in the ledger when a run starts.
    // Strands is metered per model round by the decorator instead.
    onEngineRun: (engine) => {
      if (engine === "strands") return;
      const charge = config.budget.engineRunUsd[engine];
      usageLedger.append({ ts: Date.now(), what: "build", model: `engine:${engine}`, in: 0, out: 0, ...(charge !== undefined ? { costUsd: charge } : {}) });
    },
    // Wave 3 (#9): after a HUMAN Accept, register the build's install-ready
    // *.user.js files in the userscripts hub (resolved lazily; built below).
    // Wave 4 (#8): the accept is also the Pipeline's outcome record.
    onAccepted: async (b, project) => {
      try {
        pipeline.recordOutcome(b, "accepted");
      } catch (err) {
        log(`[pipeline] could not record the accept of ${b.id}: ${(err as Error).message}`);
      }
      return { userscripts: await userscripts.registerAcceptedBuild(b, project) };
    },
    onRejected: (b) => pipeline.recordOutcome(b, "rejected"),
    // S3: a removed project takes its backlog items with it (resolved lazily; built below).
    onProjectDeleted: (id) => {
      backlog.store.deleteProject(id);
    },
  });
  // Boot reaper: a build left running by a previous process can never finish,
  // so it is failed now rather than holding a review slot forever.
  const reaped = builds.runner.reapOrphans();
  if (reaped.length > 0) console.warn(`[vault-studio] reaped ${reaped.length} orphaned build(s): ${reaped.join(", ")}`);

  // Phase 3 item 5: the SELF-BUILD loop. A backlog per build project (manual
  // items, evolve suggestions a human accepts into it, and a "Vault Studio
  // itself" template the user registers with their own checkout path), drained
  // one item per pass by the `self-build` automation job (created disabled).
  // A pass only queues + starts a build with the project's chosen engine; it
  // never accepts one. The kill switch routes live here too.
  const backlog = createBacklog({
    file: paths.backlogJson,
    runner: builds.runner,
    config,
    persistKillSwitch: (engaged) => persistConfigPatch({ killSwitch: engaged }),
    evolve: evolve.store,
    secrets: buildSecrets,
  });

  // Specs (native Spec Builder): idea -> requirements/design/tasks in
  // <repoPath>/.kiro/specs/<name>/, written by the `spec` agent in a normal
  // chat session (seeded through the /chat/send path), then ONE build that
  // still waits for a human Accept. Records in <home>/specs.json.
  const specs = createSpecs({
    file: path.join(paths.home, "specs.json"),
    runner: builds.runner,
    killSwitch: backlog.killSwitch,
    createSession: (partial) => sessions.create(partial),
    startChat: (body) => startChat(body),
    broadcast: (stream, ev) => hub.broadcast(stream, ev),
    secrets: buildSecrets,
  });

  // Wave 3 (#10a/#10b): workflow capture + the CI Engine miner. The ingest
  // takes a per-install capture secret (never the UI token), is off until
  // the user opts in, and is size-capped and rate-limited. Candidates can
  // only become QUEUED backlog items; nothing here builds anything.
  const capture = createCapture({
    config,
    dir: paths.captureDir,
    backlog: { store: backlog.store, hasProject: (id) => builds.store.getProject(id) !== undefined },
    // Plain words for a candidate: one no-tools model question, metered.
    assist: createAssist({ config, makeProvider: (n) => makeProvider(n, "capture-explain"), budgetGate: budgetGate("capture-explain"), secrets: allSecrets, log }),
    desktopApp: opts.desktopApp === true,
    log,
  });

  // Wave 3 (#9): the userscripts hub. The bundled sensor is served with a
  // fresh capture secret per download; accepted builds add their scripts.
  const userscripts = createUserscripts({
    config,
    dir: paths.userscriptsDir,
    dataHome: paths.home,
    mintCaptureSecret: (label) => capture.installs.mint(label),
    rotateCaptureSecret: (id, label) => capture.installs.rotate(id, label),
    captureInstall: (id) => capture.installs.list().find((i) => i.id === id),
    ...(opts.openInBrowser ? { openInBrowser: opts.openInBrowser } : {}),
    desktopApp: opts.desktopApp === true,
    getBuild: (id) => builds.store.get(id),
    getProject: (id) => builds.store.getProject(id),
    // Review 2 (MAJOR 1): every name this server answers on, so no script
    // the hub serves can @match or @connect it.
    selfHosts: () => {
      const out = new Set<string>([config.bindHost.toLowerCase().replace(/^\[|\]$/g, "")]);
      for (const o of [...allowedOrigins, ...(opts.publicUrl ? [opts.publicUrl] : [])]) {
        try {
          out.add(new URL(o).hostname.toLowerCase().replace(/^\[|\]$/g, ""));
        } catch {
          /* not an origin */
        }
      }
      return [...out].filter(Boolean);
    },
    log,
  });

  // Wave 3 (#11): Insights over the user's own assistant histories (read-only,
  // bounded). "Save as skill" only stages an evolve proposal.
  const insights = createInsights({
    config,
    ...(opts.historyHome !== undefined ? { historyHome: opts.historyHome } : {}),
    evolve: evolve.store,
    log,
  });

  // Wave 5 (#12): Sessions, AI time from the same histories Insights reads
  // (bounded head + tail reads, read-only), split by the work schedule.
  const sessionsHistory = createSessionsHistory({
    config,
    ...(opts.historyHome !== undefined ? { historyHome: opts.historyHome } : {}),
    log,
  });

  // Wave 5 (#13): the Calendar, read through the configured calendar MCP
  // (allowlisted read tool only), and its no-tools meeting brief. See
  // server/calendar/api.ts for the security decisions.
  const calendar = createCalendar({
    config,
    registry,
    serverState,
    makeProvider: (n) => makeProvider(n, "meeting-brief"),
    toolCtx: makeToolCtx(false),
    briefsFile: paths.meetingBriefsJson,
    secrets: allSecrets,
    budgetGate: budgetGate("meeting-brief"),
    log,
  });
  // Calendar Hub: a local event store fed read-only by MCP, ICS, roster,
  // tracked-list and site-rhythm sources. See server/calendar-hub/api.ts.
  const calendarHub = createCalendarHub({
    config,
    paths,
    calendar,
    secretsFile: paths.secretsJson,
    secrets: allSecrets,
    persist: (h) => persistConfigPatch({ calendarHub: h }),
    broadcast: (stream, ev) => hub.broadcast(stream, ev),
    readHint: readHintOf,
    log,
    ...(opts.clock ? { now: opts.clock } : {}),
    icsAllowLoopbackHttp: opts.icsAllowLoopbackHttp === true,
    ...(opts.desktopNotifier ? { desktopNotifier: opts.desktopNotifier } : {}),
    tasks: (today, nowMs) => brief.tracker.view(today, nowMs),
    // The optional Slack reminder reuses the Daily brief's self-DM post (only ever brief.digest.channel).
    brief: { postToSelfDm: (text) => brief.postToSelfDm(text), digestTarget: () => brief.digestTarget() },
    // Drafts are written into the vault, never into the data home; an
    // optional send goes only through a human approval card on the shared
    // waiter (POST /api/approvals/:id), with brief.slack's tool and channel.
    dataHome: paths.home,
    approvals: waiter,
    sendTools: { registry, serverState, toolCtx: makeToolCtx(false) },
  });
  dailySources = createDailySources({
    config,
    engine: automationEngine,
    calendar,
    digests,
    redact: (s) => redactString(s, { secrets: secretList(allSecrets) }),
  });

  const communications = createCommunications({
    registry,
    serverState,
    toolCtx: makeToolCtx(false),
    secrets: allSecrets,
    files: {
      sources: paths.communicationsSourcesJson,
      rules: paths.communicationsRulesJson,
      previews: paths.communicationsPreviewsJson,
      drafts: paths.communicationsDraftsJson,
    },
    log,
  });
  // The optional email outbox: a local draft goes to ONE saved send tool, and
  // only through a human approval card on the shared waiter (POST
  // /api/approvals/:id). See server/communications/outbox.ts.
  const outbox = createOutbox({
    registry,
    serverState,
    toolCtx: makeToolCtx(false),
    secrets: allSecrets,
    drafts: communications.drafts,
    file: paths.communicationsOutboxJson,
    approvals: waiter,
    killSwitch: killSwitchOn,
    log,
  });

  // Wave 4 (#6): saved commands from <home>/commands.json (argv only). Every
  // run passes the INTERACTIVE engine's denylist first (it knows the token
  // file and the data home); the human's click is the approval, audited
  // fail-closed in the same audit log.
  const commands = createCommands({
    file: paths.commandsJson,
    config,
    engine,
    audit: (entry) => appendAudit(paths.auditLog, entry),
    dataHome: paths.home,
    secrets: allSecrets,
    log,
  });

  // Wave 4 (#7): preset chips, the runs ledger, session artifacts and export.
  const deck = createDeck({
    config,
    presetsFile: paths.presetsJson,
    runsFile: paths.runsJsonl,
    dataHome: paths.home,
    sessions,
    secrets: allSecrets,
    log,
  });

  // Wave 6 (#18): the Health view's read-only probes (provider, MCP, CLI, vault, disk).
  const health = createHealth({
    config,
    dataHome: paths.home,
    providerConfig: (name) => {
      const n = resolveProviderName(config, name);
      const pc = providerConfigOf(config, n);
      return pc ? { name: n, pc } : undefined;
    },
    makeProvider,
    mcp: { list: () => mcp.manager.list() },
    cli: { status: (id) => cli.status(id) },
    secrets: allSecrets,
    // Fix3 (review W2 NEW 1): the built-in "Shell isolation" row.
    shellSandbox: () => sandboxInfo().mode,
    ...(opts.healthProbeTimeoutMs !== undefined ? { timeoutMs: opts.healthProbeTimeoutMs } : {}),
    log,
  });

  // Rebase onto wave 5: a CLI panel run or a service launch that starts an
  // agent CLI makes model calls the server cannot meter, so it is gated and
  // charged exactly like a CLI build engine run (budget.engineRunUsd per run,
  // unpriced otherwise; refused in block mode unless allowUnpriced). Nothing
  // else these two run makes a model call, so nothing else is gated.
  const agentBudget = {
    gate: (engine: string) => budget.gate({ what: "cli-run", engine }),
    charge: (engine: string) => {
      const charge = config.budget.engineRunUsd[engine];
      usageLedger.append({ ts: Date.now(), what: "cli-run", model: `engine:${engine}`, in: 0, out: 0, ...(charge !== undefined ? { costUsd: charge } : {}) });
    },
  };

  // Wave 6 (#19): local companion apps from <home>/services.json (127.0.0.1
  // probe; argv launcher behind the same denylist as saved commands, the
  // human's Start click audited fail-closed in the same audit log).
  const services = createServices({
    file: paths.servicesJson,
    config,
    engine,
    audit: (entry) => appendAudit(paths.auditLog, entry),
    dataHome: paths.home,
    secrets: allSecrets,
    agentBudget,
    log,
  });

  // Desktop apps (Windows only): open Claude desktop or the Antigravity IDE, in
  // their own window or docked into the Desktop apps view. Fixed helper script,
  // the human's click audited fail-closed in the same audit log.
  const desktopApps = createDesktopApps({ audit: (entry) => appendAudit(paths.auditLog, entry), log });

  /**
   * Save Home settings (the keys in HOME_KEYS) with the validation of POST
   * /api/config/home: zod, then only problems this save adds (the vault
   * containment rule, the read-only mail and calendar tools). Used by that
   * route and by Inbox set up.
   */
  function saveHomeSettings(body: unknown): { ok: true } | { ok: false; error: string } {
    if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, error: "expected a JSON object" };
    const { providers: _p, ...current } = config;
    const picked = Object.fromEntries(HOME_KEYS.filter((k) => k in body).map((k) => [k, (body as Record<string, unknown>)[k]]));
    // providers are re-attached from the live config (with secrets stripped
    // below) so this save never touches them.
    const parsed = ConfigSchema.safeParse({ ...current, providers: {}, ...picked });
    if (!parsed.success) return { ok: false, error: parsed.error.message };
    const next: Config = { ...parsed.data, providers: config.providers };
    // S2: refused only for a problem this save adds (see POST /api/config).
    const vaultProblem = newHomeSettingsProblem(next, config, readHintOf, paths.home);
    if (vaultProblem) return { ok: false, error: vaultProblem };
    try {
      // Never write an apiKey to config.json: keys live in secrets.json and
      // applySecretsToConfig re-merges them into the in-memory copy. A key
      // that is only INLINE (a hand-edited config.json) is moved into the
      // secret store first, as POST /api/config does, so this save never
      // loses it.
      const stored = readSecrets(paths.secretsJson);
      for (const [n, p] of Object.entries(next.providers)) {
        if (p.apiKey && stored[n]?.apiKey !== p.apiKey) setProviderApiKey(paths.secretsJson, n, p.apiKey);
      }
      const onDisk: Config = {
        ...next,
        providers: Object.fromEntries(Object.entries(next.providers).map(([n, p]) => {
          const { apiKey: _k, ...rest } = p;
          return [n, rest];
        })),
      };
      const persisted = writeConfigAtomic(paths.configJson, onDisk);
      applyConfigInPlace(config, persisted);
      applySecretsToConfig(config, paths.secretsJson);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  // Inbox set up: one click per step (the vault, the brief's schedule), from this computer only.
  const inboxSetup = createInboxSetup({
    config,
    saveHome: saveHomeSettings,
    automations: { listJobs: () => automations.store.listJobs(), putJob: (j) => automations.store.putJob(j), invalidate: (id) => automations.scheduler.invalidate(id) },
    paused: killSwitchOn,
    audit: (entry) => appendAudit(paths.auditLog, entry),
    secrets: allSecrets,
    log,
    ...(opts.clock ? { now: opts.clock } : {}),
  });

  // Edition 3 (package A): the Slacker tab — an external site reverse-
  // engineering CLI, run one prompt at a time (stdin, argv-only spawn, own
  // process group, audited fail-closed). config.slacker persisted WITHOUT the
  // in-memory API keys; its env values live in the 0600 secrets store.
  const slacker = createSlacker({
    config,
    dataHome: paths.home,
    secretsFile: paths.secretsJson,
    secrets: allSecrets,
    persist: (s) => persistConfigPatch({ slacker: s }),
    audit: (entry) => appendAudit(paths.auditLog, entry),
    // Settings > MCP's own create: the server is added DISABLED.
    mcpCreate: (input) => mcp.manager.create(input),
    // Read at request time; `plugins` loads at boot.
    presets: () => plugins.slackerPresets(log),
    ...(opts.userHome !== undefined ? { userHome: opts.userHome } : {}),
    ...(opts.slackerTimeoutMs !== undefined ? { timeoutMs: opts.slackerTimeoutMs } : {}),
    log,
  });
  // Chat can start a Site Decoder run (approval card first; see tools/builtins/site-decoder.ts).
  registry.register(createSiteDecoderTool((body, signal) => slacker.runForChat(body, signal)));

  // Wave 6 (#20): the CLI panel (argv runs; a shell string only with its own per-run approval).
  // S4: every Save is appended to the artifacts log, for the Artifacts view.
  const artifactLog = new ArtifactLog(paths.artifactsJsonl, allSecrets);
  const cliRun = createCliRun({
    config,
    engine,
    audit: (entry) => appendAudit(paths.auditLog, entry),
    dataHome: paths.home,
    secrets: allSecrets,
    agentBudget,
    ...(opts.cliApprovalTtlMs !== undefined ? { approvalTtlMs: opts.cliApprovalTtlMs } : {}),
    onSaved: (saved) => artifactLog.append(saved),
    log,
  });

  // Wave 4 (#8): the Pipeline snapshot and the read-only pick-next agent. Its
  // model is the Settings default (provider + model), resolved per pick.
  const pipeline = createPipeline({
    config,
    traceFile: paths.pipelineTraceJsonl,
    capture,
    backlog: { list: () => backlog.store.list(), pin: (id) => backlog.store.pin(id) },
    builds: { list: () => builds.store.list(), pendingReviewCap: () => builds.runner.pendingReviewCap, hasProjects: () => builds.store.listProjects().length > 0 },
    resolveModel: () => {
      const providerName = resolveProviderName(config);
      const pc = providerConfigOf(config, providerName);
      if (!pc) return { error: "no provider is configured (Settings → Providers)" };
      // Security: an agent-CLI provider runs tools INSIDE the CLI, out of the
      // server's reach, so the "only two tools" promise could not be kept.
      // Review m2: an ALLOWLIST of plain API provider types, so a provider
      // type added later is refused until someone decides it is safe here.
      if (!PICK_PROVIDER_TYPES.includes(pc.type)) return { error: `the pick agent needs a plain API provider (${PICK_PROVIDER_TYPES.join(", ")}), not "${pc.type}"; an agent CLI runs its own tools` };
      if (!config.defaultModel) return { error: "no default model is set (Settings → Providers), so the pick agent has no model to ask" };
      return { provider: makeProvider(providerName, "pipeline-pick"), providerName, model: config.defaultModel };
    },
    secrets: allSecrets,
    ...(opts.pickTimeoutMs !== undefined ? { pickTimeoutMs: opts.pickTimeoutMs } : {}),
    budgetGate: budgetGate("pipeline-pick"),
    log,
  });

  // Wave 4 (#6): the Command Centre's operating picture over every store above.
  const commandCentre = createCommandCentre({
    config,
    builds: { list: () => builds.store.list(), pendingReviewCap: () => builds.runner.pendingReviewCap },
    backlog: { list: () => backlog.store.list() },
    mcp: { list: () => mcp.manager.list() },
    automations: {
      jobs: () => automations.store.listJobs(),
      lastRun: (id) => automations.store.listRuns("job", id)[0],
      nextRun: (id) => automations.store.getNextRun(id),
    },
    briefs: { dates: () => brief.store.dates() },
    commands: { list: () => commands.load().entries.map((e) => e.view) },
    plugins: () => plugins.commandCentreDomains(log),
    // Edition 3 (package C): the services card; (package B) the jarvis card.
    // `jarvis` is created further down; this closure only runs on a request,
    // by which time it exists.
    services: { list: () => services.list() },
    jarvisSummary: () => jarvis.cardSummary(),
    // The workflow recorder on the hub: off / waiting / recording / patterns found.
    recorderSummary: () => {
      const v = capture.pipelineView();
      return { enabled: v.enabled, events: v.events, sensors: v.sensors, newestTs: v.newestTs, lastReceivedAt: v.lastReceivedAt, candidates: v.candidates };
    },
    log,
  });

  // The learning system's SESSION LIFECYCLE (item 5). On session end — an
  // explicit close (POST /api/sessions/:id/end) OR an idle timeout armed by chat
  // activity — it extracts LOW-confidence candidate lessons from that session's
  // correction observations (the same deterministic clusterer the evolve step
  // uses, de-duped against live lessons so it is idempotent). On session start
  // it loads the project's lessons. The login token is scrubbed from any
  // extracted lesson text. Its idle timers are unref'd and are cleared on
  // shutdown (main()/e2e call `.stop()`), so nothing hangs.
  const sessionLifecycle = new SessionLifecycle({
    lessons: lessons.store,
    observations: observations.store,
    secrets: liveSecrets,
  });

  const app = express();

  // The webhook trigger authenticates with its OWN bearer secret, not the token,
  // so it is mounted on the app BEFORE the token-gated /api router (otherwise
  // requireAuth would reject it). It is ALSO mounted before the app-wide 8 MB
  // JSON parser: the route carries its own 64 KB express.json, which must run
  // first so an oversized webhook body is refused with 413 rather than being
  // buffered and parsed under the much larger app-wide limit. The server still
  // binds to loopback only.
  automations.registerWebhookRoute(app);

  // Wave 3 (#10a): the capture ingest, for the same two reasons as the
  // webhook: its own credential (a per-install capture secret) and its own
  // 256 KB body parser, which must run before the app-wide 8 MB one.
  capture.registerIngestRoute(app);
  // Sensor install links: opened in a browser that is not signed in, so they
  // sit before the token-gated /api router. GET only; the link code is the
  // credential and only fetches the sensor (server/capture/install-links.ts).
  userscripts.registerPublicRoutes(app);

  app.use(express.json({ limit: "8mb" }));

  // Public sign-in routes (qr-pair, server/login.ts): GET /login?token=
  // (unchanged JSON contract for non-browser callers; a browser is redirected
  // to / or shown a sign-in page), POST /login (paste-your-token form,
  // same-origin only) and GET /pair?code= (spend a one-time phone-pairing
  // code). Pairing codes live in this process's memory only, are never logged
  // or persisted, and die with it.
  const pairing = createPairingStore();
  // S5: paired devices (each phone's own token, as a keyed digest, in
  // <home>/devices.json); accepted by requireAuth, revoked by /logout or
  // Settings > Log in my phone.
  const devices = createDeviceStore({ file: paths.devicesJson, masterToken: token, log });
  registerLoginRoutes(app, {
    token,
    allowedOrigins,
    pairing,
    pairLimiter: createFailureLimiter(),
    publicUrl: opts.publicUrl,
    devices,
    cookieDays: () => config.auth.cookieDays,
  });

  // Everything under /api requires auth.
  const api = express.Router();
  api.use(requireAuth({ token, allowedOrigins, devices }));
  // Fix round F1 (m1): refresh the live secret list (a stat; a re-read only
  // when secrets.json changed) so everything this request writes is scrubbed
  // with the keys that exist NOW.
  api.use((_req, _res, next) => {
    allSecrets();
    next();
  });

  api.get("/health", (_req, res) => res.json({ ok: true }));

  // qr-pair: POST /api/pair mints a one-time code for "Log in my phone".
  registerPairApi(api, { pairing, publicUrl: opts.publicUrl });
  // S5: Settings > Log in my phone lists and revokes paired devices.
  registerDevicesApi(api, { devices });

  api.get("/config", (_req, res) => {
    res.json(publicConfig(config));
  });

  // Overhaul W3-H: the server's cron zone and the data-home path (user home
  // shown as ~) for the Automations form and Settings > Data & privacy.
  // Licence key + trial state, and the update check (server/licence.ts).
  {
    const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    let appVersion = "0.0.0";
    try {
      appVersion = String((JSON.parse(fs.readFileSync(path.join(projectRoot, "package.json"), "utf8")) as { version?: unknown }).version ?? appVersion);
    } catch {
      /* keep 0.0.0 */
    }
    registerLicenceRoutes(api, { dataHome: paths.home, projectRoot, appVersion });
  }
  api.get("/server-info", (_req, res) => {
    res.json(serverInfo(paths.home));
  });

  // S7: GET /api/setup/status and POST /api/setup/complete (server/setup.ts).
  setup.registerApiRoutes(api);

  // Persist edited settings (providers, defaults, approval, bind, roots, yolo).
  // API keys are routed to the 0600 secret store and never written to
  // config.json; the write is validated (zod) and atomic; the change is applied
  // to the in-memory config so provider/default edits take effect WITHOUT a
  // restart. (bindHost/port/allowRemote take effect on restart — the listener
  // is fixed at boot; this is noted in the UI. S2: workspaceRoots apply live,
  // through the same rules as PUT /api/config/roots.)
  api.post("/config", (req, res) => {
    const parsed = ConfigSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const next = parsed.data;
    // The Settings provider form does not carry the agent-CLI settings (they
    // have their own route); a save that omits them must not wipe them.
    if (!req.body || typeof req.body !== "object" || !("cliTools" in req.body)) next.cliTools = config.cliTools;
    else {
      // F3 (m2): a cliTools object sent here gets the same rules as POST
      // /api/cli/:id. The wrapper passthrough is config.json-only (api.ts,
      // shared/types.ts): the request's value is dropped and, for every CLI
      // the request names, the one already in config.json is kept, so this
      // route cannot set or change it.
      // A binaryPath override must pass binaryPathProblem (no shells, sudo,
      // relative paths or command lines), which this route used to skip.
      for (const [id, t] of Object.entries(next.cliTools)) {
        delete t.passthrough;
        const kept = config.cliTools[id]?.passthrough;
        if (kept) t.passthrough = kept;
        if (t.binaryPath !== undefined) {
          const problem = binaryPathProblem(t.binaryPath.trim());
          if (problem) {
            res.status(400).json({ error: `cliTools.${id}: ${problem}` });
            return;
          }
          t.binaryPath = t.binaryPath.trim();
        }
      }
    }
    // Same for the kill switch (item 5): it has its own route, and a provider
    // save must never silently release it.
    if (!req.body || typeof req.body !== "object" || !("killSwitch" in req.body)) next.killSwitch = config.killSwitch;
    // Wave 5 (#17): the budget has its own route too; a provider save never releases it.
    if (!req.body || typeof req.body !== "object" || !("budget" in req.body)) next.budget = config.budget;
    // S5: a save that does not carry the cookie lifetime keeps the one in force.
    if (!req.body || typeof req.body !== "object" || !("auth" in req.body)) next.auth = config.auth;
    // Edition 3 (package A): Slacker has its own route (PUT /api/slacker/settings,
    // which checks the command); this route always keeps the one in force.
    next.slacker = config.slacker;
    // Calendar Hub: edited only through /api/calendar-hub (D13); this route always keeps the value in force.
    next.calendarHub = config.calendarHub;
    // The assistant's own settings (desktop port, AI assist off) live only in
    // config.json and no form sends them: a save that omits them keeps them.
    if (!req.body || typeof req.body !== "object" || !("jarvis" in req.body)) next.jarvis = config.jarvis;
    // W1-B: the provider form does not carry the chat toggle's `managed`
    // marker; an entry it saves back unchanged (same name, still that CLI)
    // keeps it, so turning "Use for chat" off can still remove it.
    for (const [name, p] of Object.entries(next.providers)) {
      const was = providerConfigOf(config, name);
      if (p.managed === undefined && was?.managed && was.type === p.type && was.cli === p.cli) p.managed = was.managed;
      // Two accounts for one CLI (2026-11-01): a cli entry's own program /
      // config folder get the same checks as the cliTools binary override
      // (no shells, no command lines) plus the config-folder rules (absolute,
      // outside the data home, only for a CLI that has such a folder). Blank
      // means "not set"; the fields are meaningless on a non-cli entry and dropped.
      for (const k of ["binaryPath", "configDir"] as const) {
        if (p[k] === undefined) continue;
        const v = p[k].trim();
        if (v === "" || p.type !== "cli") {
          delete p[k];
          continue;
        }
        const problem = k === "binaryPath" ? binaryPathProblem(v) : configDirProblem(v, CLI_ADAPTERS[p.cli ?? "claude"], paths.home);
        if (problem) {
          res.status(400).json({ error: `providers.${name}: ${problem}` });
          return;
        }
        p[k] = v;
      }
    }
    // Wave 1: the same for displayName/timezone/vault/intro.
    keepOmittedHomeKeys(req.body, next, config);
    // S2: the provider form never sends workspaceRoots; a save that omits
    // them keeps them (the schema default "." used to replace them). A list
    // that is sent is checked like PUT /api/config/roots (a root already
    // configured is kept as written; a relative one is allowed here only).
    if (!req.body || typeof req.body !== "object" || !("workspaceRoots" in req.body)) next.workspaceRoots = config.workspaceRoots;
    else {
      const checked = checkWorkspaceRoots(next.workspaceRoots, { current: config.workspaceRoots, guard: rootRules, allowRelative: true });
      if ("error" in checked) {
        res.status(400).json({ error: checked.error });
        return;
      }
      next.workspaceRoots = checked.roots;
    }
    // Wave 1 (F2): the notes vault must sit inside a workspace root, checked
    // against the roots in THIS save (the ones that will be in force), and
    // refused before anything is written. The reader re-checks on every read.
    // Wave 2: the same for brain.roots and brief.file, and the brief's mail
    // tool must be a read tool.
    // S2: only a problem this save ADDS is refused; one already in force (a
    // vault left outside after a root was removed) is kept and reported by
    // GET /api/config/roots, so it never blocks an unrelated provider save.
    const vaultProblem = newHomeSettingsProblem(next, config, readHintOf, paths.home);
    if (vaultProblem) {
      res.status(400).json({ error: vaultProblem });
      return;
    }
    try {
      // Route each provider's apiKey to the secret store, then strip it so the
      // key never lands in config.json. A masked/omitted key leaves the stored
      // secret unchanged; an empty string clears it; any other value replaces it.
      for (const [name, p] of Object.entries(next.providers)) {
        if (p.apiKey === undefined || p.apiKey === SECRET_MASK) {
          /* leave the stored secret untouched */
        } else if (p.apiKey === "") {
          setProviderApiKey(paths.secretsJson, name, undefined);
        } else {
          setProviderApiKey(paths.secretsJson, name, p.apiKey);
        }
        delete p.apiKey;
      }
      // Drop secrets for providers the user removed.
      pruneOrphanSecrets(paths.secretsJson, Object.keys(next.providers));
      const persisted = writeConfigAtomic(paths.configJson, next);
      applyConfigInPlace(config, persisted);
      applySecretsToConfig(config, paths.secretsJson);
      // S2: the tools' sandbox follows the saved roots at once.
      sandbox.setRoots(config.workspaceRoots);
      res.json({ ok: true, config: publicConfig(config) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Test a provider connection. Accepts an UNSAVED edited provider config in the
  // body so the user can verify before saving; a masked/omitted apiKey falls
  // back to the stored secret. Returns { ok, models? } or { ok:false, error }.
  api.post("/providers/test", async (req: Request, res: Response) => {
    const name = String(req.body?.name ?? "");
    if (!name) {
      res.status(400).json({ ok: false, error: "provider name is required" });
      return;
    }
    const current = providerConfigOf(config, name);
    const incoming = (req.body?.provider ?? {}) as Partial<ProviderConfig>;
    const type = (incoming.type ?? current?.type) as ProviderConfig["type"] | undefined;
    if (!type) {
      res.status(400).json({ ok: false, error: `unknown provider "${name}"` });
      return;
    }
    const merged = { ...current, ...incoming, type } as ProviderConfig;
    // A stored Bedrock sign-in (pasted keys or a Bedrock API key) is only
    // ever sent to the SAVED endpoint. An unsaved endpoint in the request is
    // not used with it: otherwise any caller could have the key sent to a
    // host of its choosing. Save the endpoint first, then test.
    let endpointIgnored = false;
    if (type === "bedrock" && readSecrets(paths.secretsJson)[name]?.bedrock && (merged.endpoint ?? "") !== (current?.endpoint ?? "")) {
      endpointIgnored = true;
      if (current?.endpoint) merged.endpoint = current.endpoint;
      else delete merged.endpoint;
    }
    const savedEndpointNote = endpointIgnored ? { detail: "Tested with the saved endpoint. Save the new endpoint first to test it." } : {};
    // Resolve the key: a masked/absent key means "use the stored secret".
    if (merged.apiKey === undefined || merged.apiKey === SECRET_MASK) {
      const stored = readSecrets(paths.secretsJson)[name]?.apiKey;
      if (stored) merged.apiKey = stored;
      else delete merged.apiKey;
    }
    try {
      const provider = providerFactory(merged, name);
      const models = await provider.listModels();
      // Two accounts for one CLI (2026-11-01): a cli entry also runs its
      // install + login probe under ITS OWN program / config folder, so the
      // button answers "is this sign-in there?" rather than "is a CLI on PATH?".
      // Nothing is sent to a model. The detail names no path and no account.
      const probe = (provider as Provider & { probe?: () => Promise<string> }).probe;
      const detail = typeof probe === "function" ? await probe.call(provider) : undefined;
      // S7: the setup wizard shows this provider as tested while its saved
      // settings still match the ones that passed (setup.json, no key kept).
      setup.recordTest(name, merged);
      res.json({ ok: true, models, ...savedEndpointNote, ...(detail ? { detail } : {}) });
    } catch (err) {
      // A failed connection is an expected outcome, not a server error.
      // Bedrock also answers WHY as a code, which the sign-in card turns into one line and one fix.
      if (type === "bedrock") {
        // A service message can quote the access key ID it refused: scrub stored values before it leaves.
        const error = redactString((err as Error).message, { secrets: allSecrets() }).slice(0, 500);
        res.json({ ok: false, error, code: bedrockErrorCode(err), ...savedEndpointNote });
        return;
      }
      res.json({ ok: false, error: (err as Error).message });
    }
  });

  // The AWS Bedrock sign-in card: store pasted access keys or a Bedrock API
  // key for one Bedrock provider. The values go to the 0600 secrets store and
  // nowhere else: not config.json, not a log, not a response (the reply is the
  // public config, which carries only the mode word).
  api.put("/providers/:name/bedrock-credentials", (req: Request, res: Response) => {
    const name = String(req.params["name"] ?? "");
    if (providerConfigOf(config, name)?.type !== "bedrock") {
      res.status(400).json({ error: `"${name}" is not a saved AWS Bedrock provider` });
      return;
    }
    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const trimmed = Object.fromEntries(Object.entries(body).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v]));
    const creds = parseBedrockCredentials(trimmed);
    const problem = !creds ? "Fill in every field for the sign-in you chose." : bedrockCredentialsProblem(creds);
    if (!creds || problem) {
      res.status(400).json({ error: problem });
      return;
    }
    try {
      setProviderBedrockCredentials(paths.secretsJson, name, creds);
      applySecretsToConfig(config, paths.secretsJson);
      refreshSecrets();
      res.json({ ok: true, config: publicConfig(config) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });
  // Remove them again: the provider goes back to the AWS credential chain.
  api.delete("/providers/:name/bedrock-credentials", (req: Request, res: Response) => {
    const name = String(req.params["name"] ?? "");
    if (providerConfigOf(config, name)?.type !== "bedrock") {
      res.status(400).json({ error: `"${name}" is not a saved AWS Bedrock provider` });
      return;
    }
    try {
      setProviderBedrockCredentials(paths.secretsJson, name, undefined);
      applySecretsToConfig(config, paths.secretsJson);
      refreshSecrets();
      res.json({ ok: true, config: publicConfig(config) });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Settings > Tools & connections: one REAL short prompt through a SAVED
  // provider (the UI warns it may cost money first). Unsaved edits are not
  // used here: test the model list with /providers/test, save, then this.
  api.post("/providers/test-chat", async (req: Request, res: Response) => {
    const name = String(req.body?.name ?? "");
    const model = String(req.body?.model ?? "").trim();
    const current = name ? providerConfigOf(config, name) : undefined;
    if (!current) {
      res.status(400).json({ ok: false, error: name ? `unknown provider "${name}" (save it first)` : "provider name is required", ms: 0 });
      return;
    }
    if (!model || model.length > 300) {
      res.status(400).json({ ok: false, error: "pick a model first", ms: 0 });
      return;
    }
    const merged = { ...current } as ProviderConfig;
    const stored = readSecrets(paths.secretsJson)[name]?.apiKey;
    if (stored) merged.apiKey = stored;
    try {
      // Metered like a chat: the tokens land in the Usage ledger and the
      // monthly budget gate can refuse it, same as any real prompt.
      const metered = meterProvider(providerFactory(merged, name), {
        what: "chat",
        ledger: usageLedger,
        budget,
        prices: () => config.modelPrices,
        estimateUsd: () => config.budget.reserveUsd,
      });
      // A service message can quote a stored key: the probe scrubs with the live secrets list.
      const result = await chatProbe(metered, model, chatProbeTimeoutMs(current.type), allSecrets());
      // Bedrock: say WHY a prompt failed as a code too (the usual one here is a model not turned on).
      res.json(!result.ok && current.type === "bedrock" ? { ...result, code: bedrockErrorCode(result.error) } : result);
    } catch (err) {
      res.json({ ok: false, error: redactString((err as Error).message, { secrets: allSecrets() }).slice(0, 500), ms: 0, ...(current.type === "bedrock" ? { code: bedrockErrorCode(err) } : {}) });
    }
  });

  // Settings > Tools & connections: AWS CLI on PATH + profile NAMES from the
  // AWS config file (never the credentials file, never any value).
  // Refresh the AWS sign-in in a visible window on this computer: `aws sso login`
  // (SSO profile) or `aws configure`. Studio never sees the PIN or keys.
  api.post("/tools/aws/login", async (req: Request, res: Response) => {
    if (!isLoopback(req.socket.remoteAddress)) {
      res.status(403).json({ error: "Sign in opens a window on the computer running Studio, so it only works from that computer." });
      return;
    }
    const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    const asked = typeof body["profile"] === "string" ? body["profile"] : undefined;
    const fromConfig = Object.values(config.providers).find((p) => p.type === "bedrock")?.profile;
    // The Bedrock card's "Sign in with AWS" asks for the browser sign-in
    // (`aws login`), which needs a recent AWS CLI. Other callers keep the
    // older behaviour (aws sso login, or aws configure).
    let browserLogin = false;
    const awsHooks = opts.awsSignIn ?? {};
    if (body["browser"] === true) {
      const { cli: awsCli } = await (awsHooks.status ?? awsStatus)();
      if (awsCli.installed && !awsCliSupportsLogin(awsCli.version)) {
        res.status(409).json({ error: `Sign in with AWS needs AWS CLI ${AWS_LOGIN_MIN_VERSION} or newer. Install the latest AWS CLI, then try again.` });
        return;
      }
      browserLogin = true;
    }
    const cmd = (awsHooks.command ?? awsSignInCommand)(process.env, asked ?? fromConfig, { browserLogin });
    if (!cmd) {
      // Each caller is told to press the button IT has.
      const again = body["browser"] === true ? "Sign in with AWS" : "Refresh AWS sign-in";
      res.status(409).json({ error: `The AWS CLI is not installed. Install it from aws.amazon.com/cli, then press ${again} again.` });
      return;
    }
    // The command as the user would type it: the program's name (never its
    // full path) and arguments that passed the profile-name check.
    const command = path.basename(cmd.binary).replace(/\.(exe|cmd)$/i, "") + (cmd.args.length ? ` ${cmd.args.join(" ")}` : "");
    const problem = (awsHooks.open ?? openSignInWindow)(cmd.binary, cmd.args);
    if (problem) {
      // Not Windows: no window can be opened, so the answer is the exact
      // command to run (as the agent-CLI account flow does), not a dead end.
      res.json({ ok: true, opened: false, command });
      return;
    }
    res.json({ ok: true, opened: true, command });
  });
  api.get("/tools/aws", async (_req: Request, res: Response) => {
    res.json(await awsStatus());
  });

  api.get("/agents", (_req, res) => {
    res.json({ agents: loadAgents(loadAgentsOpts) });
  });

  // Create/update a user agent (agent editor). Built-ins are never written to;
  // a saved file in the user's agents dir overrides a built-in by name.
  api.post("/agents", (req, res) => {
    const parsed = AgentSpecSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    try {
      const saved = saveUserAgent(paths.agentsDir, parsed.data);
      res.json({ agent: saved });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Delete a user agent file (built-ins reappear if they shared the name).
  api.delete("/agents/:name", (req, res) => {
    try {
      const removed = deleteUserAgent(paths.agentsDir, req.params.name);
      res.json({ ok: removed });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  api.get("/providers", (_req, res) => {
    res.json({ providers: Object.keys(config.providers), defaultProvider: config.defaultProvider });
  });

  // The composer's model picker reads `status` and `detail` (shared/types.ts
  // ModelListResponse): a listing that fails or a signed-out CLI is an
  // expected answer (200), so the picker can say why and offer Retry. Only a
  // provider that cannot be built from its config answers 400.
  api.get("/models", async (req: Request, res: Response) => {
    const name = resolveProviderName(config, typeof req.query["provider"] === "string" ? (req.query["provider"] as string) : undefined);
    let provider: Provider;
    try {
      provider = makeProvider(name);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
      return;
    }
    res.json(await listModelsWithStatus(provider));
  });

  // Sessions CRUD.
  api.param("id", (req, res, next, id: string) => {
    if (!req.path.startsWith("/sessions/")) return next();
    try { validateSessionId(id); next(); }
    catch { res.status(400).json({ error: "invalid session id" }); }
  });
  api.get("/sessions", (_req, res) => res.json({ sessions: sessions.list() }));
  // Round S2 (#5): the provider / model / agent in a create or settings body.
  // Each sent field must be a non-empty string (<= 500 chars); `model: null`
  // means "no model". A provider must be a configured one (an OWN key of
  // config.providers, so "constructor" is not) and an agent one that exists.
  // Returns the fields to store, or the 400 error text.
  const parseRunSettings = (body: Record<string, unknown>): { settings: SessionRunSettings } | { error: string } => {
    const settings: SessionRunSettings = {};
    for (const key of ["provider", "model", "agent"] as const) {
      const v = body[key];
      if (v === undefined) continue;
      if (key === "model" && v === null) {
        settings.model = null;
        continue;
      }
      if (typeof v !== "string" || v.length === 0 || v.length > 500) return { error: `${key} must be a non-empty string` };
      settings[key] = v;
    }
    if (settings.provider !== undefined && !providerConfigOf(config, settings.provider)) {
      return { error: `unknown provider "${settings.provider}"` };
    }
    if (settings.agent !== undefined && !loadAgents(loadAgentsOpts).some((a) => a.name === settings.agent)) {
      return { error: `unknown agent "${settings.agent}"` };
    }
    return { settings };
  };
  // Round S2 (#5): a new session's provider / agent are validated exactly like
  // a later settings change (unknown -> 400, nothing created), so a record
  // never names a provider that was not configured when it was written.
  api.post("/sessions", (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (body.id !== undefined) {
      try { validateSessionId(body.id as string); }
      catch { res.status(400).json({ error: "invalid session id" }); return; }
    }
    const parsed = parseRunSettings(body);
    if ("error" in parsed) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    // The chat's group: a project key (a full folder path) or an older group
    // name. Capped on the way IN only, so a record written before the cap
    // still loads (SessionMetaSchema itself has no limit).
    if (body.folder !== undefined && (typeof body.folder !== "string" || body.folder.length > SESSION_FOLDER_MAX)) {
      res.status(400).json({ error: `folder must be text of ${SESSION_FOLDER_MAX} characters at most` });
      return;
    }
    // `model: null` on create simply means no stored model.
    const model = parsed.settings.model;
    res.json(sessions.create({ ...(req.body ?? {}), model: typeof model === "string" ? model : undefined }));
  });
  api.get("/sessions/:id", (req, res) => {
    try {
      res.json(sessions.load(req.params.id));
    } catch (err) {
      res.status(404).json({ error: (err as Error).message });
    }
  });
  api.post("/sessions/:id/rename", (req, res) => res.json(sessions.rename(req.params.id, String(req.body?.title ?? ""))));
  // Round S1 (A1): store the session's provider / model / agent (a pane's
  // dropdown change). Only the fields sent are changed; `model: null` clears
  // the stored model. A provider must be one that is configured and an agent
  // one that exists, so a stale or hostile value never becomes the session's
  // default; unknown session -> 404. Round S2 (#5): the checks are shared with
  // POST /sessions (parseRunSettings) and use own-key provider lookups.
  api.post("/sessions/:id/settings", (req, res) => {
    const parsed = parseRunSettings((req.body ?? {}) as Record<string, unknown>);
    if ("error" in parsed) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    try {
      res.json(sessions.setRunSettings(req.params.id, parsed.settings));
    } catch (err) {
      res.status(404).json({ error: (err as Error).message });
    }
  });
  api.post("/sessions/:id/pin", (req, res) => res.json(sessions.pin(req.params.id, Boolean(req.body?.pinned))));
  api.post("/sessions/:id/fork", (req, res) => {
    try {
      res.json(sessions.fork(req.params.id));
    } catch (err) {
      // Wave 2 review (MAJOR 1): a locked brief-run session cannot be forked.
      res.status(err instanceof SessionLockedError ? 409 : 404).json({ error: (err as Error).message });
    }
  });
  api.delete("/sessions/:id", (req, res) => {
    if (activeChats.has(req.params.id)) return void res.status(409).json({ error: "Stop the active run before deleting this session." });
    sessions.delete(req.params.id);
    res.json({ ok: true });
  });

  // Explicit session end (item 5): extract candidate lessons from this session's
  // correction observations NOW, rather than waiting for the idle timeout. Safe
  // to call repeatedly — extraction is idempotent (candidates are de-duped
  // against the live lessons by trigger), so a double-close creates no
  // duplicates. Also cancels any armed idle-end timer for the session.
  api.post("/sessions/:id/end", (req, res) => {
    // Wave 2 review (MAJOR 1): a locked brief-run session never feeds lessons.
    let locked = false;
    try {
      locked = sessions.load(req.params.id).meta.locked === true;
    } catch {
      /* unknown session: the lifecycle handles it as before */
    }
    if (locked) {
      res.json({ ok: true, skipped: "locked" });
      return;
    }
    const result = sessionLifecycle.end(req.params.id, "explicit");
    res.json({ ok: true, ...result });
  });

  // YOLO control.
  api.post("/yolo", (req, res) => {
    const action = String(req.body?.action ?? "");
    if (action === "activate") {
      const duration = Number(req.body?.durationSec) || config.yolo.defaultDuration * 60;
      const previous = (String(req.body?.previousMode ?? config.approvalDefault) as ApprovalMode);
      yolo.activate(duration, previous);
      res.json({ active: true, remainingSec: yolo.remainingSec() });
    } else if (action === "stop") {
      const prev = yolo.stop();
      res.json({ active: false, previousMode: prev ?? null });
    } else {
      res.status(400).json({ error: "action must be activate|stop" });
    }
  });

  // Multiplexed SSE subscription (B2): ONE connection per browser tab, keyed by
  // a client-generated `stream` id, carrying `{ session, event }` envelopes for
  // every session the tab has subscribed. Auth is unchanged — this route is
  // behind requireAuth (token + Origin), and EventSource passes the token in the
  // query string. An auto-reconnect sends `Last-Event-ID`; we replay buffered
  // frames newer than it so a dropped stream never loses a reply.
  api.get("/chat/stream", (req: Request, res: Response) => {
    const stream = typeof req.query["stream"] === "string" ? (req.query["stream"] as string) : "";
    if (!stream) {
      res.status(400).json({ error: "stream query param required" });
      return;
    }
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    // Parse Last-Event-ID (header on reconnect; also accept a query fallback).
    const rawLast = req.headers["last-event-id"] ?? req.query["lastEventId"];
    const lastEventId =
      typeof rawLast === "string" && /^\d+$/.test(rawLast) ? Number(rawLast) : undefined;
    // Register BEFORE flushing headers so a subscribe/send that races the open
    // never targets an unregistered stream.
    hub.connect(stream, res, lastEventId);
    res.flushHeaders?.();
    // An initial comment frame opens the stream for the client.
    res.write(": connected\n\n");
  });

  // Subscribe a stream (tab) to a session's events. Idempotent.
  api.post("/chat/subscribe", (req: Request, res: Response) => {
    const stream = String(req.body?.stream ?? "");
    const session = String(req.body?.session ?? "");
    if (!stream || !session) {
      res.status(400).json({ error: "stream and session are required" });
      return;
    }
    hub.subscribe(stream, session);
    res.json({ ok: true });
  });

  // Unsubscribe a stream (tab) from a session's events. Idempotent.
  api.post("/chat/unsubscribe", (req: Request, res: Response) => {
    const stream = String(req.body?.stream ?? "");
    const session = String(req.body?.session ?? "");
    if (!stream || !session) {
      res.status(400).json({ error: "stream and session are required" });
      return;
    }
    hub.unsubscribe(stream, session);
    res.json({ ok: true });
  });

  api.post("/chat/cancel", async (req, res) => {
    const session = req.body?.session;
    try { validateSessionId(session); }
    catch { return void res.status(400).json({ error: "invalid session id" }); }
    const run = activeChats.get(session);
    run?.controller.abort();
    if (run) await run.done;
    res.json({ ok: true, cancelled: Boolean(run) });
  });

  // Submit a user message; the run's events are broadcast on the session's SSE.
  // Specs: the handler body is `sendChat`, so the Spec Builder's seed and
  // decision answers go through exactly this path (startChat below). `res`
  // is the Express Response for the HTTP route; it is answered once, before
  // the run streams (or with the refusal).
  interface ChatSendReply {
    readonly headersSent: boolean;
    status(code: number): { json(body: unknown): void };
    json(body: unknown): void;
  }
  async function sendChat(body: Record<string, unknown>, res: ChatSendReply): Promise<void> {
    const session = String(body.session ?? "");
    const images = parseImages(body.images);
    if ("error" in images) return void res.status(400).json({ error: images.error });
    let content = String(body.content ?? "");
    if (!session || (!content && images.length === 0)) {
      res.status(400).json({ error: "session and content are required" });
      return;
    }
    try { validateSessionId(session); }
    catch { return void res.status(400).json({ error: "invalid session id" }); }
    if (images.length > 0) {
      try {
        content = withImageNotes(content, saveImages(session, images));
      } catch (err) {
        return void res.status(500).json({ error: `could not save the pasted image: ${(err as Error).message}` });
      }
    }
    if (closing) return void res.status(503).json({ error: "server shutting down" });
    if (activeChats.has(session)) return void res.status(409).json({ error: "This session already has an active run. Stop it or wait." });
    const agents = loadAgents(loadAgentsOpts);
    // Round S1 (A1): the session's OWN stored run settings. A field the client
    // omits falls back to the session's value before the agent / config
    // default. A session saved before S1 has none (unknown session: none), so
    // it keeps the old behaviour exactly.
    const stored = (() => {
      try {
        return sessions.load(session).meta;
      } catch {
        return undefined;
      }
    })();
    // Wave 2 review (MAJOR 1): a locked session (a Morning brief run) is a
    // record, not a conversation. Refused BEFORE anything is appended, so no
    // turn, observation, lesson or idle-end extraction ever comes from it.
    if (stored?.locked) {
      res.status(409).json({ error: "this session is a Morning brief run record and cannot be continued; start a new chat instead" });
      return;
    }
    const agentName = String(body.agent ?? stored?.agent ?? agents[0]?.name ?? "general");
    const agent = agents.find((a) => a.name === agentName) ?? agents[0]!;

    // A stored provider that is no longer configured is ignored (the default
    // applies) rather than failing every send in that session. Round S2 (#5):
    // an own-key lookup, so a stored "constructor" is not configured either.
    const storedProvider = stored?.provider && providerConfigOf(config, stored.provider) ? stored.provider : undefined;
    const providerName = resolveProviderName(config, (body.provider as string | undefined) ?? storedProvider ?? agent.provider);
    // The stored model belongs to the stored provider: never carry it over to a
    // different provider the request asked for.
    const storedModel = stored?.model !== undefined && providerName === storedProvider ? stored.model : undefined;
    const model = String(body.model ?? storedModel ?? agent.model ?? config.defaultModel ?? "");
    const approvalMode = (String(body.approvalMode ?? agent.approvalMode) as ApprovalMode);
    if (!["ask", "trust-reads", "trust", "yolo"].includes(approvalMode)) {
      return void res.status(400).json({ error: "invalid approval mode" });
    }

    // Round S2 (#6): the two errors below are reported before any run starts;
    // they are saved in the session history like every other run error, so
    // they are still shown after a reload or a session switch. Only for a
    // session that exists (`stored`): an unknown id gets no file. The texts
    // are fixed (no secrets), and a failed save never hides the error.
    const reportSendError = (msg: string): void => {
      hub.broadcast(session, { type: "error", message: msg });
      if (stored) {
        try {
          sessions.appendError(session, msg);
        } catch {
          /* the error was already broadcast; losing the saved copy is not fatal */
        }
      }
      res.status(400).json({ error: msg });
    };

    // First-run / misconfigured: no usable provider. Explain in the transcript
    // instead of throwing — the app must not crash with an empty config.
    if (!providerConfigOf(config, providerName)) {
      reportSendError("No provider is configured. Open Settings → Providers to add one (Bedrock, Anthropic, or an OpenAI-compatible endpoint).");
      return;
    }

    // Fail closed: an external agent CLI runs its OWN tools outside our registry,
    // so an agent's `tools` / `mcpServers` restriction cannot be applied to it.
    // A restricted agent is refused on a CLI provider rather than silently
    // running with the CLI's wider tool set. (No attempt to map CLI tool flags.)
    if (providerConfigOf(config, providerName)?.type === "cli" && agentRestrictsTools(agent)) {
      reportSendError(`Agent "${agent.name}" restricts its tools, but the external agent CLI "${providerName}" controls its own tools and cannot enforce that restriction. Choose a non-CLI provider, or an agent without a tools/MCP restriction.`);
      return;
    }

    if (!model) {
      // Never fabricate a model id; ask the client to pick one.
      reportSendError("no model selected");
      return;
    }

    if (!stored) return void res.status(404).json({ error: "session not found" });

    // Wave 5 (#17): a blocking budget refuses the send BEFORE anything is
    // appended or the model is called (fail-closed: an unknown spend or an
    // unpriced model refuses too). The pane is told why, like other send errors.
    const gate = budget.gate({ what: "chat", model });
    if (gate.blocked) {
      hub.broadcast(session, { type: "error", message: gate.message });
      if (stored) {
        try {
          sessions.appendError(session, gate.message);
        } catch {
          /* the error was already broadcast */
        }
      }
      res.status(402).json(budgetBody(gate.message));
      return;
    }

    const controller = new AbortController();
    const deadlineAt = Date.now() + 10 * 60_000;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10 * 60_000)]);
    let finishRun!: () => void;
    const done = new Promise<void>((resolve) => { finishRun = resolve; });
    activeChats.set(session, { controller, done });
    try {
    // Acknowledge the POST immediately; events stream over SSE.
    // Wave 4 (#7): the run gets a ledger row first (best-effort: a ledger
    // write failure never blocks the chat turn), so a list read right after
    // this response already shows it running.
    let runRecord: ReturnType<typeof deck.ledger.start> | undefined;
    try {
      runRecord = deck.ledger.start({ session, agent: agentName, provider: providerName, model, prompt: content });
    } catch (err) {
      log(`[deck] runs ledger write failed: ${(err as Error).message}`);
    }
    res.json({ ok: true });

    const userMessage: ProviderMessage = { role: "user", content };
    sessions.append(session, userMessage);
    // Learning system (item 5): this send is activity on the session, so (re)arm
    // its idle-end timer. When the session later goes idle (or is closed), its
    // correction observations are distilled into candidate lessons. Best-effort
    // and timer-only, so it cannot throw into or delay the chat turn.
    sessionLifecycle.touch(session);
    // Round S1 (A2): saved run errors are transcript-only; providerHistory
    // drops them so a model never sees one as conversation.
    let savedTurns: SessionTurn[] | undefined;
    try {
      savedTurns = sessions.load(session).turns;
    } catch {
      savedTurns = undefined;
    }
    const history = savedTurns ? providerHistory(savedTurns) : [userMessage];

    // Learning system (VS-M5): number this user turn and, when the message
    // looks like a correction, record ONE turn-level correction row about the
    // PREVIOUS turn — its tools and the lessons injected for it — before this
    // turn runs. The tool rounds of this turn (the fix) are never blamed, and a
    // correction answered without any tool is still recorded. Best-effort: the
    // store never throws, and the guard keeps a transcript oddity from
    // breaking the turn.
    let turnNumber: number | undefined;
    try {
      const position = savedTurns ? summarizeTurns(savedTurns) : undefined;
      turnNumber = position && position.turn > 0 ? position.turn : undefined;
      if (position?.previous && detectCorrectionSignal(content)) {
        observations.store.recordCorrection({
          session,
          agent: agentName,
          turn: position.turn,
          correctedTurn: position.previous.turn,
          tools: position.previous.tools,
          lessonIds: position.previous.lessonIds,
        });
      }
    } catch {
      /* correction capture is best-effort; never break a chat turn */
    }

    const provider = makeProvider(providerName);
    const trusted = sessionTrust.get(session) ?? new Set<string>();
    sessionTrust.set(session, trusted);

    // Prompt assembly (item 3): select the lessons relevant to this turn and
    // re-inject them into the system prompt as reference data. Best-effort — a
    // lessons read/write failure must NEVER break a chat turn — so it is wrapped
    // and falls back to no injection. The applied-count bump is in the same
    // guard. The ids flow to runChat so the assistant turn is tagged (UI chip).
    let systemSuffix = "";
    let appliedLessonIds: string[] = [];
    try {
      const injection = buildLessonInjection(lessons.store, { text: content, agent: agentName });
      systemSuffix = injection.block;
      appliedLessonIds = injection.ids;
      if (appliedLessonIds.length > 0) lessons.store.markApplied(appliedLessonIds, Date.now(), session, turnNumber);
    } catch {
      /* lesson re-injection is best-effort; never break a chat turn */
    }
    // VS-M6: accepted skills (<home>/skills/*.md) join the prompt as a second
    // reference-data block, budgeted and neutralised like the lessons block.
    // The kill switch stops it. buildSkillInjection never throws.
    if (!killSwitchOn()) {
      systemSuffix = joinSuffixBlocks(
        systemSuffix,
        buildSkillInjection(paths.skillsDir, paths.skillsManifestJson, { redact: { secrets: allSecrets }, log: skillLog }).block,
      );
    }
    // Consume the run's event stream: broadcast every event to the session's SSE
    // subscribers and persist the assistant + tool turns (the full transcript,
    // with BUG 1's enriched tool-turn shape) so it survives a restart. This is
    // the shared consumer the automation runner also uses, so interactive and
    // unattended runs persist identically.
    // Wave 4 (#7): the files this run's tools wrote, from the `diff` events
    // the orchestrator emits only after a successful write (real paths).
    const artifacts: string[] = [];
    async function* tapArtifacts(events: AsyncIterable<SseEvent>): AsyncIterable<SseEvent> {
      for await (const ev of events) {
        if (ev.type === "diff" && typeof ev.path === "string") artifacts.push(ev.path);
        yield ev;
      }
    }
    const summary = await consumeChatRun({
      session,
      sessions,
      broadcast: (s, ev) => hub.broadcast(s, ev),
      // Round S1 (A2): a run error is saved in the history, scrubbed with the
      // live secret list first.
      secrets: allSecrets,
      // Wave 5 (#17): stamped on the usage record, so the budget prices it.
      model,
      // Capture one observation per tool round (item 2). The store redacts +
      // size-caps args/result and never throws, so this cannot break the turn.
      // VS-M5: the round is tagged with the agent and its user turn; it is
      // never itself marked as a correction (a correction in THIS message is
      // about the previous turn and was recorded above).
      observe: (round) =>
        void observations.store.record({
          ...round,
          agent: agentName,
          ...(turnNumber !== undefined ? { turn: turnNumber } : {}),
        }),
      events: tapArtifacts(runChat({
        provider,
        registry,
        engine,
        toolCtx: baseToolCtx,
        agent,
        model,
        messages: history,
        approvalMode,
        yolo,
        signal,
        deadlineAt,
        waitForApproval: (reqA) => waiter.wait(reqA.id, signal),
        sessionTrust: trusted,
        ...(systemSuffix ? { systemSuffix } : {}),
        ...(appliedLessonIds.length > 0 ? { appliedLessonIds } : {}),
      })),
    });
    if (runRecord) {
      try {
        deck.ledger.finish(runRecord, { status: summary.status, ...(summary.error ? { error: summary.error } : {}), artifacts });
      } catch (err) {
        log(`[deck] runs ledger write failed: ${(err as Error).message}`);
      }
    }
    } catch (err) {
      const message = redactString((err as Error).message, { secrets: allSecrets() });
      hub.broadcast(session, { type: "error", message });
      hub.broadcast(session, { type: "done" });
      if (!res.headersSent) res.status(500).json({ error: message });
    } finally {
      controller.abort();
      activeChats.delete(session);
      finishRun();
    }
  }
  api.post("/chat/send", async (req: Request, res: Response) => {
    await sendChat((req.body ?? {}) as Record<string, unknown>, res);
  });

  /**
   * Specs: send one message into a session through sendChat (the same path as
   * POST /chat/send). Resolves with sendChat's reply ({ok:true} once the run
   * has started, or the refusal) while the run keeps streaming on the
   * session's SSE; it never rejects.
   */
  function startChat(body: { session: string; content: string; agent?: string }): Promise<{ status: number; body: unknown }> {
    return new Promise((resolve) => {
      let replied = false;
      const answer = (status: number, b: unknown): void => {
        if (replied) return;
        replied = true;
        resolve({ status, body: b });
      };
      const reply: ChatSendReply = {
        get headersSent() {
          return replied;
        },
        status: (code: number) => ({ json: (b: unknown) => answer(code, b) }),
        json: (b: unknown) => answer(200, b),
      };
      sendChat(body, reply).then(
        () => answer(500, { error: "the chat send ended without a reply" }),
        (err: unknown) => answer(500, { error: redactString((err as Error)?.message ?? String(err), { secrets: allSecrets() }) }),
      );
    });
  }

  // Resolve a pending human approval. Wave 2 review (MAJOR 4): the decision
  // must be exactly one of approve / approve-session / deny; anything else is
  // a 400 and leaves the card waiting (it never counts as an approval).
  api.post("/approvals/:id", (req, res) => {
    const raw: unknown = req.body?.decision;
    if (raw !== "approve" && raw !== "approve-session" && raw !== "deny") {
      res.status(400).json({ ok: false, error: 'decision must be exactly "approve", "approve-session" or "deny"' });
      return;
    }
    const edited: unknown = req.body?.editedArgs;
    if (edited !== undefined && (typeof edited !== "object" || edited === null || Array.isArray(edited))) {
      res.status(400).json({ ok: false, error: "editedArgs must be an object" });
      return;
    }
    const decision: ApprovalDecision = {
      id: req.params.id,
      decision: raw,
      auto: false,
      ...(edited ? { editedArgs: edited as Record<string, unknown> } : {}),
    };
    const ok = waiter.resolve(req.params.id, decision);
    res.status(ok ? 200 : 404).json({ ok });
  });

  // Prompt optimiser.
  api.post("/optimizer/optimize", async (req: Request, res: Response) => {
    const providerName = resolveProviderName(config, req.body?.provider);
    const model = String(req.body?.model ?? config.defaultModel ?? "");
    if (!model) {
      res.status(400).json({ error: "no optimiser model selected" });
      return;
    }
    // Wave 5 (#17): the optimiser is a metered model call.
    const gate = budget.gate({ what: "optimizer", model });
    if (gate.blocked) {
      res.status(402).json(budgetBody(gate.message));
      return;
    }
    try {
      const provider = makeProvider(providerName, "optimizer");
      const result = await optimize(
        { prompt: String(req.body?.prompt ?? ""), context: req.body?.context, pastes: req.body?.pastes },
        providerRunText(provider, model),
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Wave 1: POST /api/config/home updates ONLY the Home/notes/intro keys
  // (Settings > Home), so that section never has to round-trip providers.
  // Same validation as POST /api/config: zod, then the vault containment rule.
  // Inbox set up saves its settings through this same path (saveHomeSettings below).
  api.post("/config/home", (req, res) => {
    const r = saveHomeSettings(req.body ?? {});
    if (r.ok) res.json({ ok: true, config: publicConfig(config) });
    else res.status(400).json({ error: r.error });
  });

  // Inbox set up (Inbox -> Set up): finds Outlook, Slack and the company
  // sign-in, then one click per step. Settings go through saveHomeSettings;
  // servers through the MCP manager; the test post is the brief's own.
  inboxSetup.registerApiRoutes(api);

  // Plugins (catalogue + mounted panels).
  api.use("/plugins", plugins.router());

  // Wave 1 (F1): the plugins' Command Centre cards, for the #6 domain view.
  api.get("/command-centre/domains", async (_req, res) => {
    res.json({ plugins: await plugins.commandCentreDomains(log) });
  });

  // Wave 1 (F2): the vault daily-note reader (vault.root inside workspaceRoots).
  // Wave 7 (#26): plus the quick note and the daily split (writes, realpath-
  // checked inside vault.root, redacted with the live secret list).
  registerNotesRoutes(api, config, { secrets: allSecrets, dataHome: paths.home, ...(opts.clock ? { now: opts.clock } : {}) });

  // Wave 7 (#27): the bundled skills/steering catalogue (GET only, read-only).
  registerCatalogRoutes(api, { secrets: allSecrets });

  // Wave 2 (#3): the Morning brief view + "Send to Slack" (always a human card).
  brief.registerApiRoutes(api);

  // Wave 2 (#4): the Home inbox (note bullets + the day's brief) and dismissals.
  registerInboxRoutes(api, { config, dismissals: new DismissalStore(paths.dismissalsJson), briefs: brief.store });

  // Wave 2 (#5): Vault Brain over brain.roots (inside workspaceRoots, capped).
  // A note that changes under a Brain folder rebuilds the map by itself (closed in close()).
  const brainRoutes = registerBrainRoutes(api, { config, inventoryFile: paths.brainInventoryJson, watch: true, log, ...(opts.clock ? { now: opts.clock } : {}) });

  // One project list: Vault Brain projects and Builds projects joined on the folder's real path (read-only).
  registerProjectRoutes(api, {
    brain: brainRoutes.located,
    buildProjects: () => builds.store.listProjects(),
    log,
    brainRoots: () => ({ roots: config.brain.roots, vaultRoot: config.vault?.root }),
  });

  // Wave 1 (#1): the intro video: the user's own from <home>/intro, else the
  // built-in one from <repo>/assets/intro (allow-listed names only).
  registerIntroAssetRoutes(api, paths.introDir, opts.bundledIntroDir ?? undefined);
  // The optional JARVIS HUD backdrop: the user's own file in <home>/jarvis, nothing bundled.
  registerJarvisAssetRoutes(api, path.join(paths.home, "jarvis"));

  // Review m3: the intro's first-open automations, at most once per 10
  // minutes across every tab. Job ids come from config, never the request.
  registerIntroAutomationRoute(api, config, introGate, (id) => {
    const r = automations.runJobNow(id);
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  });

  // Automations (scheduled jobs + webhooks): job/webhook CRUD, "Run now", and
  // run history, all behind the same token auth as the rest of /api.
  automations.registerApiRoutes(api);

  // Lessons (learning system): CRUD, confirm/contradict, and the injectable
  // list, all behind the same token auth.
  lessons.registerApiRoutes(api);

  // Observations (learning system, item 2): the read + clear routes. Capture is
  // not a route — it happens in the agent loop via consumeChatRun's observe hook.
  observations.registerApiRoutes(api);

  // Evolve (learning system, item 4): config (enable/disable + schedule), manual
  // "Evolve now", and the staging proposals with Accept (promote) / Reject
  // (discard). Same token auth as the rest of /api.
  evolve.registerApiRoutes(api);

  // Import my skills: Settings > Skills imports the user's own skill folders
  // (dry run, review, import into skills/<name>/ + the manifest) and enables
  // or disables any accepted skill. The one read outside the workspace roots
  // (~/.kiro is allowed, read-only) is documented in server/skills-import.ts.
  registerSkillImportRoutes(api, {
    skillsDir: paths.skillsDir,
    skillsManifestJson: paths.skillsManifestJson,
    dataHome: paths.home,
    ...(opts.userHome !== undefined ? { userHome: opts.userHome } : {}),
    log,
  });

  // Usage / cost report (item 8): one read-only GET /api/usage, same token auth.
  usage.registerApiRoutes(api);

  // CI builds (phase 3, item 2): projects, queue, run, accept/reject, diff and
  // timeline. Same token auth as the rest of /api.
  builds.registerApiRoutes(api);

  // Agent CLIs (phase 3, item 4): Settings > Providers status + settings.
  // Wave 6 (#20): the CLI panel's /cli/run, /cli/runs and /cli/save come
  // FIRST, so POST /cli/:id (the agent-CLI settings) never takes "run" or
  // "save" as a CLI id.
  cliRun.registerApiRoutes(api);
  cli.registerApiRoutes(api);

  // Self-build backlog, project templates and the kill switch (phase 3, item 5).
  backlog.registerApiRoutes(api);

  // Specs: the Spec Builder's records, approvals, decision answers and build.
  specs.registerApiRoutes(api);

  // Settings > MCP (phase 3, item 8): servers, presets, test, enable.
  mcp.registerApiRoutes(api);

  // Wave 3: capture status/installs/candidates + backlog-from-capture (#10),
  // the userscripts hub (#9) and Insights (#11). Same token auth.
  capture.registerApiRoutes(api);
  userscripts.registerApiRoutes(api);
  insights.registerApiRoutes(api);

  // Wave 4: the Command Centre's operating picture + saved commands (#6), the
  // Command Deck's presets / runs ledger / artifacts / export (#7), and the
  // Pipeline snapshot + read-only pick agent (#8).
  commandCentre.registerApiRoutes(api);
  commands.registerApiRoutes(api);
  deck.registerApiRoutes(api);
  pipeline.registerApiRoutes(api);
  // Wave 5 (#12): Sessions history (bounded reads of the assistants' own histories).
  sessionsHistory.registerApiRoutes(api);
  // Wave 5 (#13): the Calendar (allowlisted calendar MCP read) and meeting briefs.
  calendar.registerApiRoutes(api);
  calendarHub.registerApiRoutes(api);
  communications.registerApiRoutes(api);
  // The optional email outbox (off until a send tool is saved; one human approval per message).
  outbox.registerApiRoutes(api);
  // Wave 5 (#14): the Memory view over <home>/memory.db (shared with the `memory` tool).
  registerMemoryRoutes(api, { store: memoryStore, log });
  // Overhaul W2-D: the Files view (inside workspaceRoots only, through
  // fs-guard and the tools' sandbox) and "Import knowledge" into a Brain root
  // or Memory. Its two upload routes carry their own raw body parsers; the
  // app-wide 8 MB JSON limit is unchanged.
  const files = createFiles({
    roots: () => config.workspaceRoots,
    sandbox,
    dataHome: paths.home,
    ...(opts.userHome !== undefined ? { userHome: opts.userHome } : {}),
    brain: { roots: () => config.brain.roots, refresh: brainRoutes.refresh },
    memory: memoryStore,
    log,
  });
  files.registerApiRoutes(api);
  // S2: Settings > Folders — the roots edited live (the sandbox above is
  // swapped in place), the folder picker and the sync repos. Persisted
  // WITHOUT the in-memory API keys.
  registerFolderRoutes(api, {
    config,
    sandbox,
    persist: persistConfigPatch,
    listRoots: files.listRoots,
    publicConfig: () => publicConfig(config),
    dataHome: paths.home,
    // The picker and the new-root rules: the guard home (the real home in the desktop app).
    ...(guardHome !== undefined ? { userHome: guardHome } : {}),
    log,
  });
  // S4: the Artifacts view — chat tool writes (runs ledger), build branches and
  // CLI saves in one list; paths go out as root id + relative path only.
  createArtifacts({
    runs: () => deck.ledger.list({ limit: 10_000 }),
    log: artifactLog,
    builds: { list: () => builds.store.list(), project: (id) => builds.store.getProject(id) },
    files,
    sessionTitle: (id) => {
      try {
        return sessions.load(id).meta.title;
      } catch {
        return undefined;
      }
    },
    logMsg: log,
  }).registerApiRoutes(api);
  // Wave 5 (#17): the usage budget, persisted WITHOUT the in-memory API keys.
  budget.registerApiRoutes(api, { persist: (b) => persistConfigPatch({ budget: b }) });
  // Wave 6 (#18): the Health probes (read-only; copy-fix is the browser's job).
  health.registerApiRoutes(api);
  // Wave 6 (#19): Services (services.json, 127.0.0.1 probes, argv launcher).
  services.registerApiRoutes(api);
  desktopApps.registerApiRoutes(api);
  // Edition 3 (B): JARVIS, the command router ported from the desktop agent.
  // Old dashboard http intents map to these in-process reads (never a
  // loopback request with the user's token); imports pass the Files deny list.
  const jarvis = createJarvis({
    home: paths.home,
    config,
    importGuard: { roots: () => config.workspaceRoots, refused: (abs) => files.refused(abs) },
    internal: {
      brief: () => {
        const r = brief.store.latest();
        return r
          ? { ok: true, navigate: "brief", message: `Latest Morning brief: ${r.date}. Opening it.` }
          : { ok: true, navigate: "brief", message: "No Morning brief has run yet (it runs as an automation). Opening the Morning brief view." };
      },
      pipeline: () => {
        const s = pipeline.snapshot();
        return { ok: true, navigate: "pipeline", message: `Builds: ${s.build.ready} ready for review, ${s.build.running} running. ${s.candidates.queued} queued in the backlog.` };
      },
      commands: () => {
        const names = commands.load().entries.map((e) => e.view.label).filter(Boolean);
        return { ok: true, navigate: "command-centre", message: names.length ? `Saved commands: ${names.slice(0, 12).join(", ")}.` : "No saved commands yet." };
      },
      sessions: () => ({ ok: true, navigate: "sessions", message: "Opening Sessions." }),
      // What the workflow recorder has noticed, in one spoken-length answer.
      recorder: () => {
        const v = capture.pipelineView();
        if (!v.enabled) return { ok: true, navigate: "ci-engine", message: "The workflow recorder is off, so I have nothing to suggest yet. Opening it: turn it on and install the sensor." };
        const fresh = v.candidates.filter((c) => c.status === "new").sort((a, b) => b.minutesPerDay - a.minutesPerDay);
        if (fresh.length === 0) {
          return { ok: true, navigate: "ci-engine", message: `The recorder is on with ${v.events} event(s) kept, and nothing repeats often enough to suggest yet. Opening it.` };
        }
        const top = fresh.slice(0, 3).map((c, i) => `${i + 1}. ${c.title} (about ${c.minutesPerDay} min a day)`);
        return { ok: true, navigate: "ci-engine", message: [`I have noticed ${fresh.length} repeated pattern(s). The biggest:`, ...top, "Opening the recorder: add one to the backlog to have it built."].join("\n") };
      },
    },
    // The understanding tier: one no-tools question to the user's own model
    // when no phrase matches (metered and budget-gated as "jarvis-assist").
    assist: createAssist({
      config,
      makeProvider: (n) => makeProvider(n, "jarvis-assist"),
      budgetGate: budgetGate("jarvis-assist"),
      secrets: allSecrets,
      log,
    }),
    secrets: allSecrets,
    log,
  });
  jarvis.registerApiRoutes(api);
  // Edition 3 (package A): the Slacker tab.
  slacker.registerApiRoutes(api);

  app.use("/api", api);

  // Serve the built SPA (public assets; the API stays token-gated). The SPA
  // bootstraps auth via GET /login?token=. Only mounted when a built dist is
  // present, so unit tests (API only) are unaffected.
  const webDistDir = opts.webDistDir;
  if (webDistDir && fs.existsSync(path.join(webDistDir, "index.html"))) {
    // Wave 2 review (MAJOR 2): every static file (index.html above all) gets the img-src CSP.
    app.use(express.static(webDistDir, { setHeaders: (res) => res.setHeader("Content-Security-Policy", APP_CSP) }));
    // SPA fallback: any non-API GET returns index.html so client routing works.
    app.get(/^\/(?!api\/).*/, (req: Request, res: Response, next) => {
      if (req.method !== "GET") return next();
      res.setHeader("Content-Security-Policy", APP_CSP);
      // dotfiles: "allow" because the path is fixed by the server (a checkout
      // under a dotted folder would otherwise 404); no request part is used.
      res.sendFile(path.join(webDistDir, "index.html"), { dotfiles: "allow" });
    });
  }

  let closePromise: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closePromise ??= (async () => {
      closing = true;
      automations.scheduler.stop();
      briefKeeper.stop();
      calendarHub.stop();
      evolve.scheduler.stop();
      sessionLifecycle.stop();
      money?.stop();
      waiter.close();
      brainRoutes.close();
      desktopApps.closeAll();
      for (const run of activeChats.values()) run.controller.abort();
      await Promise.allSettled([...activeChats.values()].map((run) => run.done));
      hub.close();
      try { await mcp.closeAll(); }
      finally { memoryStore.close(); }
    })();
    return closePromise;
  };
  return { app, config, paths, token, registry, scheduler: automations.scheduler, evolveScheduler: evolve.scheduler, briefKeeper, sessionLifecycle, builds, mcp, pluginsReady, sessions, toolCtx: baseToolCtx, budget, calendarHub, stopBrainWatch: brainRoutes.close, close };
}

/**
 * The minimal surface installShutdownHandlers needs from the process, injected
 * so a unit test can drive a fake signal source + exit without killing vitest.
 */
export interface ShutdownProcess {
  on: (signal: "SIGTERM" | "SIGINT", handler: () => void) => unknown;
  exit: (code: number) => void;
}

/**
 * Install SIGTERM/SIGINT handlers that shut the server down cleanly: stop the
 * automations scheduler (no new fires), stop accepting connections, and exit.
 *
 * Open SSE streams are long-lived and would keep server.close() waiting
 * forever, so after close() we also drop every open connection
 * (closeAllConnections, Node >= 18.2) and arm an unref'd force-exit fallback.
 * A second signal while shutting down is ignored (the first one is in charge).
 */
export function installShutdownHandlers(opts: {
  server: Pick<Server, "close"> & { closeAllConnections?: () => void };
  scheduler: Pick<Scheduler, "stop">;
  proc?: ShutdownProcess;
  log?: (msg: string) => void;
  /** Force-exit fallback if close() has not completed (ms, default 5000). */
  forceExitMs?: number;
  /**
   * Fix round F1 (M4): abort running builds and CLI chat runs and wait for
   * them to settle before exiting, so no agent process group (or its 0600
   * temp MCP config) outlives the server. Bounded by `drainTimeoutMs`.
   */
  drain?: () => Promise<void>;
  /** Longest wait for `drain` (ms, default 4000) — the force-exit fallback still applies. */
  drainTimeoutMs?: number;
}): void {
  const proc: ShutdownProcess = opts.proc ?? process;
  const log = opts.log ?? ((msg: string) => console.log(msg));
  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    log(`[vault-studio] ${signal} received — stopping scheduler and closing server.`);
    opts.scheduler.stop();
    // Exit only once BOTH the listener has closed and the drain has settled
    // (or timed out). Without a drain hook this is exactly the old behaviour.
    let closed = false;
    let drained = !opts.drain;
    const maybeExit = (): void => {
      if (closed && drained) proc.exit(0);
    };
    if (opts.drain) {
      const timeout = new Promise<void>((r) => {
        const t = setTimeout(r, opts.drainTimeoutMs ?? 4000);
        t.unref?.();
      });
      void Promise.race([opts.drain().catch((err: unknown) => log(`[vault-studio] shutdown drain failed: ${(err as Error).message}`)), timeout]).then(() => {
        drained = true;
        maybeExit();
      });
    }
    opts.server.close(() => {
      closed = true;
      maybeExit();
    });
    opts.server.closeAllConnections?.();
    const fallback = setTimeout(() => proc.exit(0), opts.forceExitMs ?? 5000);
    fallback.unref?.();
  };
  proc.on("SIGTERM", () => shutdown("SIGTERM"));
  proc.on("SIGINT", () => shutdown("SIGINT"));
}

/** Boot the server (only called when run directly). */
function main(): void {
  const home = resolveHome();
  const config = loadConfig({ home });
  const paths = studioPaths(home);
  // Round S1 (B1 + B2): host, port (VAULT_STUDIO_PORT over config `port`) and
  // the Origin allowlist (+ VAULT_STUDIO_EXTRA_ORIGINS), resolved from the
  // environment WITHOUT touching `config`, so a Settings save never writes an
  // env override into config.json. An invalid value throws here, before any
  // side effect, and the process exits non-zero.
  const { host, remote, port, allowedOrigins, publicUrl, devOrigins } = resolveListen(config);
  const webDistDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");
  const bundledIntroDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "assets", "intro");
  const ctx = createApp({ config, paths, webDistDir, allowedOrigins, publicUrl, bundledIntroDir });
  // Fix round F1 (M4) + F2 (N2): a previous process killed mid-run never
  // disposed its temp MCP configs (clear secret values) or kiro private
  // HOMEs. The temp dir is shared with any OTHER instance this user runs, so
  // only provably stale ones go: older than the longest CLI run and owned
  // (pid marker) by a process that no longer exists.
  const swept = sweepStaleTempDirs();
  if (swept.length > 0) console.log(`[vault-studio] removed ${swept.length} stale temp config dir(s) left by an earlier run.`);
  // Load mcp.json and connect its servers, registering their tools into the
  // shared registry so configured MCP tools are available to agents. Failures
  // are logged per-server and never block startup.
  void connectConfiguredMcpServers(paths.mcpJson, ctx.registry).then((conns) => {
    if (conns.length > 0) {
      console.log(`[vault-studio] connected ${conns.length} MCP server(s)`);
    }
  });
  // Item 8: servers enabled in Settings > MCP (failures are shown in their status).
  void ctx.mcp.connectEnabled();
  if (remote) {
    // Loud warning: a non-loopback bind exposes the server beyond this machine.
    console.warn(`[vault-studio] WARNING: binding to non-loopback host ${host} (allowRemote=true).`);
  }
  // S6: the Vite dev origins are counted (and announced) on their own.
  const ownOrigins = buildAllowedOrigins(host, port, remote);
  const extraOrigins = [...allowedOrigins].filter((o) => !ownOrigins.has(o) && !(devOrigins && DEV_ORIGINS.includes(o))).length;
  if (devOrigins) console.log(`[vault-studio] dev mode: accepting the Vite dev server origins ${DEV_ORIGINS.join(", ")} (--dev-origins / VAULT_STUDIO_DEV_ORIGINS=1).`);
  if (extraOrigins > 0) console.log(`[vault-studio] accepting ${extraOrigins} extra origin(s) from VAULT_STUDIO_EXTRA_ORIGINS${publicUrl ? " / VAULT_STUDIO_PUBLIC_URL" : ""}.`);
  // The public URL is an origin, not a secret; codes themselves are never logged.
  if (publicUrl) console.log(`[vault-studio] phone-pairing links use ${publicUrl} (VAULT_STUDIO_PUBLIC_URL).`);
  let retention: { stop(): void } | undefined;
  const server = ctx.app.listen(port, host, () => {
    console.log(`[vault-studio] listening on http://${host}:${port}`);
    // S1 onboarding: a fresh browser has no cookie, so print the sign-in URL
    // (full token, like scripts/gen-token.mjs: this is the user's own terminal).
    // Fix2 (review W1 MINOR 1): the full token only on an interactive terminal (a log file keeps it).
    for (const line of loginBanner(host, port, ctx.token, { tty: process.stdout.isTTY === true })) console.log(line);
    // Start the automations scheduler now that we are a running server. Doing it
    // here (not in createApp) keeps unit tests that build the app timer-free.
    ctx.scheduler.start();
    ctx.briefKeeper.start();
    // Calendar Hub: scheduled sync and reminders (nothing under the kill switch).
    ctx.calendarHub.start();
    // The evolve scheduler runs alongside it (its one job is created disabled,
    // so nothing fires until the operator enables it).
    ctx.evolveScheduler.start();
    // Overhaul W3-H: session retention (off unless retention.sessionsDays > 0).
    retention = startSessionRetention(ctx.sessions, config);
    // Fail-closed review expiry for CI builds nobody reviewed (14 days).
    void ctx.builds.runner
      .expireStaleReady()
      .then((ids) => { if (ids.length > 0) console.log(`[vault-studio] expired ${ids.length} unreviewed build(s).`); })
      .catch((err: unknown) => console.warn(`[vault-studio] build expiry sweep failed: ${(err as Error).message}`));
  });
  // A SIGTERM/SIGINT (service stop, Ctrl-C) stops the schedulers and closes the
  // listener instead of dying mid-run.
  installShutdownHandlers({
    server,
    scheduler: { stop: () => { ctx.scheduler.stop(); ctx.briefKeeper.stop(); ctx.calendarHub.stop(); ctx.evolveScheduler.stop(); ctx.sessionLifecycle.stop(); retention?.stop(); ctx.stopBrainWatch(); void ctx.mcp.closeAll(); } },
    // Fix round F1 (M4): cancel running builds, stop every agent CLI / setup /
    // verify process group (chat runs included), then wait (bounded) for the
    // builds to settle so their records say "cancelled" and temp files go.
    drain: async () => {
      ctx.builds.runner.cancelActive("the server is shutting down");
      killTrackedChildren("SIGTERM");
      const idle = await ctx.builds.runner.whenIdle(3000);
      killTrackedChildren("SIGKILL");
      if (!idle) console.warn("[vault-studio] a build did not settle before shutdown; the next start's reaper will fail it.");
      await ctx.close();
    },
  });
}

// Only listen when executed directly (never on import). Round S1 (B3): the
// check compares REAL paths, so a start through a symlinked path still runs.
if (isEntryPoint(import.meta.url, process.argv[1])) {
  main();
}
