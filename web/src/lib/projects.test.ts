/**
 * web/src/lib/projects.test.ts — the active project is remembered per
 * browser, the New project form's rules, "From a folder I have" (git is
 * checked first, then the folder is allowed, then registered; a folder
 * without git is never widened, and a failed register puts the lists back),
 * how Chat follows the active project, and what the project home shows.
 */
import { describe, expect, it } from "vitest";
import type { Build, BuildProject } from "@shared/types";
import type { StudioProject } from "@shared/projects";
import { removeFolderAccess, type AddBrainFolderResult } from "./brain-folders";
import {
  ACTIVE_PROJECT_KEY,
  ALL_PROJECTS_LABEL,
  BRAIN_ONLY_HELP,
  FOLDER_ACCESS_LINE,
  GIT_CHECK_FAILED_LINE,
  NEEDS_GIT_LINE,
  NO_BUILDS_LINE,
  NOTES_ERROR_LINE,
  PATH_UNKNOWN_LINE,
  PROJECTS_ERROR_LINE,
  STARTER_NOT_IN_BRAIN_LINE,
  type ProjectFromFolderDeps,
  activeProjectOf,
  buildsForProject,
  chatGroupLabel,
  chatsForProject,
  preselectedProjectId,
  projectsPageLayout,
  isNotGitError,
  newProjectProblem,
  persistActiveProject,
  projectFromFolder,
  projectTasks,
  readActiveProject,
  recentBuilds,
  setUpBuildsError,
} from "./projects";

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
    key: () => null,
    get length() {
      return m.size;
    },
  };
}

const buildProject: BuildProject = { id: "demo", name: "Demo", repoPath: "/work/demo", baseBranch: "main", verify: ["npm", "test"], verifyTimeoutSec: 600, allowedPaths: ["."], envPassthrough: [] };
const withBuilds: StudioProject = { key: "/work/demo", name: "Demo", path: "/work/demo", git: true, build: buildProject };
const notesOnly: StudioProject = {
  key: "/work/notes",
  name: "Notes",
  path: "/work/notes",
  git: false,
  brain: {
    id: "notes",
    name: "Notes",
    dir: "notes",
    root: "work",
    track: "work",
    tags: [],
    state: { present: true, headline: "On track", lastUpdated: null },
    features: { present: true, count: 3, latest: "Search" },
    backlogTop: "Write the guide",
    journal: { present: false, latest: null, count: 0 },
    latestActivity: null,
    ageDays: null,
    active: false,
  },
};

const build = (id: string, projectId: string, createdAt: string): Build => ({ id, projectId, title: id, createdAt, status: "accepted" }) as Build;

describe("active project", () => {
  it("is remembered per browser and cleared by No project", () => {
    const s = memoryStorage();
    expect(readActiveProject(s)).toBeUndefined();
    persistActiveProject(s, "/work/demo");
    expect(s.getItem(ACTIVE_PROJECT_KEY)).toBe("/work/demo");
    expect(readActiveProject(s)).toBe("/work/demo");
    persistActiveProject(s, undefined);
    expect(s.getItem(ACTIVE_PROJECT_KEY)).toBeNull();
    expect(readActiveProject(s)).toBeUndefined();
  });

  it("blocked or missing storage is No project, not an error", () => {
    const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } };
    expect(readActiveProject(blocked)).toBeUndefined();
    expect(() => persistActiveProject(blocked, "x")).not.toThrow();
    expect(readActiveProject(undefined)).toBeUndefined();
  });

  it("a remembered project that is gone reads as No project", () => {
    expect(activeProjectOf([withBuilds], "/work/demo")).toBe(withBuilds);
    expect(activeProjectOf([withBuilds], "/work/gone")).toBeUndefined();
    expect(activeProjectOf([withBuilds], undefined)).toBeUndefined();
  });
});

