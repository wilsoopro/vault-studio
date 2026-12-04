/**
 * server/specs/api.test.ts — the Spec Builder routes over HTTP through the
 * real createApp (mock chat provider, FAKE build engine): create (folder,
 * state file, `spec` session seeded through the /chat/send path), list,
 * detail read fresh from disk, approve (per doc, 409 on a missing file),
 * answer (state file + chat message), build (ready only, kill switch, cap,
 * engine fallback), archive and delete (files kept), and the phase rule.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../index.js";
import { studioPaths } from "../config.js";
import { ConfigSchema, SpecSchema, type Build, type BuildProject, type SessionMeta, type SessionTurn, type Spec, type SpecDetail } from "../../shared/types.js";
import { makeFixtureRepo, VERIFY_OK_TXT, type FixtureRepo } from "../builds/testing.js";
import type { BuildEngine } from "../builds/engines/types.js";
import { derivePhase, seedMessage, specNeeds } from "./api.js";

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

beforeEach(async () => {
  fx = makeFixtureRepo("vs-specs-api-");
  home = path.join(fx.root, "home");
  fs.mkdirSync(home);
  const config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", defaultModel: "mock-small", workspaceRoots: [fx.root] });
  const ctx = createApp({
    config,
    paths: studioPaths(home),
    kiroAgentsDir: null,
    buildEngines: [fakeEngine("fake")],
    cliBaseEnv: { PATH: fx.root },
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

async function waitFor<T>(fn: () => Promise<T | undefined>, ms = 8000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v !== undefined) return v;
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 30));
  }
}

async function addProject(id = "demo", engine: string | undefined = "fake"): Promise<BuildProject> {
  const r = await api<{ project: BuildProject }>("POST", "/builds/projects", {
    id,
    name: "Demo",
    repoPath: fx.repo,
    baseBranch: "main",
    verify: VERIFY_OK_TXT,
    ...(engine ? { engine } : {}),
  });
  expect(r.status).toBe(201);
  return r.body.project;
}

const textOf = (t: SessionTurn): string => (typeof t.message.content === "string" ? t.message.content : JSON.stringify(t.message.content));

/** Turns of a session once the run that answered `userText` has finished (an assistant turn after it). */
async function turnsAfter(sessionId: string, userText: string): Promise<SessionTurn[]> {
  return waitFor(async () => {
    const r = await api<{ meta: SessionMeta; turns: SessionTurn[] }>("GET", `/sessions/${sessionId}`);
    const turns = r.body.turns ?? [];
    const i = turns.findIndex((t) => t.message.role === "user" && textOf(t).includes(userText));
    return i >= 0 && turns.slice(i + 1).some((t) => t.message.role === "assistant") ? turns : undefined;
  });
}

async function createSpec(body: Record<string, unknown> = {}): Promise<{ spec: Spec; detail: SpecDetail }> {
  const r = await api<{ spec: Spec; detail: SpecDetail }>("POST", "/specs", { projectId: "demo", title: "Add login", idea: "Users sign in with SSO.", ...body });
  expect(r.status).toBe(201);
  // Let the seed run finish so a later chat send does not meet a busy session.
  await turnsAfter(r.body.spec.sessionId!, "Start a new spec");
  return r.body;
}

const write = (detail: SpecDetail, file: string, text: string) => fs.writeFileSync(path.join(detail.dir, file), text);

