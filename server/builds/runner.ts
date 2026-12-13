/**
 * server/builds/runner.ts — drives a build through its lifecycle.
 *
 *   queue()  -> queued                 (pending-review cap enforced: BuildCapError)
 *   start()  -> preflight              (failure: PreflightError, build stays queued,
 *                                       no worktree — a dead credential never burns a run)
 *            -> planning               worktree on `vs-build/<id>` cut from the base
 *            -> building               the engine edits files (contained)
 *            -> verifying              runner commits, then runs the verify argv
 *            -> reviewing              engine.review() with read-only files, or the
 *                                       verify result alone when there is no reviewer
 *            -> ready | failed | cancelled
 *   accept() -> accepted               merge into the base ONLY if the base checkout is
 *                                       on the base branch and clean (else AcceptRefusedError,
 *                                       build stays ready, branch untouched). Never pushes.
 *   reject() -> rejected               worktree removed, branch kept as the build's log
 *
 * Boot: reapOrphans() fails running builds whose owning process is gone;
 * expireStaleReady() fail-closed-rejects ready builds nobody reviewed.
 *
 * One build runs at a time per server (a second start() is a 409), which keeps
 * verify runs from fighting over CPU and makes the cap easy to reason about.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ZodError } from "zod/v3";
import {
  BuildProjectSchema,
  BUILD_RUNNING_STATES,
  type Build,
  type BuildEvent,
  type BuildProject,
  type BuildProjectInput,
  type BuildReview,
  type EnginePreflight,
  type VerifyResult,
} from "../../shared/types.js";
import { redactString, secretList, type SecretSource } from "../redact.js";
import { BuildStore, type BuildPatch } from "./store.js";
import { checkArgvDenied, runArgv } from "./verify.js";
import { shellStringProblem } from "../commands-argv.js";
import { detectVerifyCommand, ProjectPatchSchema, projectSlug, RegisterProjectSchema, uniqueProjectId } from "./projects.js";
import {
  addWorktree,
  assertGitfile,
  branchExists,
  checkEngineGit,
  checkoutState,
  checkStagedChanges,
  commitStaged,
  createContainedFs,
  detectDefaultBranch,
  diffRange,
  gitGuardSnapshot,
  isGitToplevel,
  isWithin,
  mergeIntoBase,
  branchTip,
  normaliseAllowedPrefix,
  readGitfile,
  removeWorktree,
  stageAll,
  worktreeGitDirs,
} from "./worktree.js";
import { changedTargets, disposeTamperSnapshot, GUARD_SNAPSHOT_DIR, quarantineLearningChanges, snapshotTamper, tamperFingerprint, tamperMessage, tamperTargets, type TamperSnapshot } from "./guard.js";
import { createScratch, describeSandbox, detectSandbox, type SandboxInfo, type Scratch } from "./sandbox.js";
import { killOrphanGroup, pidAlive, procStartTime } from "./children.js";
import type { BuildEngine, EngineContext } from "./engines/types.js";
import { BudgetBlockedError, type GateResult } from "../usage/budget.js";

/* ------------------------------ errors ------------------------------ */

export class BadRequestError extends Error {
  readonly status = 400;
}
export class NotFoundError extends Error {
  readonly status = 404;
}
export class BuildConflictError extends Error {
  readonly status = 409;
}
/** The pending-review cap is full: review or reject something first. */
export class BuildCapError extends Error {
  readonly status = 409;
}
/** Accept could not merge (dirty base, wrong branch, conflict). The build stays ready. */
export class AcceptRefusedError extends Error {
  readonly status = 409;
}
/** The global kill switch is on: no build may be queued or started (item 5). */
export class KillSwitchError extends Error {
  readonly status = 423;
  constructor(message = "the kill switch is on: new builds are refused (turn it off to resume)") {
    super(message);
  }
}
/** The engine is not ready to run (expired credentials, missing binary, …). */
export class PreflightError extends Error {
  readonly status = 503;
  constructor(
    message: string,
    readonly remedy?: string,
  ) {
    super(message);
  }
}
class CancelledError extends Error {
  /** Fix round F1 (m4/M4): a cancel the USER did not ask for (kill switch, shutdown) records its reason on the build. */
  constructor(
    message: string,
    readonly recordReason = false,
  ) {
    super(message);
  }
}

/* ------------------------------ options ----------------------------- */

export const DEFAULT_MAX_PENDING_REVIEW = 3;
export const READY_EXPIRY_DEFAULT_DAYS = 14;
const DEFAULT_RUN_TIMEOUT_MS = 30 * 60_000;

export interface BuildRunnerOptions {
  store: BuildStore;
  engines: BuildEngine[];
  /** Container for every worktree (VAULT_STUDIO_HOME/builds). */
  buildsDir: string;
  maxPendingReview?: number;
  /** When set, a project's repoPath must lie under one of these roots. */
  allowedRoots?: () => string[];
  /** Literal secrets scrubbed from verify output and diffs; a function is read live (fix round F1, m1). */
  secrets?: SecretSource;
  /** Env the verify/setup env is scrubbed FROM (default process.env). */
  baseEnv?: NodeJS.ProcessEnv;
  /** Wall-clock budget for one whole run (engine + verify + review). */
  runTimeoutMs?: number;
  now?: () => Date;
  log?: (msg: string) => void;
  /** Item 5: the global kill switch, read on every queue/start (true = refuse). */
  killSwitch?: () => boolean;
  /**
   * Fix round F1 (C1/M3): VAULT_STUDIO_HOME. Its settings / secrets files are
   * hashed around every model-driven step, and it is masked inside bwrap.
   */
  dataHome?: string;
  /** Fix round F1 (M3): the OS sandbox in force (default: detect bwrap on PATH). */
  sandbox?: () => SandboxInfo;
  /**
   * Wave 5 (#17): the usage budget, read on every queue/start. A build runs
   * model calls (the engine), so a blocking budget that is spent — or whose
   * spend cannot be worked out — refuses it (402, fail-closed).
   */
  budgetGate?: (engine?: string) => GateResult;
  /**
   * Wave 5 review (M2): called once a build run is about to start on
   * `engine` (after preflight), so an engine that reports no token usage is
   * charged its configured per-run cost in the usage ledger.
   */
  onEngineRun?: (engine: string) => void;
}

