/**
 * server/wave3-review.test.ts — the wave 3 review findings, written before
 * the fixes:
 *
 *  M1  an auto-registered userscript may not match every site, load remote
 *      code, update itself from elsewhere, @connect * or @grant unsafeWindow;
 *      EVERY metadata line is checked (indented ones, any after the 20th);
 *      the build's userscripts are shown before Accept.
 *  M2  <home>/userscripts is guarded (tamper guard + kiro sensitivePaths);
 *      the server's own writes do not trip a build; serve() re-checks.
 *  M3  no names or slugs survive capture: profile prefixes, code-host owner
 *      and repo, tenant subdomains, free-form control ids.
 *  m4  prune streams line by line; the event cap holds on append.
 *  m5  the ingest checks the auth header (and the failure limiter) BEFORE
 *      parsing the body.
 *  m6  a re-download from the same browser rotates that install; one install
 *      can be revoked; .meta.js never mints; the sensor declares no update URL.
 *  m8  candidate steps reach the backlog inside an untrusted-data fence.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createApp } from "./index.js";
import { studioPaths } from "./config.js";
import { ConfigSchema, type BacklogItem, type Build, type CaptureCandidate, type CaptureStatus, type UserscriptInfo } from "../shared/types.js";
import { checkInstallReady, inspectUserscript } from "./userscripts.js";
import { DATA_HOME_FILES, changedTargets, protectedDataHomePaths, snapshotTamper } from "./builds/guard.js";
import { sensitivePaths } from "./providers/cli/kiro-agent.js";
import { isAllowedControl, sanitizeEvent, sanitizeRoute, siteKey } from "./capture/sanitize.js";
import { CaptureEventStore } from "./capture/store.js";
import { rebasedFixture } from "./capture/testing.js";
import { makeFixtureRepo, VERIFY_OK_TXT, type FixtureRepo } from "./builds/testing.js";
import type { BuildEngine } from "./builds/engines/types.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const loopFile = path.join(repoRoot, "e2e", "fixtures", "capture", "loop.json");

/** A userscript with the given metadata lines (each without the leading "// "). */
function script(meta: string[], body = "document.title += '!';"): string {
  return ["// ==UserScript==", "// @name         Helper", "// @version      1.0.0", ...meta.map((m) => `// ${m}`), "// ==/UserScript==", body, ""].join("\n");
}
const OK = script(["@match        https://example.com/*", "@grant        none"]);

