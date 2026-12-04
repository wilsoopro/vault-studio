/**
 * server/builds/verify.ts — run a project's verify (or setup) command as the
 * unattended gate of a build.
 *
 *  - argv ARRAY, spawn with shell:false: nothing in the argv is interpreted.
 *  - argv TYPO GUARD, NOT A SECURITY BOUNDARY (fix round F1, n3): it refuses
 *    the obvious mistakes — shell `-c` wrappers, privilege escalation, git
 *    push / remote / force, package publish, recursive rm outside the cwd —
 *    but `node -e`, `python -c` or any test file can still run anything. The
 *    boundary is bwrap when present (sandbox.ts), and the private HOME/TMPDIR
 *    every run gets regardless.
 *  - wall-clock timeout that kills the whole PROCESS GROUP (a test runner's
 *    grandchildren would otherwise keep the pipes open and hang the build),
 *    and the group is also killed when the command exits normally (m7), so a
 *    server a test started in the background does not outlive the run.
 *  - env built from a small allowlist plus explicit pass-through names (see
 *    ./env.ts), then the per-build overlay (private HOME, XDG dirs, TMPDIR,
 *    npm cache). CI=1 is set so tools run non-interactively.
 *  - combined stdout+stderr, tail-kept under a byte cap and passed through the
 *    shared redactor before it is stored or shown.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import type { VerifyResult } from "../../shared/types.js";
import { redactString, secretList, type SecretSource } from "../redact.js";
import { gitArgsDenied, isWithin } from "./worktree.js";
import { scrubEnv } from "./env.js";
import { trackChild } from "./children.js";
import { bwrapArgv } from "./sandbox.js";
import { resolveToolShim } from "./shims.js";

export class ArgvDeniedError extends Error {
  constructor(readonly reason: string) {
    super(`command refused by the typo guard (denylist; not a security boundary): ${reason}`);
    this.name = "ArgvDeniedError";
  }
}

const SH_FAMILY = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh", "ash"]);
const POWERSHELL = new Set(["powershell", "pwsh"]);
const ESCALATE = new Set(["sudo", "doas", "su", "runas", "pkexec"]);
const PKG_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);

/** Lower-case program basename without a Windows extension. */
function programName(argv0: string): string {
  return path.basename(argv0.replace(/\\/g, "/")).toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, "");
}

/**
 * Why `argv` is refused, if it is. The verify command is configured by the
 * user, but it runs unattended inside a worktree an agent just edited, so the
 * rules here are about blast radius rather than trust in the user.
 */
export function checkArgvDenied(argv: readonly string[], opts: { cwd: string }): { denied: boolean; reason?: string } {
  if (argv.length === 0 || !argv[0]) return { denied: true, reason: "empty argv" };
  const prog = programName(argv[0]);
  const args = argv.slice(1);
  const deny = (reason: string) => ({ denied: true, reason });

  if (ESCALATE.has(prog)) return deny(`privilege escalation (${prog})`);
  // A shell running an inline string re-introduces exactly the interpretation
  // argv exists to avoid; a shell running a script FILE is fine.
  if (SH_FAMILY.has(prog) && args.some((a) => /^-[a-z]*c[a-z]*$/i.test(a) || a === "--command")) return deny(`${prog} -c inline command`);
  if (prog === "cmd" && args.some((a) => /^\/[ck]$/i.test(a))) return deny("cmd /c inline command");
  if (POWERSHELL.has(prog) && args.some((a) => /^-(c|command|e|ec|encodedcommand)$/i.test(a))) return deny(`${prog} -Command inline command`);
  if (prog === "git") {
    const why = gitArgsDenied(args);
    if (why) return deny(`git: ${why}`);
    if (args.includes("clean")) return deny("git clean");
  }
  if (PKG_MANAGERS.has(prog) && args[0] === "publish") return deny(`${prog} publish`);
  if (prog === "rm" || prog === "rmdir" || prog === "del") {
    const recursive = args.some((a) => /^-[a-z]*r/i.test(a) || a === "--recursive" || /^\/s$/i.test(a));
    if (recursive) {
      const targets = args.filter((a) => !a.startsWith("-"));
      const cwd = path.resolve(opts.cwd);
      for (const t of targets) {
        const abs = path.resolve(cwd, t);
        // Recursive delete only of something strictly INSIDE the worktree.
        if (path.isAbsolute(t) || abs === cwd || !isWithin(cwd, abs)) return deny(`recursive remove outside the worktree (${t})`);
      }
    }
  }
  return { denied: false };
}

/** Env names always passed through, the secret-name rules and scrubEnv itself
 * live in ./env.ts (fix round F1: the server's own git calls use them too). */
export { scrubEnv };

export interface RunArgvOptions {
  argv: readonly string[];
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
  /** Environment to scrub (default process.env). */
  baseEnv?: NodeJS.ProcessEnv;
  envPassthrough?: readonly string[];
  /** Literal secrets scrubbed from the captured output. */
  secrets?: SecretSource;
  maxOutputBytes?: number;
  /** Fix round F1 (M3): applied AFTER the scrubber — the build's private HOME, XDG dirs, TMPDIR, npm cache. */
  envOverlay?: Record<string, string>;
  /** Fix round F1 (M3): run inside bwrap with these mounts (see sandbox.ts). */
  sandbox?: { bwrap: string; writable: readonly string[]; masked: readonly string[]; network: boolean };
  /** Fix round F1 (M4): the child's pid (= its process-group id) as soon as it exists. */
  onSpawn?: (pid: number) => void;
  /**
   * Shim fix (2026-10-24): a bare tool name that is a version-manager shim is
   * replaced by the real file before launch (server/builds/shims.ts); this
   * receives the one-line explanation for the build timeline.
   */
  onNote?: (note: string) => void;
  /** Test seam for the shim resolver. */
  miseWhich?: (shim: string, tool: string, env: NodeJS.ProcessEnv) => string | Promise<string>;
}

