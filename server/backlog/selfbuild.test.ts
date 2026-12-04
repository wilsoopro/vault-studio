/**
 * server/backlog/selfbuild.test.ts — one self-build pass against the REAL
 * BuildRunner, a throwaway git repo and a fake engine. Proves: it takes the
 * top queued item, starts a build with the PROJECT's chosen engine and marks
 * the item started; it never accepts (the build stops at ready); the kill
 * switch skips the pass and the runner itself refuses new builds; a full
 * pending-review cap skips without touching the item or queueing a build; a
 * failing preflight returns the item to the queue with the reason and frees
 * the slot; an empty backlog or a project with no engine is reported, not thrown.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { makeFixtureRepo, VERIFY_OK_TXT, type FixtureRepo } from "../builds/testing.js";
import { BuildStore } from "../builds/store.js";
import { BuildRunner, KillSwitchError } from "../builds/runner.js";
import type { BuildEngine } from "../builds/engines/types.js";
import type { EnginePreflight } from "../../shared/types.js";
import { BacklogStore } from "./store.js";
import { runSelfBuildPass } from "./selfbuild.js";

let fx: FixtureRepo;
let buildsDir: string;
let backlog: BacklogStore;
let killed: boolean;

function fakeEngine(id: string, preflight: EnginePreflight = { ok: true }): BuildEngine & { runs: number } {
  const e = {
    id,
    label: id,
    runs: 0,
    async preflight() {
      return preflight;
    },
    async run(ctx: Parameters<BuildEngine["run"]>[0]) {
      e.runs++;
      ctx.files.write("ok.txt", `${ctx.build.title}\n`);
      return { summary: `built ${ctx.build.title}` };
    },
  };
  return e;
}

async function setup(engines: BuildEngine[], opts: { engine?: string; cap?: number } = {}) {
  const runner = new BuildRunner({
    store: new BuildStore({ dir: buildsDir }),
    engines,
    buildsDir,
    killSwitch: () => killed,
    ...(opts.cap !== undefined ? { maxPendingReview: opts.cap } : {}),
  });
  await runner.saveProject({
    id: "demo",
    name: "Demo",
    repoPath: fx.repo,
    baseBranch: "main",
    verify: VERIFY_OK_TXT,
    // engine "" = save the project WITHOUT a chosen engine.
    ...(opts.engine === undefined ? { engine: "chosen" } : opts.engine ? { engine: opts.engine } : {}),
  });
  return runner;
}

const deps = (runner: BuildRunner) => ({ backlog, runner, killSwitch: () => killed });

beforeEach(() => {
  fx = makeFixtureRepo("vs-selfbuild-");
  buildsDir = path.join(fx.root, "home", "builds");
  backlog = new BacklogStore({ file: path.join(fx.root, "home", "backlog.json") });
  killed = false;
});
afterEach(() => fx.cleanup());

describe("runSelfBuildPass", () => {
  it("starts a build for the top queued item with the project's chosen engine and never accepts it", async () => {
    const other = fakeEngine("other");
    const chosen = fakeEngine("chosen");
    const runner = await setup([other, chosen]);
    backlog.create({ projectId: "demo", title: "Low", priority: 10 });
    const top = backlog.create({ projectId: "demo", title: "Top", priority: 90, description: "do the top thing" });

    const out = await runSelfBuildPass(deps(runner), "demo");
    expect(out.status).toBe("started");
    if (out.status !== "started") return;
    const b = await out.done;
    expect(b.status).toBe("ready"); // stops at ready: a human accepts
    expect(b.engine).toBe("chosen");
    expect(b.title).toBe("Top");
    expect(b.description).toBe("do the top thing");
    expect(chosen.runs).toBe(1);
    expect(other.runs).toBe(0);
    expect(backlog.get(top.id)).toMatchObject({ status: "started", buildId: b.id });
    // Nothing was merged into the base checkout.
    expect(fs.existsSync(path.join(fx.repo, "ok.txt"))).toBe(false);
    expect(runner.store.get(b.id)!.status).toBe("ready");
  });

  it("kill switch: the pass is skipped, the item untouched, and the runner refuses new builds", async () => {
    const runner = await setup([fakeEngine("chosen")]);
    const item = backlog.create({ projectId: "demo", title: "Top" });
    killed = true;
    const out = await runSelfBuildPass(deps(runner), "demo");
    expect(out).toMatchObject({ status: "skipped", reason: expect.stringMatching(/kill switch/i) });
    expect(backlog.get(item.id)!.status).toBe("queued");
    expect(runner.store.list()).toEqual([]);
    expect(() => runner.queue({ projectId: "demo", title: "manual", engine: "chosen" })).toThrow(KillSwitchError);
  });

  it("kill switch engaged after queueing also refuses start()", async () => {
    const runner = await setup([fakeEngine("chosen")]);
    const b = runner.queue({ projectId: "demo", title: "manual", engine: "chosen" });
    killed = true;
    await expect(runner.start(b.id)).rejects.toBeInstanceOf(KillSwitchError);
    expect(runner.store.get(b.id)!.status).toBe("queued");
  });

  it("respects the pending-review cap: skipped, item stays queued, no build queued", async () => {
    const runner = await setup([fakeEngine("chosen")], { cap: 1 });
    const first = backlog.create({ projectId: "demo", title: "One", priority: 90 });
    const second = backlog.create({ projectId: "demo", title: "Two", priority: 10 });
    const out1 = await runSelfBuildPass(deps(runner), "demo");
    expect(out1.status).toBe("started");
    if (out1.status === "started") await out1.done;
    const out2 = await runSelfBuildPass(deps(runner), "demo");
    expect(out2).toMatchObject({ status: "skipped", reason: expect.stringMatching(/cap/i) });
    expect(backlog.get(first.id)!.status).toBe("started");
    expect(backlog.get(second.id)!.status).toBe("queued");
    expect(runner.store.list()).toHaveLength(1);
  });

  it("a failing preflight returns the item to the queue with the reason and frees the slot", async () => {
    const runner = await setup([fakeEngine("chosen", { ok: false, reason: "not logged in", remedy: "run its login" })]);
    const item = backlog.create({ projectId: "demo", title: "Top" });
    const out = await runSelfBuildPass(deps(runner), "demo");
    expect(out).toMatchObject({ status: "error", error: expect.stringMatching(/not logged in/) });
    const after = backlog.get(item.id)!;
    expect(after.status).toBe("queued");
    expect(after.lastError).toMatch(/not logged in/);
    expect(after.buildId).toBeUndefined();
    // The queued build was cancelled so it does not hold a review slot.
    expect(runner.store.list().map((b) => b.status)).toEqual(["cancelled"]);
    expect(runner.store.pendingReviewCount()).toBe(0);
  });

  it("reports an empty backlog, an unknown project and a project with no engine", async () => {
    const runner = await setup([fakeEngine("chosen")]);
    expect(await runSelfBuildPass(deps(runner), "demo")).toMatchObject({ status: "skipped", reason: expect.stringMatching(/no queued/i) });
    expect(await runSelfBuildPass(deps(runner), "ghost")).toMatchObject({ status: "error", error: expect.stringMatching(/unknown project/i) });

    const runner2 = await setup([fakeEngine("chosen")], { engine: "" });
    backlog.create({ projectId: "demo", title: "x" });
    expect(await runSelfBuildPass(deps(runner2), "demo")).toMatchObject({ status: "error", error: expect.stringMatching(/no engine/i) });
  });
});
