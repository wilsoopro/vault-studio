/**
 * server/session/lifecycle.ts — the learning system's SESSION LIFECYCLE hooks
 * (item 5).
 *
 * Two concrete lifecycle moments drive the learning loop at the session grain:
 *
 *  - SESSION START: the project's lessons are LOADED (and surfaced for the
 *    item-3 injection path). `onSessionStart` reads the live store, so a lesson
 *    saved by an earlier session is picked up by a later one — see the AT in
 *    lifecycle.test.ts, which proves a lesson saved at session-end reloads at
 *    the next start (a FRESH store instance) and is injected.
 *
 *  - SESSION END: candidate lessons are EXTRACTED from that session's
 *    correction observations. "Session end" is defined concretely as EITHER an
 *    explicit end/close action (`end()`, wired to POST /api/sessions/:id/end)
 *    OR an IDLE TIMEOUT (`touch()` arms a per-session timer; after `idleMs` with
 *    no activity it auto-ends). The same `extract()` entry point is the hook a
 *    future context-trim path would call BEFORE dropping older turns, so the
 *    signal in those turns is distilled before it is lost.
 *
 * What extraction writes: a LOW-confidence candidate lesson (source
 * "observation") per troubled tool in the session — NOT a staging proposal.
 * VS-M5: a correction counts against the tools of the turn it CORRECTS (a
 * turn-level correction row, see shared/types.ts ObservationSchema), never the
 * tools the agent used to fix things, so no negative lesson is written about
 * the fixing tool.
 * This is deliberate and PLAN-sanctioned (item 5: "into proposals OR
 * low-confidence lessons"), and it is distinct from the item-4 EVOLVE feature,
 * which stays staging-only and is never changed here. The safety valve is the
 * low starting confidence: a session-extracted lesson sits in the mid band, so
 * it is injected ONLY on a trigger match and DECAYS back to dormancy unless a
 * later confirmation raises it — a weak, self-correcting hint, never a
 * high-confidence rule the agent must follow.
 *
 * Idempotency: the deterministic clusterer (server/evolve/cluster.ts) de-dups a
 * candidate against the live lessons by trigger, so re-ending the same session
 * (or an idle fire that races an explicit end) creates NO duplicates.
 *
 * The idle timer is unref'd (it never keeps the process alive) and every timer
 * is cleared on `stop()` and on an explicit `end()`, so a test or a shutdown
 * never hangs waiting on it. Extraction is wrapped so a store failure can never
 * propagate out of an idle fire.
 *
 * Learning-system design inspired by ECC (MIT, Affaan Mustafa); reimplemented
 * independently, no source copied. See the NOTICE file.
 */
import type { Lesson } from "../../shared/types.js";
import type { LessonStore } from "../lessons/store.js";
import type { ObservationStore } from "../observations/store.js";
import type { RedactOptions } from "../redact.js";
import { clusterObservations } from "../evolve/cluster.js";

/** Default idle time (ms) after the last activity before a session auto-ends. */
export const SESSION_IDLE_END_MS = 30 * 60_000; // 30 minutes
/**
 * Minimum troubled rounds (errors + denials + corrections) on ONE tool, WITHIN
 * a single session, before a candidate lesson is extracted. Lower than the
 * global EVOLVE threshold because a single session is a much smaller sample.
 */
export const SESSION_EXTRACT_MIN_CLUSTER = 2;
/**
 * Starting confidence of a lesson extracted at session end: LOW on purpose. It
 * sits in the mid band [MIN, 0.7), so the item-3 selector injects it ONLY on a
 * trigger match, and it decays back to dormancy unless a later confirmation
 * raises it. An unconfirmed, session-derived hint must never behave like a
 * high-confidence rule.
 */
export const SESSION_EXTRACT_CONFIDENCE = 0.4;
/** How many of a session's observations an extraction reads at most (bounded). */
export const SESSION_EXTRACT_MAX_OBSERVATIONS = 500;

/** How a session ended — recorded on the result and logged. */
export type SessionEndReason = "explicit" | "idle";

/** The outcome of one extraction pass. */
export interface SessionExtractResult {
  /** New candidate lessons written to the live store this pass. */
  created: number;
  /** Candidate clusters the clusterer proposed (0 on a de-duped re-run). */
  candidates: number;
  /** Present on `end()` (not on a bare `extract()`): how the session ended. */
  reason?: SessionEndReason;
}

export interface SessionLifecycleDeps {
  /** The live lesson store (read for start-load + de-dup, written on extract). */
  lessons: Pick<LessonStore, "list" | "create" | "injectable">;
  /** The observation store the session's correction signal is read from. */
  observations: Pick<ObservationStore, "list">;
  /** Injectable clock (tests control it; defaults to Date.now). */
  now?: () => number;
  /** Injectable logger (defaults to console.log). */
  log?: (msg: string) => void;
  /**
   * Idle timeout in ms before a touched session auto-ends. <= 0 DISABLES the
   * idle timer (an explicit `end()` still works). Defaults to
   * SESSION_IDLE_END_MS.
   */
  idleMs?: number;
  /**
   * Master switch for extraction. When false, `onSessionStart` still loads
   * lessons but `end()`/`extract()` write nothing (an operator who wants the
   * injection half of the loop without auto-extraction). Defaults to true.
   */
  extractOnEnd?: boolean;
  /** Per-session trouble threshold (default SESSION_EXTRACT_MIN_CLUSTER). */
  minCluster?: number;
  /** Starting confidence for an extracted lesson (default SESSION_EXTRACT_CONFIDENCE). */
  confidence?: number;
  /** Max observations read per extraction (default SESSION_EXTRACT_MAX_OBSERVATIONS). */
  maxObservations?: number;
  /** Extra literal secrets to scrub from any extracted lesson text. */
  secrets?: string[];
}

