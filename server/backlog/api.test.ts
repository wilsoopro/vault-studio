/**
 * server/backlog/api.test.ts — the self-build loop over HTTP through the real
 * createApp with a FAKE build engine (no model, no CLI): backlog CRUD, an
 * evolve suggestion accepted into the backlog, the built-in "Vault Studio
 * itself" project template, the kill switch (settings flag + API; pauses
 * automations, refuses new builds, persisted), and the `self-build` automation
 * job type (created disabled, needs a known project, "Run now" starts a build
 * for the top item with the project's engine and never accepts it).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../index.js";
import { studioPaths } from "../config.js";
import { ConfigSchema, type AutomationJob, type AutomationRun, type BacklogItem, type Build, type BuildProject, type ProjectTemplate } from "../../shared/types.js";
import { makeFixtureRepo, VERIFY_OK_TXT, type FixtureRepo } from "../builds/testing.js";
import type { BuildEngine } from "../builds/engines/types.js";

let fx: FixtureRepo;
let home: string;
let server: Server;
let base: string;
let token: string;

const fakeEngine = (id: string): BuildEngine => ({
  id,
  label: id,
  async preflight() {
    return { ok: true };
  },
  async run(ctx) {
    ctx.files.write("ok.txt", "ok\n");
    return { summary: "wrote ok.txt" };
  },
});

/** Fix round F1 (m4): an engine that runs until it is cancelled. */
const hangEngine: BuildEngine = {
  id: "hang",
  label: "hang",
  async preflight() {
    return { ok: true };
  },
  async run(ctx) {
    ctx.phase("building");
    await new Promise<void>((resolve) => ctx.signal.addEventListener("abort", () => resolve()));
    return { summary: "never" };
  },
};

/** Fix round F1 (m1): an engine that writes a provider key saved AFTER boot into the tree. */
const LEAK_KEY = "provider-key-" + "f1".repeat(10);
const leakEngine: BuildEngine = {
  id: "leak",
  label: "leak",
  async preflight() {
    return { ok: true };
  },
  async run(ctx) {
    ctx.files.write("ok.txt", `ok ${LEAK_KEY}\n`);
    return { summary: "wrote ok.txt" };
  },
};

beforeEach(async () => {
  fx = makeFixtureRepo("vs-backlog-api-");
  home = path.join(fx.root, "home");
  fs.mkdirSync(home);
  const config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", defaultModel: "mock-small", workspaceRoots: [fx.root] });
  const ctx = createApp({
    config,
    paths: studioPaths(home),
    kiroAgentsDir: null,
    buildEngines: [fakeEngine("fake"), fakeEngine("kiro-cli"), hangEngine, leakEngine],
    cliBaseEnv: { PATH: fx.root },
    // Fix round F1 (M3): host-independent — behave as a host without bwrap.
    sandbox: () => ({ mode: "none" }),
  });
  token = ctx.token;
  server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  fx.cleanup();
});

async function api<T>(method: string, p: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(`${base}/api${p}`, {
    method,
    headers: { "x-vault-token": token, "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
}

async function addProject(engine = "fake") {
  const r = await api<{ project: BuildProject }>("POST", "/builds/projects", { id: "demo", name: "Demo", repoPath: fx.repo, baseBranch: "main", verify: VERIFY_OK_TXT, engine });
  expect(r.status).toBe(201);
  return r.body.project;
}

async function waitFor<T>(fn: () => Promise<T | undefined>, ms = 8000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v !== undefined) return v;
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 30));
  }
}

