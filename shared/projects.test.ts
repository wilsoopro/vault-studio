/**
 * shared/projects.test.ts — the one project list: path keys (Windows case,
 * slashes) and the join of Brain projects with Builds projects.
 */
import { describe, expect, it } from "vitest";
import type { BrainProject, BuildProject } from "./types.js";
import { brainProjectPath, looksWindowsPath, mergeProjects, projectPathKey, type MergeProjectsInput } from "./projects.js";

const brain = (over: Partial<BrainProject>): BrainProject => ({
  id: "notes",
  name: "Notes",
  dir: "notes",
  root: "/work",
  track: "work",
  tags: [],
  state: { present: true, headline: "Going well", lastUpdated: null },
  features: { present: false, count: 0, latest: null },
  backlogTop: null,
  journal: { present: false, latest: null, count: 0 },
  latestActivity: null,
  ageDays: null,
  active: false,
  ...over,
});

const build = (over: Partial<BuildProject>): BuildProject => ({
  id: "demo",
  name: "Demo",
  repoPath: "/work/demo",
  baseBranch: "main",
  verify: ["npm", "test"],
  verifyTimeoutSec: 600,
  allowedPaths: ["."],
  envPassthrough: [],
  ...over,
});

const same = (p: string): string => p;

/** mergeProjects with the fixtures' roots taken as full paths. */
const merge = (input: Omit<MergeProjectsInput, "brainPath">) => mergeProjects({ ...input, brainPath: brainProjectPath });

describe("projectPathKey", () => {
  it.each([
    ["/work/demo/", false, "/work/demo"],
    ["/work/Demo", false, "/work/Demo"],
    ["C:\\Work\\Demo\\", true, "c:/work/demo"],
    ["c:/work/demo", true, "c:/work/demo"],
    ["C:\\", true, "c:/"],
    ["/", false, "/"],
  ])("%s (windows %s) -> %s", (input, windows, expected) => {
    expect(projectPathKey(input, windows)).toBe(expected);
  });

  it("guesses Windows from the way the path is written", () => {
    expect(looksWindowsPath("G:\\My Drive")).toBe(true);
    expect(looksWindowsPath("\\\\server\\share")).toBe(true);
    expect(looksWindowsPath("/home/sam/work")).toBe(false);
    expect(projectPathKey("G:\\My Drive\\Notes")).toBe("g:/my drive/notes");
  });
});

describe("brainProjectPath", () => {
  it("joins the Brain folder and the project folder", () => {
    expect(brainProjectPath({ root: "/work/", dir: "notes" })).toBe("/work/notes");
    expect(brainProjectPath({ root: "C:\\Work", dir: "notes" })).toBe("C:\\Work\\notes");
  });

  it("dir '.' is the Brain folder itself", () => {
    expect(brainProjectPath({ root: "/work/notes/", dir: "." })).toBe("/work/notes");
  });
});

describe("mergeProjects", () => {
  it("joins a Brain project and a Builds project that are the same folder", () => {
    const list = merge({
      brain: [brain({ id: "demo", name: "demo", dir: "demo" })],
      builds: [build({})],
      windows: false,
      realpath: same,
      isGit: () => false,
    });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ key: "/work/demo", name: "Demo", path: "/work/demo", git: true });
    expect(list[0]!.brain?.id).toBe("demo");
    expect(list[0]!.build?.id).toBe("demo");
  });

  it("keeps a Brain-only project and a Builds-only project as two rows, sorted by name", () => {
    const list = merge({
      brain: [brain({})],
      builds: [build({})],
      windows: false,
      realpath: same,
      isGit: (p) => p === "/work/notes",
    });
    expect(list.map((p) => p.name)).toEqual(["Demo", "Notes"]);
    expect(list[1]).toMatchObject({ git: true });
    expect(list[1]!.build).toBeUndefined();
    expect(list[0]!.brain).toBeUndefined();
  });

  it("matches without regard to case on Windows only", () => {
    const input = {
      brain: [brain({ root: "C:\\WORK", dir: "Demo" })],
      builds: [build({ repoPath: "c:\\work\\demo" })],
      realpath: same,
      isGit: () => false,
    };
    expect(merge({ ...input, windows: true })).toHaveLength(1);
    expect(merge({ ...input, windows: false })).toHaveLength(2);
  });

  it("matches on the real path, so a linked folder is the same project", () => {
    const list = merge({
      brain: [brain({ root: "/links", dir: "demo" })],
      builds: [build({})],
      windows: false,
      realpath: (p) => (p === "/links/demo" ? "/work/demo" : p),
      isGit: () => false,
    });
    expect(list).toHaveLength(1);
  });

  it("a folder that cannot be read keeps its written path, and is not git", () => {
    const list = merge({ brain: [brain({})], builds: [], windows: false, realpath: () => undefined, isGit: () => false });
    expect(list[0]).toMatchObject({ path: "/work/notes", git: false });
  });

  it("a Brain project with no full path still shows, joined to nothing and not git", () => {
    const list = mergeProjects({
      brain: [brain({ id: "demo", name: "Notes of demo", root: "work", dir: "demo" })],
      builds: [build({})],
      windows: false,
      realpath: same,
      isGit: () => true,
      brainPath: () => undefined,
    });
    expect(list.map((p) => p.key)).toEqual(["/work/demo", "brain:demo"]);
    expect(list[1]).toMatchObject({ path: "work/demo", git: false, pathKnown: false });
    // Every other row says nothing: its path is a real one.
    expect(list[0]).not.toHaveProperty("pathKnown");
  });

  it("the same folder under two Brain folders is one row", () => {
    const list = merge({
      brain: [brain({ id: "a" }), brain({ id: "b", root: "/work/notes", dir: "." })],
      builds: [],
      windows: false,
      realpath: same,
      isGit: () => false,
    });
    expect(list).toHaveLength(1);
    expect(list[0]!.brain?.id).toBe("a");
  });
});
