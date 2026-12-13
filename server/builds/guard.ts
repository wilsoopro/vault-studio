/**
 * server/builds/guard.ts — the tamper guard (fix round F1, C1).
 *
 * The runner's git checks only see what git sees. An engine that shells out
 * (an agent CLI) or a model-written test run by verify can also write files
 * OUTSIDE the worktree that change what Vault Studio itself does next:
 *  - <data home>/config.json  (turn the kill switch off, enable YOLO, add a provider)
 *  - <data home>/secrets.json, token, mcp-servers.json, mcp.json, agents/
 *  - <data home>/lessons.json, skills/, skills-manifest.json (review round 1:
 *    what the learning system injects into every prompt)
 *  - <repo>/.git/config       (core.fsmonitor / filter / pager commands the
 *                              SERVER's own git would then run on accept)
 *  - <repo>/.git/hooks/       (scripts a later git command in the repo runs)
 *  - the worktree's .git gitfile (re-point the server's git at a crafted gitdir)
 *  - the user's global git config (~/.gitconfig, ~/.config/git/config).
 * So the runner hashes those files before anything model-driven runs and
 * compares after setup, after the engine and after verify; any difference
 * fails the build with the names of the files that changed.
 *
 * This is DETECTION after the fact (the write already happened), which is why
 * the kiro engine is also confined up front (providers/cli/kiro-agent.ts) and
 * bwrap is used when available (sandbox.ts). The user changing Settings while
 * a build runs also trips it — fail-closed, and the message says so.
 *
 * Review round 2: for the LEARNING files (lessons.json, skills/, the skills
 * manifest) two refinements. The server's own writes during a build (a chat
 * turn applying a lesson, Accept/Remove) are told apart from a build's via
 * server-writes.ts and do not trip it. And when a build DID change them, the
 * changed files are moved to <home>/quarantine/<build-id>/ and the trusted
 * versions restored, so nothing planted is read by the next chat.
 *
 * Wave 1 review (M1): <home>/plugins/ is code the server IMPORTS at boot, so
 * it gets the same treatment as skills/, and more: each plugin folder is a
 * whole tree (plugin.mjs plus maybe a node_modules), so it is fingerprinted
 * and saved ON ITS OWN, with no shared entry budget that a big node_modules
 * could use up before plugin.mjs is reached. A plugin too large to verify
 * fails closed (see TREE_LIMITS). A changed or planted plugin folder is
 * quarantined and its pre-build tree restored, one folder at a time.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fingerprintPath } from "./fingerprint.js";
import { serverChain, serverWrite, serverWriteSeq } from "./server-writes.js";
import { SETTINGS_PATHS as SP } from "../../shared/settings-paths.js";

/**
 * Files under the data home whose change alters the server's own behaviour.
 * Review round 1: the learning system's prompt inputs are guarded too —
 * lessons.json (a planted 0.9 lesson is injected into every turn), skills/
 * and the accepted-skills manifest (together they decide which skill text is
 * injected). Review round 2: the server's own writes to those three no longer
 * trip the guard (see changedTargets); a build's still do. The same list is
 * what the agent's file tools may never write (server/tools/sandbox.ts).
 */