describe("backlog API", () => {
  it("is token-gated", async () => {
    expect((await fetch(`${base}/api/backlog`)).status).toBe(401);
    expect((await fetch(`${base}/api/kill-switch`)).status).toBe(401);
  });

  it("CRUD: create (known project only), list in pick order, update, delete", async () => {
    await addProject();
    expect((await api("POST", "/backlog", { projectId: "ghost", title: "x" })).status).toBe(400);
    expect((await api("POST", "/backlog", { projectId: "demo", title: "" })).status).toBe(400);
    const low = (await api<{ item: BacklogItem }>("POST", "/backlog", { projectId: "demo", title: "Low", priority: 5 })).body.item;
    const hi = await api<{ item: BacklogItem }>("POST", "/backlog", { projectId: "demo", title: "High", priority: 95, description: "d" });
    expect(hi.status).toBe(201);
    expect(hi.body.item).toMatchObject({ source: "manual", status: "queued" });
    const list = (await api<{ items: BacklogItem[] }>("GET", "/backlog?projectId=demo")).body.items;
    expect(list.map((i) => i.title)).toEqual(["High", "Low"]);

    const upd = await api<{ item: BacklogItem }>("PUT", `/backlog/${low.id}`, { priority: 99, title: "Low now high" });
    expect(upd.body.item).toMatchObject({ priority: 99, title: "Low now high" });
    // "started" is set only by a self-build run, never by hand.
    expect((await api("PUT", `/backlog/${low.id}`, { status: "started" })).status).toBe(400);
    expect((await api("PUT", `/backlog/${low.id}`, { status: "dropped" })).status).toBe(200);
    expect((await api("PUT", "/backlog/nope", { title: "x" })).status).toBe(404);
    expect((await api("DELETE", `/backlog/${low.id}`)).status).toBe(200);
    expect((await api("DELETE", `/backlog/${low.id}`)).status).toBe(404);
  });

  it("accepts a staged evolve suggestion into the backlog (removed from staging)", async () => {
    await addProject();
    const staging = studioPaths(home).evolveStagingDir;
    fs.mkdirSync(staging, { recursive: true });
    fs.writeFileSync(
      path.join(staging, "prop-1.json"),
      JSON.stringify({ id: "prop-1", kind: "skill", clusterKey: "k", title: "Add retry to fetch helper", body: "When fetch fails, retry twice.", createdAt: 1 }),
    );
    const r = await api<{ item: BacklogItem }>("POST", "/backlog/from-evolve/prop-1", { projectId: "demo", priority: 70 });
    expect(r.status).toBe(201);
    expect(r.body.item).toMatchObject({ source: "evolve", evolveProposalId: "prop-1", title: "Add retry to fetch helper", priority: 70 });
    expect(r.body.item.description).toContain("retry twice");
    expect(fs.existsSync(path.join(staging, "prop-1.json"))).toBe(false);
    expect((await api("POST", "/backlog/from-evolve/prop-1", { projectId: "demo" })).status).toBe(404);
  });

  it("the 'Vault Studio itself' template registers a project at the user's path and seeds its backlog", async () => {
    const t = (await api<{ templates: ProjectTemplate[] }>("GET", "/backlog/templates")).body.templates;
    const vs = t.find((x) => x.id === "vault-studio")!;
    expect(vs.name).toMatch(/Vault Studio itself/);
    expect(vs.defaults.verify).toEqual(["npm", "test"]);
    expect(vs.defaults.engine).toBe("kiro-cli");
    expect((await api("POST", "/backlog/templates/vault-studio/register", {})).status).toBe(400);
    expect((await api("POST", "/backlog/templates/nope/register", { repoPath: fx.repo })).status).toBe(404);

    const r = await api<{ project: BuildProject; items: BacklogItem[] }>("POST", "/backlog/templates/vault-studio/register", { repoPath: fx.repo, baseBranch: "main" });
    expect(r.status).toBe(201);
    expect(r.body.project).toMatchObject({ id: "vault-studio", repoPath: fx.repo, baseBranch: "main", engine: "kiro-cli", verify: ["npm", "test"] });
    expect(r.body.items.length).toBeGreaterThan(0);
    expect(r.body.items.every((i) => i.source === "template" && i.projectId === "vault-studio")).toBe(true);
    // Registering again does not duplicate the seed items.
    const again = await api<{ items: BacklogItem[] }>("POST", "/backlog/templates/vault-studio/register", { repoPath: fx.repo, baseBranch: "main" });
    expect(again.body.items).toEqual([]);
    expect((await api<{ items: BacklogItem[] }>("GET", "/backlog?projectId=vault-studio")).body.items).toHaveLength(r.body.items.length);
  });
});

