/**
 * server/builds/worktree.test.ts — containment (every escape shape: `..`,
 * absolute, drive letter, NUL, `.git`, symlinked dir and file, allowedPaths),
 * the contained file ops, the git wrapper's denylist, and the worktree/commit/
 * clean-check/merge primitives against a real throwaway repo.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { makeFixtureRepo, gitSync, type FixtureRepo } from "./testing.js";
import {
  resolveContained,
  ContainmentError,
  createContainedFs,
  git,
  GitDeniedError,
  addWorktree,
  commitAll,
  checkoutState,
  mergeIntoBase,
  removeWorktree,
  branchExists,
  diffRange,
  isGitToplevel,
  sameFolderPath,
} from "./worktree.js";

/** Directory link: a junction on Windows (no privilege needed), a dir symlink elsewhere. Same confinement semantics via realpath. File symlinks stay fs.symlinkSync. */
function dirLink(target: string, linkPath: string): void {
  fs.symlinkSync(target, linkPath, process.platform === "win32" ? "junction" : "dir");
}

let fx: FixtureRepo;
let root: string;

beforeEach(() => {
  fx = makeFixtureRepo();
  root = path.join(fx.root, "wt-root");
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "a.ts"), "export const a = 1;\n");
});
afterEach(() => fx.cleanup());

describe("resolveContained", () => {
  it("accepts ordinary relative paths, including not-yet-existing nested files", () => {
    expect(resolveContained(root, "src/a.ts")).toBe(path.join(root, "src", "a.ts"));
    expect(resolveContained(root, "./src/a.ts")).toBe(path.join(root, "src", "a.ts"));
    expect(resolveContained(root, "src/new/deep/b.ts")).toBe(path.join(root, "src", "new", "deep", "b.ts"));
    expect(resolveContained(root, ".")).toBe(root);
  });

  it.each([
    ["parent escape", "../outside.txt"],
    ["nested parent escape", "src/../../outside.txt"],
    ["absolute posix", "/etc/passwd"],
    ["windows drive", "C:\\Windows\\x"],
    ["windows drive forward", "c:/x"],
    ["UNC", "\\\\server\\share"],
    ["empty", ""],
    ["NUL byte", "src/a\u0000.ts"],
    [".git dir", ".git/hooks/pre-commit"],
    [".git nested", "src/.git/config"],
  ])("rejects %s", (_label, rel) => {
    expect(() => resolveContained(root, rel)).toThrow(ContainmentError);
  });

  it("rejects a path through a symlinked directory that points outside", () => {
    const outside = path.join(fx.root, "outside");
    fs.mkdirSync(outside);
    dirLink(outside, path.join(root, "link"));
    expect(() => resolveContained(root, "link/evil.txt")).toThrow(ContainmentError);
  });

  it("rejects a symlinked FILE that points outside", () => {
    const target = path.join(fx.root, "secret.txt");
    fs.writeFileSync(target, "x");
    fs.symlinkSync(target, path.join(root, "src", "s.txt"));
    expect(() => resolveContained(root, "src/s.txt")).toThrow(ContainmentError);
  });

  it("allows a symlink that stays inside the root", () => {
    dirLink(path.join(root, "src"), path.join(root, "alias"));
    expect(resolveContained(root, "alias/a.ts")).toBe(path.join(root, "alias", "a.ts"));
  });

  it("enforces allowedPaths prefixes on segment boundaries", () => {
    expect(resolveContained(root, "src/a.ts", ["src"])).toBe(path.join(root, "src", "a.ts"));
    expect(() => resolveContained(root, "README.md", ["src"])).toThrow(/allowed/);
    // "srcx" must not match the "src" prefix.
    expect(() => resolveContained(root, "srcx/a.ts", ["src"])).toThrow(/allowed/);
  });
});

