/**
 * server/artifacts/api.ts — the Artifacts view (S4): every file a run made,
 * in one newest-first list. All routes are on the token-gated /api router:
 *
 *   GET /artifacts?since=&kind=&limit=   {artifacts: ArtifactItem[], truncated}
 *       since = epoch ms or an ISO date; kind = chat|build|cli (comma-separated)
 *   GET /artifacts/raw?id=[&download=1]  the bytes of a build artifact that lives
 *       only in its build's worktree (every other artifact streams through
 *       /files/raw, the link each item carries in `raw`)
 *
 * Sources:
 *  - chat: the runs ledger (<home>/runs.jsonl, deck.ts) — the paths each
 *    run's file tools reported writing, one row per session and path;
 *  - build: `git diff --name-only <baseSha>..<headSha>` in the project repo
 *    for every build with a commit (cached per build and sha pair). The file
 *    is read from the build's worktree while it exists, else from the repo
 *    when the build was merged; a rejected build's files live only on its
 *    branch vs-build/<id> and are listed as missing;
 *  - cli: the artifacts log (<home>/artifacts.jsonl), one row per CLI panel
 *    Save, appended by cli-run.ts through onSaved.
 * A file that is gone is listed with missing:true (and no raw link).
 *
 * Security decisions:
 *  - no absolute path leaves the server: an item names a workspace root id
 *    plus a root-relative path (Files.locate, which refuses what the Files
 *    view refuses), or a worktree-relative path for a worktree-only file;
 *  - /artifacts/raw serves ONLY an id this list produced, re-resolved through
 *    the worktree's realpath (a link out is 403), never inside .git, never a
 *    path the Files view refuses, through the same sendRawFile (type
 *    allowlist, nosniff, sandbox CSP, 25 MB);
 *  - the artifacts log is 0600, size-capped (compacted to the newest
 *    ARTIFACT_LOG_MAX rows), its paths and titles redacted with the live
 *    secret list, and protected from agent tools by the sandbox.
 * Logging: counts only, never file names.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Request, Response, Router } from "express";
import { z } from "zod/v3";
import type { ArtifactItem, ArtifactKind, Build, BuildProject, RunRecord } from "../../shared/types.js";
import { git } from "../builds/worktree.js";
import { FilesError, isPreviewableType, rawContentType, sendRawFile, type Files } from "../files/api.js";
import { realpathOrUndefined, resolveInside } from "../fs-guard.js";
import { redactString, secretList, type SecretSource } from "../redact.js";

/** The artifacts log is compacted to this many rows once it holds twice as many lines. */
export const ARTIFACT_LOG_MAX = 2000;
/** Changed files listed per build. */
export const BUILD_FILES_MAX = 500;
/** Rows one list call returns at most. */
export const ARTIFACTS_LIST_MAX = 1000;
const KINDS: readonly ArtifactKind[] = ["chat", "build", "cli"];

/** One line of <home>/artifacts.jsonl. */
const CliSaveSchema = z.object({
  kind: z.literal("cli"),
  runId: z.string().max(100),
  path: z.string().min(1).max(4096),
  title: z.string().max(100),
  at: z.number(),
});
export type CliSaveRecord = z.infer<typeof CliSaveSchema>;

/**
 * The artifacts log: append-only JSONL, synchronous 0600 writes, compacted
 * past twice the cap. Torn or foreign lines are skipped on read.
 */
export class ArtifactLog {
  private lines = -1;
  private readonly file: string;
  private readonly secrets: SecretSource;

  constructor(file: string, secrets: SecretSource) {
    this.file = file;
    this.secrets = secrets;
  }

