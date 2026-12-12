/**
 * server/brain-starter.ts — "No notes yet? Make a starter": write a short
 * STATE.md into a folder so it shows up in Vault Brain as a project.
 *
 * Security decisions:
 *  - the folder must already exist and, by REALPATH, be an allowed folder
 *    (workspaceRoots) or inside one; a symlink that leads out is refused;
 *  - a hidden (dot) folder inside an allowed folder is refused;
 *  - an existing STATE.md is never replaced: the path check refuses it, and
 *    the write itself is exclusive (`wx`), which also refuses a symlink that
 *    was put there between the check and the write;
 *  - the file's text is fixed here; nothing from the request is written
 *    except the folder's own name as the title.
 */
import fs from "node:fs";
import path from "node:path";
import { isWithin, lexists, realpathOrUndefined } from "./fs-guard.js";

export const STARTER_FILE = "STATE.md";
const PATH_MAX = 4096;

export type StarterTarget = { ok: true; file: string; name: string } | { ok: false; status: 400 | 403 | 404 | 409; error: string };

/** Where the starter would be written for `folder`, or why not. Creates nothing. */
export function starterTarget(
  folder: unknown,
  workspaceRoots: readonly string[],
  /** Whether a real path is a folder; throws when it is gone (replaced in tests). */
  statFolder: (real: string) => boolean = (real) => fs.statSync(real).isDirectory(),
): StarterTarget {
  if (typeof folder !== "string" || folder.trim() === "") return { ok: false, status: 400, error: "folder must be a folder path" };
  if (folder.includes("\0") || folder.length > PATH_MAX) return { ok: false, status: 400, error: "folder is not a valid folder path" };
  if (!path.isAbsolute(folder)) return { ok: false, status: 400, error: "folder must be an absolute path" };
  // Containment first, on the path as written, so a path outside the allowed
  // folders gets the same answer whether or not it exists.
  const roots = workspaceRoots.map((r) => realpathOrUndefined(path.resolve(r)) ?? path.resolve(r));
  const real = realpathOrUndefined(path.resolve(folder));
  const root = roots.find((r) => isWithin(real ?? path.resolve(folder), r));
  if (root === undefined) return { ok: false, status: 403, error: "that folder is not inside your allowed folders; add it first" };
  if (!real) return { ok: false, status: 404, error: "that folder does not exist" };
  // The folder can vanish between the realpath and here: that is a 404, never a throw.
  let isFolder: boolean;
  try {
    isFolder = statFolder(real);
  } catch {
    return { ok: false, status: 404, error: "that folder does not exist" };
  }
  if (!isFolder) return { ok: false, status: 400, error: "that path is not a folder" };
  if (path.relative(root, real).split(path.sep).some((part) => part.startsWith("."))) {
    return { ok: false, status: 403, error: "that is a hidden folder; pick a normal folder" };
  }
  const file = path.join(real, STARTER_FILE);
  // lexists: a dangling symlink named STATE.md counts as existing too.
  if (lexists(file)) return { ok: false, status: 409, error: "that folder already has a STATE.md; it was left as it is" };
  return { ok: true, file, name: path.basename(real) || "Project" };
}

/** The starter's text: a title, the date, one bold line the Brain shows as the headline. */
export function starterText(name: string, now: Date): string {
  const title = name.replace(/[\r\n]+/g, " ").trim().slice(0, 120) || "Project";
  return [
    `# ${title}`,
    "",
    `**Last updated:** ${now.toISOString().slice(0, 10)}`,
    "",
    "**New project. Say what it is in one line.**",
    "",
    "## Now",
    "",
    "- What you are working on.",
    "",
    "## Next",
    "",
    "- What comes after that.",
    "",
  ].join("\n");
}

/** Write the starter. Exclusive create: an existing file (or symlink) makes it fail with 409. */
export function writeStarter(folder: unknown, workspaceRoots: readonly string[], now: Date): StarterTarget {
  const target = starterTarget(folder, workspaceRoots);
  if (!target.ok) return target;
  try {
    fs.writeFileSync(target.file, starterText(target.name, now), { encoding: "utf8", flag: "wx" });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EEXIST") return { ok: false, status: 409, error: "that folder already has a STATE.md; it was left as it is" };
    return { ok: false, status: 403, error: `could not write there (${code ?? "error"}); pick a folder you can write to` };
  }
  return target;
}
