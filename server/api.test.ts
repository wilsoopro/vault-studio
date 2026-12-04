import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "./index.js";
import { studioPaths } from "./config.js";
import { ConfigSchema } from "../shared/types.js";

let home: string;
let root: string;
let server: Server;
let base: string;
let token: string;

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-api-home-"));
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-api-root-"));
  const config = ConfigSchema.parse({
    providers: { mock: { type: "mock" } },
    defaultProvider: "mock",
    workspaceRoots: [root],
  });
  const paths = studioPaths(home);
  const ctx = createApp({ config, paths, kiroAgentsDir: null });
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

/**
 * Open the tab's single multiplexed SSE stream and subscribe it to `session`.
 * Returns the stream Response (read it with readSseUntilDone). Mirrors exactly
 * what the browser client does: one `?stream=` connection + a subscribe POST.
 */
async function openAndSubscribe(session: string, stream = `s-${session}`): Promise<Response> {
  const sse = await fetch(`${base}/api/chat/stream?stream=${stream}&token=${token}`);
  await fetch(`${base}/api/chat/subscribe`, {
    method: "POST",
    headers: { "x-vault-token": token, "content-type": "application/json" },
    body: JSON.stringify({ stream, session }),
  });
  return sse;
}

/**
 * Read a multiplexed SSE body until the subscribed session's `done` event (or
 * timeout), returning the parsed INNER events (envelope unwrapped) for that
 * session so callers can assert on `type`/`delta`/`result` as before.
 */
async function readSseUntilDone(res: Response, timeoutMs = 5000): Promise<Record<string, unknown>[]> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const events: Record<string, unknown>[] = [];
  let buffer = "";
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (Date.now() > deadline) break;
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";
    for (const frame of frames) {
      const line = frame.split("\n").find((l) => l.startsWith("data: "));
      if (!line) continue;
      const parsed = JSON.parse(line.slice("data: ".length)) as { session: string; event: Record<string, unknown> };
      const ev = parsed.event;
      events.push(ev);
      if (ev["type"] === "done") {
        await reader.cancel();
        return events;
      }
    }
  }
  await reader.cancel();
  return events;
}

