/**
 * server/backlog/api.ts — wire the self-build loop into the app (phase 3,
 * item 5): the backlog store, project templates, the self-build pass the
 * `self-build` automation job calls, and the global kill switch.
 *
 *   GET    /backlog?projectId=            items in pick order
 *   POST   /backlog                       {projectId,title,description?,priority?}
 *   PUT    /backlog/:id                   {title?,description?,priority?,status?: queued|done|dropped}
 *   DELETE /backlog/:id
 *   POST   /backlog/from-evolve/:id       accept a staged evolve suggestion as an item {projectId,priority?}
 *   GET    /backlog/templates             built-in project templates ("Vault Studio itself")
 *   POST   /backlog/templates/:id/register {repoPath,baseBranch?,engine?} -> project + seeded items
 *   GET    /kill-switch                   {engaged}
 *   POST   /kill-switch                   {engaged: boolean}  (persisted as config.killSwitch)
 *
 * Every route sits on the token-gated /api router. Nothing here accepts a
 * build: the self-build pass only queues + starts one.
 */
import type { Request, Response, Router } from "express";
import { z } from "zod/v3";
import { BACKLOG_PRIORITY_MAX, BACKLOG_PRIORITY_MIN, type Config, type EvolveProposal } from "../../shared/types.js";
import { redactString } from "../redact.js";
import type { BuildRunner } from "../builds/runner.js";
import { BacklogStore } from "./store.js";
import { runSelfBuildPass, type SelfBuildOutcome } from "./selfbuild.js";
import { PROJECT_TEMPLATES, getTemplate } from "./templates.js";

export interface CreateBacklogDeps {
  file: string;
  runner: BuildRunner;
  /** The live config: `killSwitch` is read on every check and updated in place. */
  config: Config;
  /** Persist the kill-switch flag (index.ts writes config.json without any API key). */
  persistKillSwitch: (engaged: boolean) => void;
  /** Staged evolve proposals (read + delete only). */
  evolve: { getProposal: (id: string) => EvolveProposal | undefined; deleteProposal: (id: string) => boolean };
  secrets?: string[];
  log?: (msg: string) => void;
}

const Priority = z.number().int().min(BACKLOG_PRIORITY_MIN).max(BACKLOG_PRIORITY_MAX);
const CreateSchema = z.object({
  projectId: z.string().min(1),
  title: z.string().trim().min(1).max(200),
  description: z.string().max(20_000).optional(),
  priority: Priority.optional(),
});
const UpdateSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(20_000).optional(),
    priority: Priority.optional(),
    // "started" is set only by a self-build pass, never by hand.
    status: z.enum(["queued", "done", "dropped"]).optional(),
  })
  .strict();
const FromEvolveSchema = z.object({ projectId: z.string().min(1), priority: Priority.optional() });
const RegisterSchema = z.object({
  repoPath: z.string().min(1),
  baseBranch: z.string().min(1).optional(),
  engine: z.string().min(1).optional(),
});