  private readAll(): CliSaveRecord[] {
    let raw = "";
    try {
      raw = fs.readFileSync(this.file, "utf8");
    } catch {
      this.lines = 0;
      return [];
    }
    const out: CliSaveRecord[] = [];
    let count = 0;
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      count++;
      try {
        const p = CliSaveSchema.safeParse(JSON.parse(line));
        if (p.success) out.push(p.data);
      } catch {
        /* a torn line from a crash: skipped */
      }
    }
    this.lines = count;
    return out;
  }

  append(rec: Omit<CliSaveRecord, "kind">): void {
    const secrets = { secrets: secretList(this.secrets) };
    const row: CliSaveRecord = { kind: "cli", runId: rec.runId.slice(0, 100), path: redactString(rec.path, secrets), title: redactString(rec.title, secrets).slice(0, 100), at: rec.at };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    if (this.lines < 0) this.readAll();
    fs.appendFileSync(this.file, JSON.stringify(row) + "\n", { encoding: "utf8", mode: 0o600 });
    this.lines++;
    if (this.lines > ARTIFACT_LOG_MAX * 2) {
      const keep = this.readAll().slice(-ARTIFACT_LOG_MAX);
      const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
      fs.writeFileSync(tmp, keep.map((r) => JSON.stringify(r)).join("\n") + (keep.length ? "\n" : ""), { encoding: "utf8", mode: 0o600 });
      fs.renameSync(tmp, this.file);
      this.lines = keep.length;
    }
  }

  /** Oldest first. */
  list(): CliSaveRecord[] {
    return this.readAll();
  }
}

export interface CreateArtifactsDeps {
  /** The runs ledger, newest first (deck.ledger.list). */
  runs: () => RunRecord[];
  log: ArtifactLog;
  builds: { list: () => Build[]; project: (id: string) => BuildProject | undefined };
  files: Pick<Files, "locate" | "refused">;
  /** A session's title, when it still exists. */
  sessionTitle?: (id: string) => string | undefined;
  /** Tests stub git. */
  changedFiles?: (repo: string, from: string, to: string) => Promise<string[]>;
  logMsg?: (msg: string) => void;
}

/** An item plus where the server reads it from (never sent to the browser). */
interface Entry {
  item: ArtifactItem;
  /** A worktree-only build file: the worktree and the absolute path inside it. */
  worktree?: { dir: string; abs: string };
}

/** The changed paths between two commits (`git diff --name-only -z`, renames as delete + add). */
async function gitChangedFiles(repo: string, from: string, to: string): Promise<string[]> {
  const { stdout } = await git(["diff", "--name-only", "-z", "--no-renames", "--no-color", "--no-ext-diff", `${from}..${to}`], repo);
  return stdout.split("\0").filter(Boolean);
}

/** A git-reported path that is safely relative (no absolute, no '..', no NUL, not inside .git). */
function safeRelative(p: string): boolean {
  if (!p || p.includes("\0") || path.isAbsolute(p) || /^[A-Za-z]:/.test(p)) return false;
  const parts = p.split(/[\\/]+/);
  return !parts.includes("..") && !parts.includes(".git");
}

function artifactId(kind: ArtifactKind, owner: string, abs: string): string {
  return crypto.createHash("sha256").update(`${kind}\0${owner}\0${abs}`).digest("hex").slice(0, 16);
}

/** size + mtime of a regular file (links followed), or undefined when it is gone or not a file. */
function statFile(abs: string): { size: number; mtime: number } | undefined {
  try {
    const st = fs.statSync(abs);
    return st.isFile() ? { size: st.size, mtime: Math.round(st.mtimeMs) } : undefined;
  } catch {
    return undefined;
  }
}

function rawFilesUrl(root: string, rel: string): string {
  return `/api/files/raw?root=${encodeURIComponent(root)}&path=${encodeURIComponent(rel)}`;
}

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

const SinceSchema = z
  .string()
  .max(40)
  .transform((s, ctx) => {
    const n = /^\d+$/.test(s) ? Number(s) : Date.parse(s);
    if (!Number.isFinite(n)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "since must be epoch milliseconds or an ISO date" });
      return z.NEVER;
    }
    return n;
  });
const ListQuerySchema = z.object({
  since: SinceSchema.optional(),
  kind: z
    .string()
    .regex(/^(chat|build|cli)(,(chat|build|cli))*$/, "kind must be chat, build or cli (comma-separated)")
    .optional(),
  limit: z.string().regex(/^\d{1,4}$/, "limit must be a whole number").optional(),
});
const RawQuerySchema = z.object({
  id: z.string().regex(/^[0-9a-f]{16}$/, "id must be an artifact id from /api/artifacts"),
  download: z.enum(["0", "1"]).optional(),
});

/** The query object with every value given at most once (a repeated key is refused). */
function singleQuery(req: Request): Record<string, string> | string {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.query)) {
    if (typeof v !== "string") return `${k} must be given once`;
    out[k] = v;
  }
  return out;
}

