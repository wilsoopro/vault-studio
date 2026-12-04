/**
 * server/evolve/store.ts — durable storage for the evolve feature.
 *
 * TWO things live under the data home, both project-scoped:
 *
 *  1. `<dataHome>/evolve.json` — the single evolve job's CONFIG (enabled,
 *     schedule, llmSummary flag, lastRunAt) plus the scheduler's next-fire
 *     bookkeeping. Atomic write + corrupt-quarantine, exactly like the
 *     automations/lessons stores. `enabled` defaults to false: the job is
 *     created DISABLED and never fires until the operator turns it on.
 *
 *  2. `<dataHome>/evolve-staging/` — the STAGING AREA: one JSON file per
 *     PROPOSED lesson/skill (`<id>.json`). This is the only place an evolve run
 *     ever writes. Nothing here is live; a human promotes (Accept) or discards
 *     (Reject) a proposal through the API. Proposal text is redacted on write
 *     (defence in depth over the already-redacted observation summaries).
 *
 * This store ALSO implements the scheduler's `SchedulerStore<EvolveJob>` surface
 * (listJobs + next-run bookkeeping) so the SAME `Scheduler` class the
 * automations feature uses can drive the evolve job unchanged.
 *
 * Learning-system design inspired by ECC (MIT, Affaan Mustafa); reimplemented
 * independently, no source copied. See the NOTICE file.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod/v3";
import { EvolveConfigSchema, EvolveProposalSchema, type EvolveConfig, type EvolveProposal } from "../../shared/types.js";
import { redactString, type RedactOptions } from "../redact.js";
import type { SchedulableJob, SchedulerStore } from "../automations/scheduler.js";

/** The single evolve job's stable id and display name. */
export const EVOLVE_JOB_ID = "evolve";
export const EVOLVE_JOB_NAME = "Evolve lessons";
/** Hard ceiling on how many staged proposals are ever read/returned. */
export const MAX_STAGED_PROPOSALS = 500;

/** The scheduler's view of the one evolve job. */
export type EvolveJob = SchedulableJob;

/** The evolve.json document: config + the one next-fire time. */
const DocumentSchema = z.object({
  version: z.number().default(1),
  config: EvolveConfigSchema.default({}),
  /** The scheduler's next planned fire time for the single evolve job. */
  nextRun: z.number().optional(),
});
type Document = z.infer<typeof DocumentSchema>;

/** A proposal id is always a short hex hash; refuse anything else as a filename. */
function isSafeId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{1,64}$/.test(id);
}

export interface EvolveStoreOptions {
  file: string;
  stagingDir: string;
  log?: (msg: string) => void;
  /** Extra literal secrets (e.g. the login token) to scrub from proposal text. */
  secrets?: string[];
}

export class EvolveStore implements SchedulerStore<EvolveJob> {
  private file: string;
  private stagingDir: string;
  private doc: Document;
  private log: (msg: string) => void;
  private redactOpts: RedactOptions;

  constructor(opts: EvolveStoreOptions) {
    this.file = opts.file;
    this.stagingDir = opts.stagingDir;
    this.log = opts.log ?? ((msg) => console.warn(msg));
    this.redactOpts = opts.secrets ? { secrets: opts.secrets } : {};
    this.doc = this.read();
  }

