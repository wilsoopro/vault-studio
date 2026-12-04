/**
 * server/builds/children.ts — the process groups this server has started for
 * setup / verify / agent CLIs (fix round F1, M4).
 *
 * Every such child is spawned `detached` (its own process group on posix) so
 * a timeout can signal its whole tree. The flip side is that nothing kills
 * those groups when the SERVER goes away: a SIGTERM'd server used to exit
 * with an agent CLI and its test runners still running. This registry lets
 * the shutdown hook signal every live group, and procStartTime() lets the
 * boot reaper tell "the group a crashed predecessor left behind" from "an
 * unrelated process that later got the same pid".
 */
import fs from "node:fs";
import { killWindowsTree } from "../providers/cli/wintree.js";

const live = new Set<number>();

/** Record a detached child (its pid is its process-group id). Returns the untrack function. */
export function trackChild(pid: number | undefined): () => void {
  if (pid === undefined) return () => undefined;
  live.add(pid);
  return () => {
    live.delete(pid);
  };
}

/** Pids (= pgids) of the children currently tracked. */
export function trackedChildren(): number[] {
  return [...live];
}

/** Signal every tracked process GROUP. Returns how many were signalled. */
export function killTrackedChildren(sig: NodeJS.Signals = "SIGTERM"): number {
  let n = 0;
  for (const pid of live) {
    try {
      // Windows: leader + descendants from the tracked pid only (taskkill /T /F).
      if (process.platform === "win32") {
        if (!killWindowsTree(pid)) process.kill(pid, sig);
      } else process.kill(-pid, sig);
      n++;
    } catch {
      // Already gone.
    }
  }
  return n;
}

/**
 * The kernel start time of `pid` (field 22 of /proc/<pid>/stat, in clock
 * ticks since boot), or undefined off Linux / when the process is gone. Two
 * processes with the same pid never share a start time, which is what makes
 * a recorded pgid safe to signal later.
 */
export function procStartTime(pid: number): string | undefined {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    // The command name (field 2) is in parentheses and may contain spaces.
    const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    // rest[0] is field 3 (state), so field 22 is rest[19].
    return rest[19];
  } catch {
    return undefined;
  }
}

/**
 * True when a process with this PID exists (EPERM means it exists but is not
 * ours). Moved here from runner.ts in fix round F2 so the temp-dir sweep
 * (providers/cli/mcp.ts) shares the exact same liveness rule as the reaper.
 */
export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * SIGKILL an orphaned build's process group, but only when it is provably
 * the SAME group. A pgid cannot be handed to a new process while any member
 * of that group is alive, so:
 *  - leader alive with a matching start time -> same group: kill it;
 *  - leader alive with a different start time -> the pid was reused: leave it;
 *  - leader alive but no recorded start time (non-Linux) -> cannot prove it: leave it;
 *  - leader gone -> no process holds that pid right now, so every process
 *    still in group `pgid` is a leftover of the original group (a live group
 *    id is never handed out as a new pid): kill(-pgid) hits only those, and is
 *    a harmless ESRCH when the group is empty.
 * Returns true when a signal was delivered.
 */
export function killOrphanGroup(pgid: number, recordedStart?: string): boolean {
  if (process.platform === "win32" || !Number.isInteger(pgid) || pgid <= 1) return false;
  let leaderAlive = true;
  try {
    process.kill(pgid, 0);
  } catch (err) {
    leaderAlive = (err as NodeJS.ErrnoException).code === "EPERM";
  }
  if (leaderAlive) {
    const now = procStartTime(pgid);
    if (!recordedStart || !now || now !== recordedStart) return false;
  }
  try {
    process.kill(-pgid, "SIGKILL");
    return true;
  } catch {
    return false;
  }
}
