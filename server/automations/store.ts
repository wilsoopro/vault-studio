/**
 * server/automations/store.ts — durable storage for automations.
 *
 * Everything (jobs, webhooks, run history, and the scheduler's per-job next-run
 * bookkeeping) lives in ONE file, `<dataHome>/automations.json`, so it survives a
 * restart. Writes are atomic: the full document is serialised to a per-process
 * uniquely-named temp file (`automations.json.<pid>.<rand>.tmp`) and renamed over
 * the target, so a reader never sees a half-written file and two writers cannot
 * collide on the temp name.
 *
 * A document that fails to parse is moved aside to
 * `automations.json.corrupt-<timestamp>` (and logged) before anything can be
 * written over it, so a corrupt file never silently costs the operator's jobs.
 *
 * The webhook SECRET is never stored — only its salted hash — so this file can
 * be read without exposing a trigger credential.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod/v3";
import {
  AutomationJobSchema,
  AutomationRunSchema,
  WebhookSchema,
  type AutomationJob,
  type AutomationRun,
  type Webhook,
} from "../../shared/types.js";

/** Keep at most this many run records per owner (job or webhook). */
export const MAX_RUNS_PER_OWNER = 100;

/** The stored webhook adds the salted secret hash to the public shape. */
export const StoredWebhookSchema = WebhookSchema.extend({ secretHash: z.string() });
export type StoredWebhook = z.infer<typeof StoredWebhookSchema>;

/** The scheduler's persisted bookkeeping: the next planned fire time per job. */
const SchedulerStateSchema = z.object({
  nextRunByJob: z.record(z.number()).default({}),
});

/** The whole automations document. Every section is tolerant of absence. */
const DocumentSchema = z.object({
  version: z.number().default(1),
  jobs: z.array(AutomationJobSchema).default([]),
  webhooks: z.array(StoredWebhookSchema).default([]),
  runs: z.array(AutomationRunSchema).default([]),
  schedulerState: SchedulerStateSchema.default({ nextRunByJob: {} }),
});
type Document = z.infer<typeof DocumentSchema>;

/** Drop the secret hash so a webhook can be returned to the browser safely. */
export function toPublicWebhook(w: StoredWebhook): Webhook {
  const { secretHash: _secretHash, ...pub } = w;
  return pub;
}

export class AutomationStore {
  private file: string;
  private doc: Document;
  private log: (msg: string) => void;

