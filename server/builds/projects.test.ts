/**
 * server/builds/projects.test.ts — S3: register, edit and remove build
 * projects from the UI's simple shape over the real app. A registered fixture
 * repo takes a build through the existing queue + run routes; repoPath is
 * judged exactly like the template route (absolute, git top level, inside a
 * workspace root, not the data home); commands are argv arrays only; edits
 * and removals are refused while a build of the project still needs it.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../index.js";
import { studioPaths } from "../config.js";
import { ConfigSchema, type Build, type BuildProject } from "../../shared/types.js";
import type { BuildEngine } from "./engines/types.js";
import { detectVerifyCommand, projectSlug, uniqueProjectId } from "./projects.js";
import { gitSync, makeFixtureRepo, VERIFY_OK_TXT, type FixtureRepo } from "./testing.js";

let fx: FixtureRepo;
let home: string;
let server: Server;
let base: string;
let token: string;

const engine: BuildEngine = {
  id: "fake",
  label: "Fake",
  async preflight() {
    return { ok: true };
  },
  async run(ctx) {
    ctx.phase("building");
    ctx.files.write("ok.txt", "ok\n");
    return { summary: "ok" };
  },
};

beforeEach(async () => {
  fx = makeFixtureRepo("vs-builds-projects-");
  home = path.join(fx.root, "home");
  fs.mkdirSync(home);
  const config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", workspaceRoots: [fx.root] });
  const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, buildEngines: [engine] });
  token = ctx.token;
  server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fx.cleanup();
});

async function call(method: string, p: string, body?: unknown) {
  const res = await fetch(`${base}/api${p}`, {
    method,
    headers: { "x-vault-token": token, "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

async function waitFor(id: string, pred: (b: Build) => boolean): Promise<Build> {
  for (let i = 0; i < 200; i++) {
    const b = (await call("GET", `/builds/${id}`)).body.build as Build;
    if (pred(b)) return b;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("timed out waiting for build");
}

/** A second git repo under the workspace root, on `branch`, with `files` committed. */
function extraRepo(name: string, branch: string, files: Record<string, string>): string {
  const dir = path.join(fx.root, name);
  fs.mkdirSync(dir);
  gitSync(dir, ["init", "-q", "-b", branch]);
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text);
  gitSync(dir, ["add", "-A"]);
  gitSync(dir, ["commit", "-q", "-m", "init"]);
  return dir;
}

const register = (body: Record<string, unknown>) => call("POST", "/builds/projects", body);

