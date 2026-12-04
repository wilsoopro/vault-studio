import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";
import { buildDesktopConfig, desktopCliBaseEnv, desktopRequestAllowed, realResolve, resolveDesktopDataHome, runningDesktop, startDesktop, validateDataHome, type DesktopHandle } from "./desktop.js";
import { browserArgv, findBrowser } from "./desktop-browser.js";
import { cliEnv } from "./providers/cli/spawn.js";

function get(port: number, p: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: p, headers }, (res) => {
      let body = ""; res.on("data", (d) => (body += d)); res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject); req.end();
  });
}

describe("desktop pure rules", () => {
  it("hands agent CLIs the whole environment for the scrubber, and only decides whether PATH is visible (2026-11-01 fix)", () => {
    const env = {
      Path: "C:\\tools;C:\\Windows", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local", APPDATA: "C:\\Users\\me\\AppData\\Roaming",
      USERPROFILE: "C:\\Users\\me", TEMP: "C:\\tmp", SystemRoot: "C:\\Windows", AWS_SECRET_ACCESS_KEY: "nope", VAULT_STUDIO_HOME: "C:\\data", MY_TOKEN: "x",
    };
    const open = desktopCliBaseEnv(env, true);
    expect(open.PATH).toBe("C:\\tools;C:\\Windows");
    expect(Object.keys(open).filter((k) => /^path$/i.test(k))).toEqual(["PATH"]); // one spelling only (Windows is case-insensitive)
    expect(open.LOCALAPPDATA).toBe(env.LOCALAPPDATA);
    const closed = desktopCliBaseEnv(env, false);
    expect(closed.PATH).toBe("");
    expect(closed.LOCALAPPDATA).toBe(env.LOCALAPPDATA);
    expect(closed.USERPROFILE).toBe(env.USERPROFILE);
    // The scrubber still applies on every spawn: the Windows essentials a CLI (or its tool-manager shim)
    // needs survive, secrets, AWS identity and the data home never reach it.
    const scrubbed = cliEnv(desktopCliBaseEnv(env, true));
    expect(scrubbed.PATH).toBe(env.Path);
    for (const k of ["LOCALAPPDATA", "APPDATA", "USERPROFILE", "TEMP", "SystemRoot"] as const) expect(scrubbed[k], k).toBe(env[k]);
    for (const k of ["AWS_SECRET_ACCESS_KEY", "VAULT_STUDIO_HOME", "MY_TOKEN"]) expect(scrubbed[k], k).toBeUndefined();
  });
  it("accepts only the exact loopback host/origin", () => {
    expect(desktopRequestAllowed("127.0.0.1:5000", undefined, 5000)).toBe(true);
    expect(desktopRequestAllowed("127.0.0.1:5000", "http://127.0.0.1:5000", 5000)).toBe(true);
    for (const h of ["localhost:5000", "evil.example:5000", "127.0.0.1:5001", "127.0.0.1", undefined]) expect(desktopRequestAllowed(h, undefined, 5000)).toBe(false);
    for (const o of ["http://evil.example", "http://localhost:5000", "null", "http://127.0.0.1:1", "https://127.0.0.1:5000"]) expect(desktopRequestAllowed("127.0.0.1:5000", o, 5000)).toBe(false);
  });
  it("lets a userscript manager reach only the sensor ingest and read-only policy, with the Host rule intact", () => {
    const ext = "chrome-extension://abcdefghijklmnop";
    expect(desktopRequestAllowed("127.0.0.1:5000", ext, 5000, "POST", "/api/capture/events")).toBe(true);
    expect(desktopRequestAllowed("127.0.0.1:5000", "https://app.example.com", 5000, "POST", "/api/capture/events")).toBe(true);
    expect(desktopRequestAllowed("127.0.0.1:5000", ext, 5000, "GET", "/api/capture/policy")).toBe(true);
    expect(desktopRequestAllowed("127.0.0.1:5000", "https://app.example.com", 5000, "GET", "/api/capture/policy")).toBe(true);
    for (const [m, p] of [["POST", "/api/capture/policy"], ["GET", "/api/capture/policy/"], ["GET", "/api/capture/rules"], ["POST", "/api/capture/rules/apply"], ["GET", "/api/capture/events"], ["DELETE", "/api/capture/events"], ["POST", "/api/capture/events/"], ["POST", "/api/capture/import"], ["POST", "/api/capture/installs"], ["POST", "/api/config/home"], ["POST", "/API/CAPTURE/EVENTS"]] as const) {
      expect(desktopRequestAllowed("127.0.0.1:5000", ext, 5000, m, p), `${m} ${p}`).toBe(false);
    }
    for (const h of ["evil.example:5000", "localhost:5000", "127.0.0.1:5001", undefined]) {
      expect(desktopRequestAllowed(h, ext, 5000, "POST", "/api/capture/events")).toBe(false);
      expect(desktopRequestAllowed(h, ext, 5000, "GET", "/api/capture/policy")).toBe(false);
    }
  });
  it("forces boundary settings even if config.json tries to widen them", () => {
    const ws = path.join(os.tmpdir(), "x", "workspace");
    const cfg = buildDesktopConfig({ bindHost: "0.0.0.0", allowRemote: true, workspaceRoots: [os.homedir(), "C:\\", path.join(ws, "sub")], killSwitch: false }, ws, 5555);
    expect(cfg.bindHost).toBe("127.0.0.1");
    expect(cfg.allowRemote).toBe(false);
    expect(cfg.workspaceRoots).toEqual([path.join(ws, "sub")]);
    expect(cfg.killSwitch).toBe(false); // an explicit user choice persists
    const fresh = buildDesktopConfig(undefined, ws, 5555);
    expect(fresh.killSwitch).toBe(true);
    expect(fresh.providers).toEqual({});
    expect(fresh.workspaceRoots).toEqual([ws]);
  });
  it("rejects broad or unauthorised data homes", () => {
    const base = path.join(os.tmpdir(), "vs-base");
    expect(() => validateDataHome("relative", [base], [])).toThrow();
    expect(() => validateDataHome(path.parse(base).root, [base], [])).toThrow();
    expect(() => validateDataHome(os.tmpdir(), [os.tmpdir()], [path.join(os.tmpdir(), "vs-base")])).toThrow(/too broad/);
    expect(() => validateDataHome(path.join(os.homedir(), "Elsewhere"), [base], [])).toThrow(/authorised/);
    expect(validateDataHome(path.join(base, "d"), [base], [])).toBe(realResolve(path.join(base, "d")));
  });
  it("finds Edge before Chrome and builds argv without shell syntax", () => {
    const env = { ProgramFiles: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)", LOCALAPPDATA: "C:\\L" };
    expect(findBrowser(env, (p) => p.includes("chrome") || p.includes("msedge"))?.name).toBe("edge");
    expect(findBrowser(env, (p) => p.includes("chrome"))?.name).toBe("chrome");
    expect(findBrowser(env, () => false)).toBeUndefined();
    const argv = browserArgv("http://127.0.0.1:5000/__desktop/open?n=a", "C:\\p q");
    expect(argv[0]).toBe("--app=http://127.0.0.1:5000/__desktop/open?n=a");
    expect(argv[1]).toBe("--user-data-dir=C:\\p q");
    expect(() => browserArgv("http://example.com/", "C:\\p")).toThrow();
    expect(() => browserArgv("http://localhost:5000/", "C:\\p")).toThrow();
  });
});