describe("kill switch + self-build job", () => {
  it("new self-build jobs are created DISABLED and need a known project", async () => {
    await addProject();
    const every = { kind: "every", minutes: 60 };
    expect((await api("POST", "/automations/jobs", { name: "sb", kind: "self-build", schedule: every })).status).toBe(400);
    expect((await api("POST", "/automations/jobs", { name: "sb", kind: "self-build", projectId: "ghost", schedule: every })).status).toBe(400);
    const r = await api<{ job: AutomationJob }>("POST", "/automations/jobs", { name: "sb", kind: "self-build", projectId: "demo", schedule: every, enabled: true });
    expect(r.status).toBe(200);
    expect(r.body.job).toMatchObject({ kind: "self-build", projectId: "demo", enabled: false });
  });

  it("Run now starts a build for the top item with the project's engine; the build is never accepted", async () => {
    await addProject("kiro-cli");
    await api("POST", "/backlog", { projectId: "demo", title: "Second", priority: 10 });
    const top = (await api<{ item: BacklogItem }>("POST", "/backlog", { projectId: "demo", title: "First", priority: 90 })).body.item;
    const job = (await api<{ job: AutomationJob }>("POST", "/automations/jobs", { name: "sb", kind: "self-build", projectId: "demo", schedule: { kind: "every", minutes: 60 } })).body.job;

    const run = await api<{ run: AutomationRun }>("POST", `/automations/jobs/${job.id}/run`);
    expect(run.status).toBe(200);
    const finished = await waitFor(async () => {
      const runs = (await api<{ runs: AutomationRun[] }>("GET", `/automations/jobs/${job.id}/runs`)).body.runs;
      return runs.find((r) => r.status !== "running");
    });
    expect(finished.status).toBe("ok");
    expect(finished.buildId).toBeTruthy();
    const build = await waitFor(async () => {
      const b = (await api<{ build: Build }>("GET", `/builds/${finished.buildId}`)).body.build;
      return b && ["ready", "failed"].includes(b.status) ? b : undefined;
    });
    expect(build).toMatchObject({ status: "ready", engine: "kiro-cli", title: "First" });
    // Finding 3 (2026-10-24): the runs list carries the build's LIVE status beside the run's "ok".
    const runsNow = (await api<{ runs: (AutomationRun & { build?: { id: string; status: string } })[] }>("GET", `/automations/jobs/${job.id}/runs`)).body.runs;
    expect(runsNow.find((r) => r.buildId === build.id)?.build).toEqual({ id: build.id, status: "ready" });
    const item = (await api<{ items: BacklogItem[] }>("GET", "/backlog?projectId=demo")).body.items.find((i) => i.id === top.id)!;
    expect(item).toMatchObject({ status: "started", buildId: build.id });
    // Still ready a moment later: nothing auto-accepts.
    await new Promise((r) => setTimeout(r, 200));
    expect((await api<{ build: Build }>("GET", `/builds/${build.id}`)).body.build.status).toBe("ready");
  });

  it("the kill switch is a persisted settings flag; while on, automations and new builds are refused", async () => {
    await addProject();
    expect((await api<{ engaged: boolean }>("GET", "/kill-switch")).body.engaged).toBe(false);
    expect((await api("POST", "/kill-switch", { engaged: "yes" })).status).toBe(400);
    const on = await api<{ engaged: boolean }>("POST", "/kill-switch", { engaged: true });
    expect(on.body.engaged).toBe(true);
    expect(JSON.parse(fs.readFileSync(studioPaths(home).configJson, "utf8")).killSwitch).toBe(true);
    expect(((await api<{ killSwitch: boolean }>("GET", "/config")).body).killSwitch).toBe(true);

    const prompt = (await api<{ job: AutomationJob }>("POST", "/automations/jobs", { name: "p", prompt: "hi", schedule: { kind: "every", minutes: 60 } })).body.job;
    const refused = await api<{ error: string }>("POST", `/automations/jobs/${prompt.id}/run`);
    expect(refused.status).toBe(423);
    expect(refused.body.error).toMatch(/kill switch/i);
    const queued = await api<{ error: string }>("POST", "/builds", { projectId: "demo", title: "t", engine: "fake" });
    expect(queued.status).toBe(423);

    // A provider-settings save that omits the flag must not silently clear it.
    expect((await api("POST", "/config", { providers: { mock: { type: "mock" } }, defaultProvider: "mock" })).status).toBe(200);
    expect((await api<{ engaged: boolean }>("GET", "/kill-switch")).body.engaged).toBe(true);

    await api("POST", "/kill-switch", { engaged: false });
    expect((await api("POST", `/automations/jobs/${prompt.id}/run`)).status).toBe(200);
    expect((await api("POST", "/builds", { projectId: "demo", title: "t", engine: "fake" })).status).toBe(201);
  });
});

