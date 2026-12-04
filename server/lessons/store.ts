/**
 * server/lessons/store.ts — durable storage for learned lessons.
 *
 * All lessons live in ONE file, `<dataHome>/lessons.json`, alongside config and
 * sessions, so they survive a restart. The file is project-scoped (one data
 * home per project today). Writes are atomic: the whole document is serialised
 * to a per-process uniquely-named temp file and renamed over the target, so a
 * reader never sees a half-written file and two writers cannot collide on the
 * temp name. A document that fails to parse is moved aside to
 * `lessons.json.corrupt-<timestamp>` before anything can overwrite it.
 *
 * Secrets never reach disk: a lesson's `trigger`/`action` text is run through
 * the shared redactor (server/redact.ts) on every write.
 *
 * Scoring + decay (the non-obvious bit):
 *  - `confidence` is persisted as its value at the LAST evidence event
 *    (create / confirm / contradict), together with `updatedAt`.
 *  - Time decay is computed FORWARD from `updatedAt` whenever a lesson is read
 *    (`effectiveConfidence`), so ageing never requires a write and is never
 *    double-counted (a settle would move `updatedAt` and re-anchor the decay).
 *  - A confirm/contradict first settles decay to `now`, then applies its delta,
 *    then re-anchors `updatedAt = now`. An edit (`update`) settles decay the
 *    same way before re-anchoring, with no delta (VS-M4).
 *  - `status` is DERIVED: a lesson whose effective confidence is below
 *    LESSON_CONFIDENCE_MIN is dormant and never injected; otherwise active.
 *
 * Import review (VS-M3): an imported lesson comes from someone else's file, so
 * it lands `pendingReview: true` (status "pending") and is NEVER injectable
 * until the user activates it. A pending lesson does not decay (it has never
 * been in use, so time without evidence means nothing yet); activation starts
 * its decay clock. A dry-run import computes the same result without writing.
 * Lesson text is length-capped on create, edit and import.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod/v3";
import {
  LessonSchema,
  LessonScopeSchema,
  LessonSourceSchema,
  LessonExportSchema,
  LessonExportEntrySchema,
  LESSON_CONFIDENCE_MIN,
  LESSON_CONFIDENCE_MAX,
  LESSON_EXPORT_SCHEMA,
  LESSON_EXPORT_VERSION,
  LESSON_IMPORT_MAX_CONFIDENCE,
  LESSON_TRIGGER_MAX_LEN,
  LESSON_ACTION_MAX_LEN,
  type Lesson,
  type LessonExport,
  type LessonExportEntry,
  type LessonImportResult,
  type LessonStatus,
} from "../../shared/types.js";
import { redactString, type RedactOptions } from "../redact.js";
import { serverWrite } from "../builds/server-writes.js";

/** Confidence gained per confirmation. */
export const LESSON_CONFIRM_DELTA = 0.1;
/** Confidence lost per correction/contradiction (a correction weighs more than
 * a confirmation, so a wrong lesson falls out of use faster than a right one
 * climbs). */
export const LESSON_CONTRADICT_DELTA = 0.2;
/** Confidence lost per day a lesson goes without new evidence. */
export const LESSON_DECAY_PER_DAY = 0.01;
/** Default confidence for a new lesson when the caller does not specify one. */
export const LESSON_DEFAULT_CONFIDENCE = 0.5;

const DAY_MS = 86_400_000;

/** The editable fields a caller supplies to create a lesson. */
export const LessonCreateSchema = z.object({
  trigger: z.string().max(LESSON_TRIGGER_MAX_LEN),
  action: z.string().max(LESSON_ACTION_MAX_LEN),
  negative: z.boolean().optional(),
  scope: LessonScopeSchema.optional(),
  agent: z.string().optional(),
  source: LessonSourceSchema.optional(),
  confidence: z.number().optional(),
});
export type LessonCreate = z.infer<typeof LessonCreateSchema>;

/** The fields an edit may change (identity, confidence and evidence are owned
 * by the store, not the editor). */
export const LessonUpdateSchema = z.object({
  trigger: z.string().max(LESSON_TRIGGER_MAX_LEN).optional(),
  action: z.string().max(LESSON_ACTION_MAX_LEN).optional(),
  negative: z.boolean().optional(),
  scope: LessonScopeSchema.optional(),
  agent: z.string().optional(),
});
export type LessonUpdate = z.infer<typeof LessonUpdateSchema>;

