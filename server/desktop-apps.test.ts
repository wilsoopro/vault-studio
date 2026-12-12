/**
 * server/desktop-apps.test.ts — Desktop apps: the helper protocol (argv, stdin lines, stdout events),
 * the session state machine and the routes, with a fake helper process. Nothing here starts
 * PowerShell or a real app; the live Windows check is described in docs/DESKTOP-APPS.md.
 */
import { EventEmitter } from "node:events";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import http from "node:http";
import path from "node:path";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import { DESKTOP_APP_IDS, DOCK_MODES, DockGeometrySchema, dockIsActive, type DockSessionView } from "../shared/desktop-apps.js";
import type { AuditEntry } from "./approval/audit.js";
import {
  applyHelperEvent,
  createDesktopApps,
  geometryLine,
  helperArgv,
  HELPER_SCRIPT,
  isLoopbackAddress,
  isLoopbackHostHeader,
  isLoopbackOrigin,
  notFromThisComputer,
  parseHelperLine,
  powershellPath,
  sessionAfterExit,
} from "./desktop-apps.js";

/** A stand-in helper process: records stdin lines, writes events on stdout when told. */
class FakeHelper extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly lines: string[] = [];
  stdinEnded = false;
  constructor(readonly args: readonly string[]) {
    super();
    this.stdin.on("data", (b: Buffer) => this.lines.push(...b.toString("utf8").split("\n").filter(Boolean)));
    this.stdin.on("finish", () => (this.stdinEnded = true));
  }
  say(event: Record<string, unknown>): void {
    this.stdout.write(JSON.stringify(event) + "\n");
  }
  exit(code: number, stderr = ""): void {
    if (stderr) this.stderr.write(stderr);
    this.stdout.end();
    this.stderr.end();
    setTimeout(() => this.emit("close", code), 20);
  }
  kill(): boolean {
    this.exit(1);
    return true;
  }
}

