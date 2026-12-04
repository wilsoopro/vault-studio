/**
 * server/builds/live.test.ts — phase 3 item 6: what the Command Centre and CI
 * Engine views need from the server.
 *
 *  - The build store reports every write (create / transition / update /
 *    timeline line) through `onChange`, and the app forwards a small
 *    `{ type: "build", id, status }` nudge on the BUILD_STREAM pseudo-session
 *    of the SAME multiplexed SSE stream chat uses (no second connection).
 *  - POST /builds/:id/rerun queues a fresh copy of a finished build and starts
 *    it; a queued or running build cannot be re-run (409).
 *  - GET /builds/engines?preflight=false lists engines WITHOUT running any
 *    preflight (the Strands preflight is a real model round trip, so the New
 *    build form must not trigger it just to fill a dropdown).
 *  - createApp's `extraBuildEngines` appends engines to the defaults (the e2e
 *    server uses it to add an offline fake engine next to the real ones).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../index.js";
import { studioPaths } from "../config.js";
import { BUILD_STREAM, ConfigSchema, type Build } from "../../shared/types.js";
import type { BuildEngine } from "./engines/types.js";
import { BuildStore } from "./store.js";
import { makeFixtureRepo, VERIFY_OK_TXT, type FixtureRepo } from "./testing.js";

let fx: FixtureRepo;
let server: Server;
let base: string;
let token: string;
let preflightCalls = 0;
let failRun = false;

const engine: BuildEngine = {
  id: "fake",
  label: "Fake",
  async preflight() {
    preflightCalls++;
    return { ok: true };
  },
  async run(ctx) {
    ctx.phase("building");
    if (failRun) throw new Error("engine blew up");
    ctx.files.write("ok.txt", "ok\n");
    return { summary: "ok" };
  },
};

beforeEach(async () => {
  preflightCalls = 0;
  failRun = false;
  fx = makeFixtureRepo("vs-builds-live-");
  const home = path.join(fx.root, "home");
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

const H = () => ({ "x-vault-token": token, "content-type": "application/json" });
async function call(method: string, p: string, body?: unknown) {
  const res = await fetch(`${base}/api${p}`, { method, headers: H(), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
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
const project = () => ({ id: "demo", name: "Demo", repoPath: fx.repo, baseBranch: "main", verify: VERIFY_OK_TXT });

describe("build store onChange", () => {
  it("reports create, transition, update and timeline writes", () => {
    const seen: string[] = [];
    const store = new BuildStore({ dir: path.join(fx.root, "store"), onChange: (b, ev) => seen.push(`${b.status}:${ev ? ev.kind : "record"}`) });
    const b = store.create({ projectId: "p", title: "t", engine: "fake", baseBranch: "main" });
    store.transition(b.id, "planning");
    store.update(b.id, { summary: "s" });
    store.appendEvent(b.id, { kind: "note", message: "hello" });
    // create = record + its "queued" state line; transition = record + state line.
    expect(seen).toEqual(["queued:record", "queued:state", "planning:record", "planning:state", "planning:record", "planning:note"]);
  });

  it("a throwing listener never breaks a store write", () => {
    const store = new BuildStore({ dir: path.join(fx.root, "store2"), onChange: () => { throw new Error("boom"); }, log: () => {} });
    const b = store.create({ projectId: "p", title: "t", engine: "fake", baseBranch: "main" });
    expect(store.get(b.id)?.status).toBe("queued");
  });
});

describe("build events on the shared stream", () => {
  it("a queued build sends a build nudge on BUILD_STREAM", async () => {
    await call("POST", "/builds/projects", project());
    const stream = "test-stream";
    const res = await fetch(`${base}/api/chat/stream?stream=${stream}`, { headers: { "x-vault-token": token } });
    await call("POST", "/chat/subscribe", { stream, session: BUILD_STREAM });
    const created = await call("POST", "/builds", { projectId: "demo", title: "live", engine: "fake" });
    const id = (created.body.build as Build).id;

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let found: Record<string, unknown> | undefined;
    const deadline = Date.now() + 5000;
    while (!found && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      for (const line of buf.split("\n")) {
        if (!line.startsWith("data: ")) continue;
        const env = JSON.parse(line.slice(6)) as { session: string; event: Record<string, unknown> };
        if (env.session === BUILD_STREAM && env.event.type === "build" && env.event.id === id) found = env.event;
      }
    }
    await reader.cancel();
    expect(found).toMatchObject({ type: "build", id, status: "queued" });
    // A nudge carries no build content (titles, output): the view re-reads the API.
    expect(Object.keys(found!).sort()).toEqual(["id", "status", "type"]);
  });
});

describe("rerun", () => {
  it("re-runs a failed build as a new build with the same task, and refuses a queued one", async () => {
    await call("POST", "/builds/projects", project());
    failRun = true;
    const first = (await call("POST", "/builds", { projectId: "demo", title: "flaky", description: "do it", engine: "fake" })).body.build as Build;
    expect((await call("POST", `/builds/${first.id}/rerun`)).status).toBe(409);
    await call("POST", `/builds/${first.id}/run`);
    await waitFor(first.id, (b) => b.status === "failed");

    failRun = false;
    const re = await call("POST", `/builds/${first.id}/rerun`);
    expect(re.status).toBe(201);
    const second = re.body.build as Build;
    expect(second.id).not.toBe(first.id);
    expect(second).toMatchObject({ projectId: "demo", title: "flaky", description: "do it", engine: "fake" });
    expect(re.body.started).toBe(true);
    expect((await waitFor(second.id, (b) => b.status === "ready" || b.status === "failed")).status).toBe("ready");
  });

  it("an unknown build is 404", async () => {
    expect((await call("POST", "/builds/20990101-000000-abcdef/rerun")).status).toBe(404);
  });
});

describe("engine list without preflight", () => {
  it("preflight=false lists ids and labels and runs no preflight", async () => {
    const { body } = await call("GET", "/builds/engines?preflight=false");
    expect(body.engines).toEqual([{ id: "fake", label: "Fake" }]);
    expect(preflightCalls).toBe(0);
  });
});

describe("extraBuildEngines", () => {
  it("appends engines to the defaults", async () => {
    const home = path.join(fx.root, "home-extra");
    fs.mkdirSync(home);
    const config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", workspaceRoots: [fx.root] });
    const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, extraBuildEngines: [engine], cliBaseEnv: { PATH: "" } });
    const ids = ctx.builds.runner.engineIds();
    expect(ids[ids.length - 1]).toBe("fake");
    expect(ids).toContain("strands");
  });
});
