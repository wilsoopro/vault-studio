/**
 * server/desktop-apps.ts — Desktop apps (Windows only): open Claude desktop, the Antigravity IDE or
 * Google Chrome from Studio, in their own window, inside the Desktop apps view, or docked over it.
 *
 *   GET  /api/desktop-apps                      per app: installed, has a window open, latest dock session
 *                                               (?refresh=1 skips the 15 s detection cache)
 *   POST /api/desktop-apps/:id/open             start it, or bring its window back, in its own window
 *   POST /api/desktop-apps/:id/dock             {mode?: "embed" | "dock"} (default dock): hold it in the
 *                                               pane -> DockSessionView (a live session is reused)
 *   GET  /api/desktop-apps/:id/dock             that session as it is now
 *   POST /api/desktop-apps/:id/dock/geometry    {session, x, y, w, h, vw, vh, dpr, at?}: where the pane is
 *   POST /api/desktop-apps/:id/dock/visibility  {session, visible, at?}: the view was hidden or shown again
 *   POST /api/desktop-apps/:id/dock/embed       {session, embed, at?}: take an embedded app out of the
 *                                               Studio window before the page unloads, or put it back
 *                                               (`at`, when the page sent it: only the newest of each
 *                                               kind is acted on, see SentAtSchema)
 *   POST /api/desktop-apps/:id/dock/release     {session}: stop; the app goes back to its own place
 *
 * A web page cannot hold another program's window, so the helper (scripts/windows/desktop-apps.ps1)
 * works on the app's real window. It finds the Studio window by a random marker the page shows in its
 * title. One helper process runs per held app; the page streams the pane's place to it.
 *  - embed: the helper makes the app's window a child of the Studio window and places it on the pane.
 *    Windows then moves, clips and minimises it with Studio. A child window is destroyed with its
 *    parent, so the page asks for the app to be taken out before it unloads (dock/embed), and the
 *    helper falls back to docking when Windows refuses to embed.
 *  - dock: the helper keeps the app's separate window lined up over the pane and just above the
 *    Studio window: moves with it, minimises with it. Dragging, maximising or minimising the app ends
 *    docking (the app is the user's again).
 * Either way the app is put back where it was when the session ends.
 *
 * Security decisions:
 *  - A fixed program with fixed arguments. Nothing in a request names a program, a path or an
 *    argument: the app id must be one of DESKTOP_APP_IDS, the marker and session id are random hex
 *    made here, and the pane's place is numbers checked by a strict schema. The helper is the script
 *    in this repo, run by the absolute Windows PowerShell path (from SystemRoot, never PATH), with
 *    shell:false, a hidden window and the scrubbed environment (no secrets, no VAULT_STUDIO_*).
 *  - Open and Open inside are human clicks, audited fail-closed in the audit log (no audit line,
 *    nothing started), like a Services Start.
 *  - What the helper touches: the chosen app's main window (position, size, minimise, restore and,
 *    when embedding, its parent window and a clip region) and the Studio window's place in the
 *    stacking order. It reads no window content and sends no keystrokes or clicks. The apps run
 *    with their own sign-in; Studio never sees it.
 *  - A dock helper is not registered with trackChild: on shutdown, closeAll() closes its stdin so it
 *    puts the app back first, which killTrackedChildren would prevent. It also stops by itself when
 *    the Studio window closes.
 *  - Windows only: every other host gets 409 and spawns nothing.
 *  - This computer only: every route refuses (403) a request that did not come from this
 *    computer: a non-loopback connection (another device on the network), a paired phone's
 *    sign-in (res.locals.auth kind "device"), or a Host / Origin that is not a loopback name (a
 *    tunnel or proxy that publishes Studio). The list says fromThisComputer:false and runs no
 *    helper. A port-forwarding tunnel (ssh -L) looks exactly like this computer and cannot be
 *    told apart here; docking still needs a Studio window on this computer's screen.
 */
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import type { Request, Response, Router } from "express";
import {
  DESKTOP_APP_IDS,
  DESKTOP_APP_LABELS,
  DesktopAppIdSchema,
  DockEmbedSchema,
  DockGeometrySchema,
  DockSessionRefSchema,
  DockStartSchema,
  DockVisibilitySchema,
  DOCK_EDGES,
  dockIsActive,
  type DesktopAppId,
  type DesktopAppList,
  type DesktopAppView,
  type DockEdge,
  type DockEndReason,
  type DockGeometry,
  type DockMode,
  type DockSessionView,
} from "../shared/desktop-apps.js";
import type { AuditFn } from "./approval/audit.js";
import { scrubEnv } from "./builds/env.js";

