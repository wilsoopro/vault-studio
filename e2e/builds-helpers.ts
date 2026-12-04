/**
 * e2e/builds-helpers.ts — shared setup for the Command Centre / CI Engine
 * specs: a throwaway git repository inside the e2e workspace root (so the
 * server accepts it as a build project) registered through the real API. The
 * builds themselves run on the boot server's OFFLINE `e2e-fake` engine.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { APIRequestContext } from "@playwright/test";

const GIT_ID = ["-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", "-c", "commit.gpgsign=false"];

function git(cwd: string, args: string[]): void {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  execFileSync("git", [...GIT_ID, ...args], { cwd, env, stdio: "ignore" });
}

/** Create `<root>/<name>` as a git repo on `main` with one commit; returns its path. */
export function makeRepo(root: string, name = "demo-repo"): string {
  const repo = path.join(fs.realpathSync(root), name);
  fs.mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-q", "-b", "main"]);
  fs.writeFileSync(path.join(repo, "README.md"), "# demo\n");
  git(repo, ["add", "README.md"]);
  git(repo, ["commit", "-q", "-m", "init"]);
  return repo;
}

/** Register a build project whose verify always passes (no shell; argv only). */
export async function registerProject(
  request: APIRequestContext,
  server: { baseURL: string; token: string },
  repo: string,
  id = "demo",
): Promise<void> {
  const res = await request.post(`${server.baseURL}/api/builds/projects`, {
    headers: { "x-vault-token": server.token },
    data: { id, name: "Demo project", repoPath: repo, baseBranch: "main", verify: ["node", "-e", "process.exit(0)"], engine: "e2e-fake" },
  });
  if (res.status() !== 201) throw new Error(`project register failed: ${res.status()} ${await res.text()}`);
}

/** Queue + start a build on the fake engine through the API; returns its id. */
export async function startBuild(
  request: APIRequestContext,
  server: { baseURL: string; token: string },
  title: string,
  projectId = "demo",
): Promise<string> {
  const h = { "x-vault-token": server.token };
  const q = await request.post(`${server.baseURL}/api/builds`, { headers: h, data: { projectId, title, engine: "e2e-fake" } });
  const id = ((await q.json()) as { build: { id: string } }).build.id;
  const r = await request.post(`${server.baseURL}/api/builds/${id}/run`, { headers: h });
  if (r.status() !== 202) throw new Error(`run failed: ${r.status()} ${await r.text()}`);
  return id;
}
