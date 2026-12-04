/**
 * server/services.ts — local companion apps (wave 6, #19), listed from the
 * user's <home>/services.json, with a port probe and an optional launcher.
 *
 *   GET  /api/services             every entry as a tile (online, launchable, …)
 *   GET  /api/services/:id/entry   S3: one entry as saved (argv redacted), for the editor
 *   POST /api/services             S3: add an entry (the Services editor)
 *   PUT  /api/services/:id         S3: replace an entry
 *   DELETE /api/services/:id       S3: remove an entry (409 while it runs from here)
 *   POST /api/services/:id/start   {confirm?}  launch its argv (detached)
 *   POST /api/services/:id/stop    stop a launch THIS server started
 *   GET  /api/services/:id/log     the redacted tail of that launch's output
 *
 * Security decisions:
 *  - services.json is guarded exactly like commands.json: it is in
 *    DATA_HOME_FILES (agent file tools may not write it, a build that changes
 *    it trips the tamper guard) and in the kiro engine's sensitive paths. S3:
 *    the server writes it ONLY from the Services editor's routes (a human's
 *    Save / Remove, audited fail-closed), atomically (a private temp file
 *    renamed into place) and through serverWrite, so the tamper guard can tell
 *    that write from a build's. An entry is checked BEFORE it is written with
 *    the same schema and the same argv + cwd checks Start runs (Start still
 *    re-runs them); a file that cannot be read or parsed is never overwritten
 *    (fix it by hand first), and entries the editor did not touch, invalid
 *    ones included, are kept as they were.
 *  - Bounded read: a regular file only (lstat: a symlink is not followed), at
 *    most 256 KB, at most 50 entries, each zod-checked with a STRICT schema.
 *  - The probe dials 127.0.0.1 ONLY: the schema has no host field (an entry
 *    that names one is invalid), each connect has an 800 ms timeout, and all
 *    entries are probed in parallel, so a listing takes about one timeout.
 *  - The Open link is built here as <scheme>://127.0.0.1:<port><path>, with a
 *    path that must start with a single "/" and use URL-safe characters, so
 *    no entry can make the browser open javascript:, data: or another host.
 *  - The launcher is ARGV ONLY (a `command` string makes the entry invalid,
 *    422), spawned with shell:false, and passes the same checks as a CLI
 *    panel argv (argv-gate.ts: the engine's denylist in every mode, YOLO
 *    included; the typo guard; the saved-command argv rule; the env
 *    assignment allowlist; git relocation and the sync guard's repo rules),
 *    then the
 *    Windows-only check (409), the cwd rule (inside a workspace root, outside
 *    the data home; 400) and an optional confirm (428). The human's Start
 *    click is the approval, audited fail-closed in one row (no row, no run).
 *  - The child gets the scrubbed env (no secrets, no VAULT_STUDIO_*), its own
 *    process group, and is tracked so the server's shutdown stops it. Review
 *    m1: the group stays tracked after the launcher exits, for as long as
 *    anything in it runs, and Stop reaches it then too. Its output is kept
 *    as a 64 KB tail in memory (never on disk) and redacted with the live
 *    secret list when it is read; review m4: a trimmed tail drops its first
 *    (possibly cut) line, and an unfinished last line is held back while the
 *    launch runs. Stop signals only a process group this server started and
 *    still holds.
 */
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import type { Response, Router } from "express";
import { ServiceEntrySchema, type Config, type ServiceEntry, type ServiceList, type ServiceView } from "../shared/types.js";
import type { ApprovalEngine } from "./approval/engine.js";
import type { AuditFn } from "./approval/audit.js";
import { agentCliEngine, argvRefusal, USER_RUN_GIT_ENV } from "./argv-gate.js";
import type { AgentBudget } from "./cli-run.js";
import { scrubEnv } from "./builds/env.js";
import { trackChild } from "./builds/children.js";
import { serverWrite } from "./builds/server-writes.js";
import { commandPlatformBlocked, resolveCommandCwd } from "./commands.js";
import { shellStringProblem } from "./commands-argv.js";
import { redactString, secretList, type SecretSource } from "./redact.js";

