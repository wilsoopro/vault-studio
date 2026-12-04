/**
 * server/evolve/api.ts — wire the evolve feature into the Express app.
 *
 * createEvolve() builds the durable store, the (reused) scheduler, a coalescing
 * run entry point, and the route registrar. Like lessons/observations, every
 * route sits on the token-gated /api router (no separate credential).
 *
 * The scheduler is the SAME `Scheduler` class the automations feature uses,
 * instantiated over the evolve store's `SchedulerStore<EvolveJob>` surface. It
 * is built here but NOT started (createApp builds singletons but never starts
 * background work; main()/the e2e boot call `.start()`), so unit tests that
 * build the app do not leak a ticking timer.
 *
 * Routes:
 *   GET    /evolve                      -> the evolve config (enabled/schedule/…)
 *   PUT    /evolve                      -> update the config (enable/disable, schedule)
 *   POST   /evolve/run                  -> manual "Evolve now" (returns the run summary)
 *   GET    /evolve/proposals            -> the staged proposals
 *   POST   /evolve/proposals/:id/accept -> PROMOTE a proposal (lesson -> live lesson, skill -> file;
 *                                           409 when a skill of that name already exists)
 *   POST   /evolve/proposals/:id/reject -> DISCARD a proposal
 *   GET    /skills                      -> review round 1: the skill files + manifest entries,
 *                                           each accepted / modified / unreviewed / missing
 *   DELETE /skills/:name                -> review round 1: remove the file and its manifest entry
 *
 * Accept is the ONLY path that writes a live lesson/skill, and it is strictly
 * human-triggered — a scheduled run only ever writes to staging.
 *
 * Learning-system design inspired by ECC (MIT, Affaan Mustafa); reimplemented
 * independently, no source copied. See the NOTICE file.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { type Router } from "express";
import { z } from "zod/v3";
import { ScheduleSchema, type EvolveProposal } from "../../shared/types.js";
import { parseCron } from "../../shared/cron.js";
import type { LessonStore } from "../lessons/store.js";
import type { ObservationStore } from "../observations/store.js";
import type { RedactOptions } from "../redact.js";
import { Scheduler } from "../automations/scheduler.js";
import { EvolveStore, EVOLVE_JOB_ID, type EvolveJob } from "./store.js";
import { runEvolve, type EvolveRunResult } from "./runner.js";
import { isValidSkillName, listSkills, recordAcceptedSkill, removeAcceptedSkill } from "./skills.js";
import { serverWrite } from "../builds/server-writes.js";
import { lexists } from "../fs-guard.js";

export interface CreateEvolveDeps {
  evolveFile: string;
  stagingDir: string;
  skillsDir: string;
  /**
   * Review round 1: the accepted-skills manifest. Accept records the skill's
   * name + sha256 here; only matching files are injected (server/evolve/skills.ts).
   */
  skillsManifestJson: string;
  /** The live lesson store — written ONLY on Accept (promotion), never by a run. */
  lessons: LessonStore;
  observations: ObservationStore;
  /** Extra literal secrets (e.g. the login token) to scrub from proposal text. */
  secrets?: string[];
  log?: (msg: string) => void;
  /**
   * OPTIONAL best-effort title refinement (e.g. an LLM summary). Omitted by
   * default, so the scheduled path is purely deterministic. When provided it is
   * still only ever used to refine a title and always falls back cleanly.
   */
  summarize?: (proposal: EvolveProposal) => Promise<string | undefined>;
  /** Phase 3 item 5: the global kill switch pauses the evolve SCHEDULE (a manual "Evolve now" still runs). */
  paused?: () => boolean;
}

export interface Evolve {
  store: EvolveStore;
  scheduler: Scheduler<EvolveJob>;
  /** Run one evolve pass (coalesced with any in-flight run). */
  runNow: () => Promise<EvolveRunResult>;
  registerApiRoutes: (api: Router) => void;
}

/** The editable config fields a client may PUT. */
const EvolveConfigInputSchema = z.object({
  enabled: z.boolean().optional(),
  llmSummary: z.boolean().optional(),
});

/**
 * A skill name is written as a file; keep it to a safe slug. Review round 2:
 * the result always passes the skills manifest's name rule (isValidSkillName:
 * starts with a letter or digit, at most 200 characters), so an Accept can
 * never write a file the manifest then refuses to record.
 */
