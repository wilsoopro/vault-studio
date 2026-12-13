/**
 * web/src/lib/projects.ts — helpers for the Projects page, the New project
 * form and the active project (the one named at the top of the left menu).
 * Pure: storage and the server calls are passed in, so the rules are tested
 * in node without a browser.
 */
import type { Build, BuildProject } from "@shared/types";
import type { StudioProject } from "@shared/projects";
import type { AddBrainFolderResult, FolderAccessAdded } from "./brain-folders";

/* ---------------------------- active project ---------------------------- */

/** localStorage key: the active project's key, per browser. Absent = All projects. */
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

/** The active project's row, or undefined for "All projects" or a project that is gone. */
export function activeProjectOf(projects: readonly StudioProject[], key: string | undefined): StudioProject | undefined {
  return key ? projects.find((p) => p.key === key) : undefined;
}

/** The one name for "no active project": the left menu, the Projects filter and the chat list. */
export const ALL_PROJECTS_LABEL = "All projects";

/** The project a new build starts in: the active project's build set-up, else the first one. */
export function preselectedProjectId(projects: readonly Pick<BuildProject, "id">[], activeBuildId: string | undefined): string {
  return projects.find((p) => p.id === activeBuildId)?.id ?? projects[0]?.id ?? "";
}

/* ------------------------------ New project ----------------------------- */

export type StartFrom = "blank" | "folder";

export interface NewProjectDraft {
  name: string;
  startFrom: StartFrom;
  /** "From a folder I have": the picked folder. */
  folder?: string | undefined;
  /** The picked folder is a git folder (false = it is not; undefined = not known yet). */
  gitTop?: boolean | undefined;
}

/** Why the form cannot be sent yet, in one line, or undefined when it can. */
export function newProjectProblem(d: NewProjectDraft): string | undefined {
  const name = d.name.trim();
  // The folder comes first: a folder that cannot take builds blocks whatever the name is.
  if (d.startFrom === "folder" && d.folder?.trim() && d.gitTop === false) return NEEDS_GIT_LINE;
  if (!name) return "Give the project a name.";
  if (name.length > 120) return "Use a shorter name (120 characters at most).";
  if (d.startFrom === "folder" && !d.folder?.trim()) return "Pick the folder first.";
  return undefined;
}

/**
 * Shown BEFORE the user confirms a folder Studio may not use yet. It names
 * both things the press does: the folder is allowed, and it joins Vault Brain.
 */
export const FOLDER_ACCESS_LINE = "Studio gets read and write access. The folder also joins Vault Brain.";

/** The one-line reason builds cannot be set up, with its one fix. */
export const NEEDS_GIT_LINE = "Builds need a git folder. Ask your chat AI to make one.";

/** A notes project whose folder could not be worked out: nothing is known about git. */
export const PATH_UNKNOWN_LINE = "Studio could not find this folder. Press Refresh in Vault Brain.";

/** The git check itself failed, so the folder was left alone. */
export const GIT_CHECK_FAILED_LINE = "Could not check the folder. Wait a moment, then try again.";

/** "Make a starter" wrote the file, but the folder could not join Vault Brain after it. */
export const STARTER_NOT_IN_BRAIN_LINE = "Starter made, but Vault Brain could not add the folder. Press Refresh.";

/** Beside "Add to Vault Brain only": what that choice does, with no builds. */
export const BRAIN_ONLY_HELP = "Keep notes here without builds.";

/** The line by a project list or switcher that could not be read. */
export const PROJECTS_ERROR_LINE = "Could not load projects.";

/** The Brain scan failed while the Builds projects were read. */
export const NOTES_ERROR_LINE = "Notes could not be read. Press Refresh.";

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
  /** Whether the folder is the top of a git checkout (the picker's listing, read from the server). */
  isGitFolder: (folder: string) => Promise<boolean>;
  /** Allow the folder and add it to Vault Brain (lib/brain-folders.ts addBrainFolder, bound to the app). */
  allowFolder: (folder: string) => Promise<AddBrainFolderResult>;
  /**
   * Take back ONLY what allowFolder added (lib/brain-folders.ts
   * removeFolderAccess): the lists are read fresh and saved without that one
   * folder, so a folder added meanwhile stays.
   */
  removeAccess: (added: FolderAccessAdded) => Promise<void>;
  register: (body: { name: string; repoPath: string; engine?: string }) => Promise<BuildProject>;
}

export type ProjectFromFolderResult =
  | { ok: true; project: BuildProject }
  /**
   * `allowed`: the folder is STILL in the allowed folders and Vault Brain
   * after the failure (only when putting the lists back failed too).
   * `notGit`: the folder is not a git folder; nothing is left widened.
   */
  | { ok: false; error: string; allowed: boolean; notGit?: true };

