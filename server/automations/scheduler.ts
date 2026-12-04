/**
 * server/automations/scheduler.ts — the in-process job scheduler.
 *
 * Design:
 *  - A low-frequency tick (default 20s; cron granularity is one minute) checks
 *    each enabled job's persisted next-fire time.
 *  - When a job is due, its NEXT fire time is advanced from `now` BEFORE the run
 *    starts, so a slow or missed tick never builds a backlog ("no catch-up
 *    storm"): at most one fire per schedule slot, and a slot the server slept
 *    through is simply skipped.
 *  - One run at a time PER JOB: a job already running has its next fire skipped
 *    and logged (overlap).
 *  - A GLOBAL cap (default 2) bounds concurrent runs across all jobs; a fire
 *    over the cap is skipped and logged.
 *  - Manual "Run now" and webhook triggers go through the SAME gate (admit()),
 *    so they share the per-owner overlap guard and the global cap.
 *  - On start, any job whose persisted next-fire is already in the past (the
 *    server was down across it) is logged as missed and re-seeded to the next
 *    FUTURE fire — never run retroactively.
 *  - Disabled jobs never fire and hold no next-fire bookkeeping.
 *
 * The scheduler owns no provider/session logic; it calls an injected `runJob`
 * that resolves when the run completes (so the concurrency slot is released).
 */
import type { AutomationJob } from "../../shared/types.js";
import { nextRun, type Schedule } from "../../shared/cron.js";
import type { AutomationStore } from "./store.js";

/**
 * The outcome of asking the scheduler to start a run: admitted, or refused
 * because the same owner already has a run in flight (`overlap`) or the global
 * concurrency cap is full (`cap`).
 */
export type Admission = { ok: true } | { ok: false; reason: "overlap" | "cap" | "paused" };

/**
 * The minimal job shape the scheduler needs: identity, enablement, and a
 * schedule it can advance. `AutomationJob` satisfies this, and so does the
 * learning system's single evolve job — which is why the SAME scheduler can
 * drive both without the scheduler knowing anything about prompts, approval
 * modes, or what a "run" actually does (that is the injected `runJob`).
 */
export interface SchedulableJob {
  id: string;
  name: string;
  enabled: boolean;
  schedule: Schedule;
}

/**
 * The store surface the scheduler reads: the job list plus the per-job next-fire
 * bookkeeping. `AutomationStore` implements it for `AutomationJob`; the evolve
 * store implements it for its single job. Extracting this interface (instead of
 * hardcoding `AutomationStore`) is what lets a second feature reuse the
 * scheduler without any change to its firing logic.
 */
export interface SchedulerStore<J extends SchedulableJob = AutomationJob> {
  listJobs(): J[];
  getNextRun(jobId: string): number | undefined;
  setNextRun(jobId: string, at: number): void;
  clearNextRun(jobId: string): void;
}

export interface SchedulerDeps<J extends SchedulableJob = AutomationJob> {
  store: SchedulerStore<J>;
  /** Fire a job; the returned promise resolves when the run has completed. */
  runJob: (job: J) => Promise<void>;
  /** Injectable clock (tests control it; defaults to Date.now). */
  now?: () => number;
  /** Injectable logger (defaults to console.log). */
  log?: (msg: string) => void;
  /** Tick interval in ms (default 20_000). */
  tickMs?: number;
  /** Global concurrent-run cap (default 2). */
  maxConcurrent?: number;
  /**
   * Phase 3 item 5: the global kill switch, read on every admission. While it
   * returns true no run is admitted (scheduled, manual or webhook); due slots
   * are still advanced, so resuming never replays what was paused.
   */
  paused?: () => boolean;
}

export class Scheduler<J extends SchedulableJob = AutomationJob> {
  private store: SchedulerStore<J>;
  private runJob: (job: J) => Promise<void>;
  private now: () => number;
  private log: (msg: string) => void;
  private tickMs: number;
  private maxConcurrent: number;
  private paused: () => boolean;

  private timer?: ReturnType<typeof setInterval>;
  private started = false;
  /** Owner keys ("job:<id>" / "webhook:<id>") with a run in flight — the per-owner overlap guard. */
  private running = new Set<string>();
  /** Current number of in-flight runs — the global cap counter. */
  private activeRuns = 0;

  constructor(deps: SchedulerDeps<J>) {
    this.store = deps.store;
    this.runJob = deps.runJob;
    this.now = deps.now ?? (() => Date.now());
    this.log = deps.log ?? ((msg) => console.log(msg));
    this.tickMs = deps.tickMs ?? 20_000;
    this.maxConcurrent = deps.maxConcurrent ?? 2;
    this.paused = deps.paused ?? (() => false);
  }

