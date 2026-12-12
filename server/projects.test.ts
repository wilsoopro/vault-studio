/**
 * server/projects.test.ts — GET /api/projects joins Vault Brain projects and
 * Builds projects on the folder's real path, and says whether a notes-only
 * folder is a git folder. HTTP test on a real (loopback, token-guarded) app.
 */
import { describe, it, expect, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "./index.js";
import { studioPaths } from "./config.js";
import express from "express";
import { ConfigSchema, type BrainProject, type BuildProject } from "../shared/types.js";
import type { StudioProject } from "../shared/projects.js";
import { scanBrain } from "./brain.js";
import { PROJECTS_PER_MIN, brainProjectFolder, labelRoots, listStudioProjects, registerProjectRoutes, type ProjectRouteDeps } from "./projects.js";

const tmps: string[] = [];
function tmp(prefix: string): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tmps.push(d);
  return d;
}

function git(cwd: string, args: string[]): void {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, env, stdio: "ignore" });
}

/** `<root>/<name>` with the given files; a git repo with one commit when asked. */
function folder(root: string, name: string, files: Record<string, string>, repo = false): string {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), text);
  if (repo) {
    git(dir, ["init", "-q", "-b", "main"]);
    git(dir, ["add", "."]);
    git(dir, ["commit", "-q", "-m", "init"]);
  }
  return dir;
}

const buildProject = (repoPath: string): BuildProject => ({
  id: "demo",
  name: "Demo build",
  repoPath,
  baseBranch: "main",
  verify: ["npm", "test"],
  verifyTimeoutSec: 600,
  allowedPaths: ["."],
  envPassthrough: [],
});

let server: Server | undefined;
afterEach(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = undefined;
  while (tmps.length) fs.rmSync(tmps.pop()!, { recursive: true, force: true });
});

describe("listStudioProjects", () => {
  it("reads git from a .git entry at the top of a notes-only folder", () => {
    const ws = tmp("vs-proj-");
    const plain = folder(ws, "plain", { "STATE.md": "# Plain\n" });
    const repo = folder(ws, "repo", { "STATE.md": "# Repo\n" }, true);
    const snapshot = {
      projects: [plain, repo].map((dir) => ({
        id: path.basename(dir),
        name: path.basename(dir),
        dir: path.basename(dir),
        root: path.basename(ws),
        track: "work",
        tags: [],
        state: { present: true, headline: null, lastUpdated: null },
        features: { present: false, count: 0, latest: null },
        backlogTop: null,
        journal: { present: false, latest: null, count: 0 },
        latestActivity: null,
        ageDays: null,
        active: false,
      })),
    };
    // The Brain names its folder by a label (the folder's own name), never the full path.
    const list = listStudioProjects({ snapshot, builds: [], brainRoots: [ws] });
    expect(list.map((p) => [p.name, p.git])).toEqual([["plain", false], ["repo", true]]);
  });

  it("a Builds project whose folder is gone still shows, with the path as saved", () => {
    const list = listStudioProjects({ snapshot: { projects: [] }, builds: [buildProject(path.join(os.tmpdir(), "vs-proj-gone-nowhere"))], brainRoots: [] });
    expect(list).toHaveLength(1);
    expect(list[0]!.build?.id).toBe("demo");
  });
});

const brainProject = (id: string, dir: string, root: string): BrainProject => ({
  id,
  name: id,
  dir,
  root,
  track: "work",
  tags: [],
  state: { present: true, headline: null, lastUpdated: null },
  features: { present: false, count: 0, latest: null },
  backlogTop: null,
  journal: { present: false, latest: null, count: 0 },
  latestActivity: null,
  ageDays: null,
  active: false,
});

describe("two Brain folders with the same label", () => {
  /** <a>/notes/app (plain) and <b>/notes/app (a git repo): both Brain folders are shown as "notes". */
  function twins(): { ws: string; rootA: string; rootB: string; plain: string; repo: string } {
    const ws = tmp("vs-proj-twin-");
    const rootA = path.join(ws, "a", "notes");
    const rootB = path.join(ws, "b", "notes");
    const plain = folder(rootA, "app", { "STATE.md": "# Plain app\n" });
    const repo = folder(rootB, "app", { "STATE.md": "# Repo app\n" }, true);
    return { ws, rootA, rootB, plain, repo };
  }

  it("the scan says which folder each project is, so the right one is offered for builds", async () => {
    const t = twins();
    const { snapshot, dirs } = await scanBrain({ roots: [t.rootA, t.rootB], workspaceRoots: [t.ws], inventoryFile: undefined });
    expect(snapshot.projects.map((p) => [p.id, p.root])).toEqual([["app", "notes"], ["app~2", "notes"]]);
    expect(dirs).toEqual({ app: t.plain, "app~2": t.repo });
    const list = listStudioProjects({ snapshot, builds: [], brainRoots: [t.rootA, t.rootB], dirs });
    expect(list.map((p) => [p.path, p.git, p.pathKnown])).toEqual([[t.plain, false, undefined], [t.repo, true, undefined]]);
  });

  it("by label alone the folder cannot be told: no path is guessed and builds are not offered", () => {
    const t = twins();
    const list = listStudioProjects({ snapshot: { projects: [brainProject("app~2", "app", "notes")] }, builds: [], brainRoots: [t.rootA, t.rootB] });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ key: "brain:app~2", git: false, pathKnown: false });
    // Never the first match (the plain twin) presented as this project's folder.
    expect(list[0]!.path).not.toBe(t.plain);
    expect(list[0]!.path).not.toBe(t.repo);
  });

  it("by label, only one of the two holds the folder: that one is taken", () => {
    const t = twins();
    const only = folder(t.rootB, "solo", { "STATE.md": "# Solo\n" }, true);
    expect(brainProjectFolder({ root: "notes", dir: "solo" }, labelRoots([t.rootA, t.rootB], undefined))).toBe(only);
    expect(brainProjectFolder({ root: "notes", dir: "missing" }, labelRoots([t.rootA, t.rootB], undefined))).toBeUndefined();
  });

  it("the same folder listed twice is one folder, not a tie", () => {
    const t = twins();
    expect(brainProjectFolder({ root: "notes", dir: "app" }, labelRoots([t.rootA, `${t.rootA}${path.sep}`], undefined))).toBe(t.plain);
  });
});

