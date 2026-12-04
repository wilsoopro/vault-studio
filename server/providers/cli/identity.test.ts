/**
 * server/providers/cli/identity.test.ts — "two accounts for one CLI"
 * (2026-11-01): a `type: "cli"` provider entry with its own `binaryPath` /
 * `configDir` runs THAT program with the CLI's config-folder variable set to
 * THAT folder, so e.g. a personal Claude Code sits next to a work one. Driven
 * against the fake CLIs: the env the CLI really saw is captured from a chat
 * run (write-env scenario), the Test-connection probe answers for the entry's
 * own folder, and the config route applies the folder rules.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeFakeBins, FAKE_ENV_PASSTHROUGH, type FakeBins } from "./testing.js";
import { CliProvider, configDirOverlay } from "./provider.js";
import { configDirProblem } from "./api.js";
import { CLI_ADAPTERS } from "./adapters.js";
import { createProviderFromConfig } from "../registry.js";
import { ProviderConfigSchema, type SseEvent } from "../../../shared/types.js";

let fake: FakeBins;
let root: string;
let ownDir: string;
beforeAll(() => {
  fake = makeFakeBins("vs-cliident-");
});
afterAll(() => fake.cleanup());
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-cliident-root-")));
  ownDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-cliident-cfg-")));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(ownDir, { recursive: true, force: true });
});

async function streamAll(p: CliProvider): Promise<SseEvent[]> {
  const out: SseEvent[] = [];
  for await (const ev of p.stream({ messages: [{ role: "user", content: "hi" }], model: "default" })) out.push(ev);
  return out;
}

function okTxt(): { argv: string[]; configDir: string | null; home: string | null } {
  return JSON.parse(fs.readFileSync(path.join(root, "ok.txt"), "utf8"));
}

describe("ProviderConfig: binaryPath / configDir on a cli entry", () => {
  it("are optional strings; absent entries parse exactly as before", () => {
    expect(ProviderConfigSchema.parse({ type: "cli", cli: "claude" })).toEqual({ type: "cli", cli: "claude" });
    const p = ProviderConfigSchema.parse({ type: "cli", cli: "claude", binaryPath: "C:\\x\\claude.exe", configDir: "C:\\Users\\me\\.claude-personal" });
    expect(p.binaryPath).toBe("C:\\x\\claude.exe");
    expect(p.configDir).toBe("C:\\Users\\me\\.claude-personal");
    expect(ProviderConfigSchema.safeParse({ type: "cli", cli: "claude", configDir: "x".repeat(1025) }).success).toBe(false);
  });

  it("configDirProblem: absolute only, never the data home, only for a CLI with a config variable", () => {
    const home = path.join(os.tmpdir(), "vs-data-home");
    const abs = path.resolve(os.tmpdir(), "somewhere", ".claude-personal");
    expect(configDirProblem(abs, CLI_ADAPTERS.claude, home)).toBeUndefined();
    expect(configDirProblem(abs, CLI_ADAPTERS.codex, home)).toBeUndefined();
    expect(configDirProblem(abs, CLI_ADAPTERS.gemini, home)).toBeUndefined();
    expect(configDirProblem("relative/dir", CLI_ADAPTERS.claude, home)).toMatch(/absolute/);
    expect(configDirProblem(path.join(home, "sub"), CLI_ADAPTERS.claude, home)).toMatch(/data home/);
    expect(configDirProblem(home, CLI_ADAPTERS.claude, home)).toMatch(/data home/);
    expect(configDirProblem(`${abs}\0x`, CLI_ADAPTERS.claude, home)).toMatch(/control character/);
    // kiro and antigravity document no such variable: refused rather than silently ignored.
    expect(configDirProblem(abs, CLI_ADAPTERS.kiro, home)).toMatch(/no config-folder setting/);
    expect(configDirProblem(abs, CLI_ADAPTERS.antigravity, home)).toMatch(/no config-folder setting/);
  });

  it("configDirOverlay: the adapter's variable set to an EXISTING folder, else a plain error", () => {
    expect(configDirOverlay(CLI_ADAPTERS.claude, undefined)).toEqual({ env: {} });
    expect(configDirOverlay(CLI_ADAPTERS.claude, ownDir)).toEqual({ env: { CLAUDE_CONFIG_DIR: ownDir } });
    expect(configDirOverlay(CLI_ADAPTERS.codex, ownDir)).toEqual({ env: { CODEX_HOME: ownDir } });
    const missing = configDirOverlay(CLI_ADAPTERS.claude, path.join(ownDir, "nope"));
    expect(missing).toHaveProperty("error");
    expect((missing as { error: string }).error).toMatch(/not found/);
    const file = path.join(ownDir, "a-file");
    fs.writeFileSync(file, "x");
    expect((configDirOverlay(CLI_ADAPTERS.claude, file) as { error: string }).error).toMatch(/not a folder/);
    expect((configDirOverlay(CLI_ADAPTERS.kiro, ownDir) as { error: string }).error).toMatch(/no config-folder setting/);
  });
});

describe("a chat run honours the entry's own program and config folder", () => {
  it("claude: CLAUDE_CONFIG_DIR is the entry's folder, even when the parent env points elsewhere", async () => {
    const p = new CliProvider(CLI_ADAPTERS.claude, {
      binary: () => fake.bin("claude"),
      configDir: () => ownDir,
      cwd: () => root,
      baseEnv: { ...fake.env("write-env"), CLAUDE_CONFIG_DIR: path.join(os.tmpdir(), "the-work-one") },
      envPassthrough: FAKE_ENV_PASSTHROUGH,
    });
    const evs = await streamAll(p);
    expect(evs.some((e) => e.type === "error")).toBe(false);
    expect(okTxt().configDir).toBe(ownDir);
  });

  it("claude: without configDir the parent's CLAUDE_CONFIG_DIR passes through unchanged (today's behaviour)", async () => {
    const work = path.join(os.tmpdir(), "the-work-one");
    const p = new CliProvider(CLI_ADAPTERS.claude, {
      binary: () => fake.bin("claude"),
      cwd: () => root,
      baseEnv: { ...fake.env("write-env"), CLAUDE_CONFIG_DIR: work },
      envPassthrough: FAKE_ENV_PASSTHROUGH,
    });
    await streamAll(p);
    expect(okTxt().configDir).toBe(work);
  });

  it("a missing config folder is one plain error and the CLI is never started", async () => {
    const p = new CliProvider(CLI_ADAPTERS.claude, {
      binary: () => fake.bin("claude"),
      configDir: () => path.join(ownDir, "not-signed-in-here"),
      cwd: () => root,
      baseEnv: fake.env("write-env"),
      envPassthrough: FAKE_ENV_PASSTHROUGH,
    });
    const evs = await streamAll(p);
    const errs = evs.filter((e) => e.type === "error");
    expect(errs).toHaveLength(1);
    expect((errs[0] as { message: string }).message).toMatch(/config folder not found/);
    expect(fs.existsSync(path.join(root, "ok.txt"))).toBe(false);
  });

  it("registry: a provider entry's binaryPath wins over the shared cliTools override, and its configDir is wired", async () => {
    // A second launcher copy under another name stands in for a second install.
    const src = fake.bin("claude");
    const alt = path.join(fake.dir, `claude-personal${path.extname(src)}`);
    fs.copyFileSync(src, alt);
    const shared = { cliBinary: () => path.join(fake.dir, "does-not-exist"), cliCwd: () => root };
    // The shared override points nowhere: only the entry's own binaryPath can make the probe find a program.
    const own = createProviderFromConfig(ProviderConfigSchema.parse({ type: "cli", cli: "claude", binaryPath: alt, configDir: ownDir }), shared) as CliProvider;
    await expect(own.probe()).resolves.toMatch(/installed and signed in with its own config folder/);
    const sharedOnly = createProviderFromConfig(ProviderConfigSchema.parse({ type: "cli", cli: "claude" }), shared) as CliProvider;
    await expect(sharedOnly.probe()).rejects.toThrow(/not installed/);
    // configDir reaches the provider: a folder that does not exist is refused before any program runs.
    const missing = createProviderFromConfig(ProviderConfigSchema.parse({ type: "cli", cli: "claude", binaryPath: alt, configDir: path.join(ownDir, "missing") }), shared) as CliProvider;
    await expect(missing.probe()).rejects.toThrow(/config folder not found/);
  });
});

describe("Test connection probe for a cli entry", () => {
  function provider(state?: string, configDir?: string, binary?: string) {
    return new CliProvider(CLI_ADAPTERS.claude, {
      binary: () => binary ?? fake.bin("claude"),
      ...(configDir ? { configDir: () => configDir } : {}),
      cwd: () => root,
      baseEnv: fake.env(undefined, state),
      envPassthrough: FAKE_ENV_PASSTHROUGH,
    });
  }

  it("reports installed + signed in for the entry's own folder, naming neither the path nor the account", async () => {
    const detail = await provider(undefined, ownDir).probe();
    expect(detail).toMatch(/Claude Code .*installed and signed in with its own config folder\./);
    expect(detail).not.toContain(ownDir);
  });

  it("says 'not signed in' with the CLI's own login hint when the probe fails", async () => {
    await expect(provider("logged-out", ownDir).probe()).rejects.toThrow(/not signed in.*\/login.*CLAUDE_CONFIG_DIR/s);
  });

  it("says 'not installed' for a program that does not exist, and refuses a missing folder", async () => {
    await expect(provider(undefined, undefined, path.join(fake.dir, "no-such-claude")).probe()).rejects.toThrow(/not installed/);
    await expect(provider(undefined, path.join(ownDir, "missing")).probe()).rejects.toThrow(/config folder not found/);
  });

  it("listModels stays instant and probe-free (the chat path never spawns a probe)", async () => {
    const models = await provider("logged-out", path.join(ownDir, "missing")).listModels();
    expect(models.map((m) => m.id)).toEqual(["default"]);
  });
});