/**
 * "From a folder I have": register the folder for builds. A folder Studio
 * may not use yet is allowed first (the user was told before confirming),
 * but ONLY once it is known to be a git folder: New project never widens
 * access for a folder it then cannot use. If registering still fails after
 * a widening (or the rescan after the widening fails), the folder this
 * call added is taken back off the allowed folders and the Brain's folders;
 * nothing else on those lists is touched. Nothing runs `git init` for the user.
 */
export async function projectFromFolder(input: ProjectFromFolderInput, deps: ProjectFromFolderDeps): Promise<ProjectFromFolderResult> {
  let added: FolderAccessAdded | undefined;
  if (!input.insideRoot) {
    let git: boolean;
    try {
      git = await deps.isGitFolder(input.folder);
    } catch {
      // Not knowing is not a yes: the folder is left alone.
      return { ok: false, error: GIT_CHECK_FAILED_LINE, allowed: false };
    }
    if (!git) return { ok: false, error: NEEDS_GIT_LINE, allowed: false, notGit: true };
    const r = await deps.allowFolder(input.folder);
    if (!r.ok) {
      if (!r.access) return { ok: false, error: r.error, allowed: false };
      // The add itself worked and only the rescan failed: the folder is on
      // both lists, so it is taken back off before the form says it failed.
      try {
        await deps.removeAccess(r.access);
        return { ok: false, error: GIT_CHECK_FAILED_LINE, allowed: false };
      } catch {
        return { ok: false, error: r.error, allowed: true };
      }
    }
    // `added: false`: the Brain already had the folder, so nothing changed and nothing is taken back.
    // (An add that does not say what it changed is treated as Brain-only: an allowed folder is never removed on a guess.)
    if (r.added) added = r.access ?? { folder: r.folder, allowed: false };
  }
  try {
    const project = await deps.register({ name: input.name.trim(), repoPath: input.folder, ...(input.engine ? { engine: input.engine } : {}) });
    return { ok: true, project };
  } catch (e) {
    const error = setUpBuildsError(e);
    // The server's own "not a git folder" (the folder was inside an allowed
    // folder, or changed since the check): the form offers the notes-only choice.
    const failed: ProjectFromFolderResult = { ok: false, error, allowed: false, ...(isNotGitError(e) ? { notGit: true as const } : {}) };
    if (!added) return failed;
    try {
      await deps.removeAccess(added);
      return failed;
    } catch {
      return { ok: false, error: `${error} The folder is still allowed: remove it in Settings.`, allowed: true };
    }
  }
}

/* --------------------------------- Chat --------------------------------- */

/**
 * A chat is filed under its project's KEY (the session's `folder` field), so
 * two projects with one name stay apart and a rename keeps its chats. The
 * heading shows the project's name. A heading that is no known project is
 * shown as written (older groups), or by its last part when it is a path
 * (a project that is gone).
 */
export function chatGroupLabel(folder: string, projects: readonly StudioProject[]): string {
  const project = projects.find((p) => p.key === folder);
  if (project) return project.name;
  if (folder.startsWith("brain:")) return folder.slice("brain:".length);
  if (folder.startsWith("/") || /^[a-z]:\//i.test(folder)) return folder.replace(/\/+$/, "").split("/").pop() || folder;
  return folder;
}

/** The chats the list shows: the active project's only, unless every chat was asked for. */
export function chatsForProject<T extends { folder?: string | undefined }>(sessions: readonly T[], activeKey: string | undefined, showAll: boolean): T[] {
  if (!activeKey || showAll) return [...sessions];
  return sessions.filter((s) => s.folder === activeKey);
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

/** The builds the list shows: every build with All projects, else the active project's. */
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

/** The one line shown when there are projects but no builds yet: how to start a task. */
export const NO_BUILDS_LINE = "To start a task, open a project and press Start a build.";

/** What the Projects page shows around the project list. */
export interface ProjectsPageLayout {
  /** The card head carries Refresh and New project. With no project the empty state has the one New project button. */
  headActions: boolean;
  /** "hidden": nothing; "hint": one line on how to start a task; "filter": the builds filter, list and detail. */
  builds: "hidden" | "hint" | "filter";
}

/**
 * No project and no build: only the empty state. Projects but no build: one
 * line, no filter. Any build (also one whose project was removed): the filter.
 * A count that is undefined is still being read.
 */
export function projectsPageLayout(projectCount: number | undefined, buildCount: number | undefined): ProjectsPageLayout {
  const headActions = projectCount !== 0;
  // Builds not read yet: say nothing rather than flash "no builds".
  if (buildCount === undefined) return { headActions, builds: "hidden" };
  if (buildCount > 0) return { headActions, builds: "filter" };
  return { headActions, builds: projectCount !== undefined && projectCount > 0 ? "hint" : "hidden" };
}
