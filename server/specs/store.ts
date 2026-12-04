/**
 * server/specs/store.ts — the Spec Builder's records (`<home>/specs.json`).
 *
 * One record per spec: which Builds project it belongs to, its folder name
 * under <repoPath>/.kiro/specs/, the idea, per-doc approval, the chat session
 * the spec agent writes in, and the build queued from tasks.md. The spec
 * FILES live in the project repo (see files.ts); this file only holds the
 * app's own bookkeeping.
 *
 * Same pattern as server/backlog/store.ts: zod-validated, written atomically
 * through a per-process unique temp name, and a file that fails to parse is
 * moved aside to `specs.json.corrupt-<ts>` before anything is written over it.
 * Title and idea are redacted on write (they become a chat seed and a build
 * prompt).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod/v3";
import { SpecSchema, type Spec, type SpecDoc, type SpecPhase, type SpecType } from "../../shared/types.js";
import { redactString } from "../redact.js";

const DocumentSchema = z.object({
  version: z.number().default(1),
  specs: z.array(SpecSchema).default([]),
});
type Document = z.infer<typeof DocumentSchema>;

export interface SpecStoreOptions {
  file: string;
  /** Literal secrets scrubbed from title / idea on write. */
  secrets?: readonly string[];
  now?: () => number;
  log?: (msg: string) => void;
}

export interface CreateSpecRecord {
  projectId: string;
  name: string;
  title: string;
  type?: SpecType;
  idea?: string;
  sessionId?: string;
}

export type SpecPatch = Partial<Pick<Spec, "phase" | "sessionId" | "buildId">> & {
  approved?: Partial<Record<SpecDoc, boolean>>;
};

export class SpecStore {
  private readonly file: string;
  private readonly secrets: readonly string[];
  private readonly now: () => number;
  private readonly log: (msg: string) => void;

  constructor(opts: SpecStoreOptions) {
    this.file = opts.file;
    // Keep the caller's array (the app passes its LIVE list), not a boot-time copy.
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
        this.log(`[specs] ${path.basename(this.file)} could not be parsed (${(err as Error).message}); moved aside to ${path.basename(aside)}.`);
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

  /** Specs (optionally of one project), newest first. */
  list(projectId?: string): Spec[] {
    return this.read()
      .specs.filter((s) => !projectId || s.projectId === projectId)
      .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  get(id: string): Spec | undefined {
    return this.read().specs.find((s) => s.id === id);
  }

  /** Folder names already used by specs of this project. */
  namesIn(projectId: string): Set<string> {
    return new Set(this.read().specs.filter((s) => s.projectId === projectId).map((s) => s.name));
  }

  create(input: CreateSpecRecord): Spec {
    const now = this.now();
    const spec = SpecSchema.parse({
      id: crypto.randomUUID(),
      projectId: input.projectId,
      name: input.name,
      title: this.redact(input.title.trim()),
      type: input.type ?? "feature",
      idea: this.redact(input.idea ?? ""),
      phase: "requirements" satisfies SpecPhase,
      approved: {},
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      createdAt: now,
      updatedAt: now,
    });
    const doc = this.read();
    if (doc.specs.some((s) => s.projectId === spec.projectId && s.name === spec.name)) {
      throw new Error(`a spec named "${spec.name}" already exists in this project`);
    }
    doc.specs.push(spec);
    this.write(doc);
    return spec;
  }

  update(id: string, patch: SpecPatch): Spec | undefined {
    const doc = this.read();
    const idx = doc.specs.findIndex((s) => s.id === id);
    if (idx === -1) return undefined;
    const cur = doc.specs[idx]!;
    const next = SpecSchema.parse({
      ...cur,
      ...(patch.phase !== undefined ? { phase: patch.phase } : {}),
      ...(patch.sessionId !== undefined ? { sessionId: patch.sessionId } : {}),
      ...(patch.buildId !== undefined ? { buildId: patch.buildId } : {}),
      approved: { ...cur.approved, ...(patch.approved ?? {}) },
      updatedAt: this.now(),
    });
    doc.specs[idx] = next;
    this.write(doc);
    return next;
  }

  delete(id: string): boolean {
    const doc = this.read();
    const before = doc.specs.length;
    doc.specs = doc.specs.filter((s) => s.id !== id);
    if (doc.specs.length === before) return false;
    this.write(doc);
    return true;
  }
}
