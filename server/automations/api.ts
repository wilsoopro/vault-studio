/**
 * server/automations/api.ts — wire the automations feature into the Express app.
 *
 * createAutomations() builds the durable store, the run executor, the in-process
 * scheduler and a per-webhook rate limiter, and exposes two route registrars:
 *
 *  - registerApiRoutes(api): job/webhook CRUD, "Run now", and run history, all
 *    behind the existing token auth (they are mounted on the /api router).
 *  - registerWebhookRoute(app): POST /api/hooks/:id, which authenticates with the
 *    webhook's OWN bearer secret instead of the token and must be mounted BEFORE
 *    the token-gated /api router so it is not caught by requireAuth, and BEFORE
 *    the app-wide JSON parser so its own 64 KB body limit applies (413 above it).
 *
 * The scheduler is returned but NOT started here (createApp builds singletons but
 * never starts background work; main()/the e2e boot start it) so unit tests that
 * build the app do not leak a ticking timer.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { vaultRootProblem } from "../notes.js";
import { isWithin, realpathOrUndefined } from "../fs-guard.js";
import express, { type Express, type RequestHandler, type Router } from "express";
import { z } from "zod/v3";
import {
  AutomationJobKindSchema,
  AutomationJobSchema,
  DigestIdSchema,
  ScheduleSchema,
  UnattendedApprovalModeSchema,
  type AutomationJob,
  type AutomationRun,
  type Config,
  type DigestId,
  type Schedule,
  type UnattendedApprovalMode,
} from "../../shared/types.js";
import { parseCron } from "../../shared/cron.js";
import type { SessionStore } from "../session/store.js";
import type { ToolContext, ToolRegistry } from "../tools/registry.js";
import type { ApprovalEngine } from "../approval/engine.js";
import type { Provider } from "../providers/base.js";
import type { SseEvent } from "../../shared/types.js";
import type { LoadAgentsOptions } from "../agents/loader.js";
import type { LessonStore } from "../lessons/store.js";
import { AutomationStore, StoredWebhookSchema, toPublicWebhook, type StoredWebhook } from "./store.js";
import { AutomationRunner, type RunSpec } from "./runner.js";
import type { SecretSource } from "../redact.js";
import type { GateResult } from "../usage/budget.js";
import { Scheduler } from "./scheduler.js";
import { RateLimiter, generateSecret, hashSecret, verifySecret, renderPromptTemplate, WEBHOOK_BODY_CAP_BYTES } from "./webhook.js";
import { SETTINGS_PATHS as SP } from "../../shared/settings-paths.js";

export interface CreateAutomationsDeps {
  config: Config;
  automationsFile: string;
  sessions: SessionStore;
  registry: ToolRegistry;
  /** The yolo-free engine dedicated to automations. */
  engine: ApprovalEngine;
  /** A tool context WITHOUT spawn_subagent. */
  toolCtx: ToolContext;
  makeProvider: (name: string) => Provider;
  loadAgentsOpts: LoadAgentsOptions;
  broadcast: (session: string, ev: SseEvent) => void;
  /**
   * Item 3 (optional): the lesson store. When present, an unattended run's
   * prompt gets the same re-injected lessons an interactive turn would, and
   * their applied count is bumped. Absent => no injection (existing tests and
   * configs that do not pass it are unaffected).
   */
  lessons?: LessonStore;
  /**
   * VS-M6 (optional): build the accepted-skills prompt block. Used ONLY when
   * `lessons` is also given — an unattended run gets skills exactly when it
   * gets lessons. Must not throw (buildSkillInjection never does).
   */
  skills?: () => string;
  /**
   * Phase 3 item 5: the global kill switch. While it reads true no automation
   * run is admitted (scheduled, manual or webhook): refusals are 423.
   */
  paused?: () => boolean;
  /**
   * Phase 3 item 5: the `self-build` job type. Absent => such jobs cannot be
   * created. `run` performs one pass (see server/backlog/selfbuild.ts); it
   * never accepts a build.
   */
  selfBuild?: {
    hasProject: (projectId: string) => boolean;
    run: (projectId: string) => Promise<{ status: "ok" | "error" | "skipped"; error?: string; buildId?: string }>;
    /**
     * Finding 3 (2026-10-24): a self-build run is "ok" once its build has
     * STARTED, so the runs list also carries the build's LIVE status (ready,
     * failed, building...) so "ok" is never read as "the build worked".
     */
    buildStatus?: (buildId: string) => string | undefined;
  };
  /**
   * Fix round F1 (M3): the OS sandbox mode setup/verify run under. When it is
   * "none", enabling a self-build job needs `acknowledgeUnsandboxed: true`.
   */
  sandboxMode?: () => "bwrap" | "none";
  /**
   * Round S1 (A2): the app's live secret list. An unattended run's error is
   * saved in its session history, scrubbed with this list first.
   */
  secrets?: SecretSource;
  /**
   * Wave 2 (#3): the `morning-brief` job type. Absent => such jobs cannot be
   * created. `run` reads mail through the configured mail MCP and writes the
   * day's brief; it never sends anything (see server/brief/api.ts).
   */
  morningBrief?: {
    run: (ctx: { approvalMode: AutomationJob["approvalMode"]; provider?: string; model?: string; runId: string; sessionId?: string }) => Promise<{
      status: "ok" | "error" | "denied-tools";
      error?: string;
      /** Mail-FREE text for the run record (counts + a link to the brief). */
      note?: string;
      summary?: string;
      /** The brief's date on success. */
      date?: string;
    }>;
  };
  /**
   * Wave 5 (#17): the usage budget gate. Every kind of run asks it before
   * any model call (prompt jobs and webhooks in the runner, the Morning
   * brief and self-build passes at the start of their task); a refusal ends
   * the run as "error" with the `budget_blocked: …` message.
   */
  budgetGate?: (model?: string) => GateResult;
  /**
   * Wave 7 (#16): the `digest` job type (the five digest templates). Absent
   * => such jobs cannot be created and the digest templates are not listed.
   * `run` writes one markdown file into the vault and never sends anything
   * (see server/digests.ts); it asks the budget before any model call.
   */
  digests?: {
    run: (id: DigestId, ctx: { approvalMode: AutomationJob["approvalMode"]; provider?: string; model?: string; runId: string; sessionId?: string }) => Promise<{
      status: "ok" | "error" | "denied-tools";
      error?: string;
      /** Mail-FREE text for the run record (counts + the file path). */
      note?: string;
      summary?: string;
      /** The file written, relative to vault.root. */
      file?: string;
    }>;
  };
}

