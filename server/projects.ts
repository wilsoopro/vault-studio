/**
 * server/projects.ts — GET /api/projects: the one project list.
 *
 * Vault Brain projects (folders of notes) and Builds projects (git folders)
 * are joined on the folder's real path (shared/projects.ts), so a folder that
 * is both shows once. Read-only: nothing is written and no command is run.
 * Whether a notes-only folder could take builds is judged by a `.git` entry
 * at its top; registering it still goes through the build runner's own checks.
 *
 * The Brain names a folder by a short label (brain.ts rootLabel), so a Brain
 * project's full path is worked out here from the configured Brain folders.
 */
import fs from "node:fs";
import path from "node:path";
import type { Router } from "express";
import type { BrainProject, BrainSnapshot, BuildProject } from "../shared/types.js";
import { mergeProjects, type StudioProject } from "../shared/projects.js";
import { rootLabel } from "./brain.js";

export interface ProjectRouteDeps {
  /** The current Vault Brain snapshot (cached by the Brain routes). */
  brain: () => Promise<BrainSnapshot>;
  /** Every registered Builds project. */
  buildProjects: () => BuildProject[];
  /** The Brain folders as configured, and vault.root (both decide a folder's label). */
  brainRoots: () => { roots: readonly string[]; vaultRoot?: string | undefined };
}

function realpath(p: string): string | undefined {
  try {
    return fs.realpathSync(path.resolve(p));
  } catch {
    return undefined;
  }
}

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** A `.git` folder (or the file a linked worktree has) at the top of the folder. */
function hasGitEntry(dir: string): boolean {
  try {
    fs.lstatSync(path.join(dir, ".git"));
    return true;
  } catch {
    return false;
  }
}

/**
 * The full path of a Brain project's folder: the configured Brain folder
 * whose label is the project's root, plus the project's dir. Two folders can
 * share a label (the same folder name in two places); the first one that
 * holds the project's folder is taken.
 */
export function brainProjectFolder(p: Pick<BrainProject, "root" | "dir">, roots: readonly string[], vaultRoot: string | undefined): string | undefined {
  for (const configured of roots) {
    if (rootLabel(configured, vaultRoot) !== p.root) continue;
    const dir = path.resolve(configured, p.dir);
    if (isDir(dir)) return dir;
  }
  return undefined;
}

export interface ListStudioProjectsInput {
  snapshot: Pick<BrainSnapshot, "projects">;
  builds: readonly BuildProject[];
  brainRoots: readonly string[];
  vaultRoot?: string | undefined;
  /** Defaults to the platform the server runs on. */
  windows?: boolean;
}

/** The joined list for the given snapshot and build projects. */
export function listStudioProjects(input: ListStudioProjectsInput): StudioProject[] {
  return mergeProjects({
    brain: input.snapshot.projects,
    builds: input.builds,
    windows: input.windows ?? process.platform === "win32",
    realpath,
    isGit: hasGitEntry,
    brainPath: (p) => brainProjectFolder(p, input.brainRoots, input.vaultRoot),
  });
}

export function registerProjectRoutes(api: Router, deps: ProjectRouteDeps): void {
  api.get("/projects", (_req, res) => {
    const list = (snapshot: Pick<BrainSnapshot, "projects">): StudioProject[] => {
      const { roots, vaultRoot } = deps.brainRoots();
      return listStudioProjects({ snapshot, builds: deps.buildProjects(), brainRoots: roots, vaultRoot });
    };
    deps.brain().then(
      (snapshot) => res.json({ projects: list(snapshot) }),
      // The Brain scan failing must not hide the Builds projects.
      () => res.json({ projects: list({ projects: [] }), brainError: true }),
    );
  });
}