export const DATA_HOME_FILES: readonly string[] = [
  "config.json",
  "secrets.json",
  "token",
  "mcp-servers.json",
  "mcp.json",
  "agents",
  "lessons.json",
  "skills",
  "skills-manifest.json",
  // Wave 1 (F1): data-home plugins are code the server imports at boot, so an
  // agent tool writing here would be code execution on the next restart.
  "plugins",
  // Wave 2 review (MINOR 7): stored Morning briefs feed the Send cards, and
  // the inbox dismissals hide rows; no agent tool or build may write them.
  // The server's own writes go through serverWrite, so they never trip a build.
  "briefs",
  "dismissals.json",
  "communications-sources.json",
  "communications-rules.json",
  "communications-previews.json",
  "communications-drafts.json",
  // Wave 3 review (M2): the userscripts hub (registry.json, auto.json,
  // auto/*.user.js) decides what the browser is offered to install. A build
  // writing it would skip both the human Accept and the install-ready guard.
  // The server writes it only through serverWrite (after an Accept, and the
  // "last fetched" stamp), so those writes never trip a running build.
  "userscripts",
  // Wave 4 (#6, #7): saved commands are argv the user runs with one click,
  // and preset chips are prompts the user sends with one click. A build or an
  // agent tool that rewrote either would plant a command (or a prompt) in the
  // user's hand, so both are guarded like plugins. The server never writes
  // them; only the user edits them, by hand.
  "commands.json",
  "presets.json",
  // Wave 5 (#14): long-term memory. The `memory` tool hands its rows back to
  // the model, so a planted row is a prompt the next chat reads; and SQLite
  // replays a journal or WAL file it finds next to the database, so those
  // names are guarded too (the store also refuses to open past a journal it
  // did not leave). The old note folder is imported once on first open, so
  // it is guarded as well. The server writes memory.db only through
  // serverWrite.
  "memory.db",
  "memory.db-journal",
  "memory.db-wal",
  // Wave 5 review (m4): SQLite's WAL index; unused in rollback mode, guarded for consistency.
  "memory.db-shm",
  "memory",
  // Wave 5 (#13): stored meeting prep briefs, shown in the Calendar view.
  "meeting-briefs.json",
  // Calendar Hub: the event stores, the reminder ledger (a planted entry
  // would silence a reminder) and the draft index. Written by the server
  // only through serverWrite.
  "calendar-hub",
  // Wave 5 review (M2): the usage ledger the budget sums. A build that could
  // rewrite it could erase its own spend and lift a blocking budget. The
  // server appends to it during builds (a Strands build's own model calls)
  // only through serverWrite, so those appends never trip the guard.
  "usage-ledger.jsonl",
  // Wave 5 re-review (M2-bis): the ledger's HMAC'd checkpoint (the floor the
  // spend never drops below). Written by the server through serverWrite.
  "usage-checkpoint.json",
  // Wave 6 (#19): local companion apps. Each entry's argv is a launcher the
  // user starts with one click, so a planted entry would put a command in
  // the user's hand exactly like commands.json; guarded the same way. S3: the
  // server writes it only from the Services editor, through serverWrite.
  "services.json",
  // Edition 3 (B): the JARVIS intent map. Each phrase is a command the user
  // speaks or types, and an open_url entry a link the browser opens, so a
  // planted entry would put an action in the user's hand; guarded like
  // services.json. The server writes it only from PUT / import, through
  // serverWrite. The command log next to it (jarvis/log.jsonl) is not guarded.
  "jarvis/actions.json",
];

/**
 * Review round 2: the learning-system subset, quarantined and restored on a
 * trip. Wave 1 review (M1): plugins/ joins it.
 */
export const LEARNING_FILES: readonly string[] = [
  "lessons.json",
  "skills",
  "skills-manifest.json",
  "plugins",
  // Wave 5 re-review (M2-bis): a build that empties or rewrites the usage
  // ledger (or its checkpoint) to lift a blocking budget has the change
  // quarantined and the server's version put back, not only reported.
  "usage-ledger.jsonl",
  "usage-checkpoint.json",
];
/** Learning directories compared entry by entry. */
const ENTRY_LEVEL_DIRS: ReadonlySet<string> = new Set(["skills", "plugins"]);
/**
 * Wave 1 review (M1): entry-level dirs whose entries are whole TREES (a plugin
 * folder). Each entry is walked in full with its own limits (treeSnapshot).
 *
 * Wave 1 re-review (m-b): file contents are hashed as a STREAM and are not
 * kept in memory. The pre-build copy used for a restore is written to disk,
 * under `<home>/.guard-snapshot/<build-id>/` (SnapshotOptions.snapshotDir),
 * and removed after a successful guard check/restore. A build can reach
 * that folder too, so the copy is never trusted as it is: every file is
 * re-hashed on restore, and the whole restored tree must match the pre-build
 * fingerprint before it is put in place. A tampered copy is reported as NOT
 * restored, never installed. The agent's file tools and the kiro engine are
 * denied the folder up front (protectedDataHomePaths, sensitivePaths).
 */
const TREE_DIRS: ReadonlySet<string> = new Set(["plugins"]);

/** Where the on-disk snapshot copies live, under the data home. Written only by the guard. */
export const GUARD_SNAPSHOT_DIR = ".guard-snapshot";

/** Per-entry limits for a tree entry. Beyond either, the entry cannot be verified and the guard fails closed. */
export interface TreeLimits {
  /** Paths in the tree (files, dirs and symlinks), the entry itself included. */
  entries: number;
  /** Total file bytes. */
  bytes: number;
}
export const TREE_LIMITS: TreeLimits = { entries: 20_000, bytes: 64 * 1024 * 1024 };

