/**
 * server/lessons/api.ts — wire the lesson store into the Express app.
 *
 * createLessons() builds the durable store and exposes registerApiRoutes(api),
 * which mounts the lesson CRUD + confirm/contradict + injectable-list routes on
 * the token-gated /api router (so every lesson route reuses the SAME auth as the
 * rest of the API — there is no separate credential here, unlike webhooks).
 *
 * The store redacts lesson text on write; the login token is passed in as an
 * extra literal secret so it is scrubbed if it ever appears in a lesson.
 */
import { type Router } from "express";
import { z } from "zod/v3";
import {
  LessonScopeSchema,
  LessonSourceSchema,
  LESSON_TRIGGER_MAX_LEN,
  LESSON_ACTION_MAX_LEN,
  type Observation,
} from "../../shared/types.js";
import { LessonStore } from "./store.js";
import { LessonApplicationStore } from "./applications.js";
import { computeLessonHealth } from "./health.js";
import { validateLessonImport } from "./transfer.js";

export interface CreateLessonsDeps {
  lessonsFile: string;
  /** Item 6: the lesson-application log file (one line per applied lesson). */
  applicationsFile: string;
  /**
   * Item 6: the observation log, read (newest-first) to correlate a lesson's
   * applications with the user corrections that followed them in the same
   * session. Only `list` is required, so tests can pass a stub.
   */
  observations: { list(limit?: number): Observation[] };
  /** Extra literal secrets (e.g. the login token) to scrub from lesson text. */
  secrets?: string[];
  log?: (msg: string) => void;
}

export interface Lessons {
  store: LessonStore;
  /** Item 6: the lesson-application log the store writes to via `markApplied`. */
  applications: LessonApplicationStore;
  registerApiRoutes: (api: Router) => void;
}

/** How many of the most recent applications/observations the health read scans. */
const HEALTH_SCAN_LIMIT = 5000;

/** Create input: trigger + action are required; the rest default in the store. */
const CreateInputSchema = z.object({
  trigger: z.string().min(1).max(LESSON_TRIGGER_MAX_LEN),
  action: z.string().min(1).max(LESSON_ACTION_MAX_LEN),
  negative: z.boolean().optional(),
  scope: LessonScopeSchema.optional(),
  agent: z.string().optional(),
  source: LessonSourceSchema.optional(),
  confidence: z.number().min(0).max(1).optional(),
});

/** Edit input: every field optional (identity/confidence are store-owned). */
const UpdateInputSchema = z.object({
  trigger: z.string().min(1).max(LESSON_TRIGGER_MAX_LEN).optional(),
  action: z.string().min(1).max(LESSON_ACTION_MAX_LEN).optional(),
  negative: z.boolean().optional(),
  scope: LessonScopeSchema.optional(),
  agent: z.string().optional(),
});

export function createLessons(deps: CreateLessonsDeps): Lessons {
  const applications = new LessonApplicationStore(deps.applicationsFile, {
    ...(deps.log ? { log: deps.log } : {}),
  });
  const store = new LessonStore(deps.lessonsFile, {
    applications,
    ...(deps.secrets ? { secrets: deps.secrets } : {}),
    ...(deps.log ? { log: deps.log } : {}),
  });

  function registerApiRoutes(api: Router): void {
    api.get("/lessons", (_req, res) => res.json({ lessons: store.list() }));

    // The lessons eligible for re-injection (active, confidence >= threshold).
    api.get("/lessons/injectable", (_req, res) => res.json({ lessons: store.injectable() }));

    // Item 6: per-lesson DERIVED health (applied count, helped/hurt, stale flag,
    // health score, needs-review). Computed on read from the lesson views, the
    // application log and the recent observations — nothing new is persisted.
    api.get("/lessons/health", (_req, res) => {
      const health = computeLessonHealth(
        store.list(),
        applications.list(HEALTH_SCAN_LIMIT),
        deps.observations.list(HEALTH_SCAN_LIMIT),
      );
      res.json({ health });
    });

    // Item 7: export all lessons as a schema-versioned, REDACTED JSON document.
    // Reuses the store's own redactor (defence in depth over the on-write
    // redaction), so no secret can leave in an export.
    api.get("/lessons/export", (_req, res) => res.json(store.exportDocument()));

    // Item 7: import lessons from an export document. The payload is UNTRUSTED,
    // so it is validated first (malformed / wrong-version / oversized → 400);
    // only a well-formed, in-size export reaches the store, which de-dups by
    // trigger+action and starts each imported lesson at a lowered confidence
    // with source "import".
    // VS-M3: imported lessons arrive PENDING review (never injected until the
    // user activates them), and `?dryRun=1` returns the same preview without
    // writing anything, so the UI can show it and ask for confirmation first.
    api.post("/lessons/import", (req, res) => {
      const check = validateLessonImport(req.body ?? {});
      if (!check.ok) {
        res.status(400).json({ error: check.error });
        return;
      }
      const dryRun = req.query.dryRun === "1" || req.query.dryRun === "true";
      res.json(store.importLessons(check.data.lessons, Date.now(), { dryRun }));
    });

    // VS-M3: activate every pending (imported, unreviewed) lesson at once. The
    // path has no id segment, so it cannot collide with `/lessons/:id/...`.
    api.post("/lessons/activate-pending", (_req, res) => {
      res.json({ lessons: store.activatePending() });
    });

    // VS-M3: activate one reviewed import so it becomes eligible for injection.
    api.post("/lessons/:id/activate", (req, res) => {
      const lesson = store.activate(req.params.id);
      if (!lesson) {
        res.status(404).json({ error: "unknown lesson" });
        return;
      }
      res.json({ lesson });
    });

    api.post("/lessons", (req, res) => {
      const input = CreateInputSchema.safeParse(req.body ?? {});
      if (!input.success) {
        res.status(400).json({ error: input.error.message });
        return;
      }
      res.json({ lesson: store.create(input.data) });
    });

    api.put("/lessons/:id", (req, res) => {
      const input = UpdateInputSchema.safeParse(req.body ?? {});
      if (!input.success) {
        res.status(400).json({ error: input.error.message });
        return;
      }
      const lesson = store.update(req.params.id, input.data);
      if (!lesson) {
        res.status(404).json({ error: "unknown lesson" });
        return;
      }
      res.json({ lesson });
    });

    api.post("/lessons/:id/confirm", (req, res) => {
      const lesson = store.confirm(req.params.id);
      if (!lesson) {
        res.status(404).json({ error: "unknown lesson" });
        return;
      }
      res.json({ lesson });
    });

    api.post("/lessons/:id/contradict", (req, res) => {
      const lesson = store.contradict(req.params.id);
      if (!lesson) {
        res.status(404).json({ error: "unknown lesson" });
        return;
      }
      res.json({ lesson });
    });

    api.delete("/lessons/:id", (req, res) => {
      res.json({ ok: store.delete(req.params.id) });
    });
  }

  return { store, applications, registerApiRoutes };
}
