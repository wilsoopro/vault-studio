/**
 * server/builds/worktree.ts — containment and git for CI builds.
 *
 *  - resolveContained(): the single path gate for every engine file op. It
 *    rejects absolute paths, drive letters, UNC, NUL, `..` escapes, anything
 *    under a `.git` segment, and any path whose real location (after
 *    following symlinks on the deepest existing ancestor) leaves the root.
 *  - createContainedFs(): list/read/write/edit built on that gate, with size
 *    caps and a read-only mode for reviewers.
 *  - git(): every git call goes through execFile with an argv ARRAY (never a
 *    shell string), a denylist (no push, no remote mutation, no force), the
 *    GIT_HARDENING options (no hooks, no fsmonitor, no ext:: transport) and a
 *    scrubbed env (fix round F1, M2).
 *  - checkStagedChanges(): allowedPaths for EVERY engine (fix round F1, M1).
 *  - readGitfile()/assertGitfile(): the worktree's `.git` pointer is checked
 *    before the server runs git in it (fix round F1, M2).
 *  - worktree primitives: add (new `vs-build/<id>` branch), commit, clean
 *    check, merge-into-base (aborts on conflict), remove (contained rm +
 *    `worktree prune`, so the branch — the build's log — survives).
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { scrubEnv } from "./env.js";

/* ------------------------------------------------------------------ *
 * Containment
 * ------------------------------------------------------------------ */

export class ContainmentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContainmentError";
  }
}

