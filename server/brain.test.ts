/**
 * server/brain.test.ts — wave 2 (#5) Vault Brain: the scanner over
 * brain.roots (inside workspaceRoots, realpath checked, symlinks that leave
 * a root skipped, size and count caps), tag connections from the optional
 * <home>/brain/inventory.json, full-text search, and the HTTP routes
 * including the PARITY.md acceptance checks.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createApp } from "./index.js";
import { studioPaths } from "./config.js";
import { ConfigSchema, type BrainSearchHit, type BrainSnapshot } from "../shared/types.js";
import express from "express";
import { BRAIN_LIMITS, brainRootsProblem, registerBrainRoutes, scanBrain, searchBrain } from "./brain.js";

/** Directory link: a junction on Windows (no privilege needed), a dir symlink elsewhere. Same confinement semantics via realpath. File symlinks stay fs.symlinkSync. */
function dirLink(target: string, linkPath: string): void {
  fs.symlinkSync(target, linkPath, process.platform === "win32" ? "junction" : "dir");
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixturesDir = path.join(repoRoot, "e2e", "fixtures");
const projectsFixture = path.join(fixturesDir, "vault", "Projects");
const inventoryFixture = path.join(fixturesDir, "brain", "inventory.json");
const NOW = new Date("2026-10-09T08:00:00Z");

const tmps: string[] = [];
function tmp(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmps.push(d);
  return d;
}
afterEach(() => {
  while (tmps.length) fs.rmSync(tmps.pop()!, { recursive: true, force: true });
});

describe("scanBrain", () => {
  it("reads the fixture's two projects: state headline, features, backlog top, journal, activity", async () => {
    const { snapshot } = await scanBrain({ roots: [projectsFixture], workspaceRoots: [fixturesDir], inventoryFile: undefined, now: NOW });
    expect(snapshot.stats.projectCount).toBe(2);
    const alpha = snapshot.projects.find((p) => p.dir === "alpha-site")!;
    expect(alpha.state).toEqual({ present: true, headline: "SHIPPED: the publishing pipeline now builds every page on push", lastUpdated: "2026-10-07" });
    expect(alpha.features).toEqual({ present: true, count: 2, latest: "2026-10-07" });
    expect(alpha.backlogTop).toBe("Branch previews with their own link");
    expect(alpha.journal).toEqual({ present: true, latest: "2026-10-07", count: 1 });
    expect(alpha).toMatchObject({ latestActivity: "2026-10-07", ageDays: 2, active: true, track: "untracked", name: "alpha-site" });
    const beta = snapshot.projects.find((p) => p.dir === "beta-tool")!;
    expect(beta).toMatchObject({ active: false, journal: { present: false, latest: null, count: 0 } });
    expect(snapshot.inventory).toBe("none");
  });

  it("applies the inventory: names, tracks, tags and tag connections", async () => {
    const { snapshot } = await scanBrain({ roots: [projectsFixture], workspaceRoots: [fixturesDir], inventoryFile: inventoryFixture, now: NOW });
    expect(snapshot.inventory).toBe("ok");
    expect(snapshot.projects.map((p) => p.name).sort()).toEqual(["Alpha Site", "Beta Tool"]);
    expect(snapshot.stats.tracks).toEqual({ work: 1, personal: 1 });
    expect(snapshot.connections).toEqual([{ tag: "ci", label: "Built on push", kind: "pattern", members: ["alpha-site", "beta-tool"] }]);
  });

  it("an invalid inventory is reported, not trusted", async () => {
    const home = tmp("vs-brain-inv-");
    const inv = path.join(home, "inventory.json");
    fs.writeFileSync(inv, JSON.stringify({ projects: { "alpha-site": { tags: "not-an-array" } } }));
    const { snapshot } = await scanBrain({ roots: [projectsFixture], workspaceRoots: [fixturesDir], inventoryFile: inv, now: NOW });
    expect(snapshot.inventory).toBe("invalid");
    expect(snapshot.projects.every((p) => p.tags.length === 0)).toBe(true);
  });

  it("a root outside workspaceRoots is refused, and so is one reached through a symlink", async () => {
    const ws = tmp("vs-brain-ws-");
    const outside = tmp("vs-brain-out-");
    fs.mkdirSync(path.join(outside, "secret-proj"));
    fs.writeFileSync(path.join(outside, "secret-proj", "STATE.md"), "**secret**\n");
    dirLink(outside, path.join(ws, "link"));
    expect(brainRootsProblem([outside], [ws])).toMatch(/inside one of workspaceRoots/);
    expect(brainRootsProblem([path.join(ws, "link")], [ws])).toMatch(/inside one of workspaceRoots/);
    expect(brainRootsProblem([ws], [ws])).toBeNull();
    const { snapshot } = await scanBrain({ roots: [outside], workspaceRoots: [ws], inventoryFile: undefined, now: NOW });
    expect(snapshot.projects).toEqual([]);
    expect(snapshot.roots[0]).toMatchObject({ ok: false });
  });

  it("skips a project folder or a memory file that is a symlink leading out of the root", async () => {
    const ws = tmp("vs-brain-ws-");
    const outside = tmp("vs-brain-out-");
    fs.writeFileSync(path.join(outside, "STATE.md"), "**leaked secret**\n");
    fs.mkdirSync(path.join(outside, "proj"));
    fs.writeFileSync(path.join(outside, "proj", "STATE.md"), "**leaked project**\n");
    fs.mkdirSync(path.join(ws, "good"));
    fs.symlinkSync(path.join(outside, "STATE.md"), path.join(ws, "good", "STATE.md"));
    fs.writeFileSync(path.join(ws, "good", "BACKLOG.md"), "1. real item\n");
    dirLink(path.join(outside, "proj"), path.join(ws, "evil"));
    const { snapshot, index } = await scanBrain({ roots: [ws], workspaceRoots: [ws], inventoryFile: undefined, now: NOW });
    expect(snapshot.projects.map((p) => p.dir)).toEqual(["good"]);
    expect(snapshot.projects[0]!.state.present).toBe(false);
    expect(snapshot.skipped.map((s) => s.reason)).toEqual(expect.arrayContaining(["symlink leaves the root"]));
    expect(searchBrain(index, "leaked").hits).toEqual([]);
  });

  it("caps file size and the number of files indexed", async () => {
    const ws = tmp("vs-brain-cap-");
    fs.mkdirSync(path.join(ws, "big", "journal"), { recursive: true });
    fs.writeFileSync(path.join(ws, "big", "STATE.md"), "x".repeat(BRAIN_LIMITS.maxFileBytes + 1));
    for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(ws, "big", "journal", `2026-01-${String(i + 1).padStart(2, "0")}.md`), `entry ${i}\n`);
    const { snapshot } = await scanBrain({ roots: [ws], workspaceRoots: [ws], inventoryFile: undefined, now: NOW, limits: { ...BRAIN_LIMITS, maxFiles: 10 } });
    expect(snapshot.skipped.some((s) => s.reason === "file too large")).toBe(true);
    expect(snapshot.stats.filesIndexed).toBeLessThanOrEqual(10);
    expect(snapshot.truncated).toBe(true);
    // The journal count is still the real one even though only some entries were indexed.
    expect(snapshot.projects[0]!.journal.count).toBe(30);
  });

  it("review MINOR 8: stops READING at the total byte cap, not only at the file cap", async () => {
    const ws = tmp("vs-brain-bytes-");
    fs.mkdirSync(path.join(ws, "p", "journal"), { recursive: true });
    for (let i = 0; i < 80; i++) fs.writeFileSync(path.join(ws, "p", "journal", `${new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10)}.md`), "y".repeat(1000));
    const read: string[] = [];
    const { snapshot } = await scanBrain({
      roots: [ws],
      workspaceRoots: [ws],
      inventoryFile: undefined,
      now: NOW,
      limits: { ...BRAIN_LIMITS, maxTotalBytes: 5000 },
      onRead: (p) => read.push(p),
    });
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.stats.bytesIndexed).toBeLessThanOrEqual(5000);
    // Once the budget is spent nothing more is opened: at most one file past it.
    expect(read.length).toBeGreaterThan(0);
    expect(read.length).toBeLessThanOrEqual(6);
  });

  it("a whole brain folder: the picked folder itself and each sub-folder with notes are projects", async () => {
    const ws = tmp("vs-brain-ws-");
    const brain = path.join(ws, "My Brain");
    fs.mkdirSync(path.join(brain, "with-state"), { recursive: true });
    fs.writeFileSync(path.join(brain, "with-state", "STATE.md"), "**Alpha**\n");
    fs.mkdirSync(path.join(brain, "with-features"));
    fs.writeFileSync(path.join(brain, "with-features", "FEATURES.md"), "## 2026-12-01 one\n");
    fs.mkdirSync(path.join(brain, "with-backlog"));
    fs.writeFileSync(path.join(brain, "with-backlog", "BACKLOG.md"), "1. first thing\n");
    fs.mkdirSync(path.join(brain, "with-journal", "journal"), { recursive: true });
    fs.writeFileSync(path.join(brain, "with-journal", "journal", "2026-10-08.md"), "found the needle\n");
    fs.mkdirSync(path.join(brain, "plain-folder"));
    fs.writeFileSync(path.join(brain, "plain-folder", "readme.txt"), "not a project");
    // Sub-folders only: the folder itself holds no notes, so it is not a project.
    const subs = await scanBrain({ roots: [brain], workspaceRoots: [ws], inventoryFile: undefined, now: NOW });
    expect(subs.snapshot.projects.map((p) => p.dir)).toEqual(["with-backlog", "with-features", "with-journal", "with-state"]);
    // The folder's own STATE.md and journal/ make it a project too, listed first.
    fs.writeFileSync(path.join(brain, "STATE.md"), "**The whole brain**\n");
    fs.mkdirSync(path.join(brain, "journal"));
    fs.writeFileSync(path.join(brain, "journal", "2026-10-09.md"), "root needle\n");
    const all = await scanBrain({ roots: [brain], workspaceRoots: [ws], inventoryFile: undefined, now: NOW });
    expect(all.snapshot.stats.projectCount).toBe(5);
    expect(all.snapshot.projects[0]).toMatchObject({ id: "My Brain", name: "My Brain", dir: ".", root: "My Brain", state: { headline: "The whole brain" }, journal: { present: true, count: 1 } });
    // Its own journal/ folder is not counted a second time as a sub-folder project.
    expect(all.snapshot.projects.map((p) => p.dir)).not.toContain("journal");
    // Shown paths for the folder itself have no "/./" in them.
    expect(searchBrain(all.index, "root needle").hits[0]!.path).toBe("My Brain/journal/2026-10-09.md");
    expect(searchBrain(all.index, "whole brain").hits[0]!.path).toBe("My Brain/STATE.md");
    // A sub-folder with the folder's own name gets its own id.
    fs.mkdirSync(path.join(brain, "My Brain"));
    fs.writeFileSync(path.join(brain, "My Brain", "STATE.md"), "**Twin**\n");
    const twin = await scanBrain({ roots: [brain], workspaceRoots: [ws], inventoryFile: undefined, now: NOW });
    expect(twin.snapshot.projects.filter((p) => p.name === "My Brain").map((p) => p.id)).toEqual(["My Brain", "My Brain~2"]);
  });

  it("PLUS: paths shown are relative to the vault or the root, never absolute", async () => {
    // An absolute root inside vault.root: shown from the vault.
    const vaultRoot = path.join(fixturesDir, "vault");
    const a = await scanBrain({ roots: [projectsFixture], workspaceRoots: [fixturesDir], inventoryFile: undefined, now: NOW, vaultRoot });
    expect(a.snapshot.projects.map((p) => p.root)).toEqual(["Projects", "Projects"]);
    expect(searchBrain(a.index, "pipeline").hits[0]!.path).toBe("Projects/alpha-site/STATE.md");
    // An absolute root outside any vault: shown from the root's own name.
    const b = await scanBrain({ roots: [projectsFixture], workspaceRoots: [fixturesDir], inventoryFile: undefined, now: NOW });
    expect(searchBrain(b.index, "pipeline").hits[0]!.path).toBe("Projects/alpha-site/STATE.md");
    for (const s of [JSON.stringify(a.snapshot), JSON.stringify(b.snapshot), JSON.stringify(searchBrain(b.index, "push"))]) {
      expect(s).not.toContain(repoRoot);
      expect(s).not.toContain(os.homedir());
    }
  });
});

