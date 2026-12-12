/**
 * shared/projects.ts — one project list.
 *
 * A Vault Brain project (a folder of notes) and a Builds project (a git
 * folder Studio can build in) are the same thing when they are the same
 * folder. `mergeProjects` joins the two lists on the folder's real path, so
 * the app shows one row per folder. Pure: the file-system calls are passed
 * in, so the matching rules are tested in node on any platform.
 */
import type { BrainProject, BuildProject } from "./types.js";

/** One row of the project list: a folder, with its notes and/or its build set-up. */
export interface StudioProject {
  /** The match key (see projectPathKey). Stable when builds are set up later. */
  key: string;
  name: string;
  /** The folder's real absolute path. */
  path: string;
  /** The folder is the top of a git checkout (builds need that). */
  git: boolean;
  /**
   * False when the folder's full path could not be worked out: `path` is
   * then only the Brain's short label, and nothing is known about git.
   * Absent on every other row.
   */
  pathKnown?: false;
  /** Present when Vault Brain reads notes in the folder. */
  brain?: BrainProject;
  /** Present when builds are set up for the folder. */
  build?: BuildProject;
}

/** A drive letter, a UNC share or a backslash: the path is written the Windows way. */
export function looksWindowsPath(p: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\") || (p.includes("\\") && !p.startsWith("/"));
}

/**
 * The key two paths share when they are the same folder: forward slashes, no
 * trailing slash, and lower case on Windows (its file names ignore case).
 */
export function projectPathKey(p: string, windows: boolean = looksWindowsPath(p)): string {
  let k = p.trim().replace(/\\/g, "/");
  // Keep a root ("/" or "C:/") whole; strip the trailing slash of anything longer.
  if (k.length > 1 && !/^[A-Za-z]:\/$/.test(k)) k = k.replace(/\/+$/, "");
  return windows ? k.toLowerCase() : k;
}

/**
 * A Brain project's folder from its root and dir (dir "." is the Brain folder
 * itself). The Brain shows a root by a short label, not its full path, so
 * with a label this is only good for display; pass the full root for a path.
 */
export function brainProjectPath(p: Pick<BrainProject, "root" | "dir">): string {
  const root = p.root.replace(/[\\/]+$/, "");
  if (p.dir === "." || p.dir === "") return root || p.root;
  return `${root}${looksWindowsPath(p.root) ? "\\" : "/"}${p.dir}`;
}

export interface MergeProjectsInput {
  brain: readonly BrainProject[];
  builds: readonly BuildProject[];
  /** The server runs on Windows: paths match without regard to case. */
  windows: boolean;
  /** The folder's real path (symlinks followed), or undefined when it cannot be read. */
  realpath: (p: string) => string | undefined;
  /**
   * The full path of a Brain project's folder, or undefined when it cannot be
   * worked out (the Brain names its folders by a short label, see brain.ts).
   */
  brainPath: (p: BrainProject) => string | undefined;
  /** Whether the folder is the top of a git checkout. */
  isGit: (realPath: string) => boolean;
}

/**
 * One list from both: rows that are the same real folder are joined. The
 * name is the one the user gave the build set-up, else the notes' name.
 * Sorted by name, then path, so the order does not jump between reads.
 */
export function mergeProjects(input: MergeProjectsInput): StudioProject[] {
  const rows = new Map<string, StudioProject>();
  const real = (p: string): string => input.realpath(p) ?? p;
  for (const build of input.builds) {
    const path = real(build.repoPath);
    const key = projectPathKey(path, input.windows);
    // A registered build project was checked as a git top level when it was saved.
    if (!rows.has(key)) rows.set(key, { key, name: build.name, path, git: true, build });
  }
  for (const brain of input.brain) {
    const full = input.brainPath(brain);
    if (full === undefined) {
      // No full path: the row still shows (by its label), but can match nothing and take no builds.
      rows.set(`brain:${brain.id}`, { key: `brain:${brain.id}`, name: brain.name, path: brainProjectPath(brain), git: false, pathKnown: false, brain });
      continue;
    }
    const path = real(full);
    const key = projectPathKey(path, input.windows);
    const row = rows.get(key);
    if (row) {
      // The same folder listed under two Brain folders: the first one stays.
      if (!row.brain) row.brain = brain;
    } else {
      rows.set(key, { key, name: brain.name, path, git: input.isGit(path), brain });
    }
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}
