/**
 * server/providers/cli/api.test.ts — Settings > Providers CLI routes: list
 * each CLI with installed / version / login state / the CLI's own login hint /
 * engine toggle; save a binary override and the engine toggle (persisted,
 * applied in place); refuse anything that is not a plain program path, and
 * refuse ANY other field — the app never accepts a login, token or key for
 * these CLIs.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { ConfigSchema, type CliStatus, type Config } from "../../../shared/types.js";
import { createCli } from "./api.js";
import { makeFakeBins, FAKE_ENV_PASSTHROUGH, type FakeBins } from "./testing.js";

let fake: FakeBins;
let server: Server;
let base: string;
let config: Config;
const persisted: Config["cliTools"][] = [];
let cli: ReturnType<typeof createCli>;

beforeAll(async () => {
  fake = makeFakeBins();
  config = ConfigSchema.parse({
    cliTools: { claude: { binaryPath: fake.bin("claude") }, kiro: { binaryPath: fake.bin("kiro") } },
  });
  cli = createCli({
    config,
    persist: (t) => persisted.push(structuredClone(t)),
    // No real CLIs on PATH for this test: only the overrides resolve.
    baseEnv: { ...fake.env(), PATH: path.join(fake.dir, "empty") },
    envPassthrough: FAKE_ENV_PASSTHROUGH,
  });
  const app = express();
  app.use(express.json());
  const api = express.Router();
  cli.registerApiRoutes(api);
  app.use("/api", api);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  fake.cleanup();
});

const post = (id: string, body: unknown) =>
  fetch(`${base}/api/cli/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("CLI settings API", () => {
  it("GET /cli lists all four CLIs with install, version, login state and login hint", async () => {
    const res = await fetch(`${base}/api/cli`);
    expect(res.status).toBe(200);
    const { clis } = (await res.json()) as { clis: CliStatus[] };
    expect(clis.map((c) => c.id)).toEqual(["claude", "antigravity", "codex", "kiro"]);
    const byId = Object.fromEntries(clis.map((c) => [c.id, c]));
    expect(byId.claude).toMatchObject({ installed: true, auth: "ok", engineEnabled: false });
    expect(byId.kiro).toMatchObject({ installed: true, version: "kiro-cli 2.28.0" });
    expect(byId.antigravity).toMatchObject({ installed: false });
    expect(byId.codex!.loginHint).toMatch(/codex login/);
    expect(JSON.stringify(clis)).not.toContain("user@example.invalid");
  });

  it("POST saves the engine toggle and a binary override, persisted and applied in place", async () => {
    const res = await post("antigravity", { engineEnabled: true, binaryPath: fake.bin("antigravity") });
    expect(res.status).toBe(200);
    const { cli: status } = (await res.json()) as { cli: CliStatus };
    expect(status).toMatchObject({ id: "antigravity", installed: true, engineEnabled: true });
    expect(config.cliTools.antigravity).toEqual({ engineEnabled: true, binaryPath: fake.bin("antigravity") });
    expect(persisted.at(-1)!.antigravity).toEqual({ engineEnabled: true, binaryPath: fake.bin("antigravity") });
    // The engine reads the toggle live.
    const engine = cli.engines().find((e) => e.id === "antigravity-cli")!;
    expect((await engine.preflight()).ok).toBe(true);
    // null clears the override (back to PATH lookup).
    await post("antigravity", { binaryPath: null });
    expect(config.cliTools.antigravity).toEqual({ engineEnabled: true });
  });

  it("refuses shells, relative paths, unknown CLIs and any credential-looking field", async () => {
    for (const binaryPath of ["bash", "/bin/sh", "./claude", "claude --flag", "sudo"]) {
      expect((await post("claude", { binaryPath })).status, binaryPath).toBe(400);
    }
    expect((await post("nope", { engineEnabled: true })).status).toBe(404);
    for (const field of ["token", "apiKey", "login", "password", "oauth"]) {
      const res = await post("claude", { [field]: "x" });
      expect(res.status, field).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(/never|unsupported/i);
    }
    expect(config.cliTools.claude).toEqual({ binaryPath: fake.bin("claude"), engineEnabled: false });
  });

  it("a disabled engine's preflight refuses with a Settings remedy", async () => {
    const engine = cli.engines().find((e) => e.id === "claude-code")!;
    const pf = await engine.preflight();
    expect(pf.ok).toBe(false);
    expect(pf.remedy).toMatch(/Settings/);
  });

  it("builds a chat provider for type cli", () => {
    const p = cli.provider({ type: "cli", cli: "kiro" });
    expect(p.name).toBe("cli:kiro");
    expect(() => cli.provider({ type: "cli" })).toThrow(/cli/);
  });
});

/* ---------------------------------------------- W1-B chat toggle + own config */

