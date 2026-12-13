/**
 * server/folders.ts — Settings > Folders (S2): the workspace roots edited
 * live, a server-side folder picker, and the Command Centre's sync repos.
 * All routes are on the token-gated /api router:
 *
 *   GET  /config/roots                       {roots: RootStatus[]} (absolute paths + Files status)
 *   PUT  /config/roots  {workspaceRoots}     replace the roots, persist, swap the tools' sandbox
 *                                            live -> FoldersSaveResult + {config}
 *   PUT  /config/sync   {repos}              replace sync.repos -> FoldersSaveResult + {config}
 *   GET  /fs/dirs?path=&scope=home|roots     one level of SUB-FOLDERS (names only, never files)
 *   GET  /fs/dirs?...&files=1                the same level plus its FILE names (to pick a program
 *                                            file); same folders, same refusals, same rate limit
 *
 * Security decisions:
 *  - a NEW root must be absolute, exist and be a folder, and is refused when
 *    it is the filesystem root, the user home itself or a folder holding it
 *    (the home holds .ssh, .aws, ...), a credential or settings folder
 *    (sensitivePaths, the same list kiro and the Files view refuse), or a
 *    hidden folder under the home. A root already in config.json is kept as
 *    written (the user's own edit; the Files view still lists a protected
 *    one as ok:false). At most 20 roots, at least one (the tools need one);
 *    duplicates (same real path) are dropped;
 *  - the swap is one array replacement inside the ONE Sandbox every
 *    consumer holds (Sandbox.setRoots); everything else already reads
 *    config.workspaceRoots per request. config.json is written first, so a
 *    failed write changes nothing;
 *  - a removed root never silently drops what pointed into it: vault.root,
 *    brain.roots, sync.repos and the Health disk probes that now fall
 *    outside every root are returned as `problems` and kept as they are;
 *  - the picker lists folders only, hides every name starting with ".",
 *    never lists or opens a credential folder or a hidden folder under the
 *    home, and only walks the user home and the workspace roots (plus the
 *    folders above a root, so a root outside the home can be reached and
 *    left). scope=roots walks the roots and the folders above them only. A
 *    symlinked folder is judged by its real path. 120 calls per minute;
 *  - files=1 opens no folder the folder listing would not: it adds the
 *    names of that folder's files (no size, no content, no dot names), but
 *    only for a folder inside a root, or inside the home in scope=home. A
 *    folder above a root still shows only the sub-folders that lead to a
 *    root. A link to a file is named only when its target could be named
 *    where it really is (same folder rule, not hidden, not a credential);
 *  - a sync repo must be absolute, inside a root, not refused as above, and
 *    the top level of a git checkout (git rev-parse --show-toplevel).
 * Logging: counts only, never paths.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Request, Response, Router } from "express";
import { z } from "zod/v3";
import type { Config, FileRoot, FoldersSaveResult, FsDirEntry, FsDirsResponse, FsFileEntry, FsInsideResponse, RootStatus } from "../shared/types.js";
import { RateLimiter } from "./automations/webhook.js";
import { brainRootsProblem } from "./brain.js";
import { isGitToplevel } from "./builds/worktree.js";
import { syncReposProblem } from "./command-centre.js";
import { rootId } from "./files/api.js";
import { isWithin, lexists, plannedRealPath, realpathOrUndefined } from "./fs-guard.js";
import { healthConfigProblem } from "./health.js";
import { vaultRootProblem } from "./notes.js";
import { sensitivePaths } from "./providers/cli/kiro-agent.js";

/** Most workspace roots (the brain.roots / sync.repos cap). */
export const MAX_ROOTS = 20;
/** Most folders one /fs/dirs call lists. */
export const DIRS_MAX_ENTRIES = 1000;
/** /fs/dirs calls per rolling minute (all callers). */
export const DIRS_PER_MIN = 120;
const PATH_MAX = 4096;

/** What a roots change does not reach until a restart (none of it needs one). */
export const RESTART_NOTE =
  "No restart needed. Chat tools, Files, builds and the Command Centre use the new folders at once; an agent CLI turn or a build that is already running keeps the folders it started with.";

/** Fold case on a case-insensitive filesystem (darwin / win32), as the sandbox does. */
const CASE_FOLD = process.platform === "darwin" || process.platform === "win32";
const fold = (p: string): string => (CASE_FOLD ? p.toLowerCase() : p);

