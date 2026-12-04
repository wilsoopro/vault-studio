/**
 * server/builds/runner.test.ts — the build runner end to end against a real
 * throwaway git repo and a FAKE engine: worktree per build, the state walk,
 * commit-then-verify gate, reviewer verdicts, preflight that refuses to burn a
 * run, pending-review cap, accept (merge only into a clean base; dirty or
 * wrong-branch base refused), reject (worktree gone, branch kept), cancel,
 * the boot reaper and ready-expiry.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { makeFixtureRepo, gitSync, VERIFY_OK_TXT, type FixtureRepo } from "./testing.js";
import { BuildStore } from "./store.js";
import {
  BuildRunner,
  PreflightError,
  BuildConflictError,
  BuildCapError,
  AcceptRefusedError,
  BadRequestError,
} from "./runner.js";
import type { BuildEngine, EngineContext } from "./engines/types.js";
import type { BuildReview, EnginePreflight } from "../../shared/types.js";

let fx: FixtureRepo;
let store: BuildStore;
let buildsDir: string;

interface FakeOpts {
  preflight?: EnginePreflight;
  write?: Record<string, string>;
  review?: BuildReview | null;
  hang?: boolean;
  callVerify?: boolean;
}

function fakeEngine(opts: FakeOpts = {}): BuildEngine & { calls: string[] } {
  const calls: string[] = [];
  const engine: BuildEngine & { calls: string[] } = {
    id: "fake",
    label: "Fake",
    calls,
    async preflight() {
      calls.push("preflight");
      return opts.preflight ?? { ok: true };
    },
    async run(ctx: EngineContext) {
      calls.push(`run:${ctx.build.status}`);
      ctx.trace("engine", "planning done");
      ctx.phase("building");
      for (const [rel, content] of Object.entries(opts.write ?? { "ok.txt": "ok\n" })) ctx.files.write(rel, content);
      if (opts.callVerify) {
        const v = await ctx.runVerify();
        calls.push(`self-verify:${v.ok}`);
      }
      if (opts.hang) {
        await new Promise<void>((resolve) => ctx.signal.addEventListener("abort", () => resolve()));
      }
      return { summary: "wrote files", plan: "1. write ok.txt" };
    },
  };
  if (opts.review !== null) {
    engine.review = async (ctx, evidence) => {
      calls.push(`review:${ctx.build.status}:${evidence.verify.ok}`);
      // The reviewer's files are read-only.
      expect(() => ctx.files.write("x.txt", "x")).toThrow(/read-only/);
      return opts.review ?? { verdict: "approve", notes: "looks fine", by: "fake-reviewer" };
    };
  }
  return engine;
}

function makeRunner(engines: BuildEngine[], extra: Partial<ConstructorParameters<typeof BuildRunner>[0]> = {}) {
  return new BuildRunner({ store, engines, buildsDir, ...extra });
}

async function addProject(runner: BuildRunner, verify = VERIFY_OK_TXT) {
  return runner.saveProject({ id: "demo", name: "Demo", repoPath: fx.repo, baseBranch: "main", verify });
}

async function runToEnd(runner: BuildRunner, id: string) {
  const { done } = await runner.start(id);
  return done;
}

beforeEach(() => {
  fx = makeFixtureRepo();
  buildsDir = path.join(fx.root, "home", "builds");
  store = new BuildStore({ dir: buildsDir });
});
afterEach(() => fx.cleanup());

describe("project validation", () => {
  it("accepts a git repo and rejects bad inputs", async () => {
    const runner = makeRunner([fakeEngine()]);
    await expect(addProject(runner)).resolves.toMatchObject({ id: "demo", verifyTimeoutSec: 600 });
    const base = { id: "p2", name: "P", baseBranch: "main", verify: ["npm", "test"] };
    await expect(runner.saveProject({ ...base, repoPath: "relative/path" })).rejects.toBeInstanceOf(BadRequestError);
    await expect(runner.saveProject({ ...base, repoPath: fx.root })).rejects.toThrow(/not a git/);
    await expect(runner.saveProject({ ...base, repoPath: fx.repo, baseBranch: "nope" })).rejects.toThrow(/branch/);
    await expect(runner.saveProject({ ...base, repoPath: fx.repo, verify: ["git", "push"] })).rejects.toThrow(/denylist/);
    await expect(runner.saveProject({ ...base, repoPath: fx.repo, allowedPaths: ["../x"] })).rejects.toThrow(/allowedPaths/);
    await expect(runner.saveProject({ ...base, repoPath: fx.repo, allowedPaths: [".git"] })).rejects.toThrow(/allowedPaths/);
  });

  it("restricts repoPath to the allowed roots when configured", async () => {
    const runner = makeRunner([fakeEngine()], { allowedRoots: () => [path.join(fx.root, "elsewhere")] });
    await expect(addProject(runner)).rejects.toThrow(/workspace root/);
  });
});

describe("run lifecycle", () => {
  it("walks queued -> planning -> building -> verifying -> reviewing -> ready on its own worktree", async () => {
    const engine = fakeEngine({ callVerify: true });
    const runner = makeRunner([engine]);
    await addProject(runner);
    const b = runner.queue({ projectId: "demo", title: "add ok", engine: "fake" });
    const done = await runToEnd(runner, b.id);
    expect(done.status).toBe("ready");
    expect(done.worktreePath).toBe(path.join(buildsDir, b.id, "worktree"));
    expect(fs.existsSync(path.join(done.worktreePath!, "ok.txt"))).toBe(true);
    // The base checkout is untouched until accept.
    expect(fs.existsSync(path.join(fx.repo, "ok.txt"))).toBe(false);
    expect(done.verify).toMatchObject({ ok: true, exitCode: 0 });
    expect(done.review).toMatchObject({ verdict: "approve", by: "fake-reviewer" });
    expect(done.headSha).toBe(gitSync(fx.repo, ["rev-parse", `vs-build/${b.id}`]));
    expect(engine.calls).toEqual(["preflight", "run:planning", "self-verify:true", "review:reviewing:true"]);
    const states = store.timeline(b.id).filter((e) => e.kind === "state").map((e) => e.message);
    expect(states).toEqual([
      "queued",
      "queued -> planning",
      "planning -> building",
      "building -> verifying",
      "verifying -> reviewing",
      "reviewing -> ready",
    ]);
    expect(store.get(b.id)?.owner).toBeUndefined();
  });

  it("fails on verify failure with the captured output", async () => {
    const runner = makeRunner([fakeEngine({ write: { "other.txt": "x" } })]);
    await addProject(runner);
    const b = runner.queue({ projectId: "demo", title: "t", engine: "fake" });
    const done = await runToEnd(runner, b.id);
    expect(done.status).toBe("failed");
    expect(done.error).toMatch(/verify failed \(exit 3\)/);
    expect(done.verify?.ok).toBe(false);
  });

  it("fails when the engine produced no changes", async () => {
    const runner = makeRunner([fakeEngine({ write: {} })]);
    await addProject(runner);
    const b = runner.queue({ projectId: "demo", title: "t", engine: "fake" });
    expect((await runToEnd(runner, b.id)).error).toMatch(/no changes/);
  });

  it("fails when the reviewer rejects, and skips review (verify gate) for an engine without one", async () => {
    const r1 = makeRunner([fakeEngine({ review: { verdict: "reject", notes: "wrong file", by: "rv" } })]);
    await addProject(r1);
    const b1 = r1.queue({ projectId: "demo", title: "t", engine: "fake" });
    const d1 = await runToEnd(r1, b1.id);
    expect(d1.status).toBe("failed");
    expect(d1.error).toMatch(/reviewer: reject: wrong file/);

    const r2 = makeRunner([fakeEngine({ review: null })]);
    const b2 = r2.queue({ projectId: "demo", title: "t", engine: "fake" });
    const d2 = await runToEnd(r2, b2.id);
    expect(d2.status).toBe("ready");
    expect(d2.review?.by).toBe("verify-gate");
  });

  it("preflight failure refuses the run: build stays queued and no worktree is created", async () => {
    const engine = fakeEngine({ preflight: { ok: false, reason: "credentials expired", remedy: "refresh your credentials" } });
    const runner = makeRunner([engine]);
    await addProject(runner);
    const b = runner.queue({ projectId: "demo", title: "t", engine: "fake" });
    const err = await runner.start(b.id).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PreflightError);
    expect((err as PreflightError).remedy).toBe("refresh your credentials");
    expect(store.get(b.id)?.status).toBe("queued");
    expect(fs.existsSync(path.join(buildsDir, b.id, "worktree"))).toBe(false);
    expect(engine.calls).toEqual(["preflight"]);
  });

  it("refuses an unknown engine, a non-queued build and a second concurrent run", async () => {
    const runner = makeRunner([fakeEngine({ hang: true })]);
    await addProject(runner);
    expect(() => runner.queue({ projectId: "demo", title: "t", engine: "nope" })).toThrow(BadRequestError);
    expect(() => runner.queue({ projectId: "missing", title: "t", engine: "fake" })).toThrow(BadRequestError);
    const a = runner.queue({ projectId: "demo", title: "a", engine: "fake" });
    const b = runner.queue({ projectId: "demo", title: "b", engine: "fake" });
    const { done } = await runner.start(a.id);
    await expect(runner.start(b.id)).rejects.toBeInstanceOf(BuildConflictError);
    await expect(runner.start(a.id)).rejects.toBeInstanceOf(BuildConflictError);
    runner.cancel(a.id);
    expect((await done).status).toBe("cancelled");
  });

  it("cancel moves a queued build straight to cancelled", async () => {
    const runner = makeRunner([fakeEngine()]);
    await addProject(runner);
    const b = runner.queue({ projectId: "demo", title: "t", engine: "fake" });
    expect(runner.cancel(b.id).status).toBe("cancelled");
  });
});

describe("pending-review cap", () => {
  it("refuses to queue past the cap with BuildCapError", async () => {
    const runner = makeRunner([fakeEngine()], { maxPendingReview: 2 });
    await addProject(runner);
    runner.queue({ projectId: "demo", title: "1", engine: "fake" });
    runner.queue({ projectId: "demo", title: "2", engine: "fake" });
    expect(() => runner.queue({ projectId: "demo", title: "3", engine: "fake" })).toThrow(BuildCapError);
  });
});

describe("accept / reject", () => {
  async function readyBuild(runner: BuildRunner) {
    await addProject(runner);
    const b = runner.queue({ projectId: "demo", title: "add ok", engine: "fake" });
    const done = await runToEnd(runner, b.id);
    expect(done.status).toBe("ready");
    return done;
  }

  it("accept merges into a clean base, removes the worktree, keeps the branch", async () => {
    const runner = makeRunner([fakeEngine()]);
    const b = await readyBuild(runner);
    const accepted = await runner.accept(b.id);
    expect(accepted).toMatchObject({ status: "accepted", merged: true });
    expect(accepted.worktreePath).toBeUndefined();
    expect(fs.existsSync(path.join(fx.repo, "ok.txt"))).toBe(true);
    expect(fs.existsSync(path.join(buildsDir, b.id, "worktree"))).toBe(false);
    expect(gitSync(fx.repo, ["branch", "--list", `vs-build/${b.id}`])).toContain(b.id);
  });

  it("accept on a DIRTY base is refused: nothing merged, build stays ready", async () => {
    const runner = makeRunner([fakeEngine()]);
    const b = await readyBuild(runner);
    fs.writeFileSync(path.join(fx.repo, "README.md"), "local edit\n");
    const head = gitSync(fx.repo, ["rev-parse", "HEAD"]);
    await expect(runner.accept(b.id)).rejects.toBeInstanceOf(AcceptRefusedError);
    expect(store.get(b.id)?.status).toBe("ready");
    expect(gitSync(fx.repo, ["rev-parse", "HEAD"])).toBe(head);
    expect(fs.readFileSync(path.join(fx.repo, "README.md"), "utf8")).toBe("local edit\n");
    expect(fs.existsSync(path.join(fx.repo, "ok.txt"))).toBe(false);
    expect(store.timeline(b.id).some((e) => e.kind === "git" && /uncommitted/.test(e.message))).toBe(true);
  });

  it("accept is refused when the base checkout is on another branch", async () => {
    const runner = makeRunner([fakeEngine()]);
    const b = await readyBuild(runner);
    gitSync(fx.repo, ["checkout", "-q", "-b", "feature"]);
    await expect(runner.accept(b.id)).rejects.toThrow(/on branch feature/);
    expect(store.get(b.id)?.status).toBe("ready");
  });

  it("reject removes the worktree and keeps the branch log", async () => {
    const runner = makeRunner([fakeEngine()]);
    const b = await readyBuild(runner);
    const rejected = await runner.reject(b.id);
    expect(rejected.status).toBe("rejected");
    expect(fs.existsSync(path.join(buildsDir, b.id, "worktree"))).toBe(false);
    expect(gitSync(fx.repo, ["log", "--oneline", `vs-build/${b.id}`])).toContain("add ok");
    await expect(runner.accept(b.id)).rejects.toBeInstanceOf(BuildConflictError);
  });
});

describe("boot reaper and expiry", () => {
  it("reaps running builds owned by a dead or replaced instance, leaves a live other-process run", async () => {
    // PID 1 is not a live foreign process on Windows, so use a real child. The
    // IPC channel keeps it alive; it announces readiness over that channel.
    const other: ChildProcess = spawn(process.execPath, ["-e", "process.on('message',()=>{});process.send('ready')"], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
    try {
      await new Promise<void>((resolve, reject) => {
        const settle = (err?: Error) => {
          other.off("error", onError);
          other.off("exit", onExit);
          other.off("message", onMessage);
          if (err) reject(err);
          else resolve();
        };
        const onError = (err: Error) => settle(err);
        const onExit = (code: number | null, signal: NodeJS.Signals | null) => settle(new Error(`fixture child exited early (code ${code}, signal ${signal})`));
        const onMessage = (m: unknown) => settle(m === "ready" ? undefined : new Error(`unexpected child message: ${String(m)}`));
        other.on("error", onError);
        other.on("exit", onExit);
        other.on("message", onMessage);
      });
      expect(other.pid).toBeGreaterThan(0);

      const runner = makeRunner([fakeEngine()]);
      const mk = (owner?: { pid: number; instance: string }) => {
        const b = store.create({ projectId: "demo", title: "t", engine: "fake", baseBranch: "main" });
        store.transition(b.id, "planning");
        store.transition(b.id, "building");
        if (owner) store.update(b.id, { owner });
        return b.id;
      };
      const dead = mk({ pid: 2 ** 22 + 12345, instance: "gone" });
      const replaced = mk({ pid: process.pid, instance: "previous-instance" });
      const ownerless = mk();
      const otherLive = mk({ pid: other.pid!, instance: "other" });
      const queued = store.create({ projectId: "demo", title: "q", engine: "fake", baseBranch: "main" }).id;

      const reaped = runner.reapOrphans();
      expect(reaped.sort()).toEqual([dead, replaced, ownerless].sort());
      for (const id of reaped) {
        expect(store.get(id)).toMatchObject({ status: "failed" });
        expect(store.get(id)?.error).toMatch(/process lost/);
      }
      expect(store.get(otherLive)?.status).toBe("building");
      expect(store.get(queued)?.status).toBe("queued");
    } finally {
      if (other.pid !== undefined && other.exitCode === null && other.signalCode === null) {
        const exited = new Promise<void>((r) => other.once("exit", () => r()));
        other.kill();
        await exited;
      }
    }
  });

  it("expires ready builds older than the window (fail-closed reject) and frees the cap", async () => {
    let now = Date.parse("2026-10-01T00:00:00Z");
    const runner = makeRunner([fakeEngine()], { now: () => new Date(now), maxPendingReview: 1 });
    await addProject(runner);
    const b = runner.queue({ projectId: "demo", title: "t", engine: "fake" });
    await runToEnd(runner, b.id);
    expect(() => runner.queue({ projectId: "demo", title: "t2", engine: "fake" })).toThrow(BuildCapError);

    now += 13 * 86_400_000;
    expect(await runner.expireStaleReady(14)).toEqual([]);
    now += 2 * 86_400_000;
    expect(await runner.expireStaleReady(14)).toEqual([b.id]);
    const exp = store.get(b.id)!;
    expect(exp.status).toBe("rejected");
    expect(exp.expiredAt).toBeDefined();
    expect(exp.error).toMatch(/expired/);
    expect(fs.existsSync(path.join(buildsDir, b.id, "worktree"))).toBe(false);
    expect(() => runner.queue({ projectId: "demo", title: "t2", engine: "fake" })).not.toThrow();
  });
});

describe("post-engine git checks (any engine)", () => {
  /** An engine that writes ok.txt and then runs `act` with the worktree path. */
  function actingEngine(act: (wt: string) => void): BuildEngine {
    return {
      id: "fake",
      label: "Fake",
      async preflight() {
        return { ok: true };
      },
      async run(ctx: EngineContext) {
        ctx.files.write("ok.txt", "ok\n");
        act(ctx.worktree);
        return { summary: "acted" };
      },
    };
  }

  it("fails the build when the base checkout's HEAD moved during the run", async () => {
    const runner = makeRunner([actingEngine(() => gitSync(fx.repo, ["commit", "--allow-empty", "-q", "-m", "sneaky"]))]);
    await addProject(runner);
    const b = await runToEnd(runner, runner.queue({ projectId: "demo", title: "t", engine: "fake" }).id);
    expect(b.status).toBe("failed");
    expect(b.error).toMatch(/base checkout/);
  });

  it("fails the build when HEAD left the build branch (detached)", async () => {
    const runner = makeRunner([actingEngine((wt) => gitSync(wt, ["checkout", "-q", "--detach"]))]);
    await addProject(runner);
    const b = await runToEnd(runner, runner.queue({ projectId: "demo", title: "t", engine: "fake" }).id);
    expect(b.status).toBe("failed");
    expect(b.error).toMatch(/HEAD/);
  });

  it("fails the build when a remote URL was changed", async () => {
    gitSync(fx.repo, ["remote", "add", "origin", "https://example.invalid/a.git"]);
    const runner = makeRunner([actingEngine((wt) => gitSync(wt, ["remote", "set-url", "origin", "https://example.invalid/b.git"]))]);
    await addProject(runner);
    const b = await runToEnd(runner, runner.queue({ projectId: "demo", title: "t", engine: "fake" }).id);
    expect(b.status).toBe("failed");
    expect(b.error).toMatch(/remote/);
  });

  it("an engine that leaves git alone passes the checks unchanged", async () => {
    gitSync(fx.repo, ["remote", "add", "origin", "https://example.invalid/a.git"]);
    const runner = makeRunner([actingEngine(() => undefined)]);
    await addProject(runner);
    const b = await runToEnd(runner, runner.queue({ projectId: "demo", title: "t", engine: "fake" }).id);
    expect(b.status, b.error).toBe("ready");
  });
});
