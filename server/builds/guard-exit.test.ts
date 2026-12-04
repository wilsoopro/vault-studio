import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { makeFixtureRepo, VERIFY_OK_TXT, type FixtureRepo } from "./testing.js";
import { BuildStore } from "./store.js";
import { BuildRunner } from "./runner.js";
import type { BuildEngine, EngineContext } from "./engines/types.js";
import type { BuildProjectInput } from "../../shared/types.js";

let fx: FixtureRepo;
let home: string;
let plugin: string;
let store: BuildStore;
const trusted = "export default { title: 'trusted' };\n";
beforeEach(() => {
  fx = makeFixtureRepo("vs-guard-exit-");
  home = path.join(fx.root, "home");
  plugin = path.join(home, "plugins", "hello", "plugin.mjs");
  fs.mkdirSync(path.dirname(plugin), { recursive: true });
  fs.writeFileSync(plugin, trusted);
  store = new BuildStore({ dir: path.join(home, "builds") });
});
afterEach(() => fx.cleanup());

function engine(act: (ctx: EngineContext) => void | Promise<void> = () => {}): BuildEngine {
  return {
    id: "raw", label: "Raw fixture",
    async preflight() { return { ok: true }; },
    async run(ctx) {
      ctx.files.write("ok.txt", "ok\n");
      await act(ctx);
      return { summary: "fixture change" };
    },
  };
}
async function start(e: BuildEngine, project: Partial<BuildProjectInput> = {}) {
  const runner = new BuildRunner({ store, engines: [e], buildsDir: path.join(home, "builds"), dataHome: home, sandbox: () => ({ mode: "none" }) });
  await runner.saveProject({ id: "demo", name: "Demo", repoPath: fx.repo, baseBranch: "main", verify: VERIFY_OK_TXT, ...project });
  const queued = runner.queue({ projectId: "demo", title: "guard exit", engine: e.id });
  const { done } = await runner.start(queued.id);
  return { runner, id: queued.id, done };
}
function assertRestored() {
  expect(fs.readFileSync(plugin, "utf8")).toBe(trusted);
  expect(fs.readdirSync(path.join(home, ".guard-snapshot"))).toEqual([]);
}

