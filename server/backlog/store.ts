/**
 * server/backlog/store.ts — the self-build BACKLOG (phase 3, item 5): what the
 * scheduled `self-build` job builds next, per build project.
 *
 * Items come from three places: typed by the user (manual), an evolve
 * suggestion a human accepted into the backlog (evolve), or the starter items a
 * project template seeds on register (template). The pick order is fixed and
 * shared by the job and the UI: QUEUED items of the project, highest priority
 * first, then oldest, then id (a stable tie-break).
 *
 * One JSON file (`<home>/backlog.json`), written atomically through a
 * per-process unique temp name. Title and description are redacted on write
 * (they become a build prompt and a commit message). A file that fails to parse
 * is moved aside to `backlog.json.corrupt-<ts>` before anything is written over
 * it, so a corrupt file never silently costs the user's backlog.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod/v3";
import { BacklogItemSchema, type BacklogItem, type BacklogSource, type BacklogStatus } from "../../shared/types.js";
import { redactString } from "../redact.js";

const DocumentSchema = z.object({
  version: z.number().default(1),
  items: z.array(BacklogItemSchema).default([]),
});
type Document = z.infer<typeof DocumentSchema>;

export interface BacklogStoreOptions {
  file: string;
  /** Literal secrets scrubbed from item text on write. */
  secrets?: readonly string[];
  now?: () => number;
  log?: (msg: string) => void;
}

export interface CreateBacklogInput {
  projectId: string;
  title: string;
  description?: string;
  priority?: number;
  source?: BacklogSource;
  evolveProposalId?: string;
  /** Wave 3: source=capture, the mined CI Engine candidate. */
  captureCandidateId?: string;
}

export type BacklogPatch = Partial<Pick<BacklogItem, "title" | "description" | "priority" | "status" | "buildId" | "lastError">> & {
  /** Fields to remove (e.g. clear lastError once a build starts). */
  clear?: ("buildId" | "lastError")[];
};

/**
 * The shared pick order: queued first; then an item the "pick next" agent
 * chose (wave 4, newest pick first); then priority desc, createdAt asc, id asc.
 */
function compare(a: BacklogItem, b: BacklogItem): number {
  const qa = a.status === "queued" ? 0 : 1;
  const qb = b.status === "queued" ? 0 : 1;
  if (qa !== qb) return qa - qb;
  const pa = a.pickedAt ?? 0;
  const pb = b.pickedAt ?? 0;
  if (pa !== pb) return pb - pa;
  if (a.priority !== b.priority) return b.priority - a.priority;
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export class BacklogStore {
  private readonly file: string;
  private readonly secrets: readonly string[];
  private readonly now: () => number;
  private readonly log: (msg: string) => void;

  constructor(opts: BacklogStoreOptions) {
    this.file = opts.file;
    // Fix round F1 (m1): keep the caller's array (the app passes its LIVE list), not a boot-time copy.
    this.secrets = opts.secrets ?? [];
    this.now = opts.now ?? (() => Date.now());
    this.log = opts.log ?? ((m) => console.warn(m));
  }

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
      const aside = `${this.file}.corrupt-${this.now()}`;
      try {
        fs.renameSync(this.file, aside);
        this.log(`[backlog] ${path.basename(this.file)} could not be parsed (${(err as Error).message}); moved aside to ${path.basename(aside)}.`);
      } catch {
        // Could not move it: fall through with an empty doc; the next write replaces it.
      }
      return DocumentSchema.parse({});
    }
  }

  private write(doc: Document): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, this.file);
  }

  private redact(s: string): string {
    return redactString(s, { secrets: this.secrets });
  }

  /** Items (optionally of one project) in pick order. */
  list(projectId?: string): BacklogItem[] {
    return this.read()
      .items.filter((i) => !projectId || i.projectId === projectId)
      .sort(compare);
  }

  get(id: string): BacklogItem | undefined {
    return this.read().items.find((i) => i.id === id);
  }

  /** The item a self-build pass would take next for `projectId`. */
  nextQueued(projectId: string): BacklogItem | undefined {
    return this.list(projectId).find((i) => i.status === "queued");
  }

  create(input: CreateBacklogInput): BacklogItem {
    const now = this.now();
    const item = BacklogItemSchema.parse({
      id: crypto.randomUUID(),
      projectId: input.projectId,
      title: this.redact(input.title.trim()),
      description: this.redact(input.description ?? ""),
      ...(input.priority !== undefined ? { priority: input.priority } : {}),
      source: input.source ?? "manual",
      ...(input.evolveProposalId ? { evolveProposalId: input.evolveProposalId } : {}),
      ...(input.captureCandidateId ? { captureCandidateId: input.captureCandidateId } : {}),
      status: "queued",
      createdAt: now,
      updatedAt: now,
    });
    const doc = this.read();
    doc.items.push(item);
    this.write(doc);
    return item;
  }

  update(id: string, patch: BacklogPatch): BacklogItem | undefined {
    const doc = this.read();
    const idx = doc.items.findIndex((i) => i.id === id);
    if (idx === -1) return undefined;
    const { clear, ...fields } = patch;
    const merged: Record<string, unknown> = { ...doc.items[idx]!, ...fields, updatedAt: this.now() };
    if (fields.title !== undefined) merged.title = this.redact(fields.title.trim());
    if (fields.description !== undefined) merged.description = this.redact(fields.description);
    if (fields.lastError !== undefined) merged.lastError = this.redact(fields.lastError).slice(0, 2000);
    // Wave 4 (#8): a human priority change wins over the agent's pick.
    if (fields.priority !== undefined) delete merged.pickedAt;
    for (const k of clear ?? []) delete merged[k];
    const next = BacklogItemSchema.parse(merged);
    doc.items[idx] = next;
    this.write(doc);
    return next;
  }

  /** Convenience for the self-build pass. */
  setStatus(id: string, status: BacklogStatus, extra: Omit<BacklogPatch, "status"> = {}): BacklogItem | undefined {
    return this.update(id, { ...extra, status });
  }

  /**
   * Wave 4 (#8): mark a QUEUED item as the "pick next" agent's choice, so it
   * sorts to the top of its project. Only one item per project carries a
   * pick (the previous one is cleared). Title, description, priority and
   * status are untouched. Returns undefined for an unknown or non-queued item.
   */
  pin(id: string): BacklogItem | undefined {
    const doc = this.read();
    const target = doc.items.find((i) => i.id === id);
    if (!target || target.status !== "queued") return undefined;
    const at = this.now();
    doc.items = doc.items.map((i) => {
      if (i.id === id) return BacklogItemSchema.parse({ ...i, pickedAt: at, updatedAt: at });
      if (i.projectId === target.projectId && i.pickedAt !== undefined) {
        const { pickedAt: _p, ...rest } = i;
        return BacklogItemSchema.parse(rest);
      }
      return i;
    });
    this.write(doc);
    return doc.items.find((i) => i.id === id);
  }

  delete(id: string): boolean {
    const doc = this.read();
    const before = doc.items.length;
    doc.items = doc.items.filter((i) => i.id !== id);
    if (doc.items.length === before) return false;
    this.write(doc);
    return true;
  }

  /** Remove every item of a project (when the project is deleted). Returns how many. */
  deleteProject(projectId: string): number {
    const doc = this.read();
    const before = doc.items.length;
    doc.items = doc.items.filter((i) => i.projectId !== projectId);
    const removed = before - doc.items.length;
    if (removed > 0) this.write(doc);
    return removed;
  }
}
