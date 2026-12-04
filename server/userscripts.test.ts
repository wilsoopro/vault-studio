/**
 * server/userscripts.test.ts — wave 3 (#9): the userscripts hub.
 *
 * The bundled Vault Capture sensor is listed and served (auth-gated) with a
 * fresh per-install capture secret and this server's ingest URL filled in;
 * the served secret works for ingest and is never stored in clear. The
 * user's own <home>/userscripts/registry.json is listed, with paths that
 * escape <home>/userscripts or the workspace roots refused. An ACCEPTED build
 * that adds a *.user.js with real @match lines and no placeholder marker
 * auto-registers it; one with "REPLACE with actual" (or no @match) is skipped
 * with the reason. These are the PARITY.md acceptance checks.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp, type AppContext } from "./index.js";
import { studioPaths } from "./config.js";
import { ConfigSchema, type Build, type UserscriptInfo } from "../shared/types.js";
import { makeFixtureRepo, VERIFY_OK_TXT, type FixtureRepo } from "./builds/testing.js";
import type { BuildEngine } from "./builds/engines/types.js";
import { checkInstallReady, parseUserscriptHeader } from "./userscripts.js";

const GOOD = [
  "// ==UserScript==",
  "// @name         Example helper",
  "// @version      1.2.0",
  "// @description  Adds a shortcut on the example site.",
  "// @match        https://example.com/*",
  "// @grant        none",
  "// ==/UserScript==",
  "document.title += ' (helper)';",
  "",
].join("\n");
const PLACEHOLDER = GOOD.replace("Example helper", "Half done").replace("document.title", "// REPLACE with actual selector\ndocument.title");
const NO_MATCH = GOOD.replace("// @match        https://example.com/*\n", "");

/** A build engine that writes whatever file the build's title names. */
const scriptEngine: BuildEngine = {
  id: "fake",
  label: "fake",
  async preflight() {
    return { ok: true };
  },
  async run(ctx) {
    ctx.files.write("ok.txt", "ok\n");
    if (ctx.build.title.includes("good")) ctx.files.write("tools/x.user.js", GOOD);
    if (ctx.build.title.includes("placeholder")) ctx.files.write("tools/half.user.js", PLACEHOLDER);
    if (ctx.build.title.includes("nomatch")) ctx.files.write("tools/nomatch.user.js", NO_MATCH);
    return { summary: "wrote scripts" };
  },
};

describe("header parse + install-ready guard", () => {
  it("reads name/version/description/@match and refuses placeholders, missing or fake @match", () => {
    expect(parseUserscriptHeader(GOOD)).toMatchObject({ name: "Example helper", version: "1.2.0", matches: ["https://example.com/*"] });
    expect(checkInstallReady(GOOD)).toBeNull();
    expect(checkInstallReady(PLACEHOLDER)).toMatch(/placeholder/);
    expect(checkInstallReady(NO_MATCH)).toMatch(/@match/);
    expect(checkInstallReady(GOOD.replace("https://example.com/*", "https://REPLACE_ME/*"))).toMatch(/placeholder/);
    expect(checkInstallReady(GOOD.replace("https://example.com/*", "not a url"))).toMatch(/@match/);
    expect(checkInstallReady("no header at all")).toMatch(/header/);
  });
});

