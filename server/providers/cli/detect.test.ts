/**
 * server/providers/cli/detect.test.ts — install / version / login detection
 * against the fake CLIs. Proves: not-installed (PATH miss and a bad override),
 * version parsing, the auth probe per CLI (claude `auth status` JSON, codex
 * `login status`, kiro `whoami` exit code, antigravity `/quota`), that
 * the probe's own output (which carries the account identity) never reaches
 * the returned status, and that a login hint is always the CLI's own command.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import path from "node:path";
import { makeFakeBins, FAKE_ENV_PASSTHROUGH, type FakeBins } from "./testing.js";
import { detectCli } from "./detect.js";
import { CLI_ADAPTERS } from "./adapters.js";

let fake: FakeBins;
beforeAll(() => {
  fake = makeFakeBins();
});
afterAll(() => fake.cleanup());

const opts = (state?: string) => ({ baseEnv: fake.env(undefined, state), envPassthrough: FAKE_ENV_PASSTHROUGH, timeoutMs: 10_000 });

describe("detectCli", () => {
  it("reports not installed for a PATH miss and for a missing override, with the install hint", async () => {
    const miss = await detectCli(CLI_ADAPTERS.claude, { ...opts(), baseEnv: { PATH: path.join(fake.dir, "empty") } });
    expect(miss.installed).toBe(false);
    expect(miss.auth).toBe("unknown");
    expect(miss.installHint).toMatch(/install/i);
    const bad = await detectCli(CLI_ADAPTERS.codex, { ...opts(), binaryPath: path.join(fake.dir, "nope") });
    expect(bad.installed).toBe(false);
    expect(bad.binaryPath).toBe(path.join(fake.dir, "nope"));
  });

  it("finds each CLI via the override, reads its version and login state", async () => {
    const claude = await detectCli(CLI_ADAPTERS.claude, { ...opts(), binaryPath: fake.bin("claude") });
    expect(claude).toMatchObject({ id: "claude", installed: true, version: "2.1.293 (Claude Code)", auth: "ok" });
    const kiro = await detectCli(CLI_ADAPTERS.kiro, { ...opts(), binaryPath: fake.bin("kiro") });
    expect(kiro).toMatchObject({ installed: true, version: "kiro-cli 2.28.0", auth: "ok" });
    const codex = await detectCli(CLI_ADAPTERS.codex, { ...opts(), binaryPath: fake.bin("codex") });
    expect(codex).toMatchObject({ installed: true, version: "codex-cli 0.161.0", auth: "ok" });
    const antigravity = await detectCli(CLI_ADAPTERS.antigravity, { ...opts(), binaryPath: fake.bin("antigravity") });
    expect(antigravity).toMatchObject({ installed: true, version: "agy 1.4.12", auth: "ok" });
  });

  it("finds a CLI on PATH when no override is set", async () => {
    const s = await detectCli(CLI_ADAPTERS.kiro, { ...opts(), baseEnv: { ...fake.env(), PATH: `${fake.dir}${path.delimiter}${process.env.PATH ?? ""}` } });
    expect(s.installed).toBe(true);
    expect(s.binary).toBe(fake.bin("kiro"));
  });

  it("reports login-needed with the CLI's own login command when logged out", async () => {
    for (const id of ["claude", "antigravity", "codex", "kiro"] as const) {
      const s = await detectCli(CLI_ADAPTERS[id], { ...opts("logged-out"), binaryPath: fake.bin(id) });
      expect(s.auth, id).toBe("login-needed");
      expect(s.loginHint).toBe(CLI_ADAPTERS[id].loginHint);
    }
  });

  it("never returns the auth probe's output (it names the signed-in account)", async () => {
    for (const id of ["claude", "antigravity", "codex", "kiro"] as const) {
      const s = await detectCli(CLI_ADAPTERS[id], { ...opts(), binaryPath: fake.bin(id) });
      expect(JSON.stringify(s)).not.toContain("user@example.invalid");
    }
  });
});
