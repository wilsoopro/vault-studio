/**
 * server/tools/builtins/shell.ts — run a shell command with its cwd confined to
 * a workspace root, a hard timeout, and a capped combined output. Approval and
 * the denylist (server/approval) gate WHICH commands may run; this tool just
 * executes an approved one safely.
 *
 * S5 (gap 4): the child gets a SCRUBBED env, never the server's own: the
 * allowlist the agent CLIs and builds use (builds/env.ts scrubEnv: PATH, HOME,
 * LANG, LC_*, TERM, TZ, TMPDIR, ...; every token / key / secret / credential
 * name and VAULT_STUDIO_* dropped), minus every AWS_* and GITHUB_* name, so
 * those names are not handed to an agent command in ITS environment. That is
 * not a boundary on its own (Fix3, review W2 NEW 1): without bwrap the command
 * runs as your user, so it can read any file you can, the server's environment
 * through /proc/<server pid>/environ, and the instance metadata service; see
 * SHELL_UNCONFINED_NOTE. The cwd goes through Sandbox.confine, so it is inside
 * a root and never a credential folder or a home dot folder.
 *
 * Fix2 (review W1 MAJOR 2): a clean env is not enough — with the real HOME a
 * command could still `cat ~/.aws/credentials`, use ~/.ssh or read the data
 * home's token. So every run gets:
 *  - ALWAYS a per-run scratch HOME (also USERPROFILE / XDG_CONFIG_HOME /
 *    XDG_CACHE_HOME) under TMPDIR, removed when the command ends; PATH is
 *    kept. `~`-relative reads land in the empty scratch folder. This alone is
 *    NOT a boundary: an absolute path still reaches every file the account can.
 *  - WHEN bwrap IS INSTALLED (builds/sandbox.ts detectSandbox): the command
 *    runs inside the builds' bwrap wrapper with the credential folders
 *    (sensitivePaths: ~/.ssh, ~/.aws, ~/.gnupg, ~/.kiro, kiro-cli's store,
 *    ~/.config/gh) and the whole data home behind empty tmpfs mounts, the
 *    filesystem read-only except the workspace roots and the scratch folder
 *    (TMPDIR moves into it). Network is kept (interactive work, not verify),
 *    so the instance metadata service is still reachable.
 *  - Fix3 (review W2 NEW 1 / MAJOR 2): inside bwrap the command also gets its
 *    own PID namespace (`--unshare-pid`, so /proc shows only the sandbox's
 *    processes, not the server's environ or root), and the common credential
 *    dotfiles other tools keep (SHELL_EXTRA_MASK_DIRS / _FILES: ~/.docker,
 *    ~/.kube, ~/.config/gcloud, ~/.azure, ~/.npmrc, ~/.netrc,
 *    ~/.git-credentials) are hidden too. Without bwrap the result is flagged
 *    `unconfined`, and the chat card shows it.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { scrubEnv } from "../../builds/env.js";
import { trackChild } from "../../builds/children.js";
import { bwrapArgv, type SandboxInfo } from "../../builds/sandbox.js";
import { shellArgv, shellSpawnOptions } from "../../platform-shell.js";
import { sensitivePaths } from "../../providers/cli/kiro-agent.js";
import type { Tool, ToolContext } from "../registry.js";

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 128 * 1024;
/** Hard ceiling: a caller-requested timeout_ms can lengthen the default but never exceed this. */
export const HARD_MAX_TIMEOUT_MS = 10 * 60_000;
/** After the first kill, give up waiting for "close" (a descendant holding a pipe) and settle. */
const SETTLE_AFTER_KILL_MS = 5_000;

/** The effective deadline: requested value if positive, clamped to [1, HARD_MAX]; default otherwise. */
export function effectiveTimeoutMs(requested: unknown): number {
  const n = Number(requested);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(1, Math.floor(n)), HARD_MAX_TIMEOUT_MS);
}
/** S5: names dropped from the shell env on top of scrubEnv's rules (region names included). */
const SHELL_ENV_DROP_RE = /^(AWS_|GITHUB_)/i;

/** S5: the env an agent shell command runs with (exported for tests). */
export function shellEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out = scrubEnv(base);
  for (const k of Object.keys(out)) if (SHELL_ENV_DROP_RE.test(k)) delete out[k];
  return out;
}

