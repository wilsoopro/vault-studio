/**
 * server/server-info.ts — the few facts about THIS server process that the
 * Settings and Automations views show (overhaul W3-H):
 *
 *  - `timeZone`: the zone cron schedules fire in. Automations reason in the
 *    server's LOCAL time (shared/cron.ts), which is not `config.timezone` and
 *    may not be the browser's zone, so the job form says which it is.
 *  - `dataHome`: where every setting and data file lives, for Settings ->
 *    Data & privacy. The user's home directory is shown as `~`, so the path
 *    reads `~/.vault-studio` and no account name is sent to the browser.
 *
 * Served by GET /api/server-info (token-gated like every /api route).
 */
import os from "node:os";
import path from "node:path";

export interface ServerInfo {
  timeZone: string;
  dataHome: string;
}

/** `home` with a leading user home directory replaced by `~` (exact path segments only). */
export function displayHome(home: string, userHome: string = os.homedir()): string {
  const h = path.resolve(home);
  const u = userHome ? path.resolve(userHome) : "";
  if (u && u !== path.parse(u).root) {
    if (h === u) return "~";
    if (h.startsWith(u + path.sep)) return "~" + path.sep + h.slice(u.length + 1);
  }
  return h;
}

export function serverInfo(home: string, opts: { userHome?: string; timeZone?: string } = {}): ServerInfo {
  return {
    timeZone: opts.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    dataHome: displayHome(home, opts.userHome),
  };
}
