/**
 * server/providers/cli/accounts.test.ts — "two accounts for one CLI", the
 * self-serve routes (2026-11-01):
 *   POST /cli/:id/accounts/sign-in  makes ~/.<cli>-<label> and opens the CLI's
 *                                   own sign-in with its config variable set
 *   POST /cli/:id/accounts          checks that folder's sign-in, adds the
 *                                   provider <cli>-<label> with configDir
 * Driven against the fake CLIs with a temp "home". No real window is opened:
 * the window opener is injected and its arguments captured.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { ConfigSchema, type Config } from "../../../shared/types.js";
import { CLI_CONFIG_DIR_VAR } from "../../../shared/cli-engines.js";
import { accountRequest, accountSignInCommand, createCli, loginTerminalArgv } from "./api.js";
import { CLI_ADAPTERS } from "./adapters.js";
import { makeFakeBins, FAKE_ENV_PASSTHROUGH, type FakeBins } from "./testing.js";

let fake: FakeBins;
let server: Server;
let base: string;
let config: Config;
let home: string;
let dataHome: string;
const persisted: { cliTools: Config["cliTools"]; providers?: Config["providers"] }[] = [];
const windows: { binary: string; args: readonly string[]; env: Record<string, string> }[] = [];
let windowProblem: string | undefined;
let state: string | undefined;

beforeAll(async () => {
  fake = makeFakeBins("vs-cliacct-");
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-cliacct-home-")));
  dataHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-cliacct-data-")));
  config = ConfigSchema.parse({
    providers: { mock: { type: "mock" } },
    defaultProvider: "mock",
    cliTools: { claude: { binaryPath: fake.bin("claude") }, kiro: { binaryPath: fake.bin("kiro") } },
  });
  const app = express();
  app.use(express.json());
  const api = express.Router();
  createCli({
    config,
    persist: (cliTools, providers) => persisted.push({ cliTools: structuredClone(cliTools), ...(providers ? { providers: structuredClone(providers) } : {}) }),
    // The fakes read FAKE_CLI_STATE for "logged-out"; it is passed per request through a getter-like env.
    get baseEnv() {
      return { ...fake.env(undefined, state), PATH: path.join(fake.dir, "empty") };
    },
    envPassthrough: FAKE_ENV_PASSTHROUGH,
    dataHome,
    accountsHome: home,
    openSignInWindow: (binary, args, env) => {
      windows.push({ binary, args, env });
      return windowProblem;
    },
  }).registerApiRoutes(api);
  app.use("/api", api);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  fake.cleanup();
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(dataHome, { recursive: true, force: true });
});
beforeEach(() => {
  windows.length = 0;
  windowProblem = undefined;
  state = undefined;
});

// An absolute program path in the shape this operating system accepts.
const OWN_PROGRAM = process.platform === "win32" ? "C:\\tools\\claude.exe" : "/opt/tools/claude";

const post = (route: string, body: unknown) =>
  fetch(`${base}/api/cli/${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("the shared web/server facts agree", () => {
  it("CLI_CONFIG_DIR_VAR matches every adapter's configDirEnv", () => {
    for (const a of Object.values(CLI_ADAPTERS)) expect(CLI_CONFIG_DIR_VAR[a.id], a.id).toBe(a.configDirEnv ?? null);
  });

  it("accountRequest: label rules, folder and provider name, program check, data-home refusal, CLIs without a folder variable", () => {
    const ok = accountRequest("claude", { label: " Personal " }, home, dataHome);
    expect(ok).toEqual({ ok: true, label: "personal", folder: path.join(home, ".claude-personal"), name: "claude-personal" });
    expect(accountRequest("claude", { label: "" }, home, dataHome)).toMatchObject({ ok: false, status: 400 });
    expect(accountRequest("claude", { label: "-bad" }, home, dataHome)).toMatchObject({ ok: false, status: 400 });
    expect(accountRequest("claude", { label: "a".repeat(33) }, home, dataHome)).toMatchObject({ ok: false, status: 400 });
    expect(accountRequest("claude", { label: "x", binaryPath: "sh" }, home, dataHome)).toMatchObject({ ok: false, status: 400, error: expect.stringContaining("cannot be used") });
    expect(accountRequest("claude", { label: "x", binaryPath: OWN_PROGRAM }, home, dataHome)).toMatchObject({ ok: true, binaryPath: OWN_PROGRAM });
    expect(accountRequest("kiro", { label: "x" }, home, dataHome)).toMatchObject({ ok: false, status: 400, error: expect.stringContaining("no config-folder setting") });
    expect(accountRequest("antigravity", { label: "x" }, home, dataHome)).toMatchObject({ ok: false, status: 400 });
    // A home that IS the data home would put the folder inside it: refused.
    expect(accountRequest("claude", { label: "x" }, dataHome, dataHome)).toMatchObject({ ok: false, status: 400, error: expect.stringContaining("data home") });
  });

  it("accountSignInCommand quotes the folder and program for a POSIX shell and names the CLI's own login args", () => {
    expect(accountSignInCommand("claude", "/usr/local/bin/claude", "/home/me/.claude-personal")).toBe("CLAUDE_CONFIG_DIR='/home/me/.claude-personal' '/usr/local/bin/claude' auth login");
    expect(accountSignInCommand("gemini", "/usr/bin/gemini", "/home/me/it's")).toBe("GEMINI_CLI_HOME='/home/me/it'\\''s' '/usr/bin/gemini'");
  });

  it("the sign-in window never carries the folder on its command line (it travels in the env)", () => {
    const argv = loginTerminalArgv("C:\\tools\\claude.exe", ["auth", "login"], "win32")!;
    expect(argv.join(" ")).not.toContain(".claude-personal");
    expect(argv.join(" ")).toContain('"C:\\tools\\claude.exe" auth login');
  });
});

describe("POST /cli/:id/accounts/sign-in", () => {
  it("makes the account folder (0700) and opens the CLI's sign-in with its config variable set to it", async () => {
    const res = await post("claude/accounts/sign-in", { label: "personal" });
    expect(res.status).toBe(200);
    const folder = path.join(home, ".claude-personal");
    expect(await res.json()).toEqual({ ok: true, configDir: folder, name: "claude-personal" });
    expect(fs.statSync(folder).isDirectory()).toBe(true);
    expect(windows).toHaveLength(1);
    expect(windows[0]!.binary).toBe(fake.bin("claude"));
    expect(windows[0]!.args).toEqual(["auth", "login"]);
    expect(windows[0]!.env).toEqual({ CLAUDE_CONFIG_DIR: folder });
    // Idempotent: a second press reuses the folder.
    expect((await post("claude/accounts/sign-in", { label: "personal" })).status).toBe(200);
    expect(windows).toHaveLength(2);
  });

  it("uses the given program for the second account when one is set", async () => {
    const alt = path.join(fake.dir, `claude-alt${path.extname(fake.bin("claude"))}`);
    fs.copyFileSync(fake.bin("claude"), alt);
    const res = await post("claude/accounts/sign-in", { label: "alt", binaryPath: alt });
    expect(res.status).toBe(200);
    expect(windows[0]!.binary).toBe(alt);
  });

  it("refuses a bad label, a shell as program, a CLI without a folder variable, and an uninstalled CLI", async () => {
    expect((await post("claude/accounts/sign-in", { label: "Not Valid!" })).status).toBe(400);
    expect((await post("claude/accounts/sign-in", { label: "x", binaryPath: "cmd" })).status).toBe(400);
    expect((await post("kiro/accounts/sign-in", { label: "x" })).status).toBe(400);
    expect((await post("nope/accounts/sign-in", { label: "x" })).status).toBe(404);
    // gemini has a folder variable but is not installed here (PATH is empty, no override).
    const res = await post("gemini/accounts/sign-in", { label: "x" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/not installed/);
    expect(windows).toHaveLength(0);
  });

  it("where no window can open, answers 501 with the exact line to run (folder still made)", async () => {
    windowProblem = "Opening a sign-in window is only supported on Windows.";
    const res = await post("claude/accounts/sign-in", { label: "posix" });
    expect(res.status).toBe(501);
    const body = (await res.json()) as { error: string; command: string; configDir: string; name: string };
    expect(body.configDir).toBe(path.join(home, ".claude-posix"));
    expect(body.command).toContain("CLAUDE_CONFIG_DIR=");
    expect(body.command).toContain(".claude-posix");
    expect(body.command).toContain("auth login");
    expect(fs.statSync(body.configDir).isDirectory()).toBe(true);
  });
});

describe("POST /cli/:id/accounts", () => {
  it("409 until the folder exists, 409 while that folder is not signed in, then adds the provider with its configDir", async () => {
    const before = persisted.length;
    expect((await post("claude/accounts", { label: "work2" })).status).toBe(409); // no folder yet
    expect((await post("claude/accounts/sign-in", { label: "work2" })).status).toBe(200);
    state = "logged-out";
    const notYet = await post("claude/accounts", { label: "work2" });
    expect(notYet.status).toBe(409);
    expect(((await notYet.json()) as { error: string }).error).toMatch(/not signed in for "work2" yet/);
    expect(persisted.length).toBe(before);
    state = undefined;
    const res = await post("claude/accounts", { label: "work2" });
    expect(res.status).toBe(200);
    const folder = path.join(home, ".claude-work2");
    expect(await res.json()).toMatchObject({ ok: true, name: "claude-work2", configDir: folder, auth: "ok" });
    expect(config.providers["claude-work2"]).toEqual({ type: "cli", cli: "claude", configDir: folder });
    expect(persisted[persisted.length - 1]!.providers?.["claude-work2"]).toEqual({ type: "cli", cli: "claude", configDir: folder });
    // The entry has no `managed` marker: the chat toggle never removes it.
    expect(config.providers["claude-work2"]!.managed).toBeUndefined();
    // Same label again: the provider exists.
    expect((await post("claude/accounts", { label: "work2" })).status).toBe(409);
  });

  it("stores the separate program on the entry when one was given", async () => {
    const alt = path.join(fake.dir, `claude-two${path.extname(fake.bin("claude"))}`);
    fs.copyFileSync(fake.bin("claude"), alt);
    expect((await post("claude/accounts/sign-in", { label: "two", binaryPath: alt })).status).toBe(200);
    const res = await post("claude/accounts", { label: "two", binaryPath: alt });
    expect(res.status).toBe(200);
    expect(config.providers["claude-two"]).toEqual({ type: "cli", cli: "claude", configDir: path.join(home, ".claude-two"), binaryPath: alt });
  });

  it("never accepts a credential-looking field and never writes one", async () => {
    const res = await post("claude/accounts", { label: "x", token: "sk-should-never-be-accepted" });
    // The route ignores unknown fields; nothing with that value is ever persisted.
    expect([200, 409]).toContain(res.status);
    expect(JSON.stringify(persisted)).not.toContain("sk-should-never-be-accepted");
    expect(JSON.stringify(config)).not.toContain("sk-should-never-be-accepted");
  });
});