  /** Begin ticking. Idempotent. Re-seeds next-fire times and logs missed runs. */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.seedOnStart();
    // tick() is async; a rejection here (e.g. a store write failing) must be
    // logged, never left as an unhandled rejection that could crash the process.
    this.timer = setInterval(() => {
      this.tick().catch((err) => this.log(`[automations] scheduler tick failed: ${(err as Error).message}`));
    }, this.tickMs);
    // Do not keep the event loop alive solely for the scheduler tick.
    if (this.timer && typeof this.timer.unref === "function") this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.started = false;
  }

  /**
   * Forget a job's cached next-fire so the next tick re-seeds it from `now`.
   * Called when a job is created/edited/enabled so a schedule change takes
   * effect without running a stale slot.
   */
  invalidate(jobId: string): void {
    this.store.clearNextRun(jobId);
  }

  /**
   * On start, re-seed each enabled job's next fire from NOW. A persisted
   * next-fire already in the past means the server slept across one or more
   * slots: log it as missed and skip to the next future fire (no catch-up).
   */
  private seedOnStart(): void {
    const now = this.now();
    for (const job of this.store.listJobs()) {
      if (!job.enabled) {
        this.store.clearNextRun(job.id);
        continue;
      }
      const persisted = this.store.getNextRun(job.id);
      if (persisted !== undefined && persisted <= now) {
        this.log(
          `[automations] job "${job.name}": scheduled run(s) were missed while the server was down — skipping to the next fire (no catch-up).`,
        );
      }
      const next = nextRun(job.schedule, new Date(now));
      if (next) this.store.setNextRun(job.id, next.getTime());
      else this.store.clearNextRun(job.id);
    }
  }

  /**
   * One scheduler tick. Public so tests can drive it deterministically with an
   * explicit `now`. Fires every enabled job whose next-fire time has arrived.
   */
  async tick(nowArg?: number): Promise<void> {
    const now = nowArg ?? this.now();
    for (const job of this.store.listJobs()) {
      if (!job.enabled) continue;

      const next = this.store.getNextRun(job.id);
      if (next === undefined) {
        // Newly enabled or invalidated: seed from now; do NOT fire this tick
        // (a schedule change should not immediately trigger a run).
        const seeded = nextRun(job.schedule, new Date(now));
        if (seeded) this.store.setNextRun(job.id, seeded.getTime());
        continue;
      }
      if (next > now) continue; // not due yet

      // Advance to the next FUTURE fire before running, so a backlog never
      // accumulates — a slot we were too busy/asleep for is skipped, not queued.
      const after = nextRun(job.schedule, new Date(now));
      if (after) this.store.setNextRun(job.id, after.getTime());
      else this.store.clearNextRun(job.id);

      this.fire(job);
    }
  }

  /** Apply the overlap + global-cap guards, then launch the run. */
  private fire(job: J): void {
    const admission = this.admit(`job:${job.id}`, job.name, () => this.runJob(job));
    if (admission.ok) return;
    if (admission.reason === "overlap") {
      this.log(`[automations] job "${job.name}": previous run still active — skipping this fire (overlap).`);
    } else if (admission.reason === "paused") {
      this.log(`[automations] job "${job.name}": kill switch is on — skipping this fire.`);
    } else {
      this.log(`[automations] job "${job.name}": global concurrency cap (${this.maxConcurrent}) reached — skipping this fire.`);
    }
  }

  /**
   * The ONE admission gate every run goes through — scheduled fires, manual
   * "Run now", and webhook triggers — so the per-owner overlap guard and the
   * global concurrency cap apply no matter how a run was started.
   *
   * `key` identifies the owner ("job:<id>" / "webhook:<id>"); a key already in
   * flight is refused with `overlap`, and a launch over the global cap with
   * `cap`. On admission `launch` is called and its slot is held until the
   * returned promise settles. A `launch` that THROWS synchronously (e.g. the
   * runner failing to create the run's session) or rejects is logged and its
   * slot is released immediately — otherwise a throwing runner would leak the
   * per-owner and global counters and wedge the scheduler for good.
   */
  admit(key: string, label: string, launch: () => Promise<unknown>): Admission {
    // The kill switch outranks everything: checked first, so a paused server
    // reports "paused" rather than a misleading overlap/cap refusal.
    if (this.paused()) return { ok: false, reason: "paused" };
    if (this.running.has(key)) return { ok: false, reason: "overlap" };
    if (this.activeRuns >= this.maxConcurrent) return { ok: false, reason: "cap" };
    this.running.add(key);
    this.activeRuns++;
    let pending: Promise<unknown>;
    try {
      pending = launch();
    } catch (err) {
      // Convert a synchronous throw into the same rejection path below.
      pending = Promise.reject(err);
    }
    pending
      .catch((err) => this.log(`[automations] "${label}": run failed: ${(err as Error).message}`))
      .finally(() => {
        this.running.delete(key);
        this.activeRuns -= 1;
      });
    return { ok: true };
  }

  /** The configured global concurrent-run cap (for API error messages). */
  get concurrencyCap(): number {
    return this.maxConcurrent;
  }
}
