/**
 * server/entry.test.ts — round S1, part B (serving on :3033).
 *
 * B1: VAULT_STUDIO_PORT overrides config `port` (default stays 5480; the bind
 *     host is unchanged).
 * B2: VAULT_STUDIO_EXTRA_ORIGINS adds exact http(s) origins to the auth Origin
 *     check (default none; anything that is not an exact origin is refused).
 * B3: starting the server through a SYMLINKED path (e.g. a /home/<u> that is a
 *     symlink to another directory) must still run main(). It used to compare
 *     import.meta.url with argv[1] literally, so the symlinked start exited
 *     silently with nothing listening.
 * The last test boots the real server/index.ts in a child process through a
 * symlink to the repo, with both env vars set, and checks all three at once.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ConfigSchema } from "../shared/types.js";
import { resolvePort } from "./config.js";
import { buildAllowedOrigins, parseExtraOrigins, requireAuth, resolveListen } from "./auth.js";
import { isEntryPoint } from "./entry.js";

/** Directory link: a junction on Windows (no privilege needed), a dir symlink elsewhere. Same confinement semantics via realpath. File symlinks stay fs.symlinkSync. */
function dirLink(target: string, linkPath: string): void {
  fs.symlinkSync(target, linkPath, process.platform === "win32" ? "junction" : "dir");
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vs-entry-"));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("B1: VAULT_STUDIO_PORT", () => {
  const cfg = (port?: number) => ConfigSchema.parse(port === undefined ? {} : { port });

  it("defaults to the config port, itself 5480 by default", () => {
    expect(resolvePort(cfg(), {})).toBe(5480);
    expect(resolvePort(cfg(6001), {})).toBe(6001);
  });

  it("the env var overrides the config port", () => {
    expect(resolvePort(cfg(6001), { VAULT_STUDIO_PORT: "3033" })).toBe(3033);
    expect(resolvePort(cfg(), { VAULT_STUDIO_PORT: " 3033 " })).toBe(3033);
    // Empty means unset.
    expect(resolvePort(cfg(6001), { VAULT_STUDIO_PORT: "" })).toBe(6001);
  });

  it("refuses a value that is not a whole port number 1-65535", () => {
    for (const bad of ["0", "65536", "-1", "80.5", "3033abc", "abc", "1e3", "0x50"]) {
      expect(() => resolvePort(cfg(), { VAULT_STUDIO_PORT: bad }), bad).toThrow(/VAULT_STUDIO_PORT/);
    }
  });
});

describe("B2: VAULT_STUDIO_EXTRA_ORIGINS", () => {
  it("is empty by default", () => {
    expect(parseExtraOrigins(undefined)).toEqual([]);
    expect(parseExtraOrigins("")).toEqual([]);
    expect(parseExtraOrigins(" , ")).toEqual([]);
  });

  it("parses comma-separated exact http(s) origins", () => {
    expect(parseExtraOrigins("http://localhost:13033, https://vault.example.com")).toEqual([
      "http://localhost:13033",
      "https://vault.example.com",
    ]);
  });

  it("refuses anything that is not an exact http(s) origin, naming the entry", () => {
    for (const bad of [
      "localhost:13033",
      "ftp://example.com",
      "javascript:alert(1)",
      "http://localhost:13033/",
      "http://localhost:13033/path",
      "http://user:pw@example.com",
      "http://example.com?x=1",
      "http://example.com#x",
      "*",
      "null",
      "HTTP://EXAMPLE.COM",
    ]) {
      expect(() => parseExtraOrigins(`http://localhost:13033,${bad}`), bad).toThrow(/VAULT_STUDIO_EXTRA_ORIGINS/);
    }
  });

  it("an extra origin passes the auth Origin check; an unlisted one is still 403", () => {
    const { allowedOrigins } = resolveListen(ConfigSchema.parse({ port: 3033 }), {
      VAULT_STUDIO_EXTRA_ORIGINS: "http://localhost:13033",
    });
    // The server's own origins are still there.
    for (const o of buildAllowedOrigins("127.0.0.1", 3033, false)) expect(allowedOrigins.has(o)).toBe(true);
    const mw = requireAuth({ token: "tok", allowedOrigins });
    const run = (origin: string) => {
      const res = { statusCode: 0, status(c: number) { this.statusCode = c; return this; }, json() { return this; } };
      let passed = false;
      mw({ headers: { origin, "x-vault-token": "tok" }, query: {} } as never, res as never, () => {
        passed = true;
      });
      return passed ? 200 : res.statusCode;
    };
    expect(run("http://localhost:13033")).toBe(200);
    expect(run("http://localhost:13034")).toBe(403);
    expect(run("https://localhost:13033")).toBe(403);
  });

  it("resolveListen keeps the bind host policy and reports the env port", () => {
    const r = resolveListen(ConfigSchema.parse({}), { VAULT_STUDIO_PORT: "3033" });
    expect(r).toMatchObject({ host: "127.0.0.1", remote: false, port: 3033 });
    expect(r.allowedOrigins.has("http://localhost:3033")).toBe(true);
    expect(r.allowedOrigins.has("http://localhost:5480")).toBe(false);
    expect(() => resolveListen(ConfigSchema.parse({ bindHost: "0.0.0.0" }), {})).toThrow(/non-loopback/);
  });
});