/** One path inside a saved tree, relative to the entry ("" = the entry itself). Metadata only: no file bytes. */
interface TreeItem {
  rel: string;
  kind: "dir" | "file" | "link" | "other";
  mode: number;
  /** sha256 of a file's content. */
  sha?: string;
  target?: string;
}
interface TreeSnap {
  /** "absent", or "tree:<sha256 over every item>". */
  fp: string;
  items: TreeItem[];
  /** The limits ran out: `fp` is meaningless and the entry is unverifiable. */
  over: boolean;
}

const HASH_CHUNK = 64 * 1024;

/** sha256 of a file, read in fixed-size chunks so memory stays flat whatever its size. */
function hashFile(p: string): string {
  const h = crypto.createHash("sha256");
  const fd = fs.openSync(p, "r");
  try {
    const buf = Buffer.allocUnsafe(HASH_CHUNK);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, HASH_CHUNK, null);
      if (n === 0) break;
      h.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return h.digest("hex");
}

/** The absolute path of a tree item under `root`. */
function itemPath(root: string, rel: string): string {
  return rel === "" ? root : path.join(root, ...rel.split("/"));
}

/**
 * Walk one tree entry completely within `limits` (lstat only: symlinks are
 * recorded, never followed). With `copyTo`, each directory, symlink and file
 * is also copied there (the on-disk snapshot).
 */
function treeSnapshot(root: string, limits: TreeLimits, copyTo?: string): TreeSnap {
  const items: TreeItem[] = [];
  let bytes = 0;
  let over = false;
  const walk = (abs: string, rel: string): void => {
    if (over) return;
    if (items.length >= limits.entries) {
      over = true;
      return;
    }
    let st: fs.Stats;
    try {
      st = fs.lstatSync(abs);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
      // Unreadable: recorded so a change in readability shows; it cannot be restored.
      items.push({ rel, kind: "other", mode: -1 });
      return;
    }
    const mode = st.mode & 0o7777;
    const dest = copyTo === undefined ? undefined : itemPath(copyTo, rel);
    if (st.isSymbolicLink()) {
      let target = "?";
      try {
        target = fs.readlinkSync(abs);
      } catch {
        /* keep "?" */
      }
      items.push({ rel, kind: "link", mode, target });
      if (dest !== undefined && target !== "?") fs.symlinkSync(target, dest);
    } else if (st.isDirectory()) {
      items.push({ rel, kind: "dir", mode });
      if (dest !== undefined) fs.mkdirSync(dest, { recursive: rel === "" });
      let names: string[] = [];
      try {
        names = fs.readdirSync(abs).sort();
      } catch {
        items.push({ rel: `${rel}/:unreadable`, kind: "other", mode: -1 });
      }
      for (const n of names) walk(path.join(abs, n), rel === "" ? n : `${rel}/${n}`);
    } else if (st.isFile()) {
      bytes += st.size;
      if (bytes > limits.bytes) {
        over = true;
        return;
      }
      let sha: string | undefined;
      try {
        sha = hashFile(abs);
      } catch {
        sha = undefined;
      }
      if (sha === undefined) {
        items.push({ rel, kind: "other", mode: -1 });
        return;
      }
      items.push({ rel, kind: "file", mode, sha });
      // The copy is re-hashed on restore, so a change between hash and copy is caught then.
      if (dest !== undefined) fs.copyFileSync(abs, dest, fs.constants.COPYFILE_EXCL);
    } else {
      items.push({ rel, kind: "other", mode });
    }
  };
  walk(root, "");
  const h = crypto.createHash("sha256");
  for (const it of items) h.update(JSON.stringify([it.rel, it.kind, it.mode, it.target ?? "", it.sha ?? ""]));
  return { fp: items.length === 0 ? "absent" : `tree:${h.digest("hex")}`, items, over };
}

/** A tree entry's fingerprint now. Over the limits it is a fresh nonce, so it NEVER compares equal (fail closed). */
function treeFingerprint(p: string, limits: TreeLimits): string {
  const t = treeSnapshot(p, limits);
  return t.over ? `over-limit:${crypto.randomUUID()}` : t.fp;
}