describe("CLI settings API: chat toggle, own config, kiro agents (W1-B)", () => {
  let srv: Server;
  let url: string;
  let cfg: Config;
  let agentsDir: string;
  const writes: { cliTools: Config["cliTools"]; providers?: Config["providers"] }[] = [];

  beforeAll(async () => {
    agentsDir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-cliapi-agents-"));
    fs.writeFileSync(path.join(agentsDir, "a.json"), JSON.stringify({ name: "gpu-coder" }));
    fs.writeFileSync(path.join(agentsDir, "b.json"), JSON.stringify({ name: "alpha" }));
    fs.writeFileSync(path.join(agentsDir, "c.json"), JSON.stringify({ name: "vs-chat-0a1b2c" })); // one of ours: hidden
    fs.writeFileSync(path.join(agentsDir, "d.json"), JSON.stringify({ name: "Bad Name!" })); // not a valid --agent: hidden
    fs.writeFileSync(path.join(agentsDir, "e.json"), "{not json");
    cfg = ConfigSchema.parse({
      providers: { mock: { type: "mock" }, mine: { type: "cli", cli: "codex" }, antigravity: { type: "mock" } },
      defaultProvider: "mock",
      cliTools: { kiro: { binaryPath: fake.bin("kiro") } },
    });
    const c = createCli({
      config: cfg,
      persist: (cliTools, providers) => writes.push(structuredClone({ cliTools, ...(providers ? { providers } : {}) })),
      baseEnv: { ...fake.env(), PATH: path.join(fake.dir, "empty") },
      envPassthrough: FAKE_ENV_PASSTHROUGH,
      kiroAgentsDir: agentsDir,
    });
    const app = express();
    app.use(express.json());
    const api = express.Router();
    c.registerApiRoutes(api);
    app.use("/api", api);
    srv = app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => srv.once("listening", () => r()));
    url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise<void>((r) => srv.close(() => r()));
    fs.rmSync(agentsDir, { recursive: true, force: true });
  });
  const send = (id: string, body: unknown) =>
    fetch(`${url}/api/cli/${id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("a config without the new fields parses exactly as before (absent = off, nothing added)", () => {
    expect(ConfigSchema.parse({ cliTools: { claude: { engineEnabled: true } } }).cliTools.claude).toEqual({ engineEnabled: true });
    expect(ConfigSchema.parse({ providers: { x: { type: "cli", cli: "kiro" } } }).providers.x).toEqual({ type: "cli", cli: "kiro" });
    expect(ConfigSchema.safeParse({ cliTools: { kiro: { agentName: "../etc" } } }).success).toBe(false);
  });

  it("GET lists kiro's own agents (valid names only, never a generated vs-* profile) and the new flags", async () => {
    const { clis } = (await (await fetch(`${url}/api/cli`)).json()) as { clis: CliStatus[] };
    const kiro = clis.find((c) => c.id === "kiro")!;
    expect(kiro).toMatchObject({ chatEnabled: false, useOwnConfig: false, agents: ["alpha", "gpu-coder"] });
    expect(clis.find((c) => c.id === "codex")).toMatchObject({ chatProvider: "mine" });
    expect(clis.find((c) => c.id === "claude")!.agents).toBeUndefined();
  });

  it("chatEnabled on adds a managed provider (one write with cliTools); off removes it", async () => {
    let res = await send("kiro", { chatEnabled: true });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { cli: CliStatus }).cli).toMatchObject({ chatEnabled: true, chatProvider: "kiro" });
    expect(cfg.providers.kiro).toEqual({ type: "cli", cli: "kiro", managed: "cli-toggle" });
    expect(writes.at(-1)!.providers!.kiro).toEqual({ type: "cli", cli: "kiro", managed: "cli-toggle" });
    expect(writes.at(-1)!.cliTools.kiro).toMatchObject({ chatEnabled: true });
    res = await send("kiro", { chatEnabled: false });
    expect(res.status).toBe(200);
    expect(Object.hasOwn(cfg.providers, "kiro")).toBe(false);
    expect(Object.hasOwn(writes.at(-1)!.providers!, "kiro")).toBe(false);
  });

  it("never removes a provider the user added by hand, refuses a name clash and turning off the default", async () => {
    // codex is served by the hand-made "mine"; a hand-made codex entry would be left alone too.
    cfg.providers.codex = { type: "cli", cli: "codex" };
    expect((await send("codex", { chatEnabled: true })).status).toBe(200);
    expect((await send("codex", { chatEnabled: false })).status).toBe(200);
    expect(cfg.providers.codex).toEqual({ type: "cli", cli: "codex" });
    delete cfg.providers.codex;
    // "antigravity" is already a mock provider.
    const clash = await send("antigravity", { chatEnabled: true });
    expect(clash.status).toBe(409);
    expect(cfg.providers.antigravity).toEqual({ type: "mock" });
    expect(cfg.cliTools.antigravity).toBeUndefined();
    // The default provider cannot be switched off from here.
    await send("kiro", { chatEnabled: true });
    cfg.defaultProvider = "kiro";
    expect((await send("kiro", { chatEnabled: false })).status).toBe(409);
    expect(cfg.providers.kiro).toBeDefined();
    cfg.defaultProvider = "mock";
    await send("kiro", { chatEnabled: false });
  });

  it("useOwnConfig + agentName: validated, kiro-only agent, null clears", async () => {
    expect((await send("kiro", { useOwnConfig: "yes" })).status).toBe(400);
    expect((await send("kiro", { agentName: "Bad Name" })).status).toBe(400);
    expect((await send("kiro", { agentName: "x".repeat(65) })).status).toBe(400);
    expect((await send("claude", { agentName: "gpu-coder" })).status).toBe(400);
    const res = await send("kiro", { useOwnConfig: true, agentName: "gpu-coder" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { cli: CliStatus }).cli).toMatchObject({ useOwnConfig: true, agentName: "gpu-coder" });
    expect(cfg.cliTools.kiro).toMatchObject({ useOwnConfig: true, agentName: "gpu-coder" });
    await send("kiro", { agentName: null, useOwnConfig: false });
    expect(cfg.cliTools.kiro!.agentName).toBeUndefined();
    expect(cfg.cliTools.kiro!.useOwnConfig).toBe(false);
  });
});
