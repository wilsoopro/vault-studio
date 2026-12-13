/**
 * server/folders.test.ts — Settings > Folders (S2): workspace roots replaced
 * live (no restart: Files and uploads use a new root at once, a removed one
 * is refused), the refusals for a new root (the home, /, a credential folder,
 * a missing path), the problems a removal leaves (kept, never dropped), the
 * folder picker (folders only, dot names hidden, refused areas and paths
 * outside home + roots), and the sync.repos editor (git top level inside a
 * root).
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FoldersSaveResult, FsDirsResponse, RootStatus } from "../shared/types.js";
import { gitSync } from "./builds/testing.js";
import { rootId } from "./files/api.js";
import { checkWorkspaceRoots, folderGuard, newRootRefusal } from "./folders.js";
import { startHarness, type Harness } from "./wave4-testing.js";

/** Directory link: a junction on Windows (no privilege needed), a dir symlink elsewhere. Same confinement semantics via realpath. File symlinks stay fs.symlinkSync. */
function dirLink(target: string, linkPath: string): void {
  fs.symlinkSync(target, linkPath, process.platform === "win32" ? "junction" : "dir");
}

let h: Harness;
/** A fixture user home inside the workspace root, with credential folders. */
let fakeHome: string;
/** A folder OUTSIDE the workspace root and the home (a root to add). */
let other: string;

type Saved = FoldersSaveResult & { config: { workspaceRoots: string[]; vault: { root: string } | null; sync: { repos: string[] } } };

async function upload(root: string, name: string, text: string): Promise<number> {
  const res = await fetch(`${h.base}/api/files/upload?root=${root}&path=&name=${name}`, {
    method: "POST",
    headers: { "x-vault-token": h.token, "content-type": "application/octet-stream" },
    body: text,
  });
  return res.status;
}

beforeEach(async () => {
  h = await startHarness("vs-folders-", { config: { brain: { roots: [] } }, app: (fx) => ({ userHome: path.join(fx.root, "fakehome") }) });
  fakeHome = path.join(h.fx.root, "fakehome");
  fs.mkdirSync(path.join(fakeHome, ".ssh"), { recursive: true });
  fs.mkdirSync(path.join(fakeHome, ".config", "app"), { recursive: true });
  fs.mkdirSync(path.join(fakeHome, "Projects", "alpha"), { recursive: true });
  fs.writeFileSync(path.join(fakeHome, "notes.md"), "plain\n");
  other = fs.realpathSync(fs.mkdtempSync(path.join(path.dirname(h.fx.root), "vs-folders-other-")));
  fs.mkdirSync(path.join(other, "vault"));
});

afterEach(async () => {
  await h.close();
  fs.rmSync(other, { recursive: true, force: true });
});

describe("folders: pure rules", () => {
  it("newRootRefusal refuses /, the home, a folder holding it, credential and hidden home folders", () => {
    const g = folderGuard(h.home, fakeHome);
    expect(newRootRefusal(path.parse(other).root, g)).toMatch(/whole disk/);
    expect(newRootRefusal(fakeHome, g)).toMatch(/home folder/);
    expect(newRootRefusal(h.fx.root, g)).toMatch(/holds your home folder/);
    expect(newRootRefusal(path.join(fakeHome, ".ssh"), g)).toMatch(/credential/);
    expect(newRootRefusal(path.join(fakeHome, ".config", "app"), g)).toMatch(/hidden/);
    expect(newRootRefusal(path.join(fakeHome, "Projects"), g)).toBeNull();
    expect(newRootRefusal(other, g)).toBeNull();
  });

  it("Fix2 (W1 MINOR 2): newRootRefusal refuses the data home, a folder inside it and a folder holding it", () => {
    // A data home OUTSIDE the user home (VAULT_STUDIO_HOME=/srv/vault-data, say).
    const data = path.join(other, "vault-data");
    fs.mkdirSync(path.join(data, "builds"), { recursive: true });
    const g = folderGuard(data, fakeHome);
    expect(newRootRefusal(data, g)).toMatch(/data home or inside it/);
    expect(newRootRefusal(path.join(data, "builds"), g)).toMatch(/data home or inside it/);
    expect(newRootRefusal(other, g)).toMatch(/holds the Vault Studio data home/);
    expect(newRootRefusal(path.join(other, "vault"), g)).toBeNull();
    expect(checkWorkspaceRoots([data], { current: [], guard: g })).toEqual({ error: expect.stringMatching(/data home/) });
  });

  it("checkWorkspaceRoots keeps a configured root as written, de-duplicates by real path and caps at 20", () => {
    const g = folderGuard(h.home, fakeHome);
    expect(checkWorkspaceRoots([h.fx.root, other, `${other}/`], { current: [h.fx.root], guard: g })).toEqual({ roots: [h.fx.root, other] });
    expect(checkWorkspaceRoots(["rel/dir"], { current: [], guard: g })).toEqual({ error: expect.stringMatching(/absolute/) });
    expect(checkWorkspaceRoots([], { current: [], guard: g })).toEqual({ error: expect.stringMatching(/at least one/) });
    const many = Array.from({ length: 21 }, (_, i) => {
      const d = path.join(other, `d${i}`);
      fs.mkdirSync(d);
      return d;
    });
    expect(checkWorkspaceRoots(many, { current: [], guard: g })).toEqual({ error: expect.stringMatching(/at most 20/) });
  });
});

