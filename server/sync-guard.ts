/**
 * server/sync-guard.ts — read a configured repo's `git status` without ever
 * running code the repo (or an agent that wrote into it) supplies. Used by the
 * Command Centre's Sync card (wave 4, #6; review MAJOR 1).
 *
 * `git status` can run programs named in config: a clean/process FILTER on
 * any tracked file whose stat data changed, an fsmonitor hook, and (through
 * submodule recursion) whatever the submodule's own config names. The builds'
 * GIT_HARDENING switches off hooks, fsmonitor and ext::, but not filters. So
 * before status runs, every repo is checked and REFUSED (an error line on the
 * card, never a run) when:
 *
 *  1. its git dir, or a linked worktree's common dir, does not resolve
 *     (realpath, through a `.git` gitfile) inside a workspace root;
 *  2. its local / worktree config, include and includeIf files followed,
 *     names a command git might run: any `filter.*`, `core.fsmonitor`,
 *     `core.hooksPath`, `core.sshCommand`, `core.gitProxy`, `core.askPass`,
 *     `core.attributesFile`, `core.worktree`, `diff.<x>.textconv|command`,
 *     `diff.external`, `merge.<x>.driver`, a `protocol.ext.allow` other than
 *     `never`, or any `ext::` URL / insteadOf;
 *  3. an include points at a file outside the git dir (a file an agent file
 *     tool could rewrite between this check and the status);
 *  4. any attributes file that applies to a tracked file names a filter
 *     driver (`filter=…`): `.git/info/attributes` and every `.gitattributes`
 *     in a folder that holds tracked files. (This also refuses Git LFS repos;
 *     the card says so.)
 *
 * Then status runs with GIT_HARDENING, `--no-optional-locks` (no index
 * refresh), `--ignore-submodules=all` (never enters a submodule), and an env
 * in which no system or global git config or global attributes file is read
 * (GIT_CONFIG_NOSYSTEM, GIT_CONFIG_GLOBAL=/dev/null, GIT_ATTR_NOSYSTEM, HOME
 * and XDG_CONFIG_HOME pointed at a folder that does not exist). With no
 * driver defined anywhere git reads, an attribute planted after the check
 * still names nothing to run. The local config is under `.git/`, which agent
 * file tools may not write (server/tools/sandbox.ts); the shell tool always
 * asks first outside YOLO.
 *
 * Every git call is argv via execFile (no shell), with a timeout.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GIT_HARDENING, gitEnv } from "./builds/worktree.js";
import { isWithin } from "./fs-guard.js";

const GIT_TIMEOUT_MS = 5000;
const MAX_TRACKED = 200_000;
const MAX_ATTR_BYTES = 1024 * 1024;

export interface GitStatusSummary {
  branch: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  dirty: number;
}

/** Parse `git status --porcelain=v1 --branch`. */
export function parseGitStatus(out: string): GitStatusSummary {
  const lines = out.split("\n").filter((l) => l.length > 0);
  const head = lines[0]?.startsWith("## ") ? lines.shift()!.slice(3) : "";
  let branch = head;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  const initial = /^(?:No commits yet on|Initial commit on) (.+)$/.exec(head);
  if (initial) branch = initial[1]!;
  else {
    const m = /^(.+?)(?:\.\.\.(\S+))?(?: \[(.+)\])?$/.exec(head);
    if (m) {
      branch = m[1]!;
      upstream = m[2] ?? null;
      const track = m[3] ?? "";
      ahead = Number(/ahead (\d+)/.exec(track)?.[1] ?? 0);
      behind = Number(/behind (\d+)/.exec(track)?.[1] ?? 0);
    }
  }
  return { branch, upstream, ahead, behind, dirty: lines.length };
}

/** A refusal: shown on the card, never run past. */
export class RepoRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RepoRefused";
  }
}

/** realpath, or undefined for ANY error (a missing or unreadable path is simply not usable). */
export function realpathSafe(p: string): string | undefined {
  try {
    return fs.realpathSync(p);
  } catch {
    return undefined;
  }
}

/** A folder that does not exist: HOME / XDG_CONFIG_HOME for git, so no user-level config or attributes file is read. */
const NO_HOME = path.join(os.tmpdir(), `vault-studio-no-git-home-${process.pid}-does-not-exist`);