/**
 * The lessons document version this build writes. Version 2 (VS-M3) adds the
 * per-lesson `pendingReview` flag; a version-1 document is migrated on read by
 * the schema default (`pendingReview: false`), so every existing lesson stays
 * as it was, and the next write stamps version 2.
 */
export const LESSONS_DOCUMENT_VERSION = 2;

/** The whole lessons document. Tolerant of absence so a fresh home just works. */
const DocumentSchema = z.object({
  version: z.number().default(LESSONS_DOCUMENT_VERSION),
  lessons: z.array(LessonSchema).default([]),
});
type Document = z.infer<typeof DocumentSchema>;

/** Options for `importLessons`. */
export interface LessonImportOptions {
  /** VS-M3: compute the preview only; nothing is written. */
  dryRun?: boolean;
}

/** Does an entry's text fit the per-field caps (VS-M3)? */
function fitsCaps(trigger: string, action: string): boolean {
  return trigger.length <= LESSON_TRIGGER_MAX_LEN && action.length <= LESSON_ACTION_MAX_LEN;
}

/** Clamp a confidence value into [0, LESSON_CONFIDENCE_MAX]. */
function capCeiling(v: number): number {
  return Math.max(0, Math.min(LESSON_CONFIDENCE_MAX, v));
}

/** Clamp a NEW/edited lesson's confidence into the active band [MIN, MAX]. */
function clampBand(v: number): number {
  return Math.max(LESSON_CONFIDENCE_MIN, Math.min(LESSON_CONFIDENCE_MAX, v));
}

/** The injection state implied by an effective confidence value. */
function statusFor(confidence: number): LessonStatus {
  return confidence < LESSON_CONFIDENCE_MIN ? "dormant" : "active";
}

/**
 * The identity used to de-duplicate on import: a lesson's trigger + action
 * (trimmed). Two lessons with the same trigger and action are the "same" rule,
 * so an import never creates a second copy of one the store already holds (nor
 * two copies from one file). The NUL separator keeps "ab"+"c" distinct from
 * "a"+"bc".
 */
function dedupKey(trigger: string, action: string): string {
  return `${trigger.trim()}\u0000${action.trim()}`;
}

export interface LessonStoreOptions {
  log?: (msg: string) => void;
  /** Extra literal secrets (e.g. the login token) to scrub from lesson text. */
  secrets?: string[];
  /**
   * Item 6: an optional sink for the lesson-application log. When set AND a
   * session is passed to `markApplied`, each applied lesson is recorded as one
   * application row (lessonId + session + ts) so the health evaluator can later
   * attribute same-session corrections to it. The sink is non-throwing by
   * contract (LessonApplicationStore.record), so it never affects a chat turn.
   */
  applications?: { record(input: { lessonId: string; session: string; turn?: number }, now?: number): unknown };
}

export class LessonStore {
  private file: string;
  private doc: Document;
  private log: (msg: string) => void;
  private redactOpts: RedactOptions;
  private applications?: LessonStoreOptions["applications"];

  constructor(file: string, opts: LessonStoreOptions = {}) {
    this.file = file;
    this.log = opts.log ?? ((msg) => console.warn(msg));
    this.redactOpts = opts.secrets ? { secrets: opts.secrets } : {};
    if (opts.applications) this.applications = opts.applications;
    this.doc = this.read();
  }