/**
 * Put a saved tree back at `root` from the on-disk copy at `from`. It is
 * built in a hidden staging folder next to `root` (a dot name the plugin
 * loader never loads), every file is re-hashed against the recorded sha256,
 * and the finished tree must match the pre-build fingerprint `wantFp` before
 * it is renamed into place. Any mismatch throws, the staging folder is
 * removed, and `root` is left untouched. Creates `root`'s parent first (the
 * whole plugins/ folder may have been deleted).
 */
function writeTree(root: string, items: readonly TreeItem[], from: string, wantFp: string, limits: TreeLimits): void {
  const parent = path.dirname(root);
  fs.mkdirSync(parent, { recursive: true });
  const staging = path.join(parent, `.restore-${path.basename(root)}-${crypto.randomBytes(6).toString("hex")}`);
  try {
    for (const it of items) {
      const abs = itemPath(staging, it.rel);
      if (it.kind === "dir") fs.mkdirSync(abs);
      else if (it.kind === "link" && it.target !== undefined && it.target !== "?") fs.symlinkSync(it.target, abs);
      else if (it.kind === "file") {
        const src = itemPath(from, it.rel);
        let ok = false;
        try {
          const st = fs.lstatSync(src);
          ok = st.isFile() && hashFile(src) === it.sha;
        } catch {
          ok = false;
        }
        if (!ok) throw new Error(`the saved copy of ${it.rel || "the folder"} is missing or changed during the build`);
        fs.copyFileSync(src, abs, fs.constants.COPYFILE_EXCL);
      }
      // "other" (unreadable / special) items cannot be recreated; the fingerprint check below then fails.
    }
    // Modes last and deepest first, so a read-only dir is filled before it is locked.
    for (const it of [...items].reverse()) {
      if (it.kind !== "dir" && it.kind !== "file") continue;
      fs.chmodSync(itemPath(staging, it.rel), it.mode);
    }
    // Re-hash the copy just written: what goes live must be what was there before the build.
    if (treeFingerprint(staging, limits) !== wantFp) throw new Error("the rebuilt folder does not match its pre-build fingerprint");
    fs.renameSync(staging, root);
  } catch (err) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw err;
  }
}

/** Whether `p` is an entry of a TREE_DIRS directory in `dataHome`. */
function isTreeEntry(p: string, dataHome: string | undefined): boolean {
  const dir = path.dirname(p);
  return dataHome !== undefined && path.dirname(dir) === dataHome && TREE_DIRS.has(path.basename(dir));
}

/**
 * The absolute data-home paths no agent tool may write (DATA_HOME_FILES under
 * `home`), plus the guard's own snapshot folder (wave 1 re-review m-b).
 */
export function protectedDataHomePaths(home: string): string[] {
  return [...DATA_HOME_FILES, GUARD_SNAPSHOT_DIR].map((f) => path.join(home, f));
}

export interface TamperTargetsInput {
  /** VAULT_STUDIO_HOME (omitted in some unit tests). */
  dataHome?: string;
  /** The repository's git common dir (`<repo>/.git` for a normal checkout). */
  gitCommonDir: string;
  /** The worktree's own gitdir (`<common>/worktrees/<name>`). */
  worktreeGitDir?: string;
  /** The worktree root (its `.git` gitfile is hashed). */
  worktree: string;
  /** The user's real HOME, for the global git config. */
  userHome?: string;
}

/** The absolute paths the guard watches. */
export function tamperTargets(i: TamperTargetsInput): string[] {
  const out: string[] = [];
  if (i.dataHome) for (const f of DATA_HOME_FILES) out.push(path.join(i.dataHome, f));
  out.push(path.join(i.gitCommonDir, "config"), path.join(i.gitCommonDir, "hooks"), path.join(i.gitCommonDir, "info", "attributes"));
  if (i.worktreeGitDir) out.push(path.join(i.worktreeGitDir, "config.worktree"), path.join(i.worktreeGitDir, "commondir"), path.join(i.worktreeGitDir, "gitdir"));
  out.push(path.join(i.worktree, ".git"));
  if (i.userHome) out.push(path.join(i.userHome, ".gitconfig"), path.join(i.userHome, ".config", "git", "config"));
  return [...new Set(out)];
}

/** The shared fingerprint (fingerprint.ts); short local name. */
const fingerprint = fingerprintPath;

/**
 * A guard snapshot. Review round 2 adds, for the data home's learning files:
 *  - `entries`: skills/ is compared ENTRY by entry (so a server write to one
 *    skill is told apart from a planted one), not as one directory hash;
 *  - `saved`: the pre-build bytes of lessons.json, the manifest and each
 *    skill file (null = absent), used to restore them on a quarantine;
 *  - `serverSeq`: only server writes recorded after this count as the
 *    server's (server-writes.ts).
 */