describe("folders: PUT /api/config/roots (live, no restart)", () => {
  it("adds a root: /files/roots lists it at once (needsRestart false), upload works, config.json has it", async () => {
    const before = await h.api<{ roots: { id: string }[] }>("GET", "/files/roots");
    expect(before.body.roots.map((r) => r.id)).not.toContain(rootId(other));
    const r = await h.api<Saved>("PUT", "/config/roots", { workspaceRoots: [h.fx.root, other] });
    expect(r.status).toBe(200);
    expect(r.body.roots.map((x) => x.path)).toEqual([h.fx.root, other]);
    expect(r.body.roots.find((x) => x.id === rootId(other))).toMatchObject({ ok: true, needsRestart: false });
    expect(r.body.restart).toMatch(/No restart/);
    expect(r.body.config.workspaceRoots).toEqual([h.fx.root, other]);
    const after = await h.api<{ roots: { id: string; ok: boolean; needsRestart: boolean }[] }>("GET", "/files/roots");
    expect(after.body.roots.find((x) => x.id === rootId(other))).toMatchObject({ ok: true, needsRestart: false });
    expect(await upload(rootId(other), "hello.md", "# hi\n")).toBe(201);
    expect(fs.readFileSync(path.join(other, "hello.md"), "utf8")).toBe("# hi\n");
    const onDisk = JSON.parse(fs.readFileSync(path.join(h.home, "config.json"), "utf8")) as { workspaceRoots: string[]; providers: Record<string, { apiKey?: string }> };
    expect(onDisk.workspaceRoots).toEqual([h.fx.root, other]);
    const listed = await h.api<{ roots: RootStatus[] }>("GET", "/config/roots");
    expect(listed.body.roots.map((x) => x.path)).toEqual([h.fx.root, other]);
  });

  it("refuses the home folder, /, ~/.ssh, a folder holding the home, a missing path and a relative path; nothing changes", async () => {
    for (const bad of [fakeHome, path.parse(other).root, path.join(fakeHome, ".ssh"), path.dirname(h.fx.root), path.join(other, "nope"), "relative/dir"]) {
      const r = await h.api<{ error: string }>("PUT", "/config/roots", { workspaceRoots: [h.fx.root, bad] });
      expect(r.status, bad).toBe(400);
      expect(r.body.error, bad).toMatch(/home folder|whole disk|credential|does not exist|absolute/);
    }
    expect(h.ctx.config.workspaceRoots).toEqual([h.fx.root]);
    expect((await h.api("PUT", "/config/roots", { workspaceRoots: [] })).status).toBe(400);
    expect((await h.api("PUT", "/config/roots", { roots: [other] })).status).toBe(400);
    expect(fs.existsSync(path.join(h.home, "config.json"))).toBe(false);
  });

  it("removes a root: its Files id is 404 and an upload is refused; vault.root and brain.roots inside it come back as problems and are kept", async () => {
    expect((await h.api("PUT", "/config/roots", { workspaceRoots: [h.fx.root, other] })).status).toBe(200);
    fs.mkdirSync(path.join(other, "vault", "Projects"));
    const home = await h.api("POST", "/config/home", { vault: { root: path.join(other, "vault") }, brain: { roots: [path.join(other, "vault", "Projects")] } });
    expect(home.status).toBe(200);
    const r = await h.api<Saved>("PUT", "/config/roots", { workspaceRoots: [h.fx.root] });
    expect(r.status).toBe(200);
    expect(r.body.problems.join("\n")).toMatch(/vault\.root must be inside/);
    expect(r.body.problems.join("\n")).toMatch(/brain\.roots: .* must be inside/);
    expect(r.body.config.vault?.root).toBe(path.join(other, "vault"));
    expect(h.ctx.config.brain.roots).toEqual([path.join(other, "vault", "Projects")]);
    const gone = await h.api<{ error: string }>("GET", `/files/tree?root=${rootId(other)}&path=`);
    expect(gone.status).toBe(404);
    expect(await upload(rootId(other), "x.md", "x")).toBe(404);
    expect((await h.api<{ problems: string[] }>("GET", "/config/roots")).body.problems).toHaveLength(2);
    // A later save that does not touch the stale folders is not refused for them...
    expect((await h.api("POST", "/config", { providers: { mock: { type: "mock" } }, defaultProvider: "mock" })).status).toBe(200);
    expect((await h.api("POST", "/config/home", { displayName: "Sam" })).status).toBe(200);
    // ...but one that adds a new folder outside the roots still is.
    const worse = await h.api<{ error: string }>("POST", "/config/home", { brain: { roots: [path.join(other, "vault", "Projects"), path.join(other, "vault")] } });
    expect(worse.status).toBe(400);
    expect(worse.body.error).toMatch(/brain\.roots/);
    expect(h.ctx.config.vault?.root).toBe(path.join(other, "vault"));
  });

  it("a hand edit the sandbox does not hold is still 409 needsRestart, and PUT /config/roots activates it without one", async () => {
    h.ctx.config.workspaceRoots = [h.fx.root, other];
    expect((await h.api("GET", `/files/tree?root=${rootId(other)}&path=`)).status).toBe(409);
    expect((await h.api("PUT", "/config/roots", { workspaceRoots: [h.fx.root, other] })).status).toBe(200);
    expect((await h.api("GET", `/files/tree?root=${rootId(other)}&path=`)).status).toBe(200);
  });

  it("POST /api/config (the provider form) keeps the roots when it omits them, and checks them when it sends them", async () => {
    expect((await h.api("PUT", "/config/roots", { workspaceRoots: [h.fx.root, other] })).status).toBe(200);
    const save = await h.api("POST", "/config", { providers: { mock: { type: "mock" } }, defaultProvider: "mock" });
    expect(save.status).toBe(200);
    expect(h.ctx.config.workspaceRoots).toEqual([h.fx.root, other]);
    const bad = await h.api<{ error: string }>("POST", "/config", { providers: { mock: { type: "mock" } }, defaultProvider: "mock", workspaceRoots: [h.fx.root, fakeHome] });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/home folder/);
    const fewer = await h.api("POST", "/config", { providers: { mock: { type: "mock" } }, defaultProvider: "mock", workspaceRoots: [h.fx.root] });
    expect(fewer.status).toBe(200);
    expect(await upload(rootId(other), "y.md", "y")).toBe(404);
  });
});

