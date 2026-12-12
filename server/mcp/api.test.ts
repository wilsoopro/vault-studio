/**
 * server/mcp/api.test.ts — the Settings > MCP HTTP surface over the built app:
 * every route needs the token; create / list / update / delete / preset /
 * test / enable work; NO response (including /api/config) ever carries an
 * env or header value in clear; a preset's enable is refused (400) until its
 * required fields are filled. Uses the fixture stdio server only.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createApp, type AppContext } from "../index.js";
import { studioPaths } from "../config.js";
import { ConfigSchema } from "../../shared/types.js";
import { DEFAULT_AGENT_NAME } from "../agents/loader.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(here, "__fixtures__", "echo-server.mjs");
const SECRET = "api-secret-value-91b2c";

let home: string;
let server: Server;
let base: string;
let app: AppContext;

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-mcp-api-"));
  const config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", workspaceRoots: [home] });
  app = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, cliBaseEnv: { PATH: "" } });
  server = app.app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  await app.mcp.closeAll();
  await new Promise<void>((r) => server.close(() => r()));
  fs.rmSync(home, { recursive: true, force: true });
});

async function call(method: string, p: string, body?: unknown, auth = true) {
  const res = await fetch(`${base}/api${p}`, {
    method,
    headers: { "content-type": "application/json", ...(auth ? { "x-vault-token": app.token } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, text, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
}

const echo = { id: "echo", name: "Echo", transport: "stdio", command: process.execPath, args: [fixture], env: { FIXTURE_TOKEN: SECRET } };

describe("mcp api", () => {
  it("every route requires the token", async () => {
    for (const [m, p] of [
      ["GET", "/mcp/servers"],
      ["POST", "/mcp/servers"],
      ["GET", "/mcp/presets"],
      ["POST", "/mcp/presets/aws-account"],
      ["PUT", "/mcp/servers/x"],
      ["DELETE", "/mcp/servers/x"],
      ["POST", "/mcp/servers/x/test"],
      ["POST", "/mcp/servers/x/enable"],
      ["POST", "/mcp/servers/x/connect"],
    ] as const) {
      expect((await call(m, p, m === "GET" || m === "DELETE" ? undefined : {}, false)).status, `${m} ${p}`).toBe(401);
    }
  });

  it("CRUD never returns a value in clear", async () => {
    const created = await call("POST", "/mcp/servers", echo);
    expect(created.status).toBe(201);
    expect(created.text).not.toContain(SECRET);
    expect((created.body.server as { envKeys: string[] }).envKeys).toEqual(["FIXTURE_TOKEN"]);

    const list = await call("GET", "/mcp/servers");
    expect(list.text).not.toContain(SECRET);
    expect((list.body.servers as unknown[]).length).toBe(1);
    expect((await call("GET", "/config")).text).not.toContain(SECRET);

    const bad = await call("POST", "/mcp/servers", { ...echo, id: "x2", command: "sh", args: ["-c", "true"] });
    expect(bad.status).toBe(400);
    expect((await call("POST", "/mcp/servers", echo)).status).toBe(409);

    const upd = await call("PUT", "/mcp/servers/echo", { name: "Echo 2", env: { FIXTURE_TOKEN: "rotated-value-55" } });
    expect(upd.status).toBe(200);
    expect(upd.text).not.toContain("rotated-value-55");
    expect((await call("PUT", "/mcp/servers/nope", { name: "x" })).status).toBe(404);

    expect((await call("DELETE", "/mcp/servers/echo")).status).toBe(200);
    expect((await call("DELETE", "/mcp/servers/echo")).status).toBe(404);
  });

  it("test and enable over the fixture server; the agent allow list then sees its tools", async () => {
    await call("POST", "/mcp/servers", echo);
    const t = await call("POST", "/mcp/servers/echo/test");
    expect(t.status).toBe(200);
    expect(t.body).toMatchObject({ ok: true });
    expect((t.body.tools as { name: string }[]).map((x) => x.name).sort()).toEqual(["echo", "read_env"]);
    expect(t.text).not.toContain(SECRET);

    const en = await call("POST", "/mcp/servers/echo/enable", { enabled: true });
    expect(en.status).toBe(200);
    expect((en.body.server as { status: { connected: boolean; tools: string[] } }).status).toMatchObject({ connected: true });
    expect(app.registry.has("mcp__echo__echo")).toBe(true);
    expect((await call("POST", "/mcp/servers/echo/enable", { enabled: "yes" })).status).toBe(400);
    await call("POST", "/mcp/servers/echo/enable", { enabled: false });
    expect(app.registry.has("mcp__echo__echo")).toBe(false);
  });

  it("presets: listed with licence + docs, created disabled, enable refused until required fields are set", async () => {
    const presets = await call("GET", "/mcp/presets");
    const ids = (presets.body.presets as { id: string; licence: string }[]).map((p) => p.id);
    // The built-in public list.
    expect(ids).toEqual(["ms365-outlook", "ms365-outlook-full", "google-workspace", "google", "aws-account", "github", "slack"]);

    const made = await call("POST", "/mcp/presets/google-workspace", { env: { GOOGLE_OAUTH_CLIENT_ID: "client-id-x" } });
    expect(made.status).toBe(201);
    expect(made.text).not.toContain("client-id-x");
    expect(made.body.server).toMatchObject({ enabled: false, missing: ["GOOGLE_OAUTH_CLIENT_SECRET"] });

    const refused = await call("POST", "/mcp/servers/google-workspace/enable", { enabled: true });
    expect(refused.status).toBe(400);
    expect(String(refused.body.error)).toMatch(/GOOGLE_OAUTH_CLIENT_SECRET/);
    expect((await call("POST", "/mcp/presets/does-not-exist", {})).status).toBe(404);
  });
});

describe("mcp api: connect (test first, switch on only if it passes)", () => {
  type ConnectBody = { enabled: boolean; test: { ok: boolean; error?: string }; server: { enabled: boolean; status: { connected: boolean } } };
  // Starts, then exits at once: the test can never pass.
  const broken = { id: "broken", name: "Broken", transport: "stdio", command: process.execPath, args: [path.join(here, "__fixtures__", "no-such-server.mjs")] };
  const isEnabled = async (serverId: string): Promise<boolean> => {
    const list = await call("GET", "/mcp/servers");
    return (list.body.servers as { id: string; enabled: boolean }[]).find((s) => s.id === serverId)!.enabled;
  };

  it("a passing test switches the server on and registers its tools", async () => {
    await call("POST", "/mcp/servers", echo);
    const res = await call("POST", "/mcp/servers/echo/connect", {});
    expect(res.status).toBe(200);
    const out = res.body as unknown as ConnectBody;
    expect(out.test.ok).toBe(true);
    expect(out.enabled).toBe(true);
    expect(out.server).toMatchObject({ enabled: true, status: { connected: true } });
    expect(app.registry.has("mcp__echo__echo")).toBe(true);
    expect(res.text).not.toContain(SECRET);
  });

  it("never switches on a server whose test failed", async () => {
    await call("POST", "/mcp/servers", broken);
    const res = await call("POST", "/mcp/servers/broken/connect", { defaultAgent: true });
    expect(res.status).toBe(200);
    const out = res.body as unknown as ConnectBody;
    expect(out.test.ok).toBe(false);
    expect(out.test.error).toBeTruthy();
    expect(out.enabled).toBe(false);
    expect(out.server.enabled).toBe(false);
    expect(await isEnabled("broken")).toBe(false);
    expect(fs.readFileSync(studioPaths(home).mcpServersJson, "utf8")).not.toMatch(/"enabled":\s*true/);
  });

  const usedBy = async (serverId: string): Promise<string[] | undefined> => {
    const list = await call("GET", "/mcp/servers");
    return (list.body.servers as { id: string; usedBy?: string[] }[]).find((s) => s.id === serverId)!.usedBy;
  };

  it("defaultAgent on a passing connect adds the server to the default agent's allow list", async () => {
    await call("POST", "/mcp/servers", echo);
    expect(await usedBy("echo")).toEqual([]);
    const res = await call("POST", "/mcp/servers/echo/connect", { defaultAgent: true });
    expect((res.body as unknown as ConnectBody).enabled).toBe(true);
    expect((res.body.server as { usedBy?: string[] }).usedBy).toEqual([DEFAULT_AGENT_NAME]);
    expect(await usedBy("echo")).toEqual([DEFAULT_AGENT_NAME]);
  });

  it("a passing connect without defaultAgent leaves the allow list alone", async () => {
    await call("POST", "/mcp/servers", echo);
    const res = await call("POST", "/mcp/servers/echo/connect", {});
    expect((res.body as unknown as ConnectBody).enabled).toBe(true);
    expect(await usedBy("echo")).toEqual([]);
  });

  it("defaultAgent on a failing connect leaves the allow list untouched", async () => {
    await call("POST", "/mcp/servers", broken);
    const res = await call("POST", "/mcp/servers/broken/connect", { defaultAgent: true });
    expect((res.body as unknown as ConnectBody).enabled).toBe(false);
    expect((res.body.server as { usedBy?: string[] }).usedBy).toEqual([]);
    expect(await usedBy("broken")).toEqual([]);
  });

  it("a failed test switches off a server that was on", async () => {
    await call("POST", "/mcp/servers", broken);
    // Switched on by hand: the connection fails, but the server stays marked on.
    await call("POST", "/mcp/servers/broken/enable", { enabled: true });
    expect(await isEnabled("broken")).toBe(true);
    const res = await call("POST", "/mcp/servers/broken/connect", {});
    expect((res.body as unknown as ConnectBody).enabled).toBe(false);
    expect(await isEnabled("broken")).toBe(false);
  });

  it("refuses a server that still needs a value, an unknown server and a bad body", async () => {
    await call("POST", "/mcp/presets/google-workspace", { env: { GOOGLE_OAUTH_CLIENT_ID: "client-id-x" } });
    const refused = await call("POST", "/mcp/servers/google-workspace/connect", {});
    expect(refused.status).toBe(400);
    expect(String(refused.body.error)).toMatch(/GOOGLE_OAUTH_CLIENT_SECRET/);
    expect(await isEnabled("google-workspace")).toBe(false);
    expect((await call("POST", "/mcp/servers/nope/connect", {})).status).toBe(404);
    expect((await call("POST", "/mcp/servers/google-workspace/connect", { enabled: true })).status).toBe(400);
  });
});