export interface TamperSnapshot {
  prints: Record<string, string>;
  /** Directory targets compared per entry -> entry name -> fingerprint. */
  entries: Record<string, Record<string, string>>;
  saved: Record<string, Buffer | null>;
  /** Wave 1 review (M1): the pre-build tree of each plugin folder (absolute path -> items; metadata only). */
  trees: Record<string, TreeItem[]>;
  /** Wave 1 re-review (m-b): where the plugin folders were copied (absent = no copy, a restore fails honestly). */
  snapshotDir?: string;
  /** The limits treeSnapshot used, reused for the comparisons after each step. */
  treeLimits: TreeLimits;
  serverSeq: number;
  dataHome?: string;
}

export interface SnapshotOptions {
  /** The data home, so its learning files get entry-level comparison + saved bytes. */
  dataHome?: string;
  /** Override TREE_LIMITS (tests). */
  treeLimits?: TreeLimits;
  /**
   * Wave 1 re-review (m-b): copy each plugin folder here (normally
   * `<home>/.guard-snapshot/<build-id>`), for the restore. Must not exist yet.
   */
  snapshotDir?: string;
}

/** Saved bytes are kept only for files up to this size. */
const MAX_SAVED_BYTES = 4 * 1024 * 1024;

function readSaved(p: string): Buffer | null | undefined {
  try {
    const st = fs.lstatSync(p);
    if (!st.isFile() || st.size > MAX_SAVED_BYTES) return undefined;
    return fs.readFileSync(p);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? null : undefined;
  }
}

function dirNames(dir: string): string[] {
  try {
    return fs.lstatSync(dir).isDirectory() ? fs.readdirSync(dir).sort() : [];
  } catch {
    return [];
  }
}

/**
 * Fingerprint every target and save the learning files' trusted content.
 * Throws when a plugin folder is too large to verify: a build must not run
 * if the guard could not see a change in it (fail closed).
 */
export function snapshotTamper(targets: readonly string[], opts: SnapshotOptions = {}): TamperSnapshot {
  const treeLimits = opts.treeLimits ?? TREE_LIMITS;
  const snap: TamperSnapshot = { prints: {}, entries: {}, saved: {}, trees: {}, treeLimits, serverSeq: serverWriteSeq() };
  if (opts.dataHome) snap.dataHome = opts.dataHome;
  if (opts.snapshotDir) snap.snapshotDir = opts.snapshotDir;
  try {
    fillSnapshot(snap, targets, opts, treeLimits);
  } catch (err) {
    // A refused snapshot (over the limits) leaves no partial copy behind.
    disposeTamperSnapshot(snap);
    throw err;
  }
  return snap;
}

/**
 * Remove a snapshot's on-disk copy (the runner calls this when the build
 * ends, ready or failed). Never throws.
 */
export function disposeTamperSnapshot(snap: TamperSnapshot | undefined): void {
  if (!snap?.snapshotDir) return;
  try {
    fs.rmSync(snap.snapshotDir, { recursive: true, force: true });
  } catch (err) {
    console.warn(`[builds] could not remove the guard snapshot ${snap.snapshotDir}: ${(err as Error).message}`);
  }
}

function fillSnapshot(snap: TamperSnapshot, targets: readonly string[], opts: SnapshotOptions, treeLimits: TreeLimits): void {
  for (const t of targets) snap.prints[t] = fingerprint(t);
  if (opts.dataHome) {
    for (const f of LEARNING_FILES) {
      const p = path.join(opts.dataHome, f);
      if (!(p in snap.prints)) continue;
      if (TREE_DIRS.has(f)) {
        const entries: Record<string, string> = {};
        for (const n of dirNames(p)) {
          const e = path.join(p, n);
          const copyTo = snap.snapshotDir ? path.join(snap.snapshotDir, f, n) : undefined;
          const t = treeSnapshot(e, treeLimits, copyTo);
          if (t.over) {
            throw new Error(
              `the build guard cannot verify ${f}/${n} in the Vault Studio data home: it is too large ` +
                `(over ${treeLimits.entries} files or ${Math.round(treeLimits.bytes / (1024 * 1024))} MiB), so a change to it could go unseen. ` +
                "Builds are refused until it is smaller (bundle the plugin into plugin.mjs, or move its node_modules out).",
            );
          }
          entries[n] = t.fp;
          snap.trees[e] = t.items;
        }
        snap.entries[p] = entries;
      } else if (ENTRY_LEVEL_DIRS.has(f)) {
        const entries: Record<string, string> = {};
        for (const n of dirNames(p)) {
          const e = path.join(p, n);
          entries[n] = fingerprint(e);
          const bytes = readSaved(e);
          if (bytes !== undefined) snap.saved[e] = bytes;
        }
        snap.entries[p] = entries;
      } else {
        const bytes = readSaved(p);
        if (bytes !== undefined) snap.saved[p] = bytes;
      }
    }
  }
}