describe("folders: GET /api/fs/inside (asked before a folder is allowed)", () => {
  const inside = (p: string) => h.api<{ path: string; insideRoot: boolean; error?: string }>("GET", `/fs/inside?path=${encodeURIComponent(p)}`);

  it("an allowed folder, with or without a trailing slash, and a folder nested in one are inside", async () => {
    expect((await inside(h.fx.root)).body).toEqual({ path: path.resolve(h.fx.root), insideRoot: true, isFolder: true });
    expect((await inside(`${h.fx.root}${path.sep}`)).body).toEqual({ path: path.resolve(h.fx.root), insideRoot: true, isFolder: true });
    expect((await inside(path.join(h.fx.repo, "..", "repo"))).body).toEqual({ path: path.resolve(h.fx.repo), insideRoot: true, isFolder: true });
    // A folder that does not exist yet still gets the answer for its path, and says it is not there.
    expect((await inside(path.join(h.fx.root, "not-made-yet"))).body).toMatchObject({ insideRoot: true, isFolder: false });
  });

  it("a folder outside, existing or not, is not inside; a link is judged by its real path", async () => {
    // Outside, an existing and a missing folder get the same shape: no word on whether it exists.
    expect((await inside(other)).body).toEqual({ path: path.resolve(other), insideRoot: false });
    expect((await inside(path.join(other, "no-such-folder"))).body).toEqual({ path: path.resolve(path.join(other, "no-such-folder")), insideRoot: false });
    dirLink(h.fx.root, path.join(other, "link-in"));
    expect((await inside(path.join(other, "link-in"))).body.insideRoot).toBe(true);
  });

  it("refuses a relative, empty or repeated path", async () => {
    expect((await h.api("GET", "/fs/inside?path=relative")).status).toBe(400);
    expect((await h.api("GET", "/fs/inside")).status).toBe(400);
    expect((await h.api("GET", "/fs/inside?path=%2Fa&path=%2Fb")).status).toBe(400);
  });
});

