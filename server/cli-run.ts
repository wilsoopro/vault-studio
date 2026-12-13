/**
 * server/cli-run.ts — the CLI panel (wave 6, #20): an embedded terminal that
 * streams one approved run at a time and can save its output into the vault.
 *
 *   POST /api/cli/run   {argv, cwd?, timeoutSec?}      -> NDJSON CliRunEvent stream
 *                       {shell, cwd?, timeoutSec?}     -> 428 {approval} (never runs)
 *                       {approval}                      -> NDJSON stream of that string
 *   GET  /api/cli/runs                                  -> the recent runs (summaries)
 *   POST /api/cli/save  {runId, path?}                  -> markdown inside vault.root
 *
 * Security decisions:
 *  - ARGV BY DEFAULT. An argv is spawned with shell:false and must pass the
 *    checks of argv-gate.ts: the approval engine's denylist in every mode,
 *    YOLO included; the typo guard; the saved-command argv rule (no shell or
 *    inline interpreter behind any launcher); the optional `cliPanel.programs`
 *    allowlist over EVERY program a launcher chain runs; an allowlist of env
 *    assignments; and, for git, no relocation flags plus the sync guard's
 *    repo rules (so a filter planted in .git/config never runs). The human's
 *    Run click is the approval, audited fail-closed in ONE row (mode "human";
 *    no row, no run). The engine is never asked to approve, so YOLO adds
 *    nothing.
 *  - A SHELL STRING is refused unless the user turned `cliPanel.allowShell`
 *    on (off by default) and no program allowlist is set (a shell can run
 *    any program). Even then the request that carries it NEVER runs it: the
 *    denylist judges the string, and a 428 hands back a one-time approval
 *    for that exact string and folder. Only a second request naming that
 *    approval runs it, using the string the SERVER stored. The approval is
 *    single-use, expires after two minutes, is spent by any misuse (a second
 *    string alongside it), is re-checked against allowShell when used, and
 *    is minted only here: no approval mode, YOLO grant or "approve for
 *    session" ever creates or grants one. Audited as "human-shell".
 *  - Bounded: one run at a time (409); a timeout (cliPanel.timeoutSec, the
 *    request may only shorten it) that kills the whole process group; an
 *    output cap (cliPanel.maxOutputKb) after which output is dropped and a
 *    notice sent; a client that disconnects kills the run.
 *  - Redacted: output is streamed by LINE (a partial line waits for its end),
 *    so a secret split across two writes is still matched; a long line with
 *    no newline is emitted on a sliding window that always holds back the
 *    last 4 KB and only cuts where no secret straddles the cut (review m4);
 *    each
 *    line passes the shared redactor with the live secret list. The audit row
 *    and the stored transcript are redacted too.
 *  - The env is the build scrubber's (no secrets, no VAULT_STUDIO_*), and the
 *    cwd must resolve inside a workspace root and outside the data home.
 *  - Save writes the SERVER's own transcript of a run (the request cannot hand
 *    in text) as markdown inside vault.root, through the same target rules
 *    as a session export (deck.ts resolveExportTarget: realpath inside the
 *    vault and the workspace roots, never the data home, .md only), with an
 *    exclusive create: an existing file is never replaced (409).
 *  - Transcripts live in memory only (the last 10 runs), never on disk.
 *  - S4: a successful Save is reported to `onSaved` (the saved file's path,
 *    the run id and the program name, no output), which appends it to the
 *    artifacts log so the Artifacts view lists it.
 */
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { Response, Router } from "express";
import type { CliRunEvent, CliRunSummary, CliShellApproval, Config } from "../shared/types.js";
import type { ApprovalEngine } from "./approval/engine.js";
import type { AuditFn } from "./approval/audit.js";
import { agentCliEngine, argvRefusal, USER_RUN_GIT_ENV } from "./argv-gate.js";
import { CLI_ADAPTERS, RETIRED_AGENT_PROGRAMS } from "./providers/cli/adapters.js";
import { scrubEnv } from "./builds/env.js";
import { trackChild } from "./builds/children.js";
import { programName } from "./commands-argv.js";
import { resolveCommandCwd } from "./commands.js";
import { resolveExportTarget } from "./deck.js";
import { todayInZone } from "./notes.js";
import { shellArgv, shellSpawnOptions } from "./platform-shell.js";
import { redactString, secretList, type SecretSource } from "./redact.js";
import { SETTINGS_PATHS as SP } from "../shared/settings-paths.js";