/** Fix2: how one shell command is spawned (exported for tests). */
export interface ShellPlan {
  file: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  /** The per-run scratch HOME (removed by dispose). */
  scratch: string;
  mode: SandboxInfo["mode"];
  dispose: () => void;
}

/**
 * Fix3 (review W2 MAJOR 2): credential folders other tools keep under your
 * home, hidden from a bwrap'd shell command on top of sensitivePaths().
 */
export const SHELL_EXTRA_MASK_DIRS = [".docker", ".kube", path.join(".config", "gcloud"), ".azure"] as const;
/** Fix3 (review W2 MAJOR 2): single credential files under your home, each covered by /dev/null. */
export const SHELL_EXTRA_MASK_FILES = [".npmrc", ".netrc", ".git-credentials"] as const;

/**
 * Fix2 (review W1 MAJOR 2): the folders bwrap hides from a shell command —
 * the data home and the credential FOLDERS of sensitivePaths() that exist
 * (a tmpfs needs an existing directory to mount on). Fix3 adds
 * SHELL_EXTRA_MASK_DIRS.
 */
export function shellMasks(dataHome: string | undefined, userHome: string): string[] {
  const dirs = [...(dataHome ? [dataHome] : []), ...sensitivePaths(undefined, userHome), ...SHELL_EXTRA_MASK_DIRS.map((d) => path.join(userHome, d))];
  return dirs.filter((d) => {
    try {
      return fs.statSync(d).isDirectory();
    } catch {
      return false;
    }
  });
}

/** Fix3 (review W2 MAJOR 2): the SHELL_EXTRA_MASK_FILES that exist as regular files (a bind needs a target). */
export function shellMaskedFiles(userHome: string): string[] {
  return SHELL_EXTRA_MASK_FILES.map((f) => path.join(userHome, f)).filter((f) => {
    try {
      return fs.statSync(f).isFile();
    } catch {
      return false;
    }
  });
}

/** Fix2: the scratch HOME, env and argv for `command` in `cwd` (see the file header). */
export function shellPlan(command: string, cwd: string, ctx: Pick<ToolContext, "sandbox" | "shellIsolation">, base: NodeJS.ProcessEnv = process.env): ShellPlan {
  const iso = ctx.shellIsolation;
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-shell-")));
  const env: NodeJS.ProcessEnv = {
    ...shellEnv(base),
    HOME: scratch,
    USERPROFILE: scratch,
    XDG_CONFIG_HOME: path.join(scratch, ".config"),
    XDG_CACHE_HOME: path.join(scratch, ".cache"),
  };
  const dispose = (): void => {
    try {
      fs.rmSync(scratch, { recursive: true, force: true });
    } catch {
      /* best effort: it sits under TMPDIR */
    }
  };
  const info = iso?.sandbox?.() ?? { mode: "none" as const };
  if (info.mode === "bwrap" && info.bwrap) {
    // Inside bwrap only the roots and the scratch folder are writable, so temp files go there too.
    const tmp = path.join(scratch, "tmp");
    fs.mkdirSync(tmp, { mode: 0o700 });
    Object.assign(env, { TMPDIR: tmp, TMP: tmp, TEMP: tmp });
    const userHome = iso?.userHome ?? os.homedir();
    const argv = bwrapArgv({
      bwrap: info.bwrap,
      argv: ["/bin/sh", "-c", command],
      cwd,
      writable: [...ctx.sandbox.roots, scratch],
      masked: shellMasks(iso?.dataHome, userHome),
      maskedFiles: shellMaskedFiles(userHome),
      ...(env["PATH"] !== undefined ? { pathEnv: env["PATH"] } : {}),
      network: true,
      remask: true,
      unsharePid: true,
    });
    return { file: argv[0]!, args: argv.slice(1), env, scratch, mode: "bwrap", dispose };
  }
  // No OS sandbox: the platform's own shell (see platform-shell.ts). The tool
  // itself still refuses to run on native Windows (shellTool.run below), where
  // there is no sandbox and no process-group kill for the timeout.
  const [file, ...args] = shellArgv(command);
  return { file, args, env, scratch, mode: "none", dispose };
}