const MAX_FILE_BYTES = 256 * 1024;
const MAX_ENTRIES = 50;
const PROBE_TIMEOUT_MS = 800;
const LOG_TAIL_BYTES = 64 * 1024;
const STOP_GRACE_MS = 3000;
const DEFAULT_START_TIMEOUT_SEC = 20;

/**
 * True when something accepts a TCP connection on 127.0.0.1:`port` within
 * `timeoutMs`. The host is a constant: nothing in config or a request can
 * point this at another address.
 */
export function probeLoopbackPort(port: number, timeoutMs = PROBE_TIMEOUT_MS): Promise<boolean> {
  return new Promise((resolve) => {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      resolve(false);
      return;
    }
    const sock = net.connect({ host: "127.0.0.1", port });
    let done = false;
    const finish = (ok: boolean): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    sock.once("connect", () => finish(true));
    sock.once("error", () => finish(false));
  });
}

interface Launch {
  child: ChildProcess;
  pid: number;
  tail: Buffer;
  /** The launcher process itself is running. */
  running: boolean;
  /** Review m1: something in the launch's process group is still alive (the launcher, or what it left behind). */
  groupAlive: boolean;
  /** Review m4: the tail was trimmed, so its first line may be cut. */
  cut: boolean;
  exitCode?: number | null;
  untrack: () => void;
}