describe("a relative Brain folder", () => {
  it("is shown as written and found from the server's working folder", () => {
    const ws = fs.realpathSync(fs.mkdtempSync(path.join(process.cwd(), ".vs-proj-rel-")));
    tmps.push(ws);
    const repo = folder(ws, "tool", { "STATE.md": "# Tool\n" }, true);
    const rel = path.relative(process.cwd(), ws);
    expect(path.isAbsolute(rel)).toBe(false);
    const list = listStudioProjects({ snapshot: { projects: [brainProject("tool", "tool", rel.split(path.sep).join("/"))] }, builds: [], brainRoots: [rel] });
    expect(list.map((p) => [p.path, p.git, p.pathKnown])).toEqual([[repo, true, undefined]]);
  });
});

describe("GET /api/projects: failures answer, they never hang or look empty", () => {
  async function serve(deps: ProjectRouteDeps): Promise<string> {
    const app = express();
    const api = express.Router();
    registerProjectRoutes(api, deps);
    app.use("/api", api);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => server!.once("listening", () => r()));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/projects`;
  }
  const noRoots = () => ({ roots: [] as string[] });

  it("a failed Brain scan still lists the Builds projects and says the notes are missing", async () => {
    const url = await serve({ brain: () => Promise.reject(new Error("scan failed")), buildProjects: () => [buildProject("/nowhere/demo")], brainRoots: noRoots });
    const res = await fetch(url);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { projects: StudioProject[]; brainError?: boolean };
    expect(body.brainError).toBe(true);
    expect(body.projects.map((p) => p.build?.id)).toEqual(["demo"]);
  });

  it("a good read carries no brainError", async () => {
    const url = await serve({ brain: async () => ({ snapshot: { projects: [] } }), buildProjects: () => [], brainRoots: noRoots });
    expect(await (await fetch(url)).json()).toEqual({ projects: [] });
  });

  it("a throw while the list is put together answers 500 (the request does not hang)", async () => {
    const lines: string[] = [];
    const url = await serve({
      brain: async () => ({ snapshot: { projects: [] } }),
      buildProjects: () => {
        throw new Error("projects.json is unreadable at /secret/place");
      },
      brainRoots: noRoots,
      log: (l) => lines.push(l),
    });
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    expect(res.status).toBe(500);
    // The answer names no path; the log names only the kind of error.
    expect(await res.json()).toEqual({ error: "the project list could not be read" });
    expect(lines).toEqual(["[projects] the project list failed (Error)"]);
  });

  it("a throw after a failed Brain scan answers 500 too", async () => {
    const url = await serve({
      brain: () => Promise.reject(new Error("scan failed")),
      buildProjects: () => {
        throw new Error("no");
      },
      brainRoots: noRoots,
    });
    expect((await fetch(url, { signal: AbortSignal.timeout(5000) })).status).toBe(500);
  });

  it("is rate limited like the folder picker", async () => {
    const url = await serve({ brain: async () => ({ snapshot: { projects: [] } }), buildProjects: () => [], brainRoots: noRoots });
    const statuses = await Promise.all(Array.from({ length: PROJECTS_PER_MIN + 1 }, () => fetch(url).then((r) => r.status)));
    expect(statuses.filter((s) => s === 200)).toHaveLength(PROJECTS_PER_MIN);
    expect(statuses.filter((s) => s === 429)).toHaveLength(1);
  });
});

describe("GET /api/projects", () => {
  it("one row per folder: notes and builds joined, notes-only rows say whether they are git", async () => {
    const ws = tmp("vs-proj-ws-");
    const home = tmp("vs-proj-home-");
    const both = folder(ws, "both", { "STATE.md": "# Both\n\nShipping soon.\n", "package.json": '{"scripts":{"test":"node -v"}}' }, true);
    folder(ws, "notes-only", { "BACKLOG.md": "- [ ] first task\n" });
    const ctx = createApp({ config: ConfigSchema.parse({ workspaceRoots: [ws], brain: { roots: [ws] } }), paths: studioPaths(home), kiroAgentsDir: null, log: () => undefined });
    server = ctx.app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => server!.once("listening", () => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const h = { "x-vault-token": ctx.token, "content-type": "application/json" };

    // No token: refused like every other route.
    expect((await fetch(`${base}/api/projects`)).status).toBe(401);

    const reg = await fetch(`${base}/api/builds/projects`, { method: "POST", headers: h, body: JSON.stringify({ name: "Both", repoPath: both }) });
    expect(reg.status).toBe(201);

    const res = await fetch(`${base}/api/projects`, { headers: h });
    expect(res.status).toBe(200);
    const { projects } = (await res.json()) as { projects: StudioProject[] };
    expect(projects.map((p) => p.name)).toEqual(["Both", "notes-only"]);
    const joined = projects[0]!;
    expect(joined.path).toBe(both);
    expect(joined.git).toBe(true);
    expect(joined.build?.id).toBe("both");
    expect(joined.brain?.state.present).toBe(true);
    const notes = projects[1]!;
    expect(notes.git).toBe(false);
    expect(notes.build).toBeUndefined();
    expect(notes.brain?.state.present).toBe(false);
  });
});
