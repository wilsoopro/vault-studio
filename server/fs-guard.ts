/**
 * server/fs-guard.ts — small, strict filesystem checks shared by the wave 1
 * readers (data-home plugins, the notes vault, intro assets).
 *
 * Security: each reader answers the same question — "does this path, after
 * every symlink is followed, still live inside the directory I trust?" — so
 * the answer is computed in ONE place, with realpath on both sides and a
 * path-boundary-safe comparison (`/a/bc` is not inside `/a/b`).
 */
import fs from "node:fs";
import path from "node:path";

/** True if `child` is `root` or lives beneath it. Both must already be absolute and normalised. */
export function isWithin(child: string, root: string): boolean {
  const rel = path.relative(root, child);
  // `..` as a whole segment leaves root; a child NAMED `..x` does not.
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/** realpath, or undefined when the path does not exist (any other error propagates). */
export function realpathOrUndefined(p: string): string | undefined {
  try {
    return fs.realpathSync(p);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw err;
  }
}

/**
 * The checked absolute path of one allow-listed file in a trusted folder, or
 * undefined. `name` is only ever a key of `files` (never joined from request
 * input unchecked); the folder and the file must be real (no symlink), and
 * the file's realpath must stay inside the folder's.
 */
export function allowListedFile(dir: string, name: string, files: ReadonlyMap<string, string>): string | undefined {
  if (!files.has(name)) return undefined;
  const dirStat = lstatOrUndefined(dir);
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return undefined;
  const file = path.join(dir, name);
  const st = lstatOrUndefined(file);
  if (!st || st.isSymbolicLink() || !st.isFile()) return undefined;
  const realDir = realpathOrUndefined(dir);
  const realFile = realpathOrUndefined(file);
  if (!realDir || !realFile || !isWithin(realFile, realDir)) return undefined;
  return realFile;
}

/** lstat (does NOT follow a final symlink), or undefined when absent. */
export function lstatOrUndefined(p: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(p);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw err;
  }
}

/**
 * Resolve `target` through every symlink and confirm it is inside the REAL
 * path of `root`. Returns the resolved path, `"missing"` when target (or root)
 * does not exist, or `"outside"` when it resolves beyond root.
 */
export function resolveInside(target: string, root: string): string | "missing" | "outside" {
  const realRoot = realpathOrUndefined(path.resolve(root));
  if (!realRoot) return "missing";
  const real = realpathOrUndefined(path.resolve(target));
  if (!real) return "missing";
  return isWithin(real, realRoot) ? real : "outside";
}

/** lexists: true when `p` exists as anything, a dangling symlink included (lstat, never follows). */
export function lexists(p: string): boolean {
  return lstatOrUndefined(p) !== undefined;
}

/**
 * Wave 7 review (m3): where `p` would land once created — the realpath of its
 * deepest existing ancestor joined with the rest. Lexical, plus that one
 * realpath; creates nothing. Used to refuse the data home with a clear
 * message before any mkdir.
 */
export function plannedRealPath(p: string): string {
  let probe = path.resolve(p);
  while (!lexists(probe)) {
    const up = path.dirname(probe);
    if (up === probe) break;
    probe = up;
  }
  const real = realpathOrUndefined(probe) ?? probe;
  return path.join(real, path.relative(probe, path.resolve(p)));
}

/**
 * Wave 7: resolve `<realRoot>/<rel>` as a folder Vault Studio may WRITE into,
 * creating missing segments when `create` is set. `realRoot` must already be
 * a realpath.
 *
 * Security: the deepest part of the path that already exists is resolved
 * through every symlink and must still be a folder inside realRoot BEFORE
 * anything is created, so `mkdir -p` can never create folders through a link
 * that leads out (a symlinked `Calendar/` pointing elsewhere is refused and
 * nothing is created at its target). The finished folder is resolved again
 * afterwards (a swap between the check and the mkdir is caught).
 *
 * Wave 7 review (m3): `avoid` lists folders nothing may be created in (the
 * data home). Each is matched against the lexical target AND the realpath of
 * the deepest existing folder BEFORE any mkdir, so a refused folder is never
 * created, and against the finished folder after.
 */
export function ensureDirInside(realRoot: string, rel: string, create: boolean, avoid: readonly string[] = []): string | "outside" | "missing" {
  const target = path.resolve(realRoot, rel);
  if (!isWithin(target, realRoot)) return "outside";
  const avoided = (p: string): boolean => avoid.some((a) => isWithin(p, a));
  if (avoided(target)) return "outside";
  let probe = target;
  while (!lexists(probe)) {
    const up = path.dirname(probe);
    if (up === probe || !isWithin(up, realRoot)) return "outside";
    probe = up;
  }
  const realProbe = realpathOrUndefined(probe);
  if (!realProbe || !isWithin(realProbe, realRoot)) return "outside";
  if (!fs.statSync(realProbe).isDirectory()) return "outside";
  // The folder that WOULD be created, through the resolved parent.
  const realTarget = path.join(realProbe, path.relative(probe, target));
  if (avoided(realProbe) || avoided(realTarget)) return "outside";
  if (probe !== target) {
    if (!create) return "missing";
    fs.mkdirSync(realTarget, { recursive: true });
  }
  const real = realpathOrUndefined(target);
  if (!real || !isWithin(real, realRoot) || !fs.statSync(real).isDirectory() || avoided(real)) return "outside";
  return real;
}

/**
 * Wave 7: read a regular file WITHOUT following a final symlink (O_NOFOLLOW:
 * a link swapped in after an lstat check fails the open instead of being
 * read). Returns undefined when the file does not exist.
 */
export function readFileNoFollow(p: string): string | undefined {
  let fd: number;
  try {
    fd = fs.openSync(p, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error("not a regular file");
    return fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Wave 7: replace `<dir>/<name>` with `content` atomically: write a fresh
 * temp file beside it (exclusive create, so a planted temp name is refused),
 * then rename it into place. rename() replaces a symlink itself rather than
 * writing through it, so a link swapped in after the caller's lstat check is
 * replaced, never followed. `dir` must already be a checked realpath.
 * Overhaul W2-D: `content` may be bytes (a Files-view upload).
 */
export function writeFileAtomic(dir: string, name: string, content: string | Uint8Array, mode = 0o644): void {
  const tmp = path.join(dir, `.${name}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`);
  fs.writeFileSync(tmp, content, { flag: "wx", mode });
  try {
    fs.renameSync(tmp, path.join(dir, name));
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* the temp file is already gone */
    }
    throw err;
  }
}
