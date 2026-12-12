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
import { ConfigSchema, type BuildProject } from "../shared/types.js";
import type { StudioProject } from "../shared/projects.js";
import { listStudioProjects } from "./projects.js";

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
