/**
 * server/specs/api.ts — the Spec Builder's HTTP routes (on the token-gated
 * /api router, like the backlog):
 *
 *   GET    /specs?projectId=&all=1      { specs }   (archived hidden unless all=1)
 *   POST   /specs                       CreateSpecInput -> 201 { spec, detail }
 *   GET    /specs/:id                   SpecDetail (files read fresh each call)
 *   POST   /specs/:id/approve           { doc, approved } -> SpecDetail (409: file missing)
 *   POST   /specs/:id/answer            { decisionId, answer } -> SpecDetail (+ chat message)
 *   POST   /specs/:id/build             { spec, build } (phase ready only; cap + kill switch as self-build)
 *   POST   /specs/:id/archive           { spec }   (files kept)
 *   DELETE /specs/:id                   204        (record only; files kept)
 *
 * The phase is derived on every read (derivePhase) and saved when it moved.
 * Changes are nudged on SPEC_STREAM so the page re-reads. Nothing here accepts
 * a build: /build only queues + starts one, which then waits for a human.
 */
import type { Request, Response, Router } from "express";
import { z } from "zod/v3";
import {
  SPEC_DOC_FILE,
  SPEC_STREAM,
  SpecDocSchema,
  SpecTypeSchema,
  type Build,
  type BuildProject,
  type SessionMeta,
  type SseEvent,
  type Spec,
  type SpecDetail,
  type SpecDoc,
  type SpecPhase,
  type SpecType,
} from "../../shared/types.js";
import { redactString } from "../redact.js";
import { BuildCapError, KillSwitchError, type BuildRunner } from "../builds/runner.js";
import { SpecStore } from "./store.js";
import { SPEC_AGENT_NAME } from "./agent.js";
import {
  emptySpecState,
  ensureSpecDir,
  readSpecDocs,
  readSpecState,
  slugify,
  specDirExists,
  specDirFor,
  specDocExists,
  uniqueName,
  writeSpecState,
  SPEC_STATE_FILE,
} from "./files.js";

/** What a chat send answered (startChat in index.ts: the /api/chat/send path). */
export interface ChatSendResult {
  status: number;
  body: unknown;
}

export interface CreateSpecsDeps {
  file: string;
  runner: BuildRunner;
  killSwitch: () => boolean;
  /** Create a chat session (SessionStore.create). */
  createSession: (partial: Partial<SessionMeta>) => SessionMeta;
  /** Send one user message into a session through the /api/chat/send code path. */
  startChat: (body: { session: string; content: string; agent?: string }) => Promise<ChatSendResult>;
  broadcast: (stream: string, ev: SseEvent) => void;
  secrets?: string[];
  log?: (msg: string) => void;
}

/** The build description limit (BuildSchema.description). */
const BUILD_DESCRIPTION_MAX = 20_000;

const CreateSchema = z.object({
  projectId: z.string().min(1),
  title: z.string().trim().min(1).max(200),
  type: SpecTypeSchema.optional(),
  idea: z.string().max(20_000),
});
const ApproveSchema = z.object({ doc: SpecDocSchema, approved: z.boolean() }).strict();
const AnswerSchema = z.object({ decisionId: z.string().min(1).max(64), answer: z.string().trim().min(1).max(200) }).strict();

/** Which docs a spec type needs (quick skips design). */
export function specNeeds(type: SpecType): SpecDoc[] {
  return type === "quick" ? ["requirements", "tasks"] : ["requirements", "design", "tasks"];
}

/**
 * The phase rule: archived sticks; a queued build means building until that
 * build is accepted (then done); otherwise the first needed doc not yet
 * approved, or ready when all are.
 */