export function createBacklog(deps: CreateBacklogDeps) {
  const log = deps.log ?? ((m: string) => console.warn(m));
  const secrets = deps.secrets ?? [];
  const store = new BacklogStore({ file: deps.file, secrets, log });
  const killSwitch = (): boolean => deps.config.killSwitch === true;

  /** One self-build pass, mapped to an automation run outcome. */
  async function selfBuild(projectId: string): Promise<{ status: "ok" | "error" | "skipped"; error?: string; buildId?: string }> {
    const out: SelfBuildOutcome = await runSelfBuildPass({ backlog: store, runner: deps.runner, killSwitch }, projectId);
    if (out.status === "started") {
      // The build continues in the background; its outcome lands on the build record.
      void out.done.catch((err: unknown) => log(`[backlog] self-build ${out.buildId} settled with an error: ${(err as Error).message}`));
      return { status: "ok", buildId: out.buildId };
    }
    if (out.status === "skipped") return { status: "skipped", error: out.reason };
    return { status: "error", error: redactString(out.error, { secrets }), ...(out.buildId ? { buildId: out.buildId } : {}) };
  }

  const fail = (res: Response, status: number, error: string) => res.status(status).json({ error: redactString(error, { secrets }) });
  const zodMsg = (err: z.ZodError) => err.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");

  function registerApiRoutes(api: Router): void {
    api.get("/backlog", (req: Request, res: Response) => {
      const projectId = typeof req.query["projectId"] === "string" ? (req.query["projectId"] as string) : undefined;
      res.json({ items: store.list(projectId) });
    });

    api.post("/backlog", (req, res) => {
      const p = CreateSchema.safeParse(req.body ?? {});
      if (!p.success) return fail(res, 400, zodMsg(p.error));
      if (!deps.runner.store.getProject(p.data.projectId)) return fail(res, 400, `unknown build project "${p.data.projectId}"`);
      const item = store.create({
        projectId: p.data.projectId,
        title: p.data.title,
        ...(p.data.description !== undefined ? { description: p.data.description } : {}),
        ...(p.data.priority !== undefined ? { priority: p.data.priority } : {}),
      });
      res.status(201).json({ item });
    });

    // Static sub-paths before /backlog/:id.
    api.get("/backlog/templates", (_req, res) => res.json({ templates: PROJECT_TEMPLATES }));

    api.post("/backlog/templates/:id/register", async (req, res) => {
      const t = getTemplate(String(req.params.id));
      if (!t) return fail(res, 404, "unknown template");
      const p = RegisterSchema.safeParse(req.body ?? {});
      if (!p.success) return fail(res, 400, zodMsg(p.error));
      try {
        // The runner validates the path (absolute, git toplevel, under a
        // workspace root), the base branch, the argv denylist and the engine.
        const project = await deps.runner.saveProject({
          id: t.id,
          name: t.name,
          repoPath: p.data.repoPath,
          baseBranch: p.data.baseBranch ?? t.defaults.baseBranch,
          verify: t.defaults.verify,
          ...(t.defaults.setup ? { setup: t.defaults.setup } : {}),
          verifyTimeoutSec: t.defaults.verifyTimeoutSec,
          allowedPaths: t.defaults.allowedPaths,
          engine: p.data.engine ?? t.defaults.engine,
        });
        // Seed once: an item with the same title already in this project is not re-added.
        const existing = new Set(store.list(t.id).map((i) => i.title));
        const items = t.seed
          .filter((s) => !existing.has(s.title))
          .map((s) => store.create({ projectId: t.id, title: s.title, description: s.description, priority: s.priority, source: "template" }));
        res.status(201).json({ project, items });
      } catch (err) {
        const status = typeof (err as { status?: unknown }).status === "number" ? (err as { status: number }).status : 500;
        fail(res, status, (err as Error).message);
      }
    });

    api.post("/backlog/from-evolve/:id", (req, res) => {
      const p = FromEvolveSchema.safeParse(req.body ?? {});
      if (!p.success) return fail(res, 400, zodMsg(p.error));
      if (!deps.runner.store.getProject(p.data.projectId)) return fail(res, 400, `unknown build project "${p.data.projectId}"`);
      const proposal = deps.evolve.getProposal(String(req.params.id));
      if (!proposal) return fail(res, 404, "unknown proposal");
      const title = (proposal.title || proposal.skillName || proposal.trigger || "Evolve suggestion").slice(0, 200);
      const description =
        proposal.kind === "skill"
          ? proposal.body
          : [proposal.trigger && `When: ${proposal.trigger}`, proposal.action && `${proposal.negative ? "Avoid" : "Do"}: ${proposal.action}`].filter(Boolean).join("\n");
      const item = store.create({
        projectId: p.data.projectId,
        title,
        description,
        ...(p.data.priority !== undefined ? { priority: p.data.priority } : {}),
        source: "evolve",
        evolveProposalId: proposal.id,
      });
      // Accepted into the backlog: it leaves staging (a human made this call).
      deps.evolve.deleteProposal(proposal.id);
      res.status(201).json({ item });
    });

    api.put("/backlog/:id", (req, res) => {
      const p = UpdateSchema.safeParse(req.body ?? {});
      if (!p.success) return fail(res, 400, zodMsg(p.error));
      const item = store.update(String(req.params.id), p.data);
      if (!item) return fail(res, 404, "backlog item not found");
      res.json({ item });
    });

    api.delete("/backlog/:id", (req, res) => {
      const ok = store.delete(String(req.params.id));
      if (!ok) return fail(res, 404, "backlog item not found");
      res.json({ ok: true });
    });

    api.get("/kill-switch", (_req, res) => res.json({ engaged: killSwitch() }));

    api.post("/kill-switch", (req, res) => {
      const engaged = (req.body as { engaged?: unknown } | undefined)?.engaged;
      if (typeof engaged !== "boolean") return fail(res, 400, "engaged must be a boolean");
      try {
        deps.persistKillSwitch(engaged);
        deps.config.killSwitch = engaged;
        // Fix round F1 (m4): "pause everything" includes the build that is
        // already running — it is cancelled (state cancelled) with this reason
        // on its record, instead of being left to finish unattended.
        const cancelled = engaged ? deps.runner.cancelActive("the kill switch was engaged") : [];
        log(
          `[backlog] kill switch ${engaged ? "ENGAGED: automations paused, new builds refused" : "released"}` +
            (cancelled.length > 0 ? `; cancelled running build(s) ${cancelled.join(", ")}` : ""),
        );
        res.json({ engaged, ...(engaged ? { cancelled } : {}) });
      } catch (err) {
        fail(res, 500, (err as Error).message);
      }
    });
  }

  return { store, killSwitch, selfBuild, registerApiRoutes };
}
