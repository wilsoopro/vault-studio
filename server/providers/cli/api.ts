/**
 * server/providers/cli/api.ts — wire the agent CLIs into the app (phase 3,
 * item 4): Settings > Providers status + settings routes, the chat Provider
 * factory for `type: "cli"`, and one CI build engine per CLI.
 *
 *   GET  /cli        every CLI: installed / version / login state / the CLI's
 *                    own login hint / engine toggle (live probes); W1-B: also
 *                    the chat toggle, own-config opt-in, kiro agent + names
 *   POST /cli/:id    { binaryPath?: string|null, engineEnabled?: boolean,
 *                      chatEnabled?: boolean, useOwnConfig?: boolean,
 *                      agentName?: string|null (kiro only) }
 *   POST /cli/:id/accounts/sign-in { label, binaryPath? }   two accounts for one
 *                    CLI (2026-11-01): makes ~/.<cli>-<label> and opens the CLI's
 *                    own sign-in there (501 + the line to run where no window can open)
 *   POST /cli/:id/accounts         { label, binaryPath? }   checks that folder's
 *                    sign-in and adds provider `<cli>-<label>` with its configDir
 *
 * The POST accepts exactly those fields. Anything else — in particular a
 * token, key, password or login — is refused: the app never offers, collects,
 * stores or relays a login for Claude / Antigravity / Codex / Kiro; it only runs
 * the user's already-logged-in binary. A binary override must be an absolute
 * path or a bare program name (no arguments, no shells, no sudo). The wrapper
 * passthrough (fix round F2) is config.json-only and shown read-only in GET
 * (POST /api/config drops it from a request too, and applies the same
 * binaryPath check — F3, m2).
 *
 * W1-B: turning `chatEnabled` on adds `providers.<id> = { type: "cli", cli:
 * <id>, managed: "cli-toggle" }` (in memory and in config.json, one write),
 * so GET /api/providers and /api/models see it at once, without a restart.
 * Turning it off removes that entry only when the toggle created it (a
 * provider the user added by hand is left alone), and is refused while it is
 * the default provider.
 */
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { resolveBinary } from "./spawn.js";
import type { Request, Response, Router } from "express";
import fs from "node:fs";
import { CLI_IDS, CliIdSchema, type CliId, type CliStatus, type Config, type ProviderConfig } from "../../../shared/types.js";
import { CLI_ACCOUNT_LABEL_RE, CLI_AGENT_NAME_RE, CLI_TOGGLE_MANAGED, cliAccountProviderName } from "../../../shared/cli-engines.js";
import type { BuildEngine } from "../../builds/engines/types.js";
import type { SecretSource } from "../../redact.js";
import { CLI_ADAPTERS } from "./adapters.js";
import { detectCli } from "./detect.js";
import { createCliEngine } from "./engine.js";
import { CliProvider } from "./provider.js";
import type { CliAdapter } from "./types.js";
import type { ResolvedMcpServer } from "./mcp.js";
import { resolvePassthrough } from "./passthrough.js";
import { listKiroAgentNames } from "./kiro-agent.js";

