/**
 * server/builds/api.test.ts — the builds HTTP surface over the built app:
 * every route sits behind the same token auth as the rest of /api, projects
 * are validated (relative path, denylisted verify argv), the pending-review
 * cap returns 409, a failing preflight returns 503 without consuming the
 * build, and accept on a dirty base returns 409 with the build still ready.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../index.js";
import { studioPaths } from "../config.js";
import { ConfigSchema, type Build } from "../../shared/types.js";
import type { BuildEngine } from "./engines/types.js";
import { makeFixtureRepo, VERIFY_OK_TXT, type FixtureRepo } from "./testing.js";

let fx: FixtureRepo;
let server: Server;
let base: string;
let token: string;
let preflightOk = true;

const engine: BuildEngine = {
  id: "fake",
  label: "Fake",
  async preflight() {
    return preflightOk ? { ok: true } : { ok: false, reason: "credentials expired", remedy: "refresh credentials" };
  },
  async run(ctx) {
    ctx.phase("building");
    ctx.files.write("ok.txt", "ok\n");
    return { summary: "ok" };
  },
};

beforeEach(async () => {
  preflightOk = true;
  fx = makeFixtureRepo("vs-builds-api-");
  const home = path.join(fx.root, "home");
  fs.mkdirSync(home);
  const config = ConfigSchema.parse({
    providers: { mock: { type: "mock" } },
    defaultProvider: "mock",
    workspaceRoots: [fx.root],
  });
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

const H = () => ({ "x-vault-token": token, "content-type": "application/json" });

async function call(method: string, p: string, body?: unknown, headers: Record<string, string> = H()) {
  const res = await fetch(`${base}/api${p}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

async function waitFor(id: string, pred: (b: Build) => boolean): Promise<Build> {
  for (let i = 0; i < 200; i++) {
    const { body } = await call("GET", `/builds/${id}`);
    const b = body.build as Build;
    if (pred(b)) return b;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("timed out waiting for build");
}

const project = () => ({ id: "demo", name: "Demo", repoPath: fx.repo, baseBranch: "main", verify: VERIFY_OK_TXT });

describe("builds api", () => {
  it("every builds route requires the token", async () => {
    const noAuth = { "content-type": "application/json" };
    for (const [m, p] of [
      ["GET", "/builds"],
      ["POST", "/builds"],
      ["GET", "/builds/projects"],
      ["POST", "/builds/projects"],
      ["GET", "/builds/engines"],
      ["GET", "/builds/x"],
      ["POST", "/builds/x/run"],
      ["POST", "/builds/x/accept"],
      ["POST", "/builds/x/reject"],
      ["POST", "/builds/x/cancel"],
      ["GET", "/builds/x/diff"],
      ["DELETE", "/builds/projects/demo"],
      ["POST", "/builds/expire-stale"],
    ] as const) {
      expect((await call(m, p, m === "GET" || m === "DELETE" ? undefined : {}, noAuth)).status, `${m} ${p}`).toBe(401);
    }
  });

  it("validates projects", async () => {
    expect((await call("POST", "/builds/projects", { ...project(), repoPath: "rel/path" })).status).toBe(400);
    const denied = await call("POST", "/builds/projects", { ...project(), verify: ["git", "push"] });
    expect(denied.status).toBe(400);
    expect(String(denied.body.error)).toMatch(/denylist/);
    expect((await call("POST", "/builds/projects", { ...project(), verify: "npm test" })).status).toBe(400);
    expect((await call("POST", "/builds/projects", project())).status).toBe(201);
    const list = await call("GET", "/builds/projects");
    expect((list.body.projects as unknown[]).length).toBe(1);
  });

  it("lists engines with their preflight", async () => {
    const { body } = await call("GET", "/builds/engines");
    expect(body.engines).toEqual([{ id: "fake", label: "Fake", preflight: { ok: true } }]);
  });

  it("runs a build to ready, shows a diff, refuses accept on a dirty base (409) then accepts once clean", async () => {
    await call("POST", "/builds/projects", project());
    const created = await call("POST", "/builds", { projectId: "demo", title: "add ok", engine: "fake" });
    expect(created.status).toBe(201);
    const id = (created.body.build as Build).id;
    expect((await call("POST", `/builds/${id}/run`, {})).status).toBe(202);
    const ready = await waitFor(id, (b) => b.status === "ready" || b.status === "failed");
    expect(ready.status).toBe("ready");

    const detail = await call("GET", `/builds/${id}`);
    expect((detail.body.timeline as unknown[]).length).toBeGreaterThan(3);
    const diff = await call("GET", `/builds/${id}/diff`);
    expect(String(diff.body.diff)).toContain("+ok");

    fs.writeFileSync(path.join(fx.repo, "README.md"), "dirty\n");
    const refused = await call("POST", `/builds/${id}/accept`, {});
    expect(refused.status).toBe(409);
    expect(String(refused.body.error)).toMatch(/uncommitted/);
    expect((await call("GET", `/builds/${id}`)).body.build).toMatchObject({ status: "ready" });

    fs.writeFileSync(path.join(fx.repo, "README.md"), "# fixture\n");
    const ok = await call("POST", `/builds/${id}/accept`, {});
    expect(ok.status).toBe(200);
    expect(ok.body.build).toMatchObject({ status: "accepted", merged: true });
  });

  it("returns 503 on a failing preflight and leaves the build queued", async () => {
    await call("POST", "/builds/projects", project());
    const id = ((await call("POST", "/builds", { projectId: "demo", title: "t", engine: "fake" })).body.build as Build).id;
    preflightOk = false;
    const r = await call("POST", `/builds/${id}/run`, {});
    expect(r.status).toBe(503);
    expect(r.body).toMatchObject({ error: expect.stringMatching(/credentials expired/), remedy: "refresh credentials" });
    expect((await call("GET", `/builds/${id}`)).body.build).toMatchObject({ status: "queued" });
  });

  it("returns 409 past the pending-review cap and 404 for an unknown build", async () => {
    await call("POST", "/builds/projects", project());
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await call("POST", "/builds", { projectId: "demo", title: `t${i}`, engine: "fake" })).status);
    // Default cap is 3 pending reviews.
    expect(statuses).toEqual([201, 201, 201, 409]);
    expect((await call("GET", "/builds/20260101-000000-abcdef")).status).toBe(404);
    expect((await call("POST", "/builds", { projectId: "demo", title: "", engine: "fake" })).status).toBe(400);
  });
});

describe("default build engines", () => {
  it("registers the Strands engine by default; on the mock provider its preflight refuses and a run is 503", async () => {
    const fx2 = makeFixtureRepo("vs-builds-default-");
    const home = path.join(fx2.root, "home");
    fs.mkdirSync(home);
    const config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", workspaceRoots: [fx2.root] });
    const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null });
    const srv = ctx.app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => srv.once("listening", () => r()));
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/api`;
    const hdr = { "x-vault-token": ctx.token, "content-type": "application/json" };
    try {
      const engines = (await (await fetch(`${url}/builds/engines`, { headers: hdr })).json()) as { engines: { id: string; preflight: { ok: boolean; reason?: string } }[] };
      // Strands first (the default), then one agent-CLI engine per CLI (item 4), each OFF by default.
      expect(engines.engines.map((e) => e.id)).toEqual(["strands", "claude-code", "gemini-cli", "antigravity-cli", "codex-cli", "kiro-cli"]);
      expect(engines.engines[0]!.preflight).toMatchObject({ ok: false, reason: expect.stringMatching(/mock/) });
      for (const e of engines.engines.slice(1)) expect(e.preflight).toMatchObject({ ok: false, reason: expect.stringMatching(/off/) });

      await fetch(`${url}/builds/projects`, { method: "POST", headers: hdr, body: JSON.stringify({ id: "demo", name: "Demo", repoPath: fx2.repo, baseBranch: "main", verify: VERIFY_OK_TXT }) });
      const created = (await (await fetch(`${url}/builds`, { method: "POST", headers: hdr, body: JSON.stringify({ projectId: "demo", title: "t" }) })).json()) as { build: Build };
      expect(created.build.engine).toBe("strands");
      const run = await fetch(`${url}/builds/${created.build.id}/run`, { method: "POST", headers: hdr, body: "{}" });
      expect(run.status).toBe(503);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
      fx2.cleanup();
    }
  });
});
