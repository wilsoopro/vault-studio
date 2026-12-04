/**
 * server/builds/store.ts — persistence + the ONE state machine for CI builds.
 *
 * Layout under the builds dir (VAULT_STUDIO_HOME/builds):
 *   projects.json              the project registry
 *   <id>/build.json            the build record (atomic tmp+rename writes)
 *   <id>/timeline.jsonl        append-only, redacted event log
 *   <id>/worktree/             the git worktree (created/removed by the runner)
 *
 * Every state change goes through transition(), which consults
 * BUILD_TRANSITIONS and appends a `state` event, so the timeline is a complete
 * audit of how a build moved. Free text that reaches disk (errors, event
 * messages, event data) is passed through the shared redactor first.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod/v3";
import {
  BuildEventSchema,
  BuildProjectSchema,
  BuildSchema,
  BUILD_RUNNING_STATES,
  type Build,
  type BuildEvent,
  type BuildProject,
  type BuildStatus,
} from "../../shared/types.js";
import { redactString, redactValue } from "../redact.js";

/**
 * Legal edges. Running states can always fail or be cancelled; `ready` only
 * leaves by a human verdict (accept / reject — expiry is a reject); terminal
 * states have no exits, so an accepted build can never be re-queued or
 * re-merged by a stray call.
 */
export const BUILD_TRANSITIONS: Readonly<Record<BuildStatus, readonly BuildStatus[]>> = {
  queued: ["planning", "failed", "cancelled"],
  planning: ["building", "failed", "cancelled"],
  building: ["verifying", "failed", "cancelled"],
  verifying: ["reviewing", "failed", "cancelled"],
  reviewing: ["ready", "failed", "cancelled"],
  ready: ["accepted", "rejected"],
  accepted: [],
  rejected: [],
  failed: [],
  cancelled: [],
};

export function canTransition(from: BuildStatus, to: BuildStatus): boolean {
  return BUILD_TRANSITIONS[from].includes(to);
}

export class IllegalTransitionError extends Error {
  constructor(
    readonly from: BuildStatus,
    readonly to: BuildStatus,
  ) {
    super(`illegal build transition: ${from} -> ${to}`);
    this.name = "IllegalTransitionError";
  }
}

/** Build ids are `YYYYMMDD-HHMMSS-<6 hex>`: sortable, and safe as a directory name. */
const BUILD_ID_RE = /^\d{8}-\d{6}-[0-9a-f]{6}$/;
export function isValidBuildId(id: string): boolean {
  return BUILD_ID_RE.test(id);
}

/** Fields a caller may patch alongside (or without) a status change. */
export type BuildPatch = Partial<Omit<Build, "id" | "status" | "createdAt" | "projectId" | "branch">>;

export interface BuildStoreOptions {
  dir: string;
  /** Literal secrets (e.g. the login token) scrubbed from everything written. */
  secrets?: string[];
  log?: (msg: string) => void;
  now?: () => Date;
  /**
   * Item 6: called after EVERY write — a build record write (`event`
   * undefined) or a timeline line (`event` set) — so the app can nudge the
   * Command Centre / CI Engine views over the shared SSE stream. A throwing
   * listener is logged and ignored: a UI nudge must never break a build.
   */
  onChange?: (build: Build, event?: BuildEvent) => void;
}

export interface CreateBuildInput {
  projectId: string;
  title: string;
  description?: string;
  engine: string;
  baseBranch: string;
}

const ProjectsDocSchema = z.object({ projects: z.array(BuildProjectSchema).default([]) });

export class BuildStore {
  readonly dir: string;
  private readonly secrets: string[];
  private readonly log: (msg: string) => void;
  private readonly now: () => Date;
  private readonly onChange: ((build: Build, event?: BuildEvent) => void) | undefined;

  constructor(opts: BuildStoreOptions) {
    this.dir = opts.dir;
    this.secrets = opts.secrets ?? [];
    this.log = opts.log ?? ((m) => console.warn(m));
    this.now = opts.now ?? (() => new Date());
    this.onChange = opts.onChange;
  }