/** The lexical and real forms of `p`, case-folded. */
function forms(p: string): string[] {
  return [...new Set([fold(path.resolve(p)), fold(plannedRealPath(p))])];
}

/** realpath, or undefined when absent or unreadable (never a throw, so never a 500). */
function realOrUndefined(p: string): string | undefined {
  try {
    return realpathOrUndefined(p);
  } catch {
    return undefined;
  }
}

/** True when `p` is a folder (symlinks followed); false when absent or unreadable. */
function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** True when `p` is a regular file (symlinks followed); false when absent or unreadable. */
function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * The folder rules shared by the roots check and the picker: the user home's
 * forms, and whether a path is a credential/settings folder or a hidden
 * entry under the home (the same two refusals the Files view makes).
 */
export function folderGuard(dataHome: string, userHome: string = os.homedir()) {
  const credentials = [...new Set(sensitivePaths(dataHome, userHome).flatMap(forms))];
  const homes = forms(userHome);
  return {
    homes,
    /** Fix2 (review W1 MINOR 2): the data home's forms (never a root, nor inside or above one). */
    dataHomes: forms(dataHome),
    /** `p` is the home, or inside it. */
    withinHome(p: string): boolean {
      return forms(p).some((f) => homes.some((h) => isWithin(f, h)));
    },
    /** Why `p` may never be a root or be opened by the picker, or null. */
    refusal(p: string): string | null {
      const pf = forms(p);
      if (pf.some((f) => credentials.some((c) => isWithin(f, c)))) return "is a credential or settings folder";
      const hidden = pf.some((f) =>
        homes.some((h) => isWithin(f, h) && (path.relative(h, f).split(path.sep)[0] ?? "").startsWith(".")),
      );
      return hidden ? "is a hidden folder under your home folder" : null;
    },
  };
}
export type FolderGuard = ReturnType<typeof folderGuard>;

/**
 * Why `real` (an existing real path) may not become a NEW workspace root, or
 * null: the filesystem root, the home itself or a folder holding it, a
 * credential/settings folder, a hidden folder under the home, and (Fix2,
 * review W1 MINOR 2) the data home, a folder inside it or a folder holding
 * it — the same rule S3's validateRepoPath applies to a project repo.
 */
export function newRootRefusal(real: string, guard: FolderGuard): string | null {
  if (path.parse(real).root === real) return "is the whole disk; pick a folder inside it";
  const f = fold(real);
  if (guard.homes.includes(f)) return "is your home folder, which holds .ssh, .aws and other credential folders; pick a folder inside it";
  if (guard.homes.some((h) => isWithin(h, f))) return "holds your home folder (and its credential folders); pick a folder inside your home";
  if (guard.dataHomes.some((d) => isWithin(f, d))) return "is the Vault Studio data home or inside it (settings, token, builds); pick a folder outside it";
  if (guard.dataHomes.some((d) => isWithin(d, f))) return "holds the Vault Studio data home (settings, token, builds); pick a folder that does not contain it";
  return guard.refusal(real);
}

/**
 * Check a whole new root list. A root already configured (same string) is
 * kept as written; a new one must pass every rule. `allowRelative` lets the
 * legacy full save (POST /api/config) keep a relative root such as the
 * default ".", resolved against the server's working folder.
 */
export function checkWorkspaceRoots(
  input: readonly string[],
  opts: { current: readonly string[]; guard: FolderGuard; allowRelative?: boolean },
): { roots: string[] } | { error: string } {
  const roots: string[] = [];
  const ids = new Set<string>();
  for (const raw of input) {
    if (typeof raw !== "string" || raw.trim() === "") return { error: "workspaceRoots: every entry must be a folder path" };
    if (raw.includes("\0")) return { error: "workspaceRoots must not contain a NUL byte" };
    if (raw.length > PATH_MAX) return { error: `workspaceRoots: a path must be at most ${PATH_MAX} characters` };
    const kept = opts.current.includes(raw);
    if (!kept) {
      if (!opts.allowRelative && !path.isAbsolute(raw)) return { error: `workspaceRoots: "${raw}" must be an absolute path` };
      const real = realOrUndefined(path.resolve(raw));
      if (!real) return { error: `workspaceRoots: "${raw}" does not exist` };
      if (!isDir(real)) return { error: `workspaceRoots: "${raw}" is not a folder` };
      const why = newRootRefusal(real, opts.guard);
      if (why) return { error: `workspaceRoots: "${raw}" ${why}` };
    }
    const id = rootId(raw);
    if (ids.has(id)) continue;
    ids.add(id);
    roots.push(kept || !path.isAbsolute(raw) ? raw : path.resolve(raw));
  }
  if (roots.length === 0) return { error: "workspaceRoots: keep at least one folder (the agent tools need a workspace root)" };
  if (roots.length > MAX_ROOTS) return { error: `workspaceRoots: at most ${MAX_ROOTS} folders` };
  return { roots };
}