export interface QueueInput {
  projectId: string;
  title: string;
  description?: string;
  engine: string;
}

export interface EngineInfo {
  id: string;
  label: string;
  preflight: EnginePreflight;
}

/** Fix round F1 (M3/M4): what every child of one run is started with. */
interface RunEnv {
  /** The build id, for timeline notes written during setup / verify. */
  id: string;
  scratch: Scratch;
  sandbox: SandboxInfo;
  /** Hidden inside bwrap: the real HOME and the data home. */
  masked: string[];
  /** Record a child's process group on build.owner. */
  onChild: (pid: number) => void;
}

export class BuildRunner {
  readonly store: BuildStore;
  private readonly engines = new Map<string, BuildEngine>();
  private readonly buildsDir: string;
  private readonly maxPending: number;
  private readonly opts: BuildRunnerOptions;
  /** Builds this process is running, with the controller that cancels them. */
  private readonly active = new Map<string, AbortController>();
  /** Fix round F1 (M4): the settle promise of each running build, for whenIdle(). */
  private readonly settling = new Map<string, Promise<Build>>();
  /** Builds with an accept/reject in flight (guards a double click). */
  private readonly verdictInFlight = new Set<string>();
  /** Identifies THIS runner instance in `build.owner`, so a restart can tell its runs from a predecessor's. */
  readonly instanceId = crypto.randomBytes(6).toString("hex");

  constructor(opts: BuildRunnerOptions) {
    this.opts = opts;
    this.store = opts.store;
    this.buildsDir = opts.buildsDir;
    this.maxPending = opts.maxPendingReview ?? DEFAULT_MAX_PENDING_REVIEW;
    for (const e of opts.engines) this.engines.set(e.id, e);
  }

  private now(): Date {
    return this.opts.now?.() ?? new Date();
  }

  /** The pending-review cap in force (item 5: the self-build job checks it before queueing). */
  get pendingReviewCap(): number {
    return this.maxPending;
  }

  private assertNotKilled(engine?: string): void {
    if (this.opts.killSwitch?.()) throw new KillSwitchError();
    // Wave 5 (#17): checked with the kill switch, before anything is looked up
    // or written. Review M2: with the engine, so its model (or, for an engine
    // that reports no usage, its per-run price) is checked too.
    const budget = this.opts.budgetGate?.(engine);
    if (budget?.blocked) throw new BudgetBlockedError(budget.message);
  }

  /* ------------------------------ engines ----------------------------- */

  engineIds(): string[] {
    return [...this.engines.keys()];
  }

  async engineList(opts: { preflight?: boolean } = {}): Promise<EngineInfo[]> {
    // preflight:false (item 6) is a cheap listing: the preflight field is a
    // placeholder and NO engine probe runs (a Strands probe is a model call).
    if (opts.preflight === false) {
      return [...this.engines.values()].map((e) => ({ id: e.id, label: e.label, preflight: { ok: false, reason: "not checked" } }));
    }
    return Promise.all(
      [...this.engines.values()].map(async (e) => ({ id: e.id, label: e.label, preflight: await this.safePreflight(e) })),
    );
  }

  private async safePreflight(e: BuildEngine): Promise<EnginePreflight> {
    try {
      return await e.preflight();
    } catch (err) {
      return { ok: false, reason: `preflight threw: ${(err as Error).message}` };
    }
  }

  /* ------------------------------ projects ---------------------------- */

  /**
   * The repoPath rules every project write passes (template, JSON route, the
   * UI's register and edit): an absolute path to an existing folder, inside
   * a workspace root, neither inside the Vault Studio data home nor holding
   * it (S3), and the TOP LEVEL of a git repository (`git rev-parse
   * --show-toplevel` is the folder itself). Returns its realpath.
   */
  async validateRepoPath(repoPath: string): Promise<string> {
    if (!path.isAbsolute(repoPath)) throw new BadRequestError("repoPath must be an absolute path");
    if (!fs.existsSync(repoPath) || !fs.statSync(repoPath).isDirectory()) throw new BadRequestError("repoPath does not exist");
    // Native realpath on every side: it also expands a Windows short name, so
    // one folder given by two spellings is still compared as the same folder.
    const real = fs.realpathSync.native(repoPath);
    const roots = this.opts.allowedRoots?.();
    if (roots && !roots.some((r) => fs.existsSync(r) && isWithin(fs.realpathSync.native(r), real))) {
      throw new BadRequestError("repoPath is outside every configured workspace root");
    }
    const home = this.opts.dataHome && fs.existsSync(this.opts.dataHome) ? fs.realpathSync.native(this.opts.dataHome) : this.opts.dataHome;
    if (home && (isWithin(home, real) || isWithin(real, home))) {
      throw new BadRequestError("repoPath may not be inside the Vault Studio data home, or a folder that holds it");
    }
    if (!(await isGitToplevel(real))) throw new BadRequestError("repoPath is not a git repository (or not its top level)");
    return real;
  }

