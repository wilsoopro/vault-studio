/**
 * server/automations/runner.ts — execute one unattended automation run.
 *
 * A run (whether from the scheduler, a manual "Run now", or a webhook) creates a
 * fresh chat session titled "<name> - <time>" so its transcript opens in the
 * normal chat UI, then drives runChat() with an UNATTENDED approval policy:
 * there is no human, so any tool that needs approval is auto-DENIED and logged.
 * The run is recorded (start/end/status/trigger/sessionId/error) and start +
 * finish events are broadcast on the AUTOMATION_STREAM pseudo-session so the
 * Automations view live-refreshes.
 *
 * The engine handed in here is the automations' OWN ApprovalEngine, built with a
 * dormant YoloController — a globally-active interactive YOLO grant must NEVER
 * cause an automation to auto-approve (YOLO is not allowed for automations).
 */
import crypto from "node:crypto";
import type {
  ApprovalMode,
  AutomationRun,
  Config,
  ProviderMessage,
  RunTrigger,
  SseEvent,
  UnattendedApprovalMode,
} from "../../shared/types.js";
import { AUTOMATION_STREAM } from "../../shared/types.js";
import type { SessionStore } from "../session/store.js";
import type { ToolContext, ToolRegistry } from "../tools/registry.js";
import type { ApprovalEngine } from "../approval/engine.js";
import type { Provider } from "../providers/base.js";
import { runChat } from "../sse.js";
/** Default whole-run deadline for unattended automation runs. */
export const AUTOMATION_RUN_DEADLINE_MS = 10 * 60 * 1000;
import { consumeChatRun } from "../chat-run.js";
import { loadAgents, type LoadAgentsOptions } from "../agents/loader.js";
import { providerConfigOf, resolveProviderName } from "../providers/registry.js";
import { buildLessonInjection } from "../lessons/inject.js";
import { joinSuffixBlocks } from "../evolve/skills.js";
import type { LessonStore } from "../lessons/store.js";
import type { AutomationStore } from "./store.js";
import type { SecretSource } from "../redact.js";
import type { GateResult } from "../usage/budget.js";

/** What to run, resolved from a job or (templated) webhook. */
export interface RunSpec {
  ownerKind: "job" | "webhook";
  ownerId: string;
  name: string;
  /** The final prompt (already templated for a webhook). */
  prompt: string;
  agent?: string;
  provider?: string;
  model?: string;
  approvalMode: UnattendedApprovalMode;
  trigger: RunTrigger;
}

export interface AutomationRunnerDeps {
  config: Config;
  store: AutomationStore;
  sessions: SessionStore;
  registry: ToolRegistry;
  /** The yolo-free engine dedicated to automations. */
  engine: ApprovalEngine;
  /** A tool context WITHOUT spawn_subagent (automations do not fan out). */
  toolCtx: ToolContext;
  makeProvider: (name: string) => Provider;
  loadAgentsOpts: LoadAgentsOptions;
  broadcast: (session: string, ev: SseEvent) => void;
  /**
   * Item 3 (optional): the lesson store. When present, the run's prompt gets
   * re-injected lessons (framed as reference data) exactly as an interactive
   * turn would, and each applied lesson's applied count is bumped. Absent => no
   * injection, so runs behave exactly as before this field existed.
   */
  lessons?: LessonStore;
  /**
   * VS-M6 (optional): build the accepted-skills prompt block. Consulted only
   * inside the lesson-injection guard, so a run gets skills exactly when it
   * gets lessons. Absent => no skills block.
   */
  skills?: () => string;
  /**
   * Round S1 (A2, optional): the live secret list used to scrub a run error
   * before it is saved in the run's session history.
   */
  secrets?: SecretSource;
  /**
   * Wave 5 (#17, optional): the usage budget gate, asked before the run's
   * model is called. A refusal finishes the run as "error" with the
   * `budget_blocked: …` message and nothing reaches the model.
   */
  budgetGate?: (model?: string) => GateResult;
}