const MAX_ARGS = 64;
const MAX_ARG_LEN = 4000;
const MAX_SHELL_LEN = 4000;
const PARTIAL_LINE_MAX = 4096;
/** Review m4: past this a newline-free line is flushed even without a clean cut. */
const PARTIAL_LINE_HARD_MAX = 64 * 1024;
const KILL_GRACE_MS = 2000;
const KEEP_RUNS = 10;
const MAX_PENDING_APPROVALS = 20;
export const DEFAULT_APPROVAL_TTL_MS = 120_000;

interface StoredRun {
  summary: CliRunSummary;
  transcript: string;
}

/** Rebase onto wave 5: the budget hooks an agent-CLI run passes (see CreateCliRunDeps.agentBudget). */
export interface AgentBudget {
  gate: (engine: string) => { blocked: false } | { blocked: true; message: string };
  charge: (engine: string) => void;
}

/**
 * The engine id of an agent CLI a shell string names, if any. Review m3:
 * the CLI's program name AND any configured `cliTools.<id>.binaryPath`
 * (basename or full path) count, and quoting is undone before matching:
 * `'` `"` and `\` are removed and empty `$()`, `${}` and backtick pairs
 * dropped, so `cl''aude`, `"claude"`, `c\laude` and `gem${}ini` all match.
 *
 * Best-effort, not strict: a shell can build a program name at run time
 * (`$(printf cla)ude`, a variable, base64), which no text match can see.
 * That is why every shell string needs its own human approval of its exact
 * text; this match only adds the usage budget on top for the plain cases.
 */