describe("HTTP API (mock provider)", () => {
  it("rejects an unauthenticated /api request with 401", async () => {
    const res = await fetch(`${base}/api/health`);
    expect(res.status).toBe(401);
  });

  it("accepts a valid token via header", async () => {
    const res = await fetch(`${base}/api/health`, { headers: { "x-vault-token": token } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { ok: boolean }).ok).toBe(true);
  });

  it("/login exchanges a token for a cookie", async () => {
    const res = await fetch(`${base}/login?token=${token}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toMatch(/^vault_token_\d+=/);
  });

  it("lists the three built-in agents and the spec agent", async () => {
    const res = await fetch(`${base}/api/agents`, { headers: { "x-vault-token": token } });
    const body = (await res.json()) as { agents: { name: string }[] };
    expect(body.agents.map((a: { name: string }) => a.name).sort()).toEqual(["coder", "general", "reviewer", "spec"]);
  });

  it("saves a user agent and then lists it, then deletes it", async () => {
    const spec = { name: "e2e-helper", description: "d", systemPrompt: "p", approvalMode: "ask" };
    const saveRes = await fetch(`${base}/api/agents`, {
      method: "POST",
      headers: { "x-vault-token": token, "content-type": "application/json" },
      body: JSON.stringify(spec),
    });
    expect(saveRes.status).toBe(200);
    const listed = (await (await fetch(`${base}/api/agents`, { headers: { "x-vault-token": token } })).json()) as {
      agents: { name: string }[];
    };
    expect(listed.agents.map((a) => a.name)).toContain("e2e-helper");

    const delRes = await fetch(`${base}/api/agents/e2e-helper`, {
      method: "DELETE",
      headers: { "x-vault-token": token },
    });
    expect(((await delRes.json()) as { ok: boolean }).ok).toBe(true);
    const after = (await (await fetch(`${base}/api/agents`, { headers: { "x-vault-token": token } })).json()) as {
      agents: { name: string }[];
    };
    expect(after.agents.map((a) => a.name)).not.toContain("e2e-helper");
  });

  it("never leaks a provider apiKey in /api/config", async () => {
    const res = await fetch(`${base}/api/config`, { headers: { "x-vault-token": token } });
    const body = (await res.json()) as { defaultModel: unknown };
    expect(JSON.stringify(body)).not.toContain("apiKey");
    expect(body.defaultModel).toBeNull(); // no hardcoded default model
  });

  it("streams a chat turn over SSE and echoes via the mock provider", async () => {
    // Create a session.
    const created = (await (
      await fetch(`${base}/api/sessions`, {
        method: "POST",
        headers: { "x-vault-token": token, "content-type": "application/json" },
        body: JSON.stringify({ title: "T" }),
      })
    ).json()) as { id: string };
    const session = created.id as string;

    // Subscribe to the SSE channel BEFORE sending (one multiplexed stream).
    const sse = await openAndSubscribe(session);
    expect(sse.status).toBe(200);

    // Send a plain message (general agent auto-approves nothing it needs).
    const sendRes = await fetch(`${base}/api/chat/send`, {
      method: "POST",
      headers: { "x-vault-token": token, "content-type": "application/json" },
      body: JSON.stringify({ session, content: "hello", agent: "general", provider: "mock", model: "mock-small" }),
    });
    expect(((await sendRes.json()) as { ok: boolean }).ok).toBe(true);

    const events = await readSseUntilDone(sse);
    const text = events
      .filter((e) => e["type"] === "text")
      .map((e) => e["delta"])
      .join("");
    expect(text).toContain("echo: hello");
    expect(events[events.length - 1]!["type"]).toBe("done");
  });

  // M3 regression: the full transcript (assistant + tool turns), not just the
  // user message, must be persisted so it survives a restart.
  it("persists assistant and tool turns after a tool round-trip", async () => {
    const created = (await (
      await fetch(`${base}/api/sessions`, {
        method: "POST",
        headers: { "x-vault-token": token, "content-type": "application/json" },
        body: JSON.stringify({ title: "P" }),
      })
    ).json()) as { id: string };
    const session = created.id;
    const sse = await openAndSubscribe(session);
    // `trust` auto-approves the (non-shell) todo tool so the loop completes.
    const sendRes = await fetch(`${base}/api/chat/send`, {
      method: "POST",
      headers: { "x-vault-token": token, "content-type": "application/json" },
      body: JSON.stringify({
        session,
        content: 'CALL:todo:{"action":"add","text":"buy milk"}',
        agent: "general",
        provider: "mock",
        model: "mock-small",
        approvalMode: "trust",
      }),
    });
    expect(((await sendRes.json()) as { ok: boolean }).ok).toBe(true);
    await readSseUntilDone(sse);

    const rec = (await (
      await fetch(`${base}/api/sessions/${session}`, { headers: { "x-vault-token": token } })
    ).json()) as {
      turns: { message: { role: string; toolCalls?: unknown[]; toolCallId?: string } }[];
    };
    const roles = rec.turns.map((t) => t.message.role);
    expect(roles).toContain("user");
    expect(roles).toContain("assistant");
    expect(roles).toContain("tool");
    expect(
      rec.turns.some(
        (t) =>
          t.message.role === "assistant" &&
          Array.isArray(t.message.toolCalls) &&
          t.message.toolCalls.length > 0,
      ),
    ).toBe(true);
    expect(
      rec.turns.some((t) => t.message.role === "tool" && typeof t.message.toolCallId === "string"),
    ).toBe(true);
  });

  // M5 regression: spawn_subagent must actually run a child agent, not return
  // "not available in this context".
  it("spawn_subagent runs a child agent and returns its output", async () => {
    const parent = await fetch(`${base}/api/agents`, {
      method: "POST",
      headers: { "x-vault-token": token, "content-type": "application/json" },
      body: JSON.stringify({ name: "delegator", systemPrompt: "Delegate the request.", tools: ["spawn_subagent"], provider: "mock", model: "mock-small", approvalMode: "ask" }),
    });
    expect(parent.ok).toBe(true);
    // The child agent declares its own model so the child run is configured
    // (the app has no defaultModel — that invariant is pinned elsewhere).
    await fetch(`${base}/api/agents`, {
      method: "POST",
      headers: { "x-vault-token": token, "content-type": "application/json" },
      body: JSON.stringify({
        name: "subhelper",
        description: "child",
        systemPrompt: "p",
        provider: "mock",
        model: "mock-small",
        approvalMode: "ask",
      }),
    });
    const created = (await (
      await fetch(`${base}/api/sessions`, {
        method: "POST",
        headers: { "x-vault-token": token, "content-type": "application/json" },
        body: JSON.stringify({ title: "Sub" }),
      })
    ).json()) as { id: string };
    const session = created.id;
    const sse = await openAndSubscribe(session);
    const sendRes = await fetch(`${base}/api/chat/send`, {
      method: "POST",
      headers: { "x-vault-token": token, "content-type": "application/json" },
      body: JSON.stringify({
        session,
        content: 'CALL:spawn_subagent:{"agent":"subhelper","prompt":"hi there"}',
        agent: "delegator",
        provider: "mock",
        model: "mock-small",
        approvalMode: "trust",
      }),
    });
    expect(((await sendRes.json()) as { ok: boolean }).ok).toBe(true);
    const events = await readSseUntilDone(sse);
    const toolResult = events.find((e) => e["type"] === "tool_result");
    expect(toolResult).toBeDefined();
    expect(String(toolResult!["result"])).toContain("echo: hi there");
    expect(toolResult!["isError"]).toBe(false);
  });

  // D3: token usage is streamed as an ephemeral SSE event, so it must be
  // persisted on the assistant turn for the UI chip to survive a reload.
  it("persists per-turn token usage on the assistant turn (D3)", async () => {
    const created = (await (
      await fetch(`${base}/api/sessions`, {
        method: "POST",
        headers: { "x-vault-token": token, "content-type": "application/json" },
        body: JSON.stringify({ title: "U" }),
      })
    ).json()) as { id: string };
    const session = created.id;
    const sse = await openAndSubscribe(session);
    const sendRes = await fetch(`${base}/api/chat/send`, {
      method: "POST",
      headers: { "x-vault-token": token, "content-type": "application/json" },
      body: JSON.stringify({ session, content: "hello", agent: "general", provider: "mock", model: "mock-small" }),
    });
    expect(((await sendRes.json()) as { ok: boolean }).ok).toBe(true);
    await readSseUntilDone(sse);

    const rec = (await (
      await fetch(`${base}/api/sessions/${session}`, { headers: { "x-vault-token": token } })
    ).json()) as { turns: { message: { role: string; usage?: { in: number; out: number } } }[] };
    const assistant = rec.turns.find((t) => t.message.role === "assistant" && t.message.usage);
    expect(assistant).toBeDefined();
    expect(typeof assistant!.message.usage!.in).toBe("number");
    expect(typeof assistant!.message.usage!.out).toBe("number");
  });

  it("optimizer endpoint returns a structured result", async () => {
    const res = await fetch(`${base}/api/optimizer/optimize`, {
      method: "POST",
      headers: { "x-vault-token": token, "content-type": "application/json" },
      body: JSON.stringify({ prompt: "do a thing", provider: "mock", model: "mock-small" }),
    });
    const body = (await res.json()) as { optimized: string; reasons: unknown; changed: boolean };
    // Mock output is unparseable JSON -> safe fallback (changed:false, original kept).
    expect(body).toHaveProperty("optimized");
    expect(body).toHaveProperty("reasons");
    expect(body.changed).toBe(false);
  });
});
