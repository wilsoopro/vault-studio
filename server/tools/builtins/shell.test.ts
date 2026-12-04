/**
 * server/tools/builtins/shell.test.ts — shell tool deadline clamp, honest
 * advertising and fail-closed behaviour on native Windows. POSIX-only runtime
 * checks (process-group kill, hard timeout) run only off Windows because the
 * tool refuses to start there; they are not executed on a Windows host.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Sandbox } from "../sandbox.js";
import type { ToolContext } from "../registry.js";
import { shellTool, effectiveTimeoutMs, HARD_MAX_TIMEOUT_MS } from "./shell.js";

let root: string;
let ctx: ToolContext;
beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-shelltool-")));
  ctx = { sandbox: new Sandbox([root]) } as unknown as ToolContext;
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe("effectiveTimeoutMs", () => {
  it("defaults, clamps to the hard maximum, and rejects junk", () => {
    expect(effectiveTimeoutMs(undefined)).toBe(30_000);
    expect(effectiveTimeoutMs("abc")).toBe(30_000);
    expect(effectiveTimeoutMs(-5)).toBe(30_000);
    expect(effectiveTimeoutMs(Infinity)).toBe(30_000);
    expect(effectiveTimeoutMs(1500)).toBe(1500);
    expect(effectiveTimeoutMs(24 * 3600_000)).toBe(HARD_MAX_TIMEOUT_MS);
  });
});

describe.runIf(process.platform === "win32")("shell on native Windows is fail-closed and honestly advertised", () => {
  it("description says unavailable", () => {
    expect(shellTool.description).toMatch(/UNAVAILABLE on native Windows/);
  });
  it("refuses, runs nothing (no cmd.exe, no marker file)", async () => {
    const marker = path.join(root, "ran.txt");
    const r = await shellTool.run({ command: `echo x > "${marker}" & echo y` }, ctx);
    expect(r.isError).toBe(true);
    expect(r.result).toMatch(/unsupported on native Windows/);
    expect(fs.existsSync(marker)).toBe(false);
  });
});

describe.skipIf(process.platform === "win32")("shell hard timeout (POSIX)", () => {
  it("kills the group at the clamped deadline and says so", async () => {
    const marker = path.join(root, "late.txt");
    const r = await shellTool.run({ command: `(sleep 3; echo late > '${marker}') & wait`, timeout_ms: 300 }, ctx);
    expect(r.isError).toBe(true);
    expect(r.result).toMatch(/timed out after 300 ms/);
    await new Promise((res) => setTimeout(res, 3500));
    expect(fs.existsSync(marker)).toBe(false);
  }, 15_000);
});
