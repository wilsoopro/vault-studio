/**
 * server/providers/cli/provider.ts — an agent CLI (claude / antigravity / codex /
 * kiro-cli) as a CHAT provider.
 *
 * Each model turn is one headless CLI run: the conversation is flattened into
 * a single prompt (the CLIs are invoked statelessly, so no CLI session state is
 * kept between turns), the CLI runs in the chat's workspace in its READ-ONLY /
 * ask-first mode, and its stream-json is mapped to SSE events:
 *   text deltas -> `text`
 *   a tool the CLI ran itself -> `tool_call` with `external: true` + the CLI's
 *     own `tool_result` (the orchestrator shows these as read-only cards and
 *     never executes them — see server/sse.ts)
 *   usage, when the CLI reports token counts -> `token_usage`
 *   a CLI error / non-zero exit / timeout -> one `error`
 * The binary is the user's own already-logged-in install; the app never
 * handles its login.
 *
 * Fix round F1 (M5): every event (text — through a hold-back buffer so a
 * secret split across chunks is still caught — tool args, tool results,
 * errors) is redacted with the LIVE secret list before it reaches the
 * transcript (and from there observations and lessons). A path-scoped CLI
 * (kiro) runs each turn with a private HOME holding a read-only agent
 * profile limited to the workspace roots, with the data home denied.
 *
 * W1-B: the opt-in "Use my own agents & plugins" (cliTools.<id>.useOwnConfig)
 * replaces that with the REAL HOME and the CLI's own config (kiro: the user's
 * agent via --agent; claude: no --strict-mcp-config). Redaction still applies.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Model, ModelListResponse, ProviderMessage, SseEvent } from "../../../shared/types.js";
import type { Provider, StreamRequest } from "../base.js";
import { redactString, redactValue, secretList, StreamRedactor, type SecretSource } from "../../redact.js";
import { resolveBinary, runProbe, spawnCli, type CliExit } from "./spawn.js";
import { signInCommand } from "./login-args.js";
import { detectCli } from "./detect.js";
import type { CliAdapter, CliEvent, CliModelRow } from "./types.js";

/** The environment a probe of this entry's CLI runs with (its account's config folder included). */
type ProbeEnv = { baseEnv: NodeJS.ProcessEnv; envPassthrough?: readonly string[]; envOverlay?: Record<string, string> };
import { claudeMcpConfig, mcpSecretValues, writeOwnerMarker, writeTempMcpConfig, type ResolvedMcpServer, type TempMcpConfig } from "./mcp.js";
import { sensitivePaths, writeKiroAgent } from "./kiro-agent.js";
import { studioPaths } from "../../config.js";
import { attachmentsRoot } from "../../attachments.js";
import { kiroProfileFormat, prepareKiroWindowsHome, type KiroHomeLinks } from "./kiro-home.js";
import { pointerEnvOnly, preparePassthrough, type LinkedPassthrough } from "./passthrough.js";
import { planLaunch } from "./winshim.js";
import type { CliPassthroughSettings } from "../../../shared/types.js";

/** Largest single prompt argv entry (Linux caps one argv string at 128 KiB). */
export const MAX_PROMPT_CHARS = 100_000;
/**
 * Windows: the longest command line CreateProcess starts, its terminating NUL
 * included (measured 2026-12-12: 32,767 starts, 32,768 fails with spawn
 * ENAMETOOLONG before the CLI runs). The whole flattened chat is one argument
 * of that line, so on Windows the prompt is fitted to it (chatPromptFitting).
 */
export const WINDOWS_COMMAND_LINE_MAX = 32_767;
/**
 * Room kept on a Windows command line for a CLI's own flags: the agent name,
 * model id, MCP config path and fixed options come to a few hundred characters
 * for every adapter, so 1,024 leaves a margin without costing the prompt much.
 */
const WINDOWS_FLAGS_RESERVE = 1_024;
/** The smallest budget the Windows fit cuts a prompt to. */
const MIN_PROMPT_CHARS = 1_000;
const DEFAULT_CHAT_TIMEOUT_MS = 10 * 60_000;

