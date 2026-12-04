/**
 * server/providers/cli/wintree.ts — stop a Windows process TREE.
 *
 * POSIX stops descendants with kill(-pgid). Windows has no process groups in
 * Node, and child.kill() ends only the leader. `taskkill /PID <pid> /T /F`
 * walks the parent->child links from the ONE pid we started, so it ends that
 * child and its descendants and nothing else. It is called with an argv array
 * (no shell) against the System32 binary, and the pid must be a positive
 * integer. Limit (documented): once the leader has exited, its surviving
 * children are no longer reachable by parent link, so a tree can only be
 * guaranteed while the leader is alive (abort / timeout / shutdown). Never
 * kill by image name.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";

/** Absolute taskkill.exe path, from SystemRoot (not from PATH). */
export function taskkillPath(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? "C:\\Windows";
  return path.win32.join(root, "System32", "taskkill.exe");
}

/** Exact argv for the tree kill; exported so tests can assert it. */
export function taskkillArgs(pid: number): string[] {
  return ["/PID", String(pid), "/T", "/F"];
}

/**
 * Kill `pid` and its descendants. Returns true when taskkill reported success.
 * No-op (false) off Windows or for an invalid pid.
 */
export function killWindowsTree(pid: number | undefined): boolean {
  if (process.platform !== "win32") return false;
  if (pid === undefined || !Number.isInteger(pid) || pid <= 4) return false;
  try {
    const r = spawnSync(taskkillPath(), taskkillArgs(pid), {
      shell: false,
      windowsHide: true,
      stdio: "ignore",
      timeout: 5_000,
    });
    return r.status === 0;
  } catch {
    return false;
  }
}