export interface CreateCliDeps {
  /** The live in-memory config (cliTools is read on every call and updated in place). */
  config: Config;
  /**
   * Persist a new cliTools map (index.ts writes config.json without any API
   * key). W1-B: `providers` is passed too when the chat toggle changed the
   * provider list, so both land in ONE config write.
   */
  persist: (cliTools: Config["cliTools"], providers?: Config["providers"]) => void;
  /** Working directory for chat runs (default: the first workspace root). */
  chatCwd?: () => string;
  baseEnv?: NodeJS.ProcessEnv;
  envPassthrough?: readonly string[];
  /** Literal secrets for redaction; a function is read live on every run (fix round F1, m1). */
  secrets?: SecretSource;
  /** Fix round F1 (M5): VAULT_STUDIO_HOME, denied to a path-scoped chat CLI (kiro). */
  dataHome?: string;
  /**
   * Item 8: the user's MCP servers, resolved, for CLIs that accept an MCP
   * config file (claude). `chat` = every enabled server (the provider narrows
   * it to the agent's allow list per turn); `builds` = only those the user
   * offered to CI builds.
   */
  mcp?: { chat: () => ResolvedMcpServer[]; builds: () => ResolvedMcpServer[] };
  /**
   * W1-B: the user's kiro agents directory, listed (names only) for the
   * "Use my own agents & plugins" dropdown. Default ~/.kiro/agents; null = none.
   */
  kiroAgentsDir?: string | null;
  /**
   * Two accounts for one CLI (2026-11-01): where a second account's config
   * folder `~/.<cli>-<label>` is created. Default os.homedir(); tests pass a temp dir.
   */
  accountsHome?: string;
  /** Tests: stand-in for openSignInWindow (no real window). Same contract: undefined = opened. */
  openSignInWindow?: (binary: string, args: readonly string[], env: Record<string, string>) => string | undefined;
}

/** The only fields POST /cli/:id accepts (W1-B added the chat / own-config ones). */
const POST_FIELDS = new Set(["binaryPath", "engineEnabled", "chatEnabled", "useOwnConfig", "agentName"]);

/** Programs that may never be configured as a CLI binary. */
const FORBIDDEN_PROGRAMS = new Set([
  "sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh", "ash", "cmd", "powershell", "pwsh",
  "sudo", "doas", "su", "runas", "pkexec", "env", "xargs",
]);

/** Why a binaryPath is refused, or undefined when it is acceptable. */
export function binaryPathProblem(p: string): string | undefined {
  if (!p || p.length > 1024) return "binaryPath must be 1-1024 characters";
  if (/[\0\r\n]/.test(p)) return "binaryPath contains a control character";
  const bare = !p.includes("/") && !p.includes("\\");
  if (!bare && !path.isAbsolute(p)) return "binaryPath must be an absolute path or a bare program name";
  if (bare && /\s/.test(p)) return "binaryPath is one program, not a command line";
  const prog = path.basename(p.replace(/\\/g, "/")).toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, "");
  if (FORBIDDEN_PROGRAMS.has(prog)) return `"${prog}" cannot be used as an agent CLI binary`;
  return undefined;
}

/**
 * Two accounts for one CLI (2026-11-01): why a provider entry's `configDir`
 * is refused, or undefined when it is acceptable. An absolute folder path,
 * never inside Studio's data home (that would hand the CLI the login token's
 * folder), and only for a CLI that has a config-folder variable at all.
 * Existence is checked at run time (the user may sign in after saving).
 */
export function configDirProblem(p: string, adapter: Pick<CliAdapter, "label" | "configDirEnv">, dataHome: string | undefined): string | undefined {
  if (!p || p.length > 1024) return "configDir must be 1-1024 characters";
  if (/[\0\r\n]/.test(p)) return "configDir contains a control character";
  if (!path.isAbsolute(p)) return "configDir must be an absolute folder path";
  if (!adapter.configDirEnv) return `${adapter.label} has no config-folder setting; configDir applies to Claude Code and Codex`;
  if (dataHome) {
    const rel = path.relative(path.resolve(dataHome), path.resolve(p));
    if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) return "configDir may not be inside Vault Studio's data home";
  }
  return undefined;
}

/**
 * Each CLI's OWN sign-in command (argv after the binary). The Sign in button
 * opens it in a new, visible terminal window on this computer: the user signs
 * in inside the official CLI, and Studio never sees the password or token.
 */
export const CLI_LOGIN_ARGS: Record<CliId, readonly string[]> = {
  claude: ["auth", "login"],
  // agy signs in on its first interactive launch (no separate login subcommand is documented).
  antigravity: [],
  codex: ["login"],
  kiro: ["login"],
};