  /**
   * S3: register a project from the UI's simple shape. The id is a slug of
   * the name (suffixed when taken), the base branch is read from git when
   * none is given, and the verify argv is detected from the repository's
   * build files when none is given. A repository registered already is a
   * 409 naming the project it belongs to.
   */
  async registerProject(input: unknown): Promise<BuildProject> {
    const raw = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    const shape = shellStringProblem(raw["verifyCommand"], "verifyCommand");
    if (shape) throw new BadRequestError(shape);
    const parsed = RegisterProjectSchema.safeParse(raw);
    if (!parsed.success) throw new BadRequestError(`invalid project: ${parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")}`);
    const p = parsed.data;
    const real = await this.validateRepoPath(p.repoPath);
    const projects = this.store.listProjects();
    const dup = projects.find((x) => x.repoPath === real);
    if (dup) throw new BuildConflictError(`this repository is already registered as "${dup.name}" (${dup.id}); edit that project instead`);
    const baseBranch = p.defaultBranch ?? (await detectDefaultBranch(real));
    if (!baseBranch) throw new BadRequestError("could not detect a default branch (the repository has no commits yet?); enter one");
    const verify = p.verifyCommand ?? detectVerifyCommand(real);
    if (!verify) {
      throw new BadRequestError("could not detect a verify command (no package.json test script, Makefile test target, Cargo.toml or go.mod); enter one, e.g. npm test");
    }
    const id = uniqueProjectId(projectSlug(p.name), new Set(projects.map((x) => x.id)));
    return this.saveProject({ id, name: p.name, repoPath: real, baseBranch, verify, ...(p.engine ? { engine: p.engine } : {}) });
  }

  /**
   * S3: edit a project. Refused (409) while one of its builds runs; moving it
   * (repoPath / baseBranch) is also refused while a build is queued or
   * waiting for review, since Accept merges into that checkout and branch.
   * The merged project passes every saveProject check again.
   */
  async patchProject(id: string, input: unknown): Promise<BuildProject> {
    const cur = this.store.getProject(id);
    if (!cur) throw new NotFoundError("project not found");
    const raw = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    for (const field of ["verify", "setup"]) {
      const shape = shellStringProblem(raw[field], field);
      if (shape) throw new BadRequestError(shape);
    }
    const parsed = ProjectPatchSchema.safeParse(raw);
    if (!parsed.success) throw new BadRequestError(`invalid project: ${parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")}`);
    const patch = parsed.data;
    const builds = this.store.list().filter((b) => b.projectId === id);
    const running = builds.find((b) => BUILD_RUNNING_STATES.includes(b.status));
    if (running) throw new BuildConflictError(`build ${running.id} of this project is ${running.status}; wait for it or cancel it before editing the project`);
    const moves = (patch.repoPath !== undefined && patch.repoPath !== cur.repoPath) || (patch.baseBranch !== undefined && patch.baseBranch !== cur.baseBranch);
    const pending = builds.find((b) => b.status === "queued" || b.status === "ready");
    if (moves && pending) {
      throw new BuildConflictError(`build ${pending.id} of this project is ${pending.status === "ready" ? "waiting for review" : "queued"}; finish it before changing the repository or base branch`);
    }
    if (patch.repoPath !== undefined) {
      const real = await this.validateRepoPath(patch.repoPath);
      const dup = this.store.listProjects().find((x) => x.id !== id && x.repoPath === real);
      if (dup) throw new BuildConflictError(`this repository is already registered as "${dup.name}" (${dup.id})`);
    }
    const { setup, engine, ...rest } = patch;
    const next: BuildProjectInput = { ...cur, ...rest, id: cur.id };
    if (setup === null) delete next.setup;
    else if (setup !== undefined) next.setup = setup;
    if (engine === null) delete next.engine;
    else if (engine !== undefined) next.engine = engine;
    return this.saveProject(next);
  }

  /**
   * S3: remove a project. Refused (409) while one of its builds is queued,
   * running or waiting for review (that build would lose its project). The
   * repository, its branches and finished build records are left alone.
   */
  deleteProject(id: string): void {
    if (!this.store.getProject(id)) throw new NotFoundError("project not found");
    const open = this.store.list().find((b) => b.projectId === id && (b.status === "queued" || b.status === "ready" || BUILD_RUNNING_STATES.includes(b.status)));
    if (open) {
      const what = open.status === "ready" ? "waiting for review" : open.status;
      throw new BuildConflictError(`build ${open.id} of this project is ${what}; accept, reject or cancel it before removing the project`);
    }
    this.store.deleteProject(id);
  }

