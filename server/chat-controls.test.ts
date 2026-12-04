import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp, type AppContext } from "./index.js";
import { ConfigSchema } from "../shared/types.js";
import { studioPaths } from "./config.js";
import { BUILTIN_AGENTS, saveUserAgent } from "./agents/loader.js";
import type { Provider } from "./providers/base.js";

let home: string;
let ctx: AppContext;
let server: Server;
let base: string;
let started: Promise<void>;
let markStarted: () => void;
let aborted: Promise<void>;
let markAborted: () => void;
let providerCalls: number;
beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-chat-control-"));
  started = new Promise((resolve) => { markStarted = resolve; });
  aborted = new Promise((resolve) => { markAborted = resolve; });
  providerCalls = 0;
  const provider: Provider = {
    name: "fixture",
    async listModels() { return [{ id: "fixture-model", provider: "fixture" }]; },
    async *stream(req) {
      providerCalls++;
      markStarted();
      await new Promise<void>((resolve) => {
        if (req.signal?.aborted) { markAborted(); resolve(); }
        else req.signal?.addEventListener("abort", () => { markAborted(); resolve(); }, { once: true });
      });
      yield { type: "done" };
    },
  };
  ctx = createApp({
    config: ConfigSchema.parse({ providers: { fixture: { type: "mock" }, external: { type: "cli", cli: "codex" } }, defaultProvider: "fixture", defaultModel: "fixture-model", workspaceRoots: [home] }),
    paths: studioPaths(home), kiroAgentsDir: null, userHome: home, historyHome: home, providerFactory: () => provider,
  });
  await ctx.pluginsReady;
  server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  await ctx.close?.();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(home, { recursive: true, force: true });
});
function post(route: string, body: unknown) {
  return fetch(base + "/api" + route, { method: "POST", headers: { "content-type": "application/json", "x-vault-token": ctx.token }, body: JSON.stringify(body) });
}

describe("chat control boundary", () => {
  it("refuses delegated external CLIs before running tools outside the parent's ceiling", async () => {
    saveUserAgent(studioPaths(home).agentsDir, { ...BUILTIN_AGENTS[0]!, name: "external-reader", provider: "external", model: "fixture-model" });
    const result = await ctx.toolCtx.spawnSubagent!("external-reader", "Read only", { parent: BUILTIN_AGENTS[0]!, approvalMode: "ask" });
    expect(result).toMatch(/refused.*external agent CLI/);
    expect(providerCalls).toBe(0);
  });
  it("registers disconnected communications behind authentication with no send operation", async () => {
    expect((await fetch(base + "/api/communications/status")).status).toBe(401);
    const status = await fetch(base + "/api/communications/status", { headers: { "x-vault-token": ctx.token } });
    expect(status.status).toBe(200);
    expect(await status.json()).toMatchObject({ configured: false, sources: [] });
    const inbox = await fetch(base + "/api/communications/inbox", { headers: { "x-vault-token": ctx.token } });
    expect(inbox.status).toBe(404);
    expect((await post("/communications/send", { text: "never send" })).status).toBe(404);
    expect(providerCalls).toBe(0);
  });
  it("serves the optional email outbox behind authentication, and it is off until a send tool is saved", async () => {
    const auth = { headers: { "x-vault-token": ctx.token } };
    expect((await fetch(base + "/api/communications/outbox")).status).toBe(401);
    expect((await fetch(base + "/api/communications/sends")).status).toBe(401);
    expect((await fetch(base + "/api/communications/outbox", auth)).status).toBe(200);
    const sends = await fetch(base + "/api/communications/sends", auth);
    expect(sends.status).toBe(200);
    expect(await sends.json()).toEqual({ pending: [] });
    const ask = await post("/communications/drafts/0123456789abcdef/send", { to: "someone@example.com" });
    expect(ask.status).toBe(400);
    expect(((await ask.json()) as { error: string }).error).toMatch(/no send tool is set/);
    expect(providerCalls).toBe(0);
  });


  it("cancels the actual provider run, rejects concurrent sends and permits a later send", async () => {
    const session = ctx.sessions.create().id;
    expect((await post("/chat/send", { session, content: "Wait for cancellation" })).status).toBe(200);
    await started;
    expect((await post("/chat/send", { session, content: "Do not interleave" })).status).toBe(409);
    expect(providerCalls).toBe(1);
    expect((await post("/chat/cancel", { session })).status).toBe(200);
    await aborted;
    expect((await post("/chat/cancel", { session })).status).toBe(200);
    expect((await post("/chat/send", { session, content: "New run" })).status).toBe(200);
  });

  it("rejects malformed session IDs at HTTP and store boundaries", async () => {
    expect((await post("/sessions", { id: "../outside" })).status).toBe(400);
    expect((await post("/chat/cancel", { session: "../outside" })).status).toBe(400);
    const response = await fetch(base + "/api/sessions/" + encodeURIComponent("../outside"), { headers: { "x-vault-token": ctx.token } });
    expect(response.status).toBe(400);
    expect(fs.existsSync(path.join(home, "outside.jsonl"))).toBe(false);
  });

  it("never creates an unknown session through chat/send", async () => {
    expect((await post("/chat/send", { session: "unknown", content: "x" })).status).toBe(404);
    expect(ctx.sessions.list()).toEqual([]);
    expect(providerCalls).toBe(0);
  });

  it("rejects an invalid approval mode before calling a provider", async () => {
    const session = ctx.sessions.create().id;
    expect((await post("/chat/send", { session, content: "x", approvalMode: "anything" })).status).toBe(400);
    expect(providerCalls).toBe(0);
  });

  it("closes the app-owned SQLite handle and stops an active chat", async () => {
    ctx.toolCtx.memory!.add({ text: "owned lifecycle fixture", source: "user" });
    const session = ctx.sessions.create().id;
    await post("/chat/send", { session, content: "Wait" });
    await started;
    expect(ctx.close).toBeTypeOf("function");
    await ctx.close();
    await aborted;
    fs.renameSync(path.join(home, "memory.db"), path.join(home, "closed-memory.db"));
    await ctx.close();
  });
});
