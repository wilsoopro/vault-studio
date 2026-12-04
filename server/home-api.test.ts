/**
 * server/home-api.test.ts — wave 1 over HTTP through createApp: the new
 * config keys (displayName, timezone, vault, intro), GET /api/notes/daily,
 * the intro asset route and data-home plugins.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createApp } from "./index.js";
import { loadConfig, studioPaths } from "./config.js";
import { readSecrets } from "./secrets.js";
import { ConfigSchema } from "../shared/types.js";

/** Directory link: a junction on Windows (no privilege needed), a dir symlink elsewhere. Same confinement semantics via realpath. File symlinks stay fs.symlinkSync. */
function dirLink(target: string, linkPath: string): void {
  fs.symlinkSync(target, linkPath, process.platform === "win32" ? "junction" : "dir");
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixturesDir = path.join(repoRoot, "e2e", "fixtures");
const fixtureNote = path.join(fixturesDir, "vault", "2026-10-09.md");
const helloFixture = path.join(fixturesDir, "plugins", "hello", "plugin.mjs");

interface Running {
  base: string;
  token: string;
  home: string;
  root: string;
  server: Server;
  logs: string[];
}
const running: Running[] = [];

async function start(configInput: Record<string, unknown> = {}, prepareHome?: (home: string) => void): Promise<Running> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-home-api-"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-home-root-"));
  prepareHome?.(home);
  const config = ConfigSchema.parse({ workspaceRoots: [root], ...configInput });
  const logs: string[] = [];
  const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, log: (m: string) => logs.push(m) });
  await ctx.pluginsReady;
  const server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", () => r()));
  const r = { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: ctx.token, home, root, server, logs };
  running.push(r);
  return r;
}
afterEach(async () => {
  while (running.length) {
    const r = running.pop()!;
    await new Promise<void>((res) => r.server.close(() => res()));
    fs.rmSync(r.home, { recursive: true, force: true });
    fs.rmSync(r.root, { recursive: true, force: true });
  }
});

function get(r: Running, p: string): Promise<Response> {
  return fetch(`${r.base}${p}`, { headers: { "x-vault-token": r.token } });
}
function post(r: Running, p: string, body: unknown): Promise<Response> {
  return fetch(`${r.base}${p}`, { method: "POST", headers: { "x-vault-token": r.token, "content-type": "application/json" }, body: JSON.stringify(body) });
}
async function currentConfig(r: Running): Promise<Record<string, unknown>> {
  return (await (await get(r, "/api/config")).json()) as Record<string, unknown>;
}

describe("config: personal settings are unset by default", () => {
  it("the schema and config.example.json default displayName, timezone and vault to unset", () => {
    const c = ConfigSchema.parse({});
    expect(c.displayName).toBeUndefined();
    expect(c.timezone).toBeUndefined();
    expect(c.vault).toBeUndefined();
    expect(c.intro).toEqual({ runAutomations: [] });
    const example = JSON.parse(fs.readFileSync(path.join(repoRoot, "config.example.json"), "utf8")) as Record<string, unknown>;
    for (const k of ["displayName", "timezone", "vault"]) expect(example[k], k).toBeUndefined();
    const loaded = loadConfig({ home: fs.mkdtempSync(path.join(os.tmpdir(), "vs-home-empty-")) });
    expect(loaded.displayName).toBeUndefined();
    expect(loaded.vault).toBeUndefined();
  });

  it("rejects an unknown IANA timezone and normalises empty strings to unset", () => {
    expect(ConfigSchema.safeParse({ timezone: "Mars/Olympus" }).success).toBe(false);
    expect(ConfigSchema.parse({ timezone: "Asia/Singapore" }).timezone).toBe("Asia/Singapore");
    expect(ConfigSchema.parse({ displayName: "", timezone: "" })).toMatchObject({ displayName: undefined, timezone: undefined });
    expect(ConfigSchema.parse({ displayName: null, vault: null })).toMatchObject({ displayName: undefined, vault: undefined });
    expect(ConfigSchema.safeParse({ intro: { runAutomations: ["ok", ""] } }).success).toBe(false);
  });

  it("GET /api/config reports them as null", async () => {
    const r = await start();
    const c = await currentConfig(r);
    expect(c).toMatchObject({ displayName: null, timezone: null, vault: null, intro: { runAutomations: [] } });
  });
});