async function until(check: () => boolean | Promise<boolean>, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const VIEWPORT = { x: 120, y: 90, w: 760, h: 480, vw: 1184, vh: 781, dpr: 1.25 };

describe("helper protocol (pure)", () => {
  it("runs Windows PowerShell by its absolute path with the repo's helper script and fixed flags", () => {
    expect(powershellPath({ SystemRoot: "C:\\Windows" })).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(powershellPath({})).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    const argv = helperArgv({ SystemRoot: "D:\\Win" }, ["-Action", "dock", "-App", "claude", "-Marker", "abc123abc123"]);
    expect(argv).toEqual(["D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", HELPER_SCRIPT, "-Action", "dock", "-App", "claude", "-Marker", "abc123abc123"]);
    expect(fs.existsSync(HELPER_SCRIPT)).toBe(true);
    expect(HELPER_SCRIPT.split(path.sep).slice(-3)).toEqual(["scripts", "windows", "desktop-apps.ps1"]);
  });

  it("the script accepts exactly the app ids the server offers", () => {
    const ps1 = fs.readFileSync(HELPER_SCRIPT, "utf8");
    const set = /\[ValidateSet\(([^)]*)\)\]\s*\[string\]\$App/.exec(ps1)?.[1];
    expect(set?.split(",").map((s) => s.trim().replace(/'/g, ""))).toEqual([...DESKTOP_APP_IDS]);
    for (const id of DESKTOP_APP_IDS) expect(ps1).toMatch(new RegExp(`^\\s*${id}\\s*=\\s*@\\{`, "m"));
  });

  it("Chrome never docks a Studio window and never takes over another Chrome window", () => {
    const ps1 = fs.readFileSync(HELPER_SCRIPT, "utf8");
    const entry = (id: string): string => new RegExp(`^\\s*${id}\\s*=\\s*@\\{(.*)\\}\\s*$`, "m").exec(ps1)?.[1] ?? "";
    expect(entry("chrome")).toMatch(/Names = @\('Google Chrome'\)/);
    expect(entry("chrome")).toMatch(/SkipTitles = @\('Vault Studio', 'vs-dock:'\)/);
    expect(entry("chrome")).toMatch(/FollowNewWindow = \$false/);
    // The single-window apps keep following a window they swap while restoring.
    for (const id of ["claude", "antigravity"]) expect(entry(id)).toMatch(/FollowNewWindow = \$true/);
    // Both rules reach the native code on every path that picks or follows a window.
    expect(ps1).toMatch(/FindAppWindow\(\$info\.Folder, \$info\.SkipTitles\)/);
    expect(ps1).toMatch(/WaitAppWindow\(\$info\.Folder, 60000, \$info\.SkipTitles\)/);
    expect(ps1).toMatch(/Run\(\$h, \$info\.Folder, \$Marker, \$info\.SkipTitles, \$info\.FollowNewWindow, \(\$Mode -eq 'embed'\)\)/);
    expect(ps1).not.toMatch(/FindAppWindow\(\$info\.Folder\)/);
    expect(ps1).toMatch(/followNewWindow \? FindAppWindow\(folder, skipTitles\) : IntPtr\.Zero/);
    expect(ps1).toMatch(/if \(app == studio\)/);
  });

  it("the script accepts exactly the modes the server offers, and docks when none is given", () => {
    const ps1 = fs.readFileSync(HELPER_SCRIPT, "utf8");
    const set = /\[ValidateSet\(([^)]*)\)\]\s*\[string\]\$Mode = '(\w+)'/.exec(ps1);
    expect(set?.[1]?.split(",").map((s) => s.trim().replace(/'/g, ""))).toEqual([...DOCK_MODES]);
    expect(set?.[2]).toBe("dock");
  });

  it("embedding keeps the app's own window style, takes it out before Studio's window goes, and falls back to docking", () => {
    const ps1 = fs.readFileSync(HELPER_SCRIPT, "utf8");
    // The child style is never set: with it a click no longer activates the app and keys go to Studio.
    expect(ps1).not.toMatch(/WS_CHILD\s*=/);
    expect(ps1).toMatch(/SetParent\(app, studio\);/);
    // Every way out of the Studio window goes through TakeOut, which gives the app its own window back.
    expect(ps1).toMatch(/SetParent\(app, IntPtr\.Zero\);/);
    expect(ps1).toMatch(/if \(embedded\) TakeOut\(app, studio\);\s*if \(moved\) PutBack\(app, original\);/);
    // The page turns embedding off before it unloads; the helper then holds the app as a separate window.
    expect(ps1).toMatch(/cmd == "embed off"\) embedAllowed = false;/);
    expect(ps1).toMatch(/bool wantEmbed = embedMode && embedAllowed && !embedFailed;/);
    expect(ps1).toMatch(/if \(!wantEmbed\)\s*\{[^}]*TakeOut\(app, studio\);/);
    // Windows refusing is not an error: the session carries on docked.
    expect(ps1).toMatch(/embedFailed = true;\s*Emit\("embed-failed", null, null\);/);
    // An app that will not get as small as the pane is cut to it, and the page is told which edges.
    expect(ps1).toMatch(/PlaceInside\(app, studio, pane, ref clipped, out cut\);/);
    expect(ps1).toMatch(/if \(cut != cutOff\) \{ cutOff = cut; Emit\("cut-off", "edges", cutOff\); \}/);
    // Its own Minimise or Maximise button takes it out, like a docked app.
    expect(ps1).toMatch(/PopOut\(app, studio, original, SW_SHOWMINNOACTIVE\); Emit\("ended", "reason", "minimized"\)/);
    expect(ps1).toMatch(/PopOut\(app, studio, original, SW_SHOWMAXIMIZED\); Emit\("ended", "reason", "maximized"\)/);
  });

  it("writes the pane as one geom line with plain decimals", () => {
    expect(geometryLine(VIEWPORT)).toBe("geom 120 90 760 480 1184 781 1.25");
    expect(geometryLine({ ...VIEWPORT, x: 10.12345, dpr: 1.5 })).toBe("geom 10.123 90 760 480 1184 781 1.5");
  });

  it("reads JSON event lines and ignores everything else", () => {
    expect(parseHelperLine('{"event":"docked"}')).toEqual({ event: "docked" });
    expect(parseHelperLine('  {"event":"ended","reason":"moved"}  ')).toEqual({ event: "ended", reason: "moved" });
    expect(parseHelperLine("WARNING: something")).toBeUndefined();
    expect(parseHelperLine('{"no":"event"}')).toBeUndefined();
    expect(parseHelperLine("{broken")).toBeUndefined();
  });

  it("moves a session through its states; final states never change", () => {
    let v: DockSessionView = { session: "a".repeat(32), marker: "b".repeat(12), state: "starting", mode: "dock" };
    v = applyHelperEvent(v, { event: "launching" });
    expect(v.state).toBe("launching");
    v = applyHelperEvent(v, { event: "waiting-studio" });
    expect(v.state).toBe("waiting-studio");
    v = applyHelperEvent(v, { event: "trace", detail: "x" });
    expect(v.state).toBe("waiting-studio");
    v = applyHelperEvent(v, { event: "docked" });
    expect(v.state).toBe("docked");
    v = applyHelperEvent(v, { event: "hidden" });
    expect(v.state).toBe("hidden");
    v = applyHelperEvent(v, { event: "ended", reason: "moved" });
    expect(v).toMatchObject({ state: "ended", reason: "moved" });
    expect(applyHelperEvent(v, { event: "docked" })).toBe(v);
    expect(applyHelperEvent({ ...v, state: "docked" }, { event: "ended", reason: "nonsense" }).reason).toBe("server");
    expect(applyHelperEvent({ ...v, state: "docked" }, { event: "error", message: "  Could not find this Studio window.  " })).toMatchObject({ state: "error", message: "Could not find this Studio window." });
  });

  it("tracks whether an embed session's app is inside the Studio window", () => {
    let v: DockSessionView = { session: "a".repeat(32), marker: "b".repeat(12), state: "waiting-studio", mode: "embed" };
    v = applyHelperEvent(v, { event: "embedded" });
    expect(v).toMatchObject({ state: "waiting-studio", embedded: true });
    v = applyHelperEvent(v, { event: "docked" });
    expect(v).toMatchObject({ state: "docked", embedded: true });
    // Out of view while the pane is hidden: still inside.
    v = applyHelperEvent(v, { event: "hidden" });
    expect(v).toMatchObject({ state: "hidden", embedded: true });
    // Taken out before the page unloads, and put back afterwards.
    v = applyHelperEvent(v, { event: "detached" });
    expect(v).toMatchObject({ embedded: false });
    expect(v.embedFailed).toBeUndefined();
    v = applyHelperEvent(v, { event: "embedded" });
    expect(v.embedded).toBe(true);
    // An app that will not get as small as the pane: the edges that are cut off, until it fits again.
    v = applyHelperEvent(v, { event: "cut-off", edges: "bottom" });
    expect(v.cutOff).toEqual(["bottom"]);
    expect(applyHelperEvent(v, { event: "cut-off", edges: "right bottom" }).cutOff).toEqual(["bottom", "right"]);
    expect(applyHelperEvent(v, { event: "cut-off", edges: "" })).not.toHaveProperty("cutOff");
    expect(applyHelperEvent(v, { event: "cut-off", edges: "left sideways" })).not.toHaveProperty("cutOff");
    expect(applyHelperEvent(v, { event: "cut-off" })).not.toHaveProperty("cutOff");
    expect(applyHelperEvent(v, { event: "detached" })).not.toHaveProperty("cutOff");
    expect(applyHelperEvent(v, { event: "ended", reason: "released" })).not.toHaveProperty("cutOff");
    // Any end leaves it outside.
    expect(applyHelperEvent(v, { event: "ended", reason: "maximized" })).toMatchObject({ state: "ended", reason: "maximized", embedded: false });
    expect(applyHelperEvent(v, { event: "error", message: "x" })).toMatchObject({ state: "error", embedded: false });
    expect(sessionAfterExit(v, 0, "")).toMatchObject({ state: "ended", reason: "server", embedded: false });
    expect(sessionAfterExit(v, 1, "boom")).toMatchObject({ state: "error", embedded: false });
    // Windows refused: not an end, the session is docked instead.
    const refused = applyHelperEvent({ ...v, embedded: false }, { event: "embed-failed" });
    expect(refused).toMatchObject({ state: "hidden", embedded: false, embedFailed: true });
    expect(dockIsActive(refused)).toBe(true);
  });

  it("a helper that exits without saying how it ended: clean exit = ended, else an error with its stderr", () => {
    const live: DockSessionView = { session: "a".repeat(32), marker: "b".repeat(12), state: "docked", mode: "dock" };
    expect(sessionAfterExit(live, 0, "")).toMatchObject({ state: "ended", reason: "server" });
    expect(sessionAfterExit(live, 1, "Add-Type:\n compile failed")).toMatchObject({ state: "error", message: "The dock helper stopped (exit 1): Add-Type: compile failed" });
    const ended: DockSessionView = { ...live, state: "ended", reason: "released" };
    expect(sessionAfterExit(ended, 1, "x")).toBe(ended);
  });

  it("tells this computer's addresses and names from other devices'", () => {
    for (const a of ["127.0.0.1", "127.8.9.10", "::1", "::ffff:127.0.0.1"]) expect(isLoopbackAddress(a), a).toBe(true);
    for (const a of [undefined, "", "192.168.1.20", "10.0.0.5", "::ffff:192.168.1.20", "fe80::1", "1270.0.0.1"]) expect(isLoopbackAddress(a), String(a)).toBe(false);
    for (const h of ["127.0.0.1:5480", "localhost", "LOCALHOST:80", "[::1]:5480", "[::1]", "127.0.0.2"]) expect(isLoopbackHostHeader(h), h).toBe(true);
    for (const h of [undefined, "", "studio.example.net", "192.168.1.20:5480", "localhost.example.net", "127.0.0.1.nip.io:5480", "[::2]:5480", "::1", "localhost:abc"]) {
      expect(isLoopbackHostHeader(h), String(h)).toBe(false);
    }
    for (const o of ["http://127.0.0.1:5480", "http://localhost:5173", "https://[::1]:5480"]) expect(isLoopbackOrigin(o), o).toBe(true);
    for (const o of ["null", "https://studio.example.net", "http://192.168.1.20:5480", "file://", "chrome-extension://abc"]) expect(isLoopbackOrigin(o), o).toBe(false);
  });

  it("says why a request is not from this computer", () => {
    const req = (remoteAddress: string, headers: Record<string, string>) => ({ socket: { remoteAddress }, headers }) as unknown as Parameters<typeof notFromThisComputer>[0];
    const master = { kind: "master" };
    expect(notFromThisComputer(req("127.0.0.1", { host: "127.0.0.1:5480", origin: "http://127.0.0.1:5480" }), master)).toBeUndefined();
    expect(notFromThisComputer(req("::1", { host: "localhost:5480" }), master)).toBeUndefined();
    expect(notFromThisComputer(req("192.168.1.20", { host: "192.168.1.5:5480" }), master)).toBe("it came from another device on the network");
    expect(notFromThisComputer(req("127.0.0.1", { host: "127.0.0.1:5480" }), { kind: "device", deviceId: "phone-1" })).toBe("it came from a paired phone");
    expect(notFromThisComputer(req("127.0.0.1", { host: "studio.example.net" }), master)).toBe("it was sent to an address that publishes Studio beyond this computer");
    expect(notFromThisComputer(req("127.0.0.1", { host: "127.0.0.1:5480", origin: "https://studio.example.net" }), master)).toBe("it came from a page that is not this computer's own Studio");
  });

  it("the geometry schema is strict and bounded", () => {
    const ok = { session: "c".repeat(32), ...VIEWPORT };
    expect(DockGeometrySchema.safeParse(ok).success).toBe(true);
    expect(DockGeometrySchema.safeParse({ ...ok, dpr: 100 }).success).toBe(false);
    expect(DockGeometrySchema.safeParse({ ...ok, w: 0 }).success).toBe(false);
    expect(DockGeometrySchema.safeParse({ ...ok, session: "../x" }).success).toBe(false);
    expect(DockGeometrySchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    expect(DockGeometrySchema.safeParse({ ...ok, x: Number.POSITIVE_INFINITY }).success).toBe(false);
    // When the page sent it: a time in ms, optional.
    expect(DockGeometrySchema.safeParse({ ...ok, at: 1_765_400_000_123.456 }).success).toBe(true);
    expect(DockGeometrySchema.safeParse({ ...ok, at: -1 }).success).toBe(false);
    expect(DockGeometrySchema.safeParse({ ...ok, at: "soon" }).success).toBe(false);
  });
});

describe("routes", () => {
  let server: http.Server | undefined;
  afterEach(async () => {
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = undefined;
  });

  async function start(opts: { platform?: NodeJS.Platform; auditFails?: boolean; onSpawn?: (h: FakeHelper) => void } = {}) {
    const helpers: FakeHelper[] = [];
    const audits: AuditEntry[] = [];
    const logs: string[] = [];
    const mod = createDesktopApps({
      platform: opts.platform ?? "win32",
      log: (m) => logs.push(m),
      audit: (e) => {
        if (opts.auditFails) throw new Error("disk full");
        audits.push(e);
      },
      spawnHelper: (args) => {
        const h = new FakeHelper(args);
        helpers.push(h);
        setTimeout(() => opts.onSpawn?.(h), 5);
        return h as unknown as ChildProcess;
      },
    });
    const app = express();
    app.use(express.json());
    // Stands in for requireAuth: who signed in is left in res.locals.auth (a paired phone when asked).
    app.use((req, res, next) => {
      res.locals["auth"] = req.headers["x-test-device"] ? { kind: "device", deviceId: "phone-1" } : { kind: "master" };
      next();
    });
    const api = express.Router();
    mod.registerApiRoutes(api);
    app.use("/api", api);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => server!.once("listening", () => r()));
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}/api`;
    const call = async (method: string, p: string, body?: unknown) => {
      const res = await fetch(base + p, { method, headers: { "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      const text = await res.text();
      return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
    };
    /** A request with headers fetch would not let a test set (Host). */
    const raw = (method: string, p: string, headers: Record<string, string>, body?: unknown) =>
      new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
        const data = body === undefined ? undefined : JSON.stringify(body);
        const r = http.request(
          { host: "127.0.0.1", port, method, path: `/api${p}`, headers: { "content-type": "application/json", ...(data ? { "content-length": String(Buffer.byteLength(data)) } : {}), ...headers } },
          (res) => {
            let text = "";
            res.setEncoding("utf8");
            res.on("data", (c: string) => (text += c));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} }));
          },
        );
        r.on("error", reject);
        if (data) r.write(data);
        r.end();
      });
    return { helpers, audits, logs, call, raw, mod };
  }

  /** A detect run answers with every app; dock helpers wait to be driven by the test. */
  const answerDetect = (h: FakeHelper): void => {
    if (h.args[1] !== "detect") return;
    h.say({
      event: "detected",
      apps: [
        { id: "claude", installed: true, running: false, version: "1.2.3", title: "Claude" },
        { id: "antigravity", installed: false, running: false },
        { id: "chrome", installed: true, running: true, version: "157.0.1.2", title: "Google Chrome" },
      ],
    });
    h.exit(0);
  };

  it("off Windows: lists the apps as unavailable, refuses to open or dock, and spawns nothing", async () => {
    const { helpers, call } = await start({ platform: "linux" });
    const list = await call("GET", "/desktop-apps");
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({ supported: false, hostPlatform: "linux" });
    expect((list.body["apps"] as { id: string; installed: boolean }[]).map((a) => [a.id, a.installed])).toEqual([["claude", false], ["antigravity", false], ["chrome", false]]);
    expect((await call("POST", "/desktop-apps/claude/dock", {})).status).toBe(409);
    expect((await call("POST", "/desktop-apps/claude/open", {})).status).toBe(409);
    expect(helpers).toHaveLength(0);
  });

  it("detects installed apps once, caches the answer, and refreshes on ?refresh=1", async () => {
    const { helpers, call } = await start({ onSpawn: answerDetect });
    const first = await call("GET", "/desktop-apps");
    expect(first.body).toMatchObject({ supported: true, hostPlatform: "win32" });
    expect(first.body["apps"]).toEqual([
      { id: "claude", name: "Claude", maker: "Anthropic", download: "https://claude.com/download", installed: true, running: false, version: "1.2.3" },
      { id: "antigravity", name: "Antigravity", maker: "Google", download: "https://antigravity.google/download", installed: false, running: false },
      { id: "chrome", name: "Google Chrome", maker: "Google", download: "https://www.google.com/chrome/", installed: true, running: true, version: "157.0.1.2" },
    ]);
    expect(helpers.map((h) => h.args)).toEqual([["-Action", "detect"]]);
    await call("GET", "/desktop-apps");
    expect(helpers).toHaveLength(1);
    await call("GET", "/desktop-apps?refresh=1");
    expect(helpers).toHaveLength(2);
  });

  it("this computer only: a paired phone, a published Host or a foreign Origin is refused and starts nothing", async () => {
    const { helpers, audits, logs, call, raw } = await start({ onSpawn: answerDetect });
    const phone = { "x-test-device": "1" };

    // A paired phone: the list says so, shows nothing about this computer's apps and runs no helper.
    const phoneList = await raw("GET", "/desktop-apps", phone);
    expect(phoneList.status).toBe(200);
    expect(phoneList.body).toMatchObject({ supported: true, fromThisComputer: false });
    expect((phoneList.body["apps"] as { installed: boolean; version?: string }[]).every((a) => !a.installed && a.version === undefined)).toBe(true);
    for (const p of ["/desktop-apps/claude/dock", "/desktop-apps/claude/open"]) {
      const r = await raw("POST", p, phone, {});
      expect(r.status, p).toBe(403);
      expect(r.body).toMatchObject({ notFromThisComputer: true });
      expect(String(r.body["error"])).toBe("Desktop apps work only from Studio on the computer that runs it. This request was refused because it came from a paired phone.");
    }
    // A tunnel or proxy that publishes Studio under another name or address.
    expect((await raw("POST", "/desktop-apps/claude/dock", { host: "studio.example.net" }, {})).status).toBe(403);
    expect((await raw("POST", "/desktop-apps/claude/open", { host: "192.168.1.20:5480" }, {})).status).toBe(403);
    // A Host rewritten to look local, but the page came from elsewhere.
    const foreign = await raw("POST", "/desktop-apps/claude/dock", { host: "127.0.0.1:5480", origin: "https://studio.example.net" }, {});
    expect(foreign.status).toBe(403);
    expect(String(foreign.body["error"])).toContain("not this computer's own Studio");
    expect(helpers).toHaveLength(0);
    expect(audits).toHaveLength(0);
    expect(logs.filter((l) => l.startsWith("[desktop-apps] refused POST"))).toHaveLength(5);

    // This computer's own Studio window (loopback Host and Origin) is served.
    const local = await raw("GET", "/desktop-apps", { host: "localhost:5480", origin: "http://localhost:5480" });
    expect(local.body).toMatchObject({ supported: true, fromThisComputer: true });
    expect(helpers.map((h) => h.args[1])).toEqual(["detect"]);

    // A live session cannot be read or driven from the phone, and its list carries no session.
    const view = (await call("POST", "/desktop-apps/antigravity/dock", {})).body as unknown as DockSessionView;
    const dock = helpers.find((h) => h.args[1] === "dock")!;
    const drive: [string, unknown][] = [
      ["/desktop-apps/antigravity/dock/geometry", { session: view.session, ...VIEWPORT }],
      ["/desktop-apps/antigravity/dock/visibility", { session: view.session, visible: false }],
      ["/desktop-apps/antigravity/dock/embed", { session: view.session, embed: false }],
      ["/desktop-apps/antigravity/dock/release", { session: view.session }],
    ];
    for (const [p, body] of drive) expect((await raw("POST", p, phone, body)).status, p).toBe(403);
    expect((await raw("GET", "/desktop-apps/antigravity/dock", phone)).status).toBe(403);
    expect(dock.lines).toEqual([]);
    const phoneAgain = await raw("GET", "/desktop-apps", phone);
    expect((phoneAgain.body["apps"] as { dock?: unknown }[]).every((a) => a.dock === undefined)).toBe(true);
    // The computer itself still drives it.
    expect((await call("POST", "/desktop-apps/antigravity/dock/release", { session: view.session })).status).toBe(202);
    await until(() => dock.lines.includes("release"));
  });

  it("an unknown app id is a 404 and starts nothing", async () => {
    const { helpers, call } = await start();
    expect((await call("POST", "/desktop-apps/notepad/dock", {})).status).toBe(404);
    expect((await call("POST", "/desktop-apps/..%2F..%2Fcmd/open", {})).status).toBe(404);
    expect(helpers).toHaveLength(0);
  });

  it("Chrome docks and opens through the same fixed, audited helper", async () => {
    const { helpers, audits, call } = await start();
    const r = await call("POST", "/desktop-apps/chrome/dock", { mode: "dock" });
    expect(r.status).toBe(201);
    const view = r.body as unknown as DockSessionView;
    expect(audits).toEqual([expect.objectContaining({ tool: "desktop-app-dock", args: { app: "chrome" }, mode: "human" })]);
    expect(helpers[0]!.args).toEqual(["-Action", "dock", "-App", "chrome", "-Marker", view.marker, "-Mode", "dock"]);
    expect((await call("POST", "/desktop-apps/chrome/dock/release", { session: view.session })).status).toBe(202);
  });

  it("a page that names no mode gets docking: it would not take an embedded app out before it unloads", async () => {
    const { helpers, audits, call } = await start();
    const view = (await call("POST", "/desktop-apps/claude/dock", {})).body as unknown as DockSessionView;
    expect(view).toMatchObject({ state: "starting", mode: "dock" });
    expect(audits).toEqual([expect.objectContaining({ tool: "desktop-app-dock", args: { app: "claude" }, mode: "human" })]);
    expect(helpers[0]!.args).toEqual(["-Action", "dock", "-App", "claude", "-Marker", view.marker, "-Mode", "dock"]);
  });

  it("embeds when asked: its own audit line, the mode on the helper's command line, in and out on request", async () => {
    const { helpers, audits, logs, call } = await start();
    // Not a mode: nothing is audited or started.
    expect((await call("POST", "/desktop-apps/claude/dock", { mode: "float" })).status).toBe(400);
    expect((await call("POST", "/desktop-apps/claude/dock", { mode: "embed", extra: 1 })).status).toBe(400);
    expect(helpers).toHaveLength(0);
    expect(audits).toHaveLength(0);

    // Open inside asks for embed.
    const r = await call("POST", "/desktop-apps/claude/dock", { mode: "embed" });
    expect(r.status).toBe(201);
    const view = r.body as unknown as DockSessionView;
    expect(view).toMatchObject({ state: "starting", mode: "embed" });
    expect(view.embedded).toBeUndefined();
    expect(audits).toEqual([expect.objectContaining({ tool: "desktop-app-embed", args: { app: "claude" }, mode: "human", reason: "human: Open inside clicked in Desktop apps" })]);
    const h = helpers[0]!;
    expect(h.args).toEqual(["-Action", "dock", "-App", "claude", "-Marker", view.marker, "-Mode", "embed"]);

    const dock = async (): Promise<Record<string, unknown>> => (await call("GET", "/desktop-apps/claude/dock")).body;
    h.say({ event: "waiting-studio" });
    h.say({ event: "embedded" });
    h.say({ event: "docked" });
    await until(async () => (await dock())["state"] === "docked");
    expect(await dock()).toMatchObject({ state: "docked", mode: "embed", embedded: true });
    expect(logs).toContain("[desktop-apps] claude: inside the Studio window");

    // The page takes the app out before it unloads, and asks for it back afterwards.
    expect((await call("POST", "/desktop-apps/claude/dock/embed", { session: view.session, embed: false })).status).toBe(204);
    await until(() => h.lines.includes("embed off"));
    h.say({ event: "detached" });
    await until(async () => (await dock())["embedded"] === false);
    expect(logs).toContain("[desktop-apps] claude: outside the Studio window");
    expect((await call("POST", "/desktop-apps/claude/dock/embed", { session: view.session, embed: true })).status).toBe(204);
    await until(() => h.lines.includes("embed on"));
    expect((await call("POST", "/desktop-apps/claude/dock/embed", { session: view.session })).status).toBe(400);
    expect((await call("POST", "/desktop-apps/claude/dock/embed", { session: view.session, embed: "yes" })).status).toBe(400);
    expect((await call("POST", "/desktop-apps/claude/dock/embed", { session: "d".repeat(32), embed: true })).status).toBe(404);

    // Windows refusing to embed is not an end: the same session carries on docked.
    h.say({ event: "embed-failed" });
    await until(async () => (await dock())["embedFailed"] === true);
    expect(await dock()).toMatchObject({ state: "docked", embedded: false, embedFailed: true });
    expect(logs).toContain("[desktop-apps] claude: Windows refused to embed it, so it is docked instead");

    h.say({ event: "ended", reason: "maximized" });
    h.exit(0);
    await until(async () => (await dock())["state"] === "ended");
    expect(await dock()).toMatchObject({ state: "ended", reason: "maximized", embedded: false });
    const late = await call("POST", "/desktop-apps/claude/dock/embed", { session: view.session, embed: false });
    expect(late.status).toBe(409);
  });

  it("acts only on the newest request of each kind: a late one from a page that has reloaded is dropped", async () => {
    const { helpers, call } = await start();
    const view = (await call("POST", "/desktop-apps/claude/dock", { mode: "embed" })).body as unknown as DockSessionView;
    const h = helpers[0]!;
    const post = async (p: string, body: Record<string, unknown>) => (await call("POST", `/desktop-apps/claude/dock/${p}`, { session: view.session, ...body })).status;
    // The reloaded page (sent at 2000) has asked for the app to be shown and put back inside ...
    expect(await post("visibility", { visible: true, at: 2000 })).toBe(204);
    expect(await post("embed", { embed: true, at: 2000 })).toBe(204);
    // ... before the "hide" and "embed off" the old page sent with keepalive as it unloaded (at 1000) arrive.
    expect(await post("visibility", { visible: false, at: 1000 })).toBe(204);
    expect(await post("embed", { embed: false, at: 1000 })).toBe(204);
    // An older place of the pane does not replace a newer one.
    expect(await post("geometry", { ...VIEWPORT, at: 3000 })).toBe(204);
    expect(await post("geometry", { ...VIEWPORT, x: 1, at: 2500 })).toBe(204);
    // Kinds are ordered separately; the same time, a newer one and one without a time are all acted on.
    expect(await post("visibility", { visible: false, at: 2000 })).toBe(204);
    expect(await post("visibility", { visible: true, at: 4000 })).toBe(204);
    expect(await post("visibility", { visible: false })).toBe(204);
    await until(() => h.lines.length >= 6);
    expect(h.lines).toEqual(["show", "embed on", geometryLine(VIEWPORT), "hide", "show", "hide"]);
    expect(await post("visibility", { visible: true, at: -5 })).toBe(400);
  });

  it("a dock session never embeds: the unload request is accepted and nothing is sent to the helper", async () => {
    const { helpers, call } = await start();
    const view = (await call("POST", "/desktop-apps/claude/dock", { mode: "dock" })).body as unknown as DockSessionView;
    expect(view.mode).toBe("dock");
    expect((await call("POST", "/desktop-apps/claude/dock/embed", { session: view.session, embed: false })).status).toBe(204);
    expect((await call("POST", "/desktop-apps/claude/dock/embed", { session: view.session, embed: true })).status).toBe(204);
    expect((await call("POST", "/desktop-apps/claude/dock/visibility", { session: view.session, visible: false })).status).toBe(204);
    await until(() => helpers[0]!.lines.includes("hide"));
    expect(helpers[0]!.lines).toEqual(["hide"]);
  });

  it("docks: audited human click, random marker, pane lines on stdin, hide/show, release, final state kept", async () => {
    const { helpers, audits, call } = await start();
    const r = await call("POST", "/desktop-apps/claude/dock", { mode: "dock" });
    expect(r.status).toBe(201);
    const view = r.body as unknown as DockSessionView;
    expect(view.session).toMatch(/^[0-9a-f]{32}$/);
    expect(view.marker).toMatch(/^[0-9a-f]{12}$/);
    expect(view.state).toBe("starting");
    expect(view.mode).toBe("dock");
    expect(audits).toEqual([expect.objectContaining({ tool: "desktop-app-dock", args: { app: "claude" }, mode: "human", reason: "human: Dock over this area clicked in Desktop apps" })]);
    const h = helpers[0]!;
    expect(h.args).toEqual(["-Action", "dock", "-App", "claude", "-Marker", view.marker, "-Mode", "dock"]);

    // A second Open inside while it is live reuses the session: no new helper, no new audit line.
    expect((await call("POST", "/desktop-apps/claude/dock", {})).body["session"]).toBe(view.session);
    expect(helpers).toHaveLength(1);
    expect(audits).toHaveLength(1);

    const dockState = async (): Promise<string> => {
      const x = await call("GET", "/desktop-apps/claude/dock");
      return x.body["reason"] ? `${String(x.body["state"])}:${String(x.body["reason"])}` : String(x.body["state"]);
    };
    h.say({ event: "launching" });
    h.say({ event: "waiting-studio" });
    await until(async () => (await dockState()) === "waiting-studio");

    expect((await call("POST", "/desktop-apps/claude/dock/geometry", { session: view.session, ...VIEWPORT })).status).toBe(204);
    await until(() => h.lines.includes("geom 120 90 760 480 1184 781 1.25"));
    h.say({ event: "docked" });
    await until(async () => (await dockState()) === "docked");

    expect((await call("POST", "/desktop-apps/claude/dock/geometry", { session: view.session, ...VIEWPORT, dpr: 99 })).status).toBe(400);
    expect((await call("POST", "/desktop-apps/claude/dock/geometry", { session: "d".repeat(32), ...VIEWPORT })).status).toBe(404);
    expect((await call("POST", "/desktop-apps/claude/dock/visibility", { session: view.session, visible: false })).status).toBe(204);
    expect((await call("POST", "/desktop-apps/claude/dock/visibility", { session: view.session, visible: true })).status).toBe(204);
    await until(() => h.lines.includes("hide") && h.lines.includes("show"));

    expect((await call("POST", "/desktop-apps/claude/dock/release", { session: view.session })).status).toBe(202);
    await until(() => h.lines.includes("release"));
    h.say({ event: "ended", reason: "released" });
    h.exit(0);
    await until(async () => (await dockState()) === "ended:released");
    // A late geometry post for an ended session is refused, with the final state.
    const late = await call("POST", "/desktop-apps/claude/dock/geometry", { session: view.session, ...VIEWPORT });
    expect(late.status).toBe(409);
    expect(late.body["dock"]).toMatchObject({ state: "ended", reason: "released" });
  });

  it("the audit line is fail-closed: no line, no helper", async () => {
    const { helpers, call } = await start({ auditFails: true });
    const r = await call("POST", "/desktop-apps/claude/dock", {});
    expect(r.status).toBe(500);
    expect(String(r.body["error"])).toContain("audit log could not be written");
    expect((await call("POST", "/desktop-apps/claude/open", {})).status).toBe(500);
    expect(helpers).toHaveLength(0);
  });

  it("a helper that dies without an event leaves an error with its stderr", async () => {
    const { helpers, call } = await start();
    const view = (await call("POST", "/desktop-apps/antigravity/dock", {})).body as unknown as DockSessionView;
    helpers[0]!.exit(1, "Add-Type : Cannot add type.");
    let body: Record<string, unknown> = {};
    await until(async () => {
      body = (await call("GET", "/desktop-apps/antigravity/dock")).body;
      return body["state"] === "error";
    });
    expect(body["message"]).toBe("The dock helper stopped (exit 1): Add-Type : Cannot add type.");
    expect(dockIsActive(body as unknown as DockSessionView)).toBe(false);
    // A fresh Open inside after a failure starts a new session.
    const again = (await call("POST", "/desktop-apps/antigravity/dock", {})).body as unknown as DockSessionView;
    expect(again.session).not.toBe(view.session);
    expect(helpers).toHaveLength(2);
  });

  it("open: answers opened / already, and passes the helper's own error through as 422", async () => {
    const { helpers, audits, call } = await start({
      onSpawn: (h) => {
        if (h.args[1] !== "open") return;
        if (h.args[3] === "claude") h.say({ event: "opened", already: true });
        else h.say({ event: "error", message: "Antigravity is not installed for this Windows user." });
        h.exit(h.args[3] === "claude" ? 0 : 2);
      },
    });
    expect(await call("POST", "/desktop-apps/claude/open", {})).toEqual({ status: 200, body: { opened: true, already: true } });
    expect(helpers[0]!.args).toEqual(["-Action", "open", "-App", "claude"]);
    expect(await call("POST", "/desktop-apps/antigravity/open", {})).toEqual({ status: 422, body: { error: "Antigravity is not installed for this Windows user." } });
    expect(audits.map((a) => a.tool)).toEqual(["desktop-app-open", "desktop-app-open"]);
  });

  it("closeAll releases every live dock and closes the helper's stdin", async () => {
    const { helpers, call, mod } = await start();
    await call("POST", "/desktop-apps/claude/dock", {});
    mod.closeAll();
    await until(() => helpers[0]!.lines.includes("release") && helpers[0]!.stdinEnded);
  });
});