export function derivePhase(spec: Spec, buildStatus: Build["status"] | undefined): SpecPhase {
  if (spec.phase === "archived") return "archived";
  const next = specNeeds(spec.type).find((d) => !spec.approved[d]);
  if (spec.buildId) {
    if (buildStatus === "accepted") return "done";
    // A rejected, failed or cancelled build (or one whose record is gone) hands
    // the spec back: the docs are still approved, so it reads "ready" and
    // "Start building" may run again. Only a live or reviewable build holds it.
    if (buildStatus === undefined || buildStatus === "rejected" || buildStatus === "failed" || buildStatus === "cancelled") {
      return next ?? "ready";
    }
    return "building";
  }
  return next ?? "ready";
}

/** The seed message the spec agent starts from. */
export function seedMessage(p: { title: string; type: SpecType; idea: string; dir: string; repoPath: string }): string {
  const file = (name: string) => `${p.dir}/${name}`;
  return [
    `Start a new spec: ${p.title}`,
    "",
    `SPEC_DIR: ${p.dir}`,
    `WORKING_DIR: ${p.repoPath}`,
    `Spec type: ${p.type}`,
    "",
    "Write the spec files to these exact paths:",
    `- requirements.md: ${file(SPEC_DOC_FILE.requirements)}`,
    `- design.md: ${file(SPEC_DOC_FILE.design)}${p.type === "quick" ? " (quick spec: skip unless I ask for it)" : ""}`,
    `- tasks.md: ${file(SPEC_DOC_FILE.tasks)}`,
    `- .spec-state.json: ${file(SPEC_STATE_FILE)}`,
    "",
    "The idea:",
    p.idea.trim() || "(no description given; ask me what this spec is for)",
    "",
    "Begin with Phase 1 (requirements). I approve each document in the app before you move on.",
  ].join("\n");
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function createSpecs(deps: CreateSpecsDeps) {
  const log = deps.log ?? ((m: string) => console.warn(m));
  const secrets = deps.secrets ?? [];
  const store = new SpecStore({ file: deps.file, secrets, log });
  const runner = deps.runner;

  const nudge = (spec: Spec): void => {
    try {
      // The contract names the stream (SPEC_STREAM) but no event type of its
      // own: the `build`-shaped nudge carries the spec id + phase only (no
      // titles or text), and the page re-reads from this API on any frame.
      deps.broadcast(SPEC_STREAM, { type: "build", id: spec.id, status: spec.phase });
    } catch (err) {
      log(`[specs] stream nudge failed: ${(err as Error).message}`);
    }
  };

  /** Re-derive the phase; save + nudge when it moved. */
  function refresh(spec: Spec): Spec {
    const status = spec.buildId ? runner.store.get(spec.buildId)?.status : undefined;
    const phase = derivePhase(spec, status);
    if (phase === spec.phase) return spec;
    const next = store.update(spec.id, { phase }) ?? spec;
    nudge(next);
    return next;
  }

  function projectOf(spec: Spec): BuildProject | undefined {
    return runner.store.getProject(spec.projectId);
  }

  function detailOf(spec: Spec): SpecDetail {
    const project = projectOf(spec);
    const needs = specNeeds(spec.type);
    if (!project) return { spec, docs: {}, state: emptySpecState(), needs, dir: "" };
    return {
      spec,
      docs: readSpecDocs(project.repoPath, spec.name),
      state: readSpecState(project.repoPath, spec.name),
      needs,
      dir: specDirFor(project.repoPath, spec.name),
    };
  }

  function mustGet(id: string): Spec {
    const spec = store.get(id);
    if (!spec) throw new HttpError(404, "spec not found");
    return refresh(spec);
  }

  /** A chat send that did not start: its error text (redacted), for the response. */
  function chatError(r: ChatSendResult): string | undefined {
    if (r.status === 200) return undefined;
    const e = (r.body as { error?: unknown } | undefined)?.error;
    return redactString(typeof e === "string" ? e : `chat send failed (${r.status})`, { secrets });
  }

  /** The first engine whose preflight passes (only used when the project names none). */
  async function firstReadyEngine(): Promise<string | undefined> {
    const list = await runner.engineList();
    return list.find((e) => e.preflight.ok)?.id;
  }

  const fail = (res: Response, err: unknown): void => {
    const status = typeof (err as { status?: unknown }).status === "number" ? (err as { status: number }).status : 500;
    const message = redactString((err as Error)?.message ?? String(err), { secrets });
    if (status === 500) log(`[specs] ${message}`);
    const remedy = (err as { remedy?: unknown }).remedy;
    res.status(status).json({ error: message, ...(typeof remedy === "string" && remedy ? { remedy } : {}) });
  };
  const zodMsg = (err: z.ZodError) => err.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
  const h =
    (fn: (req: Request, res: Response) => unknown) =>
    async (req: Request, res: Response): Promise<void> => {
      try {
        await fn(req, res);
      } catch (err) {
        fail(res, err);
      }
    };
  const idOf = (req: Request): string => String(req.params["id"]);

  function registerApiRoutes(api: Router): void {
    api.get(
      "/specs",
      h((req, res) => {
        const projectId = typeof req.query["projectId"] === "string" ? (req.query["projectId"] as string) : undefined;
        const all = req.query["all"] === "1" || req.query["all"] === "true";
        const specs = store.list(projectId).map(refresh).filter((s) => all || s.phase !== "archived");
        res.json({ specs });
      }),
    );

    api.post(
      "/specs",
      h(async (req, res) => {
        const p = CreateSchema.safeParse(req.body ?? {});
        if (!p.success) throw new HttpError(400, zodMsg(p.error));
        const project = runner.store.getProject(p.data.projectId);
        if (!project) throw new HttpError(400, "unknown project");
        const type = p.data.type ?? "feature";
        const taken = store.namesIn(project.id);
        const name = uniqueName(slugify(p.data.title), taken, (n) => specDirExists(project.repoPath, n));
        const dir = ensureSpecDir(project.repoPath, name);
        const title = redactString(p.data.title, { secrets });
        const session = deps.createSession({ title: `Spec: ${title}`.slice(0, 200), agent: SPEC_AGENT_NAME, folder: project.repoPath });
        const spec = store.create({ projectId: project.id, name, title: p.data.title, type, idea: p.data.idea, sessionId: session.id });
        const sent = await deps.startChat({
          session: session.id,
          agent: SPEC_AGENT_NAME,
          content: seedMessage({ title: spec.title, type, idea: spec.idea, dir, repoPath: project.repoPath }),
        });
        const err = chatError(sent);
        if (err) log(`[specs] seed message for ${spec.id} was not sent: ${err}`);
        nudge(spec);
        res.status(201).json({ spec, detail: detailOf(spec), ...(err ? { chatError: err } : {}) });
      }),
    );

    api.get(
      "/specs/:id",
      h((req, res) => {
        res.json(detailOf(mustGet(idOf(req))));
      }),
    );

    api.post(
      "/specs/:id/approve",
      h((req, res) => {
        const spec = mustGet(idOf(req));
        const p = ApproveSchema.safeParse(req.body ?? {});
        if (!p.success) throw new HttpError(400, zodMsg(p.error));
        const { doc, approved } = p.data;
        if (!specNeeds(spec.type).includes(doc)) throw new HttpError(400, `a ${spec.type} spec has no ${doc} document`);
        if (spec.phase === "archived" || spec.phase === "building" || spec.phase === "done") {
          throw new HttpError(409, `the spec is ${spec.phase}; approvals can no longer change`);
        }
        const project = projectOf(spec);
        if (!project) throw new HttpError(409, "the spec's project no longer exists");
        if (approved && !specDocExists(project.repoPath, spec.name, doc)) {
          throw new HttpError(409, `${SPEC_DOC_FILE[doc]} does not exist yet`);
        }
        const updated = store.update(spec.id, { approved: { [doc]: approved } });
        if (!updated) throw new HttpError(404, "spec not found");
        const next = refresh(updated);
        nudge(next);
        res.json(detailOf(next));
      }),
    );

    api.post(
      "/specs/:id/answer",
      h(async (req, res) => {
        const spec = mustGet(idOf(req));
        const p = AnswerSchema.safeParse(req.body ?? {});
        if (!p.success) throw new HttpError(400, zodMsg(p.error));
        const project = projectOf(spec);
        if (!project) throw new HttpError(409, "the spec's project no longer exists");
        const state = readSpecState(project.repoPath, spec.name);
        const decision = state.decisions.find((d) => d.id === p.data.decisionId);
        if (!decision) throw new HttpError(404, "unknown decision");
        decision.answer = p.data.answer;
        writeSpecState(project.repoPath, spec.name, state);
        let err: string | undefined;
        if (spec.sessionId) {
          const sent = await deps.startChat({ session: spec.sessionId, content: `Decision ${decision.title}: ${p.data.answer}` });
          err = chatError(sent);
          if (err) log(`[specs] answer for ${spec.id} was recorded but not sent to the chat: ${err}`);
        }
        nudge(spec);
        res.json({ ...detailOf(spec), ...(err ? { chatError: err } : {}) });
      }),
    );

    api.post(
      "/specs/:id/build",
      h(async (req, res) => {
        const spec = mustGet(idOf(req));
        if (spec.phase !== "ready") throw new HttpError(409, `the spec is ${spec.phase}, not ready: approve every document first`);
        // Same order and wording as a self-build pass (backlog/selfbuild.ts):
        // kill switch first, then the pending-review cap BEFORE queueing, so
        // a full review queue never creates a build record.
        if (deps.killSwitch()) throw new KillSwitchError();
        const pending = runner.store.pendingReviewCount();
        if (pending >= runner.pendingReviewCap) {
          throw new BuildCapError(`pending-review cap reached (${pending}/${runner.pendingReviewCap}): review a build first`);
        }
        const project = projectOf(spec);
        if (!project) throw new HttpError(409, "the spec's project no longer exists");
        const tasks = readSpecDocs(project.repoPath, spec.name).tasks;
        if (tasks === undefined) throw new HttpError(409, `${SPEC_DOC_FILE.tasks} does not exist`);
        const dir = specDirFor(project.repoPath, spec.name);
        const description = `Spec folder: ${dir}\n\n${tasks}`;
        if (description.length > BUILD_DESCRIPTION_MAX) {
          throw new HttpError(409, `tasks.md is too long for one build (${description.length} of ${BUILD_DESCRIPTION_MAX} characters); shorten it or split the spec`);
        }
        const engine = project.engine ?? (await firstReadyEngine());
        if (!engine) throw new HttpError(503, "no build engine is ready: enable one in Settings, or choose one for this project");

        const build = runner.queue({ projectId: project.id, title: `Spec: ${spec.title}`.slice(0, 200), description, engine });
        let started: Awaited<ReturnType<BuildRunner["start"]>>;
        try {
          started = await runner.start(build.id);
        } catch (err) {
          // Refused start (preflight, another build running, kill switch
          // flipped): free the review slot this queued build would hold.
          try {
            runner.cancel(build.id);
          } catch {
            // Already settled by a concurrent path.
          }
          throw err;
        }
        void started.done.then(
          () => {
            const s = store.get(spec.id);
            if (s) nudge(refresh(s));
          },
          (err: unknown) => log(`[specs] build ${build.id} settled with an error: ${(err as Error).message}`),
        );
        const updated = store.update(spec.id, { buildId: build.id, phase: "building" }) ?? spec;
        nudge(updated);
        res.json({ spec: updated, build: started.build });
      }),
    );

    api.post(
      "/specs/:id/archive",
      h((req, res) => {
        const spec = store.update(idOf(req), { phase: "archived" });
        if (!spec) throw new HttpError(404, "spec not found");
        nudge(spec);
        res.json({ spec });
      }),
    );

    api.delete(
      "/specs/:id",
      h((req, res) => {
        const spec = store.get(idOf(req));
        if (!spec || !store.delete(spec.id)) throw new HttpError(404, "spec not found");
        nudge({ ...spec, phase: "archived" });
        res.status(204).end();
      }),
    );
  }

  return { store, registerApiRoutes, refresh, detailOf };
}