  /* ----------------------------- document ----------------------------- */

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
      // Move a corrupt file aside BEFORE the next write can overwrite it (same
      // guard as the automations/lessons stores).
      this.quarantineCorrupt((err as Error).message);
      return DocumentSchema.parse({});
    }
  }

  private quarantineCorrupt(reason: string): void {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const aside = `${this.file}.corrupt-${stamp}`;
    try {
      fs.renameSync(this.file, aside);
      this.log(`[evolve] ${this.file} is corrupt (${reason}); moved it to ${aside} and starting fresh.`);
    } catch (renameErr) {
      try {
        fs.copyFileSync(this.file, aside);
        this.log(`[evolve] ${this.file} is corrupt (${reason}); copied it to ${aside} (rename failed: ${(renameErr as Error).message}).`);
      } catch (copyErr) {
        this.log(`[evolve] ${this.file} is corrupt (${reason}) and could not be preserved (${(copyErr as Error).message}); it will be overwritten on the next write.`);
      }
    }
  }

  private write(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.doc, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, this.file);
  }

  /* ------------------------------ config ------------------------------ */

  getConfig(): EvolveConfig {
    return { ...this.doc.config };
  }

  /** Merge a config patch, re-validate, and persist. */
  setConfig(patch: Partial<EvolveConfig>): EvolveConfig {
    this.doc.config = EvolveConfigSchema.parse({ ...this.doc.config, ...patch });
    this.write();
    return { ...this.doc.config };
  }

  /** Record a completed run's time (display only). */
  setLastRun(at: number): EvolveConfig {
    return this.setConfig({ lastRunAt: at });
  }

  /* ------------------------- scheduler surface ------------------------ */

  /**
   * The scheduler's job list: exactly one job, whose `enabled`/`schedule`
   * mirror the live config so toggling the config enables/disables firing.
   */
  listJobs(): EvolveJob[] {
    return [
      {
        id: EVOLVE_JOB_ID,
        name: EVOLVE_JOB_NAME,
        enabled: this.doc.config.enabled,
        schedule: this.doc.config.schedule,
      },
    ];
  }

  getNextRun(_jobId: string): number | undefined {
    return this.doc.nextRun;
  }

  setNextRun(_jobId: string, at: number): void {
    this.doc.nextRun = at;
    this.write();
  }

  clearNextRun(_jobId: string): void {
    if (this.doc.nextRun !== undefined) {
      delete this.doc.nextRun;
      this.write();
    }
  }

  /* ------------------------- staged proposals ------------------------- */

  private proposalPath(id: string): string {
    return path.join(this.stagingDir, `${id}.json`);
  }

  /** All staged proposals, oldest first, defensive against a torn/stale file. */
  listProposals(): EvolveProposal[] {
    let names: string[];
    try {
      names = fs.readdirSync(this.stagingDir).filter((n) => n.endsWith(".json"));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      this.log(`[evolve] failed to read staging dir (${(err as Error).message}).`);
      return [];
    }
    const out: EvolveProposal[] = [];
    for (const name of names.sort()) {
      if (out.length >= MAX_STAGED_PROPOSALS) break;
      const parsed = this.readProposalFile(path.join(this.stagingDir, name));
      if (parsed) out.push(parsed);
    }
    return out.sort((a, b) => (a.createdAt !== b.createdAt ? a.createdAt - b.createdAt : a.id < b.id ? -1 : 1));
  }

  getProposal(id: string): EvolveProposal | undefined {
    if (!isSafeId(id)) return undefined;
    return this.readProposalFile(this.proposalPath(id));
  }

  private readProposalFile(file: string): EvolveProposal | undefined {
    try {
      return EvolveProposalSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
    } catch {
      // Missing, torn, or schema-drifted file: skip it (never throw on read).
      return undefined;
    }
  }

  /** Write (or overwrite) a proposal, redacting its text first. Atomic. */
  putProposal(proposal: EvolveProposal): EvolveProposal {
    if (!isSafeId(proposal.id)) throw new Error(`unsafe proposal id: ${proposal.id}`);
    const redacted = EvolveProposalSchema.parse({
      ...proposal,
      title: redactString(proposal.title, this.redactOpts),
      trigger: redactString(proposal.trigger, this.redactOpts),
      action: redactString(proposal.action, this.redactOpts),
      body: redactString(proposal.body, this.redactOpts),
      ...(proposal.skillName ? { skillName: redactString(proposal.skillName, this.redactOpts) } : {}),
      evidence: {
        ...proposal.evidence,
        samples: proposal.evidence.samples.map((s) => redactString(s, this.redactOpts)),
      },
    });
    fs.mkdirSync(this.stagingDir, { recursive: true });
    const target = this.proposalPath(redacted.id);
    const tmp = `${target}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(redacted, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, target);
    return redacted;
  }

  /** Discard a staged proposal. Returns whether a file was removed. */
  deleteProposal(id: string): boolean {
    if (!isSafeId(id)) return false;
    try {
      fs.rmSync(this.proposalPath(id));
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        this.log(`[evolve] failed to delete proposal ${id} (${(err as Error).message}).`);
      }
      return false;
    }
  }
}