describe("desktop link and ~/.aki hardening", () => {
  const fixtureBase = path.join(os.homedir(), ".aki", "tmp", "vault-studio-desktop-tests");
  let dir = "";
  afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); dir = ""; });
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

  it("refuses ~/.aki paths other than the dedicated subfolders", () => {
    const aki = path.join(os.homedir(), ".aki");
    for (const p of [aki, path.join(aki, "profiles_v3"), path.join(aki, "memories"), path.join(aki, "credentials", "x")]) {
      expect(() => resolveDesktopDataHome({ VAULT_DESKTOP_DATA_HOME: p }, projectRoot)).toThrow(/authorised|too broad/);
    }
    expect(() => resolveDesktopDataHome({ VAULT_DESKTOP_DATA_HOME: path.join(aki, "tmp", "desk-x") }, projectRoot)).not.toThrow();
  });

  it("allows a data home in the folder two levels up only when it is a real Obsidian vault", () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-vault-"));
    const project = path.join(dir, "Personal Projects", "studio");
    fs.mkdirSync(project, { recursive: true });
    const inVault = path.join(dir, "Raw", "desk-data");
    const pick = (p: string): string => resolveDesktopDataHome({ VAULT_DESKTOP_DATA_HOME: p }, project);
    // an unzipped copy somewhere else (no .obsidian) must not widen its own data home
    expect(() => pick(inVault)).toThrow(/authorised/);
    // a plain file called .obsidian is not a vault
    fs.writeFileSync(path.join(dir, ".obsidian"), "");
    expect(() => pick(inVault)).toThrow(/authorised/);
    fs.rmSync(path.join(dir, ".obsidian"));
    fs.mkdirSync(path.join(dir, ".obsidian"));
    expect(pick(inVault)).toBe(realResolve(inVault));
    // the Vault itself stays too broad, and the project default is always allowed
    expect(() => pick(dir)).toThrow(/too broad/);
    expect(resolveDesktopDataHome({}, project)).toBe(realResolve(path.join(project, ".desktop-data")));
    expect(fs.existsSync(inVault)).toBe(false);
  });

  it("refuses a data home that is a junction leading outside the allowed folders", () => {
    fs.mkdirSync(fixtureBase, { recursive: true });
    dir = fs.mkdtempSync(path.join(fixtureBase, "vs-link-"));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "vs-outside-target-"));
    try {
      const link = path.join(dir, "link");
      fs.symlinkSync(outside, link, "junction");
      expect(validateDataHome(path.join(dir, "ok"), [dir], [])).toBe(realResolve(path.join(dir, "ok")));
      expect(() => validateDataHome(path.join(link, "data"), [dir], [])).toThrow(/authorised/);
      expect(fs.existsSync(path.join(outside, "data"))).toBe(false);
    } finally { fs.rmSync(outside, { recursive: true, force: true }); }
  });

  it("drops persisted workspace roots that are junctions out of the workspace, and refuses an escaping workspace/", async () => {
    fs.mkdirSync(fixtureBase, { recursive: true });
    dir = fs.mkdtempSync(path.join(fixtureBase, "vs-ws-"));
    const ws = path.join(dir, "workspace");
    fs.mkdirSync(ws);
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "vs-outside-target-"));
    try {
      const evil = path.join(ws, "evil");
      fs.symlinkSync(outside, evil, "junction");
      const good = path.join(ws, "good");
      fs.mkdirSync(good);
      const cfg = buildDesktopConfig({ workspaceRoots: [evil, good] }, ws, 5555);
      expect(cfg.workspaceRoots).toEqual([good]);
      // a pre-existing workspace/ junction fails startup before any listener
      fs.rmSync(ws, { recursive: true, force: true });
      fs.symlinkSync(outside, ws, "junction");
      await expect(startDesktop({ dataHome: dir })).rejects.toThrow(/escapes the data home/);
    } finally { fs.rmSync(outside, { recursive: true, force: true }); }
  });
});

