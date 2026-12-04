/**
 * server/commands.ts — saved commands (wave 4, #6): one-click commands the
 * user keeps in <home>/commands.json, listed and run from the Command Centre.
 *
 *   GET  /api/commands            every entry, with platformBlocked / problem
 *   POST /api/commands/:id/run    {confirm?} -> SavedCommandRunResult
 *
 * Security decisions:
 *  - ARGV ONLY. An entry is an argv array spawned with shell:false; an entry
 *    that gives a shell string (`command: "..."`) is invalid (422 on run), and
 *    the argv typo guard refuses `sh -c`, `cmd /c`, `powershell -Command`,
 *    sudo and friends, git push/force and recursive deletes outside the cwd.
 *    Review MAJOR 2: that guard only reads argv[0], so a saved command also
 *    passes the saved-command argv rule (commands-argv.ts): launchers (env,
 *    nice, timeout, xargs, …) are unwrapped and the shell rule re-applied,
 *    find/fd actions and inline interpreter code (python -c, node -e, …)
 *    are refused.
 *  - EVERY run goes through the approval engine's denylist first (rm -rf
 *    of / or ~, mkfs, dd to a device, shutdown, curl|sh, force push, and any
 *    command that names the data home or the token file), which refuses the
 *    run in every mode, an active YOLO grant included (403, nothing
 *    spawned). The human's click on Run is the approval; it is audited
 *    fail-closed (no audit line, no run) in ONE row whose mode is "human"
 *    (review m4: the engine is never asked to approve, so YOLO cannot add a
 *    second, misleading row).
 *  - Windows-only entries (powershell, cmd, schtasks, .ps1/.cmd/.bat) and
 *    entries limited by `platforms` are `platformBlocked` on other hosts and
 *    their run is a 409, so a click never fires something that cannot work.
 *  - The cwd must resolve (realpath) inside a workspace root and not inside
 *    the data home. The env is the build scrubber's (no secrets, no
 *    VAULT_STUDIO_*), output is redacted with the live secret list and
 *    tail-capped, and a run is time-limited (default 60 s, at most 600 s).
 *  - commands.json is in DATA_HOME_FILES, so an agent file tool can never
 *    write it and a build that changes it is stopped by the tamper guard.
 *    The server itself never writes it.
 */
import fs from "node:fs";
import path from "node:path";
import type { Router } from "express";
import { SavedCommandSchema, type Config, type SavedCommand, type SavedCommandList, type SavedCommandRunResult, type SavedCommandView } from "../shared/types.js";
import type { ApprovalEngine } from "./approval/engine.js";
import type { AuditFn } from "./approval/audit.js";
import { checkArgvDenied, runArgv } from "./builds/verify.js";
import { savedCommandArgvProblem } from "./commands-argv.js";

export { savedCommandArgvProblem } from "./commands-argv.js";
import { isWithin, realpathOrUndefined } from "./fs-guard.js";
import { redactString, secretList, type SecretSource } from "./redact.js";

/** commands.json larger than this is not read (it is a short hand-written list). */
const MAX_FILE_BYTES = 256 * 1024;
const MAX_ENTRIES = 100;
const DEFAULT_TIMEOUT_SEC = 60;
const MAX_OUTPUT_BYTES = 64 * 1024;

/** Programs that only exist on Windows (basename, lower case, extension stripped). */
const WINDOWS_PROGRAMS = new Set(["powershell", "cmd", "schtasks", "wscript", "cscript", "reg", "taskkill"]);
const WINDOWS_SCRIPT_RE = /\.(ps1|cmd|bat)$/i;

/**
 * Whether `argv` cannot run on `platform`: `platforms` (when given) does not
 * include it, or the command needs Windows (a Windows-only program, or a
 * .ps1/.cmd/.bat script anywhere in the argv) and this is not Windows.
 * pwsh (PowerShell 7) runs on every OS, so it is not blocked by itself.
 */
export function commandPlatformBlocked(argv: readonly string[], platforms: readonly string[] | undefined, platform: NodeJS.Platform = process.platform): boolean {
  if (platforms && platforms.length > 0 && !platforms.includes(platform)) return true;
  if (platform === "win32") return false;
  const prog = path.basename((argv[0] ?? "").replace(/\\/g, "/")).toLowerCase().replace(/\.exe$/, "");
  if (WINDOWS_PROGRAMS.has(prog)) return true;
  return argv.some((a) => WINDOWS_SCRIPT_RE.test(a.replace(/\\/g, "/")));
}

/**
 * The single line the approval engine's shell denylist judges. Each arg is
 * joined with a space: the denylist rules are plain substring/regex checks
 * on a command line, and every one of them (force push, rm -rf /, the data
 * home path, curl|sh) still matches an argv joined this way.
 */
function denylistLine(argv: readonly string[]): string {
  return argv.join(" ");
}

interface Entry {
  view: SavedCommandView;
  command?: SavedCommand;
}

