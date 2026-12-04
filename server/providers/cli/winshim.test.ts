/**
 * server/providers/cli/winshim.test.ts — Windows npm .cmd shim launch and
 * process-tree cancellation, against disposable harmless fixtures only (a
 * temp npm-style shim + a local JS entry; no real CLI, login or inference).
 * Windows-only suites run only on Windows (describe.runIf), not blanket-skipped.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnCli } from "./spawn.js";
import { planLaunch } from "./winshim.js";
import { taskkillArgs, taskkillPath } from "./wintree.js";

const WIN = process.platform === "win32";

const shimText = (rel: string): string =>
  [
    "@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0", "",
    'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ") ELSE (", '  SET "_prog=node"',
    "  SET PATHEXT=%PATHEXT:;.JS;=;%", ")", "",
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${rel}" %*`, "",
  ].join("\r\n");

let dir: string;
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const writeShim = (name: string, body: string): string => {
  const p = path.join(dir, name);
  fs.writeFileSync(p, body);
  return p;
};

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-winshim-")));
  const pkg = path.join(dir, "node_modules", "fakepkg", "bin");
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(
    path.join(pkg, "cli.js"),
    `const {spawn}=require("node:child_process");const fs=require("node:fs");
if(process.argv[2]==="tree"){const c=spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore",detached:true});
fs.writeFileSync(process.argv[3],String(c.pid));console.log("ready");setInterval(()=>{},1000);}
else console.log(JSON.stringify(process.argv.slice(2)));`,
  );
  fs.writeFileSync(path.join(dir, "outside.js"), "console.log('outside')");
  fs.writeFileSync(path.join(dir, "node_modules", "fakepkg", "data.txt"), "x");
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("planLaunch (pure validation)", () => {
  it("passes non-Windows paths through unchanged", () => {
    expect(planLaunch("/usr/bin/x", { platform: "linux" })).toEqual({ ok: true, command: "/usr/bin/x", prefix: [] });
  });
  it("builds the exact taskkill argv for one pid", () => {
    expect(taskkillArgs(1234)).toEqual(["/PID", "1234", "/T", "/F"]);
    expect(taskkillPath({ SystemRoot: "C:\\Windows" } as NodeJS.ProcessEnv)).toBe("C:\\Windows\\System32\\taskkill.exe");
  });
});

describe.runIf(WIN)("planLaunch on Windows", () => {
  const rejected = (file: string): string => {
    const r = planLaunch(file, { nodePath: process.execPath });
    expect(r.ok).toBe(false);
    return r.ok ? "" : r.error;
  };

  it("resolves a standard npm shim to node + validated entry, keeping the shim path", () => {
    const shim = writeShim("good.cmd", shimText("node_modules\\fakepkg\\bin\\cli.js"));
    const r = planLaunch(shim, { nodePath: process.execPath });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.command).toBe(process.execPath);
    expect(r.prefix).toEqual([path.join(dir, "node_modules", "fakepkg", "bin", "cli.js")]);
    expect(r.viaShim?.shim).toBe(shim);
  });

  it("launches .exe directly", () => {
    expect(planLaunch("C:\\x\\tool.exe")).toEqual({ ok: true, command: "C:\\x\\tool.exe", prefix: [] });
  });

  it.each([
    ["traversal", "node_modules\\..\\outside.js"],
    ["parent escape", "..\\outside.js"],
    ["not under node_modules", "outside.js"],
    ["absolute", "C:\\Windows\\evil.js"],
    ["metachar &", "node_modules\\fake&calc\\x.js"],
    ["percent expansion", "node_modules\\%COMSPEC%\\x.js"],
    ["caret", "node_modules\\a^b\\x.js"],
    ["non-js entry", "node_modules\\fakepkg\\data.txt"],
    ["missing entry", "node_modules\\fakepkg\\bin\\nope.js"],
  ])("rejects unsafe entry: %s", (_n, rel) => {
    const shim = writeShim("bad.cmd", shimText(rel));
    expect(rejected(shim)).toMatch(/cannot launch bad\.cmd/);
  });

  it("rejects a malformed shim and an arbitrary script", () => {
    expect(rejected(writeShim("mal.cmd", '@echo off\r\nendLocal & goto #_undefined_# 2>NUL || title x & "%_prog%"  "%dp0%\\nope'))).toMatch(/not a recognised/);
    expect(rejected(writeShim("arb.cmd", "@echo off\r\ncalc.exe\r\n"))).toMatch(/not a recognised/);
    expect(rejected(writeShim("empty.bat", ""))).toMatch(/not a recognised/);
  });

  it("rejects extra commands smuggled around a valid shim line", () => {
    const body = shimText("node_modules\\fakepkg\\bin\\cli.js").replace("SETLOCAL", "SETLOCAL\r\ncalc.exe");
    expect(rejected(writeShim("smuggle.cmd", body))).toMatch(/beyond the standard npm shim/);
  });

  it("rejects extra node flags in the shim line and unsupported types", () => {
    const flagged = shimText("node_modules\\fakepkg\\bin\\cli.js").replace('"%_prog%"  "', '"%_prog%" --require x "');
    expect(rejected(writeShim("flag.cmd", flagged))).toMatch(/not a recognised/);
    expect(rejected(writeShim("x.ps1", "Write-Host hi"))).toMatch(/unsupported file type/);
  });

  it("rejects an oversized script", () => {
    expect(rejected(writeShim("big.cmd", "REM " + "x".repeat(20_000)))).toMatch(/too large/);
  });
});

describe.runIf(WIN)("spawnCli with a Windows shim (real harmless fixture)", () => {
  const env = (): NodeJS.ProcessEnv => ({ ...process.env, PATH: `${path.dirname(process.execPath)};${process.env.PATH ?? ""}` });

  it("runs the entry and passes metacharacter arguments as literal argv entries", async () => {
    const shim = writeShim("run.cmd", shimText("node_modules\\fakepkg\\bin\\cli.js"));
    const marker = path.join(dir, "INJECTED.txt");
    const nasty = [`a & echo pwn > "${marker}"`, "x | y", "%COMSPEC%", "^&", "a b  c", "$(whoami)", "`id`", "'; rm -rf /; '"];
    let out = "";
    const exit = await spawnCli({ argv: [shim, ...nasty], cwd: dir, timeoutMs: 15_000, baseEnv: env(), onStdout: (b) => (out += b.toString()) });
    expect(exit.spawnError).toBeUndefined();
    expect(exit.ok).toBe(true);
    expect(JSON.parse(out)).toEqual(nasty);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("reports a clear spawnError (not EINVAL) for an unsupported script, and runs nothing", async () => {
    const marker = path.join(dir, "RAN.txt");
    const shim = writeShim("evil.cmd", `@echo off\r\necho ran > "${marker}"\r\n`);
    const exit = await spawnCli({ argv: [shim], cwd: dir, timeoutMs: 5_000, baseEnv: env() });
    expect(exit.ok).toBe(false);
    expect(exit.spawnError).toMatch(/not a recognised npm command shim/);
    expect(fs.existsSync(marker)).toBe(false);
  });

  const treeRun = async (opts: { abort?: boolean; timeoutMs: number }) => {
    const shim = writeShim("tree.cmd", shimText("node_modules\\fakepkg\\bin\\cli.js"));
    const pidFile = path.join(dir, `grand-${Math.random().toString(36).slice(2)}.pid`);
    const ac = new AbortController();
    let leader = 0;
    let out = "";
    const p = spawnCli({
      argv: [shim, "tree", pidFile], cwd: dir, timeoutMs: opts.timeoutMs, baseEnv: env(), signal: ac.signal,
      onSpawn: (pid) => (leader = pid), onStdout: (b) => (out += b.toString()),
    });
    for (let i = 0; i < 100 && !out.includes("ready"); i++) await sleep(100);
    expect(out).toContain("ready");
    const grand = Number(fs.readFileSync(pidFile, "utf8"));
    expect(alive(leader)).toBe(true);
    expect(alive(grand)).toBe(true);
    if (opts.abort) ac.abort();
    return { exit: await p, leader, grand };
  };

  it("abort ends the leader AND its descendant", async () => {
    const { exit, leader, grand } = await treeRun({ abort: true, timeoutMs: 60_000 });
    expect(exit.aborted).toBe(true);
    await sleep(500);
    expect(alive(leader)).toBe(false);
    expect(alive(grand)).toBe(false);
  }, 30_000);

  it("deadline ends the leader AND its descendant", async () => {
    const { exit, leader, grand } = await treeRun({ timeoutMs: 1_500 });
    expect(exit.timedOut).toBe(true);
    await sleep(500);
    expect(alive(leader)).toBe(false);
    expect(alive(grand)).toBe(false);
  }, 30_000);

  it("does not touch an unrelated process during cancellation", async () => {
    const bystander = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
    try {
      await treeRun({ abort: true, timeoutMs: 60_000 });
      await sleep(300);
      expect(alive(bystander.pid!)).toBe(true);
    } finally {
      bystander.kill();
    }
  }, 30_000);
});
