/**
 * server/slacker.ts — the Slacker tab (edition 3, package A): a wrapper
 * around an EXTERNAL site reverse-engineering CLI. Studio does not crawl a
 * site or call its APIs itself; it hands the CLI one prompt on stdin, streams
 * what it prints, keeps the run, and reads the recipes the CLI saves.
 *
 *   GET  /api/slacker/status              ready? (configured, installed, enabled, env filled) + last run
 *   GET  /api/slacker/settings            Settings > Slacker form (env values never sent)
 *   PUT  /api/slacker/settings            save it (env values -> secrets.json); a body may hold
 *                                         only the fields that changed (the setup saves row by row)
 *   POST /api/slacker/check               "Check it works": run `<command> --version` once -> {ok, version?, cause?}
 *   GET  /api/slacker/recipes             every <home>/recipes/*.json, summarised
 *   GET  /api/slacker/recipes/:name       one recipe's JSON (redacted)
 *   POST /api/slacker/run                 NDJSON stream of SlackerRunEvent
 *   POST /api/slacker/run/abort           stop the running run
 *   GET  /api/slacker/runs                the last 50 runs (newest first)
 *   GET  /api/slacker/runs/:id            one run with its log (also while it runs)
 *   GET  /api/slacker/analysis/:id        Screens / APIs / Recipe / Impact derived from that run
 *   POST /api/slacker/export              {names[]} programmatic recipes -> standalone Python MCP servers
 *   POST /api/slacker/export/add-to-mcp   {file} add one export to Settings > MCP (created DISABLED)
 *
 * Security decisions:
 *  - Every spawn is an argv array with shell:false. The user's site, goal or
 *    free prompt only ever reaches the CLI on STDIN, never argv. Recipe names
 *    that do reach argv (export) must match [A-Za-z0-9_][A-Za-z0-9_-]{0,63}:
 *    no leading "-", so a name can never read as a flag. (The CLI's argparse
 *    `--save-python-mcp NAME [NAME ...]` is not given a "--" separator: how
 *    argparse treats "--" inside an nargs list varies by Python version, so
 *    the name rule is the guard.) A saved model follows `-m` and must start
 *    with a letter or digit for the same reason. With no model saved, no
 *    `-m` is passed and the program uses its own default.
 *  - `command` passes the agent-CLI binary check (no shells, sudo/env/xargs)
 *    AND a Slacker-only interpreter denylist (SLACKER_INTERPRETERS: sh, bash,
 *    zsh, dash, fish, node, nodejs, python, python3, python3.x, perl, ruby,
 *    php, pwsh, powershell, cmd, env, busybox), on its basename and on the
 *    basename of the file it resolves to, at save AND at run: the run's argv
 *    starts `-m <model>`, which an interpreter would run as a module. It
 *    must also exist and be executable.
 *  - The child gets the scrubbed env (no secrets, no VAULT_STUDIO_*, no AWS
 *    identity) plus ONLY the extra env the user configured in Settings, whose
 *    values live in the 0600 secrets store as secret://slacker/env/<KEY>.
 *    Every line streamed, stored or returned is redacted with the live
 *    secret list (which includes those values). Output is line-buffered so a
 *    secret is not split across two chunks the redactor sees separately.
 *  - One run (or export) at a time, a second gets 429; a 20-minute cap; the
 *    child runs in its own process group (tracked, so shutdown stops it) and
 *    Abort signals that group. A run keeps going if the browser disconnects
 *    (it costs model calls); the page re-attaches by polling runs/:id.
 *  - The human's click is audited fail-closed before a spawn (no row, no run).
 *  - Paths sent to the browser show the user's home as "~".
 */
import { spawn, type ChildProcess } from "node:child_process";
import { planLaunch } from "./providers/cli/winshim.js";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Request, Response, Router } from "express";
import {
  SlackerConfigSchema,
  type Config,
  type McpServerPublic,
  type SlackerAnalysis,
  type SlackerConfig,
  type SlackerPreset,
  type SlackerRunEvent,
  type SlackerRunRecord,
  type SlackerRunSummary,
  type SlackerSettingsView,
  type SlackerStatus,
} from "../shared/types.js";
import type { AuditFn } from "./approval/audit.js";
import { scrubEnv } from "./builds/env.js";
import { trackChild } from "./builds/children.js";
import { binaryPathProblem } from "./providers/cli/api.js";
import { redactString, secretList, type SecretSource } from "./redact.js";
import { SECRET_MASK, SECRET_REF_PREFIX, readSecretRefs, setSecretRefs } from "./secrets.js";
import { RECIPE_NAME_RE, StageTracker, analyseRun, buildSlackerPrompt, checkSite, deriveRecipeName, findRecipe, listRecipes } from "./slacker-analysis.js";
import { SETTINGS_PATHS as SP } from "../shared/settings-paths.js";
import { SETUP_QUESTIONS, programChanges, type SetupCause, type SlackerCheckResult } from "../shared/slacker-setup.js";

const RUN_TIMEOUT_MS = 20 * 60_000;
const STOP_GRACE_MS = 3000;
/** The stored log of one run is capped; the OLDEST chunks go first, so the Impact text at the end survives. */
const LOG_CAP_BYTES = 512 * 1024;
/** A partial line longer than this is flushed anyway. */
const LINE_HOLD_BYTES = 8 * 1024;
const MAX_RUNS_KEPT = 100;
const RUNS_LISTED = 50;
/** "Check it works": the version line must come back within this, and only this much output is read. */
const CHECK_TIMEOUT_MS = 10_000;
const CHECK_OUTPUT_CAP = 16 * 1024;
/**
 * The program's own lower-case name: what it is called on PATH and the first
 * word of its `--version` line. Kept here only; never shown on screen.
 */
const PROGRAM_NAME = "slacker";
/** `--version` prints one line: `<name> 1.2.3 (build 6a247218)`. */
const VERSION_LINE_RE = new RegExp(`^${PROGRAM_NAME} ([0-9]+(?:\\.[0-9]+){1,3}) \\(build [0-9A-Za-z._-]{1,40}\\)$`);

/** The version a `--version` answer names, or undefined when its first line is not this program's. */
export function versionOf(stdout: string): string | undefined {
  const first = stdout.split("\n", 1)[0]?.replace(/\r$/, "") ?? "";
  return VERSION_LINE_RE.exec(first)?.[1];
}