  /** Forward a write to the listener; a listener error is logged, never thrown. */
  private notify(build: Build | undefined, event?: BuildEvent): void {
    if (!this.onChange || !build) return;
    try {
      this.onChange(build, event);
    } catch (err) {
      this.log(`[builds] change listener failed: ${(err as Error).message}`);
    }
  }

  /* ------------------------------ builds ------------------------------ */

  create(input: CreateBuildInput): Build {
    const now = this.now();
    const id = this.newId(now);
    const build = BuildSchema.parse({
      id,
      projectId: input.projectId,
      title: redactString(input.title, { secrets: this.secrets }),
      description: redactString(input.description ?? "", { secrets: this.secrets }),
      engine: input.engine,
      status: "queued",
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      branch: `vs-build/${id}`,
      baseBranch: input.baseBranch,
    });
    fs.mkdirSync(path.join(this.dir, id), { recursive: true });
    this.writeBuild(build);
    this.appendEvent(id, { kind: "state", message: "queued" });
    return build;
  }

  get(id: string): Build | undefined {
    if (!isValidBuildId(id)) return undefined;
    return this.readBuild(id);
  }

  /** All builds, newest first. Unreadable records are quarantined and skipped. */
  list(): Build[] {
    let entries: string[];
    try {
      entries = fs.readdirSync(this.dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    const out: Build[] = [];
    for (const entry of entries) {
      if (!isValidBuildId(entry)) continue;
      const b = this.readBuild(entry);
      if (b) out.push(b);
    }
    return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : b.id.localeCompare(a.id)));
  }

  /**
   * Move a build to `to`, applying `patch`, or throw IllegalTransitionError.
   * A same-state call is an idempotent no-op (returns the record unchanged).
   */
  transition(id: string, to: BuildStatus, patch: BuildPatch = {}): Build {
    const cur = this.get(id);
    if (!cur) throw new Error(`build ${id} not found`);
    if (cur.status === to) return cur;
    if (!canTransition(cur.status, to)) throw new IllegalTransitionError(cur.status, to);
    const next = this.applyPatch(cur, patch, to);
    this.writeBuild(next);
    this.appendEvent(id, { kind: "state", message: `${cur.status} -> ${to}`, ...(next.error && to === "failed" ? { data: { error: next.error } } : {}) });
    return next;
  }

  /** Patch non-status fields (sha, worktree path, owner, verify result, …). */
  update(id: string, patch: BuildPatch): Build {
    const cur = this.get(id);
    if (!cur) throw new Error(`build ${id} not found`);
    const next = this.applyPatch(cur, patch, cur.status);
    this.writeBuild(next);
    return next;
  }

  appendEvent(id: string, ev: Omit<BuildEvent, "at">): void {
    if (!isValidBuildId(id)) throw new Error(`build ${id} not found`);
    const event = BuildEventSchema.parse({
      at: this.now().toISOString(),
      kind: ev.kind,
      message: redactString(ev.message, { secrets: this.secrets }),
      ...(ev.data !== undefined ? { data: redactValue(ev.data, { secrets: this.secrets }) } : {}),
    });
    fs.mkdirSync(path.join(this.dir, id), { recursive: true });
    fs.appendFileSync(path.join(this.dir, id, "timeline.jsonl"), JSON.stringify(event) + "\n", "utf8");
    if (this.onChange) this.notify(this.readBuild(id), event);
  }