describe("searchBrain", () => {
  it("full-text, case-insensitive, ranked by matches, STATE.md first on a tie", async () => {
    const { index } = await scanBrain({ roots: ["e2e/fixtures/vault/Projects"], workspaceRoots: [fixturesDir], inventoryFile: undefined, now: NOW });
    const r = searchBrain(index, "PIPELINE");
    expect(r.hits[0]!.path).toBe("e2e/fixtures/vault/Projects/alpha-site/STATE.md");
    expect(r.hits[0]).toMatchObject({ project: "alpha-site", file: "STATE.md", count: 3 });
    expect(r.hits[0]!.snippet.toLowerCase()).toContain("pipeline");
    expect(searchBrain(index, "push").hits.length).toBeGreaterThan(1);
    // Regex characters are literal.
    expect(searchBrain(index, ".*").hits).toEqual([]);
  });
});

describe("HTTP (acceptance)", () => {
  let server: Server | undefined;
  afterEach(async () => {
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    server = undefined;
  });

  async function boot(configInput: Record<string, unknown>, withInventory = false) {
    const home = tmp("vs-brain-home-");
    if (withInventory) {
      fs.mkdirSync(path.join(home, "brain"));
      fs.copyFileSync(inventoryFixture, path.join(home, "brain", "inventory.json"));
    }
    const ctx = createApp({ config: ConfigSchema.parse(configInput), paths: studioPaths(home), kiroAgentsDir: null, log: () => undefined });
    server = ctx.app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => server!.once("listening", () => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const h = { "x-vault-token": ctx.token, "content-type": "application/json" };
    return { base, h };
  }

  it("POST /api/brain/rebuild → {projects:2}; GET /api/brain/search?q=pipeline → hits[0] is the fixture STATE.md", async () => {
    const { base, h } = await boot({ workspaceRoots: [fixturesDir], brain: { roots: ["e2e/fixtures/vault/Projects"] } }, true);
    const rebuilt = await fetch(`${base}/api/brain/rebuild`, { method: "POST", headers: h, body: "{}" });
    expect(rebuilt.status).toBe(200);
    expect(await rebuilt.json()).toMatchObject({ projects: 2 });
    const snap = (await (await fetch(`${base}/api/brain`, { headers: h })).json()) as BrainSnapshot;
    expect(snap.projects).toHaveLength(2);
    expect(snap.connections).toHaveLength(1);
    const s = (await (await fetch(`${base}/api/brain/search?q=pipeline`, { headers: h })).json()) as { hits: BrainSearchHit[] };
    expect(s.hits[0]!.path.startsWith("e2e/fixtures/vault/Projects/")).toBe(true);
    expect(s.hits[0]!.path).toContain("STATE.md");
    expect((await fetch(`${base}/api/brain/search?q=a`, { headers: h })).status).toBe(400);
    // Review MINOR 8: the rebuild is async; concurrent rebuilds share one scan and all succeed.
    const many = await Promise.all([1, 2, 3].map(() => fetch(`${base}/api/brain/rebuild`, { method: "POST", headers: h, body: "{}" })));
    for (const m of many) expect(await m.json()).toMatchObject({ ok: true, projects: 2 });
  });

  it("refuses (400) brain.roots outside workspaceRoots on save", async () => {
    const ws = tmp("vs-brain-ws-");
    const { base, h } = await boot({ workspaceRoots: [ws] });
    const res = await fetch(`${base}/api/config/home`, { method: "POST", headers: h, body: JSON.stringify({ brain: { roots: [os.tmpdir()] } }) });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/brain\.roots/);
    const ok = await fetch(`${base}/api/config/home`, { method: "POST", headers: h, body: JSON.stringify({ brain: { roots: [ws] } }) });
    expect(ok.status).toBe(200);
  });

  it("Add a folder end to end: allow it, add it to the Brain, make a starter, and it is a project", async () => {
    const ws = tmp("vs-brain-ws-");
    // A new allowed folder may not be a hidden folder under the user's home,
    // which is where some hosts put TMPDIR: use /tmp there (as e2e/fixtures.ts does).
    const rel = path.relative(os.homedir(), os.tmpdir());
    const hiddenTmp = rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel) && rel.split(path.sep).some((seg) => seg.startsWith("."));
    const drive = fs.realpathSync(fs.mkdtempSync(path.join(hiddenTmp && process.platform !== "win32" ? "/tmp" : os.tmpdir(), "vs-brain-drive-")));
    tmps.push(drive);
    const outside = tmp("vs-brain-out-");
    const { base, h } = await boot({ workspaceRoots: [ws] });
    const post = (url: string, body: unknown, method = "POST") => fetch(`${base}${url}`, { method, headers: h, body: JSON.stringify(body) });
    // The page's one handler: the allowed folders first, then the Brain's folders, then a rescan.
    expect((await post("/api/config/roots", { workspaceRoots: [ws, drive] }, "PUT")).status).toBe(200);
    expect((await post("/api/config/home", { brain: { roots: [drive] } })).status).toBe(200);
    expect(await (await post("/api/brain/rebuild", {})).json()).toMatchObject({ ok: true, projects: 0 });
    // The starter: refused outside the allowed folders, written once inside them.
    const refused = await post("/api/brain/starter", { folder: outside });
    expect(refused.status).toBe(403);
    expect(fs.readdirSync(outside)).toEqual([]);
    expect((await post("/api/brain/starter", {})).status).toBe(400);
    const made = await post("/api/brain/starter", { folder: drive });
    expect(made.status).toBe(200);
    const body = (await made.json()) as Record<string, unknown>;
    expect(body).toEqual({ ok: true, file: "STATE.md", projects: 1 });
    // No absolute path in the answer.
    expect(JSON.stringify(body)).not.toContain(drive);
    expect((await post("/api/brain/starter", { folder: drive })).status).toBe(409);
    const snap = (await (await fetch(`${base}/api/brain`, { headers: h })).json()) as BrainSnapshot;
    expect(snap.projects.map((p) => p.dir)).toEqual(["."]);
    expect(snap.projects[0]!.state.present).toBe(true);
  });

  it("POST /api/brain/starter over HTTP: 403 outside or hidden, 404 missing, 400 a file, 409 already there, and nothing is written", async () => {
    // Real paths: a missing folder is matched against the allowed folders as written.
    const ws = fs.realpathSync(tmp("vs-brain-ws-"));
    const outside = fs.realpathSync(tmp("vs-brain-out-"));
    fs.mkdirSync(path.join(ws, ".hidden"));
    fs.mkdirSync(path.join(ws, "has"));
    fs.writeFileSync(path.join(ws, "has", "STATE.md"), "mine\n");
    fs.writeFileSync(path.join(ws, "a.txt"), "x");
    fs.symlinkSync(outside, path.join(ws, "link"));
    const { base, h } = await boot({ workspaceRoots: [ws] });
    const starter = async (folder: unknown) => {
      const res = await fetch(`${base}/api/brain/starter`, { method: "POST", headers: h, body: JSON.stringify({ folder }) });
      return { status: res.status, body: JSON.stringify(await res.json()) };
    };
    const cases: [unknown, number][] = [
      [outside, 403],
      [path.join(outside, "missing"), 403],
      [path.join(ws, "link"), 403],
      [path.join(ws, ".hidden"), 403],
      [path.join(ws, "missing"), 404],
      [path.join(ws, "a.txt"), 400],
      ["relative/folder", 400],
      [path.join(ws, "has"), 409],
    ];
    for (const [folder, status] of cases) {
      const r = await starter(folder);
      expect([folder, r.status]).toEqual([folder, status]);
      // An error never echoes a full path back.
      expect(r.body).not.toContain(ws);
      expect(r.body).not.toContain(outside);
    }
    expect(fs.readFileSync(path.join(ws, "has", "STATE.md"), "utf8")).toBe("mine\n");
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(fs.existsSync(path.join(ws, ".hidden", "STATE.md"))).toBe(false);
    // No token: refused before any path is looked at.
    expect((await fetch(`${base}/api/brain/starter`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ folder: ws }) })).status).toBe(401);
  });

  it("POST /api/brain/rebuild says how many projects each Brain folder gave", async () => {
    const ws = tmp("vs-brain-ws-");
    for (const d of ["one/a", "one/b", "two/c", "three"]) fs.mkdirSync(path.join(ws, d), { recursive: true });
    for (const d of ["one/a", "one/b", "two/c"]) fs.writeFileSync(path.join(ws, d, "STATE.md"), "**x**\n");
    const roots = [path.join(ws, "one"), path.join(ws, "two"), path.join(ws, "three"), path.join(ws, "missing")];
    const { base, h } = await boot({ workspaceRoots: [ws], brain: { roots } });
    const r = (await (await fetch(`${base}/api/brain/rebuild`, { method: "POST", headers: h, body: "{}" })).json()) as { projects: number; folders: unknown };
    expect(r.projects).toBe(3);
    expect(r.folders).toEqual([
      { folder: roots[0], projects: 2 },
      { folder: roots[1], projects: 1 },
      { folder: roots[2], projects: 0 },
      { folder: roots[3], projects: 0 },
    ]);
  });

  /** The Brain routes alone on a loopback port, with the watcher on and its settings open to the test. */
  async function bootRoutes(ws: string, roots: string[], watchOptions: NonNullable<Parameters<typeof registerBrainRoutes>[1]["watchOptions"]>) {
    const app = express();
    const router = express.Router();
    const config = ConfigSchema.parse({ workspaceRoots: [ws], brain: { roots } });
    const routes = registerBrainRoutes(router, { config, inventoryFile: path.join(ws, "no-inventory.json"), watch: true, watchOptions });
    app.use("/api", router);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => server!.once("listening", () => r()));
    return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, routes };
  }

  it("a Brain folder with too many sub-folders is not watched and GET /api/brain says so", async () => {
    const ws = fs.realpathSync(tmp("vs-brain-ws-"));
    for (const d of ["big/a/x", "big/b/node_modules/pkg", "big/c", "small/p"]) fs.mkdirSync(path.join(ws, d), { recursive: true });
    fs.writeFileSync(path.join(ws, "small", "p", "STATE.md"), "**x**\n");
    const watched: string[] = [];
    const { base, routes } = await bootRoutes(ws, [path.join(ws, "big"), path.join(ws, "small")], {
      perDirectory: true,
      maxDirs: 3,
      watch: (dir) => {
        watched.push(dir);
        return { on: () => undefined, close: () => undefined };
      },
    });
    try {
      await fetch(`${base}/api/brain`);
      // The folder count ends shortly after the first scan started it.
      await expect
        .poll(async () => ((await (await fetch(`${base}/api/brain`)).json()) as BrainSnapshot).roots)
        .toEqual([
          { root: "big", ok: true, projects: 0, watch: "too-big" },
          { root: "small", ok: true, projects: 1 },
        ]);
      expect(watched.sort()).toEqual([path.join(ws, "small"), path.join(ws, "small", "p")]);
    } finally {
      routes.close();
    }
  });

  it("a note written while a scan runs is in the next automatic rescan (the running scan is waited out, not joined)", async () => {
    const ws = fs.realpathSync(tmp("vs-brain-ws-"));
    fs.mkdirSync(path.join(ws, "one"));
    fs.writeFileSync(path.join(ws, "one", "STATE.md"), "**x**\n");
    const { routes } = await bootRoutes(ws, [ws], { perDirectory: false, watch: () => ({ on: () => undefined, close: () => undefined }) });
    try {
      // A scan is running; the note lands after it started; the watcher's rescan is asked for at once.
      const first = routes.refresh();
      fs.mkdirSync(path.join(ws, "two"));
      fs.writeFileSync(path.join(ws, "two", "STATE.md"), "**y**\n");
      const second = routes.refresh();
      expect((await second).projects).toBe(2);
      await first;
      expect((await routes.snapshot()).projects.map((p) => p.dir)).toEqual(["one", "two"]);
    } finally {
      routes.close();
    }
  });

  it("with no roots configured GET /api/brain is an empty map, not an error", async () => {
    const { base, h } = await boot({ workspaceRoots: [fixturesDir] });
    const snap = (await (await fetch(`${base}/api/brain`, { headers: h })).json()) as BrainSnapshot;
    expect(snap.projects).toEqual([]);
    expect(snap.roots).toEqual([]);
  });
});