/** Whether the first line a program printed starts with this program's own name, as its version line does. */
export function startsWithProgramName(stdout: string): boolean {
  const first = stdout.split("\n", 1)[0] ?? "";
  return first === PROGRAM_NAME || first.startsWith(`${PROGRAM_NAME} `) || first.startsWith(`${PROGRAM_NAME}:`);
}

/** Words a program prints when it stops for want of a sign-in. */
const SIGN_IN_RE = /\b(sign[- ]?in|log[- ]?in|credential|unauthori[sz]ed|expired|token)\b/i;
const RUN_ID_RE = /^[0-9]{13}-[0-9a-f]{8}$/;
const EXPORT_FILE_RE = /^[A-Za-z0-9_-]{1,80}\.py$/;

/** The secret ref one configured env value is stored under. */
export const slackerEnvRef = (key: string): string => `${SECRET_REF_PREFIX}slacker/env/${key}`;

/**
 * Programs the Slacker `command` may never be, beyond the agent-CLI binary
 * check: shells and script interpreters. A run's argv starts `-m <model>`, so
 * `python3` would run the model setting as a module. python, python3 and any
 * pythonN[.M] are matched by pattern.
 */
export const SLACKER_INTERPRETERS: ReadonlySet<string> = new Set([
  "sh", "bash", "zsh", "dash", "fish", "node", "nodejs", "python", "python3", "perl", "ruby", "php", "pwsh", "powershell", "cmd", "env", "busybox",
]);
const PYTHON_RE = /^python[0-9]+(\.[0-9]+)*$/;

/** The interpreter a command path names (lower-cased basename, Windows suffix dropped), or undefined. */
function interpreterOf(p: string): string | undefined {
  const prog = path.basename(p.replace(/\\/g, "/")).toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, "");
  return SLACKER_INTERPRETERS.has(prog) || PYTHON_RE.test(prog) ? prog : undefined;
}

/** Why a Site Decoder command is refused (checked on save and on run), or undefined. */
export function slackerCommandProblem(p: string): string | undefined {
  const bad = binaryPathProblem(p);
  if (bad) return bad.replace(/binaryPath/g, "command").replace("an agent CLI binary", "the Site Decoder command");
  const prog = interpreterOf(p);
  return prog ? `"${prog}" is a shell or script interpreter, not the Site Decoder program` : undefined;
}

export interface CreateSlackerDeps {
  /** The live config; `config.slacker` is read at request time and replaced on save. */
  config: Config;
  /** Studio's data home: runs are kept in <dataHome>/slacker-runs. */
  dataHome: string;
  /** The 0600 secrets store (secrets.json). */
  secretsFile: string;
  /** The live secret list, for redaction. */
  secrets: SecretSource;
  /** Write config.slacker to config.json (without the in-memory API keys). */
  persist: (slacker: SlackerConfig) => void;
  audit: AuditFn;
  /** Settings > MCP's create (always disabled); omitted = add-to-mcp answers 501. */
  mcpCreate?: (input: { id: string; name: string; transport: "stdio"; command: string; args: string[] }) => McpServerPublic;
  /** Presets offered by plugins (Settings > Slacker). */
  presets?: () => SlackerPreset[];
  /** For "~" expansion and display (default os.homedir()). */
  userHome?: string;
  /** Base env the child env is scrubbed from, and PATH for a bare command (default process.env). */
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  log?: (msg: string) => void;
}

/** A refusal with its HTTP status and a plain-English fix. */
class SlackerError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly fix?: string,
  ) {
    super(message);
  }
}

/** Where a run's events go: the HTTP NDJSON stream, or a Chat tool call waiting for the end. */
interface RunSink {
  event: (ev: SlackerRunEvent) => void;
  done: () => void;
}

interface ActiveRun {
  id: string;
  child: ChildProcess;
  rec: SlackerRunRecord;
  bytes: number;
  aborted: boolean;
  untrack: () => void;
}

/** `name` on PATH (executable regular file), or null. */
function onPath(name: string, env: NodeJS.ProcessEnv): string | null {
  // Windows: a bare "slacker" is really slacker.exe / slacker.cmd (PATHEXT), as a shell would find it.
  const exts = process.platform === "win32" && !path.extname(name) ? ["", ".exe", ".cmd"] : [""];
  for (const dir of (env["PATH"] ?? env["Path"] ?? "").split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const full = path.join(dir, name + ext);
      if (isExecutable(full)) return full;
    }
  }
  return null;
}

/**
 * The Site Decoder program when it is on PATH, offered as the "Use detected
 * install" preset. No install folder is guessed: the program is a separate
 * download, so it is found on PATH or through the command saved in Settings.
 */
export function detectSlackerInstall(env: NodeJS.ProcessEnv = process.env): string | null {
  return onPath(PROGRAM_NAME, env);
}