  /** Validate and save a project: absolute git toplevel, base branch exists, argv not denylisted, sane allowedPaths. */
  async saveProject(input: BuildProjectInput): Promise<BuildProject> {
    let p: BuildProject;
    try {
      p = BuildProjectSchema.parse(input);
    } catch (err) {
      throw new BadRequestError(err instanceof ZodError ? `invalid project: ${err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}` : String(err));
    }
    if (p.engine && !this.engines.has(p.engine)) throw new BadRequestError(`unknown engine "${p.engine}"`);
    const real = await this.validateRepoPath(p.repoPath);
    if (!(await branchExists(real, p.baseBranch))) throw new BadRequestError(`base branch "${p.baseBranch}" not found`);
    for (const [label, argv] of [["verify", p.verify], ["setup", p.setup]] as const) {
      if (!argv) continue;
      const d = checkArgvDenied(argv, { cwd: real });
      if (d.denied) throw new BadRequestError(`${label} argv refused by the typo guard (denylist; not a security boundary): ${d.reason}`);
    }
    for (const a of p.allowedPaths) {
      const n = normaliseAllowedPrefix(a);
      if (path.isAbsolute(a) || /^[a-zA-Z]:/.test(a) || n.split("/").some((s) => s === ".." || s.toLowerCase() === ".git")) {
        throw new BadRequestError(`invalid allowedPaths entry: ${a}`);
      }
    }
    return this.store.saveProject({ ...p, repoPath: real });
  }

  /* ------------------------------ queue/run --------------------------- */

  queue(input: QueueInput): Build {
    this.assertNotKilled(input.engine);
    const project = this.store.getProject(input.projectId);
    if (!project) throw new BadRequestError(`unknown project "${input.projectId}"`);
    if (!this.engines.has(input.engine)) throw new BadRequestError(`unknown engine "${input.engine}"`);
    const title = (input.title ?? "").trim();
    if (!title || title.length > 200) throw new BadRequestError("title must be 1-200 characters");
    const pending = this.store.pendingReviewCount();
    if (pending >= this.maxPending) {
      throw new BuildCapError(`pending-review cap reached (${pending}/${this.maxPending}): accept or reject a build first`);
    }
    return this.store.create({
      projectId: project.id,
      title,
      ...(input.description ? { description: input.description } : {}),
      engine: input.engine,
      baseBranch: project.baseBranch,
    });
  }

  /**
   * Preflight and start a queued build. Resolves once the build has entered
   * `planning`; `done` settles with the final record (it never rejects — a
   * failure is recorded on the build).
   */
  async start(id: string): Promise<{ build: Build; done: Promise<Build> }> {
    this.assertNotKilled();
    const b = this.store.get(id);
    if (!b) throw new NotFoundError(`build ${id} not found`);
    if (this.active.has(id) || b.status !== "queued") throw new BuildConflictError(`build ${id} is ${b.status}, not queued`);
    if (this.active.size > 0) throw new BuildConflictError("another build is already running");
    const engine = this.engines.get(b.engine);
    if (!engine) throw new BadRequestError(`unknown engine "${b.engine}"`);
    // Review M2: again with the engine known.
    this.assertNotKilled(engine.id);
    const project = this.store.getProject(b.projectId);
    if (!project) throw new BadRequestError(`unknown project "${b.projectId}"`);

    // Reserve the slot BEFORE the first await so two concurrent starts cannot both pass the checks.
    const controller = new AbortController();
    this.active.set(id, controller);
    try {
      const pf = await this.safePreflight(engine);
      if (!pf.ok) {
        this.store.appendEvent(id, { kind: "error", message: `preflight failed: ${pf.reason ?? "engine not ready"}`, ...(pf.remedy ? { data: { remedy: pf.remedy } } : {}) });
        throw new PreflightError(`engine "${engine.id}" is not ready: ${pf.reason ?? "preflight failed"}`, pf.remedy);
      }
      this.opts.onEngineRun?.(engine.id);
      const started = this.store.transition(id, "planning", {
        startedAt: this.now().toISOString(),
        owner: { pid: process.pid, instance: this.instanceId },
      });
      const done = this.execute(started, project, engine, controller).finally(() => {
        this.active.delete(id);
        this.settling.delete(id);
      });
      this.settling.set(id, done);
      return { build: started, done };
    } catch (err) {
      this.active.delete(id);
      throw err;
    }
  }

  /** Cancel a queued build, or signal a running one (it settles as `cancelled`). */
  cancel(id: string): Build {
    const b = this.store.get(id);
    if (!b) throw new NotFoundError(`build ${id} not found`);
    const ctl = this.active.get(id);
    if (ctl) {
      ctl.abort(new CancelledError("cancelled by user"));
      this.store.appendEvent(id, { kind: "note", message: "cancel requested" });
      return b;
    }
    if (b.status === "queued") return this.store.transition(id, "cancelled", { finishedAt: this.now().toISOString() });
    throw new BuildConflictError(`build ${id} is ${b.status}; only queued or running builds can be cancelled`);
  }

  /**
   * Fix round F1 (m4 kill switch, M4 shutdown): cancel EVERY build this
   * process is running, recording `reason` on each (state `cancelled`).
   * Returns the ids signalled; each settles on its own — see whenIdle().
   */
  cancelActive(reason: string): string[] {
    const ids = [...this.active.keys()];
    for (const id of ids) {
      this.active.get(id)?.abort(new CancelledError(reason, true));
      this.store.appendEvent(id, { kind: "note", message: `cancel requested: ${reason}` });
    }
    return ids;
  }