export interface CliProviderOptions {
  /** Settings override or undefined (= the program name on PATH). Read per turn. */
  binary: () => string | undefined;
  /** Working directory for chat runs (the first workspace root). Read per turn. */
  cwd: () => string;
  timeoutMs?: number;
  baseEnv?: NodeJS.ProcessEnv;
  envPassthrough?: readonly string[];
  /** Literal secrets scrubbed from every event; a function is read per turn (m1 live list). */
  secrets?: SecretSource;
  /**
   * Fix round F1 (M5): the directories a path-scoped CLI (kiro) may READ in
   * chat — the workspace roots. Default: the chat cwd only.
   */
  readRoots?: () => string[];
  /** Fix round F1 (M5): VAULT_STUDIO_HOME, always denied to a path-scoped CLI. */
  dataHome?: () => string | undefined;
  /**
   * Item 8: every enabled MCP server (resolved). Per turn, only the servers
   * whose tools runChat ADVERTISED (i.e. the agent's allow list) are handed
   * to a CLI that takes an MCP config file (claude).
   */
  mcpServers?: () => ResolvedMcpServer[];
  /**
   * Fix round F2 (A): the user's `cliTools.<id>.passthrough` for a CLI run
   * under a private HOME (kiro chat); undefined = the adapter's defaults.
   */
  passthrough?: () => CliPassthroughSettings | undefined;
  /**
   * W1-B: the opt-in "Use my own agents & plugins" (cliTools.<id>.useOwnConfig).
   * Read per turn. On: the CLI runs under the REAL HOME with its own config
   * (no generated kiro profile, no strict claude MCP). Absent / false = the
   * confined behaviour below, unchanged.
   */
  ownConfig?: () => boolean;
  /** W1-B (kiro, own config): the user's agent to pass as `--agent`. Read per turn. */
  agentName?: () => string | undefined;
  /**
   * 2026-11-01 (two accounts for one CLI): this provider entry's own config /
   * sign-in folder, handed to the CLI as `adapter.configDirEnv` on every run
   * and probe, so a second entry for the same CLI holds a second sign-in.
   * Read per turn. Absent = the CLI's own default folder.
   */
  configDir?: () => string | undefined;
}

/**
 * The env overlay for a provider entry's `configDir`, or the reason it cannot
 * be used. The folder must exist (the user signs in there with the CLI first)
 * and the adapter must have a config-folder variable.
 */
export function configDirOverlay(adapter: CliAdapter, dir: string | undefined): { env: Record<string, string> } | { error: string } {
  if (!dir) return { env: {} };
  if (!adapter.configDirEnv) return { error: `${adapter.label} has no config-folder setting; remove configDir from this provider entry.` };
  let st: fs.Stats;
  try {
    st = fs.statSync(dir);
  } catch {
    return { error: `${adapter.label} config folder not found: ${dir}. Sign in once with the CLI itself with ${adapter.configDirEnv} set to that folder, then try again.` };
  }
  if (!st.isDirectory()) return { error: `${adapter.label} config folder is not a folder: ${dir}` };
  return { env: { [adapter.configDirEnv]: dir } };
}

const ROLE_LABEL: Record<ProviderMessage["role"], string> = { system: "System", user: "User", assistant: "Assistant", tool: "Tool result" };

/**
 * Flatten a conversation into one prompt. A lone user message passes through
 * unchanged; otherwise the system prompt and the history are labelled, oldest
 * first, and the OLDEST turns are dropped to fit `maxChars`. The result never
 * starts with "-" (it would read as a flag to the CLI's argument parser).
 */
export function chatPrompt(system: string | undefined, messages: ProviderMessage[], maxChars = MAX_PROMPT_CHARS): string {
  const guard = (s: string) => (s.startsWith("-") ? `User: ${s}` : s);
  const last = messages[messages.length - 1];
  if (!system && messages.length === 1 && last?.role === "user") return guard(last.content).slice(0, maxChars);

  const header = `${system ? `${system}\n\n` : ""}Conversation so far (oldest first):\n`;
  const footer = "\n\nReply to the last User message.";
  const rendered = messages.map((m) => `${ROLE_LABEL[m.role]}: ${m.content}`);
  // Keep the newest turns that fit; the latest message is always kept (cut if it alone is too big).
  const budget = maxChars - header.length - footer.length;
  const kept: string[] = [];
  let used = 0;
  for (let i = rendered.length - 1; i >= 0; i--) {
    const r = rendered[i]!;
    if (used + r.length + 2 > budget) {
      if (kept.length === 0) kept.unshift(r.slice(r.length - Math.max(0, budget)));
      break;
    }
    kept.unshift(r);
    used += r.length + 2;
  }
  return guard(`${header}${kept.join("\n\n")}${footer}`).slice(0, maxChars);
}