/** Something exists at `file` (never a throw). */
function lexistsQuiet(file: string): boolean {
  try {
    fs.lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

function isExecutable(file: string): boolean {
  try {
    if (!fs.statSync(file).isFile()) return false;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Atomic 0600 JSON write (private temp file renamed into place). */
function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value)}\n`, { mode: 0o600, flag: "wx" });
  try {
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

const summaryOf = (r: SlackerRunRecord): SlackerRunSummary => ({
  id: r.id,
  ...(r.site ? { site: r.site } : {}),
  goal: r.goal,
  ...(r.recipeName ? { recipeName: r.recipeName } : {}),
  startedAt: r.startedAt,
  ...(r.endedAt ? { endedAt: r.endedAt } : {}),
  ...(r.exitCode !== undefined ? { exitCode: r.exitCode } : {}),
  ...(r.aborted ? { aborted: true } : {}),
  ...(r.stage ? { stage: r.stage } : {}),
});

/** The recipe outline Chat shows: Screens, APIs, Recipe steps, Impact, and where to go next. */
export function outlineText(a: SlackerAnalysis, rec: SlackerRunSummary): string {
  const lines: string[] = [];
  const status = rec.aborted ? "aborted" : rec.exitCode === 0 ? "finished" : `ended with exit code ${rec.exitCode ?? "a signal"}`;
  lines.push(`Site Decoder run ${rec.id} ${status} (furthest stage: ${rec.stage ?? "none"}). Site: ${rec.site ?? "-"}. Goal: ${rec.goal}`);
  lines.push("", "## Screens");
  lines.push(...(a.uiMap.length ? a.uiMap.slice(0, 20).map((s) => `- ${s.label}`) : ["- none listed"]));
  lines.push("", "## APIs");
  lines.push(...(a.apis.length ? a.apis.slice(0, 30).map((x) => `- ${x.method || "?"} ${x.url}`) : ["- none found"]));
  lines.push("", "## Recipe");
  if (a.recipe) {
    lines.push(`${a.recipe.name} (${a.recipe.type}, ${a.recipe.steps} step(s))${a.recipe.description ? `: ${a.recipe.description}` : ""}`);
    a.recipe.stepList.slice(0, 30).forEach((s, i) => lines.push(`${i + 1}. ${s.tool ? `[${s.tool}] ` : ""}${s.intent}`));
    lines.push(a.recipe.exportable ? "Exportable: yes (Site Decoder page > Recipe > Export to MCP server)." : "Exportable: no (agentic recipe; needs a model each run).");
  } else lines.push("No recipe was saved.");
  lines.push("", "## Impact", a.impact ?? "No impact summary was written.");
  lines.push("", "Technical details and results: open the Site Decoder page and pick this run under History.");
  return lines.join("\n");
}

export function createSlacker(deps: CreateSlackerDeps) {
  const log = deps.log ?? ((m: string) => console.warn(m));
  const baseEnv = deps.env ?? process.env;
  const userHome = deps.userHome ?? os.homedir();
  const timeoutMs = deps.timeoutMs ?? RUN_TIMEOUT_MS;
  const runsDir = path.join(deps.dataHome, "slacker-runs");
  const redact = (s: string) => redactString(s, { secrets: secretList(deps.secrets) });
  let active: ActiveRun | null = null;
  /** An export holds the same one-at-a-time slot as a run. */
  let exporting = false;
  /** One "Check it works" at a time. */
  let checking = false;

  const cfg = (): SlackerConfig => deps.config.slacker ?? SlackerConfigSchema.parse({});
  const expand = (p: string): string => (p === "~" ? userHome : p.startsWith("~/") ? path.join(userHome, p.slice(2)) : p);
  /** A path for the browser: the user's home shown as "~". */
  const shown = (p: string): string => {
    // Compare with "/" separators (Windows homes are C:\...), case-insensitively on Windows.
    const fwd = (x: string): string => x.replace(/\\/g, "/").replace(/\/+$/, "");
    const fold = (x: string): string => (process.platform === "win32" ? x.toLowerCase() : x);
    const home = fwd(userHome);
    const n = fwd(p);
    if (!home || (fold(n) !== fold(home) && !fold(n).startsWith(`${fold(home)}/`))) return p;
    return `~${n.slice(home.length)}`;
  };
  const stateHome = (): string => expand(cfg().home ?? "~/.slacker");
  const recipesDir = (): string => path.join(stateHome(), "recipes");
  const exportsDir = (): string => path.join(stateHome(), "exports");

  /** Configured env names -> stored values ("" when not set yet). */
  function envValues(): Record<string, string> {
    const refs = readSecretRefs(deps.secretsFile);
    return Object.fromEntries(cfg().envKeys.map((k) => [k, refs[slackerEnvRef(k)] ?? ""]));
  }

  /** The command resolved to an executable, or why it cannot be. */
  function resolveCommand(): { exe: string } | { problem: string; interpreter?: true } | null {
    const c = cfg().command;
    if (!c) return null;
    const p = expand(c);
    const bad = slackerCommandProblem(p);
    if (bad) return { problem: bad };
    const bare = !p.includes("/") && !p.includes("\\");
    const exe = bare ? onPath(p, baseEnv) : isExecutable(p) ? p : null;
    if (!exe) return { problem: `${shown(p)} was not found, or is not a program` };
    // A link named "slacker" that resolves to an interpreter is refused too.
    let real = exe;
    try {
      real = fs.realpathSync(exe);
    } catch {
      /* keep exe */
    }
    const prog = interpreterOf(real);
    return prog ? { problem: `${shown(p)} resolves to "${prog}", a shell or script interpreter, not the Site Decoder program`, interpreter: true } : { exe };
  }

  /** The program and argument prefix to spawn for `exe` (readiness() has already accepted it). */
  function launchOf(exe: string): { command: string; prefix: string[] } {
    const plan = planLaunch(exe, { env: baseEnv });
    if (!plan.ok) throw new SlackerError(503, `Site Decoder cannot start: ${plan.error}.`, `Choose the program's .exe file, or its npm command file, in ${SP.siteDecoder}.`);
    return plan;
  }

  /** Ready to spawn, or the first reason it is not (with the fix the UI shows). */
  function readiness(): { exe: string; model: string | undefined } {
    const c = cfg();
    // Each reason is shown to a reader who does not code, with a fix that names a setup row.
    // No saved model is not a reason: the program then picks its own.
    if (!c.command) throw new SlackerError(503, "Site Decoder is not set up: it does not know where its program is.", `Answer "${SETUP_QUESTIONS.program}" in ${SP.siteDecoder}.`);
    const chooseAgain = `Choose the Site Decoder program file itself in ${SP.siteDecoder}.`;
    const deny = interpreterOf(expand(c.command));
    if (deny) throw new SlackerError(503, `Site Decoder cannot start: "${deny}" is a shell or script interpreter, not the Site Decoder program.`, chooseAgain);
    const r = resolveCommand();
    if (r && "interpreter" in r) throw new SlackerError(503, `Site Decoder cannot start: ${r.problem}.`, chooseAgain);
    if (!r || "problem" in r) throw new SlackerError(503, `Site Decoder cannot find its program: ${r && "problem" in r ? r.problem : "no file is chosen"}.`, "Site Decoder needs a separate program. Choose its file in Settings.");
    if (!c.enabled) throw new SlackerError(503, "Site Decoder is turned off.", `Press Check it works in ${SP.siteDecoder}.`);
    const missing = Object.entries(envValues()).filter(([, v]) => !v).map(([k]) => k);
    if (missing.length > 0) throw new SlackerError(503, `Site Decoder needs a value for ${missing.join(", ")}.`, `Fill it in under ${SP.siteDecoder} > Advanced.`);
    // Windows: only a real .exe or a stock npm command shim can start (never a shell).
    launchOf(r.exe);
    return { exe: r.exe, model: c.model };
  }

  /** The start of a run's argv: `-m <model>` for a saved model, nothing when the program is left to choose. */
  const modelArgs = (model: string | undefined): string[] => (model ? ["-m", model] : []);

  /** The child's env: scrubbed, unbuffered Python output, plus the user's configured env. */
  const childEnv = (): NodeJS.ProcessEnv => ({ ...scrubEnv(baseEnv), PYTHONUNBUFFERED: "1", PYTHONIOENCODING: "utf-8", ...envValues() });

  function status(): SlackerStatus {
    const c = cfg();
    const r = resolveCommand();
    let reason: string | undefined;
    let fix: string | undefined;
    try {
      readiness();
    } catch (err) {
      reason = (err as Error).message;
      fix = (err as SlackerError).fix;
    }
    const last = listRuns()[0];
    return {
      configured: Boolean(c.command),
      hasCommand: Boolean(c.command),
      hasModel: Boolean(c.model),
      detected: detectSlackerInstall(baseEnv) !== null,
      installed: Boolean(r && "exe" in r),
      enabled: c.enabled,
      ready: reason === undefined,
      ...(reason ? { reason: redact(reason) } : {}),
      ...(fix ? { fix } : {}),
      recipesDir: shown(recipesDir()),
      running: active !== null || exporting,
      ...(active ? { runningId: active.id } : {}),
      ...(last ? { lastRun: last } : {}),
      missingEnv: Object.entries(envValues()).filter(([, v]) => !v).map(([k]) => k),
    };
  }

  /* ------------------------------- run storage ------------------------------- */

  function readRun(id: string): SlackerRunRecord | null {
    if (active?.id === id) return active.rec;
    if (!RUN_ID_RE.test(id)) return null;
    const file = path.join(runsDir, `${id}.json`);
    try {
      const st = fs.lstatSync(file);
      if (!st.isFile() || st.size > LOG_CAP_BYTES * 3) return null;
      const rec = JSON.parse(fs.readFileSync(file, "utf8")) as SlackerRunRecord;
      return rec && rec.id === id && Array.isArray(rec.log) ? rec : null;
    } catch {
      return null;
    }
  }

  /** Run ids on disk, newest first (the id starts with its start time in ms). */
  function runIds(): string[] {
    try {
      return fs
        .readdirSync(runsDir)
        .filter((f) => f.endsWith(".json") && RUN_ID_RE.test(f.slice(0, -5)))
        .map((f) => f.slice(0, -5))
        .sort()
        .reverse();
    } catch {
      return [];
    }
  }

  function listRuns(): SlackerRunSummary[] {
    const out: SlackerRunSummary[] = active ? [summaryOf(active.rec)] : [];
    for (const id of runIds().slice(0, RUNS_LISTED)) {
      if (id === active?.id) continue;
      const r = readRun(id);
      if (r) out.push(summaryOf(r));
    }
    return out.slice(0, RUNS_LISTED);
  }

  function saveRun(rec: SlackerRunRecord): void {
    try {
      writeJsonAtomic(path.join(runsDir, `${rec.id}.json`), rec);
      for (const old of runIds().slice(MAX_RUNS_KEPT)) fs.rmSync(path.join(runsDir, `${old}.json`), { force: true });
    } catch (err) {
      log(`[slacker] could not save run ${rec.id}: ${redact((err as Error).message)}`);
    }
  }

  function signalGroup(child: ChildProcess, sig: NodeJS.Signals): void {
    if (child.pid === undefined) return;
    try {
      if (process.platform === "win32") child.kill(sig);
      else process.kill(-child.pid, sig);
    } catch {
      // Already gone.
    }
  }

  /** SIGTERM the group now and SIGKILL it after a grace period if it is still running. */
  function stop(child: ChildProcess): void {
    signalGroup(child, "SIGTERM");
    const t = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) signalGroup(child, "SIGKILL");
    }, STOP_GRACE_MS);
    t.unref();
  }

  /* ---------------------------------- run ---------------------------------- */

  interface RunInput {
    prompt: string;
    site?: string;
    goal: string;
    recipeName?: string;
    flags: string[];
  }

  /** Validate a run body into the prompt (stdin) and the flags (argv). */
  function parseRunBody(body: Record<string, unknown>): RunInput {
    const browser = body["browser"] !== false;
    const incognito = body["incognito"] === true;
    const importCookies = body["importCookies"] === true;
    if (importCookies && !browser) throw new SlackerError(400, "Using your Firefox sign-ins needs the browser.", "Tick Open pages in a browser, or untick Use my Firefox sign-ins.");
    const flags = ["--no-slack", ...(browser ? [] : ["--no-browser"]), ...(incognito ? ["--incognito"] : []), ...(importCookies ? ["--import-firefox-cookies", "all"] : [])];
    const goal = typeof body["goal"] === "string" ? body["goal"].trim() : "";
    if (body["site"] !== undefined && body["site"] !== "") {
      const s = checkSite(body["site"]);
      if ("error" in s) throw new SlackerError(400, s.error);
      if (!goal) throw new SlackerError(400, "Say what you want from the site.");
      if (goal.length > 4000) throw new SlackerError(400, "What you want is too long: 4000 characters at most.");
      const named = typeof body["recipeName"] === "string" && body["recipeName"].trim() ? body["recipeName"].trim() : deriveRecipeName(s.site, goal);
      if (!RECIPE_NAME_RE.test(named)) throw new SlackerError(400, "The name may use letters, numbers, _ and - only, not start with -, and be 64 at most.");
      return { prompt: buildSlackerPrompt({ site: s.site, goal, recipeName: named }), site: s.site, goal, recipeName: named, flags };
    }
    const prompt = typeof body["prompt"] === "string" ? body["prompt"].trim() : "";
    if (!prompt) throw new SlackerError(400, "Type a web address and what you want from it.");
    if (prompt.length > 20_000) throw new SlackerError(400, "That request is too long: 20000 characters at most.");
    return { prompt, goal: prompt.replace(/\s+/g, " ").slice(0, 200), flags };
  }

  /** Spawn the CLI for `input` and stream it to `res` as NDJSON. Checks have passed. */
  function startRun(exe: string, argv: string[], input: RunInput, res: Response | RunSink): void {
    const id = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
    const rec: SlackerRunRecord = {
      id,
      ...(input.site ? { site: input.site } : {}),
      goal: redact(input.goal),
      ...(input.recipeName ? { recipeName: input.recipeName } : {}),
      startedAt: new Date().toISOString(),
      log: [],
      recipeBefore: listRecipes(recipesDir()).map((r) => r.name),
      recipeAfter: [],
    };
    const cwd = stateHome();
    fs.mkdirSync(cwd, { recursive: true });
    const isWin = process.platform === "win32";
    const launch = launchOf(exe);
    const child = spawn(launch.command, [...launch.prefix, ...argv], {
      cwd,
      env: childEnv(),
      shell: false,
      // Own process group (posix), so Abort and the shutdown hook reach everything it starts (the browser too).
      detached: !isWin,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const run: ActiveRun = { id, child, rec, bytes: 0, aborted: false, untrack: trackChild(child.pid) };
    active = run;
    const tracker = new StageTracker();

    const sink: RunSink =
      "setHeader" in res
        ? (() => {
            res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
            res.setHeader("Cache-Control", "no-cache, no-transform");
            res.setHeader("X-Accel-Buffering", "no");
            return {
              event: (ev: SlackerRunEvent) => {
                if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(ev)}\n`);
              },
              done: () => {
                if (!res.writableEnded) res.end();
              },
            };
          })()
        : res;
    const send = (ev: SlackerRunEvent): void => sink.event(ev);
    send({ stream: "start", id, ...(input.recipeName ? { recipeName: input.recipeName } : {}) });

    /** Store + stream one redacted piece of output; stdout lines also drive the stage strip. */
    const emit = (s: "o" | "e", raw: string): void => {
      const text = redact(raw);
      rec.log.push({ s, t: text });
      run.bytes += Buffer.byteLength(text);
      while (run.bytes > LOG_CAP_BYTES && rec.log.length > 1) {
        run.bytes -= Buffer.byteLength(rec.log.shift()!.t);
        rec.logTruncated = true;
      }
      send({ stream: s === "o" ? "stdout" : "stderr", text });
      if (s === "o") {
        for (const line of text.split("\n")) {
          const stage = tracker.advance(line);
          if (stage) {
            rec.stage = stage;
            send({ stream: "stage", stage });
          }
        }
      }
    };
    emit("o", `> site-decoder ${argv.join(" ")}\n`);

    // Line-buffered, so the redactor always sees whole lines (a secret is
    // never split across two chunks); a very long partial line is flushed.
    const held = { o: "", e: "" };
    const onData = (s: "o" | "e") => (b: Buffer) => {
      const buf = held[s] + b.toString("utf8");
      const nl = buf.lastIndexOf("\n");
      if (nl >= 0) {
        emit(s, buf.slice(0, nl + 1));
        held[s] = buf.slice(nl + 1);
      } else held[s] = buf;
      if (held[s].length > LINE_HOLD_BYTES) {
        emit(s, held[s]);
        held[s] = "";
      }
    };
    child.stdout?.on("data", onData("o"));
    child.stderr?.on("data", onData("e"));

    const timer = setTimeout(() => {
      send({ stream: "error", text: `Stopped: the run took longer than ${Math.round(timeoutMs / 60_000) || 1} minutes.` });
      emit("e", `[vault-studio] stopped after ${Math.round(timeoutMs / 1000)}s\n`);
      stop(child);
    }, timeoutMs);
    timer.unref();

    let finished = false;
    const finish = (code: number | null, spawnError?: string): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      for (const s of ["o", "e"] as const) if (held[s]) emit(s, `${held[s]}\n`);
      if (spawnError) {
        emit("e", `[vault-studio] could not start the Site Decoder program: ${spawnError}\n`);
        send({ stream: "error", text: redact(`Could not start the Site Decoder program: ${spawnError}`) });
      }
      rec.endedAt = new Date().toISOString();
      rec.exitCode = code;
      if (run.aborted) rec.aborted = true;
      rec.recipeAfter = listRecipes(recipesDir()).map((r) => r.name);
      run.untrack();
      saveRun(rec);
      active = null;
      log(`[slacker] run ${id} ended ${run.aborted ? "(aborted) " : ""}with ${code ?? "a signal"}`);
      send({ stream: "end", code: code ?? -1, id, ...(run.aborted ? { aborted: true } : {}) });
      sink.done();
    };
    child.on("error", (err) => finish(null, err.message));
    child.on("close", (code) => finish(code));

    // The prompt goes in on stdin, never argv: no quoting or injection concern.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input.prompt.endsWith("\n") ? input.prompt : `${input.prompt}\n`);
    log(`[slacker] run ${id} started (pid ${child.pid ?? "?"})`);
  }

  /* --------------------------------- export --------------------------------- */

  /** The Python an exported server runs with: the one beside the command (a venv's bin/), else python3. */
  function pythonFor(exe: string): string {
    const sibling = path.join(path.dirname(exe), process.platform === "win32" ? "python.exe" : "python");
    return isExecutable(sibling) ? sibling : "python3";
  }

  const exportFiles = (): { name: string; bytes: number }[] => {
    try {
      return fs
        .readdirSync(exportsDir(), { withFileTypes: true })
        .filter((e) => e.isFile() && EXPORT_FILE_RE.test(e.name))
        .map((e) => ({ name: e.name, bytes: fs.statSync(path.join(exportsDir(), e.name)).size }));
    } catch {
      return [];
    }
  };

  /** Run the export flag and collect what it printed (bounded, redacted). */
  function capture(exe: string, argv: string[], cwd: string): Promise<{ code: number | null; out: string }> {
    return new Promise((resolve) => {
      const launch = launchOf(exe);
      const child = spawn(launch.command, [...launch.prefix, ...argv], { cwd, env: childEnv(), shell: false, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      const untrack = trackChild(child.pid);
      let out = "";
      const add = (b: Buffer) => {
        out = (out + b.toString("utf8")).slice(-64 * 1024);
      };
      child.stdout?.on("data", add);
      child.stderr?.on("data", add);
      const timer = setTimeout(() => stop(child), timeoutMs);
      timer.unref();
      let done = false;
      const end = (code: number | null, extra = "") => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        untrack();
        resolve({ code, out: redact(out + extra) });
      };
      child.on("error", (err) => end(null, `\n[vault-studio] could not start the Site Decoder command: ${err.message}`));
      child.on("close", (code) => end(code));
    });
  }

  async function runExport(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const raw = body["names"];
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > 20) throw new SlackerError(400, "body must be { names: [recipeName, ...] } (1 to 20)");
    const names = raw.filter((n): n is string => typeof n === "string" && RECIPE_NAME_RE.test(n));
    if (names.length !== raw.length) throw new SlackerError(400, "recipe names: letters, digits, _ and - only, not starting with -");
    const { exe } = readiness();
    if (active || exporting) throw new SlackerError(429, "a Site Decoder run is already in progress", "Wait for it to finish (runs are one at a time on purpose).");
    const known = new Map(listRecipes(recipesDir()).map((r) => [r.name, r]));
    const missing = names.filter((n) => !known.has(n));
    if (missing.length > 0) throw new SlackerError(400, `no such recipe: ${missing.join(", ")}`);
    const agentic = names.filter((n) => !known.get(n)!.exportable);
    if (agentic.length > 0) {
      throw new SlackerError(400, `only programmatic recipes export to a standalone MCP server; these are agentic: ${agentic.join(", ")}`, "An agentic recipe needs a model each time it runs, so it cannot be frozen into a standalone server. Ask Site Decoder to rebuild it as programmatic.");
    }
    const argv = ["--no-slack", "--no-browser", "--save-python-mcp", ...names];
    deps.audit({ ts: Date.now(), tool: "slacker-export", args: { argv: [exe, ...argv].map(redact) }, mode: "human", reason: "human: Export clicked in Site Decoder" });
    const dir = exportsDir();
    fs.mkdirSync(dir, { recursive: true });
    const before = new Set(exportFiles().map((f) => f.name));
    exporting = true;
    let r: { code: number | null; out: string };
    try {
      r = await capture(exe, argv, dir);
    } finally {
      exporting = false;
    }
    // Trust the folder over the exit code: the CLI writes progress to stderr.
    const created = exportFiles().filter((f) => !before.has(f.name));
    const tail = r.out.trim().slice(-2000);
    if (created.length === 0) return { status: 502, body: { error: "Site Decoder did not make the app.", fix: "The saved steps may not have passed the program's own check.", log: tail, dir: shown(dir) } };
    const python = pythonFor(exe);
    const mcpServers = Object.fromEntries(created.map((f) => [`slacker-${f.name.slice(0, -3)}`, { command: shown(python), args: [shown(path.join(dir, f.name))] }]));
    return { status: 200, body: { ok: true, created, dir: shown(dir), log: tail, mcpServers } };
  }

  /** Add one exported server to Settings > MCP (the MCP store's own create: always DISABLED). */
  function addToMcp(body: Record<string, unknown>): McpServerPublic {
    if (!deps.mcpCreate) throw new SlackerError(501, "the MCP store is not available here");
    const file = typeof body["file"] === "string" ? body["file"] : "";
    if (!EXPORT_FILE_RE.test(file)) throw new SlackerError(400, "file must be an exported .py file name");
    const full = path.join(exportsDir(), file);
    if (!exportFiles().some((f) => f.name === file)) throw new SlackerError(404, `no exported file ${file}`);
    const { exe } = readiness();
    const stem = file.slice(0, -3);
    const id = `slacker-${stem.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`.replace(/-+/g, "-").slice(0, 40).replace(/-+$/, "");
    deps.audit({ ts: Date.now(), tool: "slacker-add-mcp", args: { id, file }, mode: "human", reason: "human: Add to MCP clicked in Site Decoder" });
    return deps.mcpCreate({ id, name: `Site Decoder: ${stem}`.slice(0, 120), transport: "stdio", command: pythonFor(exe), args: [full] });
  }

  /* ---------------------------------- check ---------------------------------- */

  /**
   * "Check it works": start the saved program once with `--version` and
   * nothing else, then say whether a run could start. It passes only when the
   * first line printed is this program's own version line, so another program
   * that merely runs is "wrong-file". No shell, no user text in argv, no
   * stdin, the scrubbed env WITHOUT the user's extra settings (a version line
   * needs no secret), a short time cap, and only the first CHECK_OUTPUT_CAP
   * bytes are read. The answer is a cause from the shared table, or the
   * version number (digits and dots only): nothing else the program printed
   * leaves the server.
   *
   * It runs whether Site Decoder is switched on or off, on purpose: the setup
   * checks first and switches on only after a pass. It never changes the switch.
   */
  async function check(): Promise<SlackerCheckResult> {
    const c = cfg();
    const failed = (cause: SetupCause): SlackerCheckResult => {
      log(`[slacker] check: ${cause}`);
      return { ok: false, cause };
    };
    if (!c.command) return failed("not-found");
    const p = expand(c.command);
    const r = resolveCommand();
    if (!r || "problem" in r) {
      const bare = !p.includes("/") && !p.includes("\\");
      const wrong = slackerCommandProblem(p) !== undefined || (r !== null && "interpreter" in r) || (!bare && lexistsQuiet(p));
      return failed(wrong ? "wrong-file" : "not-found");
    }
    let launch: { command: string; prefix: string[] };
    try {
      launch = launchOf(r.exe);
    } catch {
      return failed("wrong-file");
    }
    if (checking) throw new SlackerError(429, "a check is already running", "Wait a moment, then press Check it works again.");
    // Fail-closed audit of the human's click, as for a run: no audit line, no spawn.
    try {
      deps.audit({ ts: Date.now(), tool: "slacker-check", args: { argv: [r.exe, "--version"].map(redact) }, mode: "human", reason: "human: Check it works clicked in Site Decoder setup" });
    } catch (err) {
      throw new SlackerError(500, `the audit log could not be written, so nothing was run (${(err as Error).message})`);
    }
    checking = true;
    let ran: { code: number | null; out: string; stdout: string; spawnError?: string; timedOut: boolean };
    try {
      ran = await runVersion(launch);
    } finally {
      checking = false;
    }
    if (ran.spawnError !== undefined) return failed(ran.spawnError === "ENOENT" ? "not-found" : "will-not-start");
    if (ran.timedOut) return failed("will-not-start");
    // Sign-in words count only from this program: any other file that fails is the wrong file, whatever it prints.
    if (ran.code !== 0) return failed(startsWithProgramName(ran.stdout) && SIGN_IN_RE.test(ran.out) ? "no-sign-in" : "wrong-file");
    // A file that runs but does not answer with this program's version line is not the program.
    const version = versionOf(ran.stdout);
    if (version === undefined) return failed("wrong-file");
    if (Object.values(envValues()).some((v) => !v)) return failed("no-sign-in");
    log(`[slacker] check: ok (version ${version})`);
    return { ok: true, version };
  }

  /** Spawn `<program> --version` and wait for it (bounded in time and in bytes read). `out` is everything printed, `stdout` only that stream. */
  function runVersion(launch: { command: string; prefix: string[] }): Promise<{ code: number | null; out: string; stdout: string; spawnError?: string; timedOut: boolean }> {
    return new Promise((resolve) => {
      const child = spawn(launch.command, [...launch.prefix, "--version"], {
        cwd: deps.dataHome,
        env: { ...scrubEnv(baseEnv), PYTHONUNBUFFERED: "1", PYTHONIOENCODING: "utf-8" },
        shell: false,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      const untrack = trackChild(child.pid);
      let out = "";
      let stdout = "";
      const add = (b: Buffer) => {
        if (out.length < CHECK_OUTPUT_CAP) out = (out + b.toString("utf8")).slice(0, CHECK_OUTPUT_CAP);
      };
      child.stdout?.on("data", (b: Buffer) => {
        if (stdout.length < CHECK_OUTPUT_CAP) stdout = (stdout + b.toString("utf8")).slice(0, CHECK_OUTPUT_CAP);
        add(b);
      });
      child.stderr?.on("data", add);
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        stop(child);
      }, Math.min(CHECK_TIMEOUT_MS, timeoutMs));
      timer.unref();
      let done = false;
      const end = (code: number | null, spawnError?: string) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        untrack();
        resolve({ code, out, stdout, timedOut, ...(spawnError !== undefined ? { spawnError } : {}) });
      };
      child.on("error", (err) => end(null, (err as NodeJS.ErrnoException).code ?? "error"));
      child.on("close", (code) => end(code));
    });
  }

  /* -------------------------------- settings -------------------------------- */

  /**
   * Plugin presets, dropped when malformed. The server only lists them: the
   * Settings page saves a pressed preset at once through PUT
   * /slacker/settings, with only the keys that preset names, so each value
   * passes the same checks as one typed in (saveSettings below).
   */
  function presets(): SlackerPreset[] {
    let raw: SlackerPreset[] = [];
    try {
      raw = deps.presets?.() ?? [];
    } catch (err) {
      log(`[slacker] presets failed: ${redact((err as Error).message)}`);
    }
    const out = raw.filter((p) => p && typeof p.id === "string" && typeof p.label === "string").slice(0, 10);
    const found = detectSlackerInstall(baseEnv);
    if (found && !slackerCommandProblem(found)) {
      out.unshift({ id: "detected", label: "Use detected install", description: `Found ${shown(found)}`, command: shown(found) });
    }
    return out;
  }

  function settingsView(): SlackerSettingsView {
    const c = cfg();
    const values = envValues();
    return {
      enabled: c.enabled,
      command: c.command ?? "",
      home: c.home ?? "",
      model: c.model ?? "",
      extraArgs: c.extraArgs,
      env: c.envKeys.map((key) => ({ key, set: Boolean(values[key]) })),
      presets: presets(),
    };
  }

  /**
   * Save Settings > Slacker. `env` is the WHOLE list: a key left out is
   * removed (and its stored value deleted); a value equal to the mask keeps
   * the stored one; "" or null clears it (the key stays, and a run refuses
   * until it is filled in). Values go to secrets.json, names to config.json.
   * A changed `command` while switched on is saved switched off (shared/slacker-setup.ts programChanges).
   */
  function saveSettings(body: Record<string, unknown>): SlackerSettingsView {
    const c = cfg();
    const envIn = body["env"];
    if (envIn !== undefined && (typeof envIn !== "object" || envIn === null || Array.isArray(envIn))) throw new SlackerError(400, "env must be an object of NAME -> value");
    const envMap = (envIn ?? null) as Record<string, unknown> | null;
    const pick = (k: string) => (k in body ? body[k] : (c as Record<string, unknown>)[k]);
    const parsed = SlackerConfigSchema.safeParse({
      enabled: pick("enabled"),
      command: pick("command"),
      home: pick("home"),
      model: pick("model"),
      extraArgs: pick("extraArgs"),
      envKeys: envMap ? Object.keys(envMap) : c.envKeys,
    });
    if (!parsed.success) throw new SlackerError(400, parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
    const next = parsed.data;
    // A different program has not passed "Check it works": while Site Decoder
    // is on, such a save is stored switched off, whatever the body asked for.
    if (programChanges({ enabled: c.enabled, command: c.command ?? "" }, { command: next.command ?? "" })) next.enabled = false;
    if (next.command) {
      // "~/..." is expanded first, so it is checked as the absolute path it names.
      const bad = slackerCommandProblem(expand(next.command));
      if (bad) throw new SlackerError(400, bad);
    }
    if (next.home) {
      const h = expand(next.home);
      const resolved = path.resolve(h);
      if (!path.isAbsolute(h) || resolved === path.parse(resolved).root) throw new SlackerError(400, "home must be an absolute folder (or start with ~/), not the root");
    }
    if (envMap) {
      const changes: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(envMap)) {
        if (v === SECRET_MASK) continue;
        if (v !== null && typeof v !== "string") throw new SlackerError(400, `env.${k} must be a string`);
        if (typeof v === "string" && v.length > 16_384) throw new SlackerError(400, `env.${k} is too long`);
        changes[slackerEnvRef(k)] = v ? v : undefined;
      }
      for (const old of c.envKeys) if (!next.envKeys.includes(old)) changes[slackerEnvRef(old)] = undefined;
      if (Object.keys(changes).length > 0) setSecretRefs(deps.secretsFile, changes);
    }
    deps.persist(next);
    deps.config.slacker = next;
    log(`[slacker] settings saved (command ${next.command ? "set" : "unset"}, ${next.envKeys.length} env name(s))`);
    return settingsView();
  }

  /** The recipe a run made: the one it was asked to name, else the first new one. */
  function recipeOfRun(rec: SlackerRunRecord) {
    const dir = recipesDir();
    if (rec.recipeName && rec.recipeAfter.includes(rec.recipeName)) return findRecipe(dir, rec.recipeName);
    const fresh = rec.recipeAfter.find((n) => !rec.recipeBefore.includes(n));
    return fresh && RECIPE_NAME_RE.test(fresh) ? findRecipe(dir, fresh) : null;
  }

  /* --------------------------------- routes --------------------------------- */

  const bodyOf = (req: Request): Record<string, unknown> => (req.body && typeof req.body === "object" && !Array.isArray(req.body) ? (req.body as Record<string, unknown>) : {});

  function fail(res: Response, err: unknown): void {
    if (res.headersSent) return;
    if (err instanceof SlackerError) {
      const msg = redact(err.message);
      res.status(err.status).json({ error: msg, reason: msg, ...(err.fix ? { fix: err.fix } : {}) });
      return;
    }
    const status = typeof (err as { status?: unknown })?.status === "number" ? (err as { status: number }).status : 500;
    res.status(status).json({ error: redact((err as Error)?.message ?? String(err)) });
  }

  const h =
    (fn: (req: Request, res: Response) => void | Promise<void>) =>
    async (req: Request, res: Response): Promise<void> => {
      try {
        await fn(req, res);
      } catch (err) {
        fail(res, err);
      }
    };

  function registerApiRoutes(api: Router): void {
    api.get("/slacker/status", h((_req, res) => void res.json(status())));
    api.get("/slacker/settings", h((_req, res) => void res.json(settingsView())));
    api.put("/slacker/settings", h((req, res) => void res.json(saveSettings(bodyOf(req)))));
    api.post("/slacker/check", h(async (_req, res) => void res.json(await check())));
    api.get("/slacker/recipes", h((_req, res) => void res.json({ recipes: listRecipes(recipesDir()), dir: shown(recipesDir()) })));
    api.get(
      "/slacker/recipes/:name",
      h((req, res) => {
        const name = String(req.params["name"] ?? "");
        if (!RECIPE_NAME_RE.test(name)) throw new SlackerError(400, "recipe name: letters, digits, _ and - only, not starting with -");
        const r = findRecipe(recipesDir(), name);
        if (!r) throw new SlackerError(404, `no recipe ${name}`);
        res.json({ summary: r.summary, recipe: r.doc ? (JSON.parse(redact(JSON.stringify(r.doc))) as unknown) : null });
      }),
    );

    api.post(
      "/slacker/run",
      h((req, res) => {
        const { exe, model } = readiness();
        if (active || exporting) throw new SlackerError(429, "Site Decoder is already working on a run.", "Wait for it to finish, or press Stop. It does one run at a time on purpose.");
        const input = parseRunBody(bodyOf(req));
        const argv = [...modelArgs(model), ...input.flags, ...cfg().extraArgs];
        // Fail-closed audit of the human's click: no audit line, no run.
        try {
          deps.audit({ ts: Date.now(), tool: "slacker-run", args: { argv: [exe, ...argv].map(redact), ...(input.site ? { site: input.site } : {}), goal: redact(input.goal).slice(0, 500) }, mode: "human", reason: "human: Build clicked in Site Decoder" });
        } catch (err) {
          throw new SlackerError(500, `the audit log could not be written, so nothing was run (${(err as Error).message})`);
        }
        startRun(exe, argv, input, res);
      }),
    );

    api.post(
      "/slacker/run/abort",
      h((_req, res) => {
        if (!active) throw new SlackerError(409, "no Site Decoder run is in progress");
        active.aborted = true;
        stop(active.child);
        log(`[slacker] aborting run ${active.id}`);
        res.json({ aborting: true, id: active.id });
      }),
    );

    api.get("/slacker/runs", h((_req, res) => void res.json({ runs: listRuns() })));
    api.get(
      "/slacker/runs/:id",
      h((req, res) => {
        const id = String(req.params["id"] ?? "");
        const rec = readRun(id);
        if (!rec) throw new SlackerError(404, "no such run");
        res.json({ run: rec, running: active?.id === id });
      }),
    );
    api.get(
      "/slacker/analysis/:id",
      h((req, res) => {
        const rec = readRun(String(req.params["id"] ?? ""));
        if (!rec) throw new SlackerError(404, "no such run");
        res.json(analyseRun(rec, active?.id === rec.id ? null : recipeOfRun(rec)));
      }),
    );

    api.post(
      "/slacker/export",
      h(async (req, res) => {
        const r = await runExport(bodyOf(req));
        res.status(r["status"] as number).json(r["body"]);
      }),
    );
    api.post("/slacker/export/add-to-mcp", h((req, res) => void res.status(201).json({ server: addToMcp(bodyOf(req)) })));
  }

  /** Shutdown: stop a run that is still going (its record is saved by the close handler). */
  function stopAll(): void {
    if (active) stop(active.child);
  }

  /**
   * Chat's `site_decoder` tool: the same checks, audit and run as the Build
   * button (the human approved the tool card), but it waits for the end and
   * returns the recipe outline as text. Headless browser, no cookie import.
   */
  async function runForChat(body: { site: string; goal: string; recipeName?: string }, signal?: AbortSignal): Promise<{ ok: boolean; text: string }> {
    let exe: string;
    let model: string | undefined;
    try {
      ({ exe, model } = readiness());
      if (active || exporting) throw new SlackerError(429, "a Site Decoder run is already in progress", "Wait for it to finish.");
    } catch (err) {
      const e = err as SlackerError;
      return { ok: false, text: `Site Decoder cannot run: ${redact(e.message)}${e.fix ? ` Fix: ${e.fix}` : ""}` };
    }
    let input: RunInput;
    try {
      input = parseRunBody({ site: body.site, goal: body.goal, ...(body.recipeName ? { recipeName: body.recipeName } : {}), browser: true });
    } catch (err) {
      return { ok: false, text: `Site Decoder refused the request: ${(err as Error).message}` };
    }
    const argv = [...modelArgs(model), ...input.flags, ...cfg().extraArgs];
    try {
      deps.audit({ ts: Date.now(), tool: "slacker-run", args: { argv: [exe, ...argv].map(redact), site: input.site, goal: redact(input.goal).slice(0, 500) }, mode: "human", reason: "human: site_decoder approved in Chat" });
    } catch (err) {
      return { ok: false, text: `The audit log could not be written, so nothing was run (${(err as Error).message}).` };
    }
    const end = await new Promise<{ id: string; code: number; aborted?: boolean }>((resolve) => {
      let last: { id: string; code: number; aborted?: boolean } = { id: "", code: -1 };
      startRun(exe, argv, input, {
        event: (ev) => {
          if (ev.stream === "start") last = { ...last, id: ev.id };
          if (ev.stream === "end") last = { id: ev.id, code: ev.code, ...(ev.aborted ? { aborted: true } : {}) };
        },
        done: () => resolve(last),
      });
      signal?.addEventListener("abort", () => {
        if (active) {
          active.aborted = true;
          stop(active.child);
        }
      }, { once: true });
    });
    const rec = readRun(end.id);
    if (!rec) return { ok: false, text: "The run ended but its record could not be read." };
    return { ok: end.code === 0 && !end.aborted, text: outlineText(analyseRun(rec, recipeOfRun(rec)), rec) };
  }

  return { registerApiRoutes, status, stopAll, runForChat };
}