  /** Resolve true once no build is running, or false after `timeoutMs` (bounded wait for shutdown). */
  async whenIdle(timeoutMs: number): Promise<boolean> {
    if (this.settling.size === 0) return true;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<boolean>((r) => {
      timer = setTimeout(() => r(false), timeoutMs);
      timer.unref?.();
    });
    const all = Promise.allSettled([...this.settling.values()]).then(() => true);
    try {
      return await Promise.race([all, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  private trace(id: string, kind: BuildEvent["kind"], message: string, data?: unknown): void {
    this.store.appendEvent(id, { kind, message, ...(data !== undefined ? { data } : {}) });
  }

  private verifyOpts(project: BuildProject, cwd: string, signal: AbortSignal, argv = project.verify, run?: RunEnv, network = false) {
    return {
      argv,
      cwd,
      timeoutMs: project.verifyTimeoutSec * 1000,
      signal,
      ...(this.opts.baseEnv ? { baseEnv: this.opts.baseEnv } : {}),
      envPassthrough: project.envPassthrough,
      secrets: this.opts.secrets ?? [],
      // Shim fix: the resolver's one-line note lands on the build timeline.
      ...(run ? { onNote: (note: string) => this.trace(run.id, "note", note) } : {}),
      // M3: the build's private HOME / XDG / TMPDIR / npm cache, and bwrap when present.
      ...(run ? { envOverlay: run.scratch.env, onSpawn: run.onChild } : {}),
      ...(run?.sandbox.mode === "bwrap" && run.sandbox.bwrap
        ? { sandbox: { bwrap: run.sandbox.bwrap, writable: [cwd, run.scratch.dir], masked: run.masked, network } }
        : {}),
    };
  }

  private summariseVerify(v: VerifyResult): Record<string, unknown> {
    return { ok: v.ok, exitCode: v.exitCode, timedOut: v.timedOut, durationMs: v.durationMs, truncated: v.truncated };
  }

  /** The run itself. Every exit path ends in ready, failed or cancelled with `owner` cleared. */
  private async execute(start: Build, project: BuildProject, engine: BuildEngine, controller: AbortController): Promise<Build> {
    const id = start.id;
    const signal = controller.signal;
    const budget = setTimeout(() => controller.abort(new Error(`run exceeded its ${Math.round((this.opts.runTimeoutMs ?? DEFAULT_RUN_TIMEOUT_MS) / 1000)} s budget`)), this.opts.runTimeoutMs ?? DEFAULT_RUN_TIMEOUT_MS);
    budget.unref?.();
    const checkAbort = (): void => {
      if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new CancelledError("cancelled");
    };
    const finishPatch = (): BuildPatch => ({ finishedAt: this.now().toISOString(), owner: undefined });
    let scratch: Scratch | undefined;
    // Wave 1 re-review (m-b): the tamper snapshot, whose on-disk copy goes with the run.
    let guardSnapshot: TamperSnapshot | undefined;
    let guard: ((step: string) => void) | undefined;
    let guardFailure: Error | undefined;
    let retainSnapshot = false;

    try {
      // 1. Worktree.
      const wt = path.join(this.store.buildDir(id), "worktree");
      const { baseSha } = await addWorktree(project.repoPath, { path: wt, branch: start.branch, base: project.baseBranch });
      this.store.update(id, { baseSha, worktreePath: wt });
      this.trace(id, "git", `worktree created on ${start.branch} from ${project.baseBranch} @ ${baseSha.slice(0, 12)}`);
      checkAbort();

      // 1b. Fix round F1. Everything below that runs model-written code (setup,
      // the engine, verify) is fenced by:
      //  - the gitfile the SERVER wrote (M2): server-side git refuses to run
      //    in this worktree if it is re-pointed at another gitdir;
      //  - the tamper guard (C1): hashes of the data home's settings/secrets,
      //    the repo's .git/config + hooks and the user's git config, compared
      //    after each step;
      //  - a private HOME / XDG / TMPDIR / npm cache for every child, and bwrap
      //    when it is installed (M3).
      const gitfile = readGitfile(wt);
      const dirs = await worktreeGitDirs(wt);
      const userHome = (this.opts.baseEnv ?? process.env).HOME ?? os.homedir();
      const tamperBase = snapshotTamper(
        tamperTargets({ ...(this.opts.dataHome ? { dataHome: this.opts.dataHome } : {}), gitCommonDir: dirs.commonDir, worktreeGitDir: dirs.gitDir, worktree: wt, userHome }),
        // Wave 1 re-review (m-b): plugin folders are copied to disk for the
        // restore (not held in memory); retained if checking/restoring fails.
        this.opts.dataHome ? { dataHome: this.opts.dataHome, snapshotDir: path.join(this.opts.dataHome, GUARD_SNAPSHOT_DIR, id.replace(/[^A-Za-z0-9_-]/g, "_")) } : {},
      );
      guardSnapshot = tamperBase;
      const label = (p: string): string => {
        if (p === path.join(wt, ".git")) return "the worktree's .git gitfile";
        if (this.opts.dataHome && isWithin(this.opts.dataHome, p)) return `Vault Studio data home ${path.relative(this.opts.dataHome, p)}`;
        if (isWithin(dirs.commonDir, p)) return `the repository's .git/${path.relative(dirs.commonDir, p).split(path.sep).join("/")}`;
        if (isWithin(userHome, p)) return `~/${path.relative(userHome, p).split(path.sep).join("/")}`;
        return p;
      };
      const handled = new Map<string, string>();
      const guardNotes: string[] = [];
      let quarantineRound = 0;
      guard = (step: string): void => {
        try {
          const changed = changedTargets(tamperBase).filter(p => !handled.has(p) || handled.get(p) !== tamperFingerprint(p, tamperBase));
          if (changed.length) {
            const quarantineId = ++quarantineRound === 1 ? id : `${id}-retry-${quarantineRound}`;
            const q = quarantineLearningChanges(tamperBase, changed, quarantineId, (msg) => this.trace(id, "note", msg));
            let note = q.restored.length
              ? ` The changed learning/plugin files (${q.restored.join(", ")}) were moved to quarantine/${quarantineId}/ in the data home and the previous versions restored.`
              : "";
            if (q.failed.length) {
              retainSnapshot = true;
              note +=
                ` NOT restored: ${q.failed.map((f) => `${f.rel} (${f.error})`).join("; ")}.` +
                (q.failed.some((f) => f.quarantined) ? ` The build's version of those is in quarantine/${quarantineId}/;` : "") +
                " put back your own copy by hand.";
            }
            guardNotes.push(tamperMessage(changed, step, label) + note);
            const restored = new Set(q.restored.map(rel => path.join(tamperBase.dataHome!, rel)));
            // Suppress only unchanged failed/non-restorable states. A later edit must be checked again.
            for (const p of changed) {
              if (!restored.has(p)) handled.set(p, tamperFingerprint(p, tamperBase));
              else handled.delete(p);
            }
          }
        } catch (err) {
          retainSnapshot = true;
          guardNotes.push(`tamper check could not complete during ${step}: ${(err as Error)?.message ?? String(err)}`);
        }
        if (guardNotes.length) {
          guardFailure ??= new Error();
          guardFailure.message = guardNotes.join("\n") + (retainSnapshot && tamperBase.snapshotDir
            ? ` Guard snapshot retained at ${tamperBase.snapshotDir}; validate it before manual recovery.` : "");
          throw guardFailure;
        }
      };
      scratch = createScratch(this.store.buildDir(id));
      const sandbox = (this.opts.sandbox ?? (() => detectSandbox(this.opts.baseEnv ?? process.env)))();
      this.trace(id, "note", describeSandbox(sandbox));
      const owner = { pid: process.pid, instance: this.instanceId };
      const run: RunEnv = {
        id,
        scratch,
        sandbox,
        masked: [userHome, ...(this.opts.dataHome ? [this.opts.dataHome] : [])],
        onChild: (pid) => {
          // M4: the boot reaper of a restarted server SIGKILLs this group if we die mid-run.
          const pgidStart = procStartTime(pid);
          try {
            this.store.update(id, { owner: { ...owner, pgid: pid, ...(pgidStart ? { pgidStart } : {}) } });
          } catch {
            /* the build settled concurrently */
          }
        },
      };

      if (project.setup) {
        // Setup (`npm ci`) needs the network to download; verify does not get it.
        const s = await runArgv(this.verifyOpts(project, wt, signal, project.setup, run, true));
        this.trace(id, "verify", `setup ${s.ok ? "passed" : "failed"}`, this.summariseVerify(s));
        checkAbort();
        guard("setup");
        if (!s.ok) throw new Error(`setup failed (exit ${s.exitCode ?? s.signal ?? "?"}): ${s.output.slice(-500)}`);
      }

      // 2. Engine: plan + build. The engine may only advance planning -> building.
      const runVerify = async (): Promise<VerifyResult> => {
        guard!("before engine verify");
        checkAbort();
        assertGitfile(wt, gitfile);
        try {
          const v = await runArgv(this.verifyOpts(project, wt, signal, project.verify, run));
          this.trace(id, "verify", `engine verify ${v.ok ? "passed" : "failed"}`, this.summariseVerify(v));
          return v;
        } finally {
          guard!("engine verify");
          checkAbort();
          assertGitfile(wt, gitfile);
        }
      };
      const makeCtx = (readOnly: boolean): EngineContext => ({
        build: this.store.get(id)!,
        project,
        worktree: wt,
        files: createContainedFs(wt, project.allowedPaths, { readOnly }),
        signal,
        trace: (kind, message, data) => this.trace(id, kind, message, data),
        phase: (next) => {
          if (next !== "building") throw new Error(`engines may only move to "building", not "${String(next)}"`);
          const cur = this.store.get(id);
          if (cur?.status === "planning") this.store.transition(id, "building");
        },
        runVerify,
        scratch: { home: scratch!.home, env: scratch!.env },
        ...(this.opts.dataHome ? { dataHome: this.opts.dataHome } : {}),
        onChild: run.onChild,
      });
      const gitSnap = await gitGuardSnapshot(project.repoPath);
      const result = await engine.run(makeCtx(false));
      if (guardFailure) guard("the engine run");
      checkAbort();
      // M2: the worktree must still point at the gitdir the server made —
      // checked before the server runs any git in it.
      assertGitfile(wt, gitfile);
      // An engine that never announced the building phase is still moved through it.
      if (this.store.get(id)?.status === "planning") this.store.transition(id, "building");
      this.store.update(id, { summary: result.summary, ...(result.plan ? { plan: result.plan } : {}) });

      // 2b. Post-engine git checks (item 4): engines that shell out (agent CLIs)
      // must not have left the build branch, touched remotes/upstreams, pushed,
      // or moved the base checkout. Commits they made on the branch itself are
      // folded into the runner's commit below. These are read-only plumbing
      // calls under GIT_HARDENING (no hooks / fsmonitor / pager), so they are
      // safe even on a tampered config, and they give the specific reason.
      const g = await checkEngineGit({ repo: project.repoPath, worktree: wt, branch: start.branch, baseSha, before: gitSnap });
      if (g.problem) throw new Error(`engine broke the git rules: ${g.problem}`);
      if (g.folded) this.trace(id, "git", `folded ${g.folded} engine commit(s) into the runner's commit`);

      // 3. The RUNNER commits. Fix round F1 (n3/M1): the old comment here said
      // "an engine cannot write to .git (containment)" — true only for engines
      // that use ctx.files (Strands). An agent CLI writes with its own tools,
      // so EVERY engine's change is checked here before it is committed:
      // allowedPaths, protected paths (.git*, .husky, .kiro), root
      // package.json, symlinks and submodules.
      guard("the engine run");
      await stageAll(wt);
      const scope = await checkStagedChanges({ worktree: wt, baseSha, allowedPaths: project.allowedPaths });
      if (scope) throw new Error(`engine changed files it may not change: ${scope}`);
      const commit = await commitStaged(wt, `${start.title}\n\n${result.summary}`.slice(0, 8000));
      if (!commit.committed) throw new Error("engine produced no changes");
      this.store.update(id, { headSha: commit.sha! });
      this.trace(id, "git", `committed ${commit.sha!.slice(0, 12)} on ${start.branch}`);

      // 4. Verify gate (always re-run by the runner on the committed tree).
      this.store.transition(id, "verifying");
      const verify = await runArgv(this.verifyOpts(project, wt, signal, project.verify, run));
      this.store.update(id, { verify });
      this.trace(id, "verify", `verify ${verify.ok ? "passed" : "failed"}`, this.summariseVerify(verify));
      checkAbort();
      // C1/M2: verify ran model-written code too (the tests); the same fence applies
      // before accept can run git in the repository.
      guard("verify");
      assertGitfile(wt, gitfile);
      if (!verify.ok) {
        throw new Error(verify.timedOut ? `verify failed (timed out after ${project.verifyTimeoutSec} s)` : `verify failed (exit ${verify.exitCode ?? verify.signal ?? "?"})`);
      }

      // 5. Review (read-only). Without a reviewer the verify pass is the verdict.
      this.store.transition(id, "reviewing");
      let review: BuildReview;
      if (engine.review) {
        // m1: the reviewer (a model) sees the diff redacted, like the UI does.
        const diff = this.redact(await diffRange(project.repoPath, baseSha, commit.sha!));
        review = await engine.review(makeCtx(true), { verify, diff, summary: result.summary });
        checkAbort();
      } else {
        review = { verdict: "approve", notes: "no reviewer for this engine; verify passed", by: "verify-gate" };
      }
      guard("review");
      assertGitfile(wt, gitfile);
      this.store.update(id, { review });
      this.trace(id, "review", `${review.by}: ${review.verdict}`, { notes: review.notes });
      if (review.verdict !== "approve") throw new Error(`reviewer: ${review.verdict}: ${review.notes}`);

      return this.store.transition(id, "ready", finishPatch());
    } catch (err) {
      const wasGuardFailure = err === guardFailure;
      const originalMessage = (err as Error)?.message ?? String(err);
      try { guard?.("a failed or cancelled run"); } catch { /* guard keeps the accumulated diagnostics */ }
      const reason = signal.aborted && signal.reason instanceof CancelledError ? signal.reason : err instanceof CancelledError ? err : undefined;
      const cancelled = reason !== undefined;
      const ownMessage = cancelled ? (reason.recordReason ? `cancelled: ${reason.message}` : "") : wasGuardFailure ? "" : originalMessage;
      const message = [ownMessage, guardFailure?.message].filter(Boolean).join("\n");
      this.trace(id, cancelled ? "note" : "error", cancelled ? (reason.recordReason ? `cancelled: ${reason.message}` : "cancelled") : message);
      if (cancelled && guardFailure) this.trace(id, "error", guardFailure.message);
      try {
        return this.store.transition(id, cancelled ? "cancelled" : "failed", {
          ...finishPatch(),
          ...(message ? { error: message } : {}),
        });
      } catch {
        // Already terminal (a concurrent path settled it); report what is on disk.
        return this.store.get(id)!;
      }
    } finally {
      clearTimeout(budget);
      // M3: the private HOME / caches / temp dir (and a CLI's agent profile in it) go with the run.
      scratch?.dispose();
      if (!retainSnapshot) disposeTamperSnapshot(guardSnapshot);
    }
  }

  /** m1: scrub the live secret list + token shapes from text shown to a user or a model. */
  private redact(text: string): string {
    return redactString(text, { secrets: secretList(this.opts.secrets) });
  }

  /* ------------------------------ verdicts ---------------------------- */

  private withVerdictLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    if (this.verdictInFlight.has(id)) return Promise.reject(new BuildConflictError(`a verdict for ${id} is already in progress`));
    this.verdictInFlight.add(id);
    return fn().finally(() => this.verdictInFlight.delete(id));
  }

  private requireReady(id: string): { build: Build; project: BuildProject } {
    const build = this.store.get(id);
    if (!build) throw new NotFoundError(`build ${id} not found`);
    if (build.status !== "ready") throw new BuildConflictError(`build ${id} is ${build.status}, not ready`);
    const project = this.store.getProject(build.projectId);
    if (!project) throw new BadRequestError(`project "${build.projectId}" no longer exists`);
    return { build, project };
  }

  /**
   * Accept a ready build. The change is already committed on its branch; this
   * merges it into the base checkout — but ONLY when that checkout is on the
   * base branch with no local changes (tracked or untracked). Merging into a
   * dirty tree could tangle the user's uncommitted work with the agent's, so
   * instead the build stays `ready`, the branch is left untouched, and the
   * reason goes on the timeline. Nothing is ever pushed.
   */
  accept(id: string): Promise<Build> {
    return this.withVerdictLock(id, async () => {
      const { build, project } = this.requireReady(id);
      const refuse = (reason: string): never => {
        this.trace(id, "git", `accept refused: ${reason}; branch ${build.branch} left as is`);
        throw new AcceptRefusedError(`${reason}; the build branch ${build.branch} is left for you to merge`);
      };
      // The verdict was formed on the commit the runner recorded as headSha
      // (verified + reviewed). Accept only that exact commit: if the branch has
      // moved since, or no commit was recorded, refuse rather than merge
      // something nobody reviewed.
      if (!build.headSha) refuse("no reviewed commit is recorded for this build");
      const tip = await branchTip(project.repoPath, build.branch);
      if (tip !== build.headSha) {
        refuse(`branch ${build.branch} is at ${tip ? tip.slice(0, 12) : "(missing)"}, not the reviewed commit ${build.headSha!.slice(0, 12)}`);
      }
      const state = await checkoutState(project.repoPath);
      if (state.branch !== project.baseBranch) refuse(`base checkout is on branch ${state.branch}, not ${project.baseBranch}`);
      if (!state.clean) refuse(`base checkout has uncommitted changes (${state.dirty.length} path(s))`);
      const merged = await mergeIntoBase(project.repoPath, {
        branch: build.branch,
        commit: build.headSha!,
        baseBranch: project.baseBranch,
        message: `Merge ${build.branch}: ${build.title}`,
      });
      if (!merged.merged) refuse("merge did not apply cleanly and was aborted (base unchanged)");
      this.trace(id, "git", `merged ${build.branch} into ${project.baseBranch} @ ${merged.sha!.slice(0, 12)}`);
      await this.dropWorktree(build, project);
      return this.store.transition(id, "accepted", { merged: true, worktreePath: undefined });
    });
  }

  /** Reject a ready build: remove its worktree, keep the branch (the build's log). */
  reject(id: string): Promise<Build> {
    return this.withVerdictLock(id, async () => {
      const { build, project } = this.requireReady(id);
      await this.dropWorktree(build, project);
      this.trace(id, "git", `worktree removed; branch ${build.branch} kept`);
      return this.store.transition(id, "rejected", { worktreePath: undefined });
    });
  }

  private async dropWorktree(build: Build, project: BuildProject): Promise<void> {
    if (!build.worktreePath) return;
    await removeWorktree(project.repoPath, build.worktreePath, this.buildsDir);
  }

  async diff(id: string): Promise<string> {
    const b = this.store.get(id);
    if (!b) throw new NotFoundError(`build ${id} not found`);
    const project = this.store.getProject(b.projectId);
    if (!project || !b.baseSha || !b.headSha) return "";
    // m1: the diff is the agent's code — it can carry a key it read; redact before it leaves the server.
    return this.redact(await diffRange(project.repoPath, b.baseSha, b.headSha));
  }

  /* ------------------------------ boot jobs --------------------------- */

  /**
   * Fail every running build whose owner is gone: no owner recorded, an owner
   * PID that no longer exists, or OUR pid under a different instance id (this
   * process was restarted in place). A live run of another process (another
   * server on the same data home) is left alone.
   */
  reapOrphans(): string[] {
    const reaped: string[] = [];
    for (const b of this.store.list()) {
      if (!BUILD_RUNNING_STATES.includes(b.status)) continue;
      if (this.active.has(b.id)) continue;
      const o = b.owner;
      const orphan = !o || (o.pid === process.pid ? o.instance !== this.instanceId : !pidAlive(o.pid));
      if (!orphan) continue;
      // M4: the dead owner's last child group (agent CLI, test runner) may
      // still be running with the user's access; SIGKILL it — only when it is
      // provably the same group (children.ts: start-time check / pid rules).
      if (o?.pgid !== undefined && killOrphanGroup(o.pgid, o.pgidStart)) {
        this.opts.log?.(`[builds] killed the orphaned process group ${o.pgid} of build ${b.id}`);
      }
      try {
        this.store.transition(b.id, "failed", {
          error: "process lost — the server restarted while this build was running",
          finishedAt: this.now().toISOString(),
          owner: undefined,
        });
        reaped.push(b.id);
      } catch {
        // A concurrent writer settled it first.
      }
    }
    return reaped;
  }

  /**
   * Fail-closed review expiry: a ready build nobody reviewed within the window
   * is rejected (worktree removed, branch kept) so it stops holding a review
   * slot. `expiredAt` distinguishes this from a human "no".
   */
  async expireStaleReady(maxAgeDays = READY_EXPIRY_DEFAULT_DAYS): Promise<string[]> {
    const out: string[] = [];
    if (!Number.isFinite(maxAgeDays) || maxAgeDays <= 0) return out;
    const now = this.now().getTime();
    const cutoff = now - maxAgeDays * 86_400_000;
    for (const b of this.store.list()) {
      if (b.status !== "ready") continue;
      const stamp = Date.parse(b.finishedAt ?? b.updatedAt);
      // A malformed stamp is NaN and NaN < cutoff is false: leave it rather than expire on a parse failure.
      if (!(stamp < cutoff)) continue;
      const ageDays = Math.floor((now - stamp) / 86_400_000);
      const project = this.store.getProject(b.projectId);
      try {
        if (project) await this.dropWorktree(b, project);
        this.store.transition(b.id, "rejected", {
          error: `review expired after ${ageDays} day(s) with no verdict (fail-closed reject; branch kept)`,
          expiredAt: new Date(now).toISOString(),
          worktreePath: undefined,
        });
        out.push(b.id);
      } catch (err) {
        this.opts.log?.(`[builds] could not expire ${b.id}: ${(err as Error).message}`);
      }
    }
    return out;
  }
}