describe("B3: entry-point check compares real paths", () => {
  it("is true for the module's own path and for a path through a symlinked directory", () => {
    const realDir = path.join(tmp, "real", "server");
    fs.mkdirSync(realDir, { recursive: true });
    const file = path.join(realDir, "index.ts");
    fs.writeFileSync(file, "");
    dirLink(path.join(tmp, "real"), path.join(tmp, "link"));
    const url = pathToFileURL(file).href;
    expect(isEntryPoint(url, file)).toBe(true);
    expect(isEntryPoint(url, path.join(tmp, "link", "server", "index.ts"))).toBe(true);
    // The module URL itself may carry the symlinked path.
    expect(isEntryPoint(pathToFileURL(path.join(tmp, "link", "server", "index.ts")).href, file)).toBe(true);
  });

  it("is false for another file, a missing argv[1] or a missing path", () => {
    const a = path.join(tmp, "a.ts");
    const b = path.join(tmp, "b.ts");
    fs.writeFileSync(a, "");
    fs.writeFileSync(b, "");
    expect(isEntryPoint(pathToFileURL(a).href, b)).toBe(false);
    expect(isEntryPoint(pathToFileURL(a).href, undefined)).toBe(false);
    expect(isEntryPoint(pathToFileURL(a).href, path.join(tmp, "missing.ts"))).toBe(false);
  });

  it("a server started through a symlinked repo path runs main(), honours both env vars", async () => {
    const port = await freePort();
    const link = path.join(tmp, "repo-link");
    dirLink(repoRoot, link);
    const home = path.join(tmp, "home");
    const fakeUserHome = path.join(tmp, "user-home");
    const tmpdir = path.join(tmp, "tmpdir");
    for (const d of [home, fakeUserHome, tmpdir]) fs.mkdirSync(d);
    const child = spawn(process.execPath, [path.join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs"), path.join(link, "server", "index.ts")], {
      cwd: link,
      // Hermetic: own data home, own HOME (no ~/.kiro agents import), own TMPDIR
      // (the boot sweep only ever sees this test's temp dir).
      env: {
        PATH: process.env["PATH"] ?? "",
        HOME: fakeUserHome,
        TMPDIR: tmpdir,
        VAULT_STUDIO_HOME: home,
        VAULT_STUDIO_PORT: String(port),
        VAULT_STUDIO_EXTRA_ORIGINS: "http://localhost:13033",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    try {
      const out = await waitForLine(child, /listening on http:\/\/127\.0\.0\.1:(\d+)/, 30_000);
      expect(out[1]).toBe(String(port));
      const base = `http://127.0.0.1:${port}`;
      const token = fs.readFileSync(path.join(home, "token"), "utf8").trim();
      expect((await fetch(`${base}/api/sessions`)).status).toBe(401);
      expect((await fetch(`${base}/api/sessions`, { headers: { "x-vault-token": token } })).status).toBe(200);
      const fromTunnel = await fetch(`${base}/api/sessions`, { headers: { "x-vault-token": token, origin: "http://localhost:13033" } });
      expect(fromTunnel.status).toBe(200);
      const fromElsewhere = await fetch(`${base}/api/sessions`, { headers: { "x-vault-token": token, origin: "http://localhost:13099" } });
      expect(fromElsewhere.status).toBe(403);
    } finally {
      await stop(child);
    }
  }, 60_000);
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      const p = typeof addr === "object" && addr ? addr.port : 0;
      s.close(() => resolve(p));
    });
  });
}

/** Resolve with the first stdout match; reject on exit or timeout (with the output so far). */
function waitForLine(child: ChildProcess, re: RegExp, timeoutMs: number): Promise<RegExpMatchArray> {
  return new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error(`no match for ${re} within ${timeoutMs} ms; output:\n${buf}`)), timeoutMs);
    const onData = (d: Buffer) => {
      buf += d.toString("utf8");
      const m = re.exec(buf);
      if (m) {
        clearTimeout(timer);
        resolve(m);
      }
    };
    child.stdout!.on("data", onData);
    child.stderr!.on("data", (d: Buffer) => (buf += d.toString("utf8")));
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`server exited (code ${code}, signal ${signal}) before listening; output:\n${buf}`));
    });
  });
}

function stop(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode) return resolve();
    const t = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, 8000);
    child.once("exit", () => {
      clearTimeout(t);
      resolve();
    });
    child.kill("SIGTERM");
  });
}
