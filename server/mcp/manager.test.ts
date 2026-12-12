/**
 * server/mcp/manager.test.ts — phase 3 item 8: the MCP manager behind
 * Settings > MCP.
 *
 * Proves: CRUD with validation (stdio needs a program that is not a shell;
 * http needs an http(s) URL; the archived Google Drive server is refused);
 * every env / header value lands in the 0600 secrets store as a `secret://`
 * ref and NEVER in mcp-servers.json or any public view; an edit can keep,
 * replace or remove a value; delete drops the refs; presets are created
 * disabled, ship the documented launch lines, and enable is refused until
 * their required fields are filled; `test` = connect + list tools with a
 * timeout, over stdio (the fixture server, with the ref resolved into its
 * env) and streamable HTTP (a local SDK server that sees the resolved
 * header); enable registers `mcp__<id>__<tool>` tools, disable / remove
 * unregisters them; `resolved()` returns clear values only for the CLI
 * engine's temp config. No preset server (npx / uvx) is ever launched.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { Server as McpSdkServer } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { McpManager, McpError } from "./manager.js";
import { MCP_PRESETS } from "./presets.js";
import { readSecretRefs, setProviderApiKey, readSecrets } from "../secrets.js";
import { ToolRegistry } from "../tools/registry.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(here, "__fixtures__", "echo-server.mjs");
const SECRET = "fixture-secret-value-7f3a9";

let home: string;
let mgr: McpManager;
let registry: ToolRegistry;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-mcp-mgr-"));
  registry = new ToolRegistry();
  mgr = new McpManager({
    file: path.join(home, "mcp-servers.json"),
    secretsFile: path.join(home, "secrets.json"),
    registry,
    log: () => {},
    testTimeoutMs: 8000,
  });
});
afterEach(async () => {
  await mgr.closeAll();
  fs.rmSync(home, { recursive: true, force: true });
});

const echoInput = (extra: Record<string, unknown> = {}) => ({
  id: "echo",
  name: "Echo fixture",
  transport: "stdio" as const,
  command: process.execPath,
  args: [fixture],
  env: { FIXTURE_TOKEN: SECRET },
  ...extra,
});

describe("validation", () => {
  it("refuses bad ids, shells, missing command, bad urls and the archived gdrive server", () => {
    expect(() => mgr.create({ ...echoInput(), id: "Bad__Id" })).toThrow(McpError);
    expect(() => mgr.create({ ...echoInput(), command: "bash", args: ["-c", "echo hi"] })).toThrow(/shell|cannot/);
    expect(() => mgr.create({ ...echoInput(), command: "sudo" })).toThrow(McpError);
    expect(() => mgr.create({ ...echoInput(), command: undefined })).toThrow(/command/);
    expect(() => mgr.create({ id: "web", name: "Web", transport: "http", url: "ftp://example.invalid/mcp" })).toThrow(/http/);
    expect(() => mgr.create({ id: "web", name: "Web", transport: "http" })).toThrow(/url/);
    expect(() => mgr.create({ ...echoInput(), id: "gd", command: "npx", args: ["-y", "@modelcontextprotocol/server-gdrive"] })).toThrow(/archived/);
    expect(() => mgr.create({ ...echoInput(), env: { "BAD-KEY": "x" } })).toThrow(McpError);
  });

  it("a duplicate id is a conflict", () => {
    mgr.create(echoInput());
    try {
      mgr.create(echoInput());
      throw new Error("expected a conflict");
    } catch (err) {
      expect((err as McpError).status).toBe(409);
    }
  });
});

describe("secret refs", () => {
  it("values go to the 0600 secrets store as secret:// refs and never to the server file or a public view", () => {
    const pub = mgr.create(echoInput({ headers: {} }));
    expect(pub.envKeys).toEqual(["FIXTURE_TOKEN"]);
    expect(pub.enabled).toBe(false);
    expect(JSON.stringify(pub)).not.toContain(SECRET);
    expect(JSON.stringify(mgr.list())).not.toContain(SECRET);

    const onDisk = fs.readFileSync(path.join(home, "mcp-servers.json"), "utf8");
    expect(onDisk).not.toContain(SECRET);
    expect(onDisk).toContain("secret://mcp/echo/env/FIXTURE_TOKEN");

    const refs = readSecretRefs(path.join(home, "secrets.json"));
    expect(refs["secret://mcp/echo/env/FIXTURE_TOKEN"]).toBe(SECRET);
    if (process.platform !== "win32") expect(fs.statSync(path.join(home, "secrets.json")).mode & 0o777).toBe(0o600); // NTFS has no POSIX mode bits
  });

  it("provider key writes keep the MCP refs, and MCP writes keep provider keys", () => {
    const secretsFile = path.join(home, "secrets.json");
    setProviderApiKey(secretsFile, "anthropic", "sk-provider");
    mgr.create(echoInput());
    setProviderApiKey(secretsFile, "openai", "sk-other");
    expect(readSecretRefs(secretsFile)["secret://mcp/echo/env/FIXTURE_TOKEN"]).toBe(SECRET);
    expect(readSecrets(secretsFile)).toEqual({ anthropic: { apiKey: "sk-provider" }, openai: { apiKey: "sk-other" } });
  });

  it("edit keeps an omitted / masked value, replaces a new one, removes a null one; delete drops the refs", () => {
    mgr.create(echoInput({ env: { A: "one", B: "two", C: "three" } }));
    const pub = mgr.update("echo", { env: { A: "__VAULT_SECRET_SET__", B: "two-v2", C: null } });
    expect(pub.envKeys).toEqual(["A", "B"]);
    const refs = readSecretRefs(path.join(home, "secrets.json"));
    expect(refs["secret://mcp/echo/env/A"]).toBe("one");
    expect(refs["secret://mcp/echo/env/B"]).toBe("two-v2");
    expect(refs["secret://mcp/echo/env/C"]).toBeUndefined();
    // An update that does not mention env keeps every value.
    mgr.update("echo", { name: "Renamed" });
    expect(mgr.get("echo")!.envKeys).toEqual(["A", "B"]);

    expect(mgr.remove("echo")).toBe(true);
    expect(Object.keys(readSecretRefs(path.join(home, "secrets.json"))).filter((k) => k.startsWith("secret://mcp/echo/"))).toEqual([]);
  });

  it("a value that looks like a ref to ANOTHER entry is stored as a literal, never followed", () => {
    mgr.create(echoInput({ id: "one", env: { K: "real" } }));
    mgr.create(echoInput({ id: "two", env: { K: "secret://mcp/one/env/K" } }));
    const resolved = mgr.resolved({ ids: ["two"] });
    expect(resolved[0]!.env).toEqual({ K: "secret://mcp/one/env/K" });
  });
});

describe("presets", () => {
  it("ship the documented launch lines, licences and docs, and never the archived gdrive server", () => {
    const byId = Object.fromEntries(MCP_PRESETS.map((p) => [p.id, p]));
    // Fix round F1 (n2): exact launch lines, now version-pinned.
    expect([byId["ms365-outlook"]!.command, ...byId["ms365-outlook"]!.args]).toEqual(["npx", "-y", "@softeria/ms-365-mcp-server@0.159.1", "--preset", "outlook", "--read-only"]);
    expect([byId["google-workspace"]!.command, ...byId["google-workspace"]!.args]).toEqual(["uvx", "--from", "workspace-mcp==2.0.1", "workspace-mcp", "--tools", "drive", "docs", "sheets", "--read-only"]);
    expect([byId["ms365-outlook-full"]!.command, ...byId["ms365-outlook-full"]!.args]).toEqual(["npx", "-y", "@softeria/ms-365-mcp-server@0.159.1", "--preset", "outlook"]);
    expect([byId["google"]!.command, ...byId["google"]!.args]).toEqual(["uvx", "--from", "workspace-mcp==2.0.1", "workspace-mcp", "--transport", "stdio"]);
    expect([byId["aws-account"]!.command, ...byId["aws-account"]!.args]).toEqual(["uvx", "awslabs.aws-api-mcp-server@1.5.6"]);
    const aws = Object.fromEntries(byId["aws-account"]!.env.map((f) => [f.key, f]));
    expect(aws["READ_OPERATIONS_ONLY"]?.default).toBe("true");
    expect(aws["REQUIRE_MUTATION_CONSENT"]?.default).toBe("true");
    expect(aws["AWS_REGION"]?.required).toBe(true);
    expect(aws["AWS_API_MCP_PROFILE_NAME"]).toBeDefined();
    const g = Object.fromEntries(byId["google-workspace"]!.env.map((f) => [f.key, f]));
    expect(g["GOOGLE_OAUTH_CLIENT_ID"]?.required).toBe(true);
    expect(g["GOOGLE_OAUTH_CLIENT_SECRET"]?.required).toBe(true);
    expect(byId["ms365-outlook"]!.env.every((f) => !f.required)).toBe(true);
    expect(byId["ms365-outlook"]!.setupNote).toMatch(/--login/);
    for (const p of MCP_PRESETS) {
      expect(p.licence).toBeTruthy();
      expect(p.docsUrl).toMatch(/^https:\/\//);
      expect(JSON.stringify(p)).not.toContain("server-gdrive");
    }
  });

  it("a preset is created DISABLED with defaults applied, and enable is refused until required fields are filled", async () => {
    const pub = mgr.createFromPreset("google-workspace", {});
    expect(pub).toMatchObject({ id: "google-workspace", enabled: false, preset: "google-workspace" });
    expect(pub.missing).toEqual(["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET"]);
    await expect(mgr.setEnabled("google-workspace", true)).rejects.toThrow(/GOOGLE_OAUTH_CLIENT_ID/);
    expect(mgr.get("google-workspace")!.enabled).toBe(false);

    const aws = mgr.createFromPreset("aws-account", { id: "my-aws", env: { AWS_REGION: "eu-west-1" } });
    expect(aws.envKeys.sort()).toEqual(["AWS_REGION", "READ_OPERATIONS_ONLY", "REQUIRE_MUTATION_CONSENT"]);
    expect(aws.missing).toEqual(["AWS_API_MCP_PROFILE_NAME"]);
    const refs = readSecretRefs(path.join(home, "secrets.json"));
    expect(refs["secret://mcp/my-aws/env/READ_OPERATIONS_ONLY"]).toBe("true");
    expect(() => mgr.createFromPreset("nope", {})).toThrow(McpError);
  });
});

describe("test + enable over stdio (fixture server)", () => {
  it("test connects, lists tools and closes; nothing is registered", async () => {
    mgr.create(echoInput());
    const r = await mgr.test("echo");
    expect(r.ok, r.error).toBe(true);
    expect(r.tools!.map((t) => t.name).sort()).toEqual(["echo", "read_env"]);
    expect(registry.names()).toEqual([]);
  });

  it("a server that never answers fails its test on the timeout", async () => {
    const slow = new McpManager({ file: path.join(home, "s.json"), secretsFile: path.join(home, "secrets.json"), registry, log: () => {}, testTimeoutMs: 400 });
    slow.create({ id: "silent", name: "Silent", transport: "stdio", command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"] });
    const r = await slow.test("silent");
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/timed out/);
    await slow.closeAll();
  });

  it("a failed spawn reports an error, not a crash", async () => {
    mgr.create({ id: "missing", name: "Missing", transport: "stdio", command: "/nonexistent/definitely-not-here" });
    const r = await mgr.test("missing");
    expect(r.ok).toBe(false);
    expect(r.error).toBeTruthy();
  });

  it("enable registers namespaced tools with the ref resolved into the child env; disable and remove unregister", async () => {
    mgr.create(echoInput());
    const pub = await mgr.setEnabled("echo", true);
    expect(pub.status.connected).toBe(true);
    expect(registry.has("mcp__echo__echo")).toBe(true);
    const out = await registry.get("mcp__echo__read_env")!.run({ name: "FIXTURE_TOKEN" }, {} as never);
    expect(out.result).toBe(SECRET);
    // The status never carries the value either.
    expect(JSON.stringify(mgr.list())).not.toContain(SECRET);

    await mgr.setEnabled("echo", false);
    expect(registry.has("mcp__echo__echo")).toBe(false);
    await mgr.setEnabled("echo", true);
    expect(registry.has("mcp__echo__echo")).toBe(true);
    mgr.remove("echo");
    await new Promise((r) => setTimeout(r, 50));
    expect(registry.has("mcp__echo__echo")).toBe(false);
  });

  it("connectEnabled connects every enabled server at boot", async () => {
    mgr.create(echoInput());
    await mgr.setEnabled("echo", true);
    await mgr.closeAll();
    expect(registry.has("mcp__echo__echo")).toBe(false);
    const fresh = new McpManager({ file: path.join(home, "mcp-servers.json"), secretsFile: path.join(home, "secrets.json"), registry, log: () => {} });
    await fresh.connectEnabled();
    expect(registry.has("mcp__echo__echo")).toBe(true);
    await fresh.closeAll();
  });
});

describe("streamable HTTP", () => {
  it("test connects with the resolved header and lists tools", async () => {
    let seenAuth: string | undefined;
    const httpServer = http.createServer(async (req, res) => {
      seenAuth = req.headers["authorization"];
      const sdk = new McpSdkServer({ name: "http-fixture", version: "0.0.1" }, { capabilities: { tools: {} } });
      sdk.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: "ping", description: "pong", inputSchema: { type: "object" } }] }));
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on("close", () => void transport.close());
      await sdk.connect(transport);
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => void transport.handleRequest(req, res, body ? JSON.parse(body) : undefined));
    });
    await new Promise<void>((r) => httpServer.listen(0, "127.0.0.1", () => r()));
    const port = (httpServer.address() as AddressInfo).port;
    try {
      mgr.create({ id: "web", name: "Web", transport: "http", url: `http://127.0.0.1:${port}/mcp`, headers: { Authorization: `Bearer ${SECRET}` } });
      expect(JSON.stringify(mgr.list())).not.toContain(SECRET);
      expect(mgr.get("web")!.headerKeys).toEqual(["Authorization"]);
      const r = await mgr.test("web");
      expect(r.ok, r.error).toBe(true);
      expect(r.tools!.map((t) => t.name)).toEqual(["ping"]);
      expect(seenAuth).toBe(`Bearer ${SECRET}`);
    } finally {
      await new Promise<void>((r) => httpServer.close(() => r()));
    }
  });
});

describe("resolved servers for CLI engines", () => {
  it("returns clear values for the requested enabled servers only", async () => {
    mgr.create(echoInput());
    mgr.create(echoInput({ id: "other", env: { X: "y" } }));
    expect(mgr.resolved({ enabledOnly: true })).toEqual([]);
    await mgr.setEnabled("echo", true);
    const r = mgr.resolved({ enabledOnly: true });
    expect(r.map((s) => s.id)).toEqual(["echo"]);
    expect(r[0]!.env).toEqual({ FIXTURE_TOKEN: SECRET });
    expect(mgr.resolved({ enabledOnly: true, buildsOnly: true })).toEqual([]);
  });
});