/** One built-in automation template (wave 2 morning brief, wave 7 digests). */
export interface AutomationTemplateDef {
  id: string;
  name: string;
  kind: "morning-brief" | "digest";
  /** digest templates: which digest the job runs. */
  digest?: DigestId;
  description: string;
  approvalMode: UnattendedApprovalMode;
  schedule: Schedule;
}

/**
 * Wave 2 (#3): built-in automation TEMPLATES. Creating one makes an ordinary
 * job (always DISABLED, like every new job) that the operator reviews and
 * enables. The Morning brief runs in trust-reads: its one mail read is a
 * read; anything that would send is never part of the run.
 *
 * Wave 7 (#16): the five digests. The two that READ (email drafts, Slack)
 * are trust-reads, because an unattended read needs it (`ask` has nobody to
 * approve the read, so the run would end "denied-tools"); the other three
 * call no tool at all and are `ask`. None of them sends anything.
 */
export const AUTOMATION_TEMPLATES: readonly AutomationTemplateDef[] = [
  {
    id: "morning-brief",
    name: "Daily brief",
    kind: "morning-brief",
    description:
      "Each weekday morning, one run for your day: read your mail (read-only), sort it into Needs action and FYI and draft replies; list today's meetings and free gaps from your calendar; summarise Slack; and list tasks carried over in your daily notes. Each source is used only when it is set up. Nothing is sent: a draft goes out only when you approve it.",
    approvalMode: "trust-reads",
    schedule: { kind: "cron", expr: "30 7 * * 1-5" },
  },
  {
    id: "daily-overview",
    name: "Daily overview",
    kind: "digest",
    digest: "daily-overview",
    description: "Each weekday morning, count today's daily note (agenda, open tasks, quick captures) and today's chat sessions into one overview file in your vault. No model, no tools. The Daily brief already lists your meetings and carried tasks; add this only if you also want the counts as a vault file.",
    approvalMode: "ask",
    schedule: { kind: "cron", expr: "0 8 * * 1-5" },
  },
  {
    id: "session-index",
    name: "Session index",
    kind: "digest",
    digest: "session-index",
    description: "Each Friday evening, list every chat session in this workbench, newest first, in one index file in your vault. No model, no tools.",
    approvalMode: "ask",
    schedule: { kind: "cron", expr: "0 18 * * 5" },
  },
  {
    id: "email-draft",
    name: "Email drafts",
    kind: "digest",
    digest: "email-draft",
    description: "Twice a weekday, read your unread mail through the Daily brief's mail server (read-only) and draft replies into a file in your vault. Nothing is sent. The Daily brief already drafts replies from the same mail; add this only if you also want the drafts as a vault file, as it reads and drafts the mail again.",
    approvalMode: "trust-reads",
    schedule: { kind: "cron", expr: "0 9,14 * * 1-5" },
  },
  {
    id: "slack-digest",
    name: "Slack digest",
    kind: "digest",
    digest: "slack-digest",
    description: "Each weekday afternoon, read recent Slack messages through your Slack MCP server's read tool and summarise them into a file in your vault. Nothing is posted.",
    approvalMode: "trust-reads",
    schedule: { kind: "cron", expr: "0 16 * * 1-5" },
  },
  {
    id: "task-grooming",
    name: "Task grooming",
    kind: "digest",
    digest: "task-grooming",
    description: "Each Monday morning, find open tasks carried across the last week of daily notes and list them by age in a file in your vault. No model, no tools, nothing changed.",
    approvalMode: "ask",
    schedule: { kind: "cron", expr: "0 9 * * 1" },
  },
];

