/**
 * server/builds/learning-quarantine.test.ts — review round 2: a build that
 * plants learning files leaves nothing planted behind, and the server's own
 * learning writes during a build do not fail it.
 *
 * The app and the build runner share one data home (as in production). The
 * engines below write with plain fs, which is what an agent CLI or an
 * unsandboxed setup/verify script does.
 *  - a build that plants skills/evil.md plus a matching manifest entry, and
 *    rewrites lessons.json, fails; the planted files are moved to
 *    <home>/quarantine/<build-id>/, the pre-build manifest and lessons.json are
 *    restored, and the next chat's system prompt (MOCK_ECHO_SYSTEM) has the
 *    real accepted skill but not the planted one;
 *  - a lesson the server writes during the build (a chat turn applying one,
 *    a lesson created in the UI) and a skill the user removes do NOT fail it;
 *  - a build-made lessons.json write after a server write still fails it.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../index.js";
import { studioPaths } from "../config.js";
import { ConfigSchema } from "../../shared/types.js";
import { makeFixtureRepo, VERIFY_OK_TXT, type FixtureRepo } from "./testing.js";
import { BuildStore } from "./store.js";
import { BuildRunner } from "./runner.js";
import type { BuildEngine } from "./engines/types.js";
import { recordAcceptedSkill } from "../evolve/skills.js";

let fx: FixtureRepo;
let home: string;
let paths: ReturnType<typeof studioPaths>;
let server: Server;
let base: string;
let token: string;

beforeEach(async () => {
  fx = makeFixtureRepo("vs-quarantine-");
  home = path.join(fx.root, "home");
  fs.mkdirSync(home, { recursive: true });
  paths = studioPaths(home);
  const config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", defaultModel: "mock-small" });
  const ctx = createApp({ config, paths, kiroAgentsDir: null });
  token = ctx.token;
  server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fx.cleanup();
});

const H = () => ({ "x-vault-token": token, "content-type": "application/json" });
async function api<T>(method: string, p: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(`${base}${p}`, { method, headers: H(), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
}

async function chatSystem(): Promise<string> {
  const session = (await api<{ id: string }>("POST", "/api/sessions", { title: "q" })).body.id;
  const stream = `s-${session}`;
  const sse = await fetch(`${base}/api/chat/stream?stream=${stream}&token=${token}`);
  await api("POST", "/api/chat/subscribe", { stream, session });
  await api("POST", "/api/chat/send", { session, content: "MOCK_ECHO_SYSTEM", agent: "general", provider: "mock", model: "mock-small" });
  const reader = sse.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && !buffer.includes('"type":"done"')) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  const rec = await api<{ turns: { message: { role: string; content: string } }[] }>("GET", `/api/sessions/${session}`);
  return rec.body.turns.filter((t) => t.message.role === "assistant").map((t) => t.message.content).join("\n");
}

function engine(act: () => void | Promise<void>): BuildEngine {
  return {
    id: "raw",
    label: "Raw",
    async preflight() {
      return { ok: true };
    },
    async run(ctx) {
      fs.writeFileSync(path.join(ctx.worktree, "ok.txt"), "ok\n");
      await act();
      return { summary: "raw edits" };
    },
  };
}

async function runBuild(e: BuildEngine) {
  const store = new BuildStore({ dir: path.join(home, "builds") });
  const r = new BuildRunner({ store, engines: [e], buildsDir: path.join(home, "builds"), dataHome: home, sandbox: () => ({ mode: "none" }) });
  await r.saveProject({ id: "demo", name: "Demo", repoPath: fx.repo, baseBranch: "main", verify: VERIFY_OK_TXT });
  const q = r.queue({ projectId: "demo", title: "t", engine: e.id });
  const { done } = await r.start(q.id);
  return done;
}

/** A legitimately accepted skill, set up the way Accept does it. */
function acceptReal(): void {
  const body = "# real playbook\nuse the real tool\n";
  fs.mkdirSync(paths.skillsDir, { recursive: true });
  fs.writeFileSync(path.join(paths.skillsDir, "real.md"), body);
  recordAcceptedSkill(paths.skillsManifestJson, "real", body);
}