/**
 * The working directory for an argv run (saved commands; wave 6 reuses it for
 * the service launcher and the CLI panel): `cwd` (absolute, or relative to the
 * first workspace root; unset = that root) must resolve (realpath) to a folder
 * inside a workspace root and NOT inside the data home.
 */
export function resolveCommandCwd(cwd: string | undefined, config: Pick<Config, "workspaceRoots">, dataHome: string): { cwd: string } | { error: string } {
  const roots = config.workspaceRoots.map((r) => path.resolve(r));
  const wanted = cwd ? path.resolve(roots[0] ?? ".", cwd) : roots[0];
  if (!wanted) return { error: "no workspace root is configured" };
  if (wanted.includes("\0")) return { error: "the working folder must not contain a NUL byte" };
  const real = realpathOrUndefined(wanted);
  if (!real || !fs.statSync(real).isDirectory()) return { error: `the working folder ${cwd ?? wanted} does not exist` };
  const inside = roots.some((r) => isWithin(real, realpathOrUndefined(r) ?? r));
  if (!inside) return { error: `the working folder must be inside one of workspaceRoots (${config.workspaceRoots.join(", ")})` };
  const home = realpathOrUndefined(dataHome) ?? path.resolve(dataHome);
  if (isWithin(real, home)) return { error: "a command may not run inside the Vault Studio data home" };
  return { cwd: real };
}

export interface CreateCommandsDeps {
  file: string;
  config: Config;
  /** The interactive approval engine (its denylist knows the token file and the data home). */
  engine: ApprovalEngine;
  /** Fail-closed audit appender for the human's Run click. */
  audit: AuditFn;
  dataHome: string;
  secrets: SecretSource;
  log?: (msg: string) => void;
  platform?: NodeJS.Platform;
}