describe("contained fs", () => {
  it("lists, reads, writes and edits inside the root only", () => {
    const files = createContainedFs(root, ["."]);
    expect(files.list()).toEqual(["src/a.ts"]);
    expect(files.read("src/a.ts")).toContain("a = 1");
    expect(files.write("src/b.ts", "b\n")).toEqual({ created: true, bytes: 2 });
    files.edit("src/a.ts", "a = 1", "a = 2");
    expect(fs.readFileSync(path.join(root, "src", "a.ts"), "utf8")).toContain("a = 2");
    expect(() => files.write("../x.txt", "x")).toThrow(ContainmentError);
    expect(() => files.edit("src/a.ts", "nope", "x")).toThrow(/not found/);
  });

  it("refuses an edit whose old text is ambiguous", () => {
    const files = createContainedFs(root, ["."]);
    files.write("dup.txt", "x x");
    expect(() => files.edit("dup.txt", "x", "y")).toThrow(/2 times/);
  });

  it("read-only mode refuses writes and edits", () => {
    const ro = createContainedFs(root, ["."], { readOnly: true });
    expect(ro.read("src/a.ts")).toContain("a");
    expect(() => ro.write("src/c.ts", "c")).toThrow(/read-only/);
    expect(() => ro.edit("src/a.ts", "a", "b")).toThrow(/read-only/);
  });

  it("caps write size", () => {
    const files = createContainedFs(root, ["."], { maxWriteBytes: 10 });
    expect(() => files.write("big.txt", "x".repeat(11))).toThrow(/too large/);
  });
});

describe("git wrapper", () => {
  it.each([
    [["push", "origin", "main"]],
    [["-C", ".", "push"]],
    [["remote", "add", "x", "https://example.invalid/r.git"]],
    [["branch", "--force", "main"]],
    [["-c", "a.b=c", "push", "--force"]],
  ])("refuses %j before spawning", async (args) => {
    await expect(git(args, fx.repo)).rejects.toBeInstanceOf(GitDeniedError);
  });

  it("runs an allowed command via argv", async () => {
    const { stdout } = await git(["rev-parse", "--abbrev-ref", "HEAD"], fx.repo);
    expect(stdout.trim()).toBe("main");
  });
});

describe("sameFolderPath", () => {
  it.each([
    ["git's forward slashes", "C:/Users/me/AppData/Local/Temp/vs-x/repo", "C:\\Users\\me\\AppData\\Local\\Temp\\vs-x\\repo"],
    ["drive letter case", "c:\\Users\\me\\repo", "C:\\Users\\me\\repo"],
    ["folder name case", "D:\\a\\Vault-Studio", "D:\\a\\vault-studio"],
    ["a trailing separator", "D:\\a\\repo\\", "D:\\a\\repo"],
    ["a drive root", "D:/", "D:\\"],
  ])("win32: the same folder despite %s", (_what, a, b) => {
    expect(sameFolderPath(a, b, "win32")).toBe(true);
  });

  it.each([
    ["a sub-folder", "C:\\Users\\me\\repo\\sub", "C:\\Users\\me\\repo"],
    ["a sibling with the same prefix", "C:\\Users\\me\\repo2", "C:\\Users\\me\\repo"],
    ["another drive", "D:\\Users\\me\\repo", "C:\\Users\\me\\repo"],
    ["an unexpanded short name", "C:\\Users\\RUNNER~1\\repo", "C:\\Users\\runneradmin\\repo"],
  ])("win32: different folders stay different (%s)", (_what, a, b) => {
    expect(sameFolderPath(a, b, "win32")).toBe(false);
  });

  it("elsewhere the text must match exactly (case and slashes matter)", () => {
    expect(sameFolderPath("/home/me/repo", "/home/me/repo", "linux")).toBe(true);
    expect(sameFolderPath("/home/me/Repo", "/home/me/repo", "linux")).toBe(false);
    expect(sameFolderPath("/home/me/repo/", "/home/me/repo", "linux")).toBe(false);
  });
});