/** Whether `p` changed from `was` to `now` only through the server's own writes. */
function serverMade(before: TamperSnapshot, p: string, was: string, now: string): boolean {
  return serverChain(p, was, before.serverSeq).end === now;
}

export function tamperFingerprint(p: string, before: TamperSnapshot): string {
  return isTreeEntry(p, before.dataHome) ? treeFingerprint(p, before.treeLimits) : fingerprint(p);
}

/**
 * The paths that changed since `before` and were not changed solely by the
 * server's own writes. A directory compared per entry reports the changed
 * entries (e.g. `skills/evil.md`), or the directory itself when it is no
 * longer a directory (replaced by a symlink or file).
 */
export function changedTargets(before: TamperSnapshot): string[] {
  const out: string[] = [];
  for (const [t, was] of Object.entries(before.prints)) {
    const entries = before.entries[t];
    if (entries) {
      const now = fingerprint(t);
      const isDirOrAbsent = (fp: string) => fp === "absent" || fp.startsWith("dir(");
      if (!isDirOrAbsent(now) || !isDirOrAbsent(was)) {
        if (now !== was) out.push(t);
        continue;
      }
      const names = new Set([...Object.keys(entries), ...dirNames(t)]);
      for (const n of [...names].sort()) {
        const e = path.join(t, n);
        const eWas = entries[n] ?? "absent";
        // Wave 1 review (M1): a plugin folder is compared as a whole tree with its own limits.
        const eNow = tamperFingerprint(e, before);
        if (eWas !== eNow && !serverMade(before, e, eWas, eNow)) out.push(e);
      }
      continue;
    }
    const now = fingerprint(t);
    if (now !== was && !serverMade(before, t, was, now)) out.push(t);
  }
  return out;
}

/** The plain-language reason for a set of changed paths. */
export function tamperMessage(changed: readonly string[], step: string, label: (p: string) => string = (p) => p): string {
  return (
    `files outside the worktree changed during ${step}: ${changed.map(label).join(", ")}. ` +
    "A build may only change files inside its worktree, so it was stopped. " +
    "If you edited Vault Studio's settings yourself while the build ran, re-run it."
  );
}

/** The outcome of quarantineLearningChanges. */
export interface QuarantineResult {
  /** Data-home relative paths dealt with completely: the changed version moved aside AND the trusted one back. */
  restored: string[];
  /**
   * Wave 1 re-review (M1-r): paths whose trusted version could NOT be put
   * back. `quarantined` says whether the build's version was at least moved
   * out of the live data home.
   */
  failed: { rel: string; error: string; quarantined: boolean }[];
}

/**
 * Review round 2: move the learning files a build changed into
 * `<home>/quarantine/<build-id>/` and put back what was there before, so
 * nothing planted (a skill, a manifest entry, a lesson, a plugin) survives
 * into the next chat or restart. The restored content is the newest
 * SERVER-written version when the server wrote the file during the build,
 * else the pre-build copy; a file that did not exist before is simply
 * removed. Only learning files are handled — other changed targets
 * (config.json, git config, …) keep the existing behaviour (the build fails
 * and names them). Never throws; failures are logged AND returned, so the
 * build error never claims a restore that did not happen (wave 1 re-review).
 */