  timeline(id: string): BuildEvent[] {
    if (!isValidBuildId(id)) return [];
    let raw: string;
    try {
      raw = fs.readFileSync(path.join(this.dir, id, "timeline.jsonl"), "utf8");
    } catch {
      return [];
    }
    const out: BuildEvent[] = [];
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        out.push(BuildEventSchema.parse(JSON.parse(line)));
      } catch {
        // A torn final line (crash mid-append) is skipped, not fatal.
      }
    }
    return out;
  }

  /**
   * Builds that hold a review slot: queued, running and ready. The cap on this
   * count stops an unreviewed pile from growing without bound.
   */
  pendingReviewCount(): number {
    return this.list().filter((b) => b.status === "queued" || b.status === "ready" || BUILD_RUNNING_STATES.includes(b.status)).length;
  }

  /** Absolute directory for a build (its record, timeline and worktree live here). */
  buildDir(id: string): string {
    if (!isValidBuildId(id)) throw new Error(`invalid build id ${id}`);
    return path.join(this.dir, id);
  }

  /* ----------------------------- projects ----------------------------- */

  listProjects(): BuildProject[] {
    return this.readProjects().projects;
  }

  getProject(id: string): BuildProject | undefined {
    return this.listProjects().find((p) => p.id === id);
  }

  /** Insert or replace by id. The caller (runner) validates paths + argv first. */
  saveProject(project: BuildProject): BuildProject {
    const parsed = BuildProjectSchema.parse(project);
    const doc = this.readProjects();
    const i = doc.projects.findIndex((p) => p.id === parsed.id);
    if (i >= 0) doc.projects[i] = parsed;
    else doc.projects.push(parsed);
    this.writeAtomic(path.join(this.dir, "projects.json"), doc);
    return parsed;
  }

  deleteProject(id: string): boolean {
    const doc = this.readProjects();
    const next = doc.projects.filter((p) => p.id !== id);
    if (next.length === doc.projects.length) return false;
    this.writeAtomic(path.join(this.dir, "projects.json"), { projects: next });
    return true;
  }

  /* ----------------------------- internals ---------------------------- */

  private applyPatch(cur: Build, patch: BuildPatch, status: BuildStatus): Build {
    const merged: Record<string, unknown> = { ...cur, ...patch, status, updatedAt: this.now().toISOString() };
    // An explicit `undefined` in the patch CLEARS the field (e.g. worktreePath
    // after the worktree is removed, owner when a run ends).
    for (const [k, v] of Object.entries(patch)) if (v === undefined) delete merged[k];
    if (typeof merged.error === "string") merged.error = redactString(merged.error, { secrets: this.secrets });
    return BuildSchema.parse(merged);
  }

  private newId(now: Date): string {
    const iso = now.toISOString();
    const stamp = `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}`;
    for (;;) {
      const id = `${stamp}-${crypto.randomBytes(3).toString("hex")}`;
      if (!fs.existsSync(path.join(this.dir, id))) return id;
    }
  }

  private readBuild(id: string): Build | undefined {
    const file = path.join(this.dir, id, "build.json");
    let raw: string;
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch {
      return undefined;
    }
    try {
      return BuildSchema.parse(JSON.parse(raw));
    } catch (err) {
      this.quarantine(file, (err as Error).message);
      return undefined;
    }
  }

  private writeBuild(build: Build): void {
    this.writeAtomic(path.join(this.dir, build.id, "build.json"), build);
    this.notify(build);
  }

  private readProjects(): z.infer<typeof ProjectsDocSchema> {
    const file = path.join(this.dir, "projects.json");
    let raw: string;
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return { projects: [] };
      throw err;
    }
    try {
      return ProjectsDocSchema.parse(JSON.parse(raw));
    } catch (err) {
      this.quarantine(file, (err as Error).message);
      return { projects: [] };
    }
  }

  /** Move a corrupt file aside BEFORE the next write can overwrite it (same guard as the other stores). */
  private quarantine(file: string, reason: string): void {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const aside = `${file}.corrupt-${stamp}`;
    try {
      fs.renameSync(file, aside);
      this.log(`[builds] ${file} is corrupt (${reason}); moved it to ${aside}.`);
    } catch (err) {
      this.log(`[builds] ${file} is corrupt (${reason}) and could not be moved aside (${(err as Error).message}).`);
    }
  }

  private writeAtomic(file: string, value: unknown): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
    fs.renameSync(tmp, file);
  }
}
