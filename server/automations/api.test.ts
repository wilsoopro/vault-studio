/**
 * server/automations/api.test.ts — the automations HTTP surface over the mock
 * provider: job/webhook CRUD, unattended approval rules (yolo rejected, ask
 * auto-denies), the "Run now" lifecycle, and webhook auth (401/429) + body
 * templating.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../index.js";
import { studioPaths } from "../config.js";
import { ConfigSchema, type AutomationRun } from "../../shared/types.js";

let home: string;
let root: string;
let server: Server;
let base: string;
let token: string;

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-auto-home-"));
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-auto-root-"));
  const config = ConfigSchema.parse({
    providers: { mock: { type: "mock" } },
    defaultProvider: "mock",
    // A default model so an unattended run has a model to use (the general
    // agent carries none). This is the test's own config, not the shipped one.
    defaultModel: "mock-small",
    workspaceRoots: [root],
  });
  const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null });
  token = ctx.token;
  server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
});

const H = () => ({ "x-vault-token": token, "content-type": "application/json" });

async function api<T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: H(),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
}

/** Poll an owner's run history until `pred` holds (or time out). */
async function waitForRun(
  pathToRuns: string,
  pred: (r: AutomationRun) => boolean,
  timeoutMs = 4000,
): Promise<AutomationRun> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { body } = await api<{ runs: AutomationRun[] }>("GET", pathToRuns);
    const match = body.runs.find(pred);
    if (match) return match;
    if (Date.now() > deadline) throw new Error(`run not found/complete in time at ${pathToRuns}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

const jobBody = (over: Record<string, unknown> = {}) => ({
  name: "Daily digest",
  prompt: "say hello",
  agent: "general",
  schedule: { kind: "every", minutes: 30 },
  approvalMode: "trust-reads",
  ...over,
});

describe("automations API — jobs", () => {
  it("rejects a job with approvalMode yolo", async () => {
    const { status, body } = await api<{ error: string }>("POST", "/api/automations/jobs", jobBody({ approvalMode: "yolo" }));
    expect(status).toBe(400);
    expect(body.error).toMatch(/yolo is not allowed/i);
  });

  it("rejects an invalid cron expression", async () => {
    const { status } = await api("POST", "/api/automations/jobs", jobBody({ schedule: { kind: "cron", expr: "nonsense" } }));
    expect(status).toBe(400);
  });

  it("creates a job DISABLED regardless of the request", async () => {
    const { status, body } = await api<{ job: { id: string; enabled: boolean } }>(
      "POST",
      "/api/automations/jobs",
      jobBody({ enabled: true }),
    );
    expect(status).toBe(200);
    expect(body.job.enabled).toBe(false);
    const list = await api<{ jobs: { id: string }[] }>("GET", "/api/automations/jobs");
    expect(list.body.jobs.map((j) => j.id)).toContain(body.job.id);
  });

  it("runs a job now and records an ok run with a titled session", async () => {
    const created = await api<{ job: { id: string; name: string } }>("POST", "/api/automations/jobs", jobBody());
    const jobId = created.body.job.id;
    const run = await api<{ run: AutomationRun }>("POST", `/api/automations/jobs/${jobId}/run`);
    expect(run.status).toBe(200);
    expect(run.body.run.trigger).toBe("manual");
    expect(run.body.run.sessionId).toBeTruthy();

    const done = await waitForRun(`/api/automations/jobs/${jobId}/runs`, (r) => r.status !== "running");
    expect(done.status).toBe("ok");

    // The run's session opens in the normal chat UI and is titled "<name> - <time>".
    const rec = await api<{ meta: { title: string }; turns: { message: { role: string; content: string } }[] }>(
      "GET",
      `/api/sessions/${done.sessionId}`,
    );
    expect(rec.body.meta.title.startsWith("Daily digest - ")).toBe(true);
    const assistant = rec.body.turns.find((t) => t.message.role === "assistant");
    expect(assistant?.message.content).toContain("echo: say hello");
  });

  it("auto-denies a tool in ask mode (no human present)", async () => {
    const created = await api<{ job: { id: string } }>(
      "POST",
      "/api/automations/jobs",
      jobBody({ approvalMode: "ask", prompt: 'CALL:todo:{"action":"add","text":"ship it"}' }),
    );
    const jobId = created.body.job.id;
    await api("POST", `/api/automations/jobs/${jobId}/run`);
    const done = await waitForRun(`/api/automations/jobs/${jobId}/runs`, (r) => r.status !== "running");
    expect(done.status).toBe("denied-tools");

    const rec = await api<{ turns: { message: { role: string; content: string } }[] }>("GET", `/api/sessions/${done.sessionId}`);
    const toolTurn = rec.body.turns.find((t) => t.message.role === "tool");
    expect(toolTurn?.message.content).toMatch(/denied/i);
  });

  it("deletes a job", async () => {
    const created = await api<{ job: { id: string } }>("POST", "/api/automations/jobs", jobBody());
    const del = await api<{ ok: boolean }>("DELETE", `/api/automations/jobs/${created.body.job.id}`);
    expect(del.body.ok).toBe(true);
    const list = await api<{ jobs: { id: string }[] }>("GET", "/api/automations/jobs");
    expect(list.body.jobs.map((j) => j.id)).not.toContain(created.body.job.id);
  });
});

describe("automations API — webhooks", () => {
  const webhookBody = (over: Record<string, unknown> = {}) => ({
    name: "GitHub push",
    prompt: "Handle: {{body.title}}",
    agent: "general",
    approvalMode: "trust-reads",
    ...over,
  });

  it("returns the secret exactly once and never echoes it afterward", async () => {
    const created = await api<{ webhook: { id: string }; secret: string }>("POST", "/api/automations/webhooks", webhookBody());
    expect(created.body.secret).toBeTruthy();
    const list = await api<{ webhooks: Record<string, unknown>[] }>("GET", "/api/automations/webhooks");
    expect(JSON.stringify(list.body)).not.toContain(created.body.secret);
    expect(JSON.stringify(list.body)).not.toContain("secretHash");
  });

  it("rejects a yolo webhook", async () => {
    const { status } = await api("POST", "/api/automations/webhooks", webhookBody({ approvalMode: "yolo" }));
    expect(status).toBe(400);
  });

  it("401s a trigger with a missing or wrong secret", async () => {
    const created = await api<{ webhook: { id: string }; secret: string }>("POST", "/api/automations/webhooks", webhookBody());
    const id = created.body.webhook.id;

    const noAuth = await fetch(`${base}/api/hooks/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(noAuth.status).toBe(401);

    const badAuth = await fetch(`${base}/api/hooks/${id}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer wrong" },
      body: "{}",
    });
    expect(badAuth.status).toBe(401);
  });

  it("triggers with the correct secret and templates the body into the prompt", async () => {
    const created = await api<{ webhook: { id: string }; secret: string }>("POST", "/api/automations/webhooks", webhookBody());
    const id = created.body.webhook.id;
    const trigger = await fetch(`${base}/api/hooks/${id}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${created.body.secret}` },
      body: JSON.stringify({ title: "a new issue" }),
    });
    expect(trigger.status).toBe(200);
    const { sessionId } = (await trigger.json()) as { sessionId: string };

    const done = await waitForRun(`/api/automations/webhooks/${id}/runs`, (r) => r.status !== "running");
    expect(done.status).toBe("ok");
    expect(done.trigger).toBe("webhook");

    const rec = await api<{ turns: { message: { role: string; content: string } }[] }>("GET", `/api/sessions/${sessionId}`);
    const userTurn = rec.body.turns.find((t) => t.message.role === "user");
    expect(userTurn?.message.content).toBe("Handle: a new issue");
  });

  it("429s a trigger over the per-webhook rate limit", async () => {
    const created = await api<{ webhook: { id: string }; secret: string }>(
      "POST",
      "/api/automations/webhooks",
      webhookBody({ rateLimitPerMin: 1 }),
    );
    const id = created.body.webhook.id;
    const headers = { "content-type": "application/json", authorization: `Bearer ${created.body.secret}` };
    const first = await fetch(`${base}/api/hooks/${id}`, { method: "POST", headers, body: "{}" });
    expect(first.status).toBe(200);
    const second = await fetch(`${base}/api/hooks/${id}`, { method: "POST", headers, body: "{}" });
    expect(second.status).toBe(429);
  });

  it("400s a rateLimitPerMin that is not a positive integer (create and edit)", async () => {
    for (const bad of [0, -5, 1.5, "abc", "10", true]) {
      const { status, body } = await api<{ error: string }>("POST", "/api/automations/webhooks", webhookBody({ rateLimitPerMin: bad }));
      expect(status, `rateLimitPerMin=${JSON.stringify(bad)}`).toBe(400);
      expect(body.error).toMatch(/positive integer/);
    }
    // Omitted -> the default (10).
    const created = await api<{ webhook: { id: string; rateLimitPerMin: number } }>("POST", "/api/automations/webhooks", webhookBody());
    expect(created.body.webhook.rateLimitPerMin).toBe(10);
    const id = created.body.webhook.id;
    // Edit: a bad value is refused and the stored value is untouched.
    const badEdit = await api("PUT", `/api/automations/webhooks/${id}`, webhookBody({ rateLimitPerMin: -1 }));
    expect(badEdit.status).toBe(400);
    const goodEdit = await api<{ webhook: { rateLimitPerMin: number } }>(
      "PUT",
      `/api/automations/webhooks/${id}`,
      webhookBody({ rateLimitPerMin: 3 }),
    );
    expect(goodEdit.status).toBe(200);
    expect(goodEdit.body.webhook.rateLimitPerMin).toBe(3);
  });

  it("413s a webhook body over 64 KB (its own parser runs ahead of the app-wide 8 MB one)", async () => {
    const created = await api<{ webhook: { id: string }; secret: string }>("POST", "/api/automations/webhooks", webhookBody());
    const id = created.body.webhook.id;
    const headers = { "content-type": "application/json", authorization: `Bearer ${created.body.secret}` };
    // ~70 KB: well under the app-wide 8 MB limit, over the webhook's 64 KB.
    const big = JSON.stringify({ title: "x".repeat(70 * 1024) });
    const over = await fetch(`${base}/api/hooks/${id}`, { method: "POST", headers, body: big });
    expect(over.status).toBe(413);
    expect(((await over.json()) as { error: string }).error).toMatch(/exceeds 65536 bytes/);

    // A body just under the cap is still accepted.
    const ok = await fetch(`${base}/api/hooks/${id}`, {
      method: "POST",
      headers,
      body: JSON.stringify({ title: "y".repeat(60 * 1024) }),
    });
    expect(ok.status).toBe(200);
    await waitForRun(`/api/automations/webhooks/${id}/runs`, (r) => r.status !== "running");
  });

  it("400s a webhook body that is not valid JSON (as JSON, not an HTML error page)", async () => {
    const created = await api<{ webhook: { id: string }; secret: string }>("POST", "/api/automations/webhooks", webhookBody());
    const res = await fetch(`${base}/api/hooks/${created.body.webhook.id}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${created.body.secret}` },
      body: "{not json",
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/invalid JSON/);
  });
});
