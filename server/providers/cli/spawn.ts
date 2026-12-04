/**
 * server/providers/cli/spawn.ts — the ONE place an agent CLI process is
 * started, for chat, for builds, and for version / login probes.
 *
 *  - argv ARRAY with shell:false: the prompt is a single argv entry and is
 *    never interpreted by a shell.
 *  - cwd is explicit (the build worktree, or the first workspace root for chat).
 *  - wall-clock timeout + AbortSignal both kill the whole PROCESS GROUP (CLIs
 *    spawn tool subprocesses that would otherwise keep running and hold the
 *    pipes open).
 *  - env is built by the builds verify scrubber (small allowlist; anything
 *    secret-looking, any AWS identity and the data home are dropped even when
 *    named), plus a git push guard: `url.<unusable>.pushInsteadOf` with an
 *    EMPTY prefix rewrites every push URL to a scheme git cannot use, so a
 *    `git push` from inside the CLI fails while fetch is untouched. Chat and
 *    probes keep the real HOME so the CLI finds its own cached login; a BUILD
 *    (fix round F1, M3) and a kiro chat (C1/M5) pass a private HOME through
 *    `envOverlay` plus the CLI's own login pointer (adapter.loginEnv). The app
 *    never sees or relays a credential.
 *  - every child is tracked (builds/children.ts) so shutdown can stop it, and
 *    its process group is killed when it exits (m7).
 *  - stdout is fed through the tolerant NDJSON parser; stderr is tail-kept and
 *    redacted for error messages.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { redactString, secretList, type SecretSource } from "../../redact.js";
import { scrubEnv } from "../../builds/env.js";
import { trackChild } from "../../builds/children.js";
import { planLaunch } from "./winshim.js";
import { killWindowsTree } from "./wintree.js";
import { NdjsonParser, type NdjsonLine } from "./ndjson.js";

/** Push URLs are rewritten to this prefix (an unsupported scheme), so pushes fail. */
export const PUSH_DISABLED_URL = "vault-studio-push-disabled:///";

/**
 * Non-secret env names the CLIs need to find their own config / cached login
 * when the user relocated it. Secret-looking names are still dropped by scrubEnv.
 */
const CLI_ENV_PASSTHROUGH = [
  "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "XDG_RUNTIME_DIR",
  "CODEX_HOME", "CLAUDE_CONFIG_DIR", "GEMINI_CLI_HOME", "APPDATA", "LOCALAPPDATA", "USER", "LOGNAME", "SHELL",
];

/** The env every CLI run gets: scrubbed base + push guard + no prompts / colour. */
export function cliEnv(base: NodeJS.ProcessEnv, passthrough: readonly string[] = []): NodeJS.ProcessEnv {
  const env = scrubEnv(base, [...CLI_ENV_PASSTHROUGH, ...passthrough]);
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_CONFIG_COUNT = "1";
  env.GIT_CONFIG_KEY_0 = `url.${PUSH_DISABLED_URL}.pushInsteadOf`;
  env.GIT_CONFIG_VALUE_0 = "";
  env.NO_COLOR = "1";
  return env;
}

/** Find `name` on PATH (no shell). Returns an absolute path or undefined. */
export function whichBinary(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!name || name.includes("/") || name.includes("\\")) return undefined;
  const isWin = process.platform === "win32";
  const exts = isWin ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean) : [""];
  for (const dir of (env.PATH ?? env.Path ?? "").split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      // Windows is case-insensitive and npm writes lowercase shims: prefer that spelling.
      for (const e of isWin ? [ext.toLowerCase(), ext] : [ext]) {
        const candidate = path.join(dir, name + e);
        if (isExecutable(candidate)) return candidate;
      }
    }
  }
  return undefined;
}

