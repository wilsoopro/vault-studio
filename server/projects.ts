/**
 * server/projects.ts — GET /api/projects: the one project list.
 *
 * Vault Brain projects (folders of notes) and Builds projects (git folders)
 * are joined on the folder's real path (shared/projects.ts), so a folder that
 * is both shows once. Read-only: nothing is written and no command is run.
 * Whether a notes-only folder could take builds is judged by a `.git` entry
 * at its top; registering it still goes through the build runner's own checks.
 *
 * The Brain names a folder by a short label (brain.ts rootLabel), and two
 * folders can share one. So a Brain project's full path is the folder the
 * scan itself read it from (kept on the server beside the snapshot); the
 * label is only a fallback, and it never guesses between two folders.
 */
import fs from "node:fs";
import path from "node:path";
import type { Router } from "express";
import type { BrainProject, BrainSnapshot, BuildProject } from "../shared/types.js";
import { mergeProjects, type StudioProject } from "../shared/projects.js";
import { rootLabel } from "./brain.js";
import { RateLimiter } from "./automations/webhook.js";

export interface ProjectRouteDeps {
  /**
   * The current Vault Brain snapshot (cached by the Brain routes) and each
   * project's own folder by project id (never sent to the page as is).
   */
  brain: () => Promise<{ snapshot: Pick<BrainSnapshot, "projects">; dirs?: Readonly<Record<string, string>> }>;
  log?: (line: string) => void;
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

/** Each configured Brain folder with the label the Brain shows it by. */
export type LabelledRoot = { configured: string; label: string };

/** The labels of the configured Brain folders, worked out once per request. */
export function labelRoots(roots: readonly string[], vaultRoot: string | undefined): LabelledRoot[] {
  return roots.map((configured) => ({ configured, label: rootLabel(configured, vaultRoot) }));
}

/**
 * The full path of a Brain project's folder when the scan did not say it:
 * the configured Brain folder whose label is the project's root, plus the
 * project's dir. Two folders can share a label (the same folder name in two
 * places). When more than one of them holds a folder of that name, nothing
 * says which one the project is, so the answer is undefined: a wrong folder
 * must never be offered for builds.
 */
export function brainProjectFolder(p: Pick<BrainProject, "root" | "dir">, roots: readonly LabelledRoot[]): string | undefined {
  let found: string | undefined;
  for (const r of roots) {
    if (r.label !== p.root) continue;
    const dir = path.resolve(r.configured, p.dir);
    if (!isDir(dir)) continue;
    if (found !== undefined && realpath(found) !== realpath(dir)) return undefined;
    found = dir;
  }
  return found;
}

export interface ListStudioProjectsInput {
  snapshot: Pick<BrainSnapshot, "projects">;
  builds: readonly BuildProject[];
  brainRoots: readonly string[];
  vaultRoot?: string | undefined;
  /**
   * Project id -> the folder the Brain scan read it from (brain.ts scanBrain).
   * With it, no label is matched at all; without an entry the label is the
   * fallback (brainProjectFolder).
   */
  dirs?: Readonly<Record<string, string>> | undefined;
  /** Defaults to the platform the server runs on. */
  windows?: boolean;
}

/** The joined list for the given snapshot and build projects. */
export function listStudioProjects(input: ListStudioProjectsInput): StudioProject[] {
  // Labels cost a realpath per Brain folder: worked out once, and only when a project needs them.
  let labelled: LabelledRoot[] | undefined;
  return mergeProjects({
    brain: input.snapshot.projects,
    builds: input.builds,
    windows: input.windows ?? process.platform === "win32",
    realpath,
    isGit: hasGitEntry,
    brainPath: (p) => {
      const known = input.dirs && Object.hasOwn(input.dirs, p.id) ? input.dirs[p.id] : undefined;
      if (known !== undefined) return known;
      labelled ??= labelRoots(input.brainRoots, input.vaultRoot);
      return brainProjectFolder(p, labelled);
    },
  });
}

/** Reads of the project list per minute (the page reads it after each action, not in a loop). */
export const PROJECTS_PER_MIN = 120;

export function registerProjectRoutes(api: Router, deps: ProjectRouteDeps): void {
  const limiter = new RateLimiter();
  api.get("/projects", (_req, res) => {
    if (!limiter.tryAcquire("projects", PROJECTS_PER_MIN)) {
      res.status(429).json({ error: "rate limit exceeded" });
      return;
    }
    const list = (snapshot: Pick<BrainSnapshot, "projects">, dirs?: Readonly<Record<string, string>>): StudioProject[] => {
      const { roots, vaultRoot } = deps.brainRoots();
      return listStudioProjects({ snapshot, builds: deps.buildProjects(), brainRoots: roots, vaultRoot, dirs });
    };
    deps
      .brain()
      .then(
        (b) => res.json({ projects: list(b.snapshot, b.dirs) }),
        // The Brain scan failing must not hide the Builds projects.
        () => res.json({ projects: list({ projects: [] }), brainError: true }),
      )
      // A throw while the list is put together (reading the Builds projects,
      // for one) must still answer: without this the request would hang.
      .catch((err: unknown) => {
        deps.log?.(`[projects] the project list failed (${(err as Error).name})`);
        if (!res.headersSent) res.status(500).json({ error: "the project list could not be read" });
      });
  });
}