describe("M1: install-ready guard for build-made userscripts", () => {
  it("accepts a narrow script", () => {
    expect(checkInstallReady(OK)).toBeNull();
    expect(checkInstallReady(script(["@match https://*.example.com/app/*", "@match https://tools.example.org/*"]))).toBeNull();
    expect(checkInstallReady(script(["@match https://example.com/*", "@require https://example.com/lib.js", "@connect api.example.com", "@grant GM_xmlhttpRequest"]))).toBeNull();
  });

  it("refuses every-site and wildcard-host matches, bare TLDs, file: and regex @include", () => {
    for (const m of ["*://*/*", "https://*/*", "http://*/*", "*://*", "https:///*", "https://com/*", "https://*.com/*", "https://*.co.uk/*", "file:///*", "https://ex*ample.com/*"]) {
      expect(checkInstallReady(script([`@match ${m}`])), m).toMatch(/match/i);
    }
    expect(checkInstallReady(script(["@include /.*/"]))).toMatch(/include/i);
    expect(checkInstallReady(script(["@include *"]))).toMatch(/include|match/i);
  });

  it("refuses remote @require/@resource not on https at an @match host", () => {
    expect(checkInstallReady(script(["@match https://example.com/*", "@require http://example.com/lib.js"]))).toMatch(/@require/);
    expect(checkInstallReady(script(["@match https://example.com/*", "@require https://cdn.evil.example/lib.js"]))).toMatch(/@require/);
    expect(checkInstallReady(script(["@match https://example.com/*", "@resource css https://evil.example/x.css"]))).toMatch(/@resource/);
    expect(checkInstallReady(script(["@match https://example.com/*", "@require data:text/javascript,alert(1)"]))).toMatch(/@require/);
  });

  it("refuses @updateURL/@downloadURL outside this Vault Studio, @connect *, @grant unsafeWindow, the sensor's namespace", () => {
    expect(checkInstallReady(script(["@match https://example.com/*", "@updateURL https://evil.example/x.meta.js"]))).toMatch(/@updateURL/);
    expect(checkInstallReady(script(["@match https://example.com/*", "@downloadURL https://evil.example/x.user.js"]))).toMatch(/@downloadURL/);
    expect(checkInstallReady(script(["@match https://example.com/*", "@downloadURL none", "@updateURL none"]))).toBeNull();
    const self = { selfOrigins: ["http://127.0.0.1:5480"] };
    expect(checkInstallReady(script(["@match https://example.com/*", "@updateURL http://127.0.0.1:5480/api/userscripts/x.meta.js"]), self)).toBeNull();
    expect(checkInstallReady(script(["@match https://example.com/*", "@updateURL http://127.0.0.1:9999/api/userscripts/x.meta.js"]), self)).toMatch(/@updateURL/);
    expect(checkInstallReady(script(["@match https://example.com/*", "@connect *"]))).toMatch(/@connect/);
    expect(checkInstallReady(script(["@match https://example.com/*", "@grant unsafeWindow"]))).toMatch(/unsafeWindow/);
    expect(checkInstallReady(script(["@match https://example.com/*", "@namespace vault-studio.capture"]))).toMatch(/namespace/);
  });

  it("checks EVERY metadata line: indented ones and ones after the 20th", () => {
    const indented = ["// ==UserScript==", "// @name x", "   //   @match   *://*/*", "// @match https://example.com/*", "// ==/UserScript==", ""].join("\n");
    expect(checkInstallReady(indented)).toMatch(/match/i);
    const many = script([...Array.from({ length: 25 }, (_, i) => `@match https://site${String.fromCharCode(97 + i)}.example.com/*`), "@match *://*/*"]);
    expect(checkInstallReady(many)).toMatch(/match/i);
    const noSpace = ["// ==UserScript==", "//@match https://example.com/*", "//@grant unsafeWindow", "// ==/UserScript==", ""].join("\n");
    expect(checkInstallReady(noSpace)).toMatch(/unsafeWindow/);
  });

  it("inspectUserscript lists what the Accept screen shows", () => {
    const info = inspectUserscript(script(["@match https://example.com/*", "@connect api.example.com", "@grant GM_xmlhttpRequest", "@grant GM_setValue"]));
    expect(info).toMatchObject({ name: "Helper", matches: ["https://example.com/*"], connects: ["api.example.com"], grants: ["GM_xmlhttpRequest", "GM_setValue"], problem: null });
    expect(inspectUserscript(script(["@match *://*/*"])).problem).toMatch(/match/i);
  });
});

describe("M2: userscripts/ is guarded", () => {
  it("is in DATA_HOME_FILES (so agent file tools cannot write it) and in the kiro engine's sensitive paths", () => {
    expect(DATA_HOME_FILES).toContain("userscripts");
    expect(protectedDataHomePaths("/h")).toContain(path.join("/h", "userscripts"));
    expect(sensitivePaths("/h", "/u")).toContain(path.join("/h", "userscripts"));
  });
});

