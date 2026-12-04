/**
 * server/wave3-review2.test.ts — the second wave 3 review, written before
 * the fixes:
 *
 *  MAJOR 1  no userscript the hub serves may target Vault Studio itself:
 *           loopback, private and link-local hosts, *.localhost, any IP
 *           literal, wildcard-DNS loopback names, and this server's own
 *           public / extra origins are refused in @match, @include and
 *           @connect (build scripts AND the user's registry).
 *  MINOR 2  "*." on any shared multi-tenant platform domain is refused, from
 *           the one list the capture sanitiser uses too.
 *  MINOR 3  EVERY @namespace and @name line (any localised @name:xx too),
 *           after a full Unicode trim, may not claim the bundled sensor.
 *  MINOR 4  a full event store compacts to ~90% of the cap, so the next
 *           posts append without a rewrite.
 *  note     the "last fetched" stamp no longer writes the guarded folder.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "./index.js";
import { studioPaths } from "./config.js";
import { ConfigSchema, type Build, type UserscriptInfo } from "../shared/types.js";
import { checkInstallReady } from "./userscripts.js";
import { MULTI_TENANT_DOMAINS } from "./public-suffixes.js";
import { siteKey } from "./capture/sanitize.js";
import { CaptureEventStore } from "./capture/store.js";
import { fingerprintPath } from "./builds/fingerprint.js";
import { makeFixtureRepo, VERIFY_OK_TXT, type FixtureRepo } from "./builds/testing.js";
import type { BuildEngine } from "./builds/engines/types.js";

function script(meta: string[]): string {
  return ["// ==UserScript==", "// @name         Helper", "// @version      1.0.0", ...meta.map((m) => `// ${m}`), "// ==/UserScript==", "void 0;", ""].join("\n");
}
const OK = ["@match https://example.com/*"];

describe("MAJOR 1: a userscript may never target Vault Studio itself", () => {
  const self = { selfHosts: ["studio.example.net", "laptop.example.org"] };

  it("refuses loopback, private, link-local, IP-literal and *.localhost hosts in @match/@include", () => {
    for (const m of [
      "http://localhost/*",
      "http://localhost:3000/*",
      "http://127.0.0.1:5480/*",
      "http://127.1.2.3/*",
      "http://[::1]:5480/*",
      "http://0.0.0.0/*",
      "http://10.0.0.5/*",
      "http://172.16.0.1/*",
      "http://172.31.255.255/*",
      "http://192.168.1.10/*",
      "http://169.254.169.254/*",
      "https://8.8.8.8/*",
      "http://studio.localhost/*",
      "http://*.localhost/*",
      "http://127.0.0.1.nip.io/*",
      "http://app.localtest.me/*",
      "http://0x7f000001/*",
      "http://2130706433/*",
    ]) {
      expect(checkInstallReady(script([`@match ${m}`]), self), m).toMatch(/Vault Studio|loopback|private|IP|top-level/i);
      expect(checkInstallReady(script([`@include ${m}`]), self), `include ${m}`).not.toBeNull();
    }
  });

  it("refuses this server's own public / extra origin hosts", () => {
    expect(checkInstallReady(script(["@match https://studio.example.net/*"]), self)).toMatch(/Vault Studio/);
    expect(checkInstallReady(script(["@match https://*.example.org/*", "@connect laptop.example.org"]), self)).toMatch(/Vault Studio/);
    expect(checkInstallReady(script(["@match https://STUDIO.example.net:8443/*"]), self)).toMatch(/Vault Studio/);
  });

  it("refuses loopback, private, IP-literal and self hosts in @connect", () => {
    for (const c of ["localhost", "127.0.0.1", "::1", "[::1]", "10.1.2.3", "192.168.0.1", "169.254.169.254", "0.0.0.0", "dev.localhost", "studio.example.net", "1.1.1.1"]) {
      expect(checkInstallReady(script([...OK, `@connect ${c}`]), self), c).toMatch(/@connect/);
    }
    expect(checkInstallReady(script([...OK, "@connect api.example.com", "@connect self"]), self)).toBeNull();
  });
});

describe("MINOR 2: one shared multi-tenant list", () => {
  it("is shared with the sanitiser and covers the cloud platforms", () => {
    for (const d of ["amazonaws.com", "cloudfront.net", "vercel.app", "netlify.app", "pages.dev", "herokuapp.com", "github.io", "atlassian.net", "myshopify.com", "azurewebsites.net", "blogspot.com"]) {
      expect(MULTI_TENANT_DOMAINS.has(d), d).toBe(true);
    }
    expect(siteKey("my-bucket.s3.amazonaws.com")).toBe("amazonaws.com");
    expect(siteKey("d1234.cloudfront.net")).toBe("cloudfront.net");
  });

  it("refuses '*.' on any of them (and anything under amazonaws.com); a named tenant is fine", () => {
    for (const d of [...MULTI_TENANT_DOMAINS]) expect(checkInstallReady(script([`@match https://*.${d}/*`])), d).toMatch(/public suffix|shared/);
    expect(checkInstallReady(script(["@match https://*.s3.amazonaws.com/*"]))).toMatch(/public suffix|shared/);
    expect(checkInstallReady(script(["@match https://*.execute-api.us-east-1.amazonaws.com/*"]))).toMatch(/public suffix|shared/);
    expect(checkInstallReady(script(["@match https://acme.atlassian.net/*"]))).toBeNull();
    expect(checkInstallReady(script(["@match https://*.acme.atlassian.net/*"]))).toBeNull();
  });
});

describe("MINOR 3: no claim on the sensor's identity", () => {
  it("checks every @namespace and @name line after a full Unicode trim", () => {
    const refused = [
      ["@namespace example.com/helper", "@namespace vault-studio.capture"],
      ["@namespace\u00A0vault-studio.capture\u00A0"],
      ["@namespace VAULT-STUDIO.CAPTURE"],
      ["@namespace vault-studio.\u200Bcapture"],
      ["@name Vault Capture"],
      ["@name   vault   CAPTURE  "],
      ["@name\u00A0Vault\u00A0Capture"],
      ["@name:de Vault Capture"],
      ["@name Vault\u200BCapture"],
    ];
    for (const meta of refused) expect(checkInstallReady(script([...OK, ...meta])), JSON.stringify(meta)).toMatch(/sensor/);
    // An NBSP-indented or NBSP-separated metadata line is still a metadata line.
    const nbsp = ["// ==UserScript==", "//\u00A0@match\u00A0https://example.com/*", "\u00A0//\u00A0@namespace vault-studio.capture", "// ==/UserScript==", ""].join("\n");
    expect(checkInstallReady(nbsp)).toMatch(/sensor/);
    expect(checkInstallReady(script([...OK, "@namespace example.com/capture-tools", "@name Vault Capture helper"]))).toBeNull();
  });
});

describe("MINOR 4: compaction leaves headroom", () => {
  it("a full store compacts to ~90% of the cap; the next appends do not rewrite the file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-w3r2-store-"));
    try {
      const file = path.join(dir, "events.jsonl");
      const now = Date.now();
      const ev = (ts: number) => ({ ts, tool: "a.example", route: "/", action: "pageview" as const, control: null, dwellMs: null, session: "s_a" });
      const store = new CaptureEventStore(file, { maxEvents: 100 });
      store.append(Array.from({ length: 101 }, (_, i) => ev(now - 1000 + i)), 30);
      expect(store.read().events).toHaveLength(90);
      const ino = fs.statSync(file).ino;
      for (let i = 0; i < 10; i++) store.append([ev(now + i)], 30);
      expect(store.read().events).toHaveLength(100);
      // No rewrite (a rename would change the inode) until the cap is passed again.
      expect(fs.statSync(file).ino).toBe(ino);
      store.append([ev(now + 50)], 30);
      expect(store.read().events).toHaveLength(90);
      expect(store.read().events.at(-1)!.ts).toBe(now + 50);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("over HTTP", () => {
  let fx: FixtureRepo;
  let server: Server;
  let base: string;
  let token: string;
  let home: string;

  const engine: BuildEngine = {
    id: "fake",
    label: "fake",
    async preflight() {
      return { ok: true };
    },
    async run(ctx) {
      ctx.files.write("ok.txt", "ok\n");
      ctx.files.write("tools/narrow.user.js", script(["@match https://example.com/*"]));
      ctx.files.write("tools/self.user.js", script(["@match http://127.0.0.1:5480/*", "@connect localhost"]).replace("Helper", "Self"));
      return { summary: "scripts" };
    },
  };

  beforeEach(async () => {
    fx = makeFixtureRepo("vs-w3r2-");
    home = path.join(fx.root, "home");
    fs.mkdirSync(home);
    const config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", workspaceRoots: [fx.root] });
    const ctx = createApp({
      config,
      paths: studioPaths(home),
      kiroAgentsDir: null,
      buildEngines: [engine],
      sandbox: () => ({ mode: "none" }),
      historyHome: fx.root,
      allowedOrigins: new Set(["http://127.0.0.1:5480", "https://studio.example.net"]),
      publicUrl: "https://studio.example.net",
    });
    token = ctx.token;
    server = ctx.app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => server.once("listening", () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    fx.cleanup();
  });

  const H = () => ({ "x-vault-token": token, "content-type": "application/json", origin: "http://127.0.0.1:5480" });
  async function api<T>(method: string, p: string, body?: unknown): Promise<{ status: number; body: T }> {
    const res = await fetch(`${base}/api${p}`, { method, headers: H(), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
  }

  it("a build's self-targeting script is never registered; the registry's is never served", async () => {
    expect((await api("POST", "/builds/projects", { id: "demo", name: "Demo", repoPath: fx.repo, baseBranch: "main", verify: VERIFY_OK_TXT, engine: "fake" })).status).toBe(201);
    const q = await api<{ build: Build }>("POST", "/builds", { projectId: "demo", title: "scripts", engine: "fake" });
    await api("POST", `/builds/${q.body.build.id}/run`);
    const deadline = Date.now() + 15_000;
    while ((await api<{ build: Build }>("GET", `/builds/${q.body.build.id}`)).body.build.status !== "ready") {
      if (Date.now() > deadline) throw new Error("stuck");
      await new Promise((r) => setTimeout(r, 40));
    }
    const shown = (await api<{ userscripts: { file: string; problem: string | null }[] }>("GET", `/builds/${q.body.build.id}/userscripts`)).body.userscripts;
    expect(shown.find((s) => s.file === "tools/self.user.js")!.problem).toMatch(/Vault Studio|loopback|IP/i);

    const dir = studioPaths(home).userscriptsDir;
    const before = fingerprintPath(dir);
    expect((await api("POST", `/builds/${q.body.build.id}/accept`)).status).toBe(200);
    const listed = (await api<{ scripts: UserscriptInfo[] }>("GET", "/userscripts")).body.scripts;
    expect(listed.filter((s) => s.origin === "build").map((s) => s.name)).toEqual(["Helper"]);

    // Note: fetching a build script (the "last fetched" stamp) does not touch the guarded folder.
    const afterAccept = fingerprintPath(dir);
    expect(afterAccept).not.toBe(before);
    const href = listed.find((s) => s.origin === "build")!.href;
    expect((await fetch(`${base}${href}`, { headers: H() })).status).toBe(200);
    expect(fingerprintPath(dir)).toBe(afterAccept);
    expect((await api<{ scripts: UserscriptInfo[] }>("GET", "/userscripts")).body.scripts.find((s) => s.href === href)!.lastServedAt).toBeTypeOf("number");

    // The user's own registry: the self-targeting refusal applies there too.
    fs.writeFileSync(path.join(dir, "mine.user.js"), script(["@match https://studio.example.net/*"]));
    fs.writeFileSync(path.join(dir, "registry.json"), JSON.stringify([{ id: "mine", name: "Mine", file: "mine.user.js" }]));
    const mine = (await api<{ scripts: UserscriptInfo[] }>("GET", "/userscripts")).body.scripts.find((s) => s.id === "mine")!;
    expect(mine.problem).toMatch(/Vault Studio/);
    expect((await fetch(`${base}/api/userscripts/mine.user.js`, { headers: H() })).status).toBe(404);
  });
});