/** True when `child` is `parent` or lies beneath it (both absolute, normalised). */
export function isWithin(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Realpath of the deepest existing ancestor of `p` (p itself when it exists).
 * Path checks in this file use the NATIVE realpath on both sides: it also
 * expands a Windows short name (RUNNER~1), which the plain one keeps, so one
 * folder reached by two spellings still compares as the same folder.
 */
function realpathOfExisting(p: string): string {
  let cur = p;
  for (;;) {
    try {
      const real = fs.realpathSync.native(cur);
      // Re-append the not-yet-existing tail so the result names the same target.
      return path.join(real, path.relative(cur, p));
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw err;
      const parent = path.dirname(cur);
      if (parent === cur) return p;
      cur = parent;
    }
  }
}

/** Normalise an allowedPaths entry to a posix-style relative prefix ("" = whole root). */
export function normaliseAllowedPrefix(p: string): string {
  const s = p.replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
  return s === "." ? "" : s;
}

/**
 * Resolve `rel` inside `root`, or throw ContainmentError. Returns the LEXICAL
 * absolute path (root + rel) after checking that its real location is inside
 * the real root. When `allowedPaths` is given the path must also fall under
 * one of those worktree-relative prefixes (matched on segment boundaries, so
 * "src" does not admit "srcx/").
 */
export function resolveContained(root: string, rel: string, allowedPaths?: readonly string[]): string {
  if (typeof rel !== "string" || rel.trim() === "") throw new ContainmentError("path is empty");
  if (rel.includes("\u0000")) throw new ContainmentError("path contains a NUL byte");
  // Treat backslashes as separators everywhere so a Windows-shaped path cannot
  // smuggle a `..` or a drive past the posix checks.
  const norm = rel.replace(/\\/g, "/");
  if (norm.startsWith("/") || path.isAbsolute(rel) || /^[a-zA-Z]:/.test(norm)) {
    throw new ContainmentError(`absolute paths are not allowed: ${rel}`);
  }
  if (norm.split("/").some((seg) => seg.toLowerCase() === ".git")) {
    throw new ContainmentError(`paths under .git are not allowed: ${rel}`);
  }
  const abs = path.resolve(root, norm);
  if (!isWithin(root, abs)) throw new ContainmentError(`path escapes the worktree: ${rel}`);

  // Symlink check: compare REAL locations, so a link (dir or file) that points
  // outside the root is refused even though its lexical path looks contained.
  const realRoot = fs.realpathSync.native(root);
  const realTarget = realpathOfExisting(abs);
  if (!isWithin(realRoot, realTarget)) throw new ContainmentError(`path resolves outside the worktree (symlink): ${rel}`);

  if (allowedPaths && allowedPaths.length > 0) {
    const relPosix = path.relative(root, abs).split(path.sep).join("/");
    const ok = allowedPaths.some((p) => {
      const prefix = normaliseAllowedPrefix(p);
      return prefix === "" || relPosix === prefix || relPosix.startsWith(prefix + "/");
    });
    if (!ok) throw new ContainmentError(`path is outside the allowed paths (${allowedPaths.join(", ")}): ${rel}`);
  }
  return abs;
}

export interface ContainedFsOptions {
  readOnly?: boolean;
  maxReadBytes?: number;
  maxWriteBytes?: number;
  maxListEntries?: number;
}

export interface ContainedFs {
  readonly root: string;
  readonly readOnly: boolean;
  /** Files under `dir` (default the root), posix-relative, sorted; skips .git, node_modules and symlinks. */
  list(dir?: string): string[];
  read(rel: string): string;
  write(rel: string, content: string): { created: boolean; bytes: number };
  /** Replace exactly one occurrence of `oldText`; refuses zero or several matches. */
  edit(rel: string, oldText: string, newText: string): { bytes: number };
}

const SKIP_DIRS = new Set([".git", "node_modules"]);

/**
 * File ops rooted at `root`. Reads may touch anything contained in the root;
 * writes/edits must also fall under `allowedPaths`. Caps keep a runaway model
 * from filling the disk or the context window.
 */
export function createContainedFs(root: string, allowedPaths: readonly string[], opts: ContainedFsOptions = {}): ContainedFs {
  const readOnly = opts.readOnly ?? false;
  const maxRead = opts.maxReadBytes ?? 200_000;
  const maxWrite = opts.maxWriteBytes ?? 400_000;
  const maxList = opts.maxListEntries ?? 2000;

  function assertWritable(): void {
    if (readOnly) throw new ContainmentError("files are read-only in this step");
  }

  return {
    root,
    readOnly,
    list(dir = ".") {
      const start = resolveContained(root, dir);
      const out: string[] = [];
      const walk = (abs: string): void => {
        for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
          if (out.length >= maxList) return;
          if (ent.isSymbolicLink()) continue;
          const child = path.join(abs, ent.name);
          if (ent.isDirectory()) {
            if (!SKIP_DIRS.has(ent.name)) walk(child);
          } else if (ent.isFile()) {
            out.push(path.relative(root, child).split(path.sep).join("/"));
          }
        }
      };
      walk(start);
      return out.sort();
    },
    read(rel) {
      const abs = resolveContained(root, rel);
      const st = fs.statSync(abs);
      if (!st.isFile()) throw new ContainmentError(`not a file: ${rel}`);
      if (st.size > maxRead) throw new ContainmentError(`file too large to read (${st.size} bytes > ${maxRead}): ${rel}`);
      return fs.readFileSync(abs, "utf8");
    },
    write(rel, content) {
      assertWritable();
      const bytes = Buffer.byteLength(content, "utf8");
      if (bytes > maxWrite) throw new ContainmentError(`content too large to write (${bytes} bytes > ${maxWrite}): ${rel}`);
      const abs = resolveContained(root, rel, allowedPaths);
      const created = !fs.existsSync(abs);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, "utf8");
      return { created, bytes };
    },
    edit(rel, oldText, newText) {
      assertWritable();
      const abs = resolveContained(root, rel, allowedPaths);
      const cur = fs.readFileSync(abs, "utf8");
      if (!oldText) throw new ContainmentError("old text must not be empty");
      const count = cur.split(oldText).length - 1;
      if (count === 0) throw new ContainmentError(`old text not found in ${rel}`);
      if (count > 1) throw new ContainmentError(`old text found ${count} times in ${rel}; make it unique`);
      const next = cur.replace(oldText, () => newText);
      const bytes = Buffer.byteLength(next, "utf8");
      if (bytes > maxWrite) throw new ContainmentError(`edited file too large (${bytes} bytes > ${maxWrite}): ${rel}`);
      fs.writeFileSync(abs, next, "utf8");
      return { bytes };
    },
  };
}

/* ------------------------------------------------------------------ *
 * git (argv only, denylisted)
 * ------------------------------------------------------------------ */

export class GitDeniedError extends Error {
  constructor(reason: string) {
    super(`git command refused: ${reason}`);
    this.name = "GitDeniedError";
  }
}

