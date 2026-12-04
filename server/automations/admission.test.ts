/**
 * server/automations/admission.test.ts — review round 2, fixes 5 + 6 at the
 * HTTP layer.
 *
 *  - Fix 5: "Run now" and webhook triggers go through the scheduler's shared
 *    gate. A second run for the same owner while one is in flight is refused
 *    (409); a launch over the global cap (default 2) is refused (429). A refused
 *    webhook trigger is recorded as a "skipped" run.
 *  - Fix 6: on startup, runs a previous process left "running" become errors.
 *
 * A gated fake provider holds every run in flight until the test releases it,
 * so overlap and the cap are observable deterministically.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../index.js";
import { studioPaths } from "../config.js";
import { ConfigSchema, type AutomationRun, type SseEvent } from "../../shared/types.js";
import type { Provider } from "../providers/base.js";

let home: string;
let root: string;
let server: Server | undefined;
let base: string;
let token: string;
let release: () => void;
let gate: Promise<void>;

/** A provider whose every stream waits on the shared gate before answering. */
function gatedProvider(): Provider {
  return {
    name: "mock",
    listModels: async () => [{ id: "mock-small" }],
    async *stream(): AsyncIterable<SseEvent> {
      await gate;
      yield { type: "text", delta: "released" };
    },
  };
}

async function boot(): Promise<void> {
  const config = ConfigSchema.parse({
    providers: { mock: { type: "mock" } },
    defaultProvider: "mock",
    defaultModel: "mock-small",
    workspaceRoots: [root],
  });
  const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, providerFactory: () => gatedProvider() });
  token = ctx.token;
  server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server!.once("listening", () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-adm-home-"));
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-adm-root-"));
  gate = new Promise<void>((r) => (release = r));
});

afterEach(async () => {
  release();
  // Let released runs persist their final turns before the dirs are removed.
  await new Promise((r) => setTimeout(r, 50));
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = undefined;
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
});

async function api<T>(method: string, p: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: { "x-vault-token": token, "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
}

async function createJob(name: string): Promise<string> {
  const r = await api<{ job: { id: string } }>("POST", "/api/automations/jobs", {
    name,
    prompt: "hi",
    agent: "general",
    schedule: { kind: "every", minutes: 30 },
    approvalMode: "trust-reads",
  });
  return r.body.job.id;
}

async function createWebhook(name: string): Promise<{ id: string; secret: string }> {
  const r = await api<{ webhook: { id: string }; secret: string }>("POST", "/api/automations/webhooks", {
    name,
    prompt: "hook",
    agent: "general",
    approvalMode: "trust-reads",
  });
  return { id: r.body.webhook.id, secret: r.body.secret };
}

function trigger(hook: { id: string; secret: string }): Promise<Response> {
  return fetch(`${base}/api/hooks/${hook.id}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${hook.secret}` },
    body: "{}",
  });
}

describe("automation admission (fix 5)", () => {
  beforeEach(boot);

  it("Run now returns 409 while the same job is already running", async () => {
    const jobId = await createJob("J");
    const first = await api<{ run: AutomationRun }>("POST", `/api/automations/jobs/${jobId}/run`);
    expect(first.status).toBe(200);
    const second = await api<{ error: string }>("POST", `/api/automations/jobs/${jobId}/run`);
    expect(second.status).toBe(409);
    expect(second.body.error).toMatch(/already in progress/);
  });

  it("Run now returns 429 when the global cap (2) is full", async () => {
    const a = await createJob("A");
    const b = await createJob("B");
    const c = await createJob("C");
    expect((await api("POST", `/api/automations/jobs/${a}/run`)).status).toBe(200);
    expect((await api("POST", `/api/automations/jobs/${b}/run`)).status).toBe(200);
    const third = await api<{ error: string }>("POST", `/api/automations/jobs/${c}/run`);
    expect(third.status).toBe(429);
    expect(third.body.error).toMatch(/concurrency cap \(2\)/);
  });

  it("a webhook re-triggered while its run is in flight gets 409 and records a skipped run", async () => {
    const hook = await createWebhook("H");
    expect((await trigger(hook)).status).toBe(200);
    const again = await trigger(hook);
    expect(again.status).toBe(409);

    const runs = await api<{ runs: AutomationRun[] }>("GET", `/api/automations/webhooks/${hook.id}/runs`);
    const skipped = runs.body.runs.filter((r) => r.status === "skipped");
    expect(skipped).toHaveLength(1);
    expect(skipped[0]!.trigger).toBe("webhook");
    expect(skipped[0]!.error).toMatch(/already in progress/);
  });

  it("a webhook over the global cap gets 429 and records a skipped run; jobs and webhooks share the cap", async () => {
    const jobId = await createJob("J");
    const h1 = await createWebhook("H1");
    const h2 = await createWebhook("H2");
    expect((await api("POST", `/api/automations/jobs/${jobId}/run`)).status).toBe(200);
    expect((await trigger(h1)).status).toBe(200);
    const over = await trigger(h2);
    expect(over.status).toBe(429);
    const runs = await api<{ runs: AutomationRun[] }>("GET", `/api/automations/webhooks/${h2.id}/runs`);
    expect(runs.body.runs.map((r) => r.status)).toEqual(["skipped"]);
  });

  it("releases the slot when a run finishes, so the next Run now is admitted", async () => {
    const jobId = await createJob("J");
    expect((await api("POST", `/api/automations/jobs/${jobId}/run`)).status).toBe(200);
    release();
    const deadline = Date.now() + 4000;
    for (;;) {
      const r = await api<{ runs: AutomationRun[] }>("GET", `/api/automations/jobs/${jobId}/runs`);
      if (r.body.runs.every((x) => x.status !== "running")) break;
      if (Date.now() > deadline) throw new Error("run did not finish");
      await new Promise((res) => setTimeout(res, 25));
    }
    // Let the gate's .finally() release the slot.
    await new Promise((res) => setTimeout(res, 10));
    expect((await api("POST", `/api/automations/jobs/${jobId}/run`)).status).toBe(200);
  });
});

describe("interrupted runs on startup (fix 6)", () => {
  it("marks a run left 'running' by the previous process as error 'interrupted by restart'", async () => {
    // Simulate a process that died mid-run: a "running" record on disk.
    const paths = studioPaths(home);
    fs.mkdirSync(path.dirname(paths.automationsJson), { recursive: true });
    fs.writeFileSync(
      paths.automationsJson,
      JSON.stringify({
        version: 1,
        jobs: [],
        webhooks: [],
        runs: [{ id: "r1", ownerKind: "job", ownerId: "gone", trigger: "schedule", status: "running", startedAt: 1 }],
      }),
    );
    await boot();
    const runs = await api<{ runs: AutomationRun[] }>("GET", "/api/automations/jobs/gone/runs");
    expect(runs.body.runs).toHaveLength(1);
    expect(runs.body.runs[0]!.status).toBe("error");
    expect(runs.body.runs[0]!.error).toBe("interrupted by restart");
    expect(runs.body.runs[0]!.endedAt).toBeTypeOf("number");
  });
});
