/**
 * Daily desktop entry: a loopback-only Vault Studio with persistent local state
 * and a dedicated workspace. NOT a sandbox: the full runtime (tools, CLI, MCP)
 * remains reachable once the user opts in from Settings.
 *
 * Safe defaults: no ambient provider/CLI/MCP/agent/history import, no
 * model calls, kill switch ON until the user turns it off. The automations
 * scheduler runs, but every job is created disabled, so nothing fires until
 * the user enables one; the evolve scheduler stays off.
 *
 * Run as a child (`--child`) of scripts/start-desktop.mjs: readiness and a
 * single-use sign-in nonce go to the parent over IPC, never to stdout/logs.
 */
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import express, { type Request, type Response, type NextFunction } from "express";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigSchema, type Config } from "../shared/types.js";
import { INSTALL_LINK_PREFIX } from "./capture/install-links.js";
import { dropRetiredClis, studioPaths, writeConfigAtomic } from "./config.js";
import { folderGuard, newRootRefusal, type FolderGuard } from "./folders.js";
import { createApp, type AppContext } from "./index.js";

const LOOPBACK = "127.0.0.1";
const NONCE_TTL_MS = 120_000;

export interface DesktopOptions {
  /** Persistent app data (config, token, sessions, workspace/). */
  dataHome: string;
  /** 0 = OS-chosen free port. */
  port?: number;
  /** Only the loopback IPv4 address is accepted. Present to be rejected loudly. */
  bindHost?: string;
  /** Let spawned CLIs see the caller's PATH. Off here = empty PATH (the launcher turns it on unless --no-cli-path). */
  allowCliPath?: boolean;
  /**
   * The home the folder safety rules are judged against (the picker, which
   * folder may be a workspace root, the tools' deny list). Default: the OS
   * home. Tests point it at a fixture home. Nothing is imported from it.
   */
  guardHome?: string;
}

export interface DesktopHandle {
  host: string;
  port: number;
  dataHome: string;
  workspace: string;
  /** Single-use, 2-minute bootstrap nonce; open `/__desktop/open?n=<nonce>`. */
  nonce: string;
  stop(): Promise<void>;
}

const inside = (parent: string, child: string): boolean => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/** realpath of the deepest existing ancestor (resolves symlinks/junctions) plus the not-yet-created remainder. */
export function realResolve(p: string): string {
  let cur = path.resolve(p);
  const rest: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(cur), ...rest.reverse());
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw err;
      const parent = path.dirname(cur);
      if (parent === cur) throw err;
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

/**
 * Validate a caller-chosen data home. Must be absolute, never a drive root, the
 * user's home, or an ancestor of the Vault; must sit inside one of `allowedBases`.
 * Fail-closed on links: the check runs on the real (symlink/junction-resolved)
 * path against real bases, and the real path is what is returned.
 */
export function validateDataHome(dataHome: string, allowedBases: string[], forbidden: string[]): string {
  if (!dataHome || !path.isAbsolute(dataHome)) throw new Error("Desktop data home must be an absolute path.");
  const resolved = realResolve(dataHome);
  if (path.parse(resolved).root === resolved) throw new Error("Desktop data home cannot be a drive root.");
  for (const f of forbidden) {
    // equal to, or an ancestor of, a forbidden broad folder (home, Vault root)
    if (inside(resolved, realResolve(f))) throw new Error(`Desktop data home is too broad: ${resolved}`);
  }
  if (!allowedBases.some((b) => inside(realResolve(b), resolved))) {
    throw new Error(`Desktop data home must be inside an authorised folder: ${resolved}`);
  }
  return resolved;
}

/**
 * The environment handed to agent CLIs (chat, builds, probes). 2026-11-01 fix:
 * it used to be PATH + SystemRoot only, which broke every CLI in the desktop
 * app — a CLI cannot find its own cached sign-in without USERPROFILE / HOME,
 * and a tool-manager shim panics before the CLI starts ("LOCALAPPDATA is not
 * defined in the environment", exit 2: the Kiro and Claude Code errors seen in
 * chat). The scrubber (server/builds/env.ts, applied on every spawn) reduces
 * the full environment to its small allowlist and drops every secret-looking
 * or AWS-identity name, so the desktop only decides whether PATH is visible:
 * `--no-cli-path` blanks it, and a CLI is then found only through an explicit
 * program path. Windows env names are case-insensitive, so every spelling of
 * PATH is replaced by the one entry.
 */