export function createArtifacts(deps: CreateArtifactsDeps) {
  const logMsg = deps.logMsg ?? ((m: string) => console.warn(m));
  const changed = deps.changedFiles ?? gitChangedFiles;
  /** build id + sha pair -> its changed paths (a commit range never changes). */
  const diffCache = new Map<string, string[]>();

  /** An item for a file at `abs` that lies in a workspace root (or nowhere the Files view opens). */
  function rootItem(kind: ArtifactKind, owner: string, abs: string, at: number, extra: Partial<ArtifactItem>): Entry {
    const st = statFile(abs);
    const where = deps.files.locate(abs);
    const mime = rawContentType(abs);
    const missing = st === undefined;
    const item: ArtifactItem = {
      id: artifactId(kind, owner, abs),
      kind,
      ...extra,
      // Outside every usable root: only the name is shown, never the absolute path.
      path: where?.path ?? path.basename(abs),
      root: where?.root ?? null,
      rootName: where?.rootName ?? "outside the workspace roots",
      size: st?.size ?? 0,
      mtime: st?.mtime ?? at,
      at,
      mime,
      previewable: !missing && where !== undefined && isPreviewableType(mime),
      missing,
      ...(!missing && where ? { raw: rawFilesUrl(where.root, where.path) } : {}),
    };
    return { item };
  }

  function chatEntries(): Entry[] {
    const out: Entry[] = [];
    const seen = new Set<string>();
    const titles = new Map<string, string | undefined>();
    for (const r of deps.runs()) {
      const at = r.finishedAt ?? r.startedAt;
      for (const p of r.artifacts) {
        const key = `${r.session}\0${p}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (!titles.has(r.session)) titles.set(r.session, deps.sessionTitle?.(r.session));
        const title = titles.get(r.session);
        out.push(rootItem("chat", r.session, p, at, { sessionId: r.session, runId: r.id, ...(title ? { title } : {}) }));
      }
    }
    return out;
  }

  function cliEntries(): Entry[] {
    const out: Entry[] = [];
    const seen = new Set<string>();
    for (const s of deps.log.list().reverse()) {
      if (seen.has(s.path)) continue;
      seen.add(s.path);
      out.push(rootItem("cli", "cli", s.path, s.at, { runId: s.runId, title: s.title }));
    }
    return out;
  }

  async function buildChanged(b: Build, project: BuildProject): Promise<string[]> {
    const key = `${b.id}:${b.baseSha}:${b.headSha}`;
    const hit = diffCache.get(key);
    if (hit) return hit;
    let files: string[] = [];
    try {
      files = (await changed(project.repoPath, b.baseSha!, b.headSha!)).filter(safeRelative).slice(0, BUILD_FILES_MAX);
    } catch (err) {
      // Not cached: the repo may be back next time.
      logMsg(`[artifacts] the changed files of build ${b.id} could not be read (${(err as Error).name})`);
      return [];
    }
    // Bounded: a cache past 1000 builds starts over.
    if (diffCache.size >= 1000) diffCache.clear();
    diffCache.set(key, files);
    return files;
  }

  async function buildEntries(): Promise<Entry[]> {
    const out: Entry[] = [];
    for (const b of deps.builds.list()) {
      if (!b.baseSha || !b.headSha) continue;
      const project = deps.builds.project(b.projectId);
      if (!project) continue;
      const at = Date.parse(b.finishedAt ?? b.updatedAt) || 0;
      const worktree = b.worktreePath && isDir(b.worktreePath) ? b.worktreePath : undefined;
      // The worktree while it exists, else the base checkout once merged; a rejected build's files are on its branch only.
      const base = worktree ?? (b.merged ? project.repoPath : undefined);
      const extra: Partial<ArtifactItem> = { buildId: b.id, title: b.title };
      for (const rel of await buildChanged(b, project)) {
        const mime = rawContentType(rel);
        if (!base) {
          out.push({ item: { id: artifactId("build", b.id, rel), kind: "build", ...extra, path: rel, root: null, rootName: `branch ${b.branch}`, size: 0, mtime: at, at, mime, previewable: false, missing: true } });
          continue;
        }
        const abs = path.join(base, rel);
        if (!worktree || deps.files.locate(abs)) {
          out.push(rootItem("build", b.id, abs, at, extra));
          continue;
        }
        // A worktree outside every workspace root (the usual case: it sits in the data home).
        const st = statFile(abs);
        const id = artifactId("build", b.id, abs);
        // Fix2 (review W1 MAJOR 1): the worktree is the exempt root, so the data home's dot folder
        // (~/.vault-studio) does not hide it; credential folders, .git and link-outs are still refused.
        const missing = st === undefined || deps.files.refused(abs, worktree);
        out.push({
          item: {
            id, kind: "build", ...extra, path: rel, root: null, rootName: "build worktree",
            size: st?.size ?? 0, mtime: st?.mtime ?? at, at, mime,
            previewable: !missing && isPreviewableType(mime), missing,
            ...(missing ? {} : { raw: `/api/artifacts/raw?id=${id}` }),
          },
          worktree: { dir: worktree, abs },
        });
      }
    }
    return out;
  }

  /** Every entry of the given kinds, newest record first. */
  async function collect(kinds: ReadonlySet<ArtifactKind>): Promise<Entry[]> {
    const all = [...(kinds.has("chat") ? chatEntries() : []), ...(kinds.has("cli") ? cliEntries() : []), ...(kinds.has("build") ? await buildEntries() : [])];
    return all.sort((a, b) => b.item.at - a.item.at || b.item.mtime - a.item.mtime);
  }

  /** The list GET /api/artifacts answers. */
  async function list(opts: { kinds?: readonly ArtifactKind[]; since?: number; limit?: number } = {}): Promise<{ artifacts: ArtifactItem[]; truncated: boolean }> {
    const rows = (await collect(new Set(opts.kinds ?? KINDS))).map((e) => e.item).filter((i) => opts.since === undefined || i.at >= opts.since);
    const limit = Math.min(opts.limit ?? ARTIFACTS_LIST_MAX, ARTIFACTS_LIST_MAX);
    return { artifacts: rows.slice(0, limit), truncated: rows.length > limit };
  }

  function fail(res: Response, err: unknown): void {
    if (err instanceof FilesError) return void res.status(err.status).json({ error: err.message });
    // Never the message: it can quote an absolute path.
    logMsg(`[artifacts] request failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})`);
    res.status(500).json({ error: "the artifacts could not be read" });
  }

  function registerApiRoutes(api: Router): void {
    api.get("/artifacts", async (req, res) => {
      const raw = singleQuery(req);
      if (typeof raw === "string") return void res.status(400).json({ error: raw });
      const q = ListQuerySchema.safeParse(raw);
      if (!q.success) return void res.status(400).json({ error: q.error.issues[0]?.message ?? "invalid query" });
      try {
        res.json(
          await list({
            ...(q.data.kind ? { kinds: q.data.kind.split(",") as ArtifactKind[] } : {}),
            ...(q.data.since !== undefined ? { since: q.data.since } : {}),
            ...(q.data.limit !== undefined ? { limit: Math.max(1, Number(q.data.limit)) } : {}),
          }),
        );
      } catch (err) {
        fail(res, err);
      }
    });

    api.get("/artifacts/raw", async (req, res) => {
      const raw = singleQuery(req);
      if (typeof raw === "string") return void res.status(400).json({ error: raw });
      const q = RawQuerySchema.safeParse(raw);
      if (!q.success) return void res.status(400).json({ error: q.error.issues[0]?.message ?? "invalid query" });
      try {
        // Only an id this list produced, and only a worktree-only build file (the rest stream through /files/raw).
        const entry = (await collect(new Set<ArtifactKind>(["build"]))).find((e) => e.item.id === q.data.id);
        if (!entry?.worktree) return void res.status(404).json({ error: "no such artifact here (open it through its raw link)" });
        const dir = realpathOrUndefined(entry.worktree.dir);
        const real = dir ? resolveInside(entry.worktree.abs, dir) : "missing";
        if (real === "missing") return void res.status(404).json({ error: "that file is gone" });
        if (real === "outside") return void res.status(403).json({ error: "that path leads outside the build's worktree" });
        if (path.relative(dir!, real).split(path.sep).includes(".git") || deps.files.refused(real, dir)) return void res.status(403).json({ error: "that path is protected" });
        sendRawFile(res, real, path.basename(entry.item.path), q.data.download === "1");
      } catch (err) {
        fail(res, err);
      }
    });
  }

  return { list, registerApiRoutes };
}