describe("folders: GET /api/fs/dirs (the picker)", () => {
  it("defaults to the home and lists sub-folders only, by name, hiding dot names", async () => {
    const r = await h.api<FsDirsResponse>("GET", "/fs/dirs");
    expect(r.status).toBe(200);
    expect(r.body.path).toBe(fs.realpathSync(fakeHome));
    expect(r.body.entries).toEqual([{ name: "Projects", git: false }]);
    expect(r.body.hidden).toBe(2);
    expect(JSON.stringify(r.body)).not.toContain("notes.md");
    const repo = await h.api<FsDirsResponse>("GET", `/fs/dirs?path=${encodeURIComponent(h.fx.root)}`);
    expect(repo.status).toBe(200);
    expect(repo.body.insideRoot).toBe(true);
    expect(repo.body.entries.find((e) => e.name === "repo")).toEqual({ name: "repo", git: true });
    const top = await h.api<FsDirsResponse>("GET", `/fs/dirs?path=${encodeURIComponent(h.fx.repo)}`);
    expect(top.body.gitTop).toBe(true);
  });

  it("refuses credential and hidden folders, paths outside the home and roots, and relative paths", async () => {
    const ssh = await h.api<{ error: string }>("GET", `/fs/dirs?path=${encodeURIComponent(path.join(fakeHome, ".ssh"))}`);
    expect(ssh.status).toBe(403);
    expect((await h.api("GET", `/fs/dirs?path=${encodeURIComponent(path.join(fakeHome, ".config"))}`)).status).toBe(403);
    const out = await h.api<{ error: string }>("GET", `/fs/dirs?path=${encodeURIComponent(other)}`);
    expect(out.status).toBe(403);
    expect(out.body.error).toMatch(/home folder and the workspace roots/);
    // No existence probe outside the walkable area: a missing path there is 403, not 404.
    expect((await h.api("GET", `/fs/dirs?path=${encodeURIComponent(path.join(other, "no-such-folder"))}`)).status).toBe(403);
    expect((await h.api("GET", "/fs/dirs?path=relative")).status).toBe(400);
    expect((await h.api("GET", `/fs/dirs?path=${encodeURIComponent(path.join(fakeHome, "nope"))}`)).status).toBe(404);
    expect((await h.api("GET", `/fs/dirs?path=${encodeURIComponent(path.join(fakeHome, "notes.md"))}`)).status).toBe(400);
    expect((await h.api("GET", "/fs/dirs?scope=all")).status).toBe(400);
  });

  it("walks up from a root: the folders above it are listed, but only the way back down to a root", async () => {
    const up = await h.api<FsDirsResponse>("GET", `/fs/dirs?path=${encodeURIComponent(path.dirname(h.fx.root))}`);
    expect(up.status).toBe(200);
    const names = up.body.entries.map((e) => e.name);
    expect(names).toContain(path.basename(h.fx.root));
    expect(names).not.toContain(path.basename(other));
    expect(up.body.insideRoot).toBe(false);
  });

  it("a symlink out of the home is judged by its real path", async () => {
    dirLink(other, path.join(fakeHome, "link-out"));
    const r = await h.api<FsDirsResponse>("GET", "/fs/dirs");
    expect(r.body.entries.map((e) => e.name)).not.toContain("link-out");
    expect((await h.api("GET", `/fs/dirs?path=${encodeURIComponent(path.join(fakeHome, "link-out"))}`)).status).toBe(403);
  });

  it("scope=roots starts at the first root and refuses the home outside a root", async () => {
    const r = await h.api<FsDirsResponse>("GET", "/fs/dirs?scope=roots");
    expect(r.status).toBe(200);
    expect(r.body.path).toBe(h.fx.root);
    expect((await h.api("PUT", "/config/roots", { workspaceRoots: [other] })).status).toBe(200);
    expect((await h.api("GET", `/fs/dirs?scope=roots&path=${encodeURIComponent(path.join(fakeHome, "Projects"))}`)).status).toBe(403);
    expect((await h.api("GET", `/fs/dirs?scope=roots&path=${encodeURIComponent(path.join(other, "vault"))}`)).status).toBe(200);
  });
});