describe("desktop server boot", () => {
  const fixtureBase = path.join(os.homedir(), ".aki", "tmp", "vault-studio-desktop-tests");
  const testDir = (): string => {
    fs.mkdirSync(fixtureBase, { recursive: true });
    return fs.mkdtempSync(path.join(fixtureBase, "vs-test-"));
  };
  let h: DesktopHandle | undefined;
  let dir = "";
  afterEach(async () => { await h?.stop(); h = undefined; if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

  it("rejects non-loopback bind options before touching disk", async () => {
    dir = testDir();
    const data = path.join(dir, "data");
    for (const bindHost of ["0.0.0.0", "::", "localhost", "192.168.1.5", "::1"]) await expect(startDesktop({ dataHome: data, bindHost })).rejects.toThrow(/loopback|bind/i);
    await expect(startDesktop({ dataHome: data, port: 70000 })).rejects.toThrow();
    expect(fs.existsSync(data)).toBe(false);
  });

  it("rejects an unauthorized data home before creating it", async () => {
    const outside = path.join(os.tmpdir(), `vs-outside-${process.pid}-${Date.now()}`);
    await expect(startDesktop({ dataHome: outside })).rejects.toThrow(/authorised/);
    expect(fs.existsSync(outside)).toBe(false);
  });

  it("boots on a free loopback port, enforces host/origin, one-use nonce, persists, drains", async () => {
    dir = testDir();
    const data = path.join(dir, "data");
    h = await startDesktop({ dataHome: data });
    expect(h.port).toBeGreaterThan(0);
    expect(fs.existsSync(path.join(data, "workspace"))).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(data, "config.json"), "utf8")).killSwitch).toBe(true);
    // wrong Host and wrong Origin refused
    expect((await get(h.port, "/api/config", { Host: `localhost:${h.port}` })).status).toBe(403);
    expect((await get(h.port, "/api/config", { Origin: "http://evil.example" })).status).toBe(403);
    // the sensor ingest is reached from a browser extension: past the gate, then judged by its own secret check
    const ingest = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const r = http.request({ host: "127.0.0.1", port: h!.port, path: "/api/capture/events", method: "POST", headers: { Origin: "chrome-extension://abcdefghijklmnop", "Content-Type": "application/json", Authorization: "Bearer wrong" } }, (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      });
      r.on("error", reject);
      r.end(JSON.stringify({ events: [] }));
    });
    expect(ingest.body).not.toContain("Desktop accepts only");
    expect([401, 403]).toContain(ingest.status);
    const policy = await get(h.port, "/api/capture/policy", { Origin: "chrome-extension://abcdefghijklmnop", Authorization: "Bearer wrong" });
    expect(policy.status).toBe(401);
    expect(JSON.parse(policy.body)).toEqual({ error: "invalid capture secret" });
    expect(policy.headers["access-control-allow-origin"]).toBeUndefined();
    expect((await get(h.port, "/api/capture/policy/", { Origin: "chrome-extension://abcdefghijklmnop" })).status).toBe(403);
    // unauthenticated API refused by existing auth
    expect([401, 403]).toContain((await get(h.port, "/api/config")).status);
    // bad nonce refused; good nonce signs in once
    expect((await get(h.port, "/__desktop/open?n=nope")).status).toBe(403);
    const ok = await get(h.port, `/__desktop/open?n=${encodeURIComponent(h.nonce)}`, { Accept: "text/html" });
    expect(ok.status).toBeGreaterThanOrEqual(300);
    expect(ok.status).toBeLessThan(400);
    const cookie = String(ok.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "";
    expect(cookie).toContain("vault_token");
    expect(h.nonce).toBe("");
    expect((await get(h.port, "/api/config", { Cookie: cookie })).status).toBe(200);
    const again = await get(h.port, "/__desktop/open?n=");
    expect(again.status).toBe(403);
    // token is stored in the data home, never inside the redirect target or body
    expect(ok.headers["location"] ?? "").not.toContain("token=");
    await h.stop(); h = undefined;
    // restart: persisted state reused
    const token = fs.readFileSync(path.join(data, "token"), "utf8");
    h = await startDesktop({ dataHome: data });
    expect(fs.readFileSync(path.join(data, "token"), "utf8")).toBe(token);
  }, 30_000);

  it("refuses a second launch on a data home another live launcher owns, and ignores a stale lock", async () => {
    dir = testDir();
    const data = path.join(dir, "data");
    h = await startDesktop({ dataHome: data });
    const lockFile = path.join(data, "desktop.lock");
    expect(JSON.parse(fs.readFileSync(lockFile, "utf8"))).toEqual({ pid: process.pid, port: h.port });
    // Our own lock never blocks us (a restart inside one process).
    expect(await runningDesktop(data)).toBeUndefined();

    // Another live process (the test runner's parent) holding the same port.
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.ppid, port: h.port }));
    const lastPort = fs.readFileSync(path.join(data, "last-port"), "utf8");
    await expect(startDesktop({ dataHome: data })).rejects.toThrow(/already running \(port \d+\)/);
    expect(fs.readFileSync(path.join(data, "last-port"), "utf8")).toBe(lastPort);

    // Stale: the process is alive but nothing answers on the port.
    const port = h.port;
    await h.stop(); h = undefined;
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.ppid, port }));
    expect(await runningDesktop(data)).toBeUndefined();
    // Stale: no such process, bad shapes.
    fs.writeFileSync(lockFile, JSON.stringify({ pid: 2 ** 30, port }));
    expect(await runningDesktop(data)).toBeUndefined();
    fs.writeFileSync(lockFile, "not json");
    expect(await runningDesktop(data)).toBeUndefined();
    h = await startDesktop({ dataHome: data });
    expect(JSON.parse(fs.readFileSync(lockFile, "utf8")).pid).toBe(process.pid);
  }, 30_000);
});
