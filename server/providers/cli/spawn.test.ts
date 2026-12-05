/**
 * server/providers/cli/spawn.test.ts — the shared CLI spawn helper against the
 * fake CLIs: argv only (no shell), NDJSON reassembled from split writes,
 * scrubbed env plus the git push guard, non-zero exit, a hang that the
 * timeout ends by killing the whole process group (grandchild included),
 * abort, a missing binary, and PATH resolution for the binary override.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import os from "node:os";
import path from "node:path";
import { makeFakeBins, FAKE_ENV_PASSTHROUGH, type FakeBins } from "./testing.js";
import { spawnCli, whichBinary, resolveBinary, PUSH_DISABLED_URL } from "./spawn.js";
import type { NdjsonLine } from "./ndjson.js";

let fake: FakeBins;
beforeAll(() => {
  fake = makeFakeBins();
});
afterAll(() => fake.cleanup());

const cwd = os.tmpdir();

function collect(): { lines: NdjsonLine[]; onLine: (l: NdjsonLine) => void } {
  const lines: NdjsonLine[] = [];
  return { lines, onLine: (l) => lines.push(l) };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("spawnCli", () => {
  it("reassembles NDJSON written in partial chunks, in order", async () => {
    const c = collect();
    const exit = await spawnCli({ argv: [fake.bin("claude"), "-p", "hi"], cwd, timeoutMs: 10_000, onLine: c.onLine });
    expect(exit.ok).toBe(true);
    expect(exit.exitCode).toBe(0);
    const types = c.lines.map((l) => (l.kind === "json" ? l.value.type : `text:${l.text}`));
    expect(types).toEqual(["system", "assistant", "user", "assistant", "result"]);
  });

  it("scrubs secret-looking env, drops the data home, and disables git push via pushInsteadOf", async () => {
    const c = collect();
    await spawnCli({
      argv: [fake.bin("kiro"), "chat"],
      cwd,
      timeoutMs: 10_000,
      baseEnv: { ...fake.env("env"), SECRET_TOKEN: "s3cr3t", ANTHROPIC_API_KEY: "sk-x", KIRO_API_KEY: "k", VAULT_STUDIO_HOME: "/x" },
      envPassthrough: FAKE_ENV_PASSTHROUGH,
      onLine: c.onLine,
    });
    const probe = c.lines.find((l) => l.kind === "json" && l.value.probe === "env");
    expect(probe).toBeDefined();
    const v = (probe as unknown as { value: { keys: string[]; gitConfigKey: string } }).value;
    for (const k of ["SECRET_TOKEN", "ANTHROPIC_API_KEY", "KIRO_API_KEY", "VAULT_STUDIO_HOME"]) expect(v.keys).not.toContain(k);
    expect(v.keys).toContain("PATH");
    expect(v.keys).toContain("GIT_TERMINAL_PROMPT");
    expect(v.gitConfigKey).toBe(`url.${PUSH_DISABLED_URL}.pushInsteadOf`);
  });

  it("reports a non-zero exit with a redacted stderr tail", async () => {
    const exit = await spawnCli({
      argv: [fake.bin("codex"), "exec"],
      cwd,
      timeoutMs: 10_000,
      baseEnv: fake.env("exit3"),
      envPassthrough: FAKE_ENV_PASSTHROUGH,
      secrets: ["fixture failure"],
    });
    expect(exit.ok).toBe(false);
    expect(exit.exitCode).toBe(3);
    expect(exit.stderr).toContain("boom");
    expect(exit.stderr).not.toContain("fixture failure");
  });

  it("times out a hung CLI and kills its whole process group, grandchild included", async () => {
    const c = collect();
    const exit = await spawnCli({
      argv: [fake.bin("antigravity"), "-p", "x"],
      cwd,
      timeoutMs: 800,
      baseEnv: fake.env("hang"),
      envPassthrough: FAKE_ENV_PASSTHROUGH,
      onLine: c.onLine,
    });
    expect(exit.timedOut).toBe(true);
    expect(exit.ok).toBe(false);
    const probe = c.lines.find((l) => l.kind === "json" && l.value.probe === "grandchild") as { value: { pid: number } } | undefined;
    expect(probe).toBeDefined();
    // The trailing partial line is flushed as text, not lost or thrown.
    expect(c.lines.some((l) => l.kind === "text" && l.text.startsWith('{"type":"partial'))).toBe(true);
    const deadline = Date.now() + 5000;
    while (alive(probe!.value.pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    expect(alive(probe!.value.pid)).toBe(false);
  }, 15_000);

  it("stops promptly on abort", async () => {
    const ctl = new AbortController();
    const started = Date.now();
    const p = spawnCli({
      argv: [fake.bin("kiro"), "chat"],
      cwd,
      timeoutMs: 60_000,
      baseEnv: fake.env("hang"),
      envPassthrough: FAKE_ENV_PASSTHROUGH,
      signal: ctl.signal,
      onLine: () => ctl.abort(),
    });
    const exit = await p;
    expect(exit.aborted).toBe(true);
    expect(exit.ok).toBe(false);
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 15_000);

  it("reports a missing binary as a spawn error, not a throw", async () => {
    const exit = await spawnCli({ argv: [path.join(cwd, "no-such-cli-binary")], cwd, timeoutMs: 5000 });
    expect(exit.ok).toBe(false);
    expect(exit.spawnError).toMatch(/could not start/);
  });
});

describe("binary resolution", () => {
  it("finds a bare program name on PATH and resolves an absolute override", () => {
    const env = { PATH: fake.dir };
    expect(whichBinary("kiro-cli", env)).toBe(fake.bin("kiro"));
    expect(whichBinary("not-installed-cli", env)).toBeUndefined();
    expect(resolveBinary(fake.bin("claude"), env)).toBe(fake.bin("claude"));
    expect(resolveBinary(path.join(fake.dir, "missing"), env)).toBeUndefined();
    expect(resolveBinary("codex", env)).toBe(fake.bin("codex"));
  });
});