export const shellTool: Tool = {
  name: "shell",
  // Advertised state must match runnable behaviour: native Windows has no /bin/sh and no OS sandbox,
  // so the model is told up front that every call is refused (fail-closed, nothing is run).
  description:
    process.platform === "win32"
      ? "UNAVAILABLE on native Windows (no POSIX shell, no OS sandbox): every call is refused and nothing is run. Use the file tools."
      : "Run a shell command inside a workspace root (timed, output-capped).",
  readOnly: false,
  inputSchema: {
    type: "object",
    properties: {
      command: { type: "string" },
      cwd: { type: "string" },
      timeout_ms: { type: "number" },
    },
    required: ["command"],
  },
  async run(args, ctx) {
    const command = String(args["command"] ?? "");
    // Confine the working directory; defaults to the first workspace root.
    const cwd = ctx.sandbox.confine(String(args["cwd"] ?? "."));
    const timeoutMs = effectiveTimeoutMs(args["timeout_ms"]);

    // No /bin/sh on native Windows: refuse explicitly rather than fail at spawn
    // (or guess an interpreter). Nothing is started.
    if (process.platform === "win32") {
      return { result: "shell is unsupported on native Windows (no /bin/sh); nothing was run", isError: true };
    }
    if (ctx.signal?.aborted) return { result: "cancelled before start; nothing was run", isError: true };

    return await new Promise((resolve) => {
      let out = "";
      let cancelled = false;
      let truncated = false;
      const plan = shellPlan(command, cwd, ctx);
      // detached: its own process group, so cancel/timeout kill the whole tree.
      // shellArgv's contract: its argv is spawned with shellSpawnOptions() (a no-op off Windows).
      const child = spawn(plan.file, plan.args, { cwd, env: plan.env, detached: true, ...(plan.mode === "none" ? shellSpawnOptions() : {}) });
      // Shutdown can stop it (children.ts); untracked once it settles.
      const untrack = trackChild(child.pid);
      let settled = false;
      let timedOut = false;
      const fallbacks: NodeJS.Timeout[] = [];
      const settle = (r: { result: string; isError: boolean; unconfined?: boolean }): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        for (const t of fallbacks) clearTimeout(t);
        ctx.signal?.removeEventListener("abort", onAbort);
        untrack();
        plan.dispose();
        resolve(r);
      };
      // If "close" never arrives (a descendant escaped the group and holds a pipe), still settle.
      const settleAfterKill = (): void => {
        fallbacks.push(
          setTimeout(() => {
            settle({ result: `${cancelled ? "cancelled" : "timed out"}; process group killed (output pipes did not close)\n${out}`, isError: true, ...(plan.mode === "none" ? { unconfined: true } : {}) });
          }, SETTLE_AFTER_KILL_MS),
        );
      };
      const killGroup = (): void => {
        try {
          if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
          else child.kill("SIGKILL");
        } catch {
          try {
            child.kill("SIGKILL");
          } catch {
            /* already gone */
          }
        }
      };
      // Cancellation kills the group; the result resolves only on "close", i.e.
      // after the process has been reaped, so the caller's slot is not freed
      // while the command could still mutate files.
      const onAbort = (): void => {
        cancelled = true;
        killGroup();
        settleAfterKill();
      };
      ctx.signal?.addEventListener("abort", onAbort, { once: true });

      const onData = (buf: Buffer) => {
        if (out.length < MAX_OUTPUT_BYTES) {
          out += buf.toString("utf8");
          if (out.length >= MAX_OUTPUT_BYTES) {
            out = out.slice(0, MAX_OUTPUT_BYTES);
            truncated = true;
          }
        }
      };
      child.stdout.on("data", onData);
      child.stderr.on("data", onData);

      const timer = setTimeout(() => {
        timedOut = true;
        killGroup();
        settleAfterKill();
      }, timeoutMs);

      child.on("error", (err) => {
        settle({ result: `failed to spawn: ${err.message}`, isError: true });
      });
      child.on("close", (code, signal) => {
        if (cancelled) {
          settle({ result: `cancelled; process group killed and reaped\n${out}`, isError: true, ...(plan.mode === "none" ? { unconfined: true } : {}) });
          return;
        }
        const suffix = (truncated ? "\n[output truncated]" : "") + (timedOut ? `\n[timed out after ${timeoutMs} ms; process group killed]` : "");
        const status = signal ? `signal ${signal}` : `exit ${code}`;
        // Fix3 (review W2 NEW 1): without bwrap the card says the command ran unconfined.
        settle({ result: `[${status}]\n${out}${suffix}`, isError: code !== 0, ...(plan.mode === "none" ? { unconfined: true } : {}) });
      });
    });
  },
};
