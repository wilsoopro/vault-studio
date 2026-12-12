/**
 * server/artifacts/artifacts.test.ts — the Artifacts view (S4): GET
 * /api/artifacts merges chat tool writes (the runs ledger), build branches
 * (real git in the fixture repo) and CLI saves (the artifacts log) newest
 * first, marks gone files missing, never sends an absolute path, filters by
 * kind and since, and /api/artifacts/raw serves only a listed worktree file.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ArtifactItem } from "../../shared/types.js";
import { BuildStore } from "../builds/store.js";
import { gitSync } from "../builds/testing.js";
import { rootId } from "../files/api.js";
import { startHarness, type Harness } from "../wave4-testing.js";
import { ArtifactLog } from "./api.js";

let h: Harness;
let R: string;
let baseSha: string;
let headSha: string;
let outsideWt: string;
/** Fix2 (review W1 MAJOR 1): the fixture user home whose dot folders the deny list refuses. */
let userHomeFx: string;
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const WT_ID = "20260101-000003-cccccc";

function writeBuild(id: string, over: Record<string, unknown>): void {
  const dir = path.join(h.home, "builds", id);
  fs.mkdirSync(dir, { recursive: true });
  const at = over["finishedAt"] as string;
  fs.writeFileSync(
    path.join(dir, "build.json"),
    JSON.stringify({ id, projectId: "fx", title: `build ${id.slice(-6)}`, description: "", engine: "e2e", createdAt: at, updatedAt: at, branch: `vs-build/${id}`, baseBranch: "main", baseSha, headSha, ...over }),
  );
}

async function list(q = ""): Promise<{ status: number; body: { artifacts: ArtifactItem[]; truncated: boolean; error?: string } }> {
  return h.api("GET", `/artifacts${q}`);
}

beforeEach(async () => {
  userHomeFx = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-artifacts-uh-")));
  h = await startHarness("vs-artifacts-", { app: { userHome: userHomeFx } });
  R = rootId(h.fx.root);
  // chat: one image that exists, one file that was deleted since.
  fs.mkdirSync(path.join(h.fx.root, "out"));
  fs.writeFileSync(path.join(h.fx.root, "out", "chat.png"), PNG);
  fs.writeFileSync(
    path.join(h.home, "runs.jsonl"),
    JSON.stringify({ id: "run-1", session: "s1", agent: "a", provider: "mock", model: "m", prompt: "p", status: "ok", startedAt: 1000, finishedAt: 1000, artifacts: [path.join(h.fx.root, "out", "chat.png"), path.join(h.fx.root, "out", "gone.txt")] }) + "\n",
  );
  // cli: one saved run, through the real log.
  fs.mkdirSync(path.join(h.fx.root, "vault", "CLI"), { recursive: true });
  fs.writeFileSync(path.join(h.fx.root, "vault", "CLI", "saved.md"), "# run\n");
  new ArtifactLog(path.join(h.home, "artifacts.jsonl"), []).append({ runId: "cli-1", path: path.join(h.fx.root, "vault", "CLI", "saved.md"), title: "git", at: 5000 });
  // build: one real commit in the fixture repo (README changed, art.md added).
  baseSha = gitSync(h.fx.repo, ["rev-parse", "HEAD"]).trim();
  fs.writeFileSync(path.join(h.fx.repo, "art.md"), "# made by a build\n");
  fs.appendFileSync(path.join(h.fx.repo, "README.md"), "more\n");
  gitSync(h.fx.repo, ["add", "-A"]);
  gitSync(h.fx.repo, ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "build"]);
  headSha = gitSync(h.fx.repo, ["rev-parse", "HEAD"]).trim();
  new BuildStore({ dir: path.join(h.home, "builds") }).saveProject({ id: "fx", name: "fx", repoPath: h.fx.repo, baseBranch: "main", verify: ["node", "-e", "0"], verifyTimeoutSec: 600, allowedPaths: ["."], envPassthrough: [] });
  writeBuild("20260101-000001-aaaaaa", { status: "accepted", merged: true, finishedAt: "1970-01-01T00:00:02.000Z" });
  writeBuild("20260101-000002-bbbbbb", { status: "rejected", finishedAt: "1970-01-01T00:00:03.000Z" });
  // A worktree OUTSIDE the workspace root (the usual case: the data home is not in a root).
  outsideWt = fs.realpathSync(fs.mkdtempSync(path.join(path.dirname(h.fx.root), "vs-artifacts-wt-")));
  const wt = path.join(outsideWt, "worktree");
  fs.mkdirSync(wt, { recursive: true });
  fs.writeFileSync(path.join(wt, "art.md"), "# in the worktree\n");
  writeBuild(WT_ID, { status: "ready", worktreePath: wt, finishedAt: "1970-01-01T00:00:04.000Z" });
});