/** Global git options that consume the NEXT argv entry. */
const GIT_OPTS_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"]);
const PUSH_LIKE = new Set(["push", "send-pack"]);
const REMOTE_MUTATIONS = new Set(["add", "set-url", "rename", "remove", "rm", "set-head", "set-branches"]);

/**
 * Why a git argv (without the leading "git") is refused, or undefined when it
 * is allowed. Builds never push, never touch remotes, and never force.
 */
export function gitArgsDenied(args: readonly string[]): string | undefined {
  let i = 0;
  // Skip global options to find the subcommand (`git -C x -c a=b push`).
  while (i < args.length && args[i]!.startsWith("-")) {
    i += GIT_OPTS_WITH_VALUE.has(args[i]!) ? 2 : 1;
  }
  const sub = args[i];
  const rest = args.slice(i + 1);
  if (sub && PUSH_LIKE.has(sub)) return "push is never allowed";
  if (sub === "remote" && rest.some((a) => REMOTE_MUTATIONS.has(a))) return "remote changes are never allowed";
  if (args.some((a) => a.startsWith("--force") || a === "-f" || a === "--mirror")) return "force flags are never allowed";
  return undefined;
}

/**
 * Fixed config for every call: no prompts, no pager, no hooks for our own commits.
 * Wave 4: exported so the Command Centre's read-only sync `git status` uses the same env.
 */