/** The helper script, shipped in this repo. */
export const HELPER_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "windows", "desktop-apps.ps1");

const DETECT_TTL_MS = 15_000;
const DETECT_TIMEOUT_MS = 30_000;
/** Starting an app and waiting for its window to settle can take a while on a cold start. */
const OPEN_TIMEOUT_MS = 90_000;
const RELEASE_WAIT_MS = 4_000;
const STDOUT_CAP = 64 * 1024;
const STDERR_CAP = 8 * 1024;
const MESSAGE_MAX = 500;

const END_REASONS: ReadonlySet<string> = new Set<DockEndReason>(["released", "moved", "maximized", "minimized", "app-closed", "studio-closed", "shown-by-you", "server"]);

const LOOPBACK_V4_RE = /^127(\.\d{1,3}){3}$/;

/** A socket's remote address is this computer: 127.x.x.x, ::1, or IPv4-mapped 127.x.x.x. */
export function isLoopbackAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  const a = addr.toLowerCase();
  if (a === "::1") return true;
  return LOOPBACK_V4_RE.test(a.startsWith("::ffff:") ? a.slice("::ffff:".length) : a);
}

/** A host name for this computer: localhost, 127.x.x.x or ::1 (with or without brackets). */
export function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[(.*)\]$/, "$1");
  return h === "localhost" || h === "::1" || LOOPBACK_V4_RE.test(h);
}

/** A Host header ("127.0.0.1:5480", "localhost", "[::1]:5480") that names this computer. */
export function isLoopbackHostHeader(host: string | undefined): boolean {
  if (!host) return false;
  const h = host.trim();
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    return end > 0 && isLoopbackHostname(h.slice(1, end)) && /^(:\d{1,5})?$/.test(h.slice(end + 1));
  }
  const m = /^([^:]+)(:\d{1,5})?$/.exec(h);
  return m !== null && isLoopbackHostname(m[1]!);
}

/** An Origin header for a page served from this computer (http or https on a loopback name). */
export function isLoopbackOrigin(origin: string): boolean {
  try {
    const u = new URL(origin);
    return (u.protocol === "http:" || u.protocol === "https:") && isLoopbackHostname(u.hostname);
  } catch {
    return false;
  }
}

/**
 * Why a request did not come from this computer, or undefined when it did: it arrived over a
 * loopback connection, was signed in with this computer's own token (not a paired phone's), and
 * names a loopback Host (and Origin, when it sends one).
 */
export function notFromThisComputer(req: Pick<Request, "headers" | "socket">, auth: unknown): string | undefined {
  if (!isLoopbackAddress(req.socket.remoteAddress)) return "it came from another device on the network";
  if ((auth as { kind?: unknown } | undefined)?.kind === "device") return "it came from a paired phone";
  const host = req.headers.host;
  if (!isLoopbackHostHeader(typeof host === "string" ? host : undefined)) return "it was sent to an address that publishes Studio beyond this computer";
  const origin = req.headers.origin;
  if (typeof origin === "string" && origin.length > 0 && !isLoopbackOrigin(origin)) return "it came from a page that is not this computer's own Studio";
  return undefined;
}

/** One JSON line the helper wrote. */
export interface HelperEvent {
  event: string;
  [key: string]: unknown;
}