afterEach(async () => {
  await h.close();
  fs.rmSync(outsideWt, { recursive: true, force: true });
  fs.rmSync(userHomeFx, { recursive: true, force: true });
});

describe("artifacts: the merged list", () => {
  it("merges chat, build and cli newest first, with root ids and relative paths only", async () => {
    const r = await list();
    expect(r.status).toBe(200);
    const a = r.body.artifacts;
    expect(new Set(a.map((x) => x.kind))).toEqual(new Set(["chat", "build", "cli"]));
    // Newest record first: cli (5000) > the worktree build (4000) > rejected (3000) > merged (2000) > chat (1000).
    expect(a.map((x) => x.at)).toEqual([...a.map((x) => x.at)].sort((p, q) => q - p));
    expect(a[0]).toMatchObject({ kind: "cli", runId: "cli-1", title: "git", root: R, path: "vault/CLI/saved.md", mime: "text/markdown; charset=utf-8", previewable: true, missing: false });
    expect(a.at(-1)!.kind).toBe("chat");
    // Review n1 carried over: no absolute path of the machine reaches the browser.
    expect(JSON.stringify(r.body)).not.toContain(h.fx.root);

    const png = a.find((x) => x.kind === "chat" && x.path === "out/chat.png")!;
    expect(png).toMatchObject({ sessionId: "s1", runId: "run-1", root: R, mime: "image/png", previewable: true, missing: false, size: PNG.length });
    expect(png.raw).toBe(`/api/files/raw?root=${R}&path=${encodeURIComponent("out/chat.png")}`);
    const img = await fetch(`${h.base}${png.raw}`, { headers: { "x-vault-token": h.token } });
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/png");

    const merged = a.filter((x) => x.buildId === "20260101-000001-aaaaaa");
    expect(merged.map((x) => x.path).sort()).toEqual(["repo/README.md", "repo/art.md"]);
    expect(merged.every((x) => x.root === R && !x.missing && x.title === "build aaaaaa")).toBe(true);
  });

  it("marks a deleted file and a rejected build's branch-only files missing, with no raw link", async () => {
    const a = (await list()).body.artifacts;
    const gone = a.find((x) => x.path === "out/gone.txt")!;
    expect(gone).toMatchObject({ kind: "chat", missing: true, previewable: false, size: 0, mtime: 1000 });
    expect(gone.raw).toBeUndefined();
    const rejected = a.filter((x) => x.buildId === "20260101-000002-bbbbbb");
    expect(rejected.map((x) => x.path).sort()).toEqual(["README.md", "art.md"]);
    expect(rejected.every((x) => x.missing && !x.previewable && x.raw === undefined && x.root === null && x.rootName === "branch vs-build/20260101-000002-bbbbbb")).toBe(true);
    // Deleting the merged copy flips it to missing on the next read.
    fs.rmSync(path.join(h.fx.repo, "art.md"));
    const again = (await list()).body.artifacts.find((x) => x.buildId === "20260101-000001-aaaaaa" && x.path === "repo/art.md")!;
    expect(again.missing).toBe(true);
  });

  it("serves a worktree build file through /artifacts/raw, and only an id the list produced", async () => {
    const wt = (await list("?kind=build")).body.artifacts.find((x) => x.buildId === WT_ID && x.path.endsWith("art.md"))!;
    expect(wt.missing).toBe(false);
    // A worktree outside every workspace root has its own route (the Files view cannot open it).
    expect(wt).toMatchObject({ root: null, rootName: "build worktree", path: "art.md" });
    expect(wt.raw).toBe(`/api/artifacts/raw?id=${wt.id}`);
    const res = await fetch(`${h.base}${wt.raw}`, { headers: { "x-vault-token": h.token } });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await res.text()).toBe("# in the worktree\n");
    // A link in the worktree that leads out of it is refused.
    fs.writeFileSync(path.join(outsideWt, "secret.txt"), "not yours\n");
    fs.symlinkSync(path.join(outsideWt, "secret.txt"), path.join(outsideWt, "worktree", "README.md"));
    const link = (await list("?kind=build")).body.artifacts.find((x) => x.buildId === WT_ID && x.path === "README.md")!;
    expect(link.raw).toBeDefined();
    const out = await fetch(`${h.base}${link.raw}`, { headers: { "x-vault-token": h.token } });
    expect(out.status).toBe(403);
    expect(await out.text()).not.toContain("not yours");
    expect((await h.api("GET", "/artifacts/raw?id=0123456789abcdef")).status).toBe(404);
    expect((await h.api("GET", "/artifacts/raw?id=../../etc")).status).toBe(400);
    const chat = (await list("?kind=chat")).body.artifacts[0]!;
    // A chat artifact streams through /files/raw, never here.
    expect((await h.api("GET", `/artifacts/raw?id=${chat.id}`)).status).toBe(404);
  });

  it("serves a worktree inside a dot-folder data home (~/.vault-studio/builds), still refusing a link to ~/.aws", async () => {
    // Fix2 (review W1 MAJOR 1): the default data home is a hidden folder under the user home.
    const id = "20260101-000004-dddddd";
    const wt = path.join(userHomeFx, ".vault-studio", "builds", id, "worktree");
    fs.mkdirSync(wt, { recursive: true });
    fs.writeFileSync(path.join(wt, "art.md"), "# dot home worktree\n");
    fs.mkdirSync(path.join(userHomeFx, ".aws"));
    fs.writeFileSync(path.join(userHomeFx, ".aws", "credentials"), "aws_secret_access_key = not-yours\n");
    fs.symlinkSync(path.join(userHomeFx, ".aws", "credentials"), path.join(wt, "README.md"));
    writeBuild(id, { status: "ready", worktreePath: wt, finishedAt: "1970-01-01T00:00:06.000Z" });
    const rows = (await list("?kind=build")).body.artifacts.filter((x) => x.buildId === id);
    const art = rows.find((x) => x.path === "art.md")!;
    expect(art).toMatchObject({ rootName: "build worktree", missing: false, previewable: true });
    const res = await fetch(`${h.base}${art.raw}`, { headers: { "x-vault-token": h.token } });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("# dot home worktree\n");
    // The credential folder is still refused: the link into ~/.aws is listed missing, never served.
    const link = rows.find((x) => x.path === "README.md")!;
    expect(link.missing).toBe(true);
    expect(link.raw).toBeUndefined();
  });

  it("filters by kind and since, and refuses a bad query with a JSON error", async () => {
    const cli = await list("?kind=cli");
    expect(cli.body.artifacts.map((x) => x.kind)).toEqual(["cli"]);
    const two = await list("?kind=chat,cli");
    expect(new Set(two.body.artifacts.map((x) => x.kind))).toEqual(new Set(["chat", "cli"]));
    const recent = await list("?since=3500");
    expect(recent.body.artifacts.every((x) => x.at >= 3500)).toBe(true);
    expect(recent.body.artifacts.length).toBeGreaterThan(0);
    expect((await list("?since=1970-01-01T00:00:04.500Z")).body.artifacts.map((x) => x.kind)).toEqual(["cli"]);
    for (const bad of ["?kind=files", "?since=yesterday", "?kind=chat&kind=cli", "?limit=-1"]) {
      const r = await list(bad);
      expect(r.status, bad).toBe(400);
      expect(typeof r.body.error).toBe("string");
    }
  });
});

describe("artifacts: the CLI save log", () => {
  it("redacts paths and titles with the live secret list and skips a torn line", () => {
    const file = path.join(h.home, "log-test.jsonl");
    const log = new ArtifactLog(file, ["hunter2-secret-value"]);
    log.append({ runId: "r", path: "/x/hunter2-secret-value/a.md", title: "hunter2-secret-value", at: 1 });
    fs.appendFileSync(file, "{torn\n");
    const rows = log.list();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("hunter2-secret-value");
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600); // NTFS has no POSIX mode bits
  });
});
