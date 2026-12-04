/**
 * server/sse-mux.test.ts — the multiplexed SSE transport (BUG 2).
 *
 * The old transport opened one EventSource per session, so a browser hit its
 * 6-connections-per-origin cap once ~6 sessions were open and later panes never
 * received replies. The fix is ONE stream per browser tab: the client opens a
 * single `GET /api/chat/stream?stream=<id>` connection, subscribes/unsubscribes
 * per session over POST control routes, and the server frames every event in a
 * `{ session, event }` envelope with a per-stream `id:` so an auto-reconnect can
 * replay missed frames via Last-Event-ID.
 *
 * These tests drive the real HTTP server (mock provider) exactly as the browser
 * would: open ONE stream, subscribe to several sessions, and confirm every
 * session's events arrive on that single connection, tagged with its sessionId.
 */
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
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-mux-home-"));
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-mux-root-"));
  const config = ConfigSchema.parse({
    providers: { mock: { type: "mock" } },
    defaultProvider: "mock",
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

interface Envelope {
  session: string;
  event: Record<string, unknown>;
  id?: number;
}

/**
 * Read enveloped SSE frames from a multiplexed stream until `stop` returns true
 * (or a timeout). Each frame may carry an `id:` line (for Last-Event-ID) and a
 * `data:` line holding the `{ session, event }` envelope.
 */
async function readEnvelopes(
  res: Response,
  stop: (envs: Envelope[]) => boolean,
  timeoutMs = 5000,
): Promise<Envelope[]> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const envs: Envelope[] = [];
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
      const idLine = frame.split("\n").find((l) => l.startsWith("id: "));
      const dataLine = frame.split("\n").find((l) => l.startsWith("data: "));
      if (!dataLine) continue;
      const parsed = JSON.parse(dataLine.slice("data: ".length)) as { session: string; event: Record<string, unknown> };
      envs.push({ ...parsed, ...(idLine ? { id: Number(idLine.slice("id: ".length)) } : {}) });
    }
    if (stop(envs)) break;
  }
  await reader.cancel();
  return envs;
}

async function createSession(title: string): Promise<string> {
  const r = (await (
    await fetch(`${base}/api/sessions`, {
      method: "POST",
      headers: { "x-vault-token": token, "content-type": "application/json" },
      body: JSON.stringify({ title }),
    })
  ).json()) as { id: string };
  return r.id;
}

async function subscribe(stream: string, session: string): Promise<Response> {
  return fetch(`${base}/api/chat/subscribe`, {
    method: "POST",
    headers: { "x-vault-token": token, "content-type": "application/json" },
    body: JSON.stringify({ stream, session }),
  });
}

async function send(session: string, content: string): Promise<void> {
  await fetch(`${base}/api/chat/send`, {
    method: "POST",
    headers: { "x-vault-token": token, "content-type": "application/json" },
    body: JSON.stringify({ session, content, agent: "general", provider: "mock", model: "mock-small" }),
  });
}

describe("multiplexed SSE stream", () => {
  it("requires a token (401 without one)", async () => {
    const res = await fetch(`${base}/api/chat/stream?stream=nope`);
    expect(res.status).toBe(401);
    await res.body?.cancel();
  });

  it("delivers events for MANY sessions over ONE stream, each tagged with its sessionId", async () => {
    const a = await createSession("A");
    const b = await createSession("B");

    // One connection for the whole tab.
    const stream = "tab-stream-1";
    const sse = await fetch(`${base}/api/chat/stream?stream=${stream}&token=${token}`);
    expect(sse.status).toBe(200);

    // Subscribe both sessions over the single stream.
    expect((await subscribe(stream, a)).status).toBe(200);
    expect((await subscribe(stream, b)).status).toBe(200);

    await send(a, "hello");
    await send(b, "world");

    // Wait until BOTH sessions have produced their `done`.
    const envs = await readEnvelopes(sse, (es) => {
      const doneA = es.some((e) => e.session === a && e.event["type"] === "done");
      const doneB = es.some((e) => e.session === b && e.event["type"] === "done");
      return doneA && doneB;
    });

    const textFor = (sid: string) =>
      envs
        .filter((e) => e.session === sid && e.event["type"] === "text")
        .map((e) => e.event["delta"])
        .join("");

    // Every envelope carries a sessionId, and the two sessions' replies are
    // correctly separated on the SAME connection.
    expect(envs.every((e) => typeof e.session === "string" && e.session.length > 0)).toBe(true);
    expect(textFor(a)).toContain("echo: hello");
    expect(textFor(b)).toContain("echo: world");
  });

  it("replays buffered events after a reconnect via Last-Event-ID", async () => {
    const a = await createSession("A");
    const stream = "tab-stream-2";

    const first = await fetch(`${base}/api/chat/stream?stream=${stream}&token=${token}`);
    expect(first.status).toBe(200);
    expect((await subscribe(stream, a)).status).toBe(200);
    await send(a, "persist me");

    // Drain the first connection to end-of-turn, remembering the ids seen.
    const firstEnvs = await readEnvelopes(first, (es) => es.some((e) => e.session === a && e.event["type"] === "done"));
    expect(firstEnvs.length).toBeGreaterThan(0);
    expect(firstEnvs.every((e) => typeof e.id === "number")).toBe(true);

    // Reconnect the SAME stream id with Last-Event-ID: 0 (simulating a dropped
    // connection that lost everything). The server replays all buffered frames.
    const again = await fetch(`${base}/api/chat/stream?stream=${stream}&token=${token}`, {
      headers: { "Last-Event-ID": "0" },
    });
    expect(again.status).toBe(200);
    const replay = await readEnvelopes(again, (es) => es.some((e) => e.session === a && e.event["type"] === "done"));
    const replayedText = replay
      .filter((e) => e.session === a && e.event["type"] === "text")
      .map((e) => e.event["delta"])
      .join("");
    expect(replayedText).toContain("echo: persist me");
  });

  it("answers a reconnect to a stream it no longer knows with a `resync` event", async () => {
    // As after a server restart: the client's EventSource reconnects carrying a
    // Last-Event-ID the (new) server has no buffer for.
    const res = await fetch(`${base}/api/chat/stream?stream=lost-stream&token=${token}`, {
      headers: { "Last-Event-ID": "9" },
    });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const deadline = Date.now() + 3000;
    while (!text.includes("event: resync") && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    await reader.cancel();
    expect(text).toContain("event: resync");
  });
});