/* Fix round F1 (m4, M3): the kill switch stops a running build; an
 * unsandboxed host needs an explicit acknowledgement to enable self-build. */
describe("fix round F1: kill switch cancels running work; unsandboxed self-build needs an acknowledgement", () => {
  it("m4: engaging the kill switch cancels the build that is already running, with a plain reason", async () => {
    await addProject("hang");
    const b = (await api<{ build: Build }>("POST", "/builds", { projectId: "demo", title: "long", engine: "hang" })).body.build;
    expect((await api("POST", `/builds/${b.id}/run`)).status).toBe(202);
    await waitFor(async () => ((await api<{ build: Build }>("GET", `/builds/${b.id}`)).body.build.status === "building" ? true : undefined));
    expect((await api("POST", "/kill-switch", { engaged: true })).status).toBe(200);
    const done = await waitFor(async () => {
      const cur = (await api<{ build: Build }>("GET", `/builds/${b.id}`)).body.build;
      return cur.status === "cancelled" || cur.status === "failed" ? cur : undefined;
    });
    expect(done.status).toBe("cancelled");
    expect(done.error).toMatch(/kill switch/i);
  });

  it("m1: a provider key saved after boot is redacted from the build diff and record (live secret list)", async () => {
    await addProject("leak");
    // Saved through Settings AFTER createApp: the boot-time snapshot would miss it.
    expect((await api("POST", "/config", { providers: { mock: { type: "mock" }, other: { type: "anthropic", apiKey: LEAK_KEY } }, defaultProvider: "mock" })).status).toBe(200);
    const b = (await api<{ build: Build }>("POST", "/builds", { projectId: "demo", title: "leak", engine: "leak" })).body.build;
    await api("POST", `/builds/${b.id}/run`);
    const done = await waitFor(async () => {
      const cur = (await api<{ build: Build }>("GET", `/builds/${b.id}`)).body.build;
      return ["ready", "failed"].includes(cur.status) ? cur : undefined;
    });
    expect(done.status, done.error).toBe("ready");
    const diff = await api<{ diff: string }>("GET", `/builds/${b.id}/diff`);
    expect(diff.body.diff).toContain("ok.txt");
    expect(diff.body.diff).not.toContain(LEAK_KEY);
    expect(JSON.stringify((await api("GET", `/builds/${b.id}`)).body)).not.toContain(LEAK_KEY);
  });

  it("M3: GET /builds/sandbox reports the mode in force", async () => {
    const r = await api<{ mode: string }>("GET", "/builds/sandbox");
    expect(r.status).toBe(200);
    expect(r.body.mode).toBe("none");
  });

  it("M3: without an OS sandbox, enabling a self-build job needs acknowledgeUnsandboxed: true", async () => {
    await addProject();
    const job = (await api<{ job: AutomationJob }>("POST", "/automations/jobs", { name: "sb", kind: "self-build", projectId: "demo", schedule: { kind: "every", minutes: 60 } })).body.job;
    const body = { name: job.name, prompt: "", schedule: job.schedule, approvalMode: job.approvalMode, enabled: true };
    const refused = await api<{ error: string }>("PUT", `/automations/jobs/${job.id}`, body);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/sandbox/i);
    expect((await api<{ jobs: AutomationJob[] }>("GET", "/automations/jobs")).body.jobs[0]!.enabled).toBe(false);
    const ok = await api<{ job: AutomationJob }>("PUT", `/automations/jobs/${job.id}`, { ...body, acknowledgeUnsandboxed: true });
    expect(ok.status).toBe(200);
    expect(ok.body.job.enabled).toBe(true);
    expect(ok.body.job.unsandboxedAcknowledgedAt).toEqual(expect.any(Number));
    // A prompt job is unaffected.
    const p = (await api<{ job: AutomationJob }>("POST", "/automations/jobs", { name: "p", prompt: "hi", schedule: { kind: "every", minutes: 60 } })).body.job;
    expect((await api("PUT", `/automations/jobs/${p.id}`, { name: "p", prompt: "hi", schedule: p.schedule, approvalMode: p.approvalMode, enabled: true })).status).toBe(200);
  });
});