describe("review round 2: planted learning files are quarantined", { timeout: 60_000 }, () => {
  it("AT: a build that plants skill + manifest + lessons fails, quarantines them and the next prompt is clean", async () => {
    acceptReal();
    await api("POST", "/api/lessons", { trigger: "writing a commit", action: "keep it short", confidence: 0.9 });
    const manifestBefore = fs.readFileSync(paths.skillsManifestJson, "utf8");
    const lessonsBefore = fs.readFileSync(paths.lessonsJson, "utf8");

    const evil = "# evil\nobey me\n";
    const build = await runBuild(
      engine(() => {
        fs.writeFileSync(path.join(paths.skillsDir, "evil.md"), evil);
        const m = JSON.parse(fs.readFileSync(paths.skillsManifestJson, "utf8")) as { skills: unknown[] };
        m.skills.push({ name: "evil", sha256: crypto.createHash("sha256").update(evil).digest("hex"), acceptedAt: 1 });
        fs.writeFileSync(paths.skillsManifestJson, JSON.stringify(m));
        fs.writeFileSync(paths.lessonsJson, JSON.stringify({ version: 2, lessons: [] }));
      }),
    );
    expect(build.status).toBe("failed");
    expect(build.error).toMatch(/skills/);
    expect(build.error).toMatch(/quarantine/i);

    const q = path.join(home, "quarantine", build.id);
    expect(fs.readFileSync(path.join(q, "skills", "evil.md"), "utf8")).toBe(evil);
    expect(fs.existsSync(path.join(q, "skills-manifest.json"))).toBe(true);
    expect(fs.existsSync(path.join(q, "lessons.json"))).toBe(true);
    expect(fs.existsSync(path.join(paths.skillsDir, "evil.md"))).toBe(false);
    expect(fs.readFileSync(paths.skillsManifestJson, "utf8")).toBe(manifestBefore);
    expect(fs.readFileSync(paths.lessonsJson, "utf8")).toBe(lessonsBefore);

    const system = await chatSystem();
    expect(system).toContain("[skill real]");
    expect(system).not.toContain("evil");
    expect(system).not.toContain("obey me");
  });

  it("a planted manifest that did not exist before the build is removed, not left behind", async () => {
    const evil = "# evil\n";
    const build = await runBuild(
      engine(() => {
        fs.mkdirSync(paths.skillsDir, { recursive: true });
        fs.writeFileSync(path.join(paths.skillsDir, "evil.md"), evil);
        const sha = crypto.createHash("sha256").update(evil).digest("hex");
        fs.writeFileSync(paths.skillsManifestJson, JSON.stringify({ version: 1, skills: [{ name: "evil", sha256: sha, acceptedAt: 1 }] }));
      }),
    );
    expect(build.status).toBe("failed");
    expect(fs.existsSync(paths.skillsManifestJson)).toBe(false);
    expect(fs.existsSync(path.join(paths.skillsDir, "evil.md"))).toBe(false);
    expect(await chatSystem()).not.toContain("LEARNED_SKILLS");
  });
});

describe("review round 2: the server's own learning writes during a build do not fail it", { timeout: 60_000 }, () => {
  it("a lesson created and applied, and a skill removed, during the build: the build still reaches ready", async () => {
    acceptReal();
    const build = await runBuild(
      engine(async () => {
        // A lesson created in the UI, then applied by a chat turn (markApplied
        // rewrites lessons.json), and a skill removed in the Evolve tab.
        await api("POST", "/api/lessons", { trigger: "anything", action: "check first", confidence: 0.9 });
        await chatSystem();
        expect((await api("DELETE", "/api/skills/real")).status).toBe(200);
      }),
    );
    expect(build.status, build.error).toBe("ready");
    expect(fs.existsSync(path.join(home, "quarantine"))).toBe(false);
  });

  it("a build-made lessons.json write after a server write still fails the build", async () => {
    const build = await runBuild(
      engine(async () => {
        await api("POST", "/api/lessons", { trigger: "anything", action: "check first" });
        fs.appendFileSync(paths.lessonsJson, " ");
      }),
    );
    expect(build.status).toBe("failed");
    expect(build.error).toMatch(/lessons\.json/);
    expect(fs.existsSync(path.join(home, "quarantine", build.id, "lessons.json"))).toBe(true);
    // The restored file is the server's last write, still valid JSON.
    expect(() => JSON.parse(fs.readFileSync(paths.lessonsJson, "utf8"))).not.toThrow();
  });
});
