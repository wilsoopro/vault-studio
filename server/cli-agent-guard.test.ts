/** Fail-closed: a tool-restricted agent is refused on an external agent CLI provider. */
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
let providerCalls: number;
beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-cli-guard-"));
  providerCalls = 0;
  const provider: Provider = {
    name: "fixture",
    async listModels() { return [{ id: "fixture-model", provider: "fixture" }]; },
    async *stream() { providerCalls++; yield { type: "text", delta: "ok" }; yield { type: "done" }; },
  };
  ctx = createApp({
    config: ConfigSchema.parse({ providers: { fixture: { type: "mock" }, external: { type: "cli", cli: "codex" } }, defaultProvider: "fixture", defaultModel: "fixture-model", workspaceRoots: [home] }),
    paths: studioPaths(home), kiroAgentsDir: null, userHome: home, historyHome: home, providerFactory: () => provider,
  });
  await ctx.pluginsReady;
  server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const dir = studioPaths(home).agentsDir;
  const { tools: _t, mcpServers: _m, ...open } = BUILTIN_AGENTS[0]!;
  saveUserAgent(dir, { ...open, name: "unrestricted" });
  saveUserAgent(dir, { ...open, name: "mcp-restricted", mcpServers: ["only-this"] });
});
afterEach(async () => {
  await ctx.close?.();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(home, { recursive: true, force: true });
});
async function send(agent: string, provider: string) {
  const session = ctx.sessions.create().id;
  const r = await fetch(base + "/api/chat/send", { method: "POST", headers: { "content-type": "application/json", "x-vault-token": ctx.token }, body: JSON.stringify({ session, content: "hi", agent, provider }) });
  return { status: r.status, body: await r.text() };
}
const settle = () => new Promise((r) => setTimeout(r, 300));

describe("CLI provider vs restricted agents", () => {
  it("refuses a built-in agent with a tools list on a CLI provider; provider never runs", async () => {
    const r = await send("general", "external");
    expect(r.status).toBe(400);
    expect(r.body).toMatch(/controls its own tools/);
    await settle();
    expect(providerCalls).toBe(0);
  });
  it("refuses an MCP-restricted agent on a CLI provider", async () => {
    expect((await send("mcp-restricted", "external")).status).toBe(400);
  });
  it("negative control: restricted agent on a non-CLI provider still runs", async () => {
    expect((await send("general", "fixture")).status).toBe(200);
    await settle();
    expect(providerCalls).toBe(1);
  });
  it("negative control: an unrestricted agent is not blocked by the guard on a CLI provider", async () => {
    const r = await send("unrestricted", "external");
    expect(r.body).not.toMatch(/controls its own tools/);
  });
});
