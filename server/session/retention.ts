/**
 * server/session/retention.ts — the session retention sweep (overhaul W3-H).
 *
 * `retention.sessionsDays` (0 = keep forever, the default) is read from the
 * LIVE config on every sweep, so a Settings save takes effect at the next
 * sweep without a restart. One sweep runs at start-up and then once a day.
 * The timer is unref'd and `stop()` clears it on shutdown. Logs counts only,
 * never a session id or title.
 */
import type { Config } from "../../shared/types.js";
import type { SessionStore } from "./store.js";

export const RETENTION_SWEEP_MS = 24 * 60 * 60 * 1000;

export interface RetentionSweeper {
  /** Run one sweep now; returns how many sessions were deleted. */
  sweep(now?: number): number;
  stop(): void;
}

export function startSessionRetention(
  sessions: Pick<SessionStore, "pruneOlderThan">,
  config: Pick<Config, "retention">,
  log: (line: string) => void = console.log,
  opts: { intervalMs?: number; runNow?: boolean } = {},
): RetentionSweeper {
  const sweep = (now: number = Date.now()): number => {
    const days = config.retention?.sessionsDays ?? 0;
    if (!(days > 0)) return 0;
    try {
      const removed = sessions.pruneOlderThan(days, now).length;
      if (removed > 0) log(`[vault-studio] retention: deleted ${removed} session(s) idle for more than ${days} day(s).`);
      return removed;
    } catch (err) {
      log(`[vault-studio] retention sweep failed: ${(err as Error).message}`);
      return 0;
    }
  };
  if (opts.runNow !== false) sweep();
  const timer = setInterval(() => sweep(), opts.intervalMs ?? RETENTION_SWEEP_MS);
  timer.unref?.();
  return { sweep, stop: () => clearInterval(timer) };
}