export function shellAgentEngine(command: string, cliTools: Readonly<Record<string, { binaryPath?: string } | undefined>> = {}): string | undefined {
  const text = command.replace(/\$\(\s*\)|\$\{\s*\}|`\s*`/g, "").replace(/['"\\]/g, "");
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const named = (n: string): boolean => {
    const clean = n.replace(/['"\\]/g, "");
    return Boolean(clean) && new RegExp(`(^|[^A-Za-z0-9_.-])${esc(clean)}($|[^A-Za-z0-9_-])`).test(text);
  };
  for (const [id, a] of Object.entries(CLI_ADAPTERS)) {
    const names = [a.program];
    const bp = cliTools[id]?.binaryPath;
    if (bp) names.push(bp, path.basename(bp.replace(/\\/g, "/")));
    if (names.some(named)) return a.engineId;
  }
  // A retired agent CLI that is still installed is metered like the rest.
  for (const r of RETIRED_AGENT_PROGRAMS) if (named(r.program)) return r.engineId;
  return undefined;
}

interface PendingApproval extends CliShellApproval {
  used: boolean;
}

export interface CreateCliRunDeps {
  config: Config;
  engine: ApprovalEngine;
  audit: AuditFn;
  dataHome: string;
  secrets: SecretSource;
  approvalTtlMs?: number;
  /**
   * Rebase onto wave 5: the usage budget for runs that start an agent CLI
   * (the only runs here that make model calls). `gate` is budget.gate with
   * `what: "cli-run"` and the CLI's engine id; `charge` appends one run to
   * the usage ledger at its budget.engineRunUsd price (unpriced when none).
   * Absent = no budget (tests that do not wire one).
   */
  agentBudget?: AgentBudget;
  /**
   * S4: told after a Save wrote its file (the absolute path, the run, the
   * program), so the Artifacts view can list it. Must not throw; a failure
   * here never fails the Save.
   */
  onSaved?: (saved: { runId: string; path: string; title: string; at: number }) => void;
  log?: (msg: string) => void;
}

/** Why a request body is malformed (400), or null. */
function bodyProblem(b: Record<string, unknown>): string | null {
  const allowed = new Set(["argv", "shell", "approval", "cwd", "timeoutSec"]);
  const extra = Object.keys(b).filter((k) => !allowed.has(k));
  if (extra.length) return `unsupported field(s): ${extra.join(", ")}`;
  const modes = ["argv", "shell", "approval"].filter((k) => b[k] !== undefined);
  if (modes.length !== 1) return "send exactly one of argv (an array), shell (a string) or approval";
  if (b["argv"] !== undefined) {
    const a = b["argv"];
    if (!Array.isArray(a) || a.length === 0 || a.length > MAX_ARGS) return `argv must be an array of 1-${MAX_ARGS} strings`;
    if (!a.every((x) => typeof x === "string" && x.length <= MAX_ARG_LEN && !x.includes("\0"))) return "every argv item must be a string without NUL bytes";
    if (!a[0]) return "argv[0] (the program) must not be empty";
  }
  if (b["shell"] !== undefined && (typeof b["shell"] !== "string" || !b["shell"].trim() || b["shell"].length > MAX_SHELL_LEN || b["shell"].includes("\0"))) return `shell must be a non-empty string of at most ${MAX_SHELL_LEN} characters`;
  if (b["approval"] !== undefined && (typeof b["approval"] !== "string" || b["approval"].length > 100)) return "approval must be an approval id";
  if (b["cwd"] !== undefined && (typeof b["cwd"] !== "string" || b["cwd"].length > 1024)) return "cwd must be a string";
  if (b["timeoutSec"] !== undefined && (typeof b["timeoutSec"] !== "number" || !Number.isInteger(b["timeoutSec"]) || b["timeoutSec"] < 1)) return "timeoutSec must be a whole number of seconds";
  return null;
}

/** A code fence longer than any backtick run in `text`. */
function fenceFor(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  return "`".repeat(longest + 1);
}

export function cliRunMarkdown(run: StoredRun): string {
  const s = run.summary;
  const cmd = s.shell ? s.argv[0] ?? "" : s.argv.join(" ");
  const fence = fenceFor(run.transcript);
  const status = s.timedOut ? "timed out" : s.code === null ? "stopped by a signal" : `exit ${s.code}`;
  return [
    `# CLI run: ${cmd.replace(/[\r\n]+/g, " ").slice(0, 200)}`,
    "",
    `- When: ${new Date(s.startedAt).toISOString()}`,
    `- Folder: ${s.cwd}`,
    `- Mode: ${s.shell ? "approved shell string" : "argv"}`,
    `- Result: ${status}${s.truncated ? " (output truncated)" : ""}`,
    "",
    `${fence}text`,
    run.transcript.replace(/\n?$/, ""),
    fence,
    "",
  ].join("\n");
}

export function createCliRun(deps: CreateCliRunDeps) {
  const log = deps.log ?? ((m: string) => console.warn(m));
  const ttl = deps.approvalTtlMs ?? DEFAULT_APPROVAL_TTL_MS;
  const redact = (s: string) => redactString(s, { secrets: secretList(deps.secrets) });
  const approvals = new Map<string, PendingApproval>();
  const runs: StoredRun[] = [];
  let busy = false;

  /** 402 budget_blocked (the wave 5 shape) when the budget refuses an agent-CLI run; true = refused. */
  function budgetRefused(engine: string, res: Response): boolean {
    const g = deps.agentBudget?.gate(engine);
    if (!g?.blocked) return false;
    log(`[cli] refused an agent CLI run (${engine}): budget`);
    res.status(402).json({ error: "budget_blocked", message: g.message });
    return true;
  }

  function pruneApprovals(): void {
    const now = Date.now();
    for (const [id, a] of approvals) if (a.used || a.expiresAt <= now) approvals.delete(id);
    // Bounded: the oldest pending approvals go first.
    while (approvals.size >= MAX_PENDING_APPROVALS) approvals.delete(approvals.keys().next().value as string);
  }

  /** Spawn `launch` and stream it as NDJSON on `res` (see the header for every bound). */
  function stream(res: Response, opts: { launch: string[]; shown: string[]; shell: boolean; cwd: string; timeoutMs: number }): void {
    const cfg = deps.config.cliPanel;
    const cap = cfg.maxOutputKb * 1024;
    const runId = crypto.randomBytes(9).toString("base64url");
    const started = Date.now();
    const isWin = process.platform === "win32";
    let emitted = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;
    let transcript = "";
    const timers: NodeJS.Timeout[] = [];

    res.status(200);
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("X-Accel-Buffering", "no");
    const send = (ev: CliRunEvent): void => {
      if (!res.writableEnded) res.write(`${JSON.stringify(ev)}\n`);
    };
    send({ type: "start", runId, argv: opts.shown, cwd: opts.cwd, shell: opts.shell });

    const child = spawn(opts.launch[0]!, opts.launch.slice(1), {
      cwd: opts.cwd,
      // Scrubbed (no secrets, no VAULT_STUDIO_*), plus git hooks/fsmonitor/ext:: off for any git this run starts.
      env: { ...scrubEnv(process.env), ...USER_RUN_GIT_ENV },
      shell: false,
      // A shell line on Windows must reach cmd.exe with its quotes as written (see platform-shell.ts).
      ...(opts.shell ? shellSpawnOptions() : {}),
      // Own process group (posix), so the timeout and a disconnect reach every descendant.
      detached: !isWin,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const untrack = trackChild(child.pid);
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
      // Last resort: a descendant that escaped the group and holds the pipe.
      timers.push(setTimeout(() => finish(null, "SIGKILL"), KILL_GRACE_MS * 3));
    };

    /** Emit redacted text under the cap; past it, drop and say so once. */
    const emit = (streamName: "stdout" | "stderr", raw: string): void => emitRedacted(streamName, redact(raw));
    const emitRedacted = (streamName: "stdout" | "stderr", text: string): void => {
      if (!text) return;
      if (truncated) return;
      const room = cap - emitted;
      const bytes = Buffer.byteLength(text);
      if (bytes <= room) {
        emitted += bytes;
        transcript += text;
        send({ type: "out", stream: streamName, text });
        return;
      }
      // Cut on a character boundary inside the room that is left.
      const part = Buffer.from(text).subarray(0, room).toString("utf8").replace(/\uFFFD$/, "");
      if (part) {
        emitted += Buffer.byteLength(part);
        transcript += part;
        send({ type: "out", stream: streamName, text: part });
      }
      truncated = true;
      send({ type: "notice", text: `output limit (${cfg.maxOutputKb} KB) reached: the rest of the output is dropped` });
    };

    // Line-buffered per stream, so a secret split across two writes is redacted whole.
    const lineReader = (streamName: "stdout" | "stderr") => {
      const dec = new StringDecoder("utf8");
      let pending = "";
      return {
        push(b: Buffer): void {
          // Past the cap everything is dropped anyway: keep draining the pipe (so the child never blocks and still exits
          // with its own code) but do no decoding, redaction or buffering, which let a flood starve the timeout timer.
          if (truncated) return;
          pending += dec.write(b);
          const nl = pending.lastIndexOf("\n");
          if (nl !== -1) {
            emit(streamName, pending.slice(0, nl + 1));
            pending = pending.slice(nl + 1);
          }
          if (pending.length > PARTIAL_LINE_MAX * 2) {
            // Review m4: a long line with no newline is emitted on a sliding
            // window. The last PARTIAL_LINE_MAX characters are always held
            // back, and a cut is taken only where redacting the whole
            // buffer ENDS WITH the redaction of the held-back part, so no
            // secret (literal or pattern) is split across a flush.
            const whole = redact(pending);
            for (let b = pending.length - PARTIAL_LINE_MAX; b > 0; b -= PARTIAL_LINE_MAX) {
              const tail = redact(pending.slice(b));
              if (whole.endsWith(tail)) {
                emitRedacted(streamName, whole.slice(0, whole.length - tail.length));
                pending = pending.slice(b);
                return;
              }
            }
            // No clean cut in 64 KB: no secret is that long; flush all but the window.
            if (pending.length > PARTIAL_LINE_HARD_MAX) {
              emit(streamName, pending.slice(0, pending.length - PARTIAL_LINE_MAX));
              pending = pending.slice(pending.length - PARTIAL_LINE_MAX);
            }
          }
        },
        flush(): void {
          pending += dec.end();
          emit(streamName, pending);
          pending = "";
        },
      };
    };
    const out = lineReader("stdout");
    const err = lineReader("stderr");
    child.stdout?.on("data", (b: Buffer) => out.push(b));
    child.stderr?.on("data", (b: Buffer) => err.push(b));

    const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) return;
      settled = true;
      for (const t of timers) clearTimeout(t);
      out.flush();
      err.flush();
      // The run is over; anything it left in its group goes with it.
      killTree("SIGKILL");
      untrack();
      child.stdout?.destroy();
      child.stderr?.destroy();
      busy = false;
      const durationMs = Date.now() - started;
      if (timedOut) send({ type: "notice", text: `timed out after ${Math.round(opts.timeoutMs / 1000)} s` });
      send({ type: "end", runId, code, signal: signal ?? (timedOut ? "SIGTERM" : null), timedOut, truncated, durationMs });
      if (!res.writableEnded) res.end();
      runs.unshift({ summary: { runId, argv: opts.shown, shell: opts.shell, cwd: opts.cwd, startedAt: started, code, timedOut, truncated, bytes: Buffer.byteLength(transcript) }, transcript });
      runs.length = Math.min(runs.length, KEEP_RUNS);
      log(`[cli] run ${runId} ${timedOut ? "timed out" : `ended ${code ?? signal ?? "?"}`} in ${durationMs} ms (${emitted} bytes${truncated ? ", truncated" : ""})`);
    };

    timers.push(
      setTimeout(() => {
        timedOut = true;
        stop();
      }, opts.timeoutMs),
    );
    child.on("error", (e) => {
      emit("stderr", `[vault-studio] could not start ${opts.launch[0]}: ${(e as NodeJS.ErrnoException).code ?? ""} ${e.message}\n`);
      setImmediate(() => finish(null, null));
    });
    child.on("close", (code, signal) => finish(code, signal));
    // The client went away (tab closed, Stop pressed): end the run with it.
    res.on("close", () => {
      if (!settled) {
        log(`[cli] run ${runId}: the client disconnected, stopping it`);
        stop();
      }
    });
  }

  function registerApiRoutes(api: Router): void {
    // Registered BEFORE the agent-CLI settings route (POST /api/cli/:id), which would otherwise take "run" as a CLI id.
    api.post("/cli/run", async (req, res) => {
      const b = (req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;
      const problem = bodyProblem(b);
      if (problem) {
        // A misused approval is spent (it was meant for one exact request).
        const misused = typeof b["approval"] === "string" ? approvals.get(b["approval"]) : undefined;
        if (misused) misused.used = true;
        res.status(400).json({ error: problem });
        return;
      }
      const cfg = deps.config.cliPanel;
      const timeoutMs = Math.min(typeof b["timeoutSec"] === "number" ? b["timeoutSec"] : cfg.timeoutSec, cfg.timeoutSec) * 1000;
      pruneApprovals();

      // ---- a shell string: never run on this request (see the header) ----
      if (typeof b["shell"] === "string") {
        const command = b["shell"];
        if (!cfg.allowShell) {
          res.status(403).json({ denied: true, reason: `shell strings are off (${SP.cliPanel})`, error: "shell strings are off; run an argv, or turn shell strings on in Settings" });
          return;
        }
        if (cfg.programs.length > 0) {
          res.status(403).json({ denied: true, reason: "a program allowlist is set, and a shell string can run any program", error: "shell strings cannot be used while a program allowlist is set" });
          return;
        }
        const deny = deps.engine.denylisted({ id: "cli-panel:shell", name: "shell", args: { command } });
        if (deny.denied) {
          log(`[cli] refused a shell string: ${deny.reason ?? "denylist"}`);
          res.status(403).json({ denied: true, reason: deny.reason ?? "denylist", error: `refused: ${deny.reason ?? "denylist"}` });
          return;
        }
        const cwdR = resolveCommandCwd(typeof b["cwd"] === "string" ? b["cwd"] : undefined, deps.config, deps.dataHome);
        if ("error" in cwdR) {
          res.status(400).json({ error: cwdR.error });
          return;
        }
        const approval: PendingApproval = { id: crypto.randomBytes(18).toString("base64url"), command, cwd: cwdR.cwd, expiresAt: Date.now() + ttl, used: false };
        approvals.set(approval.id, approval);
        const { used: _u, ...view } = approval;
        res.status(428).json({ needsApproval: true, approval: view, error: "approve this exact shell string to run it once" });
        return;
      }

      if (busy) {
        res.status(409).json({ error: "a CLI run is already in progress; wait for it to finish or stop it" });
        return;
      }

      // ---- an approved shell string ----
      if (typeof b["approval"] === "string") {
        const a = approvals.get(b["approval"]);
        if (!a || a.used || a.expiresAt <= Date.now()) {
          res.status(410).json({ error: "that approval is unknown, used or expired; send the shell string again to get a new one" });
          return;
        }
        a.used = true;
        if (!cfg.allowShell || cfg.programs.length > 0) {
          res.status(403).json({ denied: true, reason: "shell strings are off", error: "shell strings were turned off since this approval was given" });
          return;
        }
        // Judged again at run time: the denylist options are live.
        const deny = deps.engine.denylisted({ id: "cli-panel:shell", name: "shell", args: { command: a.command } });
        if (deny.denied) {
          res.status(403).json({ denied: true, reason: deny.reason ?? "denylist", error: `refused: ${deny.reason ?? "denylist"}` });
          return;
        }
        // And the folder: it was realpath'd when the approval was minted, but may have been swapped since.
        const again = resolveCommandCwd(a.cwd, deps.config, deps.dataHome);
        if ("error" in again || again.cwd !== a.cwd) {
          res.status(400).json({ error: "error" in again ? again.error : "the folder changed since this approval was given" });
          return;
        }
        // Rebase onto wave 5 (stricter on ambiguity): a shell string cannot be
        // parsed, so one that names an agent CLI (program or binaryPath, with
        // quoting undone; see shellAgentEngine for the honest limit) is gated
        // and charged as that CLI's run.
        const shellAgent = shellAgentEngine(a.command, deps.config.cliTools);
        if (shellAgent && budgetRefused(shellAgent, res)) return;
        try {
          deps.audit({ ts: Date.now(), tool: "cli-panel", args: { shell: redact(a.command), cwd: a.cwd, approval: a.id }, mode: "human-shell", reason: "human: approved this exact shell string once in the CLI panel" });
        } catch (err) {
          res.status(500).json({ error: `the audit log could not be written, so nothing was run (${(err as Error).message})` });
          return;
        }
        if (shellAgent) deps.agentBudget?.charge(shellAgent);
        busy = true;
        const launch = shellArgv(a.command);
        stream(res, { launch, shown: [redact(a.command)], shell: true, cwd: a.cwd, timeoutMs });
        return;
      }

      // ---- an argv ----
      const argv = b["argv"] as string[];
      const cwdR = resolveCommandCwd(typeof b["cwd"] === "string" ? b["cwd"] : undefined, deps.config, deps.dataHome);
      const judgeCwd = "cwd" in cwdR ? cwdR.cwd : (deps.config.workspaceRoots[0] ?? ".");
      // Claim the slot BEFORE the (async) checks, so a second request cannot slip in between.
      busy = true;
      let streaming = false;
      try {
        const refusal = await argvRefusal(argv, { engine: deps.engine, cwd: judgeCwd, callId: "cli-panel:argv", roots: deps.config.workspaceRoots, programs: cfg.programs });
        if (refusal) {
          log(`[cli] refused an argv: ${refusal}`);
          res.status(403).json({ denied: true, reason: refusal, error: `refused: ${refusal}` });
          return;
        }
        if ("error" in cwdR) {
          res.status(400).json({ error: cwdR.error });
          return;
        }
        // Rebase onto wave 5: an agent CLI in the chain makes model calls (see agentCliEngine).
        const agent = agentCliEngine(argv, deps.config.cliTools);
        if (agent && budgetRefused(agent, res)) return;
        // Fail-closed audit of the human approval (the Run click): no row, no run.
        try {
          deps.audit({ ts: Date.now(), tool: "cli-panel", args: { argv: argv.map(redact), cwd: cwdR.cwd }, mode: "human", reason: "human: Run clicked in the CLI panel" });
        } catch (err) {
          res.status(500).json({ error: `the audit log could not be written, so nothing was run (${(err as Error).message})` });
          return;
        }
        if (agent) deps.agentBudget?.charge(agent);
        streaming = true;
        stream(res, { launch: argv, shown: argv.map(redact), shell: false, cwd: cwdR.cwd, timeoutMs });
      } finally {
        // stream() frees the slot when the run ends; every refusal frees it here.
        if (!streaming) busy = false;
      }
    });

    api.get("/cli/runs", (_req, res) => {
      res.json({ runs: runs.map((r) => r.summary) });
    });

    api.post("/cli/save", (req, res) => {
      const b = (req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;
      // The request names a run and (optionally) a path; it can never hand in text.
      const extra = Object.keys(b).filter((k) => k !== "runId" && k !== "path");
      if (extra.length || typeof b["runId"] !== "string" || (b["path"] !== undefined && (typeof b["path"] !== "string" || !b["path"] || b["path"].length > 1024))) {
        res.status(400).json({ error: "send {runId, path?} only" });
        return;
      }
      const run = runs.find((r) => r.summary.runId === b["runId"]);
      if (!run) {
        res.status(404).json({ error: "no such run (only the last 10 runs are kept, in memory)" });
        return;
      }
      const at = new Date(run.summary.startedAt);
      const date = todayInZone(at, deps.config.timezone);
      const hms = new Intl.DateTimeFormat("en-GB", { timeZone: deps.config.timezone, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(at).replace(/:/g, "");
      const prog = run.summary.shell ? "shell" : programName(run.summary.argv[0] ?? "run").replace(/[^a-z0-9-]/g, "-").slice(0, 30) || "run";
      const wanted = typeof b["path"] === "string" ? b["path"] : path.join("CLI", `${date}-${hms}-${prog}.md`);
      const target = resolveExportTarget({ config: deps.config, dataHome: deps.dataHome, wanted, defaultName: "" });
      if (!target.ok) {
        res.status(target.status).json({ error: target.error.replace("an export", "a saved run").replace("export path", "save path") });
        return;
      }
      const markdown = redact(cliRunMarkdown(run));
      try {
        fs.mkdirSync(path.dirname(target.abs), { recursive: true });
        // Re-check after creating folders: nothing on the way may lead out of the vault.
        const again = resolveExportTarget({ config: deps.config, dataHome: deps.dataHome, wanted: target.abs, defaultName: "" });
        if (!again.ok) {
          res.status(again.status).json({ error: again.error });
          return;
        }
        // Exclusive create: never replaces a file (or a symlink) that is there.
        fs.writeFileSync(target.abs, markdown, { encoding: "utf8", flag: "wx", mode: 0o644 });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") {
          res.status(409).json({ exists: true, file: target.rel, error: `${target.rel} already exists` });
          return;
        }
        log(`[cli] saving run ${run.summary.runId} failed: ${(err as Error).message}`);
        res.status(500).json({ error: "the run could not be saved" });
        return;
      }
      log(`[cli] saved run ${run.summary.runId} to vault ${target.rel}`);
      try {
        deps.onSaved?.({ runId: run.summary.runId, path: target.abs, title: prog, at: Date.now() });
      } catch (err) {
        log(`[cli] the artifacts log could not record a save (${(err as Error).name})`);
      }
      res.json({ ok: true, file: target.rel, path: target.abs, bytes: Buffer.byteLength(markdown) });
    });
  }

  return { registerApiRoutes };
}