/**
 * How many characters `arg` takes on a Windows command line, quoted the way
 * libuv quotes it for Node's spawn (src/win/process.c, quote_cmd_arg). An
 * argument holding a space, tab or quote is wrapped in quotes; inside them
 * every quote gets a backslash, and so does every backslash in a run that
 * ends at a quote or at the end of the argument. Other backslashes stay single.
 */
export function windowsArgLength(arg: string): number {
  if (arg.length === 0) return 2;
  if (!/[ \t"]/.test(arg)) return arg.length;
  if (!/["\\]/.test(arg)) return arg.length + 2;
  let extra = 2;
  // From the end, as libuv walks it: true while every character after this
  // one, up to the next quote or the end, is a backslash.
  let escaping = true;
  for (let i = arg.length - 1; i >= 0; i--) {
    const c = arg[i];
    if (escaping && c === "\\") {
      extra++;
    } else if (c === '"') {
      escaping = true;
      extra++;
    } else {
      escaping = false;
    }
  }
  return arg.length + extra;
}

/** The command line Windows builds for `argv`: each argument as windowsArgLength counts it, a space between them, and the terminating NUL. */
export function windowsCommandLineLength(argv: readonly string[]): number {
  return argv.reduce((n, a) => n + windowsArgLength(a), 0) + Math.max(0, argv.length - 1) + 1;
}

/**
 * chatPrompt cut so that the prompt, quoted (windowsArgLength), takes at most
 * `room` characters of a Windows command line. Tool results are mostly JSON
 * and file text full of quotes, which can take nearly twice their length on
 * that line, so the budget is scaled by how much longer this prompt is there
 * and shrunk again until it fits. The oldest turns still go first.
 */
export function chatPromptFitting(system: string | undefined, messages: ProviderMessage[], room: number): string {
  let budget = MAX_PROMPT_CHARS;
  let prompt = chatPrompt(system, messages, budget);
  for (let onLine = windowsArgLength(prompt); onLine > room && budget > MIN_PROMPT_CHARS; onLine = windowsArgLength(prompt)) {
    const scaled = Math.floor((prompt.length * room) / onLine);
    // At least 256 characters smaller each pass, so the loop always ends.
    budget = Math.max(MIN_PROMPT_CHARS, Math.min(scaled, Math.min(budget, prompt.length) - 256));
    prompt = chatPrompt(system, messages, budget);
  }
  return prompt;
}

/** The program part of the command line spawnCli starts for `bin`: a .cmd npm shim starts as node.exe plus its entry script (./winshim.ts). */
function launchPrefix(bin: string): string[] {
  const plan = planLaunch(bin);
  return plan.ok ? [plan.command, ...plan.prefix] : [bin];
}

/** A tiny async queue bridging the spawn callbacks to the async generator. */
class EventQueue<T> {
  private items: T[] = [];
  private waiters: (() => void)[] = [];
  private closed = false;
  push(v: T): void {
    this.items.push(v);
    this.waiters.splice(0).forEach((w) => w());
  }
  close(): void {
    this.closed = true;
    this.waiters.splice(0).forEach((w) => w());
  }
  async *drain(): AsyncIterable<T> {
    for (;;) {
      if (this.items.length > 0) {
        yield this.items.shift()!;
        continue;
      }
      if (this.closed) return;
      await new Promise<void>((r) => this.waiters.push(r));
    }
  }
}

/** `child` is `parent` or lies under it (after resolving links where the path exists). */
function within(child: string, parent: string): boolean {
  const real = (p: string): string => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return path.resolve(p);
    }
  };
  const rel = path.relative(real(parent), real(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * What a kiro CHAT profile denies for the data home and the user's own
 * credential stores. The data home is denied whole, as before, whenever a
 * read root is it or contains it. The desktop app's default workspace folder
 * lies INSIDE the data home, though, and a whole-folder deny would block that
 * workspace too (deny wins over allow). With the rules format (kiro-cli 3.x,
 * where a read outside the allow rules was checked live to be refused) and
 * every overlapping root strictly inside the data home, only the data home's
 * settings, secrets and instruction files are denied: nothing outside the
 * roots is readable in the first place.
 */
export function dataHomeDenied(dataHome: string | undefined, roots: readonly string[], format: "legacy" | "rules", userHome: string | undefined): string[] {
  if (!dataHome) return sensitivePaths(undefined, userHome);
  const whole = [dataHome, ...sensitivePaths(undefined, userHome)];
  if (format !== "rules") return whole;
  // Only the app's OWN workspace folder (a plain folder, not a link) may be
  // opened up. A root that is the data home, sits around it, or points at any
  // other folder inside it (saved chats, briefs, logs) keeps the whole-home deny.
  const workspace = path.join(dataHome, "workspace");
  let plain = false;
  try {
    const st = fs.lstatSync(workspace);
    plain = st.isDirectory() && !st.isSymbolicLink();
  } catch {
    plain = false;
  }
  const inside = roots.filter((r) => within(r, dataHome));
  if (!plain || inside.length === 0 || roots.some((r) => within(dataHome, r)) || !inside.every((r) => within(r, workspace))) return whole;
  // Everything else in the data home is denied by name: what is there now,
  // every store the app may create later, and the guarded list.
  const out = new Set<string>(sensitivePaths(dataHome, userHome));
  let names: string[];
  try {
    names = fs.readdirSync(dataHome);
  } catch {
    return whole;
  }
  for (const p of [...names.map((n) => path.join(dataHome, n)), ...Object.values(studioPaths(dataHome))]) {
    if (within(dataHome, p) || within(workspace, p) || within(p, workspace)) continue;
    out.add(p);
  }
  return [...out];
}

/** A model listing's result: its rows and when they were read, or why it gave none (said in the picker). */
type ListingOutcome = { rows: readonly CliModelRow[]; at: number } | { failed: string };
/** How long a listed model set is served before a background refresh. */
const MODEL_LIST_FRESH_MS = 10 * 60_000;
/** A list that could not be refreshed is dropped once it is this old (a sign-out, a changed plan). */
const MODEL_LIST_MAX_STALE_MS = 60 * 60_000;
/** A listing is a process start plus the CLI's own network call. */
const MODEL_LIST_TIMEOUT_MS = 20_000;
/** Listed models per (CLI, resolved program), for this process only. */
const modelCache = new Map<string, { at: number; rows: readonly CliModelRow[] }>();
const modelInflight = new Map<string, Promise<ListingOutcome>>();

/** One sentence on why a listing process gave nothing, with no path or account in it. */
function listingFailure(label: string, exit: CliExit): string {
  if (exit.timedOut) return `${label} took longer than ${MODEL_LIST_TIMEOUT_MS / 1000} s to list its models.`;
  if (exit.spawnError) return `${label} could not start to list its models.`;
  return `${label} could not list its models (exit code ${exit.exitCode ?? "none"}).`;
}
/** Tests: forget every remembered model list. */
export function resetCliModelCache(): void {
  modelCache.clear();
  modelInflight.clear();
}

export class CliProvider implements Provider {
  readonly name: string;

  constructor(
    private readonly adapter: CliAdapter,
    private readonly opts: CliProviderOptions,
  ) {
    this.name = `cli:${adapter.id}`;
  }

  async listModels(): Promise<Model[]> {
    return (await this.listModelsDetailed()).models;
  }

  /**
   * The composer picker's list (GET /api/models) and how it was read.
   * "default" means "pass no --model" and let the CLI pick; a named id is
   * passed through as --model. Antigravity (`agy models`) and Kiro
   * (`kiro-cli chat --list-models`) list their subscription models, Claude
   * Code offers its own aliases (staticModels), and the others stay a single
   * default, so opening the picker does not spawn them. A listing that gives
   * nothing says why: a missing program, a sign-out (the CLI's own login
   * probe) or the listing's own failure. A signed-out CLI therefore never
   * looks like one with a single model.
   */
  async listModelsDetailed(): Promise<ModelListResponse> {
    const label = this.adapter.label;
    const fallback: Model[] = [{ id: "default", label: `${label} (its own default model)`, provider: this.name, isDefault: true }];
    const toModel = (m: CliModelRow): Model => ({
      id: m.id,
      label: m.label,
      provider: this.name,
      ...(m.description ? { description: m.description } : {}),
      ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
      ...(m.creditMultiplier ? { creditMultiplier: m.creditMultiplier } : {}),
    });
    const env = this.opts.baseEnv ?? process.env;
    const bin = resolveBinary(this.opts.binary() ?? this.adapter.program, env);
    // Nothing below spawns a process unless the CLI can list its models: a
    // missing program or config folder is said before the first message fails.
    if (!bin) return { models: fallback, status: "fallback", detail: `${label} is not installed. ${this.adapter.installHint}` };
    const dir = this.opts.configDir?.();
    const overlay = configDirOverlay(this.adapter, dir);
    if ("error" in overlay) return { models: fallback, status: "fallback", detail: overlay.error };
    const probe = this.adapter.modelProbe;
    if (!probe) return { models: [...fallback, ...(this.adapter.staticModels ?? []).map(toModel)], status: "live", fetchedAt: Date.now() };
    const withDefault = (rows: readonly CliModelRow[]): Model[] => [...fallback, ...rows.map(toModel)];
    // The listing costs seconds (a process start plus the CLI's own network
    // call), so it is paid once per program: a known list is served at once
    // and refreshed in the background when it is older than ten minutes.
    // Keyed by the account too (this entry's own config folder and the home
    // it runs under), so one sign-in never serves another's list.
    const probeEnv: ProbeEnv = {
      baseEnv: env,
      ...(this.opts.envPassthrough ? { envPassthrough: this.opts.envPassthrough } : {}),
      ...(Object.keys(overlay.env).length > 0 ? { envOverlay: overlay.env } : {}),
    };
    const key = [this.adapter.id, bin, dir ?? "", env.USERPROFILE ?? "", env.HOME ?? ""].join("\0");
    const forgetIfOld = (): void => {
      const old = modelCache.get(key);
      if (old && Date.now() - old.at > MODEL_LIST_MAX_STALE_MS) modelCache.delete(key);
    };
    const refresh = (): Promise<ListingOutcome> => {
      const running = modelInflight.get(key);
      if (running) return running;
      const p = (async (): Promise<ListingOutcome> => {
        try {
          const v = await runProbe({ argv: [bin, ...probe.args], cwd: os.tmpdir(), timeoutMs: MODEL_LIST_TIMEOUT_MS, ...probeEnv });
          if (!v.exit.ok) {
            forgetIfOld();
            return { failed: listingFailure(label, v.exit) };
          }
          const rows = probe.parse(v.stdout).filter((m) => m.id !== "default").slice(0, 40);
          // Only a real list is remembered: a signed-out or failed listing is asked again next time.
          if (rows.length > 0) {
            const at = Date.now();
            modelCache.set(key, { at, rows });
            return { rows, at };
          }
          forgetIfOld();
          return { failed: `${label} listed no models.` };
        } catch {
          forgetIfOld();
          return { failed: `${label} could not list its models.` };
        } finally {
          modelInflight.delete(key);
        }
      })();
      modelInflight.set(key, p);
      return p;
    };
    const known = modelCache.get(key);
    if (known) {
      if (Date.now() - known.at > MODEL_LIST_FRESH_MS) void refresh();
      return { models: withDefault(known.rows), status: "cached", fetchedAt: known.at };
    }
    const out = await refresh();
    if ("rows" in out) return { models: withDefault(out.rows), status: "live", fetchedAt: out.at };
    // No list: a sign-out is the usual cause, and the one the user can fix.
    if (await this.signedOut(bin, probeEnv)) {
      return {
        models: fallback,
        status: "signed-out",
        detail: `${label} is not signed in. ${this.adapter.loginHint}`,
        command: signInCommand(this.adapter.id, this.adapter.program),
      };
    }
    return { models: fallback, status: "fallback", detail: out.failed };
  }

  /** After a listing gave nothing: does the CLI's own login probe say it is signed out? */
  private async signedOut(bin: string, probeEnv: ProbeEnv): Promise<boolean> {
    const auth = this.adapter.authProbe;
    if (!auth) return false;
    try {
      const a = await runProbe({ argv: [bin, ...auth.args], cwd: os.tmpdir(), timeoutMs: 15_000, ...probeEnv });
      // A probe that timed out or could not start says nothing about the login.
      if (a.exit.timedOut || a.exit.spawnError) return false;
      return auth.interpret({ exitCode: a.exit.exitCode, stdout: a.stdout, stderr: a.exit.stderr }) === "login-needed";
    } catch {
      return false;
    }
  }

  /**
   * Settings > Test connection for a CLI entry (2026-11-01): is THIS entry's
   * program installed and, for CLIs with a login probe, signed in — under this
   * entry's own config folder when it has one. Throws with the CLI's own
   * install / login hint; resolves with a one-line, path-and-account-free
   * detail. Not called on the chat path (listModels stays instant).
   */
  async probe(): Promise<string> {
    const env = this.opts.baseEnv ?? process.env;
    const spec = this.opts.binary();
    const dir = this.opts.configDir?.();
    const overlay = configDirOverlay(this.adapter, dir);
    if ("error" in overlay) throw new Error(overlay.error);
    const s = await detectCli(this.adapter, {
      ...(spec ? { binaryPath: spec } : {}),
      baseEnv: env,
      ...(this.opts.envPassthrough ? { envPassthrough: this.opts.envPassthrough } : {}),
      ...(Object.keys(overlay.env).length > 0 ? { envOverlay: overlay.env } : {}),
    });
    if (!s.installed) throw new Error(`${this.adapter.label} is not installed (looked for "${s.binary}"). ${this.adapter.installHint}`);
    const where = dir ? ` with its own config folder` : "";
    if (s.auth === "login-needed") throw new Error(`${this.adapter.label}${where} is not signed in. ${this.adapter.loginHint}${dir ? ` Set ${this.adapter.configDirEnv} to that folder first.` : ""}`);
    const signedIn = s.auth === "ok" ? " and signed in" : " (sign-in state cannot be checked for this CLI)";
    return `${this.adapter.label}${s.version ? ` ${s.version}` : ""} is installed${signedIn}${where}.`;
  }

  async *stream(req: StreamRequest): AsyncIterable<SseEvent> {
    const env = this.opts.baseEnv ?? process.env;
    const spec = this.opts.binary() ?? this.adapter.program;
    const bin = resolveBinary(spec, env);
    if (!bin) {
      yield { type: "error", message: `${this.adapter.label} is not installed (looked for "${spec}"). ${this.adapter.installHint}` };
      return;
    }
    // Windows: the prompt is one argument of a command line CreateProcess caps
    // at WINDOWS_COMMAND_LINE_MAX characters, so a follow-up after a reply with
    // long tool results would fail to start (ENAMETOOLONG). The program part is
    // measured as spawnCli will start it; the CLI's flags get the reserve.
    const prompt =
      process.platform === "win32"
        ? chatPromptFitting(req.system, req.messages, WINDOWS_COMMAND_LINE_MAX - WINDOWS_FLAGS_RESERVE - windowsCommandLineLength(launchPrefix(bin)))
        : chatPrompt(req.system, req.messages);
    const model = req.model && req.model !== "default" ? req.model : undefined;
    // W1-B: the user's own config (opt-in), read once for this turn.
    const own = this.opts.ownConfig?.() === true;
    // Item 8: the agent's allowed MCP servers = the servers of the MCP tools
    // runChat advertised for this agent; only those go to the CLI. With the
    // user's own config the CLI loads its OWN MCP servers instead (W1-B).
    const offered = new Set((req.tools ?? []).map((t) => /^mcp__(.+?)__/.exec(t.name)?.[1]).filter((s): s is string => Boolean(s)));
    const mcp = !own && this.adapter.supportsMcpConfig && offered.size > 0 ? (this.opts.mcpServers?.() ?? []).filter((s) => offered.has(s.id)) : [];
    // m1/M5: the LIVE secret list (read now, per turn) + this turn's MCP values.
    const mcpValues = mcpSecretValues(mcp);
    // F2 (A): the wrapper's pointer env values (filled below) stay out of the transcript.
    const passValues: string[] = [];
    const secrets = (): string[] => [...secretList(this.opts.secrets), ...mcpValues, ...passValues];
    let tmp: TempMcpConfig | undefined;
    // C1/M5: a path-scoped CLI (kiro) runs with a per-turn private HOME that
    // holds its agent profile: fs_read only under the workspace roots, the
    // data home and the user's credential stores denied. Removed after the turn.
    let privateHome: string | undefined;
    let agentName: string | undefined;
    let pass: LinkedPassthrough | undefined;
    // Windows: the link to kiro's sign-in store inside the private HOME (./kiro-home.ts).
    let store: KiroHomeLinks | undefined;
    // kiro-cli 3.x: the generated profile is in the rules format, so nothing is trusted by name.
    let rulesProfile = false;
    const overlay: Record<string, string> = {};
    const disposeAll = (): void => {
      tmp?.dispose();
      // F2 (A): unlink the wrapper links first (never their targets).
      pass?.dispose();
      store?.dispose();
      if (privateHome) {
        try {
          fs.rmSync(privateHome, { recursive: true, force: true });
        } catch {
          /* best effort: the boot sweep removes stale vs-kiro-* dirs */
        }
      }
    };
    try {
      if (mcp.length > 0) tmp = writeTempMcpConfig(claudeMcpConfig(mcp));
      if (own) {
        // W1-B (opt-in, a confinement trade-off — docs/CONFIG.md): the REAL
        // HOME, so the CLI loads the user's own agents / plugins / MCP /
        // extensions (~/.kiro, ~/.claude, ~/.gemini, ~/.codex); kiro runs as
        // the user's chosen agent (or its own default) with NO generated
        // profile. Only the wrapper's pointer env is added back (no links).
        const dataHome = this.opts.dataHome?.();
        const pointers = pointerEnvOnly({
          configured: this.opts.passthrough?.(),
          ...(this.adapter.wrapperPassthrough ? { defaults: this.adapter.wrapperPassthrough } : {}),
          realHome: env.HOME,
          baseEnv: env,
          ...(dataHome ? { dataHome } : {}),
        });
        Object.assign(overlay, pointers);
        passValues.push(...Object.values(pointers).filter((v) => v.length >= 4));
        if (this.adapter.agentProfile) agentName = this.opts.agentName?.();
      } else if (this.adapter.agentProfile) {
        // F3 (M1): the canonical path, so linkPassthrough's realpath(HOME) === HOME check holds (os.tmpdir() may be a symlink, e.g. macOS /var).
        privateHome = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "vs-kiro-")));
        fs.chmodSync(privateHome, 0o700);
        // F2 (N2): mark the dir as this live process's, for every instance's boot sweep.
        writeOwnerMarker(privateHome);
        const roots = (this.opts.readRoots?.() ?? [this.opts.cwd()]).map((r) => path.resolve(r));
        const dataHome = this.opts.dataHome?.();
        // F2 (A): a host wrapper around kiro-cli (tool-manager shim) gets its
        // HOME-relative install dirs / pointer env for this turn only; the
        // model is denied each link and its target (./passthrough.ts).
        const prepared = preparePassthrough({
          configured: this.opts.passthrough?.(),
          ...(this.adapter.wrapperPassthrough ? { defaults: this.adapter.wrapperPassthrough } : {}),
          realHome: env.HOME,
          baseEnv: env,
          privateHome,
          ...(dataHome ? { dataHome } : {}),
        });
        pass = prepared.linked;
        // Windows: kiro-cli needs its profile folders and its sign-in store
        // under the HOME it is given; the model is denied the link and its target.
        store = prepareKiroWindowsHome(privateHome, env);
        const format = await kiroProfileFormat(bin, { baseEnv: env, ...(this.opts.envPassthrough ? { envPassthrough: this.opts.envPassthrough } : {}) });
        rulesProfile = format === "rules";
        const profile = writeKiroAgent(
          privateHome,
          {
            mode: "chat",
            read: roots,
            denied: [...dataHomeDenied(dataHome, roots, format, env.HOME), ...pass.links, ...pass.targets, ...store.links, ...store.targets],
          },
          format,
        );
        agentName = profile.name;
        Object.assign(overlay, { HOME: privateHome, USERPROFILE: privateHome }, this.adapter.loginEnv?.(env) ?? {}, pass.env);
        passValues.push(...Object.values(pass.env).filter((v) => v.length >= 4));
      }
    } catch (err) {
      disposeAll();
      yield { type: "error", message: `could not prepare the ${this.adapter.label} run: ${(err as Error).message}` };
      return;
    }
    // Two accounts for one CLI: this entry's own config folder, applied LAST so
    // it wins over the pointer the private-HOME path derived from the real HOME.
    const dirOverlay = configDirOverlay(this.adapter, this.opts.configDir?.());
    if ("error" in dirOverlay) {
      disposeAll();
      yield { type: "error", message: dirOverlay.error };
      return;
    }
    Object.assign(overlay, dirOverlay.env);
    const argv = [bin, ...this.adapter.argv({ prompt, mode: "chat", ...(model ? { model } : {}), ...(tmp ? { mcpConfigPath: tmp.file } : {}), ...(agentName ? { agentName } : {}), ...(own ? { ownConfig: true } : {}), ...(rulesProfile ? { rulesProfile: true } : {}), ...(prompt.includes(attachmentsRoot()) ? { addDirs: [attachmentsRoot()] } : {}) })];
    const map = this.adapter.createMapper();
    const q = new EventQueue<SseEvent>();
    let errored = false;
    // M5: streamed text is redacted through a hold-back buffer so a secret
    // split across two chunks is still seen whole before it is emitted.
    const textRedactor = new StreamRedactor(secrets);
    const flushText = (): void => {
      const rest = textRedactor.flush();
      if (rest) q.push({ type: "text", delta: rest });
    };
    const toSse = (e: CliEvent): void => {
      switch (e.kind) {
        case "text": {
          const out = textRedactor.push(e.delta);
          if (out) q.push({ type: "text", delta: out });
          break;
        }
        case "tool_start":
          flushText();
          // M5: a CLI tool's arguments and result reach the transcript, and from
          // there observations and lessons: redact both with the live list.
          q.push({ type: "tool_call", id: e.id, name: e.name, args: redactValue(e.args, { secrets: secrets() }) as Record<string, unknown>, external: true });
          break;
        case "tool_end":
          q.push({ type: "tool_result", id: e.id, result: redactString(e.output, { secrets: secrets() }), isError: e.isError });
          break;
        case "usage":
          q.push({ type: "token_usage", in: e.in, out: e.out, ...(e.costUsd !== undefined ? { costUsd: e.costUsd } : {}) });
          break;
        case "error":
          flushText();
          if (!errored) q.push({ type: "error", message: redactString(e.message, { secrets: secrets() }) });
          errored = true;
          break;
        default:
          break;
      }
    };

    const run = spawnCli({
      argv,
      cwd: this.opts.cwd(),
      timeoutMs: this.opts.timeoutMs ?? DEFAULT_CHAT_TIMEOUT_MS,
      ...(req.signal ? { signal: req.signal } : {}),
      baseEnv: env,
      ...(this.opts.envPassthrough ? { envPassthrough: this.opts.envPassthrough } : {}),
      ...(Object.keys(overlay).length > 0 ? { envOverlay: overlay } : {}),
      secrets,
      // Non-JSON stdout (banners, warnings) is not part of the reply.
      onLine: (l) => {
        if (l.kind === "json") map(l.value).forEach(toSse);
      },
    }).then((exit) => {
      // The MCP temp file (item 8) and the private HOME (C1/M5) live exactly as long as the CLI run.
      disposeAll();
      flushText();
      // A user Stop is not an error: the orchestrator ends the turn itself.
      if (!exit.aborted && !errored) {
        if (exit.timedOut) toSse({ kind: "error", message: `${this.adapter.label} timed out after ${Math.round((this.opts.timeoutMs ?? DEFAULT_CHAT_TIMEOUT_MS) / 1000)} s` });
        else if (exit.spawnError) toSse({ kind: "error", message: `${exit.spawnError}. ${this.adapter.installHint}` });
        else if (exit.exitCode !== 0) {
          const tail = exit.stderr.trim().split("\n").slice(-3).join(" ").slice(0, 400);
          toSse({ kind: "error", message: `${this.adapter.label} exited with code ${exit.exitCode ?? exit.signal ?? "?"}${tail ? `: ${tail}` : ""}` });
        }
      }
      q.close();
    });

    yield* q.drain();
    await run;
  }
}