/** Windows PowerShell 5.1 by its absolute path, so a program called powershell on PATH is never run. */
export function powershellPath(env: NodeJS.ProcessEnv): string {
  return path.win32.join(env["SystemRoot"] ?? env["SYSTEMROOT"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

/** The full argv for one helper run; `args` are the script's own (-Action …). */
export function helperArgv(env: NodeJS.ProcessEnv, args: readonly string[]): string[] {
  return [powershellPath(env), "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", HELPER_SCRIPT, ...args];
}

/** The stdin line that tells the helper where the pane is (numbers rounded to 3 decimals). */
export function geometryLine(g: Omit<DockGeometry, "session">): string {
  const n = (v: number): string => String(Math.round(v * 1000) / 1000);
  return `geom ${n(g.x)} ${n(g.y)} ${n(g.w)} ${n(g.h)} ${n(g.vw)} ${n(g.vh)} ${n(g.dpr)}`;
}

/** A helper stdout line as an event; anything that is not a JSON object with an `event` is ignored. */
export function parseHelperLine(line: string): HelperEvent | undefined {
  const t = line.trim();
  if (!t.startsWith("{") || t.length > 16 * 1024) return undefined;
  try {
    const v: unknown = JSON.parse(t);
    if (v && typeof v === "object" && typeof (v as { event?: unknown }).event === "string") return v as HelperEvent;
  } catch {
    /* not JSON */
  }
  return undefined;
}

/** The view without cut-off edges: the app fits, or is no longer inside the Studio window. */
function fits(view: DockSessionView): DockSessionView {
  if (view.cutOff === undefined) return view;
  const next = { ...view };
  delete next.cutOff;
  return next;
}

/** The edges named in a cut-off event ("bottom", "right", "bottom right"); anything else is dropped. */
function cutOffEdges(value: unknown): DockEdge[] {
  if (typeof value !== "string") return [];
  const named = new Set(value.split(/\s+/));
  return DOCK_EDGES.filter((e) => named.has(e));
}

/** What one helper event does to a dock session. Final states (ended, error) never change. */
export function applyHelperEvent(view: DockSessionView, ev: HelperEvent): DockSessionView {
  if (!dockIsActive(view)) return view;
  switch (ev.event) {
    case "launching":
      return { ...view, state: "launching" };
    case "waiting-studio":
      return { ...view, state: "waiting-studio" };
    case "docked":
      return { ...view, state: "docked" };
    case "hidden":
      return { ...view, state: "hidden" };
    // The app's window became part of the Studio window, or was taken out of it again.
    case "embedded":
      return { ...view, embedded: true };
    case "detached":
      return fits({ ...view, embedded: false });
    // Windows refused to embed it: the helper carries on docking.
    case "embed-failed":
      return fits({ ...view, embedded: false, embedFailed: true });
    // An embedded app that will not get as small as the pane: which of its edges are cut off ("" once it fits).
    case "cut-off": {
      const edges = cutOffEdges(ev["edges"]);
      return edges.length > 0 ? { ...view, cutOff: edges } : fits(view);
    }
    case "ended": {
      const reason = typeof ev["reason"] === "string" && END_REASONS.has(ev["reason"]) ? (ev["reason"] as DockEndReason) : "server";
      return fits({ ...view, state: "ended", reason, embedded: false });
    }
    case "error":
      return fits({ ...view, state: "error", embedded: false, message: (typeof ev["message"] === "string" && ev["message"].trim() ? ev["message"].trim() : "The dock helper failed.").slice(0, MESSAGE_MAX) });
    default:
      return view;
  }
}

/** The session after its helper exited without saying how it ended. */
export function sessionAfterExit(view: DockSessionView, code: number | null, stderr: string): DockSessionView {
  if (!dockIsActive(view)) return view;
  if (code === 0) return fits({ ...view, state: "ended", reason: "server", embedded: false });
  const detail = stderr.replace(/\s+/g, " ").trim();
  return fits({ ...view, state: "error", embedded: false, message: `The dock helper stopped (exit ${code ?? "by a signal"})${detail ? `: ${detail}` : "."}`.slice(0, MESSAGE_MAX) });
}

interface Detected {
  installed: boolean;
  running: boolean;
  version?: string;
  title?: string;
}

interface Detection {
  at: number;
  apps: Partial<Record<DesktopAppId, Detected>>;
  error?: string;
}

interface Session {
  app: DesktopAppId;
  view: DockSessionView;
  child: ChildProcess;
  stderr: string;
  exited: Promise<void>;
  /** The send time (`at`) of the newest request of each kind acted on; 0 before the first. */
  latest: Record<"geometry" | "visibility" | "embed", number>;
}

/**
 * True when a request is the newest of its kind for the session, so it is acted on (and remembered);
 * false when a newer one already was. A request without a send time is always acted on.
 */
function newest(s: Session, kind: keyof Session["latest"], at: number | undefined): boolean {
  if (at === undefined) return true;
  if (at < s.latest[kind]) return false;
  s.latest[kind] = at;
  return true;
}

export interface CreateDesktopAppsDeps {
  /** Fail-closed audit appender for the human's Open / Open inside click. */
  audit: AuditFn;
  log?: (msg: string) => void;
  /** The host OS (default process.platform). */
  platform?: NodeJS.Platform;
  /** Start the helper with the script's own arguments. Tests inject a fake; the default runs Windows PowerShell. */
  spawnHelper?: (args: readonly string[]) => ChildProcess;
}

function defaultSpawn(args: readonly string[]): ChildProcess {
  const argv = helperArgv(process.env, args);
  if (!fs.existsSync(argv[0]!)) throw new Error(`Windows PowerShell was not found at ${argv[0]}`);
  if (!fs.existsSync(HELPER_SCRIPT)) throw new Error(`the desktop apps helper is missing (${HELPER_SCRIPT})`);
  return spawn(argv[0]!, argv.slice(1), {
    cwd: path.dirname(HELPER_SCRIPT),
    env: scrubEnv(process.env),
    shell: false,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
}

const hex = (bytes: number): string => crypto.randomBytes(bytes).toString("hex");

export function createDesktopApps(deps: CreateDesktopAppsDeps) {
  const log = deps.log ?? ((m: string) => console.warn(m));
  const platform = deps.platform ?? process.platform;
  const supported = platform === "win32";
  const spawnHelper = deps.spawnHelper ?? defaultSpawn;
  const sessions = new Map<DesktopAppId, Session>();
  let detection: Detection | undefined;
  let detecting: Promise<Detection> | undefined;

  /** Run the helper to completion and collect its events (bounded output, killed on timeout). */
  function runOnce(args: readonly string[], timeoutMs: number): Promise<{ events: HelperEvent[]; code: number | null; stderr: string }> {
    return new Promise((resolve) => {
      let child: ChildProcess;
      try {
        child = spawnHelper(args);
      } catch (err) {
        resolve({ events: [{ event: "error", message: (err as Error).message }], code: null, stderr: "" });
        return;
      }
      const events: HelperEvent[] = [];
      let outBytes = 0;
      let stderr = "";
      child.stdin?.on("error", () => undefined);
      child.stdin?.end();
      if (child.stdout) {
        readline.createInterface({ input: child.stdout }).on("line", (line) => {
          outBytes += line.length;
          if (outBytes > STDOUT_CAP) return;
          const ev = parseHelperLine(line);
          if (ev) events.push(ev);
        });
      }
      child.stderr?.on("data", (b: Buffer) => {
        if (stderr.length < STDERR_CAP) stderr += b.toString("utf8").slice(0, STDERR_CAP - stderr.length);
      });
      let settled = false;
      const finish = (code: number | null): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ events, code, stderr });
      };
      const timer = setTimeout(() => {
        events.push({ event: "error", message: `The desktop apps helper did not finish within ${Math.round(timeoutMs / 1000)} s.` });
        child.kill();
      }, timeoutMs);
      timer.unref();
      child.on("error", (err) => {
        events.push({ event: "error", message: `Windows PowerShell could not be started: ${err.message}` });
        finish(null);
      });
      child.on("close", (code) => finish(code));
    });
  }

  /** Which apps are installed and open (cached, one helper run at a time). */
  function detect(force: boolean): Promise<Detection> {
    if (!force && detection && Date.now() - detection.at < DETECT_TTL_MS) return Promise.resolve(detection);
    detecting ??= (async () => {
      const r = await runOnce(["-Action", "detect"], DETECT_TIMEOUT_MS);
      const found = r.events.find((e) => e.event === "detected");
      const out: Detection = { at: Date.now(), apps: {} };
      if (found && Array.isArray(found["apps"])) {
        for (const raw of found["apps"] as unknown[]) {
          const a = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
          const id = DesktopAppIdSchema.safeParse(a["id"]);
          if (!id.success) continue;
          out.apps[id.data] = {
            installed: a["installed"] === true,
            running: a["running"] === true,
            ...(typeof a["version"] === "string" && a["version"] ? { version: a["version"].slice(0, 40) } : {}),
            ...(typeof a["title"] === "string" && a["title"] ? { title: a["title"].slice(0, 80) } : {}),
          };
        }
      } else {
        const err = r.events.find((e) => e.event === "error");
        out.error = (typeof err?.["message"] === "string" ? err["message"] : `the desktop apps helper failed (exit ${r.code ?? "by a signal"}) ${r.stderr.trim()}`).slice(0, MESSAGE_MAX);
      }
      detection = out;
      return out;
    })().finally(() => {
      detecting = undefined;
    });
    return detecting;
  }

  function appView(id: DesktopAppId, d: Detected | undefined, withDock = true): DesktopAppView {
    const label = DESKTOP_APP_LABELS[id];
    const s = withDock ? sessions.get(id) : undefined;
    return {
      id,
      name: d?.title ?? label.name,
      maker: label.maker,
      download: label.download,
      installed: d?.installed ?? false,
      running: d?.running ?? false,
      ...(d?.version ? { version: d.version } : {}),
      ...(s ? { dock: s.view } : {}),
    };
  }

  function send(s: Session, line: string): void {
    const stdin = s.child.stdin;
    if (stdin && !stdin.destroyed && stdin.writable) stdin.write(line + "\n");
  }

  function setView(s: Session, next: DockSessionView): void {
    if (next.state !== s.view.state) log(`[desktop-apps] ${s.app}: ${next.state}${next.reason ? ` (${next.reason})` : ""}${next.message ? `: ${next.message}` : ""}`);
    if ((next.embedded ?? false) !== (s.view.embedded ?? false) && dockIsActive(next)) log(`[desktop-apps] ${s.app}: ${next.embedded ? "inside the Studio window" : "outside the Studio window"}`);
    if (next.embedFailed && !s.view.embedFailed) log(`[desktop-apps] ${s.app}: Windows refused to embed it, so it is docked instead`);
    s.view = next;
  }

  function startSession(id: DesktopAppId, mode: DockMode): Session {
    const view: DockSessionView = { session: hex(16), marker: hex(6), state: "starting", mode };
    const child = spawnHelper(["-Action", "dock", "-App", id, "-Marker", view.marker, "-Mode", mode]);
    let done!: () => void;
    const s: Session = { app: id, view, child, stderr: "", exited: new Promise<void>((r) => (done = r)), latest: { geometry: 0, visibility: 0, embed: 0 } };
    child.stdin?.on("error", () => undefined);
    if (child.stdout) readline.createInterface({ input: child.stdout }).on("line", (line) => {
      const ev = parseHelperLine(line);
      if (ev) setView(s, applyHelperEvent(s.view, ev));
    });
    child.stderr?.on("data", (b: Buffer) => {
      if (s.stderr.length < STDERR_CAP) s.stderr += b.toString("utf8").slice(0, STDERR_CAP - s.stderr.length);
    });
    child.on("error", (err) => {
      if (dockIsActive(s.view)) setView(s, { ...s.view, state: "error", message: `Windows PowerShell could not be started: ${err.message}`.slice(0, MESSAGE_MAX) });
      done();
    });
    child.on("close", (code) => {
      setView(s, sessionAfterExit(s.view, code, s.stderr));
      detection = undefined;
      done();
    });
    return s;
  }

  /** Ask a live session to put its app back, and wait (bounded) for its helper to finish. */
  async function releaseAndWait(s: Session): Promise<void> {
    send(s, "release");
    await Promise.race([s.exited, new Promise<void>((r) => setTimeout(r, RELEASE_WAIT_MS).unref())]);
  }

  /* -------------------------------------------------------------- routes */

  function refuseOffWindows(res: Response): boolean {
    if (supported) return false;
    res.status(409).json({ platformBlocked: true, error: `Desktop apps open from Studio only when Studio runs on Windows (this one runs on ${platform}).` });
    return true;
  }

  /** 403 for a request that did not come from this computer (logged; nothing is started or changed). */
  function refuseRemote(req: Request, res: Response): boolean {
    const why = notFromThisComputer(req, res.locals["auth"]);
    if (!why) return false;
    log(`[desktop-apps] refused ${req.method} ${req.path}: ${why}`);
    res.status(403).json({ notFromThisComputer: true, error: `Desktop apps work only from Studio on the computer that runs it. This request was refused because ${why}.` });
    return true;
  }

  function appFrom(req: Request, res: Response): DesktopAppId | undefined {
    const p = DesktopAppIdSchema.safeParse(req.params["id"]);
    if (!p.success) {
      res.status(404).json({ error: "unknown desktop app" });
      return undefined;
    }
    return p.data;
  }

  function audited(res: Response, tool: string, app: DesktopAppId, reason: string): boolean {
    try {
      deps.audit({ ts: Date.now(), tool, args: { app }, mode: "human", reason });
      return true;
    } catch (err) {
      res.status(500).json({ error: `the audit log could not be written, so nothing was started (${(err as Error).message})` });
      return false;
    }
  }

  /** The live session a request names, or a 400 / 404 / 409 already sent. */
  function sessionFor(req: Request, res: Response, app: DesktopAppId, parsed: { success: boolean; data?: { session: string }; error?: { issues: { message: string }[] } }): Session | undefined {
    if (!parsed.success || !parsed.data) {
      res.status(400).json({ error: parsed.error?.issues.map((i) => i.message).join("; ") || "invalid body" });
      return undefined;
    }
    const s = sessions.get(app);
    if (!s || s.view.session !== parsed.data.session) {
      res.status(404).json({ error: "no such dock session" });
      return undefined;
    }
    if (!dockIsActive(s.view)) {
      res.status(409).json({ error: "this dock session has ended", dock: s.view });
      return undefined;
    }
    return s;
  }

  function registerApiRoutes(api: Router): void {
    api.get("/desktop-apps", async (req, res) => {
      const local = notFromThisComputer(req, res.locals["auth"]) === undefined;
      const list: DesktopAppList = { supported, fromThisComputer: local, hostPlatform: platform, apps: [] };
      if (!supported || !local) {
        // Another device learns nothing about this computer's apps, and no helper runs for it.
        list.apps = DESKTOP_APP_IDS.map((id) => appView(id, undefined, false));
        res.json(list);
        return;
      }
      const d = await detect(req.query["refresh"] === "1");
      list.apps = DESKTOP_APP_IDS.map((id) => appView(id, d.apps[id]));
      if (d.error) list.error = d.error;
      res.json(list);
    });

    api.post("/desktop-apps/:id/open", async (req, res) => {
      if (refuseOffWindows(res) || refuseRemote(req, res)) return;
      const id = appFrom(req, res);
      if (!id) return;
      if (!audited(res, "desktop-app-open", id, "human: Open in its own window clicked in Desktop apps")) return;
      const live = sessions.get(id);
      if (live && dockIsActive(live.view)) await releaseAndWait(live);
      const r = await runOnce(["-Action", "open", "-App", id], OPEN_TIMEOUT_MS);
      detection = undefined;
      const last = r.events.filter((e) => e.event === "opened" || e.event === "error").pop();
      if (last?.event === "opened") {
        res.json({ opened: true, already: last["already"] === true });
        return;
      }
      const message = typeof last?.["message"] === "string" ? last["message"] : `the desktop apps helper failed (exit ${r.code ?? "by a signal"}) ${r.stderr.trim()}`;
      res.status(last ? 422 : 500).json({ error: message.slice(0, MESSAGE_MAX) });
    });

    api.post("/desktop-apps/:id/dock", (req, res) => {
      if (refuseOffWindows(res) || refuseRemote(req, res)) return;
      const id = appFrom(req, res);
      if (!id) return;
      const start = DockStartSchema.safeParse(req.body ?? {});
      if (!start.success) {
        res.status(400).json({ error: start.error.issues.map((i) => i.message).join("; ") || "invalid body" });
        return;
      }
      // A page that names no mode predates Open inside: it would not take an embedded app out before it
      // unloads (and Windows destroys a child window with its parent), so it gets docking.
      const mode: DockMode = start.data.mode ?? "dock";
      const live = sessions.get(id);
      if (live && dockIsActive(live.view)) {
        res.json(live.view);
        return;
      }
      const embed = mode === "embed";
      if (!audited(res, embed ? "desktop-app-embed" : "desktop-app-dock", id, embed ? "human: Open inside clicked in Desktop apps" : "human: Dock over this area clicked in Desktop apps")) return;
      let s: Session;
      try {
        s = startSession(id, mode);
      } catch (err) {
        res.status(500).json({ error: (err as Error).message.slice(0, MESSAGE_MAX) });
        return;
      }
      sessions.set(id, s);
      detection = undefined;
      res.status(201).json(s.view);
    });

    api.get("/desktop-apps/:id/dock", (req, res) => {
      if (refuseRemote(req, res)) return;
      const id = appFrom(req, res);
      if (!id) return;
      const s = sessions.get(id);
      if (!s) {
        res.status(404).json({ error: "no dock session" });
        return;
      }
      res.json(s.view);
    });

    api.post("/desktop-apps/:id/dock/geometry", (req, res) => {
      if (refuseRemote(req, res)) return;
      const id = appFrom(req, res);
      if (!id) return;
      const parsed = DockGeometrySchema.safeParse(req.body);
      const s = sessionFor(req, res, id, parsed);
      if (!s || !parsed.success) return;
      // An older place than one already sent is dropped (requests can overtake each other).
      if (newest(s, "geometry", parsed.data.at)) send(s, geometryLine(parsed.data));
      res.status(204).end();
    });

    api.post("/desktop-apps/:id/dock/visibility", (req, res) => {
      if (refuseRemote(req, res)) return;
      const id = appFrom(req, res);
      if (!id) return;
      const parsed = DockVisibilitySchema.safeParse(req.body);
      const s = sessionFor(req, res, id, parsed);
      if (!s || !parsed.success) return;
      // A late "hide" from a page that has since reloaded must not hide what the new page shows.
      if (newest(s, "visibility", parsed.data.at)) send(s, parsed.data.visible ? "show" : "hide");
      res.status(204).end();
    });

    api.post("/desktop-apps/:id/dock/embed", (req, res) => {
      if (refuseRemote(req, res)) return;
      const id = appFrom(req, res);
      if (!id) return;
      const parsed = DockEmbedSchema.safeParse(req.body);
      const s = sessionFor(req, res, id, parsed);
      if (!s || !parsed.success) return;
      // Only an embed session has a window inside Studio's; for a dock session this is a no-op. A late
      // "embed off" from a page that has since reloaded must not take out what the new page put back.
      if (s.view.mode === "embed" && newest(s, "embed", parsed.data.at)) send(s, parsed.data.embed ? "embed on" : "embed off");
      res.status(204).end();
    });

    api.post("/desktop-apps/:id/dock/release", (req, res) => {
      if (refuseRemote(req, res)) return;
      const id = appFrom(req, res);
      if (!id) return;
      const parsed = DockSessionRefSchema.safeParse(req.body);
      const s = sessionFor(req, res, id, parsed);
      if (!s) return;
      send(s, "release");
      res.status(202).json(s.view);
    });
  }

  /** Shutdown: every docked app goes back to its own place (closing stdin also means release). */
  function closeAll(): void {
    for (const s of sessions.values()) {
      if (!dockIsActive(s.view)) continue;
      send(s, "release");
      s.child.stdin?.end();
    }
  }

  return { registerApiRoutes, closeAll, detect };
}
