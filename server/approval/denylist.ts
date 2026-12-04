/**
 * server/approval/denylist.ts — operations that are ALWAYS blocked, even in
 * YOLO. This is a last-resort guard against catastrophic or self-defeating
 * actions; it is intentionally small and specific (the brief's list), not an
 * open-ended command-grammar matcher.
 */
import path from "node:path";
import type { ToolCall } from "../../shared/types.js";

export interface DenyResult {
  denied: boolean;
  reason?: string;
}

export interface DenylistOptions {
  /** Absolute path to the auth token file; writes to it are always blocked. */
  tokenPath?: string;
  /**
   * Review round 2: the Vault Studio data home. A shell command that names it
   * is blocked, the same plain substring check the token file gets. It is not
   * a sandbox: a command that reaches the data home without spelling the path
   * is not caught (see server/evolve/skills.ts for the honest threat model).
   */
  dataHome?: string;
}

/** Patterns matched against a shell command line. Each has a human reason. */
const SHELL_RULES: { re: RegExp; reason: string }[] = [
  // rm -rf (any flag order) targeting / or ~ or $HOME.
  { re: /\brm\b[^\n|;]*\s-[^\s]*r[^\s]*f|\brm\b[^\n|;]*\s-[^\s]*f[^\s]*r/i, reason: "recursive force remove" },
  { re: /\bmkfs\b/i, reason: "filesystem format (mkfs)" },
  { re: /\bdd\b[^\n]*\bof=\/dev\//i, reason: "dd to a device" },
  { re: /\b(shutdown|reboot|halt|poweroff)\b/i, reason: "power/shutdown command" },
  // curl/wget piped into a shell interpreter.
  { re: /\b(curl|wget)\b[^\n|]*\|[^\n]*\b(sh|bash|zsh)\b/i, reason: "pipe download to shell" },
  // git push --force / -f.
  { re: /\bgit\s+push\b[^\n]*(--force|\s-f\b|--force-with-lease)/i, reason: "force push" },
];

/** True when a shell `rm -rf` is specifically aimed at / or the home dir. */
function removesRootOrHome(command: string): boolean {
  const rmTarget = /\brm\b[^\n|;]*\s(\/(?:\s|$)|\/\*|~(?:\/|\s|$)|\$HOME\b)/i;
  return rmTarget.test(command);
}

export function isDenied(call: ToolCall, opts: DenylistOptions = {}): DenyResult {
  if (call.name === "shell") {
    const command = String((call.args as { command?: unknown })["command"] ?? "");
    for (const rule of SHELL_RULES) {
      if (rule.re.test(command)) {
        // The recursive-remove rule only trips the denylist when it targets
        // root or home; a scoped `rm -rf build/` is allowed.
        if (rule.reason === "recursive force remove" && !removesRootOrHome(command)) continue;
        return { denied: true, reason: `denylist: ${rule.reason}` };
      }
    }
    // A shell command that writes to the token file is blocked too.
    if (opts.tokenPath && command.includes(opts.tokenPath)) {
      return { denied: true, reason: "denylist: touches the auth token file" };
    }
    // Review round 2: the same check for the data home (settings, secrets,
    // lessons, accepted skills and their manifest live there).
    if (opts.dataHome && command.includes(opts.dataHome)) {
      return { denied: true, reason: "denylist: touches the Vault Studio data home" };
    }
    return { denied: false };
  }

  // Writing to the auth token file via a file tool is always blocked.
  if ((call.name === "write_file" || call.name === "edit_file") && opts.tokenPath) {
    const target = String((call.args as { path?: unknown })["path"] ?? "");
    if (target && path.resolve(target) === path.resolve(opts.tokenPath)) {
      return { denied: true, reason: "denylist: write to the auth token file" };
    }
  }

  return { denied: false };
}