function isExecutable(p: string): boolean {
  try {
    const st = fs.statSync(p);
    if (!st.isFile()) return false;
    if (process.platform === "win32") return true;
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve a configured binary: an absolute path must exist and be executable;
 * a bare program name is looked up on PATH. Anything else (a relative path
 * with a separator) is not resolvable.
 */
export function resolveBinary(spec: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (path.isAbsolute(spec)) return isExecutable(spec) ? spec : undefined;
  return whichBinary(spec, env);
}

export interface CliSpawnOptions {
  argv: readonly string[];
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
  /** Env to scrub FROM (default process.env). */
  baseEnv?: NodeJS.ProcessEnv;
  /** Extra non-secret env names to pass through (tests use this for the fakes). */
  envPassthrough?: readonly string[];
  /** Each parsed stdout line, in order. */
  onLine?: (line: NdjsonLine) => void;
  /** Raw stdout (probes read the text directly). */
  onStdout?: (chunk: Buffer) => void;
  /** Literal secrets scrubbed from the stderr tail. */
  secrets?: SecretSource;
  maxStderrBytes?: number;
  /**
   * Fix round F1 (M3/C1): applied AFTER the scrubber and the push guard — a
   * build's private HOME / XDG dirs / TMPDIR / npm cache, a chat run's private
   * HOME holding its agent profile, and the CLI's own login pointer.
   */
  envOverlay?: Record<string, string>;
  /** Fix round F1 (M4): the child's pid (= its process-group id) as soon as it exists. */
  onSpawn?: (pid: number) => void;
}

export interface CliExit {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  aborted: boolean;
  spawnError?: string;
  /** Redacted stderr tail. */
  stderr: string;
  durationMs: number;
  ok: boolean;
}

/** Grace between SIGTERM and SIGKILL when stopping a CLI. */
const KILL_GRACE_MS = 1500;

/** Run a CLI to completion (or timeout/abort). Never rejects. */
export function spawnCli(opts: CliSpawnOptions): Promise<CliExit> {
  const started = Date.now();
  const maxErr = opts.maxStderrBytes ?? 16_000;
  const parser = new NdjsonParser();
  return new Promise<CliExit>((resolve) => {
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let spawnError: string | undefined;
    const timers: NodeJS.Timeout[] = [];
    const deliver = (lines: NdjsonLine[]): void => {
      for (const l of lines) {
        try {
          opts.onLine?.(l);
        } catch {
          // A consumer bug must not wedge the process pipes.
        }
      }
    };

    const isWin = process.platform === "win32";
    let child: ReturnType<typeof spawn>;
    // Windows npm .cmd shims become `node.exe <validated entry.js>`; never a shell.
    const plan = planLaunch(opts.argv[0] ?? "");
    if (!plan.ok) {
      resolve({
        exitCode: null, signal: null, timedOut: false, aborted: false,
        spawnError: plan.error, stderr: "", durationMs: Date.now() - started, ok: false,
      });
      return;
    }
    try {
      child = spawn(plan.command, [...plan.prefix, ...opts.argv.slice(1)], {
        cwd: opts.cwd,
        env: { ...cliEnv(opts.baseEnv ?? process.env, opts.envPassthrough), ...(opts.envOverlay ?? {}) },
        shell: false,
        // Own process group (posix) so timeout/abort can signal every descendant.
        detached: !isWin,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (err) {
      resolve({
        exitCode: null, signal: null, timedOut: false, aborted: false,
        spawnError: `could not start ${path.basename(opts.argv[0] ?? "")}: ${(err as Error).message}`,
        stderr: "", durationMs: Date.now() - started, ok: false,
      });
      return;
    }
    // M4: the shutdown hook can signal this group; a build records it on build.owner.
    const untrack = trackChild(child.pid);
    if (child.pid !== undefined) {
      try {
        opts.onSpawn?.(child.pid);
      } catch {
        /* a bookkeeping failure must not wedge the run */
      }
    }

    child.stdout?.on("data", (b: Buffer) => {
      opts.onStdout?.(b);
      deliver(parser.push(b));
    });
    child.stderr?.on("data", (b: Buffer) => {
      stderr += b.toString("utf8");
      if (stderr.length > maxErr * 2) stderr = stderr.slice(stderr.length - maxErr);
    });

    const killTree = (sig: NodeJS.Signals): void => {
      if (child.pid === undefined) return;
      try {
        if (isWin) {
          // Leader already reaped: its pid may be reused, so never signal it (no unrelated kills).
          if (child.exitCode !== null || child.signalCode !== null) return;
          // Leader plus descendants, by parent link from our own pid (taskkill /T /F).
          if (!killWindowsTree(child.pid)) child.kill(sig);
        } else process.kill(-child.pid, sig);
      } catch {
        // Already gone.
      }
    };
    const stop = (): void => {
      killTree("SIGTERM");
      timers.push(setTimeout(() => killTree("SIGKILL"), KILL_GRACE_MS));
      // If close never arrives (a descendant escaped the group and holds a pipe), finish anyway.
      timers.push(setTimeout(() => finish(null, "SIGKILL"), KILL_GRACE_MS * 3));
    };

    const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;
      for (const t of timers) clearTimeout(t);
      opts.signal?.removeEventListener("abort", onAbort);
      // m7: the CLI is done; its tool subprocesses (anything still in its
      // process group) go with it instead of outliving the run.
      killTree("SIGKILL");
      untrack();
      child.stdout?.destroy();
      child.stderr?.destroy();
      deliver(parser.end());
      const tail = stderr.length > maxErr ? stderr.slice(stderr.length - maxErr) : stderr;
      resolve({
        exitCode: code,
        signal: signal ?? (aborted || timedOut ? "SIGTERM" : null),
        timedOut,
        aborted,
        ...(spawnError ? { spawnError } : {}),
        stderr: redactString(tail, { secrets: secretList(opts.secrets) }),
        durationMs: Date.now() - started,
        ok: !timedOut && !aborted && !spawnError && code === 0,
      });
    };

    const onAbort = (): void => {
      if (settled) return;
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
      spawnError = `could not start ${path.basename(opts.argv[0] ?? "")}: ${(err as NodeJS.ErrnoException).code ?? ""} ${err.message}`.trim();
      // ENOENT emits no close on some platforms; settle on the next tick.
      setImmediate(() => finish(null, null));
    });
    child.on("close", (code, signal) => finish(code, signal));
  });
}

/** Run a short probe (`--version`, an auth-status command) and capture its text output. */
export async function runProbe(opts: {
  argv: readonly string[];
  cwd: string;
  timeoutMs: number;
  baseEnv?: NodeJS.ProcessEnv;
  envPassthrough?: readonly string[];
  /** Applied after the scrubber (a provider entry's config-folder variable). */
  envOverlay?: Record<string, string>;
}): Promise<{ exit: CliExit; stdout: string }> {
  let stdout = "";
  const exit = await spawnCli({
    ...opts,
    onStdout: (b) => {
      if (stdout.length < 64_000) stdout += b.toString("utf8");
    },
  });
  return { exit, stdout };
}
