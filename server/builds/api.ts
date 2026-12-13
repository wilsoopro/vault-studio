/**
 * server/builds/api.ts — wire the CI build engine into the Express app
 * (phase 3, item 2).
 *
 * createBuilds() builds the store + runner and exposes registerApiRoutes(api),
 * which adds the /api/builds routes to the token-gated /api router (same auth
 * as every other route). Status mapping: validation 400, unknown 404, state
 * conflicts / pending-review cap / refused accept 409, engine preflight 503
 * (with the engine's remedy text). Errors are redacted before they are sent.
 * Kill switch on (item 5): queue / run are 423.
 *
 *   GET    /builds                 list
 *   POST   /builds                 queue {projectId,title,description?,engine?}
 *   GET    /builds/projects        list projects
 *   POST   /builds/projects        create/replace a project (validated); S3: the UI's simple shape registers one
 *   PATCH  /builds/projects/:id    S3: edit a project (409 while one of its builds runs)
 *   DELETE /builds/projects/:id    S3: 409 while a build of it is queued, running or waiting for review
 *   GET    /builds/engines         engines + live preflight (?preflight=false: ids + labels only, no probe)
 *   POST   /builds/expire-stale    fail-closed expiry of unreviewed ready builds
 *   GET    /builds/sandbox         the OS sandbox mode for setup/verify (fix round F1, M3)
 *   GET    /builds/:id             record + timeline
 *   POST   /builds/:id/run         preflight + start (202; runs in the background)
 *   POST   /builds/:id/rerun       queue a fresh copy of a finished build and try to start it (201)
 *   POST   /builds/:id/cancel
 *   POST   /builds/:id/accept      merge into a clean base (never pushes); wave 3: then runs onAccepted
 *   POST   /builds/:id/reject
 *   GET    /builds/:id/diff
 */
import fs from "node:fs";
import path from "node:path";
import { type Request, type Response, type Router } from "express";
import { redactString } from "../redact.js";
import { BuildStore, type BuildStoreOptions } from "./store.js";
import { BuildConflictError, BuildRunner, NotFoundError, PreflightError, type BuildRunnerOptions } from "./runner.js";
import { BUILD_RUNNING_STATES, type Build, type BuildProject } from "../../shared/types.js";
import type { BuildEngine } from "./engines/types.js";
import { describeSandbox, detectSandbox, type SandboxInfo } from "./sandbox.js";
import { createStarterRepo, NewProjectError, STARTER_TEMPLATES, STARTER_VERIFY, type StarterTemplate } from "./new-project.js";
import { SETTINGS_PATHS as SP } from "../../shared/settings-paths.js";

export interface CreateBuildsDeps {
  buildsDir: string;
  engines: BuildEngine[];
  /** Engine used when a queue request names none (default: the first engine). */
  defaultEngine?: string;
  allowedRoots?: () => string[];
  /** Literal secrets (the login token, provider keys) scrubbed from records, output and errors. A shared live array (m1). */
  secrets?: string[];
  maxPendingReview?: number;
  runner?: Partial<Pick<BuildRunnerOptions, "baseEnv" | "runTimeoutMs" | "now">>;
  /** Item 5: the global kill switch (true = refuse new builds). */
  killSwitch?: () => boolean;
  /** Fix round F1 (C1/M3): VAULT_STUDIO_HOME (tamper-guarded, masked in bwrap). */
  dataHome?: string;
  /** Fix round F1 (M3): the OS sandbox in force (default: detect bwrap). */
  sandbox?: () => SandboxInfo;
  /** Wave 5 (#17): the usage budget gate, read on every queue/start (402 when it refuses). */
  budgetGate?: BuildRunnerOptions["budgetGate"];
  /** Wave 5 review (M2): charge an engine that reports no usage when a run starts. */
  onEngineRun?: BuildRunnerOptions["onEngineRun"];
  /** Item 6: forwarded to the store; called after every build write (see BuildStore). */
  onChange?: BuildStoreOptions["onChange"];
  /**
   * Wave 3 (#9): called after a successful human Accept, with the accepted
   * build and its project. Whatever it returns is merged into the response.
   */
  onAccepted?: (build: Build, project: BuildProject | undefined) => Promise<Record<string, unknown>>;
  /** Wave 4 (#8): called after a human Reject (the Pipeline records it as the outcome). Never undoes the reject. */
  onRejected?: (build: Build) => void;
  /** S3: called after a project is removed (index.ts drops its backlog items). Never undoes the delete. */
  onProjectDeleted?: (projectId: string) => void;
  log?: (msg: string) => void;
}

