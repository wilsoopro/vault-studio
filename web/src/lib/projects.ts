/**
 * web/src/lib/projects.ts — helpers for the Projects page, the New project
 * form and the active project (the one named at the top of the left menu).
 * Pure: storage and the server calls are passed in, so the rules are tested
 * in node without a browser.
 */
import type { Build, BuildProject } from "@shared/types";
import type { StudioProject } from "@shared/projects";
import type { AddBrainFolderResult } from "./brain-folders";

/* ---------------------------- active project ---------------------------- */

/** localStorage key: the active project's key, per browser. Absent = No project. */
export const ACTIVE_PROJECT_KEY = "vault-studio.active-project";

export function readActiveProject(storage: Pick<Storage, "getItem"> | undefined): string | undefined {
  try {
    const v = storage?.getItem(ACTIVE_PROJECT_KEY);
    return v ? v : undefined;
  } catch {
    return undefined;
  }
}

export function persistActiveProject(storage: Pick<Storage, "setItem" | "removeItem"> | undefined, key: string | undefined): void {
  try {
    if (key) storage?.setItem(ACTIVE_PROJECT_KEY, key);
    else storage?.removeItem(ACTIVE_PROJECT_KEY);
  } catch {
    /* storage blocked: the choice just is not remembered */
  }
}

/** The active project's row, or undefined for "No project" or a project that is gone. */
export function activeProjectOf(projects: readonly StudioProject[], key: string | undefined): StudioProject | undefined {
  return key ? projects.find((p) => p.key === key) : undefined;
}

/** The label at the top of the left menu. */
export const NO_PROJECT_LABEL = "No project";

/* ------------------------------ New project ----------------------------- */

export type StartFrom = "blank" | "folder";

export interface NewProjectDraft {
  name: string;
  startFrom: StartFrom;
  /** "From a folder I have": the picked folder. */
  folder?: string | undefined;
}

/** Why the form cannot be sent yet, in one line, or undefined when it can. */
export function newProjectProblem(d: NewProjectDraft): string | undefined {
  const name = d.name.trim();
  if (!name) return "Give the project a name.";
  if (name.length > 120) return "Use a shorter name (120 characters at most).";
  if (d.startFrom === "folder" && !d.folder?.trim()) return "Pick the folder first.";
  return undefined;
}

/** Shown BEFORE the user confirms a folder Studio may not use yet. */
export const FOLDER_ACCESS_LINE = "Studio will get read and write access to this folder.";

/** The one-line reason builds cannot be set up, with its one fix. */
export const NEEDS_GIT_LINE = "Builds need a git folder. Run git init in the folder, then press Refresh.";

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/[.\s]+$/, "");

/** The server's "not a git repository" refusal (runner.ts validateRepoPath). */
export function isNotGitError(e: unknown): boolean {
  return /not a git repository/i.test(e instanceof Error ? e.message : String(e));
}

/** One red line with one fix, from a refused "Set up builds" or "From a folder I have". */
export function setUpBuildsError(e: unknown): string {
  if (isNotGitError(e)) return NEEDS_GIT_LINE;
  return `Could not set up builds: ${reason(e)}. Check the folder, then try again.`;
}

export interface ProjectFromFolderInput {
  name: string;
  folder: string;
  /** The picker's answer: the folder is already inside an allowed folder. */
  insideRoot: boolean;
  engine?: string | undefined;
}

export interface ProjectFromFolderDeps {
  /** Allow the folder and add it to Vault Brain (lib/brain-folders.ts addBrainFolder, bound to the app). */
  allowFolder: (folder: string) => Promise<AddBrainFolderResult>;
  register: (body: { name: string; repoPath: string; engine?: string }) => Promise<BuildProject>;
}

export type ProjectFromFolderResult =
  | { ok: true; project: BuildProject }
  /** `allowed`: the folder was added to the allowed folders and Vault Brain before the failure. */
  | { ok: false; error: string; allowed: boolean };

/**
 * "From a folder I have": allow the folder when Studio may not use it yet
 * (the user was told before confirming), then register it for builds. A
 * folder that is not a git folder is refused by the server; nothing runs
 * `git init` for the user.
 */
export async function projectFromFolder(input: ProjectFromFolderInput, deps: ProjectFromFolderDeps): Promise<ProjectFromFolderResult> {
  let allowed = false;
  if (!input.insideRoot) {
    const r = await deps.allowFolder(input.folder);
    if (!r.ok) return { ok: false, error: r.error, allowed: false };
    allowed = r.added;
  }
  try {
    const project = await deps.register({ name: input.name.trim(), repoPath: input.folder, ...(input.engine ? { engine: input.engine } : {}) });
    return { ok: true, project };
  } catch (e) {
    return { ok: false, error: setUpBuildsError(e), allowed };
  }
}

/* ------------------------------ Project home ---------------------------- */

/** The last `n` builds of a project, newest first. */
export function recentBuilds(builds: readonly Build[], projectId: string | undefined, n = 5): Build[] {
  if (!projectId) return [];
  return builds
    .filter((b) => b.projectId === projectId)
    // createdAt is an ISO time, so text order is time order.
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, n);
}

/** The builds the list shows: every build with No project, else the active project's. */
export function buildsForProject(builds: readonly Build[], active: StudioProject | undefined): Build[] {
  if (!active) return [...builds];
  const id = active.build?.id;
  return id ? builds.filter((b) => b.projectId === id) : [];
}

export interface ProjectTasks {
  /** The first open line of BACKLOG.md. */
  next: string | null;
  /** Lines logged in FEATURES.md, and the latest one. */
  done: number;
  latestDone: string | null;
}

/** What the Brain already reads from BACKLOG.md and FEATURES.md, or undefined when it reads neither. */
export function projectTasks(p: StudioProject): ProjectTasks | undefined {
  const b = p.brain;
  if (!b || (!b.backlogTop && !b.features.present)) return undefined;
  return { next: b.backlogTop, done: b.features.count, latestDone: b.features.latest };
}
