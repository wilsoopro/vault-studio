import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";
import { buildDesktopConfig, desktopCliBaseEnv, desktopHomeBases, desktopRequestAllowed, realResolve, resolveDesktopDataHome, runningDesktop, startDesktop, validateDataHome, type DesktopHandle } from "./desktop.js";
import { browserArgv, findBrowser } from "./desktop-browser.js";
import { cliEnv } from "./providers/cli/spawn.js";
import { folderGuard } from "./folders.js";

function get(port: number, p: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    // agent: false = a fresh connection each time, so a request after a restart on the same port never reuses a dead one.
    const req = http.request({ host: "127.0.0.1", port, path: p, headers, agent: false }, (res) => {
      let body = ""; res.on("data", (d) => (body += d)); res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject); req.end();
  });
}

/** A signed-in JSON write (the desktop gate allows a request with no Origin). */
function send(port: number, method: string, p: string, body: unknown, cookie: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: p, method, agent: false, headers: { "Content-Type": "application/json", Cookie: cookie } }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
    });
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}

/** Use the one-time link and return the session cookie. */
async function signIn(h: DesktopHandle): Promise<string> {
  const ok = await get(h.port, `/__desktop/open?n=${encodeURIComponent(h.nonce)}`, { Accept: "text/html" });
  return String(ok.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "";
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
  it("starts from a settings file that still names a retired agent CLI", () => {
    const ws = path.join(os.tmpdir(), "x", "workspace");
    const cfg = buildDesktopConfig({
      providers: { gemini: { type: "cli", cli: "gemini", managed: "cli-toggle" }, kiro: { type: "cli", cli: "kiro", managed: "cli-toggle" } },
      cliTools: { gemini: { engineEnabled: true }, kiro: { engineEnabled: true } },
      defaultProvider: "gemini",
      defaultModel: "default",
    }, ws, 5555);
    expect(Object.keys(cfg.providers)).toEqual(["kiro"]);
    expect(cfg.defaultProvider).toBe("kiro");
    expect(Object.keys(cfg.cliTools ?? {})).toEqual(["kiro"]);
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

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// A data home must sit inside an authorised folder; the project is one. `.vitest/` is
// gitignored and skipped by the leak scan, so fixtures never touch a real data home.
const fixtureBase = path.join(projectRoot, ".vitest", "desktop-tests");

describe("desktop link and data home hardening", () => {
  let dir = "";
  afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); dir = ""; });

  it("refuses paths in the app's own data home other than the dedicated subfolders", () => {
    // Paths are only validated here, never created or read.
    const studioHome = path.dirname(desktopHomeBases()[0]!);
    for (const p of [studioHome, path.join(studioHome, "agents"), path.join(studioHome, "memory"), path.join(studioHome, "secrets", "x")]) {
      expect(() => resolveDesktopDataHome({ VAULT_DESKTOP_DATA_HOME: p }, projectRoot)).toThrow(/authorised|too broad/);
    }
    expect(() => resolveDesktopDataHome({ VAULT_DESKTOP_DATA_HOME: path.join(studioHome, "tmp", "desk-x") }, projectRoot)).not.toThrow();
    expect(() => resolveDesktopDataHome({ VAULT_DESKTOP_DATA_HOME: path.join(studioHome, "desktop") }, projectRoot)).not.toThrow();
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

  it("keeps a folder the user added outside the workspace, and still drops the home, the whole disk, credential, hidden and data-home folders", () => {
    fs.mkdirSync(fixtureBase, { recursive: true });
    dir = fs.mkdtempSync(path.join(fixtureBase, "vs-keep-"));
    const data = path.join(dir, "data");
    const ws = path.join(data, "workspace");
    fs.mkdirSync(path.join(data, "builds"), { recursive: true });
    fs.mkdirSync(ws);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-fakehome-"));
    try {
      const projects = path.join(home, "projects");
      const ssh = path.join(home, ".ssh");
      const hidden = path.join(home, ".cache", "x");
      for (const d of [projects, ssh, hidden]) fs.mkdirSync(d, { recursive: true });
      const link = path.join(home, "link-to-ssh");
      fs.symlinkSync(ssh, link, "junction");
      const file = path.join(home, "note.txt");
      fs.writeFileSync(file, "x");
      const saved = [
        ws, projects,
        home, path.parse(home).root, path.dirname(home), // the home, the whole disk, a folder holding the home
        ssh, hidden, link, // a credential folder, a hidden folder, a link that leads to a credential folder
        path.join(home, "gone"), file, "projects", // missing, not a folder, not absolute
        data, path.join(data, "builds"), dir, // the data home, a folder inside it, a folder holding it
      ];
      const cfg = buildDesktopConfig({ workspaceRoots: saved }, ws, 5555, folderGuard(data, home));
      expect(cfg.workspaceRoots).toEqual([ws, projects]);
      // Without the folder rules nothing outside the workspace is kept (the old behaviour).
      expect(buildDesktopConfig({ workspaceRoots: [ws, projects] }, ws, 5555).workspaceRoots).toEqual([ws]);
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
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

  it("the folder picker and the folder rules use the real home; a folder the user adds survives a restart; New project never lands in the data home", async () => {
    dir = testDir();
    const data = path.join(dir, "data");
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-fakehome-"));
    try {
      const projects = path.join(home, "projects");
      const ssh = path.join(home, ".ssh");
      for (const d of [projects, ssh]) fs.mkdirSync(d);
      h = await startDesktop({ dataHome: data, guardHome: home });
      let cookie = await signIn(h);
      const json = (r: { body: string }): Record<string, unknown> => JSON.parse(r.body) as Record<string, unknown>;

      // The picker opens on the real home and shows its folders; credential folders are never listed or opened.
      const top = await get(h.port, "/api/fs/dirs", { Cookie: cookie });
      expect(top.status).toBe(200);
      expect(String(json(top)["path"]).toLowerCase()).toBe(fs.realpathSync(home).toLowerCase());
      expect((json(top)["entries"] as { name: string }[]).map((e) => e.name)).toEqual(["projects"]);
      expect((await get(h.port, `/api/fs/dirs?path=${encodeURIComponent(ssh)}`, { Cookie: cookie })).status).toBe(403);

      const rootsNow = async (): Promise<string[]> => ((json(await get(h!.port, "/api/config/roots", { Cookie: cookie }))["roots"] as { path: string }[]) ?? []).map((r) => r.path);
      const [ws] = await rootsNow();
      expect(ws).toBe(h.workspace);

      // Only the built-in workspace (inside the data home): New project says what to do and creates nothing.
      const none = await send(h.port, "POST", "/api/builds/projects/new", { name: "Demo" }, cookie);
      expect(none.status).toBe(409);
      expect(String(json(none)["error"])).toMatch(/Settings/);
      expect(fs.readdirSync(h.workspace)).toEqual([]);

      // The home itself and a credential folder are refused as new folders.
      const cred = await send(h.port, "PUT", "/api/config/roots", { workspaceRoots: [ws, ssh] }, cookie);
      expect(cred.status).toBe(400);
      expect(String(json(cred)["error"])).toMatch(/credential/);
      const whole = await send(h.port, "PUT", "/api/config/roots", { workspaceRoots: [ws, home] }, cookie);
      expect(whole.status).toBe(400);
      expect(String(json(whole)["error"])).toMatch(/home folder/);

      // A folder inside the home is accepted, and New project is created there.
      expect((await send(h.port, "PUT", "/api/config/roots", { workspaceRoots: [ws, projects] }, cookie)).status).toBe(200);
      const made = await send(h.port, "POST", "/api/builds/projects/new", { name: "Demo" }, cookie);
      expect(made.status).toBe(201);
      const repo = String((json(made)["project"] as { repoPath: string }).repoPath);
      expect(repo.toLowerCase()).toBe(path.join(fs.realpathSync(projects), "demo").toLowerCase());
      expect(fs.existsSync(path.join(repo, ".git"))).toBe(true);
      expect(fs.readdirSync(h.workspace)).toEqual([]);
      // A project that cannot be registered leaves no half-made folder behind.
      const refused = await send(h.port, "POST", "/api/builds/projects/new", { name: "Orphan", engine: "e".repeat(65) }, cookie);
      expect(refused.status).toBe(400);
      expect(fs.existsSync(path.join(projects, "orphan"))).toBe(false);

      // Restart: the added folder is still there.
      await h.stop(); h = undefined;
      h = await startDesktop({ dataHome: data, guardHome: home });
      cookie = await signIn(h);
      expect(await rootsNow()).toEqual([ws, projects]);
    } finally {
      await h?.stop(); h = undefined;
      fs.rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);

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