export function desktopCliBaseEnv(env: NodeJS.ProcessEnv, allowCliPath: boolean): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  let pathValue = "";
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    if (/^path$/i.test(k)) {
      pathValue = v;
      continue;
    }
    out[k] = v;
  }
  out.PATH = allowCliPath ? pathValue : "";
  return out;
}

/** The capture sensor endpoints authenticate with their own secret, never the UI token. */
const SENSOR_ROUTES = [{ method: "POST", path: "/api/capture/events" }, { method: "GET", path: "/api/capture/policy" }] as const;

/**
 * The argv that opens `url` in the user's default browser, or null when the
 * URL is not a sensor install link on this server (`port`). Only such a URL
 * is ever handed to the OS: http, 127.0.0.1, this port, the install-link
 * prefix and a link code, nothing else (no query, no fragment). Windows uses
 * explorer.exe (it hands an http URL to the default browser); macOS `open`;
 * elsewhere `xdg-open`.
 */
export function defaultBrowserArgv(url: string, port: number, platform: NodeJS.Platform = process.platform): string[] | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" || u.hostname !== LOOPBACK || u.port !== String(port) || u.search !== "" || u.hash !== "") return null;
  if (!u.pathname.startsWith(INSTALL_LINK_PREFIX) || !/^[A-Za-z0-9_-]{32}$/.test(u.pathname.slice(INSTALL_LINK_PREFIX.length))) return null;
  if (platform === "win32") return [path.join(process.env["SystemRoot"] ?? "C:\\Windows", "explorer.exe"), u.href];
  if (platform === "darwin") return ["open", u.href];
  return ["xdg-open", u.href];
}