/**
 * The settings that point outside `roots` (each one listed, never dropped):
 * vault.root, every brain root, every sync repo, the Health disk probes.
 */
export function settingsProblems(config: Config, roots: readonly string[], dataHome: string): string[] {
  const out: string[] = [];
  const vault = vaultRootProblem(config.vault, [...roots]);
  if (vault) out.push(vault);
  for (const r of config.brain.roots) {
    const p = brainRootsProblem([r], roots);
    if (p) out.push(p);
  }
  for (const r of config.sync.repos) {
    const p = syncReposProblem([r], roots);
    if (p) out.push(p);
  }
  const health = healthConfigProblem({ ...config, workspaceRoots: [...roots] }, dataHome);
  if (health) out.push(health);
  return out;
}

export interface FolderDeps {
  /** The live config: workspaceRoots and sync are replaced in place. */
  config: Config;
  /** The tools' sandbox (the one object every consumer holds). */
  sandbox: { setRoots(roots: readonly string[]): void };
  /** Write a slice of config.json (without the in-memory API keys). */
  persist: (patch: Partial<Config>) => void;
  /** GET /files/roots's list (stable ids + status). */
  listRoots: () => FileRoot[];
  /** The browser view of the config, for the store. */
  publicConfig: () => Record<string, unknown>;
  dataHome: string;
  /** Default os.homedir(); tests point it at a fixture home. */
  userHome?: string;
  log?: (msg: string) => void;
}

const RootsBody = z.object({ workspaceRoots: z.array(z.string().max(PATH_MAX)).max(100) }).strict();
const SyncBody = z.object({ repos: z.array(z.string().trim().min(1).max(1024)).max(MAX_ROOTS) }).strict();

/** One query value, or undefined; a repeated key (an array) is refused. */
function one(req: Request, key: string): string | undefined | null {
  const v = req.query[key];
  if (v === undefined) return undefined;
  return typeof v === "string" ? v : null;
}