  /** Read + validate the document, returning empty defaults if absent/corrupt. */
  private read(): Document {
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return DocumentSchema.parse({});
      throw err;
    }
    try {
      return DocumentSchema.parse(JSON.parse(raw));
    } catch (err) {
      // A corrupt file must survive for recovery: move it aside BEFORE the next
      // write can rename a fresh document over it (same guard as the automations
      // store).
      this.quarantineCorrupt((err as Error).message);
      return DocumentSchema.parse({});
    }
  }

  /** Rename a corrupt lessons file to `<file>.corrupt-<timestamp>` (logged). */
  private quarantineCorrupt(reason: string): void {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const aside = `${this.file}.corrupt-${stamp}`;
    try {
      fs.renameSync(this.file, aside);
      this.log(`[lessons] ${this.file} is corrupt (${reason}); moved it to ${aside} and starting empty.`);
    } catch (renameErr) {
      try {
        fs.copyFileSync(this.file, aside);
        this.log(`[lessons] ${this.file} is corrupt (${reason}); copied it to ${aside} (rename failed: ${(renameErr as Error).message}).`);
      } catch (copyErr) {
        this.log(`[lessons] ${this.file} is corrupt (${reason}) and could not be preserved (${(copyErr as Error).message}); it will be overwritten on the next write.`);
      }
    }
  }

  /** Atomically persist the current document. */
  private write(): void {
    this.doc.version = LESSONS_DOCUMENT_VERSION;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.doc, null, 2) + "\n", "utf8");
    // Review round 2: recorded as a SERVER write, so a self-build running at
    // the same time is not failed by its own tamper guard for it.
    serverWrite(this.file, () => fs.renameSync(tmp, this.file), { fromFile: tmp });
  }

  /**
   * Confidence after time decay as of `now`: the stored value minus the decay
   * accrued since the last evidence event. Never below 0, never above the
   * ceiling. This is the authoritative value for display and injection.
   */
  private effectiveConfidence(lesson: Lesson, now: number): number {
    // VS-M3: a pending (unreviewed import) lesson is not in use, so it does not
    // age; its decay clock starts when the user activates it.
    if (lesson.pendingReview) return capCeiling(lesson.confidence);
    const days = Math.max(0, (now - lesson.updatedAt) / DAY_MS);
    return capCeiling(lesson.confidence - LESSON_DECAY_PER_DAY * days);
  }

  /** A stored lesson rendered with decay applied and status recomputed. */
  private view(lesson: Lesson, now: number): Lesson {
    const confidence = Math.round(this.effectiveConfidence(lesson, now) * 1e4) / 1e4;
    return { ...lesson, confidence, status: lesson.pendingReview ? "pending" : statusFor(confidence) };
  }

  /** All lessons, decay applied as of `now` (newest first). */
  list(now: number = Date.now()): Lesson[] {
    return this.doc.lessons
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((l) => this.view(l, now));
  }

  /** One lesson by id, decay applied, or undefined. */
  get(id: string, now: number = Date.now()): Lesson | undefined {
    const l = this.doc.lessons.find((x) => x.id === id);
    return l ? this.view(l, now) : undefined;
  }

  /**
   * The lessons eligible for injection: active (effective confidence >= MIN).
   * Dormant and pending (unreviewed import, VS-M3) lessons are excluded.
   */
  injectable(now: number = Date.now()): Lesson[] {
    return this.list(now).filter((l) => l.status === "active");
  }

  /** Create a new lesson, redacting its text and clamping confidence to band. */
  create(input: LessonCreate, now: number = Date.now()): Lesson {
    const data = LessonCreateSchema.parse(input);
    const confidence = clampBand(data.confidence ?? LESSON_DEFAULT_CONFIDENCE);
    const lesson: Lesson = LessonSchema.parse({
      id: crypto.randomUUID(),
      trigger: redactString(data.trigger, this.redactOpts),
      action: redactString(data.action, this.redactOpts),
      negative: data.negative ?? false,
      scope: data.scope ?? "project",
      ...(data.agent ? { agent: data.agent } : {}),
      confidence,
      evidenceCount: 0,
      source: data.source ?? "manual",
      status: statusFor(confidence),
      createdAt: now,
      updatedAt: now,
    });
    this.doc.lessons.push(lesson);
    this.write();
    return this.view(lesson, now);
  }

  /**
   * Edit a lesson's text/scope (never its confidence). VS-M4: like a
   * confirm/contradict, the decay accrued so far is SETTLED into the stored
   * confidence before `updatedAt` moves to `now` — otherwise re-anchoring the
   * decay clock would erase that decay and an edit would revive a dormant
   * lesson. A pending import does not decay, so it stays as it was.
   */
  update(id: string, patch: LessonUpdate, now: number = Date.now()): Lesson | undefined {
    const idx = this.doc.lessons.findIndex((x) => x.id === id);
    if (idx < 0) return undefined;
    const data = LessonUpdateSchema.parse(patch);
    const existing = this.doc.lessons[idx]!;
    const confidence = this.effectiveConfidence(existing, now);
    const next: Lesson = LessonSchema.parse({
      ...existing,
      ...(data.trigger !== undefined ? { trigger: redactString(data.trigger, this.redactOpts) } : {}),
      ...(data.action !== undefined ? { action: redactString(data.action, this.redactOpts) } : {}),
      ...(data.negative !== undefined ? { negative: data.negative } : {}),
      ...(data.scope !== undefined ? { scope: data.scope } : {}),
      ...(data.agent !== undefined ? { agent: data.agent } : {}),
      confidence,
      status: existing.pendingReview ? "pending" : statusFor(confidence),
      updatedAt: now,
    });
    this.doc.lessons[idx] = next;
    this.write();
    return this.view(next, now);
  }

  /** Record a confirmation: settle decay to now, raise confidence (capped). */
  confirm(id: string, now: number = Date.now()): Lesson | undefined {
    return this.applyEvidence(id, LESSON_CONFIRM_DELTA, now);
  }

  /** Record a correction/contradiction: settle decay to now, lower confidence. */
  contradict(id: string, now: number = Date.now()): Lesson | undefined {
    return this.applyEvidence(id, -LESSON_CONTRADICT_DELTA, now);
  }

  /**
   * Apply a confidence delta on top of the decayed value, re-anchor the decay
   * clock (updatedAt = now), bump the evidence count, and persist. Returns the
   * decayed view (which is the just-written value, now being read at the same
   * instant, so decay is zero).
   */
  private applyEvidence(id: string, delta: number, now: number): Lesson | undefined {
    const idx = this.doc.lessons.findIndex((x) => x.id === id);
    if (idx < 0) return undefined;
    const existing = this.doc.lessons[idx]!;
    const settled = this.effectiveConfidence(existing, now);
    const confidence = capCeiling(settled + delta);
    const next: Lesson = LessonSchema.parse({
      ...existing,
      confidence,
      evidenceCount: existing.evidenceCount + 1,
      status: existing.pendingReview ? "pending" : statusFor(confidence),
      updatedAt: now,
    });
    this.doc.lessons[idx] = next;
    this.write();
    return this.view(next, now);
  }

  /**
   * Record that a set of lessons was re-injected into a prompt (item 3): bump
   * each named lesson's `appliedCount` by one and persist. Being applied is NOT
   * evidence, so this never changes confidence and never re-anchors the decay
   * clock (`updatedAt` is untouched). Unknown ids are ignored; an empty id list
   * writes nothing. Returns the decay-applied views of the lessons that were
   * bumped.
   *
   * Item 6: when `session` is given AND an applications sink was configured,
   * each lesson actually bumped is also recorded as one application row
   * (lessonId + session + ts) in the lesson-application log, so the health
   * evaluator can later attribute a same-session user correction to it. The
   * sink is non-throwing, so this never affects a chat turn; callers that do
   * not pass a session (e.g. the item-3 tests) log no applications. VS-M5:
   * `turn` (the 1-based user turn) is stored on each row so a later correction
   * of that turn hurts exactly these applications.
   */
  markApplied(ids: string[], now: number = Date.now(), session?: string, turn?: number): Lesson[] {
    if (ids.length === 0) return [];
    const wanted = new Set(ids);
    const applied: Lesson[] = [];
    for (let i = 0; i < this.doc.lessons.length; i++) {
      const l = this.doc.lessons[i]!;
      if (!wanted.has(l.id)) continue;
      const next = LessonSchema.parse({ ...l, appliedCount: l.appliedCount + 1 });
      this.doc.lessons[i] = next;
      applied.push(this.view(next, now));
    }
    if (applied.length > 0) {
      this.write();
      if (session && this.applications) {
        for (const l of applied) {
          this.applications.record({ lessonId: l.id, session, ...(turn !== undefined ? { turn } : {}) }, now);
        }
      }
    }
    return applied;
  }

  /**
   * Item 7: a schema-versioned, REDACTED export of the current lessons. Only the
   * portable, editable fields travel (identity, timestamps, evidence/applied
   * counts and the derived status are store-owned and re-created on import).
   * `trigger`/`action` are run through the redactor again here — the store
   * already redacts on write, so this is defence in depth: a secret that somehow
   * reached disk (a hand-edited lessons.json, a pre-redactor record) still never
   * leaves in an export. `confidence` is the decay-applied value (what the UI
   * shows), which the import path then lowers further.
   */
  exportDocument(now: number = Date.now()): LessonExport {
    const lessons: LessonExportEntry[] = this.list(now).map((l) =>
      LessonExportEntrySchema.parse({
        trigger: redactString(l.trigger, this.redactOpts),
        action: redactString(l.action, this.redactOpts),
        negative: l.negative,
        scope: l.scope,
        ...(l.agent ? { agent: l.agent } : {}),
        confidence: l.confidence,
        source: l.source,
      }),
    );
    return LessonExportSchema.parse({
      schema: LESSON_EXPORT_SCHEMA,
      version: LESSON_EXPORT_VERSION,
      exportedAt: now,
      lessons,
    });
  }

  /**
   * Item 7: import lessons from a (pre-validated) export. Every entry is:
   *  - re-redacted (so an imported secret never reaches disk, same as create);
   *  - DE-DUPLICATED by trigger+action, against both the lessons already stored
   *    AND the entries earlier in this same batch — a round-trip of a store's
   *    own export therefore creates nothing;
   *  - started at a LOWERED confidence `min(original, LESSON_IMPORT_MAX_CONFIDENCE)`,
   *    then clamped into the active band, and tagged `source: "import"` so a
   *    shared lesson is visibly distinct and has to earn trust here via
   *    confirmation rather than arriving pre-trusted;
   *  - VS-M3: created PENDING review — never injected until `activate`;
   *  - VS-M3: refused (counted in `rejected`) when a field is over its cap.
   * Returns the counts and the created lessons (decay-applied views). Writes
   * once, only if at least one lesson was actually created and this is not a
   * dry run; a dry run returns the same preview and leaves the file untouched.
   */
  importLessons(
    entries: LessonExportEntry[],
    now: number = Date.now(),
    opts: LessonImportOptions = {},
  ): LessonImportResult {
    const dryRun = opts.dryRun === true;
    const seen = new Set(this.doc.lessons.map((l) => dedupKey(l.trigger, l.action)));
    const created: Lesson[] = [];
    let skipped = 0;
    let rejected = 0;
    for (const raw of entries) {
      const e = LessonExportEntrySchema.parse(raw);
      if (!fitsCaps(e.trigger, e.action)) {
        rejected++;
        continue;
      }
      const trigger = redactString(e.trigger, this.redactOpts);
      const action = redactString(e.action, this.redactOpts);
      const key = dedupKey(trigger, action);
      if (seen.has(key)) {
        skipped++;
        continue;
      }
      seen.add(key);
      const confidence = clampBand(Math.min(e.confidence, LESSON_IMPORT_MAX_CONFIDENCE));
      const lesson: Lesson = LessonSchema.parse({
        id: crypto.randomUUID(),
        trigger,
        action,
        negative: e.negative,
        scope: e.scope,
        ...(e.agent ? { agent: e.agent } : {}),
        confidence,
        evidenceCount: 0,
        appliedCount: 0,
        source: "import",
        status: "pending",
        pendingReview: true,
        createdAt: now,
        updatedAt: now,
      });
      created.push(lesson);
    }
    if (!dryRun && created.length > 0) {
      this.doc.lessons.push(...created);
      this.write();
    }
    return {
      imported: created.length,
      skipped,
      rejected,
      dryRun,
      lessons: created.map((l) => this.view(l, now)),
    };
  }

  /**
   * VS-M3: the user has reviewed a pending (imported) lesson and accepts it.
   * Clears the review flag and starts its decay clock now (`updatedAt = now`);
   * confidence is unchanged (a pending lesson does not decay). Activating a
   * lesson that is not pending is a no-op returning its view; an unknown id
   * returns undefined.
   */
  activate(id: string, now: number = Date.now()): Lesson | undefined {
    const idx = this.doc.lessons.findIndex((x) => x.id === id);
    if (idx < 0) return undefined;
    const existing = this.doc.lessons[idx]!;
    if (!existing.pendingReview) return this.view(existing, now);
    const next = this.activated(existing, now);
    this.doc.lessons[idx] = next;
    this.write();
    return this.view(next, now);
  }

  /** VS-M3: activate every pending lesson ("activate all"); writes once. */
  activatePending(now: number = Date.now()): Lesson[] {
    const done: Lesson[] = [];
    this.doc.lessons = this.doc.lessons.map((l) => {
      if (!l.pendingReview) return l;
      const next = this.activated(l, now);
      done.push(next);
      return next;
    });
    if (done.length > 0) this.write();
    return done.map((l) => this.view(l, now));
  }

  /** A reviewed copy of a pending lesson, its decay clock anchored at `now`. */
  private activated(lesson: Lesson, now: number): Lesson {
    return LessonSchema.parse({
      ...lesson,
      pendingReview: false,
      status: statusFor(lesson.confidence),
      updatedAt: now,
    });
  }

  /** Delete a lesson. Returns whether one was removed. */
  delete(id: string): boolean {
    const before = this.doc.lessons.length;
    this.doc.lessons = this.doc.lessons.filter((x) => x.id !== id);
    const changed = this.doc.lessons.length !== before;
    if (changed) this.write();
    return changed;
  }
}