describe("newProjectProblem", () => {
  it.each([
    [{ name: "", startFrom: "blank" as const }, "Give the project a name."],
    [{ name: "   ", startFrom: "blank" as const }, "Give the project a name."],
    [{ name: "x".repeat(121), startFrom: "blank" as const }, "Use a shorter name (120 characters at most)."],
    [{ name: "Shift report", startFrom: "folder" as const }, "Pick the folder first."],
    [{ name: "Shift report", startFrom: "folder" as const, folder: "  " }, "Pick the folder first."],
    [{ name: "Shift report", startFrom: "blank" as const }, undefined],
    [{ name: "Shift report", startFrom: "folder" as const, folder: "/work/shift" }, undefined],
    [{ name: "Shift report", startFrom: "folder" as const, folder: "/work/shift", gitTop: true }, undefined],
    // A folder that cannot take builds blocks the form whatever the name is.
    [{ name: "Shift report", startFrom: "folder" as const, folder: "/work/shift", gitTop: false }, "Builds need a git folder. Ask your chat AI to make one."],
    [{ name: "", startFrom: "folder" as const, folder: "/work/shift", gitTop: false }, "Builds need a git folder. Ask your chat AI to make one."],
    // Blank ignores a folder picked earlier.
    [{ name: "Shift report", startFrom: "blank" as const, folder: "/work/shift", gitTop: false }, undefined],
  ])("%j -> %s", (draft, expected) => {
    expect(newProjectProblem(draft)).toBe(expected);
  });
});

interface Lists {
  allowedRoots: string[];
  brainRoots: string[];
}
const BEFORE: Lists = { allowedRoots: ["/work"], brainRoots: ["/work/notes"] };

/**
 * A fake of the allowed folders and the Brain's folders. `state` is what the
 * lists hold now, `calls` the order of the calls; each step can be made to
 * fail. Taking a folder back off runs the real removeFolderAccess against
 * `state`. `scanFails`: the add lands on both lists, then its rescan fails.
 * `meanwhile`: another tab adds this folder to both lists after the add.
 */
function access(over: { git?: boolean | Error; allow?: AddBrainFolderResult; scanFails?: boolean; meanwhile?: string; register?: Error; restore?: Error } = {}) {
  const state: Lists = { allowedRoots: [...BEFORE.allowedRoots], brainRoots: [...BEFORE.brainRoots] };
  const calls: string[] = [];
  const deps: ProjectFromFolderDeps = {
    isGitFolder: async (f) => {
      calls.push(`git? ${f}`);
      if (over.git instanceof Error) throw over.git;
      return over.git ?? true;
    },
    allowFolder: async (f) => {
      calls.push(`allow ${f}`);
      if (over.allow) return over.allow;
      state.allowedRoots.push(f);
      state.brainRoots.push(f);
      if (over.meanwhile) {
        state.allowedRoots.push(over.meanwhile);
        state.brainRoots.push(over.meanwhile);
      }
      const access = { folder: f, allowed: true };
      if (over.scanFails) return { ok: false, error: "The folder was added, but reading it failed: EIO. Press Refresh.", access };
      return { ok: true, folder: f, added: true, found: 0, access };
    },
    removeAccess: async (added) => {
      calls.push(`remove ${added.folder}`);
      if (over.restore) throw over.restore;
      await removeFolderAccess(added, {
        brainRoots: async () => [...state.brainRoots],
        allowedRoots: async () => [...state.allowedRoots],
        saveBrainRoots: async (roots) => void (state.brainRoots = roots),
        saveAllowedRoots: async (roots) => void (state.allowedRoots = roots),
        rebuild: async () => undefined,
      });
    },
    register: async (b) => {
      calls.push(`register ${b.repoPath} ${b.engine}`);
      if (over.register) throw over.register;
      return buildProject;
    },
  };
  return { state, calls, deps };
}