describe("tamper guard on every build exit", () => {
  it("restores a plugin deleted immediately before an engine throws", async () => {
    const { done } = await start(engine(() => {
      fs.rmSync(path.dirname(plugin), { recursive: true });
      throw new Error("fixture engine failure");
    }));
    const build = await done;
    expect(build.status).toBe("failed");
    expect(build.error).toContain("fixture engine failure");
    expect(build.error).toContain("restored");
    expect(build.headSha).toBeUndefined();
    assertRestored();
  });
  it("quarantines planted learning data when the engine throws", async () => {
    const lessons = path.join(home, "lessons.json");
    fs.writeFileSync(lessons, '{"trusted":true}');
    const { done } = await start(engine(() => {
      fs.writeFileSync(lessons, '{"planted":true}');
      throw new Error("fixture engine failure");
    }));
    const build = await done;
    expect(build.status).toBe("failed");
    expect(fs.readFileSync(lessons, "utf8")).toBe('{"trusted":true}');
    expect(fs.readFileSync(path.join(home, "quarantine", build.id, "lessons.json"), "utf8")).toBe('{"planted":true}');
    assertRestored();
  });
  it.each([false, true])("cancellation preserves status and restores changed data: tamper=%s", async (tamper) => {
    let entered!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; });
    const { runner, id, done } = await start(engine(async ctx => {
      if (tamper) fs.rmSync(path.dirname(plugin), { recursive: true });
      const aborted = new Promise<void>(resolve => ctx.signal.addEventListener("abort", () => resolve(), { once: true }));
      entered();
      await aborted;
    }));
    await ready;
    runner.cancel(id);
    const build = await done;
    expect(build.status).toBe("cancelled");
    expect(build.headSha).toBeUndefined();
    if (tamper) expect(build.error).toContain("restored");
    else expect(build.error).toBeUndefined();
    assertRestored();
  });
  it.each([false, true])("checks a raw reviewer whether it returns or throws: throws=%s", async (throws) => {
    const e = engine();
    e.review = async () => {
      fs.writeFileSync(plugin, "planted reviewer content");
      if (throws) throw new Error("fixture review failure");
      return { verdict: "approve", notes: "fixture", by: "fixture" };
    };
    const { done } = await start(e);
    const build = await done;
    expect(build.status).toBe("failed");
    expect(build.error).toContain("restored");
    expect(fs.readFileSync(path.join(home, "quarantine", build.id, "plugins", "hello", "plugin.mjs"), "utf8")).toBe("planted reviewer content");
    assertRestored();
  });
  it("checks engine self-verify before returning control and cannot ignore a caught guard error", async () => {
    let rejected = false;
    let restoredBeforeResume = false;
    const e = engine(async ctx => {
      try { await ctx.runVerify(); } catch { rejected = true; }
      restoredBeforeResume = fs.readFileSync(plugin, "utf8") === trusted;
    });
    const verify = [process.execPath, "-e", `require('fs').writeFileSync(${JSON.stringify(plugin)}, 'planted verify content')`];
    const { done } = await start(e, { verify });
    const build = await done;
    expect(rejected).toBe(true);
    expect(restoredBeforeResume).toBe(true);
    expect(build.status).toBe("failed");
    expect(build.headSha).toBeUndefined();
    assertRestored();
  });
  it("reports NOT restored if an engine tampers with the snapshot before throwing", async () => {
    const { done } = await start(engine(ctx => {
      fs.writeFileSync(path.join(home, ".guard-snapshot", ctx.build.id, "plugins", "hello", "plugin.mjs"), "bad saved content");
      fs.writeFileSync(plugin, "planted engine content");
      throw new Error("fixture engine failure");
    }));
    const build = await done;
    expect(build.status).toBe("failed");
    expect(build.error).toContain("NOT restored");
    expect(build.error).toContain("fixture engine failure");
    expect(fs.existsSync(plugin)).toBe(false);
    expect(fs.readFileSync(path.join(home, "quarantine", build.id, "plugins", "hello", "plugin.mjs"), "utf8")).toBe("planted engine content");
    expect(fs.readFileSync(path.join(home, ".guard-snapshot", build.id, "plugins", "hello", "plugin.mjs"), "utf8")).toBe("bad saved content");
    expect(build.error).toContain("snapshot retained");
  });
  it.each(["delete", "replant"])("restores a second %s after a swallowed guard failure and same-error rethrow", async (action) => {
    const verify = [process.execPath, "-e", `require('fs').writeFileSync(${JSON.stringify(plugin)}, 'first planted content')`];
    const { done } = await start(engine(async ctx => {
      let failure: unknown;
      try { await ctx.runVerify(); } catch (err) { failure = err; }
      if (action === "delete") fs.rmSync(path.dirname(plugin), { recursive: true });
      else fs.writeFileSync(plugin, "second planted content");
      throw failure ?? new Error("guard failed to reject");
    }), { verify });
    const build = await done;
    expect(build.status).toBe("failed");
    expect(build.owner).toBeUndefined();
    expect(build.error).not.toContain("NOT restored");
    expect(fs.readFileSync(path.join(home, "quarantine", build.id, "plugins", "hello", "plugin.mjs"), "utf8")).toBe("first planted content");
    if (action === "replant") {
      expect(fs.readFileSync(path.join(home, "quarantine", `${build.id}-retry-2`, "plugins", "hello", "plugin.mjs"), "utf8")).toBe("second planted content");
    }
    assertRestored();
  });
  it("retains failed-restore diagnostics and refuses a second engine verify", async () => {
    const count = path.join(fx.root, "verify-count");
    const verify = [process.execPath, "-e", `const fs=require('fs');fs.appendFileSync(${JSON.stringify(count)},'x');fs.writeFileSync(${JSON.stringify(plugin)},'planted content')`];
    let rejects = 0;
    const { done } = await start(engine(async ctx => {
      fs.writeFileSync(path.join(home, ".guard-snapshot", ctx.build.id, "plugins", "hello", "plugin.mjs"), "bad saved content");
      for (let i = 0; i < 2; i++) {
        try { await ctx.runVerify(); } catch { rejects++; }
      }
    }), { verify });
    const build = await done;
    expect(rejects).toBe(2);
    expect(fs.readFileSync(count, "utf8")).toBe("x");
    expect(build.status).toBe("failed");
    expect(build.owner).toBeUndefined();
    expect(build.error).toContain("NOT restored");
    expect(build.error).toContain("snapshot retained");
    expect(fs.existsSync(plugin)).toBe(false);
  });
  it("names non-learning tamper as well as an engine exception without claiming restoration", async () => {
    const config = path.join(home, "config.json");
    fs.writeFileSync(config, "{}");
    const { done } = await start(engine(() => {
      fs.writeFileSync(config, '{"planted":true}');
      throw new Error("fixture engine failure");
    }));
    const build = await done;
    expect(build.status).toBe("failed");
    expect(build.owner).toBeUndefined();
    expect(build.error).toContain("config.json");
    expect(build.error).toContain("fixture engine failure");
    expect(build.error).not.toContain("previous versions restored");
    expect(fs.readFileSync(config, "utf8")).toBe('{"planted":true}');
    assertRestored();
  });
  it("keeps a clean engine exception unchanged", async () => {
    const { done } = await start(engine(() => { throw new Error("clean fixture failure"); }));
    const build = await done;
    expect(build.status).toBe("failed");
    expect(build.error).toBe("clean fixture failure");
    expect(fs.existsSync(path.join(home, "quarantine"))).toBe(false);
    assertRestored();
  });
  it("keeps a clean reviewer ready", async () => {
    const e = engine();
    e.review = async () => ({ verdict: "approve", notes: "clean", by: "fixture" });
    const { done } = await start(e);
    expect((await done).status).toBe("ready");
    assertRestored();
  });
});
