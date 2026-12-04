/**
 * server/tools/sandbox.ts — filesystem confinement for file tools.
 *
 * Every file path a tool touches is resolved to a real, absolute path and
 * checked to live inside one of the configured workspace roots. The resolution
 * follows symlinks (via realpath) so a symlink pointing OUTSIDE a root is
 * rejected, and it works for not-yet-existing targets (write/create) by
 * realpath-resolving the longest existing ancestor and treating the remaining,
 * necessarily-literal segments as safe.
 */
import fs from "node:fs";
import path from "node:path";
import type { FsDeny, FsDenyKind } from "../fs-deny.js";

export class SandboxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SandboxError";
  }
}

/** True if `child` is `root` or lives beneath it (path-boundary safe). */
function isWithin(child: string, root: string): boolean {
  const rel = path.relative(root, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Review round 3: on a case-insensitive filesystem (the default on macOS and
 * Windows) `<home>/Skills` IS `<home>/skills`, so protected-path comparisons
 * fold case there — the same rule providers/cli/passthrough.ts applies to
 * credential stores. Linux keeps exact comparison (a different directory).
 */
function caseInsensitiveFs(platform: NodeJS.Platform): boolean {
  return platform === "darwin" || platform === "win32";
}

/** isWithin, case-folded on a case-insensitive filesystem. */
function isWithinFs(child: string, root: string, ci: boolean): boolean {
  return ci ? isWithin(child.toLowerCase(), root.toLowerCase()) : isWithin(child, root);
}

/**
 * realpath the longest existing prefix of `p`, then re-append the trailing
 * segments that do not yet exist. Those trailing segments cannot be symlinks
 * (they don't exist), so this is safe against symlinked-ancestor escape.
 */
function realpathNearest(p: string): string {
  let current = path.resolve(p);
  const trailing: string[] = [];
  for (;;) {
    try {
      const real = fs.realpathSync(current);
      if (trailing.length === 0) return real;
      return path.join(real, ...trailing.reverse());
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      const parent = path.dirname(current);
      if (parent === current) {
        // Reached the filesystem root with nothing existing; return literal.
        return path.join(current, ...trailing.reverse());
      }
      trailing.push(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Real, absolute workspace roots: each root realpath'd (a root that does not
 * exist yet is kept literal, so containment still holds), duplicates dropped.
 */
function realRoots(roots: readonly string[]): string[] {
  if (roots.length === 0) throw new SandboxError("no workspace roots configured");
  const out: string[] = [];
  for (const r of roots) {
    const abs = path.resolve(r);
    let real: string;
    try {
      real = fs.realpathSync(abs);
    } catch {
      real = abs;
    }
    if (!out.includes(real)) out.push(real);
  }
  return out;
}

export class Sandbox {
  /**
   * S2: the real roots, replaced whole by setRoots (one array swap, so a
   * check that is running sees either the old list or the new one, never a
   * mix). Every consumer holds this one Sandbox object and reads `roots` per
   * call, so a swap is seen by the next tool call, Files request or build.
   */
  private current: string[];
  /**
   * Review round 2: paths no file-WRITING tool may touch even inside a root —
   * the data home's guarded files (settings, secrets, token, agents, lessons,
   * skills, skills manifest). Kept as given and realpath-resolved on every
   * check, so a later symlink in an ancestor cannot move them out of reach.
   */
  private readonly protectedPaths: string[];
  /** Review round 3: fold case for protected-path checks (darwin / win32). */
  private readonly caseInsensitive: boolean;
  /**
   * S5 (gap 4): the credential / home-dotfile deny list shared with the Files
   * view (server/fs-deny.ts). When set, `confine` — and so every READ tool,
   * the shell's cwd and every write — refuses it. Unset (unit tests that
   * build a bare sandbox) keeps containment only.
   */
  private readonly deny: FsDeny | undefined;

  constructor(roots: string[], opts: { protectedPaths?: readonly string[]; platform?: NodeJS.Platform; deny?: FsDeny } = {}) {
    this.current = realRoots(roots);
    this.protectedPaths = (opts.protectedPaths ?? []).map((p) => path.resolve(p));
    this.caseInsensitive = caseInsensitiveFs(opts.platform ?? process.platform);
    this.deny = opts.deny;
  }

  /** Real, absolute workspace roots. */
  get roots(): readonly string[] {
    return this.current;
  }

  /**
   * S2: replace the root set live (Settings > Folders), with the same
   * realpath and de-duplication rules as the constructor. An empty list is
   * refused (SandboxError) and leaves the old roots in force. The protected
   * paths never change.
   */
  setRoots(roots: readonly string[]): void {
    this.current = realRoots(roots);
  }

  /**
   * Resolve `target` (absolute, or relative to the first root) to a safe real
   * path inside a workspace root, or throw SandboxError. Use this before ANY
   * fs operation in a file tool. S5: a credential folder or a dot entry
   * directly under the user home is refused too (see `deny`), matched on the
   * lexical and the real path, unless the root it is reached through was
   * itself configured inside that folder.
   */
  confine(target: string): string {
    const { abs, real } = this.contain(target);
    this.refuseDenied(target, abs, real);
    return real;
  }

  /** Containment only: the lexical and real path of `target`, or throw when it escapes every root. */
  private contain(target: string): { abs: string; real: string } {
    const base = this.roots[0]!;
    const abs = path.isAbsolute(target) ? target : path.resolve(base, target);
    const real = realpathNearest(abs);
    if (!this.roots.some((root) => isWithin(real, root))) throw new SandboxError(`path escapes workspace roots: ${target}`);
    return { abs, real };
  }

  /** S5: throw when the deny list refuses the path (see `confine`). */
  private refuseDenied(target: string, abs: string, real: string): void {
    const kind = this.deniedKind(abs, real);
    if (kind === "credential") throw new SandboxError(`refused: ${target} is a credential or settings folder; agent tools may not open it`);
    if (kind === "home-dot") throw new SandboxError(`refused: ${target} is a hidden file under the home folder; agent tools may not open it`);
  }

  /**
   * S5: true when `p` (a path inside a root, e.g. an entry a directory walk
   * found) is on the deny list. list_dir, glob and grep use it to skip such
   * entries, so a walk over a root holding the home never lists or reads them.
   */
  isDenied(p: string): boolean {
    if (!this.deny) return false;
    return this.deniedKind(p, realpathNearest(p)) !== null;
  }

  /** The deny verdict for a lexical path and its real path: refused only if EVERY root holding it refuses it. */
  private deniedKind(abs: string, real: string): FsDenyKind | null {
    if (!this.deny) return null;
    let kind: FsDenyKind | null = null;
    for (const root of this.roots) {
      if (!isWithin(real, root)) continue;
      const k = this.deny.check(abs, root) ?? this.deny.check(real, root);
      if (k === null) return null;
      kind = k;
    }
    return kind;
  }

  /**
   * Review round 2: `confine` for a WRITE. Additionally refuses a target whose
   * real path (symlinks followed) is, or is under, a protected data-home path,
   * whatever the approval mode — the agent may never write what the server
   * trusts (its settings, lessons, accepted skills or their manifest). On a
   * case-insensitive filesystem the comparison folds case (review round 3).
   */
  confineWrite(target: string): string {
    // S5: the protected-file and .git refusals keep their own messages, so the
    // read deny list is applied after them.
    const { abs, real } = this.contain(target);
    for (const p of this.protectedPaths) {
      if (isWithinFs(real, realpathNearest(p), this.caseInsensitive)) {
        throw new SandboxError(`refused: ${target} is a protected Vault Studio data-home file; agent tools may not write it`);
      }
    }
    // Wave 4 review (MAJOR 1): nothing inside a `.git` folder (or a `.git`
    // gitfile) under any workspace root. Git runs programs named in its
    // config (filters, hooks, fsmonitor) and attributes there, and the
    // Command Centre's Sync card and the build runner run git in these repos;
    // an agent write would turn a file edit into code execution. A bare repo
    // under another folder name is not covered (docs/CONFIG.md says so).
    for (const root of this.roots) {
      if (!isWithin(real, root)) continue;
      const parts = path.relative(root, real).split(path.sep);
      if (parts.some((seg) => (this.caseInsensitive ? seg.toLowerCase() : seg) === ".git")) {
        throw new SandboxError(`refused: ${target} is inside a .git folder; agent tools may not write git's own files`);
      }
    }
    this.refuseDenied(target, abs, real);
    return real;
  }
}
