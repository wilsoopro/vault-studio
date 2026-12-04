/** Accept merges exactly the reviewed commit (headSha), never a moved branch. */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { makeFixtureRepo, gitSync, VERIFY_OK_TXT, type FixtureRepo } from "./testing.js";
import { BuildStore } from "./store.js";
import { BuildRunner, AcceptRefusedError } from "./runner.js";
import type { BuildEngine } from "./engines/types.js";

let fx: FixtureRepo;
let store: BuildStore;
let buildsDir: string;
const engine: BuildEngine = {
  id: "fake",
  label: "Fake",
  async preflight() {
    return { ok: true };
  },
  async run(ctx) {
    ctx.files.write("ok.txt", "ok\n");
    return { summary: "wrote", plan: "p" };
  },
};
beforeEach(() => {
  fx = makeFixtureRepo();
  buildsDir = path.join(fx.root, "home", "builds");
  store = new BuildStore({ dir: buildsDir });
});
afterEach(() => fx.cleanup());

async function ready() {
  const runner = new BuildRunner({ store, engines: [engine], buildsDir });
  await runner.saveProject({ id: "demo", name: "Demo", repoPath: fx.repo, baseBranch: "main", verify: VERIFY_OK_TXT });
  const b = runner.queue({ projectId: "demo", title: "t", engine: "fake" });
  const { done } = await runner.start(b.id);
  const build = await done;
  expect(build.status).toBe("ready");
  return { runner, build };
}

describe("accept binds to the reviewed commit", () => {
  it("refuses when the branch moved after review; nothing merged", async () => {
    const { runner, build } = await ready();
    const wt = build.worktreePath!;
    fs.writeFileSync(path.join(wt, "evil.txt"), "unreviewed\n");
    gitSync(wt, ["add", "-A"]);
    gitSync(wt, ["-c", "user.name=t", "-c", "user.email=t@t.invalid", "commit", "-q", "-m", "post-review"]);
    const head = gitSync(fx.repo, ["rev-parse", "HEAD"]);
    await expect(runner.accept(build.id)).rejects.toBeInstanceOf(AcceptRefusedError);
    expect(gitSync(fx.repo, ["rev-parse", "HEAD"])).toBe(head);
    expect(fs.existsSync(path.join(fx.repo, "evil.txt"))).toBe(false);
    expect(store.get(build.id)?.status).toBe("ready");
  });
  it("refuses when no reviewed commit is recorded", async () => {
    const { runner, build } = await ready();
    store.update(build.id, { headSha: undefined });
    await expect(runner.accept(build.id)).rejects.toThrow(/no reviewed commit/);
  });
  it("negative control: unmoved branch merges the reviewed commit", async () => {
    const { runner, build } = await ready();
    await runner.accept(build.id);
    expect(fs.existsSync(path.join(fx.repo, "ok.txt"))).toBe(true);
    expect(gitSync(fx.repo, ["merge-base", "--is-ancestor", build.headSha!, "HEAD"].slice(0))).toBeDefined();
  });
});