export interface Builds {
  store: BuildStore;
  runner: BuildRunner;
  registerApiRoutes: (api: Router) => void;
}

/**
 * Whether New project may create a repository in workspace root `root`: it
 * exists, and is neither inside the Studio data home nor a folder holding it
 * (the rule validateRepoPath applies to every project).
 */
export function projectRootUsable(root: string, dataHome: string | undefined): boolean {
  try {
    // Native realpath on both sides, as validateRepoPath does (Windows short names).
    const real = fs.realpathSync.native(root);
    if (!fs.statSync(real).isDirectory()) return false;
    if (!dataHome) return true;
    const home = fs.existsSync(dataHome) ? fs.realpathSync.native(dataHome) : path.resolve(dataHome);
    const within = (parent: string, child: string): boolean => {
      const rel = path.relative(parent, child);
      return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
    };
    return !within(home, real) && !within(real, home);
  } catch {
    return false;
  }
}

export function createBuilds(deps: CreateBuildsDeps): Builds {
  const log = deps.log ?? ((m: string) => console.warn(m));
  const secrets = deps.secrets ?? [];
  const store = new BuildStore({ dir: deps.buildsDir, secrets, log, ...(deps.onChange ? { onChange: deps.onChange } : {}) });
  const runner = new BuildRunner({
    store,
    engines: deps.engines,
    buildsDir: deps.buildsDir,
    secrets,
    log,
    ...(deps.maxPendingReview !== undefined ? { maxPendingReview: deps.maxPendingReview } : {}),
    ...(deps.allowedRoots ? { allowedRoots: deps.allowedRoots } : {}),
    ...(deps.killSwitch ? { killSwitch: deps.killSwitch } : {}),
    ...(deps.dataHome ? { dataHome: deps.dataHome } : {}),
    ...(deps.sandbox ? { sandbox: deps.sandbox } : {}),
    ...(deps.budgetGate ? { budgetGate: deps.budgetGate } : {}),
    ...(deps.onEngineRun ? { onEngineRun: deps.onEngineRun } : {}),
    ...(deps.runner ?? {}),
  });
  const sandboxInfo = deps.sandbox ?? (() => detectSandbox());

  function sendError(res: Response, err: unknown): void {
    const status = typeof (err as { status?: unknown }).status === "number" ? (err as { status: number }).status : 500;
    const message = redactString((err as Error)?.message ?? String(err), { secrets });
    if (status === 500) log(`[builds] ${message}`);
    res.status(status).json({
      error: message,
      ...(err instanceof PreflightError && err.remedy ? { remedy: err.remedy } : {}),
    });
  }

  /** Wrap a handler so a thrown/rejected error becomes a mapped JSON response. */
  const h =
    (fn: (req: Request, res: Response) => unknown) =>
    async (req: Request, res: Response): Promise<void> => {
      try {
        await fn(req, res);
      } catch (err) {
        sendError(res, err);
      }
    };

  const param = (req: Request, name: string): string => String((req.params as Record<string, string>)[name] ?? "");
  const body = (req: Request): Record<string, unknown> =>
    req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};

  function registerApiRoutes(api: Router): void {
    api.get("/builds", h((_req, res) => res.json({ builds: store.list() })));

    api.post(
      "/builds",
      h((req, res) => {
        const b = body(req);
        const engine = typeof b.engine === "string" && b.engine ? b.engine : (deps.defaultEngine ?? runner.engineIds()[0] ?? "");
        const build = runner.queue({
          projectId: String(b.projectId ?? ""),
          title: typeof b.title === "string" ? b.title : "",
          ...(typeof b.description === "string" ? { description: b.description } : {}),
          engine,
        });
        res.status(201).json({ build });
      }),
    );

    // Static sub-paths are registered BEFORE /builds/:id so they are not captured as ids.
    api.get("/builds/projects", h((_req, res) => res.json({ projects: store.listProjects() })));
    // S3: the full BuildProject shape (an `id` or a `verify`) is saved as given;
    // anything else is the UI's simple shape {name, repoPath, defaultBranch?,
    // verifyCommand?, engine?}, registered with a slug id, the git default
    // branch and a detected verify command.
    // New project: create a starter git repo in the first workspace root a
    // project may live in, and register it. A root inside the Studio data
    // home (the desktop app's built-in workspace) is skipped: registration
    // refuses a project there, so creating one would only leave a folder behind.
    api.post(
      "/builds/projects/new",
      h(async (req, res) => {
        const b = body(req);
        const root = (deps.allowedRoots?.() ?? []).find((r) => projectRootUsable(r, deps.dataHome));
        if (!root) {
          res.status(409).json({ error: `Projects cannot live in Studio's own data folder. Add a folder for your projects in ${SP.folders} first, then try again.` });
          return;
        }
        const name = typeof b.name === "string" ? b.name : "";
        let repoPath: string;
        try {
          const template = typeof b.template === "string" && Object.hasOwn(STARTER_TEMPLATES, b.template) ? (b.template as StarterTemplate) : "blank";
          repoPath = await createStarterRepo(root, name, template);
        } catch (err) {
          if (err instanceof NewProjectError) {
            res.status(err.status).json({ error: err.message });
            return;
          }
          throw err;
        }
        let project: BuildProject;
        try {
          project = await runner.registerProject({
            name: name.trim(),
            repoPath,
            verifyCommand: STARTER_VERIFY,
            ...(typeof b.engine === "string" && b.engine ? { engine: b.engine } : {}),
          });
        } catch (err) {
          // The folder was created by this call a moment ago: leave nothing half-made behind.
          fs.rmSync(repoPath, { recursive: true, force: true });
          throw err;
        }
        res.status(201).json({ project });
      }),
    );
    api.post(
      "/builds/projects",
      h(async (req, res) => {
        const b = body(req);
        const project = "id" in b || "verify" in b ? await runner.saveProject(b as never) : await runner.registerProject(b);
        res.status(201).json({ project });
      }),
    );
    api.patch(
      "/builds/projects/:id",
      h(async (req, res) => {
        res.json({ project: await runner.patchProject(param(req, "id"), body(req)) });
      }),
    );
    // S3: refused (409) while a build of the project is queued, running or
    // waiting for review; its backlog items go with it.
    api.delete(
      "/builds/projects/:id",
      h((req, res) => {
        const id = param(req, "id");
        runner.deleteProject(id);
        try {
          deps.onProjectDeleted?.(id);
        } catch (err) {
          log(`[builds] post-delete hook for project ${id} failed: ${redactString((err as Error).message, { secrets })}`);
        }
        res.json({ ok: true });
      }),
    );
    // Item 6: `?preflight=false` lists ids + labels only. The Strands preflight
    // is a real model round trip, so the New build form must not trigger it
    // just to fill an engine dropdown; the Command Centre checks on demand.
    api.get(
      "/builds/engines",
      h(async (req, res) => {
        if (req.query["preflight"] === "false") {
          const list = await runner.engineList({ preflight: false });
          return res.json({ engines: list.map(({ id, label }) => ({ id, label })) });
        }
        res.json({ engines: await runner.engineList() });
      }),
    );
    api.post(
      "/builds/expire-stale",
      h(async (req, res) => {
        const days = Number(body(req).maxAgeDays ?? 14);
        res.json({ expired: await runner.expireStaleReady(days) });
      }),
    );
    // Fix round F1 (M3): which OS sandbox setup/verify run under on this host
    // (the UI warns, and enabling a self-build job asks for an acknowledgement, when it is "none").
    api.get(
      "/builds/sandbox",
      h((_req, res) => {
        const s = sandboxInfo();
        res.json({ mode: s.mode, network: { setup: true, verify: s.mode !== "bwrap" }, description: describeSandbox(s), platform: process.platform });
      }),
    );

    api.get(
      "/builds/:id",
      h((req, res) => {
        const id = param(req, "id");
        const build = store.get(id);
        if (!build) return res.status(404).json({ error: "build not found" });
        res.json({ build, timeline: store.timeline(id) });
      }),
    );
    api.post(
      "/builds/:id/run",
      h(async (req, res) => {
        const { build, done } = await runner.start(param(req, "id"));
        // The run continues in the background; its outcome lands on the record.
        void done.catch((err: unknown) => log(`[builds] run ${build.id} settled with an error: ${(err as Error).message}`));
        res.status(202).json({ build });
      }),
    );
    api.post("/builds/:id/cancel", h((req, res) => res.json({ build: runner.cancel(param(req, "id")) })));
    // Item 7: Re-run = queue a FRESH build with the same project / task /
    // engine (the old record and its branch are kept as history), then try to
    // start it. A refused start (preflight, another build running, kill
    // switch) leaves the new build queued and says why; it is never lost.
    api.post(
      "/builds/:id/rerun",
      h(async (req, res) => {
        const prev = store.get(param(req, "id"));
        if (!prev) throw new NotFoundError("build not found");
        if (prev.status === "queued" || BUILD_RUNNING_STATES.includes(prev.status)) {
          throw new BuildConflictError(`build ${prev.id} is ${prev.status}; only a finished build can be re-run`);
        }
        const build = runner.queue({
          projectId: prev.projectId,
          title: prev.title,
          ...(prev.description ? { description: prev.description } : {}),
          engine: prev.engine,
        });
        store.appendEvent(build.id, { kind: "note", message: `re-run of ${prev.id}` });
        try {
          const started = await runner.start(build.id);
          void started.done.catch((err: unknown) => log(`[builds] run ${build.id} settled with an error: ${(err as Error).message}`));
          res.status(201).json({ build: started.build, started: true });
        } catch (err) {
          const message = redactString((err as Error)?.message ?? String(err), { secrets });
          res.status(201).json({
            build: store.get(build.id) ?? build,
            started: false,
            error: message,
            ...(err instanceof PreflightError && err.remedy ? { remedy: err.remedy } : {}),
          });
        }
      }),
    );
    api.post(
      "/builds/:id/accept",
      h(async (req, res) => {
        const build = await runner.accept(param(req, "id"));
        // Wave 3 (#9): post-accept hooks (userscript registration). Only a
        // HUMAN Accept reaches here; a hook failure never undoes the merge.
        let extra: Record<string, unknown> = {};
        if (deps.onAccepted) {
          try {
            extra = await deps.onAccepted(build, store.getProject(build.projectId));
          } catch (err) {
            log(`[builds] post-accept hook for ${build.id} failed: ${redactString((err as Error).message, { secrets })}`);
          }
        }
        res.json({ build, ...extra });
      }),
    );
    api.post(
      "/builds/:id/reject",
      h(async (req, res) => {
        const build = await runner.reject(param(req, "id"));
        // Wave 4 (#8): the Pipeline's outcome record. A hook failure is logged, never surfaced.
        try {
          deps.onRejected?.(build);
        } catch (err) {
          log(`[builds] post-reject hook for ${build.id} failed: ${redactString((err as Error).message, { secrets })}`);
        }
        res.json({ build });
      }),
    );
    api.get(
      "/builds/:id/diff",
      h(async (req, res) => {
        const id = param(req, "id");
        if (!store.get(id)) return res.status(404).json({ error: "build not found" });
        res.json({ diff: await runner.diff(id) });
      }),
    );
  }

  return { store, runner, registerApiRoutes };
}