export function quarantineLearningChanges(
  before: TamperSnapshot,
  changed: readonly string[],
  buildId: string,
  log: (msg: string) => void = (m) => console.warn(m),
): QuarantineResult {
  const result: QuarantineResult = { restored: [], failed: [] };
  const home = before.dataHome;
  if (!home) return result;
  const learning = LEARNING_FILES.map((f) => path.join(home, f));
  const isLearning = (p: string) => learning.some((l) => p === l || p.startsWith(l + path.sep));
  const qDir = path.join(home, "quarantine", buildId.replace(/[^A-Za-z0-9_-]/g, "_") || "build");
  for (const p of changed) {
    if (!isLearning(p)) continue;
    const rel = path.relative(home, p);
    let quarantined = false;
    try {
      // 1. Move whatever is there now (file, symlink, or a dir that replaced skills/) aside.
      let present = true;
      try {
        fs.lstatSync(p);
      } catch {
        present = false;
      }
      if (present) {
        const dest = path.join(qDir, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        // Quarantine is not a trusted content update: recording absence would erase
        // the latest server-written bytes and mask a later deletion after restore.
        fs.renameSync(p, dest);
        quarantined = true;
      }
      // 2. Restore the trusted content; counted as restored only once it succeeded.
      if (before.entries[p]) {
        // skills/ (or plugins/) itself was replaced: recreate it and its pre-build entries.
        serverWrite(p, () => fs.mkdirSync(p, { recursive: true }));
        const inner: string[] = [];
        for (const n of Object.keys(before.entries[p]!)) {
          try {
            restoreEntry(path.join(p, n), before);
          } catch (err) {
            inner.push(`${n}: ${(err as Error).message}`);
          }
        }
        if (inner.length > 0) throw new Error(inner.join("; "));
      } else {
        restoreEntry(p, before);
      }
      result.restored.push(rel);
    } catch (err) {
      const error = (err as Error).message;
      result.failed.push({ rel, error, quarantined });
      log(`[builds] could not restore ${rel} (${error})${quarantined ? `; the build's version is in quarantine/${path.basename(qDir)}/` : ""}.`);
    }
  }
  return result;
}

/**
 * Restore one changed path: a plugin folder gets its whole saved tree back
 * from the on-disk snapshot (one folder at a time; a folder that did not
 * exist before stays removed), anything else its saved bytes. Throws when
 * the trusted version cannot be put back. The server never writes plugins/
 * itself, so the tree restore is not routed through serverWrite. Only
 * called after the changed version was moved aside, so `p` is free.
 */
function restoreEntry(p: string, before: TamperSnapshot): void {
  if (isTreeEntry(p, before.dataHome)) {
    const tree = before.trees[p];
    if (!tree) return; // absent before the build: it stays removed
    const wantFp = before.entries[path.dirname(p)]?.[path.basename(p)];
    if (!before.snapshotDir || !before.dataHome || wantFp === undefined) throw new Error("no saved copy was taken");
    const from = path.join(before.snapshotDir, path.relative(before.dataHome, p));
    writeTree(p, tree, from, wantFp, before.treeLimits);
    return;
  }
  restore(p, before);
}

/** Write back the trusted bytes of one learning file (see quarantineLearningChanges). */
function restore(p: string, before: TamperSnapshot): void {
  const wasFp = entryWas(before, p);
  const chain = serverChain(p, wasFp, before.serverSeq);
  const bytes = chain.advanced && chain.bytes !== undefined ? chain.bytes : before.saved[p];
  // Import my skills: an imported skill is a FOLDER in skills/, and only file
  // bytes are saved. It was moved to quarantine and cannot be put back here,
  // so say so (reported as not restored) instead of claiming a restore.
  if (bytes === undefined && entryWas(before, p).startsWith("dir(")) {
    throw new Error(`an imported skill folder is not restored by the guard; import it again from ${SP.skills}`);
  }
  if (bytes === undefined || bytes === null) return; // absent before (or unknown): leave it removed
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.restore-${process.pid}.tmp`;
  fs.writeFileSync(tmp, bytes);
  serverWrite(p, () => fs.renameSync(tmp, p), { fromFile: tmp });
}

/** The pre-build fingerprint of a target or of an entry of an entry-level dir. */
function entryWas(before: TamperSnapshot, p: string): string {
  if (p in before.prints) return before.prints[p]!;
  const dir = path.dirname(p);
  return before.entries[dir]?.[path.basename(p)] ?? "absent";
}

/**
 * Compare now against `before`; returns a plain-language reason naming the
 * changed files (relative to the data home / repo where possible), or
 * undefined when nothing changed.
 */
export function tamperProblem(before: TamperSnapshot, step: string, label: (p: string) => string = (p) => p): string | undefined {
  const changed = changedTargets(before);
  if (changed.length === 0) return undefined;
  return tamperMessage(changed, step, label);
}