/** The env every sync git call runs with (see the header). */
export function syncGitEnv(): NodeJS.ProcessEnv {
  return {
    ...gitEnv(),
    GIT_OPTIONAL_LOCKS: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_ATTR_NOSYSTEM: "1",
    HOME: NO_HOME,
    XDG_CONFIG_HOME: NO_HOME,
  };
}

function git(args: readonly string[], cwd: string, maxBuffer = 4 * 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", [...GIT_HARDENING, ...args], { cwd, env: syncGitEnv(), timeout: GIT_TIMEOUT_MS, maxBuffer, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        const killed = (err as { killed?: boolean }).killed;
        reject(new Error(killed ? `git ${args[0] ?? ""} timed out` : (String(stderr || err.message).trim().split("\n")[0] ?? "git failed")));
        return;
      }
      resolve(String(stdout));
    });
  });
}

const insideRoots = (real: string, roots: readonly string[]) => roots.some((r) => isWithin(real, r));

/** Rule 1: the git dir (and common dir) of `repo`, realpath'd and inside the roots. */
export function resolveGitDirs(repo: string, roots: readonly string[]): { gitDir: string; commonDir: string } {
  const dotgit = path.join(repo, ".git");
  let st: fs.Stats;
  try {
    st = fs.lstatSync(dotgit);
  } catch {
    throw new RepoRefused("not a git checkout (no .git)");
  }
  let gitDir: string | undefined;
  if (st.isFile()) {
    // A gitfile: `gitdir: <path>` (a linked worktree or a submodule checkout).
    let text = "";
    try {
      if (st.size > 4096) throw new Error("too large");
      text = fs.readFileSync(dotgit, "utf8");
    } catch {
      throw new RepoRefused("its .git file could not be read");
    }
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(text);
    if (!m) throw new RepoRefused("its .git file has no gitdir line");
    gitDir = realpathSafe(path.resolve(repo, m[1]!));
  } else {
    gitDir = realpathSafe(dotgit);
  }
  if (!gitDir || !fs.statSync(gitDir).isDirectory()) throw new RepoRefused("its git dir does not exist");
  if (!insideRoots(gitDir, roots)) throw new RepoRefused(`its git dir ${gitDir} is outside the workspace roots`);
  let commonDir = gitDir;
  const cdFile = path.join(gitDir, "commondir");
  if (fs.existsSync(cdFile)) {
    const rel = fs.readFileSync(cdFile, "utf8").trim();
    const real = realpathSafe(path.resolve(gitDir, rel));
    if (!real) throw new RepoRefused("its common git dir does not exist");
    if (!insideRoots(real, roots)) throw new RepoRefused(`its common git dir ${real} is outside the workspace roots`);
    commonDir = real;
  }
  return { gitDir, commonDir };
}

/** Rule 2: config keys that name a program git might run. Keys are lower-cased. */
export function dangerousConfigKey(key: string, value: string): boolean {
  const k = key.toLowerCase();
  if (k.startsWith("filter.")) return true;
  if (["core.fsmonitor", "core.hookspath", "core.sshcommand", "core.gitproxy", "core.askpass", "core.attributesfile", "core.worktree", "diff.external"].includes(k)) return true;
  if (/^diff\..+\.(textconv|command)$/.test(k)) return true;
  if (/^merge\..+\.driver$/.test(k)) return true;
  if (k === "protocol.ext.allow" && value.trim().toLowerCase() !== "never") return true;
  if (k.includes("ext::") || value.trim().toLowerCase().startsWith("ext::")) return true;
  return false;
}

/** Rules 2 + 3: read the local/worktree config (includes followed) and refuse anything dangerous. */
async function checkConfig(repo: string, gitDirs: { gitDir: string; commonDir: string }): Promise<void> {
  // -z with --show-scope --show-origin: "scope\0origin\0key\nvalue\0" per entry.
  const out = await git(["config", "--list", "--includes", "--show-scope", "--show-origin", "-z"], repo);
  const parts = out.split("\0");
  for (let i = 0; i + 2 < parts.length; i += 3) {
    const scope = parts[i]!;
    const origin = parts[i + 1]!;
    const kv = parts[i + 2]!;
    // System / global are switched off (syncGitEnv); "command" is GIT_HARDENING itself.
    if (scope !== "local" && scope !== "worktree") continue;
    const nl = kv.indexOf("\n");
    const key = nl === -1 ? kv : kv.slice(0, nl);
    const value = nl === -1 ? "" : kv.slice(nl + 1);
    if (dangerousConfigKey(key, value)) throw new RepoRefused(`its git config sets ${key.toLowerCase()} (a command git could run)`);
    const k = key.toLowerCase();
    if (k === "include.path" || (k.startsWith("includeif.") && k.endsWith(".path"))) {
      if (value.startsWith("~")) throw new RepoRefused("its git config includes a file from the home folder");
      const from = origin.startsWith("file:") ? path.resolve(repo, origin.slice(5)) : path.join(gitDirs.gitDir, "config");
      const target = path.resolve(path.dirname(from), value);
      const real = realpathSafe(target) ?? target;
      if (!isWithin(real, gitDirs.gitDir) && !isWithin(real, gitDirs.commonDir)) throw new RepoRefused(`its git config includes ${value}, a file outside the git dir`);
    }
  }
}