export interface Automations {
  store: AutomationStore;
  runner: AutomationRunner;
  scheduler: Scheduler;
  registerApiRoutes: (api: Router) => void;
  registerWebhookRoute: (app: Express) => void;
  /** "Run now" for one job (same gate as the route); wave 1 uses it for the intro's automations. */
  runJobNow: (id: string) => { ok: true; run: AutomationRun } | { ok: false; status: number; error: string };
}

/** Shared input shape for creating/editing a job or webhook. */
const AutomationInputSchema = z.object({
  name: z.string().min(1),
  /** Jobs only (item 5): "prompt" (default) or "self-build". */
  kind: AutomationJobKindSchema.optional(),
  /** self-build jobs: the build project whose backlog the job drains. */
  projectId: z.string().min(1).optional(),
  /** Wave 7: digest jobs, which digest (validated in resolveJobKind; fixed at creation). */
  digest: z.string().optional(),
  prompt: z.string().default(""),
  agent: z.string().optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  // approvalMode is validated separately so "yolo" gets an explicit message.
  approvalMode: z.string().optional(),
  enabled: z.boolean().optional(),
  /** Fix round F1 (M3): the operator's explicit "run unsandboxed" acknowledgement (self-build jobs). */
  acknowledgeUnsandboxed: z.boolean().optional(),
});

/**
 * Fix round F1 (M3): the plain refusal shown when an unsandboxed self-build job is enabled without the acknowledgement.
 * Finding 4 (2026-10-24): the "install bubblewrap" remedy is Linux-only, so it is said only on Linux.
 */
export function unsandboxedSelfBuildMessage(platform: NodeJS.Platform = process.platform): string {
  const base =
    "This host has no OS sandbox, so a self-build runs the agent's setup and tests as your user, " +
    "able to read your files and use the network. Tick \"I understand\" (acknowledgeUnsandboxed: true) to enable it anyway";
  return platform === "linux"
    ? `${base}, or install bubblewrap (bwrap) so builds run sandboxed.`
    : `${base}. (An OS sandbox for builds, bubblewrap, exists on Linux only; it is not available on ${platform === "win32" ? "Windows" : platform === "darwin" ? "macOS" : platform}.)`;
}
export const UNSANDBOXED_SELF_BUILD_MESSAGE = unsandboxedSelfBuildMessage();

/** Validate the approval mode, rejecting YOLO (never allowed for automations). */
function resolveUnattendedMode(raw: string | undefined): { mode: "ask" | "trust-reads" | "trust" } | { error: string } {
  if (raw === undefined) return { mode: "trust-reads" };
  if (raw === "yolo") return { error: "yolo is not allowed for automations" };
  const parsed = UnattendedApprovalModeSchema.safeParse(raw);
  if (!parsed.success) return { error: `invalid approval mode "${raw}" (allowed: ask, trust-reads, trust)` };
  return { mode: parsed.data };
}

/**
 * Validate an optional webhook rateLimitPerMin. Absent (undefined/null) means
 * "use the fallback" (10 on create, the stored value on edit); anything present
 * must be a positive integer. The old `Number(x) || fallback` silently turned
 * 0 / "abc" into the fallback and let -5 or 1.5 reach the schema parse, which
 * threw and surfaced as a 500.
 */
function resolveRateLimit(raw: unknown, fallback: number): { value: number } | { error: string } {
  if (raw === undefined || raw === null) return { value: fallback };
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw <= 0) {
    return { error: "rateLimitPerMin must be a positive integer" };
  }
  return { value: raw };
}

/** The RunSpec for a scheduled job, for the given trigger. */
function jobRunSpec(job: AutomationJob, trigger: "schedule" | "manual"): RunSpec {
  return {
    ownerKind: "job",
    ownerId: job.id,
    name: job.name,
    prompt: job.prompt,
    ...(job.agent ? { agent: job.agent } : {}),
    ...(job.provider ? { provider: job.provider } : {}),
    ...(job.model ? { model: job.model } : {}),
    approvalMode: job.approvalMode,
    trigger,
  };
}