describe("userscripts hub over HTTP", () => {
  let fx: FixtureRepo;
  let server: Server;
  let ctx: AppContext;
  let base: string;
  let token: string;
  let home: string;
  const logs: string[] = [];

  beforeEach(async () => {
    fx = makeFixtureRepo("vs-userscripts-");
    home = path.join(fx.root, "home");
    fs.mkdirSync(home);
    logs.length = 0;
    const config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", workspaceRoots: [fx.root], capture: { enabled: true } });
    ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, buildEngines: [scriptEngine], sandbox: () => ({ mode: "none" }), log: (m) => logs.push(m), historyHome: fx.root });
    token = ctx.token;
    server = ctx.app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => server.once("listening", () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    ctx.builds.runner.cancelActive("test teardown");
    const idle = await ctx.builds.runner.whenIdle(5000);
    await ctx.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    expect(idle, "fixture build must settle before its repository is removed").toBe(true);
    fx.cleanup();
  });

  const get = (p: string, auth = true) => fetch(`${base}${p}`, { headers: auth ? { "x-vault-token": token } : {} });
  async function api<T>(method: string, p: string, body?: unknown): Promise<{ status: number; body: T }> {
    const res = await fetch(`${base}/api${p}`, {
      method,
      headers: { "x-vault-token": token, "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
  }
  async function list(): Promise<UserscriptInfo[]> {
    return (await api<{ scripts: UserscriptInfo[] }>("GET", "/userscripts")).body.scripts;
  }

  it("serves the bundled sensor auth-gated, with a working per-install secret and @connect 127.0.0.1", async () => {
    const scripts = await list();
    expect(scripts.find((s) => s.id === "vault-capture")).toMatchObject({ origin: "bundled", exists: true, href: "/api/userscripts/vault-capture.user.js" });
    expect((await get("/api/userscripts/vault-capture.user.js", false)).status).toBe(401);
    expect((await get("/api/userscripts", false)).status).toBe(401);

    const r = await get("/api/userscripts/vault-capture.user.js");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toMatch(/javascript/);
    expect(r.headers.get("cache-control")).toMatch(/no-store/);
    const body = await r.text();
    expect(body.startsWith("// ==UserScript==")).toBe(true);
    expect(body).toContain("@connect      127.0.0.1");
    expect(body).not.toContain("__VS_");
    // Review m6: the sensor opts out of update checks (Tampermonkey's "none"),
    // because an update fetch would otherwise reach this URL again.
    expect(body).toMatch(/@updateURL\s+none/);
    expect(body).toMatch(/@downloadURL\s+none/);
    const secret = /const CAPTURE_SECRET = "([A-Za-z0-9_-]{20,})";/.exec(body)?.[1];
    expect(secret).toBeTruthy();
    expect(body).toContain(`${base}/api/capture/events`);
    // The served secret is a real install: it works for ingest...
    const ing = await fetch(`${base}/api/capture/events`, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      body: JSON.stringify({ events: [{ ts: Date.now(), tool: "app.example.com", route: "/a/1", action: "pageview", session: "s_x" }] }),
    });
    expect(await ing.json()).toMatchObject({ accepted: 1 });
    // ...and is stored only as a salted hash, never logged.
    expect(fs.readFileSync(path.join(studioPaths(home).captureDir, "installs.json"), "utf8")).not.toContain(secret!);
    expect(logs.join("\n")).not.toContain(secret!);
    // Each install gets its own secret.
    const again = await (await get("/api/userscripts/vault-capture.user.js")).text();
    expect(/const CAPTURE_SECRET = "([^"]+)";/.exec(again)?.[1]).not.toBe(secret);
    expect((await get("/api/userscripts/nope.user.js")).status).toBe(404);
    expect((await get("/api/userscripts/..%2Fsecrets.user.js")).status).toBe(404);
  });

  it("lists the user's registry.json; a path outside <home>/userscripts and the workspace roots is refused", async () => {
    const dir = studioPaths(home).userscriptsDir;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "mine.user.js"), GOOD);
    const outside = path.join(path.dirname(fx.root), `vs-outside-${process.pid}.user.js`);
    fs.writeFileSync(outside, GOOD);
    try {
      fs.writeFileSync(
        path.join(dir, "registry.json"),
        JSON.stringify([
          { id: "mine", name: "Mine", file: "mine.user.js" },
          { id: "escape", name: "Escape", file: outside },
          { id: "dots", name: "Dots", file: "../config.json" },
          { id: "Bad Id!", name: "Bad", file: "mine.user.js" },
          { id: "vault-capture", name: "Shadow", file: "mine.user.js" },
        ]),
      );
      const scripts = await list();
      expect(scripts.find((s) => s.id === "mine")).toMatchObject({ origin: "registry", exists: true, version: "1.2.0", matches: ["https://example.com/*"] });
      expect(scripts.find((s) => s.id === "escape")).toMatchObject({ exists: false });
      expect(scripts.find((s) => s.id === "escape")!.problem).toMatch(/outside/);
      expect(scripts.find((s) => s.id === "dots")!.exists).toBe(false);
      expect(scripts.some((s) => s.id === "Bad Id!")).toBe(false);
      // The bundled sensor's id cannot be shadowed.
      expect(scripts.filter((s) => s.id === "vault-capture")).toHaveLength(1);
      expect(scripts.find((s) => s.id === "vault-capture")!.origin).toBe("bundled");
      expect(await (await get("/api/userscripts/mine.user.js")).text()).toBe(GOOD);
      expect((await get("/api/userscripts/escape.user.js")).status).toBe(404);
      expect((await get("/api/userscripts/dots.user.js")).status).toBe(404);
    } finally {
      fs.rmSync(outside, { force: true });
    }
  });

  async function acceptBuild(title: string): Promise<Build> {
    const queued = await api<{ build: Build }>("POST", "/builds", { projectId: "demo", title, engine: "fake" });
    expect(queued.status).toBe(201);
    expect((await api("POST", `/builds/${queued.body.build.id}/run`)).status).toBe(202);
    expect(await ctx.builds.runner.whenIdle(8000), "build did not settle").toBe(true);
    const b = (await api<{ build: Build }>("GET", `/builds/${queued.body.build.id}`)).body.build;
    expect(b.status, b.error).toBe("ready");
    const acc = await api<{ build: Build; userscripts?: { registered: { id: string }[]; skipped: { file: string; reason: string }[] } }>("POST", `/builds/${queued.body.build.id}/accept`);
    expect(acc.status).toBe(200);
    return acc.body.build;
  }

  it("an accepted build's *.user.js with a real @match auto-registers", async () => {
    expect((await api("POST", "/builds/projects", { id: "demo", name: "Demo", repoPath: fx.repo, baseBranch: "main", verify: VERIFY_OK_TXT, engine: "fake" })).status).toBe(201);
    const good = await acceptBuild("good script");
    const scripts = await list();
    const reg = scripts.find((s) => s.origin === "build" && s.name === "Example helper");
    expect(reg).toMatchObject({ exists: true, buildId: good.id, matches: ["https://example.com/*"], version: "1.2.0" });
    expect(await (await get(reg!.href)).text()).toBe(GOOD);
  });

  it("skips invalid accepted scripts without changing a prior registration", async () => {
    const dir = studioPaths(home).userscriptsDir;
    fs.mkdirSync(path.join(dir, "auto"), { recursive: true });
    const prior = {
      id: "example-helper", name: "Example helper", buildId: "20260101-000001-aabbcc",
      projectId: "demo", sourcePath: "tools/x.user.js",
      sha256: createHash("sha256").update(GOOD).digest("hex"), registeredAt: 1, lastServedAt: null,
    };
    const record = JSON.stringify([prior]);
    fs.writeFileSync(path.join(dir, "auto.json"), record);
    fs.writeFileSync(path.join(dir, "auto", "example-helper.user.js"), GOOD);
    expect((await list()).find((s) => s.id === prior.id)).toMatchObject({ exists: true, buildId: prior.buildId });
    expect((await api("POST", "/builds/projects", { id: "demo", name: "Demo", repoPath: fx.repo, baseBranch: "main", verify: VERIFY_OK_TXT, engine: "fake" })).status).toBe(201);
    await acceptBuild("placeholder and nomatch scripts");
    const scripts = await list();
    expect(scripts.some((s) => s.name === "Half done")).toBe(false);
    expect(scripts.filter((s) => s.origin === "build")).toHaveLength(1);
    const skippedLog = logs.join("\n");
    expect(skippedLog).toMatch(/half\.user\.js.*placeholder/);
    expect(skippedLog).toMatch(/nomatch\.user\.js.*@match/);
    expect(fs.readFileSync(path.join(dir, "auto.json"), "utf8")).toBe(record);
    expect(await (await get("/api/userscripts/example-helper.user.js")).text()).toBe(GOOD);
  });

  it("a build that is never accepted registers nothing", async () => {
    expect((await api("POST", "/builds/projects", { id: "demo", name: "Demo", repoPath: fx.repo, baseBranch: "main", verify: VERIFY_OK_TXT, engine: "fake" })).status).toBe(201);
    const queued = await api<{ build: Build }>("POST", "/builds", { projectId: "demo", title: "good script", engine: "fake" });
    await api("POST", `/builds/${queued.body.build.id}/run`);
    expect(await ctx.builds.runner.whenIdle(8000), "build did not settle").toBe(true);
    expect((await api<{ build: Build }>("GET", `/builds/${queued.body.build.id}`)).body.build.status).toBe("ready");
    expect((await api("POST", `/builds/${queued.body.build.id}/reject`)).status).toBe(200);
    expect((await list()).filter((s) => s.origin === "build")).toEqual([]);
  });
});