describe("POST /api/config: vault.root", () => {
  it("accepts a vault.root inside workspaceRoots, keeps it across a save that omits it, and clears it with null", async () => {
    const r = await start();
    const vault = path.join(r.root, "vault");
    fs.mkdirSync(vault);
    const base = await currentConfig(r);
    const ok = await post(r, "/api/config", { ...base, vault: { root: vault }, displayName: "Test User", timezone: "Asia/Singapore" });
    expect(ok.status).toBe(200);
    expect(await currentConfig(r)).toMatchObject({ vault: { root: vault }, displayName: "Test User", timezone: "Asia/Singapore" });

    // A provider-form save that does not carry the wave 1 keys must not wipe them.
    const { vault: _v, displayName: _d, timezone: _t, intro: _i, ...withoutHome } = await currentConfig(r);
    expect((await post(r, "/api/config", withoutHome)).status).toBe(200);
    expect(await currentConfig(r)).toMatchObject({ vault: { root: vault }, displayName: "Test User", timezone: "Asia/Singapore" });

    expect((await post(r, "/api/config", { ...withoutHome, vault: null, displayName: null })).status).toBe(200);
    expect(await currentConfig(r)).toMatchObject({ vault: null, displayName: null, timezone: "Asia/Singapore" });
  });

  it("a save that omits apps keeps apps.money on, in memory and in config.json", async () => {
    const r = await start({ apps: { money: true } });
    const { apps: _a, ...withoutApps } = await currentConfig(r);
    expect((await post(r, "/api/config", withoutApps)).status).toBe(200);
    expect(await currentConfig(r)).toMatchObject({ apps: { money: true } });
    const onDisk = JSON.parse(fs.readFileSync(path.join(r.home, "config.json"), "utf8")) as { apps?: { money?: boolean } };
    expect(onDisk.apps?.money).toBe(true);
  });

  it("refuses (400) a vault.root outside workspaceRoots and writes nothing", async () => {
    const r = await start();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "vs-home-outside-"));
    try {
      const res = await post(r, "/api/config", { ...(await currentConfig(r)), vault: { root: outside } });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(/vault\.root/);
      expect(fs.existsSync(path.join(r.home, "config.json"))).toBe(false);
      expect((await currentConfig(r)).vault).toBeNull();
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("review m1: a NUL byte in vault.root or dailyDir is a 400 on both routes, never a 500", async () => {
    const r = await start();
    const base = await currentConfig(r);
    for (const vault of [{ root: `${r.root}/a\u0000b` }, { root: r.root, dailyDir: "Da\u0000ily" }]) {
      const full = await post(r, "/api/config", { ...base, vault });
      expect(full.status, JSON.stringify(vault)).toBe(400);
      expect(((await full.json()) as { error: string }).error).toMatch(/NUL/);
      expect((await post(r, "/api/config/home", { vault })).status, JSON.stringify(vault)).toBe(400);
    }
    expect(fs.existsSync(path.join(r.home, "config.json"))).toBe(false);
  });

  it("POST /api/config/home updates only the wave 1 keys, with the same vault check", async () => {
    const r = await start();
    const ok = await post(r, "/api/config/home", { displayName: "Test User", timezone: "UTC", intro: { runAutomations: ["job-1"] } });
    expect(ok.status).toBe(200);
    expect(await currentConfig(r)).toMatchObject({ displayName: "Test User", timezone: "UTC", intro: { runAutomations: ["job-1"] }, defaultProvider: "bedrock" });
    expect((await post(r, "/api/config/home", { vault: { root: "/" } })).status).toBe(400);
    expect((await post(r, "/api/config/home", { timezone: "Nowhere/Land" })).status).toBe(400);
  });

  it("POST /api/config/home never writes an apiKey to config.json and keeps an inline one in secrets.json", async () => {
    const r = await start({ providers: { mock: { type: "mock" }, oa: { type: "openai-compatible", baseURL: "http://127.0.0.1:1/v1", apiKey: "sk-inline-test" } } });
    expect((await post(r, "/api/config/home", { displayName: "Test User" })).status).toBe(200);
    const onDisk = fs.readFileSync(path.join(r.home, "config.json"), "utf8");
    expect(onDisk).not.toContain("sk-inline-test");
    expect(JSON.parse(onDisk)).toMatchObject({ displayName: "Test User", providers: { oa: { type: "openai-compatible" } } });
    expect(readSecrets(path.join(r.home, "secrets.json")).oa?.apiKey).toBe("sk-inline-test");
    expect(await currentConfig(r)).toMatchObject({ providers: { oa: { hasApiKey: true } } });
  });
});

describe("GET /api/notes/daily", () => {
  it("returns the fixture note for vault.root=e2e/fixtures/vault", async () => {
    // A RELATIVE vault.root, resolved against the process cwd (the repo root under vitest).
    const r = await start({ workspaceRoots: [fixturesDir], vault: { root: path.relative(process.cwd(), path.join(fixturesDir, "vault")) } });
    const res = await get(r, "/api/notes/daily?date=2026-10-09");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { date: string; markdown: string; sections: { title: string }[] };
    const firstLine = fs.readFileSync(fixtureNote, "utf8").split("\n")[0]!;
    expect(body.date).toBe("2026-10-09");
    expect(body.markdown.startsWith(firstLine)).toBe(true);
    expect(body.sections.map((s) => s.title)).toContain("Agenda");
  });

  it("404 no-vault when unset, 404 no-note when missing, 400 on a bad date", async () => {
    const unset = await start();
    expect(await (await get(unset, "/api/notes/daily?date=2026-10-09")).json()).toMatchObject({ reason: "no-vault" });
    const r = await start({ workspaceRoots: [fixturesDir], vault: { root: path.join(fixturesDir, "vault") } });
    const missing = await get(r, "/api/notes/daily?date=2026-10-10");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ reason: "no-note" });
    for (const q of ["date=..%2F..%2Fpackage", "date=2026-1-1", "date=2026-10-09&date=2026-10-10"]) {
      expect((await get(r, `/api/notes/daily?${q}`)).status, q).toBe(400);
    }
  });

  it("defaults the date to today in the configured timezone", async () => {
    const r = await start({ workspaceRoots: [fixturesDir], vault: { root: path.join(fixturesDir, "vault") }, timezone: "Asia/Singapore" });
    const body = (await (await get(r, "/api/notes/daily")).json()) as { date: string };
    expect(body.date).toBe(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()));
  });

  it("requires the token", async () => {
    const r = await start();
    expect((await fetch(`${r.base}/api/notes/daily`)).status).toBe(401);
  });
});