/** Grace between SIGTERM and SIGKILL when stopping a run. */
const KILL_GRACE_MS = 2000;

/**
 * Run argv to completion (or timeout/abort) and return a VerifyResult. Throws
 * only for a denylisted argv; a missing program or crash is a failed result.
 */
export async function runArgv(opts: RunArgvOptions): Promise<VerifyResult> {
  const denied = checkArgvDenied(opts.argv, { cwd: opts.cwd });
  if (denied.denied) throw new ArgvDeniedError(denied.reason ?? "denied");
  const maxOut = opts.maxOutputBytes ?? 256_000;
  const started = Date.now();

  const isWin = process.platform === "win32";
  const env = { ...scrubEnv(opts.baseEnv ?? process.env, opts.envPassthrough), ...(opts.envOverlay ?? {}) };
  // Shim fix: a bare tool name that is a version-manager shim becomes the real
  // file (the shim would look for its config in the build's empty HOME). The
  // typo guard above judged the command as the user wrote it.
  const shim = await resolveToolShim([...opts.argv], { runEnv: env, realEnv: opts.baseEnv ?? process.env, ...(opts.miseWhich ? { miseWhich: opts.miseWhich } : {}) });
  if (shim.note) {
    try {
      opts.onNote?.(shim.note);
    } catch {
      /* a log failure must not wedge the run */
    }
  }
  const argv = [...shim.argv];

  return new Promise<VerifyResult>((resolve) => {
    let chunks: Buffer[] = [];
    let size = 0;
    let truncated = false;
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let spawnError: string | undefined;
    const timers: NodeJS.Timeout[] = [];

    const push = (b: Buffer): void => {
      chunks.push(b);
      size += b.length;
      // Keep only the TAIL: the end of a test run is where the failure summary is.
      if (size > maxOut * 2) {
        const all = Buffer.concat(chunks);
        chunks = [all.subarray(all.length - maxOut)];
        size = maxOut;
        truncated = true;
      }
    };

    // The typo guard above judged the INNER argv; bwrap only wraps it.
    const launch = opts.sandbox && !isWin
      ? bwrapArgv({ bwrap: opts.sandbox.bwrap, argv, cwd: opts.cwd, writable: opts.sandbox.writable, masked: opts.sandbox.masked, network: opts.sandbox.network, ...(env.PATH ? { pathEnv: env.PATH } : {}) })
      : argv;
    const child = spawn(launch[0]!, launch.slice(1), {
      cwd: opts.cwd,
      env,
      shell: false,
      // Own process group (posix) so a timeout can signal every descendant.
      detached: !isWin,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    // M4: the shutdown hook can signal this group, and the runner records it on build.owner.
    const untrack = trackChild(child.pid);
    if (child.pid !== undefined) {
      try {
        opts.onSpawn?.(child.pid);
      } catch {
        /* a bookkeeping failure must not wedge the run */
      }
    }
    child.stdout?.on("data", push);
    child.stderr?.on("data", push);

    const killTree = (sig: NodeJS.Signals): void => {
      if (child.pid === undefined) return;
      try {
        if (isWin) child.kill(sig);
        else process.kill(-child.pid, sig);
      } catch {
        // Already gone.
      }
    };
    const stop = (): void => {
      killTree("SIGTERM");
      timers.push(setTimeout(() => killTree("SIGKILL"), KILL_GRACE_MS));
      // Last resort: if close never arrives (a descendant escaped the group and
      // holds the pipe), finish anyway rather than hang the build.
      timers.push(setTimeout(() => finish(null, "SIGKILL"), KILL_GRACE_MS * 3));
    };

    const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;
      for (const t of timers) clearTimeout(t);
      opts.signal?.removeEventListener("abort", onAbort);
      // m7: the command is done; anything it left running in its process group
      // (a dev server a test started, a watcher) goes with it.
      killTree("SIGKILL");
      untrack();
      child.stdout?.destroy();
      child.stderr?.destroy();
      let text = Buffer.concat(chunks).toString("utf8");
      if (Buffer.byteLength(text) > maxOut) {
        text = text.slice(text.length - maxOut);
        truncated = true;
      }
      if (spawnError) text += (text ? "\n" : "") + spawnError;
      if (timedOut) text += `\n[vault-studio] timed out after ${opts.timeoutMs} ms`;
      const output = redactString(text, { secrets: secretList(opts.secrets) });
      resolve({
        argv,
        exitCode: code,
        signal: signal ?? (aborted || timedOut ? "SIGTERM" : null),
        timedOut,
        durationMs: Date.now() - started,
        output,
        truncated,
        ok: !timedOut && !aborted && !spawnError && code === 0,
      });
    };

    const onAbort = (): void => {
      aborted = true;
      stop();
    };
    if (opts.signal?.aborted) onAbort();
    else opts.signal?.addEventListener("abort", onAbort, { once: true });

    timers.push(
      setTimeout(() => {
        timedOut = true;
        stop();
      }, opts.timeoutMs),
    );

    child.on("error", (err) => {
      spawnError = `[vault-studio] could not start ${argv[0]}: ${(err as NodeJS.ErrnoException).code ?? ""} ${err.message}`.trim();
      // ENOENT emits no close on some platforms; settle on the next tick.
      setImmediate(() => finish(null, null));
    });
    child.on("close", (code, signal) => finish(code, signal));
  });
}