/** cmd.exe metacharacters: a resolved path containing one is refused rather than quoted. */
const CMD_UNSAFE = /[&|<>^%"!\r\n\0]/;

/** The argv that opens a new terminal window running `binary args` (Windows only). */
export function loginTerminalArgv(binary: string, args: readonly string[], platform: NodeJS.Platform = process.platform): string[] | undefined {
  if (platform !== "win32" || CMD_UNSAFE.test(binary)) return undefined;
  const title = "Vault Studio sign-in";
  const run = [`"${binary}"`, ...args].join(" ");
  return ["/d", "/c", "start", `"${title}"`, "cmd.exe", "/k", `echo Sign in below. Close this window when done, then press Check again in Studio. && ${run}`];
}

export function isLoopback(addr: string | undefined): boolean {
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

/**
 * Open `binary args` in a new visible terminal window on this computer and
 * return at once. Output is never captured. Undefined = opened; otherwise the
 * reason it could not be.
 */
export function openSignInWindow(binary: string, args: readonly string[], env: Record<string, string> = {}): string | undefined {
  const argv = loginTerminalArgv(binary, args);
  if (!argv) return "Opening a sign-in window is only supported on Windows.";
  // Two accounts for one CLI: the CLI's config-folder variable travels in the
  // ENVIRONMENT of the new window (inherited through `start`), never on the
  // command line, so the folder path is not interpreted by cmd.exe.
  const child = spawn(process.env["ComSpec"] ?? "cmd.exe", argv, {
    cwd: os.homedir(),
    env: { ...process.env, ...env },
    detached: true,
    stdio: "ignore",
    windowsVerbatimArguments: true,
  });
  child.on("error", () => {});
  child.unref();
  return undefined;
}

/**
 * Two accounts for one CLI (2026-11-01), self-serve. Shared by the two
 * account routes: validates the label and optional program, and names the
 * folder `~/.<cli>-<label>` and the provider `<cli>-<label>`.
 */
export function accountRequest(
  id: CliId,
  body: Record<string, unknown>,
  home: string,
  dataHome: string | undefined,
): { ok: true; label: string; folder: string; name: string; binaryPath?: string } | { ok: false; status: number; error: string } {
  const adapter = CLI_ADAPTERS[id];
  if (!adapter.configDirEnv) return { ok: false, status: 400, error: `${adapter.label} has no config-folder setting, so it cannot hold a second account from here.` };
  const label = typeof body.label === "string" ? body.label.trim().toLowerCase() : "";
  if (!CLI_ACCOUNT_LABEL_RE.test(label)) return { ok: false, status: 400, error: "label must be 1-32 of a-z, 0-9 or -, starting with a letter or digit (e.g. personal)" };
  let binaryPath: string | undefined;
  if (body.binaryPath !== undefined && body.binaryPath !== null && body.binaryPath !== "") {
    if (typeof body.binaryPath !== "string") return { ok: false, status: 400, error: "binaryPath must be a string" };
    const problem = binaryPathProblem(body.binaryPath.trim());
    if (problem) return { ok: false, status: 400, error: problem };
    binaryPath = body.binaryPath.trim();
  }
  const folder = path.join(home, `.${id}-${label}`);
  const problem = configDirProblem(folder, adapter, dataHome);
  if (problem) return { ok: false, status: 400, error: problem };
  return { ok: true, label, folder, name: cliAccountProviderName(id, label), ...(binaryPath ? { binaryPath } : {}) };
}

/** The copy-paste line for a host where Studio cannot open a window (not Windows). */
export function accountSignInCommand(id: CliId, binary: string, folder: string): string {
  const adapter = CLI_ADAPTERS[id];
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return `${adapter.configDirEnv}=${q(folder)} ${q(binary)}${CLI_LOGIN_ARGS[id].length ? ` ${CLI_LOGIN_ARGS[id].join(" ")}` : ""}`;
}

export function createCli(deps: CreateCliDeps) {
  const { config } = deps;
  const settings = (id: CliId) => config.cliTools[id];
  const binaryFor = (id: CliId): string | undefined => settings(id)?.binaryPath;
  const enabled = (id: CliId): boolean => settings(id)?.engineEnabled === true;
  // W1-B: the opt-in own config (absent = off) and kiro's chosen agent.
  const ownConfig = (id: CliId): boolean => settings(id)?.useOwnConfig === true;
  const agentNameFor = (id: CliId): string | undefined => (id === "kiro" ? settings(id)?.agentName : undefined);
  const kiroAgentsDir = deps.kiroAgentsDir === undefined ? path.join(os.homedir(), ".kiro", "agents") : deps.kiroAgentsDir;
  const accountsHome = deps.accountsHome ?? os.homedir();
  /** W1-B: the provider that serves this CLI in chat (the toggle's entry first, else any `cli` entry for it). */
  const chatProviderFor = (id: CliId): string | undefined => {
    const own = Object.hasOwn(config.providers, id) ? config.providers[id] : undefined;
    if (own?.type === "cli" && own.cli === id) return id;
    return Object.entries(config.providers).find(([, p]) => p.type === "cli" && p.cli === id)?.[0];
  };
  const chatCwd = deps.chatCwd ?? (() => path.resolve(config.workspaceRoots[0] ?? os.homedir()));
  const common = {
    ...(deps.baseEnv ? { baseEnv: deps.baseEnv } : {}),
    ...(deps.envPassthrough ? { envPassthrough: deps.envPassthrough } : {}),
    ...(deps.secrets ? { secrets: deps.secrets } : {}),
  };

  async function status(id: CliId): Promise<CliStatus> {
    const bp = binaryFor(id);
    const s = await detectCli(CLI_ADAPTERS[id], {
      ...(bp ? { binaryPath: bp } : {}),
      ...(deps.baseEnv ? { baseEnv: deps.baseEnv } : {}),
      ...(deps.envPassthrough ? { envPassthrough: deps.envPassthrough } : {}),
    });
    // F2 (A): the effective wrapper passthrough on this host, read-only, names only.
    const env = deps.baseEnv ?? process.env;
    const adapter = CLI_ADAPTERS[id];
    const plan = resolvePassthrough({
      configured: settings(id)?.passthrough,
      ...(adapter.wrapperPassthrough ? { defaults: adapter.wrapperPassthrough } : {}),
      realHome: env.HOME,
      baseEnv: env,
      ...(deps.dataHome ? { dataHome: deps.dataHome } : {}),
    });
    const chatProvider = chatProviderFor(id);
    // A CLI's model listing costs seconds on its first ask. This check already
    // ran the CLI, so for a signed-in one that serves chat the listing starts
    // now in the background: the chat picker and the provider health check
    // then find the list ready instead of waiting on it.
    const chatPc = chatProvider ? config.providers[chatProvider] : undefined;
    if (s.installed && s.auth === "ok" && adapter.modelProbe && chatPc) {
      try {
        void provider(chatPc).listModels().catch(() => undefined);
      } catch {
        /* a half-written provider entry: nothing to warm */
      }
    }
    const agentName = agentNameFor(id);
    return {
      ...s,
      engineEnabled: enabled(id),
      chatEnabled: settings(id)?.chatEnabled === true,
      useOwnConfig: ownConfig(id),
      ...(agentName ? { agentName } : {}),
      ...(chatProvider ? { chatProvider } : {}),
      ...(id === "kiro" ? { agents: listKiroAgentNames(kiroAgentsDir) } : {}),
      passthrough: { source: plan.source, home: plan.home, env: plan.env, skipped: plan.skipped },
    };
  }

  /** The chat Provider for a `type: "cli"` provider config. */
  function provider(pc: ProviderConfig): CliProvider {
    if (pc.type !== "cli" || !pc.cli) throw new Error('a provider of type "cli" needs a "cli" field (claude, antigravity, codex or kiro)');
    const id = pc.cli;
    return new CliProvider(CLI_ADAPTERS[id], {
      // Two accounts for one CLI: the entry's own program / config folder win
      // over the shared cliTools settings. Read per turn from the live entry.
      binary: () => pc.binaryPath ?? binaryFor(id),
      configDir: () => pc.configDir,
      cwd: chatCwd,
      // M5: a path-scoped CLI may read the workspace roots only, never the data home.
      readRoots: () => (config.workspaceRoots.length > 0 ? config.workspaceRoots.map((r) => path.resolve(r)) : [chatCwd()]),
      ...(deps.dataHome ? { dataHome: () => deps.dataHome } : {}),
      passthrough: () => settings(id)?.passthrough,
      // W1-B: read per turn, so the Settings toggle applies to the next message.
      ownConfig: () => ownConfig(id),
      agentName: () => agentNameFor(id),
      ...common,
      ...(deps.mcp ? { mcpServers: deps.mcp.chat } : {}),
    });
  }

  /** One build engine per CLI; each reads its toggle + override live. */
  function engines(): BuildEngine[] {
    return CLI_IDS.map((id) =>
      createCliEngine(CLI_ADAPTERS[id], {
        binary: () => binaryFor(id),
        enabled: () => enabled(id),
        passthrough: () => settings(id)?.passthrough,
        ownConfig: () => ownConfig(id),
        ...common,
        ...(deps.mcp ? { mcpServers: deps.mcp.builds } : {}),
      }),
    );
  }

  function registerApiRoutes(api: Router): void {
    api.get("/cli", async (_req: Request, res: Response) => {
      try {
        res.json({ clis: await Promise.all(CLI_IDS.map((id) => status(id))) });
      } catch (err) {
        res.status(500).json({ error: (err as Error).message });
      }
    });

    // Open the CLI's own sign-in in a visible terminal window on this computer.
    // Nothing is read from the body, and the child's output is never captured.
    api.post("/cli/:id/login", (req: Request, res: Response) => {
      const parsedId = CliIdSchema.safeParse(req.params.id);
      if (!parsedId.success) {
        res.status(404).json({ error: `unknown CLI "${String(req.params.id)}"` });
        return;
      }
      if (!isLoopback(req.socket.remoteAddress)) {
        res.status(403).json({ error: "Sign in opens a window on the computer running Studio, so it only works from that computer." });
        return;
      }
      const id = parsedId.data;
      const env = deps.baseEnv ?? process.env;
      const binary = resolveBinary(binaryFor(id) ?? CLI_ADAPTERS[id].program, env);
      if (!binary) {
        res.status(409).json({ error: `${CLI_ADAPTERS[id].label} is not installed. ${CLI_ADAPTERS[id].installHint}` });
        return;
      }
      try {
        const problem = openSignInWindow(binary, CLI_LOGIN_ARGS[id]);
        if (problem) {
          res.status(501).json({ error: `${problem} ${CLI_ADAPTERS[id].loginHint}` });
          return;
        }
        res.json({ ok: true });
      } catch (err) {
        res.status(500).json({ error: (err as Error).message });
      }
    });

    // Two accounts for one CLI (2026-11-01), self-serve, step 1: make the
    // account's own config folder and open the CLI's sign-in in a visible
    // window with the CLI's config variable pointing at it. Studio sees no
    // credential. Not Windows: 501 with the exact line to run instead.
    api.post("/cli/:id/accounts/sign-in", (req: Request, res: Response) => {
      const parsedId = CliIdSchema.safeParse(req.params.id);
      if (!parsedId.success) {
        res.status(404).json({ error: `unknown CLI "${String(req.params.id)}"` });
        return;
      }
      if (!isLoopback(req.socket.remoteAddress)) {
        res.status(403).json({ error: "Sign in opens a window on the computer running Studio, so it only works from that computer." });
        return;
      }
      const id = parsedId.data;
      const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
      const a = accountRequest(id, body, accountsHome, deps.dataHome);
      if (!a.ok) {
        res.status(a.status).json({ error: a.error });
        return;
      }
      const env = deps.baseEnv ?? process.env;
      const binary = resolveBinary(a.binaryPath ?? binaryFor(id) ?? CLI_ADAPTERS[id].program, env);
      if (!binary) {
        res.status(409).json({ error: `${CLI_ADAPTERS[id].label} is not installed. ${CLI_ADAPTERS[id].installHint}` });
        return;
      }
      try {
        const st = fs.statSync(a.folder, { throwIfNoEntry: false });
        if (st && !st.isDirectory()) {
          res.status(409).json({ error: `${a.folder} exists and is not a folder` });
          return;
        }
        if (!st) fs.mkdirSync(a.folder, { mode: 0o700 });
      } catch (err) {
        res.status(500).json({ error: `could not create the account folder: ${(err as Error).message}` });
        return;
      }
      const configDirEnv = CLI_ADAPTERS[id].configDirEnv!;
      const problem = (deps.openSignInWindow ?? openSignInWindow)(binary, CLI_LOGIN_ARGS[id], { [configDirEnv]: a.folder });
      if (problem) {
        res.status(501).json({
          error: `${problem} Run this in your own terminal, sign in, then press Check and add:`,
          command: accountSignInCommand(id, binary, a.folder),
          configDir: a.folder,
          name: a.name,
        });
        return;
      }
      res.json({ ok: true, configDir: a.folder, name: a.name });
    });

    // Step 2: check that folder's sign-in and add the provider entry
    // `<cli>-<label>` with its configDir (and program, when given). 409 until
    // the CLI reports a sign-in there; "unknown" (no probe) is accepted.
    api.post("/cli/:id/accounts", async (req: Request, res: Response) => {
      const parsedId = CliIdSchema.safeParse(req.params.id);
      if (!parsedId.success) {
        res.status(404).json({ error: `unknown CLI "${String(req.params.id)}"` });
        return;
      }
      const id = parsedId.data;
      const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
      const a = accountRequest(id, body, accountsHome, deps.dataHome);
      if (!a.ok) {
        res.status(a.status).json({ error: a.error });
        return;
      }
      if (Object.hasOwn(config.providers, a.name)) {
        res.status(409).json({ error: `a provider named "${a.name}" already exists; remove it under Providers or pick another label` });
        return;
      }
      const st = fs.statSync(a.folder, { throwIfNoEntry: false });
      if (!st?.isDirectory()) {
        res.status(409).json({ error: `no account folder yet: press Open sign-in window first (it makes ${a.folder} and signs you in there)` });
        return;
      }
      const adapter = CLI_ADAPTERS[id];
      const bp = a.binaryPath ?? binaryFor(id);
      const s = await detectCli(adapter, {
        ...(bp ? { binaryPath: bp } : {}),
        ...(deps.baseEnv ? { baseEnv: deps.baseEnv } : {}),
        ...(deps.envPassthrough ? { envPassthrough: deps.envPassthrough } : {}),
        envOverlay: { [adapter.configDirEnv!]: a.folder },
      });
      if (!s.installed) {
        res.status(409).json({ error: `${adapter.label} is not installed (looked for "${s.binary}"). ${adapter.installHint}` });
        return;
      }
      if (s.auth === "login-needed") {
        res.status(409).json({ error: `${adapter.label} is not signed in for "${a.label}" yet. Finish the sign-in in the window that opened (or open it again), then press Check and add.` });
        return;
      }
      try {
        const entry: ProviderConfig = { type: "cli", cli: id, configDir: a.folder, ...(a.binaryPath ? { binaryPath: a.binaryPath } : {}) };
        const providers = { ...config.providers, [a.name]: entry };
        deps.persist(config.cliTools, providers);
        config.providers = providers;
        res.json({ ok: true, name: a.name, configDir: a.folder, auth: s.auth, ...(s.version ? { version: s.version } : {}) });
      } catch (err) {
        res.status(500).json({ error: (err as Error).message });
      }
    });

    api.post("/cli/:id", async (req: Request, res: Response) => {
      const parsedId = CliIdSchema.safeParse(req.params.id);
      if (!parsedId.success) {
        res.status(404).json({ error: `unknown CLI "${String(req.params.id)}"` });
        return;
      }
      const id = parsedId.data;
      const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
      const extra = Object.keys(body).filter((k) => !POST_FIELDS.has(k));
      if (extra.length > 0) {
        res.status(400).json({
          error: `unsupported field(s): ${extra.join(", ")}. Vault Studio never accepts or stores a login, token or key for an agent CLI; sign in with the CLI's own command.`,
        });
        return;
      }
      const next = { ...(settings(id) ?? { engineEnabled: false }) };
      for (const k of ["engineEnabled", "chatEnabled", "useOwnConfig"] as const) {
        if (!(k in body)) continue;
        if (typeof body[k] !== "boolean") {
          res.status(400).json({ error: `${k} must be a boolean` });
          return;
        }
        next[k] = body[k];
      }
      if ("agentName" in body) {
        const an = body.agentName;
        if (id !== "kiro") {
          res.status(400).json({ error: "agentName applies to the Kiro CLI only" });
          return;
        }
        if (an === null || an === "") {
          delete next.agentName;
        } else if (typeof an !== "string" || !CLI_AGENT_NAME_RE.test(an)) {
          res.status(400).json({ error: "agentName must be 1-64 of a-z, 0-9, _ or -" });
          return;
        } else {
          next.agentName = an;
        }
      }
      if ("binaryPath" in body) {
        const bp = body.binaryPath;
        if (bp === null || bp === "") {
          delete next.binaryPath;
        } else if (typeof bp !== "string") {
          res.status(400).json({ error: "binaryPath must be a string or null" });
          return;
        } else {
          const problem = binaryPathProblem(bp.trim());
          if (problem) {
            res.status(400).json({ error: problem });
            return;
          }
          next.binaryPath = bp.trim();
        }
      }
      // W1-B: the "Use for chat" toggle owns ONE provider entry, named after the CLI.
      let providers: Config["providers"] | undefined;
      if ("chatEnabled" in body) {
        const current = Object.hasOwn(config.providers, id) ? config.providers[id] : undefined;
        if (next.chatEnabled === true) {
          if (!current) {
            providers = { ...config.providers, [id]: { type: "cli", cli: id, managed: CLI_TOGGLE_MANAGED } };
          } else if (current.type !== "cli" || current.cli !== id) {
            res.status(409).json({ error: `a provider named "${id}" already exists and is not the ${CLI_ADAPTERS[id].label}; rename it under Providers first` });
            return;
          }
          // A matching entry the user added by hand already serves chat: left as it is.
        } else if (current?.managed === CLI_TOGGLE_MANAGED) {
          if (config.defaultProvider === id) {
            res.status(409).json({ error: `"${id}" is the default provider; choose another default under Providers before turning chat off` });
            return;
          }
          providers = { ...config.providers };
          delete providers[id];
        }
      }
      try {
        const cliTools = { ...config.cliTools, [id]: next };
        deps.persist(cliTools, providers);
        config.cliTools = cliTools;
        if (providers) config.providers = providers;
        res.json({ cli: await status(id) });
      } catch (err) {
        res.status(500).json({ error: (err as Error).message });
      }
    });
  }

  return { adapters: CLI_ADAPTERS, status, provider, engines, registerApiRoutes };
}