describe("phase rule (unit)", () => {
  const spec = (over: Partial<Spec> = {}): Spec => SpecSchema.parse({ id: "s", projectId: "p", name: "n", title: "t", createdAt: 1, updatedAt: 1, ...over });
  it("walks requirements -> design -> tasks -> ready for a feature spec", () => {
    expect(derivePhase(spec(), undefined)).toBe("requirements");
    expect(derivePhase(spec({ approved: { requirements: true, design: false, tasks: false } }), undefined)).toBe("design");
    expect(derivePhase(spec({ approved: { requirements: true, design: true, tasks: false } }), undefined)).toBe("tasks");
    expect(derivePhase(spec({ approved: { requirements: true, design: true, tasks: true } }), undefined)).toBe("ready");
  });
  it("takes the FIRST unapproved doc, never implying an earlier approval", () => {
    expect(derivePhase(spec({ approved: { requirements: false, design: true, tasks: true } }), undefined)).toBe("requirements");
  });
  it("skips design for a quick spec", () => {
    expect(specNeeds("quick")).toEqual(["requirements", "tasks"]);
    expect(derivePhase(spec({ type: "quick", approved: { requirements: true, design: false, tasks: false } }), undefined)).toBe("tasks");
    expect(derivePhase(spec({ type: "quick", approved: { requirements: true, design: false, tasks: true } }), undefined)).toBe("ready");
  });
  it("is building while the build is live or reviewable, done once accepted, and archived sticks", () => {
    const approved = { requirements: true, design: true, tasks: true };
    for (const st of ["queued", "planning", "building", "verifying", "reviewing", "ready"] as const) {
      expect(derivePhase(spec({ buildId: "b", approved }), st)).toBe("building");
    }
    expect(derivePhase(spec({ buildId: "b", approved }), "accepted")).toBe("done");
    expect(derivePhase(spec({ phase: "archived", buildId: "b" }), "accepted")).toBe("archived");
  });
  it("hands the spec back (ready) after a rejected, failed, cancelled or vanished build so it can be rebuilt", () => {
    const approved = { requirements: true, design: true, tasks: true };
    for (const st of ["rejected", "failed", "cancelled", undefined] as const) {
      expect(derivePhase(spec({ buildId: "b", approved }), st)).toBe("ready");
    }
    // ...unless a doc was un-approved meanwhile: then it is that doc again.
    expect(derivePhase(spec({ buildId: "b", approved: { ...approved, tasks: false } }), "rejected")).toBe("tasks");
  });
  it("names the dir, working dir, type, idea and every file in the seed", () => {
    const s = seedMessage({ title: "T", type: "bug", idea: "the idea", dir: "/r/.kiro/specs/t", repoPath: "/r" });
    for (const part of ["SPEC_DIR: /r/.kiro/specs/t", "WORKING_DIR: /r", "Spec type: bug", "the idea", "/r/.kiro/specs/t/requirements.md", "/r/.kiro/specs/t/design.md", "/r/.kiro/specs/t/tasks.md", "/r/.kiro/specs/t/.spec-state.json"]) {
      expect(s).toContain(part);
    }
  });
});