describe("projectFromFolder", () => {
  it("a folder Studio may already use is registered without touching the allowed folders", async () => {
    const d = access();
    const r = await projectFromFolder({ name: " Demo ", folder: "/work/demo", insideRoot: true }, d.deps);
    expect(r).toEqual({ ok: true, project: buildProject });
    // Nothing about access is even read: no git check, no snapshot, no widening.
    expect(d.calls).toEqual(["register /work/demo undefined"]);
  });

  it("a git folder outside the allowed folders: git is checked FIRST, then it is allowed, then registered", async () => {
    const d = access();
    const r = await projectFromFolder({ name: "Demo", folder: "/other/demo", insideRoot: false, engine: "fake" }, d.deps);
    expect(r.ok).toBe(true);
    expect(d.calls).toEqual(["git? /other/demo", "allow /other/demo", "register /other/demo fake"]);
    expect(d.state).toEqual({ allowedRoots: ["/work", "/other/demo"], brainRoots: ["/work/notes", "/other/demo"] });
  });

  it("a folder without git outside the allowed folders is never widened", async () => {
    const d = access({ git: false });
    const r = await projectFromFolder({ name: "Demo", folder: "/other/demo", insideRoot: false }, d.deps);
    expect(r).toEqual({ ok: false, error: NEEDS_GIT_LINE, allowed: false, notGit: true });
    expect(d.calls).toEqual(["git? /other/demo"]);
    expect(d.state).toEqual(BEFORE);
  });

  it("a git check that fails is not a yes: the folder is left alone", async () => {
    const d = access({ git: new Error("rate limit exceeded") });
    const r = await projectFromFolder({ name: "Demo", folder: "/other/demo", insideRoot: false }, d.deps);
    expect(r).toEqual({ ok: false, error: GIT_CHECK_FAILED_LINE, allowed: false });
    expect(d.calls).toEqual(["git? /other/demo"]);
    expect(d.state).toEqual(BEFORE);
  });

  it("stops when the folder cannot be allowed", async () => {
    const d = access({ allow: { ok: false, error: "Could not allow that folder: no. Pick a different folder." } });
    const r = await projectFromFolder({ name: "Demo", folder: "/other/demo", insideRoot: false }, d.deps);
    expect(r).toEqual({ ok: false, error: "Could not allow that folder: no. Pick a different folder.", allowed: false });
    expect(d.calls).not.toContain("register /other/demo undefined");
    expect(d.state).toEqual(BEFORE);
  });

  it("registering fails after a widening: both lists are put back as they were", async () => {
    const d = access({ register: new Error("could not detect a verify command.") });
    const r = await projectFromFolder({ name: "Demo", folder: "/other/demo", insideRoot: false }, d.deps);
    expect(r).toEqual({ ok: false, error: "Could not set up builds: could not detect a verify command. Check the folder, then try again.", allowed: false });
    expect(d.calls).toEqual(["git? /other/demo", "allow /other/demo", "register /other/demo undefined", "remove /other/demo"]);
    expect(d.state).toEqual(BEFORE);
  });

  it("registering fails after a widening: a folder added meanwhile (another tab) stays on both lists", async () => {
    const d = access({ register: new Error("no"), meanwhile: "/drive/other-tab" });
    const r = await projectFromFolder({ name: "Demo", folder: "/other/demo", insideRoot: false }, d.deps);
    expect(r).toMatchObject({ ok: false, allowed: false });
    // Only the folder this call added is gone; the lists are not written back from an old copy.
    expect(d.state).toEqual({ allowedRoots: ["/work", "/drive/other-tab"], brainRoots: ["/work/notes", "/drive/other-tab"] });
  });

  it("the add worked but its rescan failed: the folder is taken back off both lists", async () => {
    const d = access({ scanFails: true });
    const r = await projectFromFolder({ name: "Demo", folder: "/other/demo", insideRoot: false }, d.deps);
    expect(r).toEqual({ ok: false, error: GIT_CHECK_FAILED_LINE, allowed: false });
    // Nothing is registered for a folder that could not be read.
    expect(d.calls).toEqual(["git? /other/demo", "allow /other/demo", "remove /other/demo"]);
    expect(d.state).toEqual(BEFORE);
  });

  it("the rescan failed and the folder cannot be taken back off: it says the folder was added", async () => {
    const d = access({ scanFails: true, restore: new Error("offline") });
    const r = await projectFromFolder({ name: "Demo", folder: "/other/demo", insideRoot: false }, d.deps);
    expect(r).toEqual({ ok: false, error: "The folder was added, but reading it failed: EIO. Press Refresh.", allowed: true });
    expect(d.state.allowedRoots).toContain("/other/demo");
  });

  it("a race (git at the check, not at the register) also puts the lists back", async () => {
    const d = access({ register: new Error("repoPath is not a git repository (or not its top level)") });
    const r = await projectFromFolder({ name: "Demo", folder: "/other/demo", insideRoot: false }, d.deps);
    expect(r).toEqual({ ok: false, error: NEEDS_GIT_LINE, allowed: false, notGit: true });
    expect(d.calls.at(-1)).toBe("remove /other/demo");
    expect(d.state).toEqual(BEFORE);
  });

  it("the Brain already had the folder: nothing was widened, so nothing is put back", async () => {
    const d = access({ allow: { ok: true, folder: "/other/demo", added: false, found: 0 }, register: new Error("no") });
    const r = await projectFromFolder({ name: "Demo", folder: "/other/demo", insideRoot: false }, d.deps);
    expect(r).toMatchObject({ ok: false, allowed: false });
    expect(d.calls).not.toContain("remove /other/demo");
  });

  it("when putting the lists back fails too, it says the folder is still allowed", async () => {
    const d = access({ register: new Error("no"), restore: new Error("offline") });
    const r = await projectFromFolder({ name: "Demo", folder: "/other/demo", insideRoot: false }, d.deps);
    expect(r).toEqual({ ok: false, error: "Could not set up builds: no. Check the folder, then try again. The folder is still allowed: remove it in Settings.", allowed: true });
    expect(d.state.allowedRoots).toContain("/other/demo");
  });

  it("a failed register inside an allowed folder touches no list", async () => {
    const d = access({ register: new Error("repoPath is not a git repository") });
    const r = await projectFromFolder({ name: "Demo", folder: "/work/demo", insideRoot: true }, d.deps);
    // The server's refusal is how the form learns it: it then offers the notes-only choice.
    expect(r).toEqual({ ok: false, error: NEEDS_GIT_LINE, allowed: false, notGit: true });
    expect(d.calls).toEqual(["register /work/demo undefined"]);
  });
});

