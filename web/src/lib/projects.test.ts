/**
 * web/src/lib/projects.test.ts — the active project is remembered per
 * browser, the New project form's rules, "From a folder I have" (allow, then
 * register; a folder without git is refused with one fix), and what the
 * project home shows.
 */
import { describe, expect, it, vi } from "vitest";
import type { Build, BuildProject } from "@shared/types";
import type { StudioProject } from "@shared/projects";
import {
  ACTIVE_PROJECT_KEY,
  NEEDS_GIT_LINE,
  activeProjectOf,
  buildsForProject,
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
  ])("%j -> %s", (draft, expected) => {
    expect(newProjectProblem(draft)).toBe(expected);
  });
});

describe("projectFromFolder", () => {
  it("a folder Studio may already use is registered without touching the allowed folders", async () => {
    const allowFolder = vi.fn();
    const register = vi.fn(async () => buildProject);
    const r = await projectFromFolder({ name: " Demo ", folder: "/work/demo", insideRoot: true }, { allowFolder, register });
    expect(r).toEqual({ ok: true, project: buildProject });
    expect(allowFolder).not.toHaveBeenCalled();
    expect(register).toHaveBeenCalledWith({ name: "Demo", repoPath: "/work/demo" });
  });

  it("a folder outside the allowed folders is allowed first, then registered with the chosen engine", async () => {
    const calls: string[] = [];
    const r = await projectFromFolder(
      { name: "Demo", folder: "/other/demo", insideRoot: false, engine: "fake" },
      {
        allowFolder: async (f) => { calls.push(`allow ${f}`); return { ok: true, folder: f, added: true, found: 0 }; },
        register: async (b) => { calls.push(`register ${b.repoPath} ${b.engine}`); return buildProject; },
      },
    );
    expect(r.ok).toBe(true);
    expect(calls).toEqual(["allow /other/demo", "register /other/demo fake"]);
  });

  it("stops when the folder cannot be allowed", async () => {
    const register = vi.fn();
    const r = await projectFromFolder({ name: "Demo", folder: "/other/demo", insideRoot: false }, { allowFolder: async () => ({ ok: false, error: "Could not allow that folder: no. Pick a different folder." }), register });
    expect(r).toEqual({ ok: false, error: "Could not allow that folder: no. Pick a different folder.", allowed: false });
    expect(register).not.toHaveBeenCalled();
  });

  it("a folder without git is refused with the one fix, and says the folder was allowed", async () => {
    const r = await projectFromFolder(
      { name: "Demo", folder: "/other/demo", insideRoot: false },
      { allowFolder: async (f) => ({ ok: true, folder: f, added: true, found: 0 }), register: async () => { throw new Error("repoPath is not a git repository (or not its top level)"); } },
    );
    expect(r).toEqual({ ok: false, error: NEEDS_GIT_LINE, allowed: true });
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

  it("tasks come from what the Brain reads in BACKLOG.md and FEATURES.md", () => {
    expect(projectTasks(notesOnly)).toEqual({ next: "Write the guide", done: 3, latestDone: "Search" });
    expect(projectTasks(withBuilds)).toBeUndefined();
  });
});