/** Compact, timezone-stable "YYYY-MM-DD HH:MM" label for a run's session title. */
export function formatRunTime(ts: number): string {
  return new Date(ts).toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

export class AutomationRunner {
  private deps: AutomationRunnerDeps;

  constructor(deps: AutomationRunnerDeps) {
    this.deps = deps;
  }

  /**
   * Phase 3 item 5: start a run that is NOT a chat (a `self-build` job). The
   * run is recorded and broadcast exactly like a chat run, but has no session;
   * `task` does the work and reports the terminal status. Same guarantees as
   * begin(): `done` always RESOLVES (a throwing task finishes as "error"), so
   * the scheduler always gets its concurrency slot back.
   */
  beginTask(
    spec: { ownerKind: "job" | "webhook"; ownerId: string; name: string; trigger: RunTrigger },
    task: (ctx: { runId: string; sessionId?: string }) => Promise<{
      status: "ok" | "error" | "skipped" | "denied-tools";
      error?: string;
      buildId?: string;
      summary?: string;
      note?: string;
      outputFile?: string;
      briefDate?: string;
    }>,
    opts: { withSession?: boolean; lockSession?: boolean } = {},
  ): { run: AutomationRun; done: Promise<AutomationRun> } {
    // Wave 2: a task may ask for a session (the Morning brief does), so its
    // run has a transcript to open in the chat UI like a prompt run. Review
    // MAJOR 1: `lockSession` makes it a read-only record that can never be
    // continued or forked (see SessionMetaSchema.locked).
    const startedAt = Date.now();
    const session = opts.withSession
      ? this.deps.sessions.create({ title: `${spec.name} - ${formatRunTime(startedAt)}`, ...(opts.lockSession ? { locked: true } : {}) })
      : undefined;
    const run: AutomationRun = {
      id: crypto.randomUUID(),
      ownerKind: spec.ownerKind,
      ownerId: spec.ownerId,
      trigger: spec.trigger,
      status: "running",
      startedAt,
      ...(session ? { sessionId: session.id } : {}),
    };
    this.deps.store.addRun(run);
    this.broadcastRun(run);
    const done = (async (): Promise<AutomationRun> => {
      let patch: Partial<AutomationRun>;
      try {
        const r = await task({ runId: run.id, ...(session ? { sessionId: session.id } : {}) });
        patch = {
          status: r.status,
          ...(r.error !== undefined ? { error: r.error } : {}),
          ...(r.buildId ? { buildId: r.buildId } : {}),
          ...(r.summary ? { summary: r.summary } : {}),
          ...(r.note ? { note: r.note } : {}),
          ...(r.outputFile ? { outputFile: r.outputFile } : {}),
          ...(r.briefDate ? { briefDate: r.briefDate } : {}),
        };
      } catch (err) {
        patch = { status: "error", error: err instanceof Error ? err.message : String(err) };
      }
      const endedAt = Date.now();
      let updated: AutomationRun = { ...run, ...patch, endedAt };
      try {
        updated = this.deps.store.updateRun(run.id, { ...patch, endedAt }) ?? updated;
      } catch {
        // Keep the in-memory terminal record if the store write fails.
      }
      try {
        this.broadcastRun(updated);
      } catch {
        // Cosmetic.
      }
      return updated;
    })();
    return { run, done };
  }

  /** Broadcast a run's current state on the automations pseudo-session. */
  private broadcastRun(run: AutomationRun): void {
    this.deps.broadcast(AUTOMATION_STREAM, { type: "automation", run });
  }

  /**
   * Finish a run as "error" — used both for a misconfiguration found before the
   * model runs and for any throw/rejection mid-run. Defensive on purpose: a
   * failing broadcast or a failing store write (the write may be the very thing
   * that threw) must not stop the run from being finalised, and this must never
   * itself throw, so the caller's `done` promise always resolves and the
   * scheduler releases the run's per-job/global concurrency slot.
   */
  private finishError(run: AutomationRun, sessionId: string, message: string): AutomationRun {
    const endedAt = Date.now();
    const fallback: AutomationRun = { ...run, status: "error", endedAt, error: message };
    // Surface the reason in the session transcript too, so opening it explains.
    try {
      this.deps.broadcast(sessionId, { type: "error", message });
    } catch {
      // A failing broadcast must not keep the run from being finalised.
    }
    let updated = fallback;
    try {
      updated = this.deps.store.updateRun(run.id, { status: "error", endedAt, error: message }) ?? fallback;
    } catch {
      // The store write may be exactly what failed; keep the in-memory terminal
      // record so the returned value (and the UI) still read "error".
    }
    try {
      this.broadcastRun(updated);
    } catch {
      // Ignore: the record is already finalised; a failed broadcast is cosmetic.
    }
    return updated;
  }

  /**
   * Start a run. Returns immediately with the "running" record (so a manual
   * trigger's HTTP response is fast) plus a `done` promise that resolves with
   * the terminal record — the scheduler awaits it to release its concurrency
   * slot.
   */
  begin(spec: RunSpec): { run: AutomationRun; done: Promise<AutomationRun> } {
    const startedAt = Date.now();
    const runId = crypto.randomUUID();

    const agents = loadAgents(this.deps.loadAgentsOpts);
    const agent = agents.find((a) => a.name === spec.agent) ?? agents[0];

    // The run gets a session up-front so there is always a transcript to open,
    // even when the run fails to start.
    const session = this.deps.sessions.create({
      title: `${spec.name} - ${formatRunTime(startedAt)}`,
      ...(agent ? { agent: agent.name } : {}),
      ...(spec.provider ? { provider: spec.provider } : {}),
      ...(spec.model ? { model: spec.model } : {}),
    });

    const run: AutomationRun = {
      id: runId,
      ownerKind: spec.ownerKind,
      ownerId: spec.ownerId,
      trigger: spec.trigger,
      status: "running",
      startedAt,
      sessionId: session.id,
    };
    this.deps.store.addRun(run);
    this.broadcastRun(run);

    // Resolve the agent/provider/model; a misconfiguration finishes as "error".
    if (!agent) {
      const errRun = this.finishError(run, session.id, "no agent available for this run");
      return { run: errRun, done: Promise.resolve(errRun) };
    }
    const providerName = resolveProviderName(this.deps.config, spec.provider ?? agent.provider);
    const model = spec.model ?? agent.model ?? this.deps.config.defaultModel ?? "";
    // Round S2 (#5): own-key lookup, so a provider named "constructor" is unknown.
    if (!providerConfigOf(this.deps.config, providerName)) {
      const errRun = this.finishError(run, session.id, `no provider configured (unknown provider "${providerName}")`);
      return { run: errRun, done: Promise.resolve(errRun) };
    }
    if (!model) {
      const errRun = this.finishError(run, session.id, "no model configured for this run");
      return { run: errRun, done: Promise.resolve(errRun) };
    }
    // Wave 5 (#17): a blocking budget refuses the run before its model is
    // called (fail-closed: an unknown spend or an unpriced model refuses too).
    const budget = this.deps.budgetGate?.(model);
    if (budget?.blocked) {
      const errRun = this.finishError(run, session.id, budget.message);
      return { run: errRun, done: Promise.resolve(errRun) };
    }

    // The prompt is persisted as the first user turn inside `done` below, so a
    // session-write failure there finalises the run as "error" like any other.
    const userMessage: ProviderMessage = { role: "user", content: spec.prompt };

    // Unattended approval: there is no human, so a tool that needs approval is
    // auto-DENIED (and the denylist still applies inside the engine). This runs
    // under the automations' yolo-free engine, so a global interactive YOLO
    // grant can never auto-approve here.
    //
    // The whole run is wrapped so that ANY failure mid-run — a provider or tool
    // error that escapes the stream, a session write that throws, or the run's
    // own finalising store write — still finishes the run record as "error"
    // (with the error text) and lets `done` RESOLVE. The scheduler releases the
    // run's per-job and global concurrency slot when `done` settles, so a `done`
    // that rejected (or never settled) would otherwise leave the record
    // "running" forever and leak the slot.
    const done = (async (): Promise<AutomationRun> => {
      try {
        // Persist the prompt as the first user turn.
        this.deps.sessions.append(session.id, userMessage);
        const provider = this.deps.makeProvider(providerName);
        // Prompt assembly (item 3): re-inject the lessons relevant to this run's
        // prompt, framed as reference data. Best-effort — a lessons read/write
        // failure must never fail the run — so it is guarded and falls back to
        // no injection. The applied-count bump shares the guard.
        let systemSuffix = "";
        let appliedLessonIds: string[] = [];
        if (this.deps.lessons) {
          try {
            const injection = buildLessonInjection(this.deps.lessons, {
              text: spec.prompt,
              ...(agent ? { agent: agent.name } : {}),
            });
            systemSuffix = injection.block;
            appliedLessonIds = injection.ids;
            if (appliedLessonIds.length > 0) this.deps.lessons.markApplied(appliedLessonIds, Date.now(), session.id);
          } catch {
            /* lesson re-injection is best-effort; never fail an automation run */
          }
          // VS-M6: accepted skills, only for a run that also gets lessons.
          if (this.deps.skills) {
            try {
              systemSuffix = joinSuffixBlocks(systemSuffix, this.deps.skills());
            } catch {
              /* skill injection is best-effort; never fail an automation run */
            }
          }
        }
        const summary = await consumeChatRun({
          session: session.id,
          sessions: this.deps.sessions,
          broadcast: this.deps.broadcast,
          ...(this.deps.secrets ? { secrets: this.deps.secrets } : {}),
          model,
          events: runChat({
            provider,
            registry: this.deps.registry,
            engine: this.deps.engine,
            toolCtx: this.deps.toolCtx,
            agent,
            model,
            messages: [userMessage],
            approvalMode: spec.approvalMode as ApprovalMode,
            waitForApproval: async (reqA) => ({
              id: reqA.id,
              decision: "deny",
              auto: true,
              reason: `unattended ${spec.approvalMode}: tool needs approval, auto-denied (no human present)`,
            }),
            // A fresh, empty session-trust set: an automation can never carry an
            // "approve for session" grant forward (nothing approves it).
            sessionTrust: new Set<string>(),
            // Whole-run wall-clock deadline: a provider/tool that ignores cancellation
            // cannot hold the scheduler slot forever (runChat races and abandons it).
            deadlineAt: Date.now() + AUTOMATION_RUN_DEADLINE_MS,
            ...(systemSuffix ? { systemSuffix } : {}),
            ...(appliedLessonIds.length > 0 ? { appliedLessonIds } : {}),
          }),
        });
        const updated =
          this.deps.store.updateRun(run.id, {
            status: summary.status,
            endedAt: Date.now(),
            ...(summary.error !== undefined ? { error: summary.error } : {}),
          }) ?? { ...run, status: summary.status, endedAt: Date.now() };
        this.broadcastRun(updated);
        return updated;
      } catch (err) {
        // A throw/rejection anywhere above (provider/tool error, session write,
        // or the finalising store write) must still finalise the run as "error".
        const message = err instanceof Error ? err.message : String(err);
        return this.finishError(run, session.id, message);
      }
    })();

    return { run, done };
  }
}