describe("chat follows the active project", () => {
  const twin: StudioProject = { ...withBuilds, key: "/other/demo", path: "/other/demo" };
  const sessions = [{ id: "a", folder: "/work/demo" }, { id: "b", folder: "/other/demo" }, { id: "c" }, { id: "d", folder: "Old group" }];

  it("the list shows the active project's chats; All chats shows every chat", () => {
    expect(chatsForProject(sessions, "/work/demo", false).map((s) => s.id)).toEqual(["a"]);
    expect(chatsForProject(sessions, "/work/demo", true).map((s) => s.id)).toEqual(["a", "b", "c", "d"]);
    expect(chatsForProject(sessions, undefined, false).map((s) => s.id)).toEqual(["a", "b", "c", "d"]);
  });

  it("two projects with one name keep their own chats (the key decides, not the name)", () => {
    expect(chatsForProject(sessions, twin.key, false).map((s) => s.id)).toEqual(["b"]);
    expect(chatGroupLabel("/work/demo", [withBuilds, twin])).toBe("Demo");
    expect(chatGroupLabel("/other/demo", [withBuilds, twin])).toBe("Demo");
  });

  it("a renamed project keeps its chats and shows the new name", () => {
    const renamed = { ...withBuilds, name: "Shift report" };
    expect(chatsForProject(sessions, renamed.key, false).map((s) => s.id)).toEqual(["a"]);
    expect(chatGroupLabel("/work/demo", [renamed])).toBe("Shift report");
  });

  it("a heading that is no project: shown as written, or by its last part when it is a path", () => {
    expect(chatGroupLabel("Old group", [withBuilds])).toBe("Old group");
    expect(chatGroupLabel("/gone/reports", [withBuilds])).toBe("reports");
    expect(chatGroupLabel("c:/gone/reports", [withBuilds])).toBe("reports");
    expect(chatGroupLabel("brain:notes", [withBuilds])).toBe("notes");
  });
});

describe("a new build starts in the active project", () => {
  it("the active project's build set-up when it has one, else the first project", () => {
    const list = [{ id: "one" }, { id: "two" }];
    expect(preselectedProjectId(list, "two")).toBe("two");
    expect(preselectedProjectId(list, undefined)).toBe("one");
    expect(preselectedProjectId(list, "gone")).toBe("one");
    expect(preselectedProjectId([], "two")).toBe("");
  });
});