function safeSkillName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[._-]+/, "")
    .slice(0, 200)
    .replace(/[._-]+$/, "");
  return slug || "skill";
}

export function createEvolve(deps: CreateEvolveDeps): Evolve {
  const redact: RedactOptions | undefined = deps.secrets ? { secrets: deps.secrets } : undefined;
  const store = new EvolveStore({
    file: deps.evolveFile,
    stagingDir: deps.stagingDir,
    ...(deps.secrets ? { secrets: deps.secrets } : {}),
    ...(deps.log ? { log: deps.log } : {}),
  });

  // Coalesce concurrent runs: a scheduled fire and a manual "Evolve now" that
  // overlap share the same in-flight promise, so staging is never written
  // twice for the same pass (and the run is idempotent anyway).
  let inFlight: Promise<EvolveRunResult> | undefined;
  function runNow(): Promise<EvolveRunResult> {
    if (inFlight) return inFlight;
    inFlight = runEvolve({
      store,
      observations: deps.observations,
      lessons: deps.lessons,
      ...(redact ? { redact } : {}),
      ...(deps.summarize ? { summarize: deps.summarize } : {}),
      ...(deps.log ? { log: deps.log } : {}),
    }).finally(() => {
      inFlight = undefined;
    });
    return inFlight;
  }

  const scheduler = new Scheduler<EvolveJob>({
    store,
    runJob: () => runNow().then(() => undefined),
    ...(deps.log ? { log: deps.log } : {}),
    ...(deps.paused ? { paused: deps.paused } : {}),
  });

  /**
   * Promote an accepted SKILL proposal to a live skill file. VS-M6: NEVER
   * overwrites — the body goes to a unique temp file which is then hard-linked
   * to the target, an atomic create-if-absent (EEXIST when a skill of that name
   * is already there, e.g. one the user has edited). The temp file is always
   * removed. Returns the target path, or `{ clash }` naming the existing file.
   */
  function writeSkillFile(proposal: EvolveProposal): { written: string } | { clash: string } {
    const name = safeSkillName(proposal.skillName ?? proposal.id);
    // Review round 2: validate before anything is written.
    if (!isValidSkillName(name)) throw new Error(`invalid skill name: ${JSON.stringify(name)}`);
    fs.mkdirSync(deps.skillsDir, { recursive: true });
    const target = path.join(deps.skillsDir, `${name}.md`);
    // Import my skills: an imported skill FOLDER of the same name is a clash too.
    if (lexists(path.join(deps.skillsDir, name))) return { clash: path.join(deps.skillsDir, name) };
    const content = proposal.body + "\n";
    const tmp = `${target}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, content, "utf8");
    try {
      // Recorded as a server write so a running self-build does not trip on it.
      serverWrite(target, () => fs.linkSync(tmp, target), { fromFile: tmp });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") return { clash: target };
      throw err;
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    // Review round 1: the human Accept is what makes a skill injectable. Record
    // the exact content accepted; a later edit (or a planted file) no longer
    // matches and is skipped at injection. Review round 2: if recording fails,
    // the file just linked is removed again, so a failed Accept leaves no
    // orphan skill file (and the name stays free).
    try {
      recordAcceptedSkill(deps.skillsManifestJson, name, content);
    } catch (err) {
      serverWrite(target, () => fs.rmSync(target, { force: true }), { absent: true });
      throw err;
    }
    return { written: target };
  }

  function registerApiRoutes(api: Router): void {
    api.get("/evolve", (_req, res) => {
      res.json({ config: store.getConfig(), proposalCount: store.listProposals().length });
    });

    api.put("/evolve", (req, res) => {
      const input = EvolveConfigInputSchema.safeParse(req.body ?? {});
      if (!input.success) {
        res.status(400).json({ error: input.error.message });
        return;
      }
      // A schedule change is optional; when present it is validated like a job's.
      const patch: { enabled?: boolean; llmSummary?: boolean; schedule?: ReturnType<typeof ScheduleSchema.parse> } = {
        ...(input.data.enabled !== undefined ? { enabled: input.data.enabled } : {}),
        ...(input.data.llmSummary !== undefined ? { llmSummary: input.data.llmSummary } : {}),
      };
      if (req.body?.schedule !== undefined) {
        const schedule = ScheduleSchema.safeParse(req.body.schedule);
        if (!schedule.success) {
          res.status(400).json({ error: `invalid schedule: ${schedule.error.message}` });
          return;
        }
        if (schedule.data.kind === "cron") {
          try {
            parseCron(schedule.data.expr);
          } catch (err) {
            res.status(400).json({ error: (err as Error).message });
            return;
          }
        }
        patch.schedule = schedule.data;
      }
      const config = store.setConfig(patch);
      // Re-seed the next fire from now so an enable/schedule change takes effect
      // cleanly (and a disable stops firing).
      scheduler.invalidate(EVOLVE_JOB_ID);
      res.json({ config });
    });

    api.post("/evolve/run", async (_req, res) => {
      try {
        const result = await runNow();
        res.json({ result });
      } catch (err) {
        res.status(500).json({ error: `evolve run failed: ${(err as Error).message}` });
      }
    });

    api.get("/evolve/proposals", (_req, res) => {
      res.json({ proposals: store.listProposals() });
    });

    api.post("/evolve/proposals/:id/accept", (req, res) => {
      const proposal = store.getProposal(req.params.id);
      if (!proposal) {
        res.status(404).json({ error: "unknown proposal" });
        return;
      }
      if (proposal.kind === "lesson") {
        // PROMOTE to a live lesson. This is the ONLY place a run's output reaches
        // the live lesson store, and it is strictly human-triggered.
        const lesson = deps.lessons.create({
          trigger: proposal.trigger,
          action: proposal.action,
          negative: proposal.negative,
          scope: proposal.scope,
          ...(proposal.agent ? { agent: proposal.agent } : {}),
          source: "observation",
          confidence: proposal.suggestedConfidence,
        });
        store.deleteProposal(proposal.id);
        res.json({ ok: true, kind: "lesson", lesson });
        return;
      }
      // Skill proposal: promote to a live skill file. VS-M6: from the next chat
      // turn it is added to the system prompt (server/evolve/skills.ts). A name
      // that is already taken is a 409; the proposal stays in staging so the
      // user can reject it or remove the existing skill first.
      const result = (() => {
        try {
          return writeSkillFile(proposal);
        } catch (err) {
          return { error: (err as Error).message };
        }
      })();
      if ("error" in result) {
        deps.log?.(`[evolve] accepting skill proposal ${proposal.id} failed (${result.error}).`);
        res.status(500).json({ error: `could not save the skill: ${result.error}` });
        return;
      }
      if ("clash" in result) {
        const file = path.basename(result.clash);
        res.status(409).json({
          error:
            `a skill named "${file}" already exists; reject this proposal, or remove the existing skill ` +
            `under Accepted skills in the Evolve tab first`,
          skill: file,
        });
        return;
      }
      store.deleteProposal(proposal.id);
      res.json({ ok: true, kind: "skill", skill: path.basename(result.written) });
    });

    api.post("/evolve/proposals/:id/reject", (req, res) => {
      const proposal = store.getProposal(req.params.id);
      if (!proposal) {
        res.status(404).json({ error: "unknown proposal" });
        return;
      }
      res.json({ ok: store.deleteProposal(proposal.id) });
    });

    // Review round 1: the Accepted skills list. Every .md file in skills/ and
    // every manifest entry, with whether it is actually injected.
    api.get("/skills", (_req, res) => {
      res.json({ skills: listSkills(deps.skillsDir, deps.skillsManifestJson, deps.log ? { log: deps.log } : {}) });
    });

    // Review round 1: Remove a skill (any status): deletes skills/<name>.md and
    // its manifest entry, so it leaves the next prompt and its name is free.
    api.delete("/skills/:name", (req, res) => {
      let removed: boolean;
      try {
        removed = removeAcceptedSkill(deps.skillsDir, deps.skillsManifestJson, req.params.name);
      } catch (err) {
        res.status(400).json({ error: (err as Error).message });
        return;
      }
      if (!removed) {
        res.status(404).json({ error: "unknown skill" });
        return;
      }
      res.json({ ok: true });
    });
  }

  return { store, scheduler, runNow, registerApiRoutes };
}