export class SessionLifecycle {
  private lessons: Pick<LessonStore, "list" | "create" | "injectable">;
  private observations: Pick<ObservationStore, "list">;
  private now: () => number;
  private log: (msg: string) => void;
  private idleMs: number;
  private extractOnEnd: boolean;
  private minCluster: number;
  private confidence: number;
  private maxObservations: number;
  private redactOpts: RedactOptions;

  /** Per-session armed idle timers; cleared on end()/stop(). */
  private timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(deps: SessionLifecycleDeps) {
    this.lessons = deps.lessons;
    this.observations = deps.observations;
    this.now = deps.now ?? (() => Date.now());
    this.log = deps.log ?? ((msg) => console.log(msg));
    this.idleMs = deps.idleMs ?? SESSION_IDLE_END_MS;
    this.extractOnEnd = deps.extractOnEnd ?? true;
    this.minCluster = deps.minCluster ?? SESSION_EXTRACT_MIN_CLUSTER;
    this.confidence = deps.confidence ?? SESSION_EXTRACT_CONFIDENCE;
    this.maxObservations = deps.maxObservations ?? SESSION_EXTRACT_MAX_OBSERVATIONS;
    this.redactOpts = deps.secrets ? { secrets: deps.secrets } : {};
  }

  /**
   * Session start: load the project's lessons so they are available to this
   * session, (re)arm its idle timer, and return the injectable (active) set.
   * The per-turn injection block is still built at prompt assembly (item 3);
   * this is the "lessons loaded at session start" half of the lifecycle.
   */
  onSessionStart(sessionId: string): Lesson[] {
    this.touch(sessionId);
    return this.lessons.injectable(this.now());
  }

  /**
   * Mark activity on a session: (re)arm its idle timer. A no-op when the idle
   * timer is disabled (idleMs <= 0). The timer is unref'd, so it never keeps the
   * process alive, and a prior timer for the same session is cleared first so
   * activity defers the end rather than stacking timers.
   */
  touch(sessionId: string): void {
    if (this.idleMs <= 0) return;
    const existing = this.timers.get(sessionId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      // The timer owns itself: drop it from the map BEFORE ending so pendingCount
      // is accurate and a racing explicit end finds nothing to clear.
      this.timers.delete(sessionId);
      this.end(sessionId, "idle");
    }, this.idleMs);
    // Never hold the event loop open solely for an idle-end timer.
    if (timer && typeof timer.unref === "function") timer.unref();
    this.timers.set(sessionId, timer);
  }

  /**
   * End a session (explicit close or idle fire): clear its idle timer and run
   * extraction. Never throws — an extraction failure is logged and swallowed so
   * an idle fire can never crash the process.
   */
  end(sessionId: string, reason: SessionEndReason = "explicit"): SessionExtractResult {
    const existing = this.timers.get(sessionId);
    if (existing) {
      clearTimeout(existing);
      this.timers.delete(sessionId);
    }
    let result: SessionExtractResult = { created: 0, candidates: 0 };
    try {
      result = this.extract(sessionId);
    } catch (err) {
      this.log(`[lifecycle] extraction failed for session ${sessionId} (${(err as Error).message}); skipping.`);
    }
    if (result.created > 0) {
      this.log(
        `[lifecycle] session ${sessionId} ended (${reason}): extracted ${result.created} candidate lesson(s) from corrections.`,
      );
    }
    return { ...result, reason };
  }

  /**
   * Extract candidate lessons from ONE session's correction observations. The
   * shared hook: `end()` calls it on close/idle, and a future context-trim path
   * would call it before dropping older turns. Deterministic (reuses the evolve
   * clusterer) and idempotent (the clusterer de-dups against the live lessons by
   * trigger, so a re-run creates nothing new). Writes LOW-confidence candidate
   * lessons only; it never stages a proposal and never writes a skill.
   */
  extract(sessionId: string): SessionExtractResult {
    if (!this.extractOnEnd) return { created: 0, candidates: 0 };
    const now = this.now();
    const sessionObs = this.observations
      .list(this.maxObservations)
      .filter((o) => o.session === sessionId);
    if (sessionObs.length === 0) return { created: 0, candidates: 0 };

    const proposals = clusterObservations({
      observations: sessionObs,
      existingLessons: this.lessons.list(now),
      now,
      minCluster: this.minCluster,
      ...(this.redactOpts.secrets ? { redact: this.redactOpts } : {}),
    });
    // Item 5 extracts LESSONS only; skill clusters are the evolve feature's job.
    const candidates = proposals.filter((p) => p.kind === "lesson");

    let created = 0;
    for (const p of candidates) {
      this.lessons.create(
        {
          trigger: p.trigger,
          action: p.action,
          negative: p.negative,
          scope: p.scope,
          ...(p.agent ? { agent: p.agent } : {}),
          source: "observation",
          confidence: this.confidence,
        },
        now,
      );
      created++;
    }
    return { created, candidates: candidates.length };
  }

  /** The number of sessions with an armed idle timer (for tests + diagnostics). */
  pendingCount(): number {
    return this.timers.size;
  }

  /** Clear every armed idle timer. Idempotent; called on server shutdown. */
  stop(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}
