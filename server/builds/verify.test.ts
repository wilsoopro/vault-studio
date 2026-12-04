/**
 * server/builds/verify.test.ts — the unattended verify runner: argv without a
 * shell, timeout that kills the whole process group, secret-scrubbed env,
 * redacted + size-capped output, abort, and the argv denylist (push / force /
 * remote / shell -c / publish / rm -r outside the worktree).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runArgv, scrubEnv, checkArgvDenied, ArgvDeniedError } from "./verify.js";

let cwd: string;
beforeEach(() => {
  cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-verify-")));
});
afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }));

const NODE = process.execPath;

describe("runArgv", () => {
  it("passes argv verbatim with no shell interpretation", async () => {
    const r = await runArgv({
      argv: [NODE, "-e", "console.log(JSON.stringify(process.argv.slice(1)))", "$(echo hi)", "a;b", "`x`"],
      cwd,
      timeoutMs: 10_000,
    });
    expect(r.ok).toBe(true);
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(r.output.trim())).toEqual(["$(echo hi)", "a;b", "`x`"]);
  });

  it("reports a non-zero exit as not ok and keeps stderr", async () => {
    const r = await runArgv({ argv: [NODE, "-e", "console.error('bad thing'); process.exit(4)"], cwd, timeoutMs: 10_000 });
    expect(r).toMatchObject({ ok: false, exitCode: 4, timedOut: false });
    expect(r.output).toContain("bad thing");
  });

  it("times out and kills the process group, including grandchildren holding the pipe", async () => {
    const script =
      "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 60000)'], { stdio: 'inherit' });" +
      "console.log('started'); setTimeout(()=>{}, 60000);";
    const t0 = Date.now();
    const r = await runArgv({ argv: [NODE, "-e", script], cwd, timeoutMs: 600 });
    expect(r.timedOut).toBe(true);
    expect(r.ok).toBe(false);
    expect(r.output).toContain("started");
    expect(Date.now() - t0).toBeLessThan(8000);
  });

  it("an abort signal stops the run", async () => {
    const ac = new AbortController();
    const p = runArgv({ argv: [NODE, "-e", "setTimeout(()=>{}, 60000)"], cwd, timeoutMs: 60_000, signal: ac.signal });
    setTimeout(() => ac.abort(), 200);
    const r = await p;
    expect(r.ok).toBe(false);
    expect(r.signal).not.toBeNull();
  });

  it("runs with a scrubbed env: secrets and AWS creds are absent, CI is set", async () => {
    const baseEnv = {
      PATH: process.env.PATH ?? "",
      HOME: "/tmp/home",
      MY_API_KEY: "k1",
      GITHUB_TOKEN: "k2",
      AWS_SECRET_ACCESS_KEY: "k3",
      AWS_ACCESS_KEY_ID: "k4",
      AWS_PROFILE: "p",
      AWS_REGION: "us-east-1",
      VAULT_STUDIO_HOME: "/tmp/vs",
      RANDOM_THING: "r",
      KEEP_ME: "yes",
      KEEP_PASSWORD: "no",
    };
    const r = await runArgv({
      argv: [NODE, "-e", "console.log(JSON.stringify(process.env))"],
      cwd,
      timeoutMs: 10_000,
      baseEnv,
      envPassthrough: ["KEEP_ME", "KEEP_PASSWORD"],
    });
    const env = JSON.parse(r.output.trim()) as Record<string, string>;
    for (const k of ["MY_API_KEY", "GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY", "AWS_ACCESS_KEY_ID", "AWS_PROFILE", "VAULT_STUDIO_HOME", "RANDOM_THING", "KEEP_PASSWORD"]) {
      expect(env[k], k).toBeUndefined();
    }
    expect(env.KEEP_ME).toBe("yes");
    expect(env.AWS_REGION).toBe("us-east-1");
    expect(env.CI).toBe("1");
  });

  it("redacts secrets in captured output", async () => {
    const token = "ab".repeat(32);
    const akia = "AKIA" + "QWERTYUIOPASDFGH";
    const r = await runArgv({
      argv: [NODE, "-e", `console.log(${JSON.stringify(`t=${token} k=${akia} Authorization: Bearer xyz.abc`)})`],
      cwd,
      timeoutMs: 10_000,
      secrets: [token],
    });
    expect(r.output).not.toContain(token);
    expect(r.output).not.toContain(akia);
    expect(r.output).not.toContain("xyz.abc");
    expect(r.output).toContain("[redacted]");
  });

  it("caps output, keeping the tail", async () => {
    const r = await runArgv({
      argv: [NODE, "-e", "process.stdout.write('A'.repeat(5000) + 'TAIL')"],
      cwd,
      timeoutMs: 10_000,
      maxOutputBytes: 1000,
    });
    expect(r.truncated).toBe(true);
    expect(r.output.endsWith("TAIL")).toBe(true);
    expect(r.output.length).toBeLessThan(1200);
  });

  it("refuses a denylisted argv without spawning", async () => {
    await expect(runArgv({ argv: ["git", "push"], cwd, timeoutMs: 1000 })).rejects.toBeInstanceOf(ArgvDeniedError);
  });

  it("reports a missing program as a failed run, not a crash", async () => {
    const r = await runArgv({ argv: ["definitely-not-a-real-program-xyz"], cwd, timeoutMs: 5000 });
    expect(r.ok).toBe(false);
    expect(r.output).toMatch(/ENOENT|not found/i);
  });
});

describe("scrubEnv", () => {
  it("keeps only the allowlist plus passthrough names, never secret-looking ones", () => {
    const out = scrubEnv({ PATH: "/bin", LC_ALL: "C", SESSION_ID: "s", NPM_TOKEN: "t", X: "1" }, ["X", "NPM_TOKEN"]);
    expect(out).toMatchObject({ PATH: "/bin", LC_ALL: "C", X: "1", CI: "1" });
    expect(out.SESSION_ID).toBeUndefined();
    expect(out.NPM_TOKEN).toBeUndefined();
  });
});

describe("checkArgvDenied", () => {
  it.each([
    [["git", "push"]],
    [["git", "-C", "x", "push", "origin"]],
    [["/usr/bin/git", "push", "--force"]],
    [["git", "remote", "add", "o", "u"]],
    [["git", "reset", "--force"]],
    [["git", "clean", "-f"]],
    [["bash", "-c", "npm test"]],
    [["sh", "-lc", "x"]],
    [["cmd", "/c", "x"]],
    [["pwsh", "-Command", "x"]],
    [["npm", "publish"]],
    [["sudo", "npm", "test"]],
    [["rm", "-rf", "/tmp"]],
    [["rm", "-r", "../sibling"]],
  ])("denies %j", (argv) => {
    expect(checkArgvDenied(argv, { cwd: "/work/tree" }).denied).toBe(true);
  });

  it.each([
    [["npm", "test"]],
    [["npm", "run", "build"]],
    [["git", "status"]],
    [["bash", "scripts/test.sh"]],
    [["rm", "-rf", "dist"]],
    [["node", "-e", "1"]],
  ])("allows %j", (argv) => {
    expect(checkArgvDenied(argv, { cwd: "/work/tree" }).denied).toBe(false);
  });
});
