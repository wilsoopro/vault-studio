/**
 * server/doctor.test.ts — scripts/doctor.mjs (overhaul W3-H): the line
 * formatter, the Node-version gate against fake version objects, masking,
 * and one end-to-end run against a temp data home.
 */
import { describe, it, expect, afterEach } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkBudget, checkNode, checkSetup, formatLine, loginUrl, maskToken, scrub, summarize } from "../scripts/doctor.mjs";

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "doctor.mjs");

describe("doctor helpers", () => {
  it("formats aligned PASS/WARN/FAIL lines and a summary with the exit code", () => {
    expect(formatLine({ level: "PASS", label: "node", detail: "v22.5.0" })).toBe("PASS  node             v22.5.0");
    expect(formatLine({ level: "FAIL", label: "web build", detail: "x" })).toBe("FAIL  web build        x");
    expect(summarize([{ level: "PASS", label: "a", detail: "" }, { level: "WARN", label: "b", detail: "" }])).toEqual({ line: "doctor: 1 pass, 1 warn, 0 fail", exitCode: 0 });
    expect(summarize([{ level: "FAIL", label: "a", detail: "" }]).exitCode).toBe(1);
  });

  it("gates on Node 22, warns below 22.5 (node:sqlite)", () => {
    expect(checkNode({ node: "20.17.0" }).level).toBe("FAIL");
    expect(checkNode({ node: "21.7.3" }).level).toBe("FAIL");
    expect(checkNode({ node: "22.4.1" }).level).toBe("WARN");
    expect(checkNode({ node: "22.5.0" })).toEqual({ level: "PASS", label: "node", detail: "v22.5.0 (>= 22)" });
    expect(checkNode({ node: "24.1.0" }).level).toBe("PASS");
    expect(checkNode({ node: "" }).level).toBe("FAIL");
    expect(checkNode({}).level).toBe("FAIL");
  });

  it("masks all but the last 4 token characters and never leaks an account number", () => {
    expect(maskToken("0123456789abcdef")).toBe("****cdef");
    expect(maskToken("abc")).toBe("****");
    expect(loginUrl("0.0.0.0", 5480, "secret-token-wxyz")).toBe("http://127.0.0.1:5480/login?token=****wxyz");
    expect(loginUrl("::1", 9, "zzzz1234")).toBe("http://[::1]:9/login?token=****1234");
    const acct = "1234567" + "89012";
    expect(scrub(`An error occurred for ${acct}\nsecond line`)).toBe("An error occurred for <account>");
    expect(checkBudget({ mode: "off" }).level).toBe("WARN");
    expect(checkBudget({ mode: "block", monthlyUsd: 100, warnAtPct: 80, allowUnpriced: true }).detail).toBe("block at $100 a month, warn at 80%, unpriced models allowed");
  });

  it("S7: setup is incomplete (WARN, with the wizard URL) until setup.json has completedAt", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-doctor-setup-"));
    try {
      expect(checkSetup(home, "0.0.0.0", 5480)).toEqual({ level: "WARN", label: "setup", detail: "Setup: incomplete (run the wizard at http://127.0.0.1:5480/?setup=1)" });
      fs.writeFileSync(path.join(home, "setup.json"), JSON.stringify({ tested: {} }));
      expect(checkSetup(home, "127.0.0.1", 9).level).toBe("WARN");
      fs.writeFileSync(path.join(home, "setup.json"), "{broken");
      expect(checkSetup(home, "127.0.0.1", 9).level).toBe("WARN");
      fs.writeFileSync(path.join(home, "setup.json"), JSON.stringify({ completedAt: "2026-10-10T07:00:00.000Z" }));
      expect(checkSetup(home, "127.0.0.1", 9)).toEqual({ level: "PASS", label: "setup", detail: "wizard finished 2026-10-10" });
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("doctor end to end", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  async function freePort(): Promise<number> {
    return new Promise((resolve) => {
      const s = net.createServer().listen(0, "127.0.0.1", () => {
        const p = (s.address() as net.AddressInfo).port;
        s.close(() => resolve(p));
      });
    });
  }

  function runIn(home: string, port: number) {
    const env = { ...process.env, VAULT_STUDIO_HOME: home, VAULT_STUDIO_PORT: String(port), PATH: "" };
    return spawnSync(process.execPath, [script], { encoding: "utf8", env, timeout: 60_000 });
  }

  it("checks a temp home: config PASS, token masked, data home writable", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-doctor-"));
    dirs.push(home);
    const token = "f".repeat(60) + "9a8b";
    fs.writeFileSync(path.join(home, "token"), token + "\n");
    fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", workspaceRoots: [home] }));
    const port = await freePort();
    const r = runIn(home, port);
    expect(r.stdout).toMatch(/^PASS {2}config/m);
    expect(r.stdout).toMatch(/^PASS {2}data home +writable/m);
    expect(r.stdout).toContain(`login URL http://127.0.0.1:${port}/login?token=****9a8b`);
    expect(r.stdout).not.toContain(token);
    expect(r.stdout).toMatch(new RegExp(`^PASS {2}port +127\\.0\\.0\\.1:${port} is free`, "m"));
    expect(r.stdout).toMatch(/^WARN {2}budget/m);
    expect(r.stdout).toContain(`Setup: incomplete (run the wizard at http://127.0.0.1:${port}/?setup=1)`);
    expect(r.stdout).toMatch(/^doctor: \d+ pass, \d+ warn, \d+ fail$/m);
    expect(fs.readdirSync(home).sort()).toEqual(["config.json", "token"]);
  });

  it("FAILs (exit 1) on a config that does not match the schema", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-doctor-"));
    dirs.push(home);
    fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ port: "not-a-number" }));
    const r = runIn(home, await freePort());
    expect(r.stdout).toMatch(/^FAIL {2}config +config\.json does not match the schema/m);
    expect(r.status).toBe(1);
  });

  it("FAILs the port when another program holds it, and never sends the token there", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-doctor-"));
    dirs.push(home);
    fs.writeFileSync(path.join(home, "token"), "t".repeat(60) + "zz11\n");
    fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ providers: { mock: { type: "mock" } }, defaultProvider: "mock" }));
    const seen: string[] = [];
    const other = http.createServer((req, res) => {
      seen.push(String(req.headers["x-vault-token"] ?? ""));
      res.writeHead(404).end("nope");
    });
    await new Promise<void>((r) => other.listen(0, "127.0.0.1", () => r()));
    const port = (other.address() as net.AddressInfo).port;
    try {
      const env = { ...process.env, VAULT_STUDIO_HOME: home, VAULT_STUDIO_PORT: String(port), PATH: "" };
      const r = await new Promise<{ stdout: string; code: number | null }>((resolve) => {
        const c = spawn(process.execPath, [script], { env });
        let out = "";
        c.stdout.on("data", (d: Buffer) => { out += d.toString(); });
        c.on("close", (code) => resolve({ stdout: out, code }));
      });
      expect(r.stdout).toMatch(new RegExp(`^FAIL {2}port +127\\.0\\.0\\.1:${port} is in use by another program`, "m"));
      expect(r.code).toBe(1);
      expect(seen.every((t) => t === "")).toBe(true);
    } finally {
      await new Promise<void>((r) => other.close(() => r()));
    }
  });
});