export function registerFolderRoutes(api: Router, deps: FolderDeps): { guard: FolderGuard } {
  const log = deps.log ?? ((m: string) => console.warn(m));
  const guard = folderGuard(deps.dataHome, deps.userHome ?? os.homedir());
  const limiter = new RateLimiter();
  const bad = (res: Response, status: number, error: string): void => void res.status(status).json({ error });

  /** Each configured root with its Files status (one line per real path). */
  function rootStatuses(): RootStatus[] {
    const byId = new Map(deps.listRoots().map((r) => [r.id, r]));
    const out: RootStatus[] = [];
    const seen = new Set<string>();
    for (const p of deps.config.workspaceRoots) {
      const id = rootId(p);
      if (seen.has(id)) continue;
      seen.add(id);
      const s = byId.get(id);
      out.push({ path: p, ...(s ?? { id, name: path.basename(path.resolve(p)), ok: false, needsRestart: false }) });
    }
    return out;
  }

  function saved(): FoldersSaveResult & { config: Record<string, unknown> } {
    const { config } = deps;
    return { ok: true, roots: rootStatuses(), problems: settingsProblems(config, config.workspaceRoots, deps.dataHome), restart: RESTART_NOTE, config: deps.publicConfig() };
  }

  api.get("/config/roots", (_req, res) => {
    res.json({ roots: rootStatuses(), problems: settingsProblems(deps.config, deps.config.workspaceRoots, deps.dataHome) });
  });

  api.put("/config/roots", (req, res) => {
    const parsed = RootsBody.safeParse(req.body ?? {});
    if (!parsed.success) return bad(res, 400, parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
    const checked = checkWorkspaceRoots(parsed.data.workspaceRoots, { current: deps.config.workspaceRoots, guard });
    if ("error" in checked) return bad(res, 400, checked.error);
    try {
      // config.json first: a failed write leaves the live roots untouched.
      deps.persist({ workspaceRoots: checked.roots });
    } catch (err) {
      log(`[folders] saving the roots failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})`);
      return bad(res, 500, "could not save config.json");
    }
    deps.config.workspaceRoots = checked.roots;
    deps.sandbox.setRoots(checked.roots);
    log(`[folders] workspace roots replaced live (${checked.roots.length})`);
    res.json(saved());
  });

  api.put("/config/sync", async (req, res) => {
    const parsed = SyncBody.safeParse(req.body ?? {});
    if (!parsed.success) return bad(res, 400, parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
    const repos: string[] = [];
    const seen = new Set<string>();
    for (const raw of parsed.data.repos) {
      if (raw.includes("\0")) return bad(res, 400, "sync.repos must not contain a NUL byte");
      if (!path.isAbsolute(raw)) return bad(res, 400, `sync.repos: "${raw}" must be an absolute path`);
      const real = realOrUndefined(path.resolve(raw));
      if (!real || !isDir(real)) return bad(res, 400, `sync.repos: "${raw}" is not an existing folder`);
      const why = guard.refusal(real);
      if (why) return bad(res, 400, `sync.repos: "${raw}" ${why}`);
      const outside = syncReposProblem([raw], deps.config.workspaceRoots);
      if (outside) return bad(res, 400, outside);
      if (!(await isGitToplevel(real))) return bad(res, 400, `sync.repos: "${raw}" is not the top level of a git checkout`);
      if (seen.has(real)) continue;
      seen.add(real);
      repos.push(path.resolve(raw));
    }
    // The git checks awaited: re-check against the roots in force NOW, so a
    // roots change that landed meanwhile cannot leave a repo outside them.
    const moved = syncReposProblem(repos, deps.config.workspaceRoots);
    if (moved) return bad(res, 409, moved);
    try {
      deps.persist({ sync: { repos } });
    } catch (err) {
      log(`[folders] saving sync.repos failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})`);
      return bad(res, 500, "could not save config.json");
    }
    deps.config.sync = { repos };
    res.json(saved());
  });

  /** The live roots, real paths, case-folded. */
  const realRoots = (): string[] => deps.config.workspaceRoots.flatMap((r) => forms(r));
  const insideRoot = (p: string): boolean => forms(p).some((f) => realRoots().some((r) => isWithin(f, r)));
  const aboveRoot = (p: string): boolean => forms(p).some((f) => realRoots().some((r) => isWithin(r, f)));
  /** Whether the picker may show / open `real` in this scope. */
  const walkable = (real: string, scope: "home" | "roots"): boolean =>
    guard.refusal(real) === null && (insideRoot(real) || aboveRoot(real) || (scope === "home" && guard.withinHome(real)));
  /**
   * Whether file names in `real` may be told. Narrower than walkable: a
   * folder above a root is walked only to reach the root, so its own files
   * (those of "/", or of a drive's top level) are never named.
   */
  const namesFiles = (real: string, scope: "home" | "roots"): boolean =>
    guard.refusal(real) === null && (insideRoot(real) || (scope === "home" && guard.withinHome(real)));

  api.get("/fs/dirs", (req, res) => {
    if (!limiter.tryAcquire("dirs", DIRS_PER_MIN)) return bad(res, 429, "rate limit exceeded");
    const scopeQ = one(req, "scope");
    if (scopeQ === null || (scopeQ !== undefined && scopeQ !== "home" && scopeQ !== "roots")) return bad(res, 400, "scope must be home or roots");
    const scope = scopeQ ?? "home";
    const filesQ = one(req, "files");
    if (filesQ === null || (filesQ !== undefined && filesQ !== "1")) return bad(res, 400, "files must be 1 or left out");
    const listFiles = filesQ === "1";
    const q = one(req, "path");
    if (q === null) return bad(res, 400, "path must be given once");
    const start = scope === "roots" ? deps.config.workspaceRoots[0] : deps.userHome ?? os.homedir();
    const wanted = q === undefined || q === "" ? path.resolve(start ?? os.homedir()) : q;
    if (wanted.length > PATH_MAX || wanted.includes("\0")) return bad(res, 400, "path is not a valid folder path");
    if (!path.isAbsolute(wanted)) return bad(res, 400, "path must be absolute");
    // A refused folder, or one outside what this scope may walk, is refused
    // before existence is looked at (no "does it exist" answer outside it).
    if (guard.refusal(wanted)) return bad(res, 403, "that folder is a credential, settings or hidden folder; the picker never opens it");
    const outsideScope = scope === "roots" ? "pick a folder inside one of the workspace roots" : "the picker only walks your home folder and the workspace roots";
    if (!walkable(path.resolve(wanted), scope)) return bad(res, 403, outsideScope);
    const real = realOrUndefined(path.resolve(wanted));
    if (!real) return bad(res, 404, "no such folder");
    if (!isDir(real)) return bad(res, 400, "that path is not a folder");
    // Again on the real path: a symlink inside the home may lead anywhere.
    if (!walkable(real, scope)) return bad(res, 403, outsideScope);
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(real, { withFileTypes: true });
    } catch {
      return bad(res, 403, "that folder cannot be read");
    }
    const entries: FsDirEntry[] = [];
    const files: FsFileEntry[] = [];
    const tellFiles = listFiles && namesFiles(real, scope);
    let hidden = 0;
    for (const d of dirents) {
      if (d.name.startsWith(".")) {
        hidden++;
        continue;
      }
      const child = path.join(real, d.name);
      if (!d.isDirectory() && !d.isSymbolicLink()) {
        if (tellFiles && d.isFile()) files.push({ name: d.name });
        continue;
      }
      const childReal = realOrUndefined(child);
      if (!childReal) continue;
      if (!isDir(childReal)) {
        // A link to a file is named only when the file itself could be named
        // where it really is: in a folder whose files may be told, not a
        // credential or hidden path, not a dot name. Otherwise it counts as
        // left out.
        if (tellFiles && isFile(childReal)) {
          const targetOk =
            namesFiles(path.dirname(childReal), scope) && guard.refusal(childReal) === null && !path.basename(childReal).startsWith(".");
          if (targetOk) files.push({ name: d.name });
          else hidden++;
        }
        continue;
      }
      if (!walkable(childReal, scope)) {
        hidden++;
        continue;
      }
      entries.push({ name: d.name, git: lexists(path.join(child, ".git")) });
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    const up = path.dirname(real);
    const body: FsDirsResponse = {
      path: real,
      parent: up !== real && walkable(up, scope) ? up : null,
      insideRoot: insideRoot(real),
      gitTop: lexists(path.join(real, ".git")),
      entries: entries.slice(0, DIRS_MAX_ENTRIES),
      hidden,
      truncated: entries.length > DIRS_MAX_ENTRIES || files.length > DIRS_MAX_ENTRIES,
      ...(listFiles ? { files: files.sort((a, b) => a.name.localeCompare(b.name)).slice(0, DIRS_MAX_ENTRIES) } : {}),
    };
    res.json(body);
  });

  // Whether a folder is already an allowed folder or inside one, asked before
  // "Add a folder" widens the allowed folders. The answer is about the path
  // and the allowed folders only (real paths, case folded where the system
  // does): it does not say whether the folder exists. `path` comes back
  // resolved, so a trailing slash or "a/../a" cannot make a second copy of a
  // folder that is already listed.
  api.get("/fs/inside", (req, res) => {
    if (!limiter.tryAcquire("dirs", DIRS_PER_MIN)) return bad(res, 429, "rate limit exceeded");
    const q = one(req, "path");
    if (q === null || q === undefined || q.trim() === "") return bad(res, 400, "path must be given once");
    if (q.length > PATH_MAX || q.includes("\0")) return bad(res, 400, "path is not a valid folder path");
    if (!path.isAbsolute(q)) return bad(res, 400, "path must be absolute");
    const resolved = path.resolve(q);
    const inside = insideRoot(resolved);
    // Inside the allowed folders (where Files already shows what exists) the
    // answer also says whether it is a folder, so a typo is caught before a save.
    const body: FsInsideResponse = { path: resolved, insideRoot: inside, ...(inside ? { isFolder: isDir(resolved) } : {}) };
    res.json(body);
  });

  return { guard };
}
