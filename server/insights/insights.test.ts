/**
 * server/insights/insights.test.ts — wave 3 (#11): Insights over the user's
 * own assistant histories (Kiro CLI, Claude Code, Codex, Gemini).
 *
 * The PARITY.md acceptance: with HOME = e2e/fixtures/home (20 sessions, one
 * ask repeated 5 times) GET /api/insights?days=3650 has repeated[0].count 5,
 * and "Save as skill" STAGES an evolve proposal (+1) while the live skills
 * list is unchanged. Also: the readers are bounded (file cap, byte cap per
 * file, a time budget), read-only, skip unreadable files and symlinks, and
 * never write prompt text to the log.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createApp } from "../index.js";
import { studioPaths } from "../config.js";
import { ConfigSchema, type EvolveProposal, type InsightsReport, type SkillListing } from "../../shared/types.js";
import { scanHistories } from "./scan.js";
import { analyzePrompts, isMachinePrompt, normaliseStem } from "./analyze.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const fixtureHome = path.join(repoRoot, "e2e", "fixtures", "home");

describe("analyzePrompts", () => {
  it("normalises volatile tokens, drops machine prompts, counts repeats, themes and skill candidates", () => {
    expect(normaliseStem("Fix bug 42 in /src/a.ts at https://x.example/y on 2026-10-01")).toBe("fix bug <n> in <path> at <url> on <date>");
    expect(isMachinePrompt("Warmup")).toBe(true);
    expect(isMachinePrompt("ping")).toBe(true);
    expect(isMachinePrompt("Write tests")).toBe(false);
    const rows = [
      ...Array.from({ length: 4 }, (_, i) => ({ source: i % 2 ? "kiro" : "claude", text: `Deploy the docs site to staging ${i}`, ts: 1 })),
      { source: "kiro", text: "Warmup", ts: 1 },
      { source: "codex", text: "Something else entirely", ts: 1 },
    ];
    const a = analyzePrompts(rows);
    expect(a.total).toBe(5);
    expect(a.repeated[0]).toMatchObject({ stem: "deploy the docs site to staging <n>", count: 4, sources: ["claude", "kiro"] });
    expect(a.themes.map((t) => t.term)).toContain("docs");
    expect(a.skillCandidates[0]!.name).toMatch(/^[a-z0-9-]+$/);
    expect(a.skillCandidates[0]!.skillMarkdown).toMatch(/^---\nname: /);
    expect(a.skillCandidates[0]!.occurrences).toBe(4);
  });
});

describe("scanHistories (bounded, read-only)", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vs-insights-scan-"));
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("reads the fixture home's four stores: 20 sessions", async () => {
    const r = await scanHistories(fixtureHome, { days: 3650 });
    expect(r.rows).toHaveLength(20);
    const by = (s: string) => r.rows.filter((x) => x.source === s).length;
    expect([by("kiro"), by("claude"), by("codex"), by("gemini")]).toEqual([7, 5, 4, 4]);
    expect(r.truncated).toBe(false);
  });

  it("caps the file count, reads only the head of a huge file, skips symlinks and unreadable files, and writes nothing", async () => {
    const cli = path.join(tmp, ".kiro", "sessions", "cli");
    fs.mkdirSync(cli, { recursive: true });
    for (let i = 0; i < 12; i++) {
      fs.writeFileSync(path.join(cli, `s${i}.jsonl`), JSON.stringify({ kind: "Prompt", data: { content: [{ kind: "text", data: `ask number ${i}` }] } }) + "\n");
    }
    // A 4 MB transcript: only its head is read.
    const big = path.join(cli, "big.jsonl");
    fs.writeFileSync(big, JSON.stringify({ kind: "Prompt", data: { content: [{ kind: "text", data: "a big one" }] } }) + "\n" + "x".repeat(4 * 1024 * 1024) + "\n");
    // A symlink to a file outside the store is never followed.
    const outside = path.join(tmp, "outside.jsonl");
    fs.writeFileSync(outside, JSON.stringify({ kind: "Prompt", data: { content: [{ kind: "text", data: "from outside" }] } }) + "\n");
    fs.symlinkSync(outside, path.join(cli, "link.jsonl"));
    // An unreadable file is skipped (root can read anything, so only assert when not root).
    const locked = path.join(cli, "locked.jsonl");
    fs.writeFileSync(locked, JSON.stringify({ kind: "Prompt", data: { content: [{ kind: "text", data: "locked" }] } }) + "\n");
    fs.chmodSync(locked, 0o000);
    const before = fs.readdirSync(cli).map((n) => [n, fs.lstatSync(path.join(cli, n)).mtimeMs]);
    try {
      const capped = await scanHistories(tmp, { days: 3650, maxFilesPerSource: 5 });
      expect(capped.rows.length).toBeLessThanOrEqual(5);
      expect(capped.truncated).toBe(true);
      const all = await scanHistories(tmp, { days: 3650 });
      const texts = all.rows.map((r) => r.text);
      expect(texts).toContain("a big one");
      expect(texts).not.toContain("from outside");
      // chmod 000 hides nothing from root, nor on win32 (no POSIX mode bits).
      if (process.getuid?.() !== 0 && process.platform !== "win32") {
        expect(texts).not.toContain("locked");
        expect(all.skipped).toBeGreaterThan(0);
      }
      expect(all.bytesRead).toBeLessThan(1024 * 1024);
      // A time budget of 0 ms stops the scan at once and says so.
      const timed = await scanHistories(tmp, { days: 3650, timeBudgetMs: 0 });
      expect(timed.timedOut).toBe(true);
      // Read-only: nothing was added, removed or touched.
      expect(fs.readdirSync(cli).map((n) => [n, fs.lstatSync(path.join(cli, n)).mtimeMs])).toEqual(before);
    } finally {
      fs.chmodSync(locked, 0o600);
    }
  });

  it("the window skips old files, and a missing store is simply absent", async () => {
    const cli = path.join(tmp, ".kiro", "sessions", "cli");
    fs.mkdirSync(cli, { recursive: true });
    const f = path.join(cli, "old.jsonl");
    fs.writeFileSync(f, JSON.stringify({ kind: "Prompt", data: { content: [{ kind: "text", data: "old ask" }] } }) + "\n");
    const old = new Date(Date.now() - 90 * 86_400_000);
    fs.utimesSync(f, old, old);
    expect((await scanHistories(tmp, { days: 30 })).rows).toEqual([]);
    expect((await scanHistories(tmp, { days: 365 })).rows).toHaveLength(1);
    const r = await scanHistories(path.join(tmp, "nope"), { days: 30 });
    expect(r.rows).toEqual([]);
    expect(r.sources.every((s) => !s.present)).toBe(true);
  });
});

describe("GET /api/insights + POST /api/insights/save-skill (acceptance)", () => {
  let server: Server;
  let base: string;
  let token: string;
  let home: string;
  let root: string;
  const logs: string[] = [];

  beforeEach(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-insights-api-")));
    home = path.join(root, "home");
    fs.mkdirSync(home);
    logs.length = 0;
    const config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", workspaceRoots: [root] });
    const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, historyHome: fixtureHome, log: (m) => logs.push(m) });
    token = ctx.token;
    server = ctx.app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => server.once("listening", () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(root, { recursive: true, force: true });
  });

  async function api<T>(method: string, p: string, body?: unknown): Promise<{ status: number; body: T }> {
    const res = await fetch(`${base}/api${p}`, {
      method,
      headers: { "x-vault-token": token, "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
  }

  it("repeated[0].count is 5; Save as skill stages one proposal and leaves the live skills unchanged", async () => {
    expect((await fetch(`${base}/api/insights`)).status).toBe(401);
    const r = await api<InsightsReport>("GET", "/insights?days=3650");
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(20);
    expect(r.body.repeated[0]).toMatchObject({ stem: "run the release checklist for the docs site", count: 5 });
    expect(r.body.repeated[0]!.sources).toEqual(["claude", "codex", "gemini", "kiro"]);
    expect(r.body.repeated[1]).toMatchObject({ count: 3 });
    expect(r.body.bySource).toEqual({ kiro: 7, claude: 5, codex: 4, gemini: 4 });
    const cand = r.body.skillCandidates[0]!;
    expect(cand.occurrences).toBe(5);

    const proposalsBefore = (await api<{ proposals: EvolveProposal[] }>("GET", "/evolve/proposals")).body.proposals.length;
    const skillsBefore = (await api<{ skills: SkillListing[] }>("GET", "/skills")).body.skills;
    const save = await api<{ proposal: EvolveProposal }>("POST", "/insights/save-skill", { name: cand.name, days: 3650 });
    expect(save.status).toBe(201);
    expect(save.body.proposal).toMatchObject({ kind: "skill", skillName: cand.name });
    expect((await api<{ proposals: EvolveProposal[] }>("GET", "/evolve/proposals")).body.proposals.length).toBe(proposalsBefore + 1);
    expect((await api<{ skills: SkillListing[] }>("GET", "/skills")).body.skills).toEqual(skillsBefore);
    expect(fs.existsSync(studioPaths(home).skillsDir) ? fs.readdirSync(studioPaths(home).skillsDir) : []).toEqual([]);
    // Saving the same candidate again does not stage a duplicate.
    expect((await api("POST", "/insights/save-skill", { name: cand.name, days: 3650 })).status).toBe(200);
    expect((await api<{ proposals: EvolveProposal[] }>("GET", "/evolve/proposals")).body.proposals.length).toBe(proposalsBefore + 1);
    expect((await api("POST", "/insights/save-skill", { name: "no-such-candidate", days: 3650 })).status).toBe(404);
    expect((await api("POST", "/insights/save-skill", { name: "../x" })).status).toBe(400);
    // Prompt text never reaches the log.
    const logged = logs.join("\n");
    expect(logged).not.toMatch(/release checklist|date parser|docs site/i);
  });

  it("validates days and honours insights.sources", async () => {
    expect((await api("GET", "/insights?days=0")).status).toBe(400);
    expect((await api("GET", "/insights?days=abc")).status).toBe(400);
    expect((await api("POST", "/config/home", { insights: { sources: ["kiro"] } })).status).toBe(200);
    const r = await api<InsightsReport>("GET", "/insights?days=3650");
    expect(r.body.bySource).toEqual({ kiro: 7 });
  });
});