  constructor(file: string, opts: { log?: (msg: string) => void } = {}) {
    this.file = file;
    this.log = opts.log ?? ((msg) => console.warn(msg));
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
      // A corrupt file must not wedge the server, so we start fresh — but the
      // very next write (any job edit, even the scheduler's next-run
      // bookkeeping) would rename a new document over it and destroy the
      // operator's jobs/webhooks for good. Move it aside FIRST, under a
      // timestamped name, so it survives for forensics / manual recovery.
      this.quarantineCorrupt((err as Error).message);
      return DocumentSchema.parse({});
    }
  }

  /** Rename a corrupt automations file to `<file>.corrupt-<timestamp>` (logged). */
  private quarantineCorrupt(reason: string): void {
    // ISO time with ':' and '.' replaced so the name is valid on every platform.
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const aside = `${this.file}.corrupt-${stamp}`;
    try {
      fs.renameSync(this.file, aside);
      this.log(`[automations] ${this.file} is corrupt (${reason}); moved it to ${aside} and starting with an empty automations store.`);
    } catch (renameErr) {
      // Rename can fail (e.g. a read-only directory); fall back to a copy so the
      // original content still survives the next write.
      try {
        fs.copyFileSync(this.file, aside);
        this.log(`[automations] ${this.file} is corrupt (${reason}); copied it to ${aside} (rename failed: ${(renameErr as Error).message}).`);
      } catch (copyErr) {
        this.log(
          `[automations] ${this.file} is corrupt (${reason}) and could not be preserved (${(copyErr as Error).message}); it will be overwritten on the next write.`,
        );
      }
    }
  }

  /** Atomically persist the current document. */
  private write(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    // Per-process unique temp name (pid + random) then rename: a reader never
    // sees a partial file and concurrent writers never share a temp path.
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.doc, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, this.file);
  }

  /* ----------------------------- jobs ----------------------------- */

  listJobs(): AutomationJob[] {
    return this.doc.jobs.map((j) => ({ ...j }));
  }

  getJob(id: string): AutomationJob | undefined {
    const j = this.doc.jobs.find((x) => x.id === id);
    return j ? { ...j } : undefined;
  }

  putJob(job: AutomationJob): AutomationJob {
    const idx = this.doc.jobs.findIndex((x) => x.id === job.id);
    if (idx >= 0) this.doc.jobs[idx] = job;
    else this.doc.jobs.push(job);
    this.write();
    return { ...job };
  }

  deleteJob(id: string): boolean {
    const before = this.doc.jobs.length;
    this.doc.jobs = this.doc.jobs.filter((x) => x.id !== id);
    delete this.doc.schedulerState.nextRunByJob[id];
    // Drop the job's run history too so the file does not grow forever.
    this.doc.runs = this.doc.runs.filter((r) => !(r.ownerKind === "job" && r.ownerId === id));
    const changed = this.doc.jobs.length !== before;
    if (changed) this.write();
    return changed;
  }

  /* --------------------------- webhooks --------------------------- */

  listWebhooks(): StoredWebhook[] {
    return this.doc.webhooks.map((w) => ({ ...w }));
  }

  getWebhook(id: string): StoredWebhook | undefined {
    const w = this.doc.webhooks.find((x) => x.id === id);
    return w ? { ...w } : undefined;
  }

  putWebhook(webhook: StoredWebhook): StoredWebhook {
    const idx = this.doc.webhooks.findIndex((x) => x.id === webhook.id);
    if (idx >= 0) this.doc.webhooks[idx] = webhook;
    else this.doc.webhooks.push(webhook);
    this.write();
    return { ...webhook };
  }

  deleteWebhook(id: string): boolean {
    const before = this.doc.webhooks.length;
    this.doc.webhooks = this.doc.webhooks.filter((x) => x.id !== id);
    this.doc.runs = this.doc.runs.filter((r) => !(r.ownerKind === "webhook" && r.ownerId === id));
    const changed = this.doc.webhooks.length !== before;
    if (changed) this.write();
    return changed;
  }

  /* ----------------------------- runs ----------------------------- */

  /** Append a run record, trimming the owner's history to the last 100. */
  addRun(run: AutomationRun): AutomationRun {
    this.doc.runs.push(run);
    this.trimRuns(run.ownerKind, run.ownerId);
    this.write();
    return { ...run };
  }

  /** Patch an existing run (status/endedAt/sessionId/error) in place. */
  updateRun(id: string, patch: Partial<AutomationRun>): AutomationRun | undefined {
    const idx = this.doc.runs.findIndex((r) => r.id === id);
    if (idx < 0) return undefined;
    const next = AutomationRunSchema.parse({ ...this.doc.runs[idx], ...patch });
    this.doc.runs[idx] = next;
    this.write();
    return { ...next };
  }

  /** One run by id, or undefined. */
  findRun(id: string): AutomationRun | undefined {
    return this.doc.runs.find((r) => r.id === id);
  }

  /** Run history for one owner, newest first. */
  listRuns(ownerKind: "job" | "webhook", ownerId: string): AutomationRun[] {
    return this.doc.runs
      .filter((r) => r.ownerKind === ownerKind && r.ownerId === ownerId)
      .sort((a, b) => b.startedAt - a.startedAt)
      .map((r) => ({ ...r }));
  }

  /**
   * Mark every run still recorded as "running" as an error. Called once at
   * startup: a fresh process owns no in-flight run, so any "running" record is
   * left over from a process that died or was stopped mid-run, and would
   * otherwise show as running forever. Returns how many were marked.
   */
  markInterruptedRuns(reason = "interrupted by restart", at: number = Date.now()): number {
    let marked = 0;
    this.doc.runs = this.doc.runs.map((r) => {
      if (r.status !== "running") return r;
      marked++;
      return AutomationRunSchema.parse({ ...r, status: "error", endedAt: at, error: reason });
    });
    if (marked > 0) this.write();
    return marked;
  }

  private trimRuns(ownerKind: "job" | "webhook", ownerId: string): void {
    const owned = this.doc.runs
      .filter((r) => r.ownerKind === ownerKind && r.ownerId === ownerId)
      .sort((a, b) => a.startedAt - b.startedAt);
    if (owned.length <= MAX_RUNS_PER_OWNER) return;
    const dropIds = new Set(owned.slice(0, owned.length - MAX_RUNS_PER_OWNER).map((r) => r.id));
    this.doc.runs = this.doc.runs.filter((r) => !dropIds.has(r.id));
  }

  /* ----------------------- scheduler state ------------------------ */

  getNextRun(jobId: string): number | undefined {
    return this.doc.schedulerState.nextRunByJob[jobId];
  }

  setNextRun(jobId: string, at: number): void {
    this.doc.schedulerState.nextRunByJob[jobId] = at;
    this.write();
  }

  clearNextRun(jobId: string): void {
    if (this.doc.schedulerState.nextRunByJob[jobId] !== undefined) {
      delete this.doc.schedulerState.nextRunByJob[jobId];
      this.write();
    }
  }
}