export function createAutomations(deps: CreateAutomationsDeps): Automations {
  const store = new AutomationStore(deps.automationsFile);
  // A fresh process owns no in-flight run, so any run still recorded as
  // "running" was cut off by a crash/stop/restart — close it out as an error
  // so the run history never shows a phantom run that is "running" forever.
  const interrupted = store.markInterruptedRuns("interrupted by restart");
  if (interrupted > 0) {
    console.warn(`[automations] marked ${interrupted} run(s) left "running" by a previous process as error (interrupted by restart).`);
  }
  const rateLimiter = new RateLimiter();
  const runner = new AutomationRunner({
    config: deps.config,
    store,
    sessions: deps.sessions,
    registry: deps.registry,
    engine: deps.engine,
    toolCtx: deps.toolCtx,
    makeProvider: deps.makeProvider,
    loadAgentsOpts: deps.loadAgentsOpts,
    broadcast: deps.broadcast,
    ...(deps.lessons ? { lessons: deps.lessons } : {}),
    ...(deps.lessons && deps.skills ? { skills: deps.skills } : {}),
    ...(deps.secrets ? { secrets: deps.secrets } : {}),
    ...(deps.budgetGate ? { budgetGate: deps.budgetGate } : {}),
  });
  const scheduler = new Scheduler<AutomationJob>({
    store,
    // The scheduler releases its slot when `done` resolves (run complete).
    runJob: (job: AutomationJob) => beginJob(job, "schedule").done.then(() => undefined),
    ...(deps.paused ? { paused: deps.paused } : {}),
  });

  /**
   * Begin a job's run by type: a prompt job is an unattended chat; a
   * self-build job (item 5) is one backlog pass, recorded as a run with the
   * build it started. The self-build run ends once its build has STARTED (the
   * build has its own lifecycle and is never accepted by an automation).
   */
  function beginJob(job: AutomationJob, trigger: "schedule" | "manual"): { run: AutomationRun; done: Promise<AutomationRun> } {
    if (job.kind === "morning-brief") {
      const mb = deps.morningBrief;
      // Wave 2 (#3): a session-backed task, so the run opens like a chat
      // transcript. Review MAJOR 1: that transcript holds ONLY mail-free text
      // (what was read, the counts, a link to the brief) and the session is
      // LOCKED: it can never be continued, forked, or feed observations and
      // lessons. Mail-derived text (senders, subjects, notes, drafts) lives
      // only in the brief record, which the Brief view renders as plain text.
      return runner.beginTask(
        { ownerKind: "job", ownerId: job.id, name: job.name, trigger },
        async ({ runId }) => {
          if (!mb) return { status: "error", error: "the Morning brief is not available on this server" };
          // Wave 5 (#17): the triage is a model call, so the budget is asked first.
          const budget = deps.budgetGate?.(job.model ?? deps.config.defaultModel);
          if (budget?.blocked) return { status: "error", error: budget.message };
          const r = await mb.run({
            approvalMode: job.approvalMode,
            ...(job.provider ? { provider: job.provider } : {}),
            ...(job.model ? { model: job.model } : {}),
            runId,
          });
          // The run record (not a chat session) carries the mail-free summary
          // and note; the Automations run viewer shows them and links the brief.
          return {
            status: r.status,
            ...(r.error !== undefined ? { error: r.error } : {}),
            ...(r.summary ? { summary: r.summary } : {}),
            ...(r.note ? { note: r.note.replace(/\s*\[Open the brief\]\([^)]*\)/, "") } : {}),
            ...(r.date ? { briefDate: r.date } : {}),
          };
        },
      );
    }
    if (job.kind === "digest") {
      const dg = deps.digests;
      const digest = job.digest;
      // Wave 7 (#16): like the Morning brief, a session-backed task whose
      // transcript is a LOCKED run record holding only mail-free text (what
      // ran, counts, the file path). The digest itself is the vault file.
      return runner.beginTask(
        { ownerKind: "job", ownerId: job.id, name: job.name, trigger },
        async ({ runId }) => {
          if (!dg) return { status: "error", error: "digests are not available on this server" };
          if (!digest) return { status: "error", error: "this digest job names no digest" };
          const r = await dg.run(digest, {
            approvalMode: job.approvalMode,
            ...(job.provider ? { provider: job.provider } : {}),
            ...(job.model ? { model: job.model } : {}),
            runId,
          });
          return {
            status: r.status,
            ...(r.error !== undefined ? { error: r.error } : {}),
            ...(r.summary ? { summary: r.summary } : {}),
            ...(r.note ? { note: r.note } : {}),
            ...(r.file ? { outputFile: r.file } : {}),
          };
        },
      );
    }
    if (job.kind === "self-build") {
      const sb = deps.selfBuild;
      const projectId = job.projectId;
      return runner.beginTask({ ownerKind: "job", ownerId: job.id, name: job.name, trigger }, async () => {
        if (!sb) return { status: "error", error: "self-build is not available on this server" };
        if (!projectId) return { status: "error", error: "self-build job has no projectId" };
        // Wave 5 (#17): a pass starts a build (model calls); the runner asks again on queue/start.
        const budget = deps.budgetGate?.();
        if (budget?.blocked) return { status: "error", error: budget.message };
        return sb.run(projectId);
      });
    }
    return runner.begin(jobRunSpec(job, trigger));
  }

  /**
   * Admit + start a run through the scheduler's shared gate (per-owner overlap
   * guard + global cap + kill switch), returning the started run record or the
   * refusal. `begin` executes inside admit(), so a synchronous throw from it is
   * caught there and the slot released; it surfaces here as `failed`.
   */
  /** Finding 3: attach the live build status to self-build runs (display only; the stored run is unchanged). */
  function withBuildStatus(runs: AutomationRun[]): (AutomationRun & { build?: { id: string; status: string } })[] {
    const lookup = deps.selfBuild?.buildStatus;
    if (!lookup) return runs;
    return runs.map((r) => {
      if (!r.buildId) return r;
      const status = lookup(r.buildId);
      return status ? { ...r, build: { id: r.buildId, status } } : r;
    });
  }

  function startRun(
    key: string,
    spec: RunSpec,
  ): { ok: true; run: AutomationRun } | { ok: false; reason: "overlap" | "cap" | "paused" | "failed"; error?: string } {
    return startRunWith(key, spec.name, () => runner.begin(spec));
  }

  function startRunWith(
    key: string,
    name: string,
    begin: () => { run: AutomationRun; done: Promise<AutomationRun> },
  ): { ok: true; run: AutomationRun } | { ok: false; reason: "overlap" | "cap" | "paused" | "failed"; error?: string } {
    let started: AutomationRun | undefined;
    let launchError: Error | undefined;
    const admission = scheduler.admit(key, name, () => {
      try {
        const begun = begin();
        started = begun.run;
        return begun.done;
      } catch (err) {
        launchError = err as Error;
        throw err;
      }
    });
    if (!admission.ok) return { ok: false, reason: admission.reason };
    if (!started) return { ok: false, reason: "failed", ...(launchError ? { error: launchError.message } : {}) };
    return { ok: true, run: started };
  }

  /** Human-readable refusal text for an overlap / cap / kill-switch admission failure. */
  function refusalMessage(reason: "overlap" | "cap" | "paused"): string {
    if (reason === "paused") return "the kill switch is on: all automations are paused";
    return reason === "overlap"
      ? "a run for this automation is already in progress"
      : `global automation concurrency cap (${scheduler.concurrencyCap}) reached — try again shortly`;
  }

  /** HTTP status for a refusal: overlap 409, cap 429, kill switch 423 (Locked). */
  function refusalStatus(reason: "overlap" | "cap" | "paused"): number {
    return reason === "overlap" ? 409 : reason === "paused" ? 423 : 429;
  }

  /**
   * Validate a job's kind/projectId. Returns the fields to store or an error.
   * A self-build job must name a project the builds registry knows.
   */
  function resolveJobKind(
    kind: AutomationJob["kind"] | undefined,
    projectId: string | undefined,
    digest?: string,
  ): { kind: AutomationJob["kind"]; projectId?: string; digest?: DigestId } | { error: string } {
    const k = kind ?? "prompt";
    if (k === "prompt") return { kind: k };
    if (k === "morning-brief") {
      if (!deps.morningBrief) return { error: "Morning brief jobs are not available on this server" };
      return { kind: k };
    }
    if (k === "digest") {
      if (!deps.digests) return { error: "digest jobs are not available on this server" };
      const d = DigestIdSchema.safeParse(digest);
      if (!d.success) return { error: `a digest job needs a digest (one of ${DigestIdSchema.options.join(", ")})` };
      return { kind: k, digest: d.data };
    }
    if (!deps.selfBuild) return { error: "self-build jobs are not available on this server" };
    if (!projectId) return { error: "a self-build job needs a projectId" };
    if (!deps.selfBuild.hasProject(projectId)) return { error: `unknown build project "${projectId}"` };
    return { kind: k, projectId };
  }

  /**
   * "Run now" for one job, shared by POST /automations/jobs/:id/run and the
   * intro's first-open automations (wave 1). It goes through the same gate as
   * scheduled fires: a run already in flight for this job is a 409 (overlap),
   * a full global cap a 429, the kill switch a 423.
   */
  function runJobNow(id: string): { ok: true; run: AutomationRun } | { ok: false; status: number; error: string } {
    const job = store.getJob(id);
    if (!job) return { ok: false, status: 404, error: "unknown job" };
    const started = startRunWith(`job:${job.id}`, job.name, () => beginJob(job, "manual"));
    if (!started.ok) {
      if (started.reason === "failed") return { ok: false, status: 500, error: `run failed to start: ${started.error ?? "unknown error"}` };
      return { ok: false, status: refusalStatus(started.reason), error: refusalMessage(started.reason) };
    }
    return { ok: true, run: started.run };
  }

  function registerApiRoutes(api: Router): void {
    /* ---------------------------- templates ----------------------------- */

    // Wave 2 (#3): built-in templates; creating one makes a DISABLED job.
    // Wave 7 (#16): the digest templates join it (listed only when this
    // server can run digests).
    const available = (t: AutomationTemplateDef): boolean => (t.kind === "morning-brief" ? Boolean(deps.morningBrief) : Boolean(deps.digests));
    api.get("/automations/templates", (_req, res) => {
      res.json({ templates: AUTOMATION_TEMPLATES.filter(available) });
    });

    api.post("/automations/templates/:id", (req, res) => {
      const t = AUTOMATION_TEMPLATES.find((x) => x.id === req.params.id);
      if (!t || !available(t)) {
        res.status(404).json({ error: "unknown template" });
        return;
      }
      const now = Date.now();
      const job: AutomationJob = AutomationJobSchema.parse({
        id: crypto.randomUUID(),
        name: t.name,
        kind: t.kind,
        ...(t.digest ? { digest: t.digest } : {}),
        prompt: "",
        schedule: t.schedule,
        approvalMode: t.approvalMode,
        // Every template makes a DISABLED job: the operator reviews it first.
        enabled: false,
        createdAt: now,
        updatedAt: now,
      });
      store.putJob(job);
      scheduler.invalidate(job.id);
      res.json({ job });
    });

    /* ------------------------------- jobs ------------------------------- */

    api.get("/automations/jobs", (_req, res) => res.json({ jobs: store.listJobs() }));

    api.post("/automations/jobs", (req, res) => {
      const input = AutomationInputSchema.safeParse(req.body ?? {});
      if (!input.success) {
        res.status(400).json({ error: input.error.message });
        return;
      }
      const schedule = ScheduleSchema.safeParse(req.body?.schedule);
      if (!schedule.success) {
        res.status(400).json({ error: `invalid schedule: ${schedule.error.message}` });
        return;
      }
      if (schedule.data.kind === "cron") {
        try {
          parseCron(schedule.data.expr);
        } catch (err) {
          res.status(400).json({ error: (err as Error).message });
          return;
        }
      }
      const mode = resolveUnattendedMode(input.data.approvalMode);
      if ("error" in mode) {
        res.status(400).json({ error: mode.error });
        return;
      }
      const kind = resolveJobKind(input.data.kind, input.data.projectId, input.data.digest);
      if ("error" in kind) {
        res.status(400).json({ error: kind.error });
        return;
      }
      const now = Date.now();
      // New jobs are ALWAYS created disabled (the brief): the operator reviews
      // and enables them deliberately. Any `enabled` in the body is ignored here.
      const job: AutomationJob = AutomationJobSchema.parse({
        id: crypto.randomUUID(),
        name: input.data.name,
        kind: kind.kind,
        ...(kind.projectId ? { projectId: kind.projectId } : {}),
        ...(kind.digest ? { digest: kind.digest } : {}),
        prompt: input.data.prompt,
        ...(input.data.agent ? { agent: input.data.agent } : {}),
        ...(input.data.provider ? { provider: input.data.provider } : {}),
        ...(input.data.model ? { model: input.data.model } : {}),
        schedule: schedule.data,
        approvalMode: mode.mode,
        enabled: false,
        createdAt: now,
        updatedAt: now,
      });
      store.putJob(job);
      scheduler.invalidate(job.id);
      res.json({ job });
    });

    api.put("/automations/jobs/:id", (req, res) => {
      const existing = store.getJob(req.params.id);
      if (!existing) {
        res.status(404).json({ error: "unknown job" });
        return;
      }
      const input = AutomationInputSchema.safeParse(req.body ?? {});
      if (!input.success) {
        res.status(400).json({ error: input.error.message });
        return;
      }
      const schedule = ScheduleSchema.safeParse(req.body?.schedule);
      if (!schedule.success) {
        res.status(400).json({ error: `invalid schedule: ${schedule.error.message}` });
        return;
      }
      if (schedule.data.kind === "cron") {
        try {
          parseCron(schedule.data.expr);
        } catch (err) {
          res.status(400).json({ error: (err as Error).message });
          return;
        }
      }
      const mode = resolveUnattendedMode(input.data.approvalMode);
      if ("error" in mode) {
        res.status(400).json({ error: mode.error });
        return;
      }
      // A job's kind is fixed at creation; a self-build job may re-point its
      // project. Wave 7: a digest job keeps the digest it was created with
      // (a `digest` in the edit body is ignored).
      const kind = resolveJobKind(existing.kind, input.data.projectId ?? existing.projectId, existing.digest);
      if ("error" in kind) {
        res.status(400).json({ error: kind.error });
        return;
      }
      // Fix round F1 (M3): turning ON an unattended self-build on a host with
      // no OS sandbox means model-written setup/tests run with the user's
      // file access on a schedule. That needs an explicit, recorded yes.
      const enabling = input.data.enabled === true && !existing.enabled;
      const unsandboxed = (deps.sandboxMode?.() ?? "none") === "none";
      let ackAt = existing.unsandboxedAcknowledgedAt;
      if (kind.kind === "self-build" && enabling && unsandboxed) {
        if (input.data.acknowledgeUnsandboxed !== true) {
          res.status(400).json({ error: UNSANDBOXED_SELF_BUILD_MESSAGE });
          return;
        }
        ackAt = Date.now();
      }
      const job: AutomationJob = AutomationJobSchema.parse({
        ...existing,
        name: input.data.name,
        kind: kind.kind,
        projectId: kind.projectId,
        prompt: input.data.prompt,
        agent: input.data.agent,
        provider: input.data.provider,
        model: input.data.model,
        schedule: schedule.data,
        approvalMode: mode.mode,
        // Unlike create, an edit MAY enable/disable the job.
        enabled: input.data.enabled ?? existing.enabled,
        ...(ackAt !== undefined ? { unsandboxedAcknowledgedAt: ackAt } : {}),
        updatedAt: Date.now(),
      });
      store.putJob(job);
      // Re-seed the next fire from now so a schedule/enable change takes effect
      // cleanly (and a disabled job stops firing).
      scheduler.invalidate(job.id);
      res.json({ job });
    });

    api.delete("/automations/jobs/:id", (req, res) => {
      const removed = store.deleteJob(req.params.id);
      scheduler.invalidate(req.params.id);
      res.json({ ok: removed });
    });

    api.post("/automations/jobs/:id/run", (req, res) => {
      const r = runJobNow(req.params.id);
      if (!r.ok) {
        res.status(r.status).json({ error: r.error });
        return;
      }
      res.json({ run: r.run });
    });

    /**
     * The run viewer: a digest run's vault file, read as plain text. Only the
     * path recorded on the run is read, and it must resolve (realpath) inside
     * vault.root, so a request can never name an arbitrary file.
     */
    api.get("/automations/runs/:id/output", (req, res) => {
      const run = store.findRun(String(req.params.id));
      if (!run) return void res.status(404).json({ error: "no such run" });
      if (!run.outputFile) return void res.status(404).json({ error: "this run wrote no file" });
      const vault = deps.config.vault;
      if (!vault) return void res.status(404).json({ error: `vault.root is not set (${SP.notes})`, reason: "no-vault" });
      const problem = vaultRootProblem(vault, deps.config.workspaceRoots);
      if (problem) return void res.status(403).json({ error: problem });
      const root = realpathOrUndefined(path.resolve(vault.root));
      if (!root) return void res.status(404).json({ error: "vault.root does not exist", reason: "no-vault" });
      const real = realpathOrUndefined(path.resolve(root, run.outputFile));
      if (!real) return void res.status(404).json({ error: "the file is gone (moved or deleted)" });
      if (!isWithin(real, root)) return void res.status(403).json({ error: "that file resolves outside vault.root" });
      const st = fs.statSync(real);
      if (!st.isFile() || st.size > 1_000_000) return void res.status(413).json({ error: "the file is too large to show here" });
      res.json({ file: run.outputFile, markdown: fs.readFileSync(real, "utf8") });
    });

    api.get("/automations/jobs/:id/runs", (req, res) => {
      res.json({ runs: withBuildStatus(store.listRuns("job", req.params.id)) });
    });

    /* ----------------------------- webhooks ----------------------------- */

    api.get("/automations/webhooks", (_req, res) => {
      res.json({ webhooks: store.listWebhooks().map(toPublicWebhook) });
    });

    api.post("/automations/webhooks", (req, res) => {
      const input = AutomationInputSchema.safeParse(req.body ?? {});
      if (!input.success) {
        res.status(400).json({ error: input.error.message });
        return;
      }
      const mode = resolveUnattendedMode(input.data.approvalMode);
      if ("error" in mode) {
        res.status(400).json({ error: mode.error });
        return;
      }
      const rate = resolveRateLimit(req.body?.rateLimitPerMin, 10);
      if ("error" in rate) {
        res.status(400).json({ error: rate.error });
        return;
      }
      const rateLimitPerMin = rate.value;
      // The secret is generated here, hashed for storage, and returned to the
      // caller EXACTLY ONCE — it is never recoverable from the server afterward.
      const secret = generateSecret();
      const now = Date.now();
      const webhook: StoredWebhook = StoredWebhookSchema.parse({
        id: crypto.randomUUID(),
        name: input.data.name,
        prompt: input.data.prompt,
        ...(input.data.agent ? { agent: input.data.agent } : {}),
        ...(input.data.provider ? { provider: input.data.provider } : {}),
        ...(input.data.model ? { model: input.data.model } : {}),
        approvalMode: mode.mode,
        rateLimitPerMin,
        enabled: input.data.enabled ?? true,
        createdAt: now,
        updatedAt: now,
        secretHash: hashSecret(secret),
      });
      store.putWebhook(webhook);
      res.json({ webhook: toPublicWebhook(webhook), secret });
    });

    api.put("/automations/webhooks/:id", (req, res) => {
      const existing = store.getWebhook(req.params.id);
      if (!existing) {
        res.status(404).json({ error: "unknown webhook" });
        return;
      }
      const input = AutomationInputSchema.safeParse(req.body ?? {});
      if (!input.success) {
        res.status(400).json({ error: input.error.message });
        return;
      }
      const mode = resolveUnattendedMode(input.data.approvalMode);
      if ("error" in mode) {
        res.status(400).json({ error: mode.error });
        return;
      }
      const rate = resolveRateLimit(req.body?.rateLimitPerMin, existing.rateLimitPerMin);
      if ("error" in rate) {
        res.status(400).json({ error: rate.error });
        return;
      }
      const rateLimitPerMin = rate.value;
      const webhook: StoredWebhook = StoredWebhookSchema.parse({
        ...existing,
        name: input.data.name,
        prompt: input.data.prompt,
        agent: input.data.agent,
        provider: input.data.provider,
        model: input.data.model,
        approvalMode: mode.mode,
        rateLimitPerMin,
        enabled: input.data.enabled ?? existing.enabled,
        updatedAt: Date.now(),
      });
      store.putWebhook(webhook);
      res.json({ webhook: toPublicWebhook(webhook) });
    });

    api.post("/automations/webhooks/:id/rotate", (req, res) => {
      const existing = store.getWebhook(req.params.id);
      if (!existing) {
        res.status(404).json({ error: "unknown webhook" });
        return;
      }
      const secret = generateSecret();
      store.putWebhook({ ...existing, secretHash: hashSecret(secret), updatedAt: Date.now() });
      res.json({ secret });
    });

    api.delete("/automations/webhooks/:id", (req, res) => {
      const removed = store.deleteWebhook(req.params.id);
      rateLimiter.forget(req.params.id);
      res.json({ ok: removed });
    });

    api.get("/automations/webhooks/:id/runs", (req, res) => {
      res.json({ runs: store.listRuns("webhook", req.params.id) });
    });
  }

  function registerWebhookRoute(app: Express): void {
    // The route's OWN body parser, capped at WEBHOOK_BODY_CAP_BYTES (64 KB).
    // createApp mounts this route BEFORE the app-wide 8 MB express.json, so this
    // parser runs first: an oversized body is refused with 413 here and never
    // reaches (or is buffered under) the larger app-wide limit. A parse error is
    // answered as JSON directly rather than via Express's default error page.
    const hookJson = express.json({ limit: WEBHOOK_BODY_CAP_BYTES });
    const parseHookBody: RequestHandler = (req, res, next) => {
      hookJson(req, res, (err?: unknown) => {
        if (!err) return next();
        const type = (err as { type?: string }).type;
        if (type === "entity.too.large") {
          res.status(413).json({ error: `webhook body exceeds ${WEBHOOK_BODY_CAP_BYTES} bytes` });
        } else {
          res.status(400).json({ error: "invalid JSON body" });
        }
      });
    };

    // POST /api/hooks/:id — authenticated by the webhook's OWN bearer secret, NOT
    // the token. Mounted directly on the app (before the token-gated /api router)
    // so requireAuth does not apply. The server still binds to loopback.
    app.post("/api/hooks/:id", parseHookBody, (req, res) => {
      // Adding the parser middleware widens Express's inferred params type, so
      // narrow the route param explicitly (it is always a string for ":id").
      const webhook = store.getWebhook(String(req.params["id"]));
      // Treat an unknown OR disabled webhook identically (do not reveal which).
      if (!webhook || !webhook.enabled) {
        res.status(404).json({ error: "unknown webhook" });
        return;
      }
      const auth = req.headers["authorization"];
      const presented = typeof auth === "string" && auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : "";
      // Constant-time compare against the stored salted hash.
      if (!presented || !verifySecret(presented, webhook.secretHash)) {
        res.status(401).json({ error: "invalid webhook secret" });
        return;
      }
      // Per-webhook rate limit (default 10/min) — checked AFTER auth so an
      // unauthenticated caller cannot consume the budget.
      if (!rateLimiter.tryAcquire(webhook.id, webhook.rateLimitPerMin)) {
        res.status(429).json({ error: "rate limit exceeded" });
        return;
      }
      // The JSON body is available to the prompt template. The route's own
      // parser has already capped the raw body at 64 KB (413 above that);
      // renderPromptTemplate additionally truncates each inserted value to the
      // same cap as a second guard on the rendered prompt.
      const body = (req.body ?? {}) as unknown;
      const prompt = renderPromptTemplate(webhook.prompt, body);
      const spec: RunSpec = {
        ownerKind: "webhook",
        ownerId: webhook.id,
        name: webhook.name,
        prompt,
        ...(webhook.agent ? { agent: webhook.agent } : {}),
        ...(webhook.provider ? { provider: webhook.provider } : {}),
        ...(webhook.model ? { model: webhook.model } : {}),
        approvalMode: webhook.approvalMode,
        trigger: "webhook",
      };
      // Same gate as scheduled + manual runs: per-webhook overlap -> 409, global
      // cap -> 429, kill switch -> 423. An external caller cannot see the server
      // log, so a refused trigger is ALSO recorded as a "skipped" run in the
      // webhook's history.
      const started = startRun(`webhook:${webhook.id}`, spec);
      if (!started.ok) {
        if (started.reason === "failed") {
          res.status(500).json({ error: "run failed to start" });
          return;
        }
        const message = refusalMessage(started.reason);
        const now = Date.now();
        store.addRun({
          id: crypto.randomUUID(),
          ownerKind: "webhook",
          ownerId: webhook.id,
          trigger: "webhook",
          status: "skipped",
          startedAt: now,
          endedAt: now,
          error: message,
        });
        console.log(`[automations] webhook "${webhook.name}": trigger skipped — ${message}.`);
        res.status(refusalStatus(started.reason)).json({ error: message });
        return;
      }
      const { run } = started;
      res.json({ ok: true, runId: run.id, sessionId: run.sessionId });
    });
  }

  return { store, runner, scheduler, registerApiRoutes, registerWebhookRoute, runJobNow };
}

// Referenced for the body cap doc; re-exported so index/tests can assert on it.
export { WEBHOOK_BODY_CAP_BYTES };