describe("isGitToplevel", () => {
  it("is true for the repository folder and false for a folder inside or above it", async () => {
    fs.mkdirSync(path.join(fx.repo, "sub"));
    expect(await isGitToplevel(fx.repo)).toBe(true);
    expect(await isGitToplevel(path.join(fx.repo, "sub"))).toBe(false);
    expect(await isGitToplevel(fx.root)).toBe(false);
  });

  it("follows a folder link to the repository", async () => {
    const link = path.join(fx.root, "link-to-repo");
    dirLink(fx.repo, link);
    expect(await isGitToplevel(link)).toBe(true);
  });
});

describe("worktree lifecycle", () => {
  it("adds a worktree on a new branch, commits, and merges into a clean base", async () => {
    const wt = path.join(fx.root, "builds", "b1", "worktree");
    const { baseSha } = await addWorktree(fx.repo, { path: wt, branch: "vs-build/b1", base: "main" });
    expect(baseSha).toBe(gitSync(fx.repo, ["rev-parse", "main"]));
    expect(await branchExists(fx.repo, "vs-build/b1")).toBe(true);

    expect((await commitAll(wt, "nothing")).committed).toBe(false);
    fs.writeFileSync(path.join(wt, "ok.txt"), "ok\n");
    const c = await commitAll(wt, "add ok");
    expect(c.committed).toBe(true);
    expect(await diffRange(fx.repo, baseSha, "vs-build/b1")).toContain("+ok");

    const state = await checkoutState(fx.repo);
    expect(state).toMatchObject({ branch: "main", clean: true });
    const merged = await mergeIntoBase(fx.repo, { branch: "vs-build/b1", baseBranch: "main", message: "merge b1" });
    expect(merged.merged).toBe(true);
    expect(fs.existsSync(path.join(fx.repo, "ok.txt"))).toBe(true);

    await removeWorktree(fx.repo, wt, path.join(fx.root, "builds"));
    expect(fs.existsSync(wt)).toBe(false);
    // The branch (the build's log) survives worktree removal.
    expect(await branchExists(fx.repo, "vs-build/b1")).toBe(true);
  });

  it("reports a dirty base and a base on the wrong branch", async () => {
    fs.writeFileSync(path.join(fx.repo, "README.md"), "edited\n");
    expect((await checkoutState(fx.repo)).clean).toBe(false);
    gitSync(fx.repo, ["checkout", "-q", "--", "README.md"]);
    fs.writeFileSync(path.join(fx.repo, "untracked.txt"), "u");
    expect((await checkoutState(fx.repo)).clean).toBe(false);
    fs.rmSync(path.join(fx.repo, "untracked.txt"));
    gitSync(fx.repo, ["checkout", "-q", "-b", "other"]);
    expect(await checkoutState(fx.repo)).toMatchObject({ branch: "other", clean: true });
  });

  it("aborts a conflicting merge and leaves the base exactly as it was", async () => {
    const wt = path.join(fx.root, "builds", "b2", "worktree");
    await addWorktree(fx.repo, { path: wt, branch: "vs-build/b2", base: "main" });
    fs.writeFileSync(path.join(wt, "README.md"), "branch side\n");
    await commitAll(wt, "branch edit");
    fs.writeFileSync(path.join(fx.repo, "README.md"), "base side\n");
    gitSync(fx.repo, ["commit", "-q", "-am", "base edit"]);
    const before = gitSync(fx.repo, ["rev-parse", "HEAD"]);
    const res = await mergeIntoBase(fx.repo, { branch: "vs-build/b2", baseBranch: "main", message: "merge b2" });
    expect(res.merged).toBe(false);
    expect(gitSync(fx.repo, ["rev-parse", "HEAD"])).toBe(before);
    expect((await checkoutState(fx.repo)).clean).toBe(true);
  });

  it("refuses to remove a worktree path outside the builds container", async () => {
    await expect(removeWorktree(fx.repo, fx.repo, path.join(fx.root, "builds"))).rejects.toThrow(ContainmentError);
    expect(fs.existsSync(path.join(fx.repo, "README.md"))).toBe(true);
  });
});