export function createCommands(deps: CreateCommandsDeps) {
  const log = deps.log ?? ((m: string) => console.warn(m));
  const platform = deps.platform ?? process.platform;
  const running = new Set<string>();

  /** Read commands.json fresh (it is small and hand-edited). Never throws. */
  function load(): { entries: Entry[]; error?: string } {
    let raw: string;
    try {
      const st = fs.lstatSync(deps.file);
      if (!st.isFile()) return { entries: [], error: "commands.json is not a regular file" };
      if (st.size > MAX_FILE_BYTES) return { entries: [], error: "commands.json is larger than 256 KB" };
      raw = fs.readFileSync(deps.file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return { entries: [] };
      return { entries: [], error: `commands.json could not be read: ${(err as Error).message}` };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      return { entries: [], error: `commands.json is not valid JSON: ${(err as Error).message}` };
    }
    const list = Array.isArray(parsed) ? parsed : Array.isArray((parsed as { commands?: unknown })?.commands) ? (parsed as { commands: unknown[] }).commands : null;
    if (!list) return { entries: [], error: "commands.json must be an array of commands" };
    const seen = new Set<string>();
    const entries: Entry[] = [];
    for (const item of list.slice(0, MAX_ENTRIES)) {
      const rec = typeof item === "object" && item !== null ? (item as Record<string, unknown>) : {};
      const rawId = typeof rec["id"] === "string" ? rec["id"].slice(0, 64) : "";
      const p = SavedCommandSchema.safeParse(item);
      if (!p.success) {
        // A shell string is the one mistake worth naming plainly.
        const problem =
          "command" in rec && !("argv" in rec)
            ? "a saved command must be an argv array (\"argv\": [\"program\", \"arg\"]), not a shell string"
            : p.error.issues.map((i) => `${i.path.join(".") || "entry"}: ${i.message}`).join("; ");
        entries.push({ view: { id: rawId, label: rawId || "(invalid entry)", description: "", argv: [], confirm: false, platformBlocked: false, quickLaunch: false, problem } });
        continue;
      }
      const c = p.data;
      if (seen.has(c.id)) {
        entries.push({ view: { id: c.id, label: c.label ?? c.id, description: "", argv: c.argv, confirm: false, platformBlocked: false, quickLaunch: false, problem: "duplicate id (the first entry wins)" } });
        continue;
      }
      seen.add(c.id);
      entries.push({
        command: c,
        view: {
          id: c.id,
          label: c.label ?? c.id,
          description: c.description ?? "",
          argv: c.argv,
          ...(c.cwd ? { cwd: c.cwd } : {}),
          confirm: c.confirm === true,
          platformBlocked: commandPlatformBlocked(c.argv, c.platforms, platform),
          quickLaunch: c.quickLaunch === true,
          ...(c.platforms && c.platforms.length > 0 ? { platforms: c.platforms } : {}),
        },
      });
    }
    return { entries };
  }

  /** The working directory for a run: realpath inside a workspace root, outside the data home. */
  function resolveCwd(c: SavedCommand): { cwd: string } | { error: string } {
    return resolveCommandCwd(c.cwd, deps.config, deps.dataHome);
  }

  function registerApiRoutes(api: Router): void {
    api.get("/commands", (_req, res) => {
      const { entries, error } = load();
      // Edition 3: hostPlatform, so the UI can say "Windows only" rather than just "blocked".
      const body: SavedCommandList = { commands: entries.map((e) => e.view), hostPlatform: platform, ...(error ? { error } : {}) };
      res.json(body);
    });

    api.post("/commands/:id/run", async (req, res) => {
      const id = String(req.params["id"] ?? "");
      const { entries, error } = load();
      const entry = entries.find((e) => e.view.id === id);
      if (!entry) {
        res.status(404).json({ error: error ?? `no saved command "${id}"` });
        return;
      }
      const c = entry.command;
      if (!c) {
        res.status(422).json({ error: entry.view.problem ?? "invalid entry" });
        return;
      }
      if (entry.view.platformBlocked) {
        res.status(409).json({ platformBlocked: true, error: `"${c.id}" cannot run on this computer (${platform}): it needs ${c.platforms?.length ? c.platforms.join(" or ") : "Windows"}` });
        return;
      }
      // 1. The approval engine's DENYLIST on its own (review m4): it refuses
      //    in every mode, YOLO included, and — unlike engine.decide() — never
      //    auto-approves or writes its own audit row, because the approver
      //    here is the human click, recorded once in step 4.
      const deny = deps.engine.denylisted({ id: `saved-command:${c.id}`, name: "shell", args: { command: denylistLine(c.argv) } });
      if (deny.denied) {
        const reason = deny.reason ?? "denylist";
        log(`[commands] refused "${c.id}": ${reason}`);
        res.status(403).json({ denied: true, reason, error: `refused: ${reason}` });
        return;
      }
      const cwdR = resolveCwd(c);
      if ("error" in cwdR) {
        res.status(400).json({ error: cwdR.error });
        return;
      }
      // 2. The argv typo guard (the same one build setup/verify use).
      const typo = checkArgvDenied(c.argv, { cwd: cwdR.cwd });
      if (typo.denied) {
        const reason = `typo guard: ${typo.reason ?? "refused"}`;
        log(`[commands] refused "${c.id}": ${reason}`);
        res.status(403).json({ denied: true, reason, error: `refused: ${reason}` });
        return;
      }
      // 3. Review MAJOR 2: the saved-command argv rule — no shell or inline
      //    interpreter behind any launcher, no find -exec (commands-argv.ts).
      //    Wave 6 review MAJOR-1: with the folder and roots, so an awk / sed
      //    script file is read and judged (outside the roots: refused).
      const argvProblem = savedCommandArgvProblem(c.argv, { cwd: cwdR.cwd, roots: deps.config.workspaceRoots });
      if (argvProblem) {
        const reason = `argv rule: ${argvProblem}`;
        log(`[commands] refused "${c.id}": ${reason}`);
        res.status(403).json({ denied: true, reason, error: `refused: ${reason}` });
        return;
      }
      if (c.confirm && req.body?.confirm !== true) {
        res.status(428).json({ needsConfirm: true, error: `"${c.label ?? c.id}" asks for a confirm before it runs` });
        return;
      }
      if (running.has(c.id)) {
        res.status(409).json({ error: `"${c.id}" is already running` });
        return;
      }
      // 4. Fail-closed audit of the human approval: no audit line, no run.
      //    The ONLY row for this run, naming the real decider.
      try {
        deps.audit({ ts: Date.now(), tool: "saved-command", args: { id: c.id, argv: c.argv, cwd: cwdR.cwd }, mode: "human", reason: "human: Run clicked in the Command Centre" });
      } catch (err) {
        res.status(500).json({ error: `the audit log could not be written, so the command was not run (${(err as Error).message})` });
        return;
      }
      running.add(c.id);
      try {
        const r = await runArgv({
          argv: c.argv,
          cwd: cwdR.cwd,
          timeoutMs: (c.timeoutSec ?? DEFAULT_TIMEOUT_SEC) * 1000,
          secrets: deps.secrets,
          maxOutputBytes: MAX_OUTPUT_BYTES,
        });
        log(`[commands] ran "${c.id}": ${r.ok ? "ok" : r.timedOut ? "timed out" : `exit ${r.exitCode ?? r.signal ?? "?"}`} in ${r.durationMs} ms`);
        const body: SavedCommandRunResult = { ok: r.ok, exitCode: r.exitCode, timedOut: r.timedOut, durationMs: r.durationMs, output: r.output, truncated: r.truncated };
        res.json(body);
      } catch (err) {
        // runArgv rejects only for a denylisted argv, which was checked above.
        res.status(500).json({ error: redactString((err as Error).message, { secrets: secretList(deps.secrets) }) });
      } finally {
        running.delete(c.id);
      }
    });
  }

  return { load, registerApiRoutes };
}