export function gitEnv(): NodeJS.ProcessEnv {
  // Fix round F1 (M2): built from the SAME scrubber as setup/verify/CLIs, not
  // a copy of process.env. Should any git-side command run anyway (a filter
  // or alias defined in a config the guard missed), it sees no tokens, no
  // keys, no AWS identity and no VAULT_STUDIO_* (the data home / token path).
  // scrubEnv's allowlist also drops GIT_DIR / GIT_WORK_TREE / GIT_INDEX_FILE,
  // which a server started from inside a git hook or worktree would inherit
  // and which would redirect every call at the wrong repository.
  return { ...scrubEnv(process.env), GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat" };
}

/**
 * Fix round F1 (M2): options prepended to EVERY git call the server makes.
 * The server runs git inside a worktree an agent just edited, and git will
 * execute commands named in config: a hook (post-checkout on `worktree add`,
 * any hook a relative husky hooksPath resolves to inside the tracked tree), a
 * core.fsmonitor program (run by `status` / `add` / `diff`), and the `ext::`
 * transport. Each is switched off on the command line, which wins over every
 * config file. untrackedCache is off so a poisoned cache in the index cannot
 * hide an untracked file from the allowedPaths check (M1).
 */
export const GIT_HARDENING: readonly string[] = [
  "-c", `core.hooksPath=${process.platform === "win32" ? "NUL" : "/dev/null"}`,
  "-c", "core.fsmonitor=false",
  "-c", "core.untrackedCache=false",
  "-c", "protocol.ext.allow=never",
];

export interface GitResult {
  stdout: string;
  stderr: string;
}

/** Run `git <args>` in `cwd` via execFile (argv, no shell). Rejects on non-zero exit. */
export function git(args: readonly string[], cwd: string): Promise<GitResult> {
  const denied = gitArgsDenied(args);
  if (denied) return Promise.reject(new GitDeniedError(denied));
  return new Promise((resolve, reject) => {
    execFile("git", [...GIT_HARDENING, ...args], { cwd, env: gitEnv(), maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        const msg = String(stderr || err.message).trim();
        reject(new Error(`git ${args[0] ?? ""} failed: ${msg}`));
        return;
      }
      resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/**
 * Identity + safety config for commits/merges the SERVER makes. hooksPath is
 * pointed at an empty value so a hook script the engine wrote into the tree
 * (e.g. a .husky file) can never run with the server's environment; signing is
 * off because no signing agent is reachable from an unattended run.
 */
const COMMIT_CONFIG = [
  "-c", "user.name=Vault Studio",
  "-c", "user.email=vault-studio@localhost.invalid",
  "-c", "commit.gpgsign=false",
  "-c", `core.hooksPath=${process.platform === "win32" ? "NUL" : "/dev/null"}`,
];

/**
 * True when two already-resolved folder paths name the same folder. On
 * Windows the same folder can be written with either slash, either case and
 * a trailing separator (git prints `C:/Users/me/repo`, Node `C:\Users\me\repo`),
 * so those are compared after normalising; elsewhere the text must match.
 */
export function sameFolderPath(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== "win32") return a === b;
  const norm = (p: string): string => path.win32.normalize(p).replace(/\\+$/, "").toLowerCase();
  return norm(a) === norm(b);
}

export async function isGitToplevel(dir: string): Promise<boolean> {
  try {
    const { stdout } = await git(["rev-parse", "--show-toplevel"], dir);
    // The native realpath also expands a Windows short name (C:\Users\RUNNER~1
    // -> C:\Users\runneradmin). git prints the long name, so without this a
    // folder reached through its short name was never its own top level.
    return sameFolderPath(fs.realpathSync.native(stdout.trim()), fs.realpathSync.native(dir));
  } catch {
    return false;
  }
}

export async function branchExists(repo: string, branch: string): Promise<boolean> {
  try {
    await git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], repo);
    return true;
  } catch {
    return false;
  }
}

/**
 * S3: the branch a newly registered project builds from, read from git (no
 * network): the branch origin/HEAD points at when it exists locally, else the
 * checked-out branch (when it has a commit), else the first local branch.
 * Undefined for a repository with no branch yet (no commits).
 */
export async function detectDefaultBranch(repo: string): Promise<string | undefined> {
  const read = async (args: string[]): Promise<string> => {
    try {
      return (await git(args, repo)).stdout.trim();
    } catch {
      return "";
    }
  };
  const remoteHead = await read(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  const fromRemote = remoteHead.startsWith("origin/") ? remoteHead.slice("origin/".length) : "";
  if (fromRemote && (await branchExists(repo, fromRemote))) return fromRemote;
  const current = await read(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (current && (await branchExists(repo, current))) return current;
  const first = (await read(["for-each-ref", "--count=1", "--format=%(refname:short)", "refs/heads"])).split("\n")[0]?.trim();
  return first || undefined;
}

/** Create `branch` at `base` and check it out in a new worktree at `wtPath`. */
export async function addWorktree(repo: string, opts: { path: string; branch: string; base: string }): Promise<{ baseSha: string }> {
  const { stdout } = await git(["rev-parse", "--verify", `${opts.base}^{commit}`], repo);
  const baseSha = stdout.trim();
  fs.mkdirSync(path.dirname(opts.path), { recursive: true });
  await git(["worktree", "add", "-b", opts.branch, opts.path, baseSha], repo);
  return { baseSha };
}

/** Stage everything in the worktree and commit it. No-op (committed=false) when nothing changed. */
export async function commitAll(wt: string, message: string): Promise<{ committed: boolean; sha?: string }> {
  await stageAll(wt);
  return commitStaged(wt, message);
}

/** `git add -A` in the worktree (hardened: no fsmonitor, no hooks). */
export async function stageAll(wt: string): Promise<void> {
  await git(["add", "-A"], wt);
}

/** Commit whatever is staged. No-op (committed=false) when nothing changed. */
export async function commitStaged(wt: string, message: string): Promise<{ committed: boolean; sha?: string }> {
  const { stdout } = await git(["status", "--porcelain"], wt);
  if (stdout.trim() === "") return { committed: false };
  await git([...COMMIT_CONFIG, "commit", "--no-verify", "-q", "-m", message], wt);
  const head = await git(["rev-parse", "HEAD"], wt);
  return { committed: true, sha: head.stdout.trim() };
}

/* ------------------------------------------------------------------ *
 * Fix round F1 (M1): what an engine may change, for EVERY engine
 * ------------------------------------------------------------------ */

/**
 * Path segments no engine may create, change or delete, wherever they sit in
 * the tree. Each one changes what git or a tool RUNS rather than what the
 * project contains:
 *  - .git*        .gitattributes (filter/diff drivers), .gitmodules (submodule
 *                 URLs fetched on clone), .gitignore (hides files from review),
 *                 .github (CI workflows that run with repository secrets);
 *  - .husky       git hooks installed by `npm ci` (prepare script);
 *  - .kiro        Kiro agent profiles / steering a later run would load.
 */
const PROTECTED_SEGMENT = (seg: string): boolean => {
  const s = seg.toLowerCase();
  return s.startsWith(".git") || s === ".husky" || s === ".kiro";
};

/**
 * Root files that change what setup / verify EXECUTE (`npm ci` runs its
 * lifecycle scripts, `npm test` runs `scripts.test`), so even an allowedPaths
 * of "." does not cover them: the project must list them explicitly.
 */
const ROOT_EXECUTION_FILES = new Set(["package.json"]);

/** Does an allowedPaths list admit `rel` (posix, worktree-relative)? */
function allowedBy(allowedPaths: readonly string[], rel: string): boolean {
  if (ROOT_EXECUTION_FILES.has(rel)) return allowedPaths.some((p) => normaliseAllowedPrefix(p) === rel);
  return allowedPaths.some((p) => {
    const prefix = normaliseAllowedPrefix(p);
    return prefix === "" || rel === prefix || rel.startsWith(prefix + "/");
  });
}

interface RawEntry {
  oldMode: string;
  newMode: string;
  status: string;
  path: string;
}

/** Parse `git diff --raw -z` output (`:old new sha sha S\0path\0`, no renames). */
function parseRawZ(out: string): RawEntry[] {
  const parts = out.split("\0");
  const entries: RawEntry[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const meta = parts[i]!;
    if (!meta.startsWith(":")) break;
    const [oldMode = "", newMode = "", , , status = ""] = meta.slice(1).split(" ");
    entries.push({ oldMode, newMode, status, path: parts[i + 1]! });
  }
  return entries;
}

/**
 * Why the engine's changes may not be committed, or undefined when they may.
 * Call after stageAll(): every change the engine left (tracked edits, new
 * files, deletions, engine commits folded back by checkEngineGit) is then in
 * the index. Checks `git diff --cached --raw` against the base (modes: 120000
 * symlink, 160000 submodule/gitlink) and `git status -z --untracked-files=all`
 * (anything still not staged), and refuses any path that is protected, outside
 * allowedPaths, or a root execution file the project did not list.
 */
export async function checkStagedChanges(opts: { worktree: string; baseSha: string; allowedPaths: readonly string[] }): Promise<string | undefined> {
  const { worktree, baseSha, allowedPaths } = opts;
  const staged = parseRawZ((await git(["diff", "--cached", "--raw", "-z", "--no-renames", "--no-ext-diff", baseSha], worktree)).stdout);
  const status = (await git(["status", "-z", "--porcelain", "--no-renames", "--untracked-files=all"], worktree)).stdout
    .split("\0")
    .filter((e) => e.length > 3)
    .map((e) => e.slice(3));
  const problems: string[] = [];
  const seen = new Set<string>();
  const checkPath = (rel: string): void => {
    if (seen.has(rel)) return;
    seen.add(rel);
    if (rel.split("/").some(PROTECTED_SEGMENT)) problems.push(`protected path ${rel} (git / hook / agent config files are never changed by a build)`);
    else if (!allowedBy(allowedPaths, rel)) {
      problems.push(
        ROOT_EXECUTION_FILES.has(rel)
          ? `${rel} is outside the allowed paths (it controls what setup/verify run; list it in allowedPaths to allow it)`
          : `${rel} is outside the allowed paths (${allowedPaths.join(", ")})`,
      );
    }
  };
  for (const e of staged) {
    // An engine-made symlink can point anywhere (e.g. at ~/.ssh) and a later
    // reader follows it; a gitlink makes `git submodule update` fetch an
    // arbitrary URL. Neither is ever part of a build's change.
    if (e.newMode === "120000" || e.oldMode === "120000") problems.push(`symlink ${e.path} (symlinks are never committed by a build)`);
    else if (e.newMode === "160000" || e.oldMode === "160000") problems.push(`nested repository / submodule ${e.path} (never committed by a build)`);
    checkPath(e.path);
  }
  for (const rel of status) checkPath(rel.replace(/\/$/, ""));
  if (problems.length === 0) return undefined;
  const shown = problems.slice(0, 5).join("; ");
  return problems.length > 5 ? `${shown}; and ${problems.length - 5} more` : shown;
}

/* ------------------------------------------------------------------ *
 * Fix round F1 (M2): the worktree's gitfile
 * ------------------------------------------------------------------ */

/**
 * The content of the worktree's `.git` FILE (`gitdir: <common>/worktrees/<n>`).
 * Throws when `.git` is missing, a symlink or a directory: a build worktree
 * created by addWorktree always has a plain gitfile.
 */
export function readGitfile(wt: string): string {
  const p = path.join(wt, ".git");
  const st = fs.lstatSync(p);
  if (!st.isFile()) throw new ContainmentError(`the worktree's .git gitfile is not a plain file (${st.isSymbolicLink() ? "symlink" : "directory"})`);
  return fs.readFileSync(p, "utf8");
}

/**
 * Refuse to run server-side git in a worktree whose gitfile no longer says
 * what it said when the server created it. An engine that re-points it at a
 * crafted gitdir would otherwise make the server's own `git add` / `status`
 * read that gitdir's config (and run whatever command it names).
 */
export function assertGitfile(wt: string, expected: string): void {
  let now: string;
  try {
    now = readGitfile(wt);
  } catch (err) {
    throw new ContainmentError(`the worktree's .git gitfile was changed: ${(err as Error).message}`);
  }
  if (now !== expected) throw new ContainmentError("the worktree's .git gitfile was changed during the run (it must keep pointing at the build's own gitdir)");
}

/**
 * The worktree's own gitdir and the repository's common dir (absolute), read
 * by the server right after it created the worktree — i.e. before anything
 * model-driven ran — so the tamper guard knows which config / hooks to watch.
 */
export async function worktreeGitDirs(wt: string): Promise<{ gitDir: string; commonDir: string }> {
  const { stdout } = await git(["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"], wt);
  const [gitDir = "", commonDir = ""] = stdout.split("\n").map((l) => l.trim());
  return { gitDir, commonDir };
}

export interface CheckoutState {
  branch: string;
  clean: boolean;
  /** `git status --porcelain` lines (tracked changes AND untracked files). */
  dirty: string[];
}

/** The base checkout's current branch and whether it has any local changes. */
export async function checkoutState(repo: string): Promise<CheckoutState> {
  const branch = (await git(["rev-parse", "--abbrev-ref", "HEAD"], repo)).stdout.trim();
  const status = (await git(["status", "--porcelain"], repo)).stdout;
  const dirty = status.split("\n").filter((l) => l.trim() !== "");
  return { branch, clean: dirty.length === 0, dirty };
}

/**
 * Merge `branch` into the base checkout with a merge commit. The caller MUST
 * have checked checkoutState() first (on baseBranch, clean). On conflict the
 * merge is aborted so the base is left exactly as it was.
 */
export async function mergeIntoBase(
  repo: string,
  opts: { branch: string; baseBranch: string; message: string; commit?: string },
): Promise<{ merged: boolean; sha?: string; error?: string }> {
  try {
    // `commit` (a full SHA) merges that exact immutable commit, not whatever
    // the branch name points at by now.
    await git([...COMMIT_CONFIG, "merge", "--no-ff", "--no-edit", "-m", opts.message, opts.commit ?? opts.branch], repo);
  } catch (err) {
    await git(["merge", "--abort"], repo).catch(() => undefined);
    return { merged: false, error: (err as Error).message };
  }
  const head = await git(["rev-parse", "HEAD"], repo);
  return { merged: true, sha: head.stdout.trim() };
}

/** The commit a local branch currently points at, or undefined if it does not exist. */
export async function branchTip(repo: string, branch: string): Promise<string | undefined> {
  try {
    return (await git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`], repo)).stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Unified diff between two commits, size-capped. */
export async function diffRange(repo: string, from: string, to: string, maxBytes = 200_000): Promise<string> {
  const { stdout } = await git(["diff", "--no-color", "--no-ext-diff", `${from}..${to}`], repo);
  return stdout.length > maxBytes ? stdout.slice(0, maxBytes) + `\n… (${stdout.length - maxBytes} more bytes truncated)\n` : stdout;
}

/**
 * The git facts an engine must not change, captured before it runs (phase 3,
 * item 4). Engines that shell out (agent CLIs) could otherwise switch branch,
 * add a remote or push; the runner compares this snapshot after the engine.
 */
export interface GitGuardSnapshot {
  /** `git remote -v` lines (names AND urls) of the shared repository. */
  remotes: string[];
  /** The base checkout's branch and HEAD sha. */
  baseBranch: string;
  baseHead: string;
}

async function remoteLines(dir: string): Promise<string[]> {
  const { stdout } = await git(["remote", "-v"], dir);
  return stdout.split("\n").map((l) => l.trim()).filter(Boolean).sort();
}

export async function gitGuardSnapshot(repo: string): Promise<GitGuardSnapshot> {
  const baseBranch = (await git(["rev-parse", "--abbrev-ref", "HEAD"], repo)).stdout.trim();
  const baseHead = (await git(["rev-parse", "HEAD"], repo)).stdout.trim();
  return { remotes: await remoteLines(repo), baseBranch, baseHead };
}

/**
 * Verify an engine left git alone; returns the reason it did not, or
 * undefined. Checks, in order: HEAD is still on the build branch; no remote
 * was added / removed / re-pointed; the build branch has no upstream and does
 * not appear under any remote-tracking ref (i.e. it was not pushed); the base
 * checkout's branch and HEAD did not move. When HEAD is still on the branch
 * but the engine made commits of its own, they are FOLDED back (soft reset to
 * the base sha, keeping every change staged) so the runner's single,
 * hook-free commit is the only one — `folded` reports how many.
 */
export async function checkEngineGit(opts: {
  repo: string;
  worktree: string;
  branch: string;
  baseSha: string;
  before: GitGuardSnapshot;
}): Promise<{ problem?: string; folded?: number }> {
  const { repo, worktree, branch, baseSha, before } = opts;
  const head = (await git(["rev-parse", "--abbrev-ref", "HEAD"], worktree)).stdout.trim();
  if (head !== branch) return { problem: `HEAD moved off ${branch} (now ${head === "HEAD" ? "detached" : `on ${head}`})` };
  const remotes = await remoteLines(repo);
  if (remotes.join("\n") !== before.remotes.join("\n")) return { problem: "git remote configuration changed during the run" };
  const upstream = await git(["config", "--get", `branch.${branch}.remote`], repo).then(
    (r) => r.stdout.trim(),
    () => "",
  );
  if (upstream) return { problem: `the build branch gained an upstream (${upstream})` };
  const refs = (await git(["for-each-ref", "--format=%(refname)", "refs/remotes"], repo)).stdout.split("\n").map((l) => l.trim());
  if (refs.some((r) => r.endsWith(`/${branch}`))) return { problem: "the build branch appears on a remote (it was pushed)" };
  const now = await gitGuardSnapshot(repo);
  if (now.baseBranch !== before.baseBranch || now.baseHead !== before.baseHead) {
    return { problem: `the base checkout moved during the run (${before.baseBranch}@${before.baseHead.slice(0, 12)} -> ${now.baseBranch}@${now.baseHead.slice(0, 12)})` };
  }
  const sha = (await git(["rev-parse", "HEAD"], worktree)).stdout.trim();
  if (sha === baseSha) return {};
  const ancestor = await git(["merge-base", "--is-ancestor", baseSha, sha], worktree).then(
    () => true,
    () => false,
  );
  if (!ancestor) return { problem: `HEAD (${sha.slice(0, 12)}) no longer descends from the base ${baseSha.slice(0, 12)}` };
  const count = Number((await git(["rev-list", "--count", `${baseSha}..${sha}`], worktree)).stdout.trim()) || 0;
  await git(["reset", "--soft", baseSha], worktree);
  return { folded: count };
}

/**
 * Remove a build worktree. The directory must be strictly inside `container`
 * (the builds dir) — this is the only recursive delete builds ever do, so it is
 * the one place an escape would be catastrophic. Git's bookkeeping is then
 * pruned; the branch itself is kept.
 */
export async function removeWorktree(repo: string, wtPath: string, container: string): Promise<void> {
  const realContainer = fs.existsSync(container) ? fs.realpathSync.native(container) : path.resolve(container);
  const target = fs.existsSync(wtPath) ? fs.realpathSync.native(wtPath) : path.resolve(wtPath);
  if (target === realContainer || !isWithin(realContainer, target)) {
    throw new ContainmentError(`refusing to remove a worktree outside the builds dir: ${wtPath}`);
  }
  fs.rmSync(target, { recursive: true, force: true });
  await git(["worktree", "prune"], repo).catch(() => undefined);
}