describe("one-line copy", () => {
  const words = (s: string): number => s.trim().split(/\s+/).length;
  it.each([
    ["NEEDS_GIT_LINE", NEEDS_GIT_LINE],
    ["PATH_UNKNOWN_LINE", PATH_UNKNOWN_LINE],
    ["GIT_CHECK_FAILED_LINE", GIT_CHECK_FAILED_LINE],
    ["FOLDER_ACCESS_LINE", FOLDER_ACCESS_LINE],
    ["BRAIN_ONLY_HELP", BRAIN_ONLY_HELP],
    ["PROJECTS_ERROR_LINE", PROJECTS_ERROR_LINE],
    ["NOTES_ERROR_LINE", NOTES_ERROR_LINE],
    ["STARTER_NOT_IN_BRAIN_LINE", STARTER_NOT_IN_BRAIN_LINE],
  ])("%s is 12 words or fewer", (_name, line) => {
    expect(words(line), line).toBeLessThanOrEqual(12);
  });

  it("the git line tells no one to run a command, and the access line names Vault Brain", () => {
    expect(NEEDS_GIT_LINE).toBe("Builds need a git folder. Ask your chat AI to make one.");
    expect(NEEDS_GIT_LINE).not.toMatch(/git init/);
    expect(FOLDER_ACCESS_LINE).toMatch(/read and write/);
    expect(FOLDER_ACCESS_LINE).toMatch(/Vault Brain/);
  });

  it("one label for no active project", () => {
    expect(ALL_PROJECTS_LABEL).toBe("All projects");
  });
});

describe("setUpBuildsError", () => {
  it("names git only for the not-a-git-folder refusal", () => {
    expect(isNotGitError(new Error("repoPath is not a git repository (or not its top level)"))).toBe(true);
    expect(setUpBuildsError(new Error("repoPath is not a git repository"))).toBe(NEEDS_GIT_LINE);
    expect(setUpBuildsError(new Error("could not detect a verify command."))).toBe("Could not set up builds: could not detect a verify command. Check the folder, then try again.");
  });
});

describe("project home", () => {
  const builds = [build("b1", "demo", "2026-01-01T00:00:00Z"), build("b2", "other", "2026-01-02T00:00:00Z"), ...[3, 4, 5, 6, 7, 8].map((n) => build(`b${n}`, "demo", `2026-01-0${n}T00:00:00Z`))];

  it("recent builds are the project's last five, newest first", () => {
    expect(recentBuilds(builds, "demo").map((b) => b.id)).toEqual(["b8", "b7", "b6", "b5", "b4"]);
    expect(recentBuilds(builds, undefined)).toEqual([]);
  });

  it("the build list follows the active project", () => {
    expect(buildsForProject(builds, undefined)).toHaveLength(builds.length);
    expect(buildsForProject(builds, withBuilds).every((b) => b.projectId === "demo")).toBe(true);
    expect(buildsForProject(builds, notesOnly)).toEqual([]);
  });

  it.each([
    // [projects, builds, expected]
    [0, 0, { headActions: false, builds: "hidden" }],
    [2, 0, { headActions: true, builds: "hint" }],
    [2, 3, { headActions: true, builds: "filter" }],
    // A build whose project was removed still has a record to show.
    [0, 1, { headActions: false, builds: "filter" }],
    // Still reading: nothing is guessed.
    [undefined, 0, { headActions: true, builds: "hidden" }],
    [2, undefined, { headActions: true, builds: "hidden" }],
    [0, undefined, { headActions: false, builds: "hidden" }],
  ] as const)("the page with %s project(s) and %s build(s)", (projectCount, buildCount, expected) => {
    expect(projectsPageLayout(projectCount, buildCount)).toEqual(expected);
  });

  it("the no-builds line is one short line", () => {
    expect(NO_BUILDS_LINE.split(/\s+/).length).toBeLessThanOrEqual(12);
  });

  it("tasks come from what the Brain reads in BACKLOG.md and FEATURES.md", () => {
    expect(projectTasks(notesOnly)).toEqual({ next: "Write the guide", done: 3, latestDone: "Search" });
    expect(projectTasks(withBuilds)).toBeUndefined();
  });
});
