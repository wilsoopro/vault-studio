/**
 * server/brief/keeper.ts — makes sure today's Daily brief happens.
 *
 * The automations scheduler fires an enabled job at its slot, but only if
 * Studio is running then, and it never catches up a missed slot (by design:
 * scheduler.ts, "no catch-up storm"). A morning summary needs both cases
 * covered, so this does it for the Daily brief job only:
 *
 *  - catch-up: Studio opened after today's slot and the job has not run
 *    today → run it once, CATCH_UP_GRACE_MS after the slot (so the scheduler
 *    itself fires first when Studio was open at the slot);
 *  - held: today's run failed on an expired sign-in (a hold, notify.ts) →
 *    run it again every PROBE_EVERY_MS, at most MAX_ATTEMPTS a day, until it
 *    works. The run itself releases the hold and posts the summary.
 *
 * It only ever starts the enabled Daily brief job, through the same Run now
 * gate as the button (the kill switch, the budget and the run cap apply). A
 * disabled job is never run. It writes nothing itself.
 */
import type { AutomationJob, AutomationRun, BriefHold } from "../../shared/types.js";
import { nextRun } from "../../shared/cron.js";
import { PROBE_EVERY_MS } from "./notify.js";

export const TICK_MS = 60_000;
export const CATCH_UP_GRACE_MS = 2 * 60_000;
export const MAX_ATTEMPTS = 60;

export interface KeeperDeps {
  listJobs: () => AutomationJob[];
  listRuns: (jobId: string) => AutomationRun[];
  runJobNow: (id: string) => { ok: true } | { ok: false; status: number; error: string };
  hasBrief: (date: string) => boolean;
  hold: (date: string) => BriefHold | undefined;
  today: () => string;
  now?: () => number;
  log?: (m: string) => void;
}

export type KeeperDecision = { run: false; why: string } | { run: true; jobId: string; why: "catch-up" | "held" };

/** Start of the server's local day (cron reasons in server-local time, shared/cron.ts). */
function startOfLocalDay(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** What the keeper would do now. Pure apart from its deps; tests drive it directly. */
export function decide(deps: KeeperDeps, now: number): KeeperDecision {
  const job = deps.listJobs().find((j) => j.kind === "morning-brief" && j.enabled);
  if (!job) return { run: false, why: "no enabled Daily brief job" };
  const dayStart = startOfLocalDay(now);
  const slot = nextRun(job.schedule, new Date(dayStart - 1));
  if (!slot || slot.getTime() >= dayStart + 86_400_000) return { run: false, why: "not scheduled today" };
  if (now < slot.getTime() + CATCH_UP_GRACE_MS) return { run: false, why: "before today's slot" };
  const date = deps.today();
  if (deps.hasBrief(date)) return { run: false, why: "today's brief exists" };
  const runs = deps.listRuns(job.id).filter((r) => r.startedAt >= dayStart);
  if (runs.some((r) => r.status === "running")) return { run: false, why: "a run is in progress" };
  if (runs.length === 0) return { run: true, jobId: job.id, why: "catch-up" };
  const hold = deps.hold(date);
  if (!hold) return { run: false, why: "today's run failed for a reason other than sign-in" };
  if (hold.attempts >= MAX_ATTEMPTS) return { run: false, why: "gave up for today" };
  const last = Math.max(hold.lastAttemptAt, ...runs.map((r) => r.startedAt));
  if (now - last < PROBE_EVERY_MS) return { run: false, why: "waiting before the next try" };
  return { run: true, jobId: job.id, why: "held" };
}

export function createKeeper(deps: KeeperDeps) {
  const now = deps.now ?? (() => Date.now());
  const log = deps.log ?? ((m: string) => console.log(m));
  let timer: ReturnType<typeof setInterval> | undefined;
  let lastRefusal = "";

  function tick(): KeeperDecision {
    let d: KeeperDecision;
    try {
      d = decide(deps, now());
    } catch (err) {
      log(`[brief] keeper check failed: ${(err as Error).message}`);
      return { run: false, why: "error" };
    }
    if (!d.run) return d;
    const r = deps.runJobNow(d.jobId);
    if (r.ok) {
      lastRefusal = "";
      log(`[brief] ${d.why === "catch-up" ? "catching up today's missed Daily brief" : "trying the held Daily brief again"}`);
    } else if (r.error !== lastRefusal) {
      // Logged once per reason (the kill switch, the budget), not every minute.
      lastRefusal = r.error;
      log(`[brief] could not start the Daily brief (${d.why}): ${r.error}`);
    }
    return d;
  }

  return {
    tick,
    start(): void {
      if (timer) return;
      timer = setInterval(tick, TICK_MS);
      timer.unref?.();
      // First look shortly after start, once MCP servers have had a moment to connect.
      setTimeout(tick, 15_000).unref?.();
    },
    stop(): void {
      if (timer) clearInterval(timer);
      timer = undefined;
    },
  };
}

export type Keeper = ReturnType<typeof createKeeper>;