/** True when an attributes file's text names a filter driver (`filter=x`, incl. inside an [attr] macro). */
export function attributesNameFilter(text: string): boolean {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const tokens = line.split(/\s+/).slice(1);
    if (tokens.some((t) => /^filter=./.test(t))) return true;
  }
  return false;
}

/** Rule 4: the attributes files that apply to tracked files. */
async function checkAttributes(repo: string, gitDirs: { gitDir: string; commonDir: string }): Promise<void> {
  const read = (file: string, label: string): void => {
    let st: fs.Stats;
    try {
      st = fs.lstatSync(file);
    } catch {
      return; // absent
    }
    if (st.isSymbolicLink()) throw new RepoRefused(`${label} is a symlink`);
    if (!st.isFile()) return;
    if (st.size > MAX_ATTR_BYTES) throw new RepoRefused(`${label} is too large to check`);
    if (attributesNameFilter(fs.readFileSync(file, "utf8"))) throw new RepoRefused(`${label} attributes name a filter driver (a command git would run; Git LFS repos are not read)`);
  };
  for (const dir of new Set([gitDirs.gitDir, gitDirs.commonDir])) read(path.join(dir, "info", "attributes"), ".git/info/attributes");
  const listed = await git(["ls-files", "-z"], repo, 64 * 1024 * 1024);
  const files = listed.split("\0").filter(Boolean);
  if (files.length > MAX_TRACKED) throw new RepoRefused(`too many tracked files to check (${files.length})`);
  const dirs = new Set<string>([""]);
  for (const f of files) {
    let d = path.posix.dirname(f);
    while (d !== "." && d !== "" && !dirs.has(d)) {
      dirs.add(d);
      d = path.posix.dirname(d);
    }
  }
  for (const d of dirs) {
    const rel = d === "" ? ".gitattributes" : `${d}/.gitattributes`;
    read(path.join(repo, ...rel.split("/")), rel);
  }
}

/**
 * Check `repo` (an existing folder; its realpath) against rules 1-4, then
 * run the guarded `git status`. Throws RepoRefused for a refusal and Error
 * for a git failure.
 *
 * Wave 6 review (MAJOR-2): rules 1-4 ONLY, as in wave 4. This `status` runs
 * with no system, global or user config and switches off every program a
 * key could name, so the stricter repo-config allowlist (meant for git the
 * USER runs, through argv-gate.ts) is not applied here: it would refuse an
 * ordinary repo (a VS Code or gh key) on the Command Centre's Sync card.
 */
export async function guardedGitStatus(repo: string, roots: readonly string[]): Promise<GitStatusSummary> {
  const gitDirs = resolveGitDirs(repo, roots);
  await checkConfig(repo, gitDirs);
  await checkAttributes(repo, gitDirs);
  const out = await git(["--no-optional-locks", "status", "--porcelain=v1", "--branch", "--ignore-submodules=all"], repo);
  return parseGitStatus(out);
}

/**
 * Wave 6: rules 1-4 plus the repo-config allowlist, for a git command the
 * USER runs in a repo (the CLI panel and the service launcher, through
 * argv-gate.ts only; never the Sync card). Their git reads the user's own
 * global config as usual, but nothing the repo itself (or an agent that
 * wrote into it) supplies may name a program git would run. Throws
 * RepoRefused (or Error when git cannot read the repo).
 *
 * Wave 6 self-review: for these runs the repo's OWN config is judged by an
 * ALLOWLIST as well (repoConfigKeyAllowed), because the user's git runs far
 * more than `status` and many more keys name a program (alias.* with "!",
 * core.pager, core.editor, sequence.editor, gpg.program, credential.helper,
 * submodule.*.update, uploadpack/receivepack, url.*.insteadOf, …); a
 * denylist of them would always be one key short.
 */