/** Open a sensor install link in the default browser (see defaultBrowserArgv). True when the program was started. */
function openInDefaultBrowser(url: string, port: number): boolean {
  const argv = defaultBrowserArgv(url, port);
  if (!argv) return false;
  const child = spawn(argv[0]!, argv.slice(1), { shell: false, detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", () => undefined);
  child.unref();
  return true;
}

/**
 * Exact loopback Host/Origin gate (DNS-rebinding and cross-site defence).
 *
 * Exceptions to the Origin rule, never to the Host rule:
 *  - capture ingest and the read-only policy: userscript managers call them
 *    from an extension Origin, not Studio's. Both require the sensor's own
 *    bearer secret and grant no CORS access;
 *  - GETs under the sensor install-link prefix: opened in the user's own
 *    browser and fetched by its userscript manager (an extension Origin).
 *    Each needs the link's code, and none sends a CORS header, so another
 *    site can make a request but never read the answer.
 * The Host rule still applies, so a rebound DNS name cannot reach them.
 */
export function desktopRequestAllowed(host: string | undefined, origin: string | undefined, port: number, method?: string, urlPath?: string): boolean {
  const expected = `${LOOPBACK}:${port}`;
  if (host !== expected) return false;
  if (origin === undefined || origin === `http://${expected}`) return true;
  if (method === "GET" && typeof urlPath === "string" && urlPath.startsWith(INSTALL_LINK_PREFIX)) return true;
  return SENSOR_ROUTES.some((route) => method === route.method && urlPath === route.path);
}

/**
 * Build the config: persisted user choices survive, boundary settings are forced every launch.
 *
 * Workspace roots: a root inside the dedicated workspace is kept (as before).
 * A root OUTSIDE it is kept only when `outside` (the folder rules, judged
 * against the real home) is given AND the root is a folder the user could add
 * in Settings > Workspace right now: it exists, is a folder, and neither its
 * written path nor its real path is the whole disk, the home, a folder
 * holding the home, a credential or hidden home folder, or the data home (or
 * inside it, or holding it). Everything else is dropped for this launch, so a
 * settings file edited by hand cannot widen the boundary past what the
 * Settings page itself would accept. Nothing is ever ADDED here.
 */
export function buildDesktopConfig(existing: unknown, workspace: string, port: number, outside?: FolderGuard): Config {
  // A settings file saved before an agent CLI was retired still names it:
  // drop those entries first, or the schema refuses the file and the app
  // cannot start (same clean-up loadConfig does).
  const base: Record<string, unknown> =
    existing && typeof existing === "object" ? dropRetiredClis({ ...(existing as Record<string, unknown>) }) : {
      providers: {}, killSwitch: true, cliTools: {}, insights: { sources: [] }, health: { probes: [] },
    };
  const roots = Array.isArray(base["workspaceRoots"]) ? (base["workspaceRoots"] as unknown[]) : [];
  const realWorkspace = realResolve(workspace);
  /** A root outside the workspace: only a folder the Settings page would accept today. */
  const userAdded = (r: string): boolean => {
    if (!outside) return false;
    try {
      const real = fs.realpathSync.native(path.resolve(r));
      if (!fs.statSync(real).isDirectory()) return false;
      return newRootRefusal(real, outside) === null && newRootRefusal(path.resolve(r), outside) === null;
    } catch {
      return false; // missing or unreadable: not kept this launch
    }
  };
  const kept = roots.filter((r): r is string => {
    if (typeof r !== "string" || !path.isAbsolute(r)) return false;
    if (!inside(workspace, r)) return userAdded(r);
    // A junction/symlink inside the workspace must not point outside it.
    try { return inside(realWorkspace, realResolve(r)); } catch { return false; }
  });
  const cfg = ConfigSchema.parse({
    ...base,
    bindHost: LOOPBACK, allowRemote: false, port,
    workspaceRoots: kept.length > 0 ? kept : [workspace],
  });
  return cfg;
}

export async function startDesktop(opts: DesktopOptions): Promise<DesktopHandle> {
  if (opts.bindHost !== undefined && opts.bindHost !== LOOPBACK) {
    throw new Error(`Desktop only binds ${LOOPBACK}; refused bind host "${opts.bindHost}".`);
  }
  if (opts.port !== undefined && (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535)) {
    throw new Error("Invalid port.");
  }
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const dataHome = resolveDesktopDataHome({ VAULT_DESKTOP_DATA_HOME: opts.dataHome }, projectRoot);
  const workspace = path.join(dataHome, "workspace");
  const emptyHome = path.join(dataHome, "no-ambient-import");
  for (const d of [dataHome, workspace, emptyHome]) fs.mkdirSync(d, { recursive: true });
  // Fail closed if a pre-existing workspace/ or no-ambient-import/ link leads outside the data home.
  for (const d of [workspace, emptyHome]) {
    if (!inside(dataHome, realResolve(d))) throw new Error(`Desktop data subfolder escapes the data home: ${d}`);
  }
  const paths = studioPaths(dataHome);

  // A second launch on the same data home would take a different port (the
  // remembered one is busy), overwrite last-port and leave the recorder's
  // sensors posting to an address nobody answers. Refuse instead.
  const live = await runningDesktop(dataHome);
  if (live) throw new Error(`Vault Studio is already running (port ${live.port}). Use the window that is already open, or close its launcher window first.`);

  let existing: unknown;
  try { existing = JSON.parse(fs.readFileSync(paths.configJson, "utf8")); } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`Cannot read ${paths.configJson}: ${(err as Error).message}`);
  }
  // The real home, for the folder safety rules only (see CreateAppOptions.guardHome).
  const guardHome = opts.guardHome ?? os.homedir();
  const config = buildDesktopConfig(existing, workspace, opts.port || 5480, folderGuard(dataHome, guardHome));
  if (existing === undefined) {
    const toWrite = structuredClone(config);
    writeConfigAtomic(paths.configJson, toWrite);
  }

  const origins = new Set<string>();
  const ctx: AppContext = createApp({
    config, paths, allowedOrigins: origins, webDistDir: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "dist"),
    bundledIntroDir: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "assets", "intro"),
    // userHome stays empty (nothing is imported from the real home); the
    // folder picker and the folder safety rules get the real home.
    kiroAgentsDir: null, mcpImportHome: null, historyHome: emptyHome, userHome: emptyHome, guardHome,
    cliBaseEnv: desktopCliBaseEnv(process.env, opts.allowCliPath === true),
    sandbox: () => ({ mode: "none" }),
    // The window is a private browser profile: the recorder offers install links instead,
    // and can open one in the default browser (port is read when a link is opened).
    desktopApp: true,
    openInBrowser: (url) => openInDefaultBrowser(url, port),
  });
  await ctx.pluginsReady;
  // The automations scheduler runs, so an ENABLED job (the Daily brief at
  // 07:30) fires while the app is open; every job is created disabled, and the
  // kill switch still pauses them. The keeper catches up today's Daily brief
  // when the app opens after its slot, and retries one held on a sign-in.
  // The evolve scheduler stays off. MCP servers the user enabled are reconnected.
  ctx.scheduler.start();
  ctx.briefKeeper.start();

  let port = 0;
  let nonce = crypto.randomBytes(24).toString("base64url");
  let nonceExpires = Date.now() + NONCE_TTL_MS;
  const outer = express();
  outer.disable("x-powered-by");
  outer.use((req: Request, res: Response, next: NextFunction) => {
    if (!desktopRequestAllowed(req.headers.host, req.headers.origin, port, req.method, req.path)) {
      res.status(403).json({ error: "Desktop accepts only its exact loopback host and origin." });
      return;
    }
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    next();
  });
  outer.get("/__desktop/open", (req: Request, res: Response, next: NextFunction) => {
    const given = typeof req.query["n"] === "string" ? req.query["n"] : "";
    const a = Buffer.from(given), b = Buffer.from(nonce);
    const ok = nonce !== "" && Date.now() < nonceExpires && a.length === b.length && crypto.timingSafeEqual(a, b);
    if (!ok) { res.status(403).type("text/plain").send("Launch link expired or already used. Restart the launcher."); return; }
    nonce = ""; // single use
    // Hand off to the existing /login route (sets the port-scoped cookie, redirects to /).
    req.url = `/login?token=${encodeURIComponent(ctx.token)}`;
    ctx.app(req, res, next);
  });
  outer.use(ctx.app);

  // Reuse the last port when the caller chose none, so a Studio window left open
  // across a restart keeps working (its sign-in cookie is per port). Busy: any free port.
  const lastPortFile = path.join(dataHome, "last-port");
  const listenOn = (p: number) => new Promise<import("node:http").Server>((resolve, reject) => {
    const s = outer.listen(p, LOOPBACK, () => resolve(s));
    s.once("error", reject);
  });
  let server: import("node:http").Server;
  const remembered = opts.port === undefined ? readLastPort(lastPortFile) : undefined;
  if (remembered) {
    try { server = await listenOn(remembered); } catch { server = await listenOn(0); }
  } else {
    server = await listenOn(opts.port ?? 0);
  }
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("No desktop listener");
  port = addr.port;
  if (opts.port === undefined) {
    try { fs.writeFileSync(lastPortFile, String(port)); } catch { /* best effort */ }
  }
  const lockFile = path.join(dataHome, DESKTOP_LOCK);
  try { fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, port })); } catch { /* best effort */ }
  const host = `${LOOPBACK}:${port}`;
  origins.add(`http://${host}`);
  config.port = port;
  void ctx.mcp.connectEnabled();

  let stopped: Promise<void> | undefined;
  const stop = (): Promise<void> => (stopped ??= (async () => {
    const closed = new Promise<void>((r) => server.close(() => r()));
    server.closeAllConnections();
    try {
      const mine = JSON.parse(fs.readFileSync(lockFile, "utf8")) as { pid?: unknown; port?: unknown };
      if (mine.pid === process.pid && mine.port === port) fs.rmSync(lockFile, { force: true });
    } catch { /* already gone */ }
    try {
      ctx.scheduler.stop(); ctx.briefKeeper.stop(); ctx.evolveScheduler.stop(); ctx.sessionLifecycle.stop();
      ctx.builds.runner.cancelActive("the desktop app is shutting down");
      await ctx.builds.runner.whenIdle(3000);
      const close = (ctx as unknown as { close?: () => Promise<void> }).close;
      if (typeof close === "function") await close.call(ctx);
      else await ctx.mcp.closeAll();
    } finally { await closed; }
  })());
  return { host, port, dataHome, workspace, get nonce() { return nonce; }, stop } as DesktopHandle;
}