describe("S3: register a project from the UI shape", () => {
  it("registers the fixture repo (slug id, git default branch) and a build on it reaches its first state", async () => {
    const r = await register({ name: "My Demo App", repoPath: fx.repo, verifyCommand: VERIFY_OK_TXT });
    expect(r.status).toBe(201);
    const p = r.body.project as BuildProject;
    expect(p).toMatchObject({ id: "my-demo-app", name: "My Demo App", repoPath: fx.repo, baseBranch: "main", verify: VERIFY_OK_TXT });
    expect(((await call("GET", "/builds/projects")).body.projects as BuildProject[]).map((x) => x.id)).toEqual(["my-demo-app"]);

    const q = await call("POST", "/builds", { projectId: p.id, title: "add ok.txt", engine: "fake" });
    expect(q.status).toBe(201);
    const id = (q.body.build as Build).id;
    expect((q.body.build as Build).status).toBe("queued");
    const run = await call("POST", `/builds/${id}/run`);
    expect(run.status).toBe(202);
    expect((run.body.build as Build).status).toBe("planning");
    expect((await waitFor(id, (b) => b.status === "ready" || b.status === "failed")).status).toBe("ready");
  });

  it("detects the verify command and the checked-out branch when neither is given", async () => {
    const npm = extraRepo("web-app", "trunk", { "package.json": JSON.stringify({ scripts: { test: "vitest run" } }) });
    const r = await register({ name: "Web app", repoPath: npm });
    expect(r.status).toBe(201);
    expect(r.body.project).toMatchObject({ id: "web-app", baseBranch: "trunk", verify: ["npm", "test"] });
    const mk = extraRepo("tool", "main", { Makefile: "build:\n\ttrue\ntest:\n\ttrue\n" });
    expect(((await register({ name: "Tool", repoPath: mk })).body.project as BuildProject).verify).toEqual(["make", "test"]);
  });

  it("asks for a verify command when none can be detected, and refuses a missing default branch", async () => {
    const r = await register({ name: "Bare", repoPath: fx.repo });
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toMatch(/could not detect a verify command/);
    const bad = await register({ name: "Bare", repoPath: fx.repo, verifyCommand: VERIFY_OK_TXT, defaultBranch: "nope" });
    expect(bad.status).toBe(400);
    expect(String(bad.body.error)).toMatch(/base branch "nope" not found/);
  });

  it("refuses a non-git folder, a subfolder, a relative path, a path outside the roots and one inside the data home", async () => {
    const plain = path.join(fx.root, "plain");
    fs.mkdirSync(plain);
    fs.mkdirSync(path.join(fx.repo, "sub"));
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-outside-")));
    try {
      gitSync(outside, ["init", "-q", "-b", "main"]);
      const inHome = path.join(home, "inner");
      fs.mkdirSync(inHome);
      gitSync(inHome, ["init", "-q", "-b", "main"]);
      const cases: [string, RegExp][] = [
        [plain, /not a git repository/],
        [path.join(fx.repo, "sub"), /not a git repository \(or not its top level\)/],
        ["repo", /must be an absolute path/],
        [path.join(fx.root, "missing"), /does not exist/],
        [outside, /outside every configured workspace root/],
        [inHome, /inside the Vault Studio data home/],
      ];
      for (const [repoPath, msg] of cases) {
        const r = await register({ name: "X", repoPath, verifyCommand: VERIFY_OK_TXT });
        expect(r.status, repoPath).toBe(400);
        expect(String(r.body.error)).toMatch(msg);
      }
      // A repository that HOLDS the data home is refused too.
      gitSync(fx.root, ["init", "-q", "-b", "main"]);
      gitSync(fx.root, ["commit", "-q", "--allow-empty", "-m", "root"]);
      const holds = await register({ name: "Root", repoPath: fx.root, verifyCommand: VERIFY_OK_TXT });
      expect(holds.status).toBe(400);
      expect(String(holds.body.error)).toMatch(/a folder that holds it/);
      expect((await call("GET", "/builds/projects")).body.projects).toEqual([]);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("refuses a shell-string verify command, unknown fields and a repository registered already", async () => {
    for (const verifyCommand of ["npm test", ["npm test"]]) {
      const r = await register({ name: "X", repoPath: fx.repo, verifyCommand });
      expect(r.status).toBe(400);
      expect(String(r.body.error)).toMatch(/must be an argv array/);
    }
    expect((await register({ name: "X", repoPath: fx.repo, verifyCommand: VERIFY_OK_TXT, shell: true })).status).toBe(400);
    expect((await register({ name: "Demo", repoPath: fx.repo, verifyCommand: VERIFY_OK_TXT })).status).toBe(201);
    const dup = await register({ name: "Again", repoPath: fx.repo, verifyCommand: VERIFY_OK_TXT });
    expect(dup.status).toBe(409);
    expect(String(dup.body.error)).toMatch(/already registered as "Demo" \(demo\)/);
  });

  it("keeps the full-shape route and the template route", async () => {
    const full = await call("POST", "/builds/projects", { id: "full", name: "Full", repoPath: fx.repo, baseBranch: "main", verify: VERIFY_OK_TXT });
    expect(full.status).toBe(201);
    const t = await call("POST", "/backlog/templates/vault-studio/register", { repoPath: fx.repo, engine: "fake" });
    expect(t.status).toBe(201);
    expect((t.body.project as BuildProject).id).toBe("vault-studio");
  });
});

describe("S3: edit and remove a project", () => {
  async function demo(): Promise<BuildProject> {
    return (await register({ name: "Demo", repoPath: fx.repo, verifyCommand: VERIFY_OK_TXT })).body.project as BuildProject;
  }

  it("PATCH edits fields, keeps the id, clears setup/engine with null, and re-validates", async () => {
    const p = await demo();
    const r = await call("PATCH", `/builds/projects/${p.id}`, { name: "Demo two", verify: ["npm", "test"], setup: ["npm", "ci"], engine: "fake" });
    expect(r.status).toBe(200);
    expect(r.body.project).toMatchObject({ id: "demo", name: "Demo two", verify: ["npm", "test"], setup: ["npm", "ci"], engine: "fake" });
    const cleared = await call("PATCH", `/builds/projects/${p.id}`, { setup: null, engine: null });
    expect(cleared.body.project).not.toHaveProperty("setup");
    expect(cleared.body.project).not.toHaveProperty("engine");
    expect((await call("PATCH", `/builds/projects/${p.id}`, { id: "other" })).status).toBe(400);
    expect((await call("PATCH", `/builds/projects/${p.id}`, { verify: "npm test" })).status).toBe(400);
    expect((await call("PATCH", `/builds/projects/${p.id}`, { verify: ["sudo", "make"] })).status).toBe(400);
    expect((await call("PATCH", `/builds/projects/${p.id}`, { repoPath: path.join(home) })).status).toBe(400);
    expect((await call("PATCH", "/builds/projects/nope", { name: "x" })).status).toBe(404);
  });

  it("refuses moving or removing a project while a build of it is queued, and removes it (with its backlog) after", async () => {
    const p = await demo();
    const item = await call("POST", "/backlog", { projectId: p.id, title: "an idea" });
    expect(item.status).toBe(201);
    const q = await call("POST", "/builds", { projectId: p.id, title: "t", engine: "fake" });
    const id = (q.body.build as Build).id;
    const move = await call("PATCH", `/builds/projects/${p.id}`, { baseBranch: "other" });
    expect(move.status).toBe(409);
    expect(String(move.body.error)).toMatch(/queued; finish it before changing the repository or base branch/);
    // A rename is fine while it waits.
    expect((await call("PATCH", `/builds/projects/${p.id}`, { name: "Renamed" })).status).toBe(200);
    const del = await call("DELETE", `/builds/projects/${p.id}`);
    expect(del.status).toBe(409);
    expect(String(del.body.error)).toMatch(new RegExp(`build ${id} of this project is queued`));
    expect((await call("POST", `/builds/${id}/cancel`)).status).toBe(200);
    expect((await call("DELETE", `/builds/projects/${p.id}`)).status).toBe(200);
    expect((await call("GET", "/builds/projects")).body.projects).toEqual([]);
    expect((await call("GET", `/backlog?projectId=${p.id}`)).body.items).toEqual([]);
    expect((await call("DELETE", `/builds/projects/${p.id}`)).status).toBe(404);
  });

  it("refuses removing a project whose build is waiting for review", async () => {
    const p = await demo();
    const id = ((await call("POST", "/builds", { projectId: p.id, title: "t", engine: "fake" })).body.build as Build).id;
    await call("POST", `/builds/${id}/run`);
    await waitFor(id, (b) => b.status === "ready");
    const del = await call("DELETE", `/builds/projects/${p.id}`);
    expect(del.status).toBe(409);
    expect(String(del.body.error)).toMatch(/waiting for review/);
  });
});

describe("S3: project helpers", () => {
  it("slugs names into valid project ids and suffixes a taken one", () => {
    expect(projectSlug("My Demo App")).toBe("my-demo-app");
    expect(projectSlug("  Ünïcode / stuff!! ")).toBe("unicode-stuff");
    expect(projectSlug("!!!")).toBe("project");
    expect(projectSlug("x".repeat(200))).toHaveLength(56);
    expect(uniqueProjectId("demo", new Set(["demo", "demo-2"]))).toBe("demo-3");
  });

  it("detects verify commands from build files and ignores the npm placeholder", () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "vs-detect-"));
    try {
      expect(detectVerifyCommand(d)).toBeUndefined();
      fs.writeFileSync(path.join(d, "package.json"), JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }));
      expect(detectVerifyCommand(d)).toBeUndefined();
      fs.writeFileSync(path.join(d, "go.mod"), "module x\n");
      expect(detectVerifyCommand(d)).toEqual(["go", "test", "./..."]);
      fs.writeFileSync(path.join(d, "Cargo.toml"), "[package]\n");
      expect(detectVerifyCommand(d)).toEqual(["cargo", "test"]);
      fs.writeFileSync(path.join(d, "package.json"), JSON.stringify({ scripts: { test: "jest" } }));
      expect(detectVerifyCommand(d)).toEqual(["npm", "test"]);
    } finally {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });
});