describe("specs API", () => {
  it("is token-gated", async () => {
    expect((await fetch(`${base}/api/specs`)).status).toBe(401);
    expect((await fetch(`${base}/api/specs`, { method: "POST" })).status).toBe(401);
  });

  it("POST /specs validates input and refuses an unknown project", async () => {
    await addProject();
    expect((await api("POST", "/specs", { projectId: "demo", title: "", idea: "" })).status).toBe(400);
    expect((await api("POST", "/specs", { projectId: "demo", title: "x" })).status).toBe(400);
    expect((await api("POST", "/specs", { projectId: "demo", title: "x", idea: "", type: "epic" })).status).toBe(400);
    const r = await api<{ error: string }>("POST", "/specs", { projectId: "nope", title: "x", idea: "" });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("unknown project");
  });

  it("POST /specs creates the folder, the state file and a seeded `spec` session", async () => {
    await addProject();
    const { spec, detail } = await createSpec();
    expect(spec).toMatchObject({ projectId: "demo", name: "add-login", title: "Add login", type: "feature", phase: "requirements", idea: "Users sign in with SSO." });
    const dir = path.join(fx.repo, ".kiro", "specs", "add-login");
    expect(detail.dir).toBe(dir);
    expect(detail.needs).toEqual(["requirements", "design", "tasks"]);
    expect(detail.docs).toEqual({});
    expect(JSON.parse(fs.readFileSync(path.join(dir, ".spec-state.json"), "utf8"))).toEqual({ decisions: [], blocking: null, context: {} });

    const s = await api<{ meta: SessionMeta; turns: SessionTurn[] }>("GET", `/sessions/${spec.sessionId}`);
    expect(s.body.meta).toMatchObject({ title: "Spec: Add login", agent: "spec", folder: fx.repo });
    const users = s.body.turns.filter((t) => t.message.role === "user");
    expect(users).toHaveLength(1);
    const seed = textOf(users[0]!);
    for (const part of [`SPEC_DIR: ${dir}`, `WORKING_DIR: ${fx.repo}`, "Spec type: feature", "Users sign in with SSO.", `${dir}/requirements.md`, `${dir}/design.md`, `${dir}/tasks.md`, `${dir}/.spec-state.json`]) {
      expect(seed).toContain(part);
    }
    // The run went through the normal chat path (the mock answered it).
    expect(s.body.turns.some((t) => t.message.role === "assistant")).toBe(true);
  });

  it("POST /specs makes the name unique per project, also past an existing folder", async () => {
    await addProject();
    fs.mkdirSync(path.join(fx.repo, ".kiro", "specs", "add-login-2"), { recursive: true });
    const a = await createSpec();
    const b = await createSpec();
    expect(a.spec.name).toBe("add-login");
    expect(b.spec.name).toBe("add-login-3");
    const c = await createSpec({ title: "!!!" });
    expect(c.spec.name).toBe("spec");
  });

  it("GET /specs lists by project and hides archived unless all=1", async () => {
    await addProject();
    await addProject("other");
    const a = await createSpec();
    const b = await createSpec({ projectId: "other", title: "Other thing" });
    expect((await api<{ specs: Spec[] }>("GET", "/specs")).body.specs.map((s) => s.id).sort()).toEqual([a.spec.id, b.spec.id].sort());
    expect((await api<{ specs: Spec[] }>("GET", "/specs?projectId=demo")).body.specs.map((s) => s.id)).toEqual([a.spec.id]);
    expect((await api("POST", `/specs/${a.spec.id}/archive`)).status).toBe(200);
    expect((await api<{ specs: Spec[] }>("GET", "/specs?projectId=demo")).body.specs).toEqual([]);
    expect((await api<{ specs: Spec[] }>("GET", "/specs?projectId=demo&all=1")).body.specs.map((s) => s.phase)).toEqual(["archived"]);
  });

  it("GET /specs/:id reads docs and state fresh; an invalid state file is empty, not an error", async () => {
    await addProject();
    const { spec, detail } = await createSpec();
    write(detail, "requirements.md", "# R1\n");
    let d = (await api<SpecDetail>("GET", `/specs/${spec.id}`)).body;
    expect(d.docs).toEqual({ requirements: "# R1\n" });
    write(detail, "requirements.md", "# R2\n");
    write(detail, ".spec-state.json", JSON.stringify({ decisions: [{ id: "t", title: "Transport", options: ["A", "B"], answer: null }], blocking: "waiting on you" }));
    d = (await api<SpecDetail>("GET", `/specs/${spec.id}`)).body;
    expect(d.docs.requirements).toBe("# R2\n");
    expect(d.state.blocking).toBe("waiting on you");
    expect(d.state.decisions[0]!.id).toBe("t");
    write(detail, ".spec-state.json", "{ broken");
    const r = await api<SpecDetail>("GET", `/specs/${spec.id}`);
    expect(r.status).toBe(200);
    expect(r.body.state).toEqual({ decisions: [], blocking: null, context: {} });
    expect((await api("GET", "/specs/nope")).status).toBe(404);
  });

  it("POST /specs/:id/approve approves per doc, refuses a missing file (409) and moves the phase", async () => {
    await addProject();
    const { spec, detail } = await createSpec();
    expect((await api("POST", `/specs/${spec.id}/approve`, { doc: "requirements", approved: true })).status).toBe(409);
    expect((await api("POST", `/specs/${spec.id}/approve`, { doc: "nope", approved: true })).status).toBe(400);
    expect((await api("POST", `/specs/${spec.id}/approve`, { doc: "requirements" })).status).toBe(400);
    expect((await api("POST", "/specs/nope/approve", { doc: "requirements", approved: true })).status).toBe(404);
    write(detail, "requirements.md", "# R\n");
    let r = await api<SpecDetail>("POST", `/specs/${spec.id}/approve`, { doc: "requirements", approved: true });
    expect(r.status).toBe(200);
    expect(r.body.spec.approved.requirements).toBe(true);
    expect(r.body.spec.phase).toBe("design");
    // Un-approving needs no file and moves the phase back.
    r = await api<SpecDetail>("POST", `/specs/${spec.id}/approve`, { doc: "requirements", approved: false });
    expect(r.body.spec.phase).toBe("requirements");
  });

  it("POST /specs/:id/approve refuses design on a quick spec", async () => {
    await addProject();
    const { spec, detail } = await createSpec({ type: "quick" });
    expect(detail.needs).toEqual(["requirements", "tasks"]);
    write(detail, "design.md", "# D\n");
    expect((await api("POST", `/specs/${spec.id}/approve`, { doc: "design", approved: true })).status).toBe(400);
  });

  it("POST /specs/:id/answer records the answer in .spec-state.json and sends it to the spec session", async () => {
    await addProject();
    const { spec, detail } = await createSpec();
    write(detail, ".spec-state.json", JSON.stringify({ decisions: [{ id: "transport", title: "Inbound transport", options: ["HTTPS", "WebSocket"], recommended: "HTTPS", answer: null }], blocking: null, context: {} }));
    expect((await api("POST", `/specs/${spec.id}/answer`, { decisionId: "nope", answer: "HTTPS" })).status).toBe(404);
    expect((await api("POST", `/specs/${spec.id}/answer`, { decisionId: "transport" })).status).toBe(400);
    const r = await api<SpecDetail>("POST", `/specs/${spec.id}/answer`, { decisionId: "transport", answer: "WebSocket" });
    expect(r.status).toBe(200);
    expect(r.body.state.decisions[0]!.answer).toBe("WebSocket");
    expect(JSON.parse(fs.readFileSync(path.join(detail.dir, ".spec-state.json"), "utf8")).decisions[0].answer).toBe("WebSocket");
    const turns = await turnsAfter(spec.sessionId!, "Decision Inbound transport: WebSocket");
    expect(turns.filter((t) => t.message.role === "user").map(textOf).at(-1)).toBe("Decision Inbound transport: WebSocket");
  });

  async function readySpec(engine: string | undefined = "fake"): Promise<{ spec: Spec; detail: SpecDetail }> {
    await addProject("demo", engine);
    const { spec, detail } = await createSpec({ type: "quick" });
    write(detail, "requirements.md", "# R\n");
    write(detail, "tasks.md", "- [ ] write ok.txt\n");
    await api("POST", `/specs/${spec.id}/approve`, { doc: "requirements", approved: true });
    const r = await api<SpecDetail>("POST", `/specs/${spec.id}/approve`, { doc: "tasks", approved: true });
    expect(r.body.spec.phase).toBe("ready");
    return { spec: r.body.spec, detail };
  }

  async function settle(buildId: string): Promise<Build> {
    return waitFor(async () => {
      const b = (await api<{ build: Build }>("GET", `/builds/${buildId}`)).body.build;
      return ["ready", "failed", "cancelled", "rejected", "accepted"].includes(b.status) ? b : undefined;
    });
  }

  it("POST /specs/:id/build refuses a spec that is not ready", async () => {
    await addProject();
    const { spec } = await createSpec();
    const r = await api<{ error: string }>("POST", `/specs/${spec.id}/build`);
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/not ready/);
    expect((await api("POST", "/specs/nope/build")).status).toBe(404);
  });

  it("POST /specs/:id/build queues + starts ONE build from tasks.md and moves to building", async () => {
    const { spec, detail } = await readySpec();
    const r = await api<{ spec: Spec; build: Build }>("POST", `/specs/${spec.id}/build`);
    expect(r.status).toBe(200);
    expect(r.body.spec.phase).toBe("building");
    expect(r.body.spec.buildId).toBe(r.body.build.id);
    expect(r.body.build).toMatchObject({ projectId: "demo", title: "Spec: Add login", engine: "fake" });
    expect(r.body.build.description).toBe(`Spec folder: ${detail.dir}\n\n- [ ] write ok.txt\n`);
    const done = await settle(r.body.build.id);
    expect(done.status).toBe("ready"); // waits for a human Accept
    expect((await api<SpecDetail>("GET", `/specs/${spec.id}`)).body.spec.phase).toBe("building");
    // A second build is refused: the spec is no longer ready.
    expect((await api("POST", `/specs/${spec.id}/build`)).status).toBe(409);
  });

  it("POST /specs/:id/build uses the first ready engine when the project names none", async () => {
    const { spec } = await readySpec(undefined);
    const r = await api<{ spec: Spec; build: Build }>("POST", `/specs/${spec.id}/build`);
    expect(r.status).toBe(200);
    expect(r.body.build.engine).toBe("fake");
    await settle(r.body.build.id);
  });

  it("POST /specs/:id/build is refused by the kill switch (423) and queues nothing", async () => {
    const { spec } = await readySpec();
    expect((await api("POST", "/kill-switch", { engaged: true })).status).toBe(200);
    const r = await api<{ error: string }>("POST", `/specs/${spec.id}/build`);
    expect(r.status).toBe(423);
    expect(r.body.error).toMatch(/kill switch/);
    expect((await api<{ builds: Build[] }>("GET", "/builds")).body.builds).toEqual([]);
    expect((await api<SpecDetail>("GET", `/specs/${spec.id}`)).body.spec.phase).toBe("ready");
  });

  it("POST /specs/:id/build respects the pending-review cap (409) before queueing", async () => {
    const { spec } = await readySpec();
    for (let i = 0; i < 3; i++) expect((await api("POST", "/builds", { projectId: "demo", title: `filler ${i}`, engine: "fake" })).status).toBe(201);
    const r = await api<{ error: string }>("POST", `/specs/${spec.id}/build`);
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/pending-review cap reached \(3\/3\): review a build first/);
    expect((await api<{ builds: Build[] }>("GET", "/builds")).body.builds).toHaveLength(3);
    expect((await api<SpecDetail>("GET", `/specs/${spec.id}`)).body.spec.buildId).toBeUndefined();
  });

  it("POST /specs/:id/archive archives and keeps the files; approvals are then refused", async () => {
    await addProject();
    const { spec, detail } = await createSpec();
    write(detail, "requirements.md", "# R\n");
    const r = await api<{ spec: Spec }>("POST", `/specs/${spec.id}/archive`);
    expect(r.status).toBe(200);
    expect(r.body.spec.phase).toBe("archived");
    expect(fs.existsSync(path.join(detail.dir, "requirements.md"))).toBe(true);
    expect((await api<SpecDetail>("GET", `/specs/${spec.id}`)).body.spec.phase).toBe("archived");
    expect((await api("POST", `/specs/${spec.id}/approve`, { doc: "requirements", approved: true })).status).toBe(409);
    expect((await api("POST", "/specs/nope/archive")).status).toBe(404);
  });

  it("DELETE /specs/:id removes the record only (204) and keeps the files", async () => {
    await addProject();
    const { spec, detail } = await createSpec();
    write(detail, "requirements.md", "# R\n");
    const res = await fetch(`${base}/api/specs/${spec.id}`, { method: "DELETE", headers: { "x-vault-token": token } });
    expect(res.status).toBe(204);
    expect((await api("GET", `/specs/${spec.id}`)).status).toBe(404);
    expect(fs.existsSync(path.join(detail.dir, "requirements.md"))).toBe(true);
    expect((await fetch(`${base}/api/specs/${spec.id}`, { method: "DELETE", headers: { "x-vault-token": token } })).status).toBe(404);
  });
});