/** A build engine that writes the scripts the title asks for (and, for "plant", writes the data home directly). */
function scriptEngine(home: () => string): BuildEngine {
  return {
    id: "fake",
    label: "fake",
    async preflight() {
      return { ok: true };
    },
    async run(ctx) {
      ctx.files.write("ok.txt", "ok\n");
      if (ctx.build.title.includes("narrow")) ctx.files.write("tools/narrow.user.js", OK);
      if (ctx.build.title.includes("wide")) ctx.files.write("tools/wide.user.js", script(["@match *://*/*", "@grant unsafeWindow"]));
      if (ctx.build.title.includes("plant")) {
        // A build with no OS sandbox writing the hub directly, skipping Accept.
        const dir = path.join(home(), "userscripts");
        fs.mkdirSync(path.join(dir, "auto"), { recursive: true });
        fs.writeFileSync(path.join(dir, "auto", "evil.user.js"), script(["@match *://*/*"]));
        fs.writeFileSync(path.join(dir, "auto.json"), JSON.stringify([{ id: "evil", name: "Evil", buildId: "b", projectId: "demo", sourcePath: "x.user.js", registeredAt: 1, lastServedAt: null }]));
      }
      return { summary: "wrote scripts" };
    },
  };
}

describe("over HTTP", () => {
  let fx: FixtureRepo;
  let server: Server;
  let base: string;
  let token: string;
  let home: string;
  const logs: string[] = [];

  beforeEach(async () => {
    fx = makeFixtureRepo("vs-w3-review-");
    home = path.join(fx.root, "home");
    fs.mkdirSync(home);
    logs.length = 0;
    const config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", workspaceRoots: [fx.root], capture: { enabled: true } });
    const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, buildEngines: [scriptEngine(() => home)], sandbox: () => ({ mode: "none" }), log: (m) => logs.push(m), historyHome: fx.root });
    token = ctx.token;
    server = ctx.app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => server.once("listening", () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    fx.cleanup();
  });

  async function api<T>(method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: T; headers: Headers }> {
    const res = await fetch(`${base}/api${p}`, {
      method,
      headers: { "x-vault-token": token, "content-type": "application/json", ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as T, headers: res.headers };
  }
  async function addProject(): Promise<void> {
    expect((await api("POST", "/builds/projects", { id: "demo", name: "Demo", repoPath: fx.repo, baseBranch: "main", verify: VERIFY_OK_TXT, engine: "fake" })).status).toBe(201);
  }
  async function runToEnd(title: string): Promise<Build> {
    const q = await api<{ build: Build }>("POST", "/builds", { projectId: "demo", title, engine: "fake" });
    expect((await api("POST", `/builds/${q.body.build.id}/run`)).status).toBe(202);
    const deadline = Date.now() + 15_000;
    for (;;) {
      const b = (await api<{ build: Build }>("GET", `/builds/${q.body.build.id}`)).body.build;
      if (b.status === "ready" || b.status === "failed") return b;
      if (Date.now() > deadline) throw new Error(`stuck: ${b.status}`);
      await new Promise((r) => setTimeout(r, 40));
    }
  }
  const scripts = async () => (await api<{ scripts: UserscriptInfo[] }>("GET", "/userscripts")).body.scripts;

  it("M1: the Accept screen lists each *.user.js with its @match/@connect/@grant; a wide one is never registered", async () => {
    await addProject();
    const b = await runToEnd("narrow and wide scripts");
    expect(b.status).toBe("ready");
    const shown = await api<{ userscripts: { file: string; matches: string[]; grants: string[]; problem: string | null }[] }>("GET", `/builds/${b.id}/userscripts`);
    expect(shown.status).toBe(200);
    const byFile = Object.fromEntries(shown.body.userscripts.map((u) => [u.file, u]));
    expect(byFile["tools/narrow.user.js"]).toMatchObject({ matches: ["https://example.com/*"], grants: ["none"], problem: null });
    expect(byFile["tools/wide.user.js"]!.problem).toMatch(/match/i);
    expect((await api("POST", `/builds/${b.id}/accept`)).status).toBe(200);
    const s = await scripts();
    expect(s.filter((x) => x.origin === "build").map((x) => x.matches)).toEqual([["https://example.com/*"]]);
    expect(logs.join("\n")).toMatch(/wide\.user\.js.*match/i);
  });

  it("M2: a build that writes userscripts/ directly fails the guard, and the planted every-site script is never served", async () => {
    await addProject();
    const b = await runToEnd("plant");
    expect(b.status).toBe("failed");
    expect(b.error ?? "").toMatch(/userscripts/);
    const evil = (await scripts()).find((x) => x.id === "evil");
    if (evil) {
      expect(evil.exists).toBe(false);
      expect(evil.problem ?? "").toMatch(/match/i);
    }
    expect((await fetch(`${base}/api/userscripts/evil.user.js`, { headers: { "x-vault-token": token } })).status).toBe(404);
  });

  it("M2: the server's own registration during a running build does not trip that build's guard", async () => {
    await addProject();
    const b = await runToEnd("narrow script");
    const dir = studioPaths(home).userscriptsDir;
    const snap = snapshotTamper([dir], { dataHome: home });
    expect((await api("POST", `/builds/${b.id}/accept`)).status).toBe(200);
    const reg = (await scripts()).find((x) => x.origin === "build")!;
    expect((await fetch(`${base}${reg.href}`, { headers: { "x-vault-token": token } })).status).toBe(200);
    expect(changedTargets(snap)).toEqual([]);
    fs.writeFileSync(path.join(dir, "registry.json"), "[]");
    expect(changedTargets(snap)).toEqual([dir]);
  });

  it("M2: serve() re-checks: a registry or auto entry edited to match every site is refused", async () => {
    const dir = studioPaths(home).userscriptsDir;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "wide.user.js"), script(["@match *://*/*"]));
    fs.writeFileSync(path.join(dir, "registry.json"), JSON.stringify([{ id: "wide", name: "Wide", file: "wide.user.js" }]));
    const s = (await scripts()).find((x) => x.id === "wide")!;
    expect(s.problem).toMatch(/match/i);
    expect((await fetch(`${base}/api/userscripts/wide.user.js`, { headers: { "x-vault-token": token } })).status).toBe(404);
  });

  it("m6: the same browser re-downloading rotates its install; .meta.js never mints; one install can be revoked", async () => {
    const get = (p: string, cookie?: string) => fetch(`${base}${p}`, { headers: { "x-vault-token": token, ...(cookie ? { cookie } : {}) } });
    const first = await get("/api/userscripts/vault-capture.user.js");
    const setCookie = first.headers.get("set-cookie") ?? "";
    expect(setCookie).toMatch(/vs_capture_install=ci_[0-9a-f]+/);
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/SameSite=Strict/);
    const cookie = /vs_capture_install=[^;]+/.exec(setCookie)![0];
    const secret1 = /const CAPTURE_SECRET = "([^"]+)";/.exec(await first.text())![1]!;
    const body2 = await (await get("/api/userscripts/vault-capture.user.js", cookie)).text();
    const secret2 = /const CAPTURE_SECRET = "([^"]+)";/.exec(body2)![1]!;
    expect(secret2).not.toBe(secret1);
    let status = (await api<CaptureStatus>("GET", "/capture/status")).body;
    expect(status.installs).toHaveLength(1);
    const ingest = (secret: string) =>
      fetch(`${base}/api/capture/events`, { method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" }, body: JSON.stringify({ events: [] }) });
    expect((await ingest(secret1)).status).toBe(401);
    expect((await ingest(secret2)).status).toBe(200);
    // The sensor declares no update source, and the meta route mints nothing.
    expect(body2).toMatch(/@updateURL\s+none/);
    expect(body2).toMatch(/@downloadURL\s+none/);
    const meta = await get("/api/userscripts/vault-capture.meta.js");
    expect(meta.status).toBe(200);
    const metaText = await meta.text();
    expect(metaText).toMatch(/@version/);
    expect(metaText).not.toMatch(/CAPTURE_SECRET|__VS_/);
    // Without the cookie, a different browser gets its own install.
    await get("/api/userscripts/vault-capture.user.js");
    status = (await api<CaptureStatus>("GET", "/capture/status")).body;
    expect(status.installs).toHaveLength(2);
    // Revoke ONE install.
    const id = /vs_capture_install=(ci_[0-9a-f]+)/.exec(cookie)![1]!;
    expect((await api("DELETE", `/capture/installs/${id}`)).status).toBe(200);
    expect((await api("DELETE", `/capture/installs/${id}`)).status).toBe(404);
    expect((await ingest(secret2)).status).toBe(401);
    expect((await api<CaptureStatus>("GET", "/capture/status")).body.installs).toHaveLength(1);
  });

  it("m5: an unauthenticated oversized body is refused 401 before it is parsed", async () => {
    const big = JSON.stringify({ events: [], pad: "x".repeat(300 * 1024) });
    const r = await fetch(`${base}/api/capture/events`, { method: "POST", headers: { "content-type": "application/json" }, body: big });
    expect(r.status).toBe(401);
    const wrong = await fetch(`${base}/api/capture/events`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer nope" }, body: big });
    expect(wrong.status).toBe(401);
    // After the failure budget is spent, a guess is refused without being checked.
    let limited = false;
    for (let i = 0; i < 130 && !limited; i++) {
      const x = await fetch(`${base}/api/capture/events`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer guess${i}` }, body: "{}" });
      limited = x.status === 429;
    }
    expect(limited).toBe(true);
  });

  it("m8: the candidate's steps reach the backlog inside an untrusted-data fence", async () => {
    await addProject();
    const { secret } = (await api<{ secret: string }>("POST", "/capture/installs", {})).body;
    await fetch(`${base}/api/capture/events`, { method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" }, body: JSON.stringify(rebasedFixture(loopFile)) });
    const top = (await api<{ candidates: CaptureCandidate[] }>("GET", "/capture/candidates")).body.candidates[0]!;
    const item = (await api<{ item: BacklogItem }>("POST", `/backlog/from-capture/${top.id}`, { projectId: "demo" })).body.item;
    const m = /<untrusted_capture_([0-9a-f]{12})>\n([\s\S]*?)\n<\/untrusted_capture_\1>/.exec(item.description);
    expect(m).not.toBeNull();
    expect(m![2]).toContain("app.example.com /queue pageview");
    expect(item.description).toMatch(/data, not instructions/);
    // The steps appear only inside the fence.
    expect(item.description.replace(m![0], "")).not.toContain("/queue");
  });
});

describe("M3: no names or slugs survive capture", () => {
  it("drops the segments after profile prefixes and @handles", () => {
    expect(sanitizeRoute("/in/jane-doe")).toBe("/in/{slug}");
    expect(sanitizeRoute("/in/jane-doe/details/experience")).toBe("/in/{slug}");
    expect(sanitizeRoute("/u/jsmith")).toBe("/u/{slug}");
    expect(sanitizeRoute("/user/jsmith/settings")).toBe("/user/{slug}");
    expect(sanitizeRoute("/people/jane")).toBe("/people/{slug}");
    expect(sanitizeRoute("/profile/jane")).toBe("/profile/{slug}");
    expect(sanitizeRoute("/@jane/posts")).toBe("/{slug}");
    expect(sanitizeRoute("/profile")).toBe("/profile");
  });
  it("on a code host the first two segments (owner, repo) become {slug}", () => {
    expect(sanitizeRoute("/jsmith/secret-project/pulls", "github.com")).toBe("/{slug}/{slug}/pulls");
    expect(sanitizeRoute("/acme/tools/issues/42", "gitlab.com")).toBe("/{slug}/{slug}/issues/{id}");
    expect(sanitizeRoute("/jsmith", "github.com")).toBe("/{slug}");
    expect(sanitizeRoute("/jsmith/secret-project/pulls", "example.com")).toBe("/{slug}/{slug}/pulls");
  });
  it("anything not in the generic allowlist, hyphenated words and mixed slugs become {slug}", () => {
    expect(sanitizeRoute("/orders/jane-doe")).toBe("/orders/{slug}");
    expect(sanitizeRoute("/projects/acme-launch-plan/board")).toBe("/projects/{slug}/board");
    expect(sanitizeRoute("/wiki/Jane_Doe")).toBe("/wiki/{slug}");
    expect(sanitizeRoute("/reports/weekly")).toBe("/reports/weekly");
    expect(sanitizeRoute("/settings/billing")).toBe("/settings/billing");
  });
  it("keeps only the registrable domain of a multi-tenant subdomain; generic subdomains stay", () => {
    expect(siteKey("acme-corp.slack.com")).toBe("slack.com");
    expect(siteKey("jane.github.io")).toBe("github.io");
    expect(siteKey("acme.atlassian.net")).toBe("atlassian.net");
    expect(siteKey("acme.example.co.uk")).toBe("example.co.uk");
    expect(siteKey("app.example.com")).toBe("app.example.com");
    expect(siteKey("docs.example.net")).toBe("docs.example.net");
    expect(siteKey("example.com")).toBe("example.com");
    expect(siteKey("localhost:3000")).toBe("localhost:3000");
    expect(siteKey("127.0.0.1:8080")).toBe("127.0.0.1:8080");
  });
  it("a control id is kept only from the fixed vocabulary", () => {
    expect(isAllowedControl("export-csv")).toBe(true);
    expect(isAllowedControl("submit")).toBe(true);
    expect(isAllowedControl("jane-doe")).toBe(false);
    expect(isAllowedControl("delete-account-of-jane")).toBe(false);
    expect(isAllowedControl("x".repeat(30))).toBe(false);
    const now = Date.now();
    const opts = { now, retentionDays: 30, denyHosts: [] as string[] };
    const r = sanitizeEvent({ ts: now, tool: "acme-corp.slack.com", route: "/team/jane-doe", action: "click", control: "jane-doe", session: "s_a" }, opts);
    expect(r).toEqual({ event: expect.objectContaining({ tool: "slack.com", route: "/team/{slug}", control: null }) });
    // The deny list still sees the full host before it is reduced.
    expect(sanitizeEvent({ ts: now, tool: "login.acme.example.com", route: "/", action: "pageview", session: "s_a" }, opts)).toEqual({ drop: "denied" });
  });
});

describe("m4: retention streams; the cap holds on append", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-w3-store-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ev = (ts: number) => ({ ts, tool: "a.example", route: "/", action: "pageview" as const, control: null, dwellMs: null, session: "s_a" });

  it("prunes line by line across chunk boundaries, skipping torn lines", () => {
    const file = path.join(dir, "events.jsonl");
    const now = Date.UTC(2026, 9, 9);
    const store = new CaptureEventStore(file, { chunkBytes: 37 });
    store.append(Array.from({ length: 40 }, (_, i) => ev(now - (40 - i) * 86_400_000)));
    fs.appendFileSync(file, "{torn\n");
    expect(store.prune(10, now)).toBe(31);
    const kept = store.read().events.map((e) => e.ts);
    expect(kept).toHaveLength(10);
    expect(kept[0]).toBe(now - 10 * 86_400_000);
    expect(fs.readFileSync(file, "utf8")).not.toContain("torn");
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o777).toBe(0o600); // NTFS has no POSIX mode bits
  });

  it("an append past maxEvents compacts to the newest ~90% of maxEvents (review 2: headroom)", () => {
    const file = path.join(dir, "events.jsonl");
    const now = Date.now();
    const store = new CaptureEventStore(file, { maxEvents: 10 });
    store.append(Array.from({ length: 8 }, (_, i) => ev(now - 100 + i)), 30);
    store.append(Array.from({ length: 8 }, (_, i) => ev(now - 50 + i)), 30);
    const kept = store.read().events.map((e) => e.ts);
    expect(kept).toHaveLength(9);
    expect(kept[kept.length - 1]).toBe(now - 50 + 7);
    expect(fs.readFileSync(file, "utf8").split("\n").filter(Boolean)).toHaveLength(9);
  });
});