export async function checkRepoSafe(repo: string, roots: readonly string[]): Promise<void> {
  const gitDirs = resolveGitDirs(repo, roots);
  await checkConfig(repo, gitDirs);
  await checkConfigAllowlist(repo);
  await checkAttributes(repo, gitDirs);
}

/** Repo-local config keys a user-run git may meet (exact, lower case). Every one names data, not a program. */
const REPO_KEYS = new Set([
  "core.repositoryformatversion", "core.filemode", "core.bare", "core.logallrefupdates", "core.ignorecase", "core.precomposeunicode", "core.symlinks",
  "core.autocrlf", "core.eol", "core.safecrlf", "core.sparsecheckout", "core.sparsecheckoutcone", "core.commentchar", "core.abbrev", "core.quotepath", "core.untrackedcache",
  "core.splitindex", "core.preloadindex", "core.checkstat", "core.trustctime", "core.longpaths", "core.compression", "core.bigfilethreshold",
  "extensions.worktreeconfig", "extensions.objectformat", "extensions.partialclone", "extensions.preciousobjects",
  "user.name", "user.email", "user.signingkey", "commit.gpgsign", "tag.gpgsign", "gpg.format", "init.defaultbranch", "pull.rebase", "pull.ff", "push.default", "push.autosetupremote", "fetch.prune", "fetch.prunetags",
  "merge.ff", "merge.conflictstyle", "rebase.autostash", "rebase.autosquash", "rerere.enabled", "diff.renames", "diff.algorithm", "status.showuntrackedfiles",
  "gc.auto", "gc.autodetach", "maintenance.auto", "maintenance.strategy", "index.version", "feature.manyfiles", "lfs.repositoryformatversion",
  "include.path", "includeif.path",
]);
/** Sectioned keys (`<section>.<name>.<key>`): the section, and the keys allowed under any name. */
const REPO_SUBKEYS: Record<string, readonly string[]> = {
  // Wave 6 review (MAJOR-2): gh's resolved remote and VS Code's merge base are common data keys.
  remote: ["url", "fetch", "pushurl", "push", "prune", "prunetags", "tagopt", "mirror", "skipdefaultupdate", "promisor", "partialclonefilter", "gh-resolved"],
  branch: ["remote", "merge", "rebase", "pushremote", "description", "vscode-merge-base"],
  submodule: ["url", "active", "branch", "path", "shallow", "ignore", "fetchrecursesubmodules"],
  // `color.<slot>` / `color.<kind>.<slot>` and `advice.*` are display only.
};

/** True when a repo-local git config key names only data (see REPO_KEYS). */
export function repoConfigKeyAllowed(key: string): boolean {
  const k = key.toLowerCase();
  if (REPO_KEYS.has(k)) return true;
  if (/^includeif\..+\.path$/.test(k)) return true;
  if (/^(color|advice)\.[a-z0-9.-]+$/.test(k)) return true;
  // Wave 6 review (MAJOR-2): http.* and http.<url>.* are transport settings,
  // EXCEPT any proxy* key (all traffic through another host) and
  // extraheader (a header, often a credential, sent on every request),
  // which are refused.
  if (k.startsWith("http.")) {
    const last = k.slice(k.lastIndexOf(".") + 1);
    return !last.startsWith("proxy") && last !== "extraheader";
  }
  const m = /^([a-z]+)\.(.+)\.([a-z0-9-]+)$/.exec(k);
  if (m && REPO_SUBKEYS[m[1]!]?.includes(m[3]!)) return true;
  return false;
}

/** Every local / worktree key (includes followed) must be on the allowlist. */
async function checkConfigAllowlist(repo: string): Promise<void> {
  const out = await git(["config", "--list", "--includes", "--show-scope", "-z"], repo);
  // -z with --show-scope: "scope\0key\nvalue\0" per entry.
  const parts = out.split("\0");
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const scope = parts[i]!;
    if (scope !== "local" && scope !== "worktree") continue;
    const kv = parts[i + 1]!;
    const nl = kv.indexOf("\n");
    const key = nl === -1 ? kv : kv.slice(0, nl);
    if (!repoConfigKeyAllowed(key)) throw new RepoRefused(`its git config sets ${key.toLowerCase()}, which a git run from here does not accept (only plain repo settings are)`);
  }
}