describe("folders: GET /api/fs/dirs?files=1 (picking a program file)", () => {
  it("adds the folder's file names, and nothing but names; dot files stay hidden", async () => {
    fs.writeFileSync(path.join(fakeHome, ".secret-file"), "token\n");
    const r = await h.api<FsDirsResponse>("GET", "/fs/dirs?files=1");
    expect(r.status).toBe(200);
    expect(r.body.entries).toEqual([{ name: "Projects", git: false }]);
    expect(r.body.files).toEqual([{ name: "notes.md" }]);
    expect(r.body.hidden).toBe(3);
    // Names only: no size, no content.
    expect(JSON.stringify(r.body)).not.toContain("plain");
    expect(JSON.stringify(r.body)).not.toContain(".secret-file");
  });

  it("without files=1 the answer has no file list, and any other value is refused", async () => {
    expect((await h.api<FsDirsResponse>("GET", "/fs/dirs")).body.files).toBeUndefined();
    expect((await h.api("GET", "/fs/dirs?files=yes")).status).toBe(400);
    expect((await h.api("GET", "/fs/dirs?files=1&files=1")).status).toBe(400);
  });

  it("opens no folder the folder picker refuses", async () => {
    expect((await h.api("GET", `/fs/dirs?files=1&path=${encodeURIComponent(path.join(fakeHome, ".ssh"))}`)).status).toBe(403);
    expect((await h.api("GET", `/fs/dirs?files=1&path=${encodeURIComponent(path.join(fakeHome, ".config"))}`)).status).toBe(403);
    expect((await h.api("GET", `/fs/dirs?files=1&path=${encodeURIComponent(other)}`)).status).toBe(403);
    dirLink(other, path.join(fakeHome, "link-out"));
    expect((await h.api("GET", `/fs/dirs?files=1&path=${encodeURIComponent(path.join(fakeHome, "link-out"))}`)).status).toBe(403);
  });

  it.skipIf(process.platform === "win32")("a link to a file outside the home and roots is not named", async () => {
    fs.writeFileSync(path.join(other, "outside.txt"), "x\n");
    fs.symlinkSync(path.join(other, "outside.txt"), path.join(fakeHome, "link-file"));
    fs.symlinkSync(path.join(fakeHome, "notes.md"), path.join(fakeHome, "link-inside"));
    const r = await h.api<FsDirsResponse>("GET", "/fs/dirs?files=1");
    expect(r.body.files).toEqual([{ name: "link-inside" }, { name: "notes.md" }]);
    expect(r.body.hidden).toBe(3);
  });

  it.skipIf(process.platform === "win32")("a link to a hidden file, or to a dot file in an allowed folder, is not named", async () => {
    fs.writeFileSync(path.join(fakeHome, ".netrc"), "machine x\n");
    fs.symlinkSync(path.join(fakeHome, ".netrc"), path.join(fakeHome, "x"));
    fs.writeFileSync(path.join(other, "vault", ".env"), "KEY=1\n");
    fs.symlinkSync(path.join(other, "vault", ".env"), path.join(other, "vault", "settings"));
    const home = await h.api<FsDirsResponse>("GET", "/fs/dirs?files=1");
    expect(home.body.files).toEqual([{ name: "notes.md" }]);
    expect((await h.api("PUT", "/config/roots", { workspaceRoots: [path.join(other, "vault")] })).status).toBe(200);
    const vault = await h.api<FsDirsResponse>("GET", `/fs/dirs?files=1&path=${encodeURIComponent(path.join(other, "vault"))}`);
    expect(vault.status).toBe(200);
    expect(vault.body.files).toEqual([]);
  });

  it("a folder above an allowed folder, outside the home, names no file; the allowed folder does", async () => {
    const mid = path.join(other, "work");
    const proj = path.join(mid, "proj");
    fs.mkdirSync(proj, { recursive: true });
    fs.writeFileSync(path.join(other, "top-secret.txt"), "x\n");
    fs.writeFileSync(path.join(mid, "payroll.txt"), "x\n");
    fs.writeFileSync(path.join(proj, "tool.bin"), "x\n");
    expect((await h.api("PUT", "/config/roots", { workspaceRoots: [proj] })).status).toBe(200);
    for (const scope of ["home", "roots"]) {
      for (const above of [other, mid, path.dirname(other), path.parse(other).root]) {
        const r = await h.api<FsDirsResponse>("GET", `/fs/dirs?files=1&scope=${scope}&path=${encodeURIComponent(above)}`);
        expect(r.status).toBe(200);
        expect(r.body.files).toEqual([]);
        expect(r.body.insideRoot).toBe(false);
      }
      // The way down to the allowed folder is still shown, and nothing else.
      const up = await h.api<FsDirsResponse>("GET", `/fs/dirs?files=1&scope=${scope}&path=${encodeURIComponent(other)}`);
      expect(up.body.entries.map((e) => e.name)).toEqual(["work"]);
      expect(JSON.stringify(up.body)).not.toContain("top-secret");
      const inside = await h.api<FsDirsResponse>("GET", `/fs/dirs?files=1&scope=${scope}&path=${encodeURIComponent(proj)}`);
      expect(inside.body.files).toEqual([{ name: "tool.bin" }]);
    }
  });

  it.skipIf(process.platform === "win32")("a link in a folder above an allowed folder is not named, even to an allowed file", async () => {
    const proj = path.join(other, "proj");
    fs.mkdirSync(proj);
    fs.writeFileSync(path.join(proj, "tool.bin"), "x\n");
    fs.symlinkSync(path.join(proj, "tool.bin"), path.join(other, "shortcut"));
    expect((await h.api("PUT", "/config/roots", { workspaceRoots: [proj] })).status).toBe(200);
    const r = await h.api<FsDirsResponse>("GET", `/fs/dirs?files=1&path=${encodeURIComponent(other)}`);
    expect(r.body.files).toEqual([]);
  });

  it("needs the token and shares the picker's rate limit", async () => {
    expect((await fetch(`${h.base}/api/fs/dirs?files=1`)).status).toBe(401);
    const statuses: number[] = [];
    for (let i = 0; i < 125; i++) statuses.push((await h.api("GET", "/fs/dirs?files=1")).status);
    expect(statuses.slice(0, 100).every((s) => s === 200)).toBe(true);
    expect(statuses).toContain(429);
  });
});