const DESKTOP_LOCK = "desktop.lock";

/**
 * The launcher that already owns this data home, if any: its lock names another
 * process that is alive and whose port answers. A stale lock (crash, reboot,
 * reused pid with the port closed) is ignored.
 */
export async function runningDesktop(dataHome: string, selfPid: number = process.pid): Promise<{ pid: number; port: number } | undefined> {
  let lock: { pid?: unknown; port?: unknown };
  try { lock = JSON.parse(fs.readFileSync(path.join(dataHome, DESKTOP_LOCK), "utf8")) as typeof lock; } catch { return undefined; }
  const pid = Number(lock.pid), port = Number(lock.port);
  if (!Number.isInteger(pid) || pid <= 0 || pid === selfPid) return undefined;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return undefined;
  try { process.kill(pid, 0); } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EPERM") return undefined;
  }
  const answers = await new Promise<boolean>((resolve) => {
    const s = net.connect({ host: LOOPBACK, port });
    const done = (v: boolean): void => { s.destroy(); resolve(v); };
    s.setTimeout(1500, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
  return answers ? { pid, port } : undefined;
}

/** The port saved by the previous launch, or undefined (missing, unreadable or out of range). */
export function readLastPort(file: string): number | undefined {
  try {
    const n = Number(fs.readFileSync(file, "utf8").trim());
    return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : undefined;
  } catch {
    return undefined;
  }
}

/** True only for a real Obsidian vault: a `.obsidian` directory itself, not a file or a link. */
export function isObsidianVault(dir: string): boolean {
  try {
    return fs.lstatSync(path.join(dir, ".obsidian")).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The only folders under the app's own data home (~/.vault-studio) a desktop data home may use.
 * The rest of that folder holds the full app's token, settings and secrets.
 */
export function desktopHomeBases(): string[] {
  const studioHome = path.join(os.homedir(), ".vault-studio");
  return [path.join(studioHome, "tmp"), path.join(studioHome, "desktop")];
}

/** Default data home: project/.desktop-data unless the caller chose one explicitly. */
export function resolveDesktopDataHome(env: NodeJS.ProcessEnv, projectRoot: string): string {
  const vaultRoot = path.resolve(projectRoot, "..", "..");
  // The folder two levels up is an allowed base only when it really is the Vault, so a copy
  // unzipped elsewhere (e.g. /tmp/x/app) cannot widen its own data home. It stays forbidden either way.
  const vaultBases = isObsidianVault(vaultRoot) ? [vaultRoot] : [];
  const studioBases = desktopHomeBases();
  const chosen = env["VAULT_DESKTOP_DATA_HOME"]?.trim() || path.join(projectRoot, ".desktop-data");
  return validateDataHome(chosen, [projectRoot, ...vaultBases, ...studioBases], [os.homedir(), vaultRoot, path.dirname(projectRoot)]);
}

// ---- child entry (IPC) ----
type Msg = { type: "stop" };
async function childMain(): Promise<void> {
  if (!process.send) throw new Error("desktop --child requires an IPC channel");
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const args = process.argv.slice(3);
  const portArg = args.find((a) => a.startsWith("--port="));
  const handle = await startDesktop({
    dataHome: resolveDesktopDataHome(process.env, projectRoot),
    ...(portArg ? { port: Number(portArg.slice(7)) } : {}),
    // Installed CLIs are found by default; --no-cli-path restores the empty PATH.
    allowCliPath: !args.includes("--no-cli-path"),
  });
  let stopping = false;
  const shutdown = (): void => {
    if (stopping) return;
    stopping = true;
    void handle.stop().finally(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on("message", (m: Msg) => { if (m?.type === "stop") shutdown(); });
  process.once("disconnect", shutdown);
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  process.send({ type: "ready", port: handle.port, nonce: handle.nonce, dataHome: handle.dataHome, workspace: handle.workspace });
}

if (process.argv[2] === "--child" && process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  childMain().catch((err) => {
    process.stderr.write(`desktop failed: ${(err as Error).message}\n`);
    process.exit(1);
  });
}