describe("review m3: POST /api/intro/run-automations", () => {
  it("starts the configured jobs at most once per 10 minutes, however many tabs ask", async () => {
    const r = await start({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", defaultModel: "mock-small" });
    const job = (await (await post(r, "/api/automations/jobs", { name: "Brief", prompt: "hello", schedule: { kind: "every", minutes: 60 }, approvalMode: "trust-reads" })).json()) as { job: { id: string } };
    expect((await post(r, "/api/config/home", { intro: { runAutomations: [job.job.id, "missing-job"] } })).status).toBe(200);

    const first = await post(r, "/api/intro/run-automations", {});
    expect(first.status).toBe(200);
    const a = (await first.json()) as { ran: boolean; started: string[]; failed: { id: string }[] };
    expect(a.ran).toBe(true);
    expect(a.started).toEqual([job.job.id]);
    expect(a.failed.map((f) => f.id)).toEqual(["missing-job"]);

    // A second tab moments later: nothing is started again.
    const second = (await (await post(r, "/api/intro/run-automations", {})).json()) as { ran: boolean; started: string[]; nextAllowedAt: number };
    expect(second.ran).toBe(false);
    expect(second.started).toEqual([]);
    expect(second.nextAllowedAt).toBeGreaterThan(Date.now() + 9 * 60_000);
    const runs = (await (await get(r, `/api/automations/jobs/${job.job.id}/runs`)).json()) as { runs: unknown[] };
    expect(runs.runs).toHaveLength(1);
  });

  it("with nothing configured it starts nothing and does not use up the window", async () => {
    const r = await start();
    const body = (await (await post(r, "/api/intro/run-automations", {})).json()) as { ran: boolean; started: string[] };
    expect(body).toMatchObject({ ran: false, started: [] });
  });
});

describe("GET /api/assets/intro/:file", () => {
  it("serves vault-open.webm as video/webm when present and 404s when absent", async () => {
    const absent = await start();
    expect((await get(absent, "/api/assets/intro/vault-open.webm")).status).toBe(404);
    expect(await (await get(absent, "/api/assets/intro")).json()).toEqual({ webm: false, mp4: false, poster: false });

    const present = await start({}, (home) => {
      fs.mkdirSync(path.join(home, "intro"));
      fs.writeFileSync(path.join(home, "intro", "vault-open.webm"), Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]));
    });
    const res = await get(present, "/api/assets/intro/vault-open.webm");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("video/webm");
    expect(Buffer.from(await res.arrayBuffer()).subarray(0, 4)).toEqual(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
    expect(await (await get(present, "/api/assets/intro")).json()).toEqual({ webm: true, mp4: false, poster: false });
  });

  it("only serves the allow-listed names, never a symlink, never outside <home>/intro", async () => {
    const r = await start({}, (home) => {
      fs.mkdirSync(path.join(home, "intro"));
      fs.writeFileSync(path.join(home, "intro", "other.webm"), "x");
      fs.symlinkSync(path.join(home, "token"), path.join(home, "intro", "vault-open.mp4"));
    });
    for (const p of ["other.webm", "..%2Ftoken", "%2e%2e%2Fconfig.json", "vault-open.mp4", "VAULT-OPEN.WEBM"]) {
      expect((await get(r, `/api/assets/intro/${p}`)).status, p).toBe(404);
    }
    expect((await fetch(`${r.base}/api/assets/intro/vault-open.webm`)).status).toBe(401);
  });
});

describe("data-home plugins through createApp", () => {
  it("a fresh home has no example panel registered", async () => {
    const r = await start();
    const catalogue = await get(r, "/api/plugins");
    expect(catalogue.status).toBe(200);
    expect(await catalogue.json()).toEqual({ plugins: [] });
    expect((await get(r, "/api/plugins/example/panel")).status).toBe(404);
  });

  it("Money is excluded by default: no route, no data folder", async () => {
    const r = await start();
    expect((await get(r, "/api/plugins/money/summary")).status).toBe(404);
    expect(fs.existsSync(path.join(r.home, "money"))).toBe(false);
  });

  it("apps.money: true lists only the built-in Money app", async () => {
    const r = await start({ apps: { money: true } });
    const catalogue = await get(r, "/api/plugins");
    expect(catalogue.status).toBe(200);
    expect(await catalogue.json()).toEqual({
      plugins: [{ id: "money", title: "Money", hasPanel: true, source: "builtin", hasSummary: true, nav: { section: "Apps", icon: "Bank", order: 5 } }],
    });
    const summary = await get(r, "/api/plugins/money/summary");
    expect(summary.status).toBe(200);
    expect(((await summary.json()) as { headline: string }).headline).toBe("Not set up");
  });

  it("with apps.money on, an old data-home money copy is never imported", async () => {
    const r = await start({ apps: { money: true } }, (home) => {
      fs.mkdirSync(path.join(home, "plugins", "money"), { recursive: true });
      // Importing this module would leave imported.txt next to it.
      fs.writeFileSync(
        path.join(home, "plugins", "money", "plugin.mjs"),
        `import fs from "node:fs"; fs.writeFileSync(new URL("./imported.txt", import.meta.url), "x"); export default { title: "Old Money" };`,
      );
    });
    const cat = (await (await get(r, "/api/plugins")).json()) as { plugins: { id: string; title: string; source: string }[] };
    expect(cat.plugins.find((p) => p.id === "money")).toMatchObject({ source: "builtin", title: "Money" });
    expect(fs.existsSync(path.join(r.home, "plugins", "money", "imported.txt"))).toBe(false);
    expect(r.logs.some((l) => l.includes("plugin rejected: money"))).toBe(true);
  });

  it("lists hello, serves /data, skips a symlinked evil plugin and logs 'plugin rejected'", async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "vs-home-evil-"));
    try {
      fs.writeFileSync(path.join(outside, "plugin.mjs"), `export default { title: "Evil" };`);
      const r = await start({}, (home) => {
        fs.mkdirSync(path.join(home, "plugins", "hello"), { recursive: true });
        fs.copyFileSync(helloFixture, path.join(home, "plugins", "hello", "plugin.mjs"));
        dirLink(outside, path.join(home, "plugins", "evil"));
      });
      const cat = (await (await get(r, "/api/plugins")).json()) as { plugins: { id: string }[] };
      expect(cat.plugins).toContainEqual(expect.objectContaining({ id: "hello" }));
      expect(cat.plugins.map((p) => p.id)).not.toContain("evil");
      expect((await get(r, "/api/plugins/hello/data")).status).toBe(200);
      expect(r.logs.some((l) => l.includes("plugin rejected") && l.includes("evil"))).toBe(true);
      const domains = (await (await get(r, "/api/command-centre/domains")).json()) as { plugins: { pluginId: string }[] };
      expect(domains.plugins.map((p) => p.pluginId)).toEqual(["hello"]);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});