describe("folders: PUT /api/config/sync", () => {
  it("saves git top levels inside a root, live, and refuses the rest", async () => {
    const ok = await h.api<Saved>("PUT", "/config/sync", { repos: [h.fx.repo] });
    expect(ok.status).toBe(200);
    expect(ok.body.config.sync.repos).toEqual([h.fx.repo]);
    expect(h.ctx.config.sync.repos).toEqual([h.fx.repo]);
    fs.mkdirSync(path.join(h.fx.repo, "sub"));
    const sub = await h.api<{ error: string }>("PUT", "/config/sync", { repos: [path.join(h.fx.repo, "sub")] });
    expect(sub.status).toBe(400);
    expect(sub.body.error).toMatch(/top level of a git checkout/);
    gitSync(other, ["init", "-q", "-b", "main"]);
    const out = await h.api<{ error: string }>("PUT", "/config/sync", { repos: [other] });
    expect(out.status).toBe(400);
    expect(out.body.error).toMatch(/inside one of workspaceRoots/);
    expect((await h.api("PUT", "/config/sync", { repos: ["repo"] })).status).toBe(400);
    expect((await h.api("PUT", "/config/sync", { repos: [path.join(h.fx.root, "missing")] })).status).toBe(400);
    expect(h.ctx.config.sync.repos).toEqual([h.fx.repo]);
    const cleared = await h.api<Saved>("PUT", "/config/sync", { repos: [] });
    expect(cleared.body.config.sync.repos).toEqual([]);
  });
});