/** Review m1: whether any process in group `pgid` is alive (EPERM means alive, not ours to signal). */
export function processGroupAlive(pgid: number): boolean {
  if (process.platform === "win32" || pgid <= 1) return false;
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** A launch is active while its launcher or anything left in its process group runs. */
const active = (rec: Launch | undefined): boolean => rec !== undefined && (rec.running || rec.groupAlive);

/** How often a launch whose launcher exited is checked for a still-living process group. */
const GROUP_POLL_MS = 1000;

interface Entry {
  view: ServiceView;
  service?: ServiceEntry;
}

/** S3: a refusal from the Services editor routes, with its HTTP status. */
class EditorError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The id of a stored entry (valid or not), when it has a string one. */
const idOf = (item: unknown): string | undefined =>
  item && typeof item === "object" && typeof (item as Record<string, unknown>)["id"] === "string" ? ((item as Record<string, unknown>)["id"] as string) : undefined;

export interface CreateServicesDeps {
  file: string;
  config: Config;
  engine: ApprovalEngine;
  audit: AuditFn;
  dataHome: string;
  secrets: SecretSource;
  log?: (msg: string) => void;
  platform?: NodeJS.Platform;
  /** Rebase onto wave 5: the usage budget for a launcher that starts an agent CLI (see cli-run.ts AgentBudget). */
  agentBudget?: AgentBudget;
}

export function createServices(deps: CreateServicesDeps) {
  const log = deps.log ?? ((m: string) => console.warn(m));
  const platform = deps.platform ?? process.platform;
  const launches = new Map<string, Launch>();
  /** Ids whose Start is between its first check and its launch (one at a time per id). */
  const starting = new Set<string>();
  const redact = (s: string) => redactString(s, { secrets: secretList(deps.secrets) });

  /** Read services.json fresh (small and hand-edited). Never throws. */
  function load(): { entries: Entry[]; error?: string } {
    let raw: string;
    try {
      const st = fs.lstatSync(deps.file);
      if (!st.isFile()) return { entries: [], error: "services.json is not a regular file" };
      if (st.size > MAX_FILE_BYTES) return { entries: [], error: "services.json is larger than 256 KB" };
      raw = fs.readFileSync(deps.file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return { entries: [] };
      return { entries: [], error: `services.json could not be read: ${(err as Error).message}` };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      return { entries: [], error: `services.json is not valid JSON: ${(err as Error).message}` };
    }
    const list = Array.isArray(parsed) ? parsed : Array.isArray((parsed as { services?: unknown })?.services) ? (parsed as { services: unknown[] }).services : null;
    if (!list) return { entries: [], error: "services.json must be an array of services" };
    const seen = new Set<string>();
    const entries: Entry[] = [];
    for (const item of list.slice(0, MAX_ENTRIES)) {
      const rec = typeof item === "object" && item !== null ? (item as Record<string, unknown>) : {};
      const rawId = typeof rec["id"] === "string" ? rec["id"].slice(0, 64) : "";
      const rawPort = typeof rec["port"] === "number" ? rec["port"] : 0;
      const p = ServiceEntrySchema.safeParse(item);
      if (!p.success || seen.has(p.data.id)) {
        const problem = !p.success
          ? "host" in rec
            ? "a service has no host: it is always probed on 127.0.0.1 (remove \"host\")"
            : "command" in rec && !("argv" in rec)
              ? "a launcher must be an argv array (\"argv\": [\"program\", \"arg\"]), not a shell string"
              : p.error.issues.map((i) => `${i.path.join(".") || "entry"}: ${i.message}`).join("; ")
          : "duplicate id (the first entry wins)";
        entries.push({ view: { id: rawId, label: rawId || "(invalid entry)", description: "", port: rawPort, url: "", argv: [], online: false, launchable: false, confirm: false, platformBlocked: false, startTimeoutSec: DEFAULT_START_TIMEOUT_SEC, running: false, problem } });
        continue;
      }
      const s = p.data;
      seen.add(s.id);
      const launch = launches.get(s.id);
      entries.push({
        service: s,
        view: {
          id: s.id,
          label: s.label ?? s.id,
          description: s.description ?? "",
          port: s.port,
          url: `${s.scheme ?? "http"}://127.0.0.1:${s.port}${s.path ?? "/"}`,
          argv: (s.argv ?? []).map(redact),
          online: false,
          launchable: Boolean(s.argv),
          confirm: s.confirm === true,
          // Edition 3: a probe-only entry (no argv) is gated by `platforms` too,
          // so a Windows-laptop app reads "Windows only" here, not "Offline".
          platformBlocked: s.argv ? commandPlatformBlocked(s.argv, s.platforms, platform) : Boolean(s.platforms && s.platforms.length > 0 && !s.platforms.includes(platform)),
          ...(s.platforms && s.platforms.length > 0 ? { platforms: s.platforms } : {}),
          startTimeoutSec: s.startTimeoutSec ?? DEFAULT_START_TIMEOUT_SEC,
          running: active(launch),
          ...(launch && !launch.running ? { exitCode: launch.exitCode ?? null } : {}),
        },
      });
    }
    return { entries };
  }

  /** load() plus a parallel 127.0.0.1 probe of every valid entry. */
  async function list(): Promise<ServiceList> {
    const { entries, error } = load();
    await Promise.all(
      entries.map(async (e) => {
        if (!e.service) return;
        const answered = await probeLoopbackPort(e.service.port);
        // Polish fix 3: an entry that cannot run on this OS is never "online"
        // here, even when its port answers: whatever listens on it is some
        // other program, so the tile stays under "Not available here" (with
        // its badge, no Open/Log) and only says the port is taken.
        if (e.view.platformBlocked) {
          if (answered) e.view.portAnsweredElsewhere = true;
        } else {
          e.view.online = answered;
        }
      }),
    );
    return { services: entries.map((e) => e.view), hostPlatform: platform, ...(error ? { error } : {}) };
  }

  /** Spawn the launcher detached, its output kept as a bounded in-memory tail. */
  function launch(s: ServiceEntry, argv: readonly string[], cwd: string): Launch {
    const isWin = process.platform === "win32";
    const child = spawn(argv[0]!, argv.slice(1), {
      cwd,
      // Scrubbed (no secrets, no VAULT_STUDIO_*), plus git hooks/fsmonitor/ext:: off for any git it starts.
      env: { ...scrubEnv(process.env), ...USER_RUN_GIT_ENV },
      shell: false,
      // Own process group (posix), so Stop and the shutdown hook reach every descendant.
      detached: !isWin,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const rec: Launch = { child, pid: child.pid ?? -1, tail: Buffer.alloc(0), running: true, groupAlive: child.pid !== undefined, cut: false, untrack: trackChild(child.pid) };
    const push = (b: Buffer): void => {
      const next = Buffer.concat([rec.tail, b]);
      if (next.length > LOG_TAIL_BYTES) rec.cut = true;
      rec.tail = next.length > LOG_TAIL_BYTES ? next.subarray(next.length - LOG_TAIL_BYTES) : next;
    };
    /**
     * Review m1: the launcher may exit while what it started keeps running
     * in its process group (a dev server it forked). The group stays tracked
     * (so the shutdown hook still signals it) and Stop still reaches it
     * until no process in the group is left.
     */
    const watchGroup = (): void => {
      if (!processGroupAlive(rec.pid)) {
        rec.groupAlive = false;
        rec.untrack();
        return;
      }
      const t = setInterval(() => {
        if (processGroupAlive(rec.pid)) return;
        clearInterval(t);
        rec.groupAlive = false;
        rec.untrack();
        log(`[services] "${s.id}": nothing is left in its process group`);
      }, GROUP_POLL_MS);
      t.unref();
    };
    child.stdout?.on("data", push);
    child.stderr?.on("data", push);
    child.on("error", (err) => {
      push(Buffer.from(`[vault-studio] could not start ${argv[0]}: ${err.message}\n`));
      rec.running = false;
      rec.exitCode = null;
      rec.groupAlive = false;
      rec.untrack();
    });
    child.on("close", (code) => {
      rec.running = false;
      rec.exitCode = code;
      watchGroup();
      log(`[services] "${s.id}" exited ${code ?? "by a signal"}${rec.groupAlive ? " (its process group is still running)" : ""}`);
    });
    return rec;
  }

  /**
   * Review m4: the log as shown. When the tail was trimmed, its first line
   * may begin inside a secret, which the redactor cannot match on its own,
   * so everything up to the first newline (in the first 8 KB; else the first
   * 4 KB) is dropped. While the launch runs, an unfinished last line (up to
   * 4 KB) is held back for the same reason: its secret may still be arriving.
   */
  function shownLog(rec: Launch): string {
    let text = rec.tail.toString("utf8");
    if (rec.cut) {
      const nl = text.indexOf("\n");
      text = `[earlier output dropped]\n${nl !== -1 && nl < 8192 ? text.slice(nl + 1) : text.slice(4096)}`;
    }
    if (active(rec) && !text.endsWith("\n")) {
      const nl = text.lastIndexOf("\n");
      text = text.length - nl - 1 <= 4096 ? text.slice(0, nl + 1) : text.slice(0, text.length - 4096);
    }
    return redact(text);
  }

  function signalGroup(rec: Launch, sig: NodeJS.Signals): void {
    if (rec.pid <= 0) return;
    try {
      if (process.platform === "win32") rec.child.kill(sig);
      else process.kill(-rec.pid, sig);
    } catch {
      // Already gone.
    }
  }

  /** Every check after the entry is known, in order; answers on `res` (see the header). */
  async function startChecked(s: ServiceEntry, argv: readonly string[], cwdR: { cwd: string } | { error: string }, confirmed: boolean, res: Response): Promise<void> {
    // The denylist/argv rule must refuse in every case, so it is judged
    // against the real cwd when there is one, the first root otherwise.
    const judgeCwd = "cwd" in cwdR ? cwdR.cwd : (deps.config.workspaceRoots[0] ?? ".");
    const refusal = await argvRefusal(argv, { engine: deps.engine, cwd: judgeCwd, callId: `service:${s.id}`, roots: deps.config.workspaceRoots });
    if (refusal) {
      log(`[services] refused to start "${s.id}": ${refusal}`);
      res.status(403).json({ denied: true, reason: refusal, error: `refused: ${refusal}` });
      return;
    }
    if ("error" in cwdR) {
      res.status(400).json({ error: cwdR.error });
      return;
    }
    if (s.confirm && !confirmed) {
      res.status(428).json({ needsConfirm: true, error: `"${s.label ?? s.id}" asks for a confirm before it starts` });
      return;
    }
    if (active(launches.get(s.id))) {
      res.status(409).json({ error: `"${s.id}" is already running from here` });
      return;
    }
    if (await probeLoopbackPort(s.port)) {
      res.status(409).json({ error: `something is already listening on port ${s.port}` });
      return;
    }
    // Rebase onto wave 5: a launcher that starts an agent CLI makes model calls, so it passes the usage budget.
    const agent = agentCliEngine(argv, deps.config.cliTools);
    if (agent) {
      const g = deps.agentBudget?.gate(agent);
      if (g?.blocked) {
        log(`[services] refused to start "${s.id}" (${agent}): budget`);
        res.status(402).json({ error: "budget_blocked", message: g.message });
        return;
      }
    }
    // Fail-closed audit of the human approval: no audit line, no launch.
    try {
      deps.audit({ ts: Date.now(), tool: "service-start", args: { id: s.id, argv: argv.map(redact), cwd: cwdR.cwd }, mode: "human", reason: "human: Start clicked in Services" });
    } catch (err) {
      res.status(500).json({ error: `the audit log could not be written, so the service was not started (${(err as Error).message})` });
      return;
    }
    if (agent) deps.agentBudget?.charge(agent);
    launches.get(s.id)?.untrack();
    const rec = launch(s, argv, cwdR.cwd);
    launches.set(s.id, rec);
    log(`[services] started "${s.id}" (pid ${rec.pid}) on port ${s.port}`);
    res.json({ started: true, pid: rec.pid, startTimeoutSec: s.startTimeoutSec ?? DEFAULT_START_TIMEOUT_SEC });
  }

  /* ------------------------- S3: the Services editor ------------------------ */

  /** The file as stored, for a read-modify-write. One that cannot be read or parsed is an error: it is never overwritten. */
  function readRaw(): { list: unknown[]; doc?: Record<string, unknown> } | { error: string } {
    const fixFirst = "; fix it by hand before editing here";
    let raw: string;
    try {
      const st = fs.lstatSync(deps.file);
      if (!st.isFile()) return { error: `services.json is not a regular file${fixFirst}` };
      if (st.size > MAX_FILE_BYTES) return { error: `services.json is larger than 256 KB${fixFirst}` };
      raw = fs.readFileSync(deps.file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return { list: [] };
      return { error: `services.json could not be read (${(err as Error).message})${fixFirst}` };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      return { error: `services.json is not valid JSON (${(err as Error).message})${fixFirst}` };
    }
    if (Array.isArray(parsed)) return { list: parsed };
    const doc = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : undefined;
    if (doc && Array.isArray(doc["services"])) return { list: doc["services"] as unknown[], doc };
    return { error: `services.json must be an array of services${fixFirst}` };
  }

  /** Atomic write: a private temp file renamed into place, through serverWrite. Keeps the file's shape (array or {services}). */
  function writeRaw(list: unknown[], doc: Record<string, unknown> | undefined): void {
    const text = `${JSON.stringify(doc ? { ...doc, services: list } : list, null, 2)}\n`;
    if (Buffer.byteLength(text) > MAX_FILE_BYTES) throw new EditorError(413, "services.json would be larger than 256 KB");
    fs.mkdirSync(path.dirname(deps.file), { recursive: true });
    const tmp = `${deps.file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, text, { mode: 0o600, flag: "wx" });
    try {
      serverWrite(deps.file, () => fs.renameSync(tmp, deps.file), { fromFile: tmp });
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }

  /** What the editor is shown: the entry as saved, its argv redacted. */
  const shownEntry = (s: ServiceEntry): ServiceEntry => (s.argv ? { ...s, argv: s.argv.map(redact) } : s);

  /**
   * An entry from the editor, checked as Start checks it: the strict schema
   * (no host; the launcher is an argv array, never a shell string), the cwd
   * rule and every argv refusal layer. `prev` (an edit): an argv element sent
   * back exactly as it was shown (redacted) keeps its stored value.
   */
  async function checkEntry(body: unknown, id: string | undefined, prev?: unknown): Promise<ServiceEntry> {
    const rec = body && typeof body === "object" && !Array.isArray(body) ? { ...(body as Record<string, unknown>) } : undefined;
    if (!rec) throw new EditorError(400, "the body must be a service object");
    if (id !== undefined) {
      if (rec["id"] !== undefined && rec["id"] !== id) throw new EditorError(400, "the id cannot be changed (remove the service and add it again)");
      rec["id"] = id;
    }
    if ("host" in rec) throw new EditorError(400, 'a service has no host: it is always probed on 127.0.0.1 (remove "host")');
    if ("command" in rec) throw new EditorError(400, 'the launcher is "argv": an argv array (["npm", "run", "dev"]), never a shell command line');
    const shape = shellStringProblem(rec["argv"], "argv");
    if (shape) throw new EditorError(400, shape);
    const prevArgv = (prev as { argv?: unknown } | undefined)?.argv;
    if (Array.isArray(rec["argv"]) && Array.isArray(prevArgv)) {
      // An element shown redacted and sent back unchanged is the stored one: the same position first, else any stored element it is the redaction of.
      const stored = prevArgv.filter((x): x is string => typeof x === "string");
      const restore = (a: unknown, i: number): unknown => {
        if (typeof a !== "string") return a;
        const same = prevArgv[i];
        if (typeof same === "string" && same !== a && redact(same) === a) return same;
        return stored.find((x) => x !== a && redact(x) === a) ?? a;
      };
      rec["argv"] = (rec["argv"] as unknown[]).map(restore);
    }
    const p = ServiceEntrySchema.safeParse(rec);
    if (!p.success) throw new EditorError(400, p.error.issues.map((i) => `${i.path.join(".") || "entry"}: ${i.message}`).join("; "));
    const s = p.data;
    if (s.cwd !== undefined || s.argv) {
      const cwdR = resolveCommandCwd(s.cwd, deps.config, deps.dataHome);
      if ("error" in cwdR) throw new EditorError(400, cwdR.error);
      if (s.argv) {
        const refusal = await argvRefusal(s.argv, { engine: deps.engine, cwd: cwdR.cwd, callId: `service-save:${s.id}`, roots: deps.config.workspaceRoots });
        if (refusal) throw new EditorError(400, `refused: ${refusal}`);
      }
    }
    return s;
  }

  /** Fail-closed audit of the human's Save / Remove (no row, no write). */
  function auditEdit(action: "add" | "edit" | "remove", id: string, s?: ServiceEntry): void {
    try {
      deps.audit({ ts: Date.now(), tool: "service-edit", args: { action, id, ...(s?.argv ? { argv: s.argv.map(redact) } : {}), ...(s?.cwd ? { cwd: s.cwd } : {}) }, mode: "human", reason: `human: ${action} in the Services editor` });
    } catch (err) {
      throw new EditorError(500, `the audit log could not be written, so services.json was not changed (${(err as Error).message})`);
    }
  }

  /** Run an editor route: an EditorError is its status + message; anything else is a redacted 500. */
  async function edit(res: Response, fn: () => Promise<{ status: number; body: unknown }>): Promise<void> {
    try {
      const r = await fn();
      res.status(r.status).json(r.body);
    } catch (err) {
      if (err instanceof EditorError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      const message = redact((err as Error)?.message ?? String(err));
      log(`[services] the editor could not write services.json: ${message}`);
      res.status(500).json({ error: `services.json could not be written: ${message}` });
    }
  }

  function registerApiRoutes(api: Router): void {
    api.get("/services", async (_req, res) => {
      res.json(await list());
    });

    // S3: the Services editor. Each write re-reads the file AFTER the async
    // checks, so the read-modify-write itself never spans an await.
    api.get("/services/:id/entry", (req, res) =>
      edit(res, async () => {
        const id = String(req.params["id"] ?? "");
        const r = readRaw();
        if ("error" in r) throw new EditorError(409, r.error);
        const item = r.list.find((x) => idOf(x) === id);
        if (item === undefined) throw new EditorError(404, `no service "${id}"`);
        const p = ServiceEntrySchema.safeParse(item);
        if (!p.success) throw new EditorError(422, `"${id}" is not a valid entry; fix it by hand or remove it`);
        return { status: 200, body: { entry: shownEntry(p.data) } };
      }),
    );

    api.post("/services", (req, res) =>
      edit(res, async () => {
        const s = await checkEntry(req.body, undefined);
        const r = readRaw();
        if ("error" in r) throw new EditorError(409, r.error);
        if (r.list.some((x) => idOf(x) === s.id)) throw new EditorError(409, `a service "${s.id}" exists already; edit it instead`);
        if (r.list.length >= MAX_ENTRIES) throw new EditorError(409, `services.json holds ${MAX_ENTRIES} entries already`);
        auditEdit("add", s.id, s);
        writeRaw([...r.list, s], r.doc);
        log(`[services] added "${s.id}" from the editor`);
        return { status: 201, body: { service: shownEntry(s) } };
      }),
    );

    api.put("/services/:id", (req, res) =>
      edit(res, async () => {
        const id = String(req.params["id"] ?? "");
        const before = readRaw();
        if ("error" in before) throw new EditorError(409, before.error);
        const prev = before.list.find((x) => idOf(x) === id);
        if (prev === undefined) throw new EditorError(404, `no service "${id}"`);
        const s = await checkEntry(req.body, id, prev);
        const r = readRaw();
        if ("error" in r) throw new EditorError(409, r.error);
        const i = r.list.findIndex((x) => idOf(x) === id);
        if (i < 0) throw new EditorError(404, `no service "${id}"`);
        auditEdit("edit", id, s);
        const next = [...r.list];
        next[i] = s;
        writeRaw(next, r.doc);
        log(`[services] saved "${id}" from the editor`);
        return { status: 200, body: { service: shownEntry(s) } };
      }),
    );

    api.delete("/services/:id", (req, res) =>
      edit(res, async () => {
        const id = String(req.params["id"] ?? "");
        if (starting.has(id) || active(launches.get(id))) throw new EditorError(409, `"${id}" is running from here; stop it before removing it`);
        const r = readRaw();
        if ("error" in r) throw new EditorError(409, r.error);
        const next = r.list.filter((x) => idOf(x) !== id);
        if (next.length === r.list.length) throw new EditorError(404, `no service "${id}"`);
        auditEdit("remove", id);
        writeRaw(next, r.doc);
        launches.delete(id);
        log(`[services] removed "${id}" from the editor`);
        return { status: 200, body: { ok: true } };
      }),
    );

    api.post("/services/:id/start", async (req, res) => {
      const id = String(req.params["id"] ?? "");
      const { entries, error } = load();
      const entry = entries.find((e) => e.view.id === id);
      if (!entry) {
        res.status(404).json({ error: error ?? `no service "${id}"` });
        return;
      }
      const s = entry.service;
      if (!s) {
        res.status(422).json({ error: entry.view.problem ?? "invalid entry" });
        return;
      }
      if (!s.argv) {
        res.status(400).json({ error: `"${s.id}" has no launcher (add an "argv" to services.json)` });
        return;
      }
      if (entry.view.platformBlocked) {
        res.status(409).json({ platformBlocked: true, error: `"${s.id}" cannot start on this computer (${platform})` });
        return;
      }
      const cwdR = resolveCommandCwd(s.cwd, deps.config, deps.dataHome);
      if (starting.has(s.id)) {
        res.status(409).json({ error: `"${s.id}" is already starting` });
        return;
      }
      // Claimed across the async checks below, so two clicks cannot both launch.
      starting.add(s.id);
      try {
        await startChecked(s, s.argv, cwdR, req.body?.confirm === true, res);
      } finally {
        starting.delete(s.id);
      }
    });

    api.post("/services/:id/stop", (req, res) => {
      const id = String(req.params["id"] ?? "");
      const rec = launches.get(id);
      // Only a process group this server started and still holds; review m1:
      // also once its launcher has exited, while the group lives on.
      if (!rec || !active(rec)) {
        res.status(409).json({ error: `"${id}" was not started from here, so it is not stopped from here` });
        return;
      }
      signalGroup(rec, "SIGTERM");
      const kill = setTimeout(() => {
        if (rec.running || processGroupAlive(rec.pid)) signalGroup(rec, "SIGKILL");
      }, STOP_GRACE_MS);
      kill.unref();
      log(`[services] stopping "${id}" (pid ${rec.pid})`);
      res.json({ stopping: true });
    });

    api.get("/services/:id/log", (req, res) => {
      const id = String(req.params["id"] ?? "");
      const rec = launches.get(id);
      if (!rec) {
        res.json({ output: "", running: false });
        return;
      }
      res.json({ output: shownLog(rec), running: active(rec), ...(rec.running ? {} : { exitCode: rec.exitCode ?? null }) });
    });
  }

  return { load, list, registerApiRoutes };
}
