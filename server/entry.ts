/**
 * server/entry.ts — "was this module run directly?" (round S1, B3).
 *
 * server/index.ts only listens when it is the process entry point, never when
 * it is imported (tests, the e2e boot). The old check compared
 * fileURLToPath(import.meta.url) with process.argv[1] as plain strings. Started
 * through a symlinked path — e.g. /home/<u>/… where /home/<u> is a symlink to
 * another directory — the two name the same file by different paths, the check
 * was false, and the process exited 0 with nothing listening (a silent no-op,
 * fatal for a systemd unit). Both sides are now resolved to their REAL paths
 * before comparing.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The canonical path of `p`, or undefined when it does not exist / cannot be read. */
function realPath(p: string): string | undefined {
  try {
    return fs.realpathSync(path.resolve(p));
  } catch {
    return undefined;
  }
}

/**
 * True when `moduleUrl` (a module's import.meta.url) is the same file as
 * `argv1` (process.argv[1]) after resolving symlinks on both sides. A missing
 * argv[1] (REPL, `node -e`) or a path that does not exist is never the entry.
 */
export function isEntryPoint(moduleUrl: string, argv1: string | undefined): boolean {
  if (!argv1) return false;
  let modulePath: string;
  try {
    modulePath = fileURLToPath(moduleUrl);
  } catch {
    return false; // not a file: URL
  }
  const a = realPath(modulePath);
  const b = realPath(argv1);
  return a !== undefined && a === b;
}
