/**
 * server/builds/engines/cli.test.ts — the agent CLIs as CI BUILD engines,
 * driven end to end through the real BuildRunner, a throwaway git repo and the
 * fake CLIs. Proves: each CLI runs INSIDE the build worktree with its build
 * flags; its edits are committed by the runner and gated by verify; the CLI's
 * tool events land on the timeline; preflight refuses (build stays queued) when
 * the engine is off, the binary is missing, or the CLI is logged out (remedy =
 * the CLI's own login command); CLI error / non-zero exit / hang -> failed;
 * cancel -> cancelled; the prompt carries the no-push / no-commit rules; and the
 * runner's post-checks fail a build whose CLI added a remote, switched branch
 * or set an upstream, while git push itself is disabled for the CLI's env.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { makeFixtureRepo, gitSync, VERIFY_OK_TXT, type FixtureRepo } from "../testing.js";
import { BuildStore } from "../store.js";
import { BuildRunner, PreflightError } from "../runner.js";
import { createCliEngine, buildPrompt } from "../../providers/cli/engine.js";
import { CLI_ADAPTERS } from "../../providers/cli/adapters.js";
import { makeFakeBins, FAKE_ENV_PASSTHROUGH, type FakeBins } from "../../providers/cli/testing.js";
import { PUSH_DISABLED_URL } from "../../providers/cli/spawn.js";
import type { CliId } from "../../../shared/types.js";

let fake: FakeBins;
let fx: FixtureRepo;
let store: BuildStore;
let buildsDir: string;

beforeAll(() => {
  fake = makeFakeBins("vs-cliengine-bin-");
});
afterAll(() => fake.cleanup());
beforeEach(() => {
  fx = makeFixtureRepo("vs-cliengine-");
  // A configured remote, as on any real checkout: it must survive untouched.
  gitSync(fx.repo, ["remote", "add", "origin", "https://example.invalid/fixture.git"]);
  buildsDir = path.join(fx.root, "home", "builds");
  store = new BuildStore({ dir: buildsDir });
});
afterEach(() => fx.cleanup());

interface EngineOpts {
  scenario?: string;
  state?: string;
  enabled?: boolean;
  binary?: string;
  timeoutMs?: number;
}

function engineFor(cli: CliId, o: EngineOpts = {}) {
  return createCliEngine(CLI_ADAPTERS[cli], {
    binary: () => o.binary ?? fake.bin(cli),
    enabled: () => o.enabled ?? true,
    baseEnv: fake.env(o.scenario ?? "write", o.state),
    envPassthrough: FAKE_ENV_PASSTHROUGH,
    ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
  });
}

async function runWith(cli: CliId, o: EngineOpts = {}, runnerExtra: Partial<ConstructorParameters<typeof BuildRunner>[0]> = {}) {
  const engine = engineFor(cli, o);
  const runner = new BuildRunner({ store, engines: [engine], buildsDir, ...runnerExtra });
  await runner.saveProject({ id: "demo", name: "Demo", repoPath: fx.repo, baseBranch: "main", verify: VERIFY_OK_TXT });
  const queued = runner.queue({ projectId: "demo", title: "Add ok.txt", engine: engine.id });
  return { runner, engine, queued };
}

const okTxt = (b: { worktreePath?: string }) => fs.readFileSync(path.join(b.worktreePath!, "ok.txt"), "utf8");

describe("CLI build engines", () => {
  it("ids and labels are stable (kiro-cli is the self-build engine)", () => {
    expect(Object.values(CLI_ADAPTERS).map((a) => a.engineId)).toEqual(["claude-code", "gemini-cli", "antigravity-cli", "codex-cli", "kiro-cli"]);
  });

  for (const cli of ["claude", "gemini", "antigravity", "codex", "kiro"] as const) {
    it(`${cli}: runs in the worktree, runner commits + verifies, tool events on the timeline -> ready`, async () => {
      const { runner, queued } = await runWith(cli);
      const { done } = await runner.start(queued.id);
      const b = await done;
      expect(b.status, b.error).toBe("ready");
      expect(b.headSha).toBeTruthy();
      expect(b.verify?.ok).toBe(true);
      // Committed on the build branch, base untouched.
      expect(gitSync(b.worktreePath!, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe(b.branch);
      expect(fs.existsSync(path.join(fx.repo, "ok.txt"))).toBe(false);
      const tl = store.timeline(b.id);
      expect(tl.some((e) => e.kind === "tool")).toBe(true);
      expect(b.summary).toMatch(/pong|hello-fixture/);
    });
  }

  it("passes the build-mode flags and runs with the worktree as cwd", async () => {
    const { runner, queued } = await runWith("claude", { scenario: "write-argv" });
    const b = await (await runner.start(queued.id)).done;
    expect(b.status, b.error).toBe("ready");
    const argv = JSON.parse(okTxt(b)) as string[];
    expect(argv).toEqual(expect.arrayContaining(["-p", "--output-format", "stream-json", "--verbose", "--permission-mode", "acceptEdits"]));
  });

  it("the prompt states the denylist intent (no push, no commit, no remotes) and the allowed paths", () => {
    const p = buildPrompt({
      title: "Add a button",
      description: "Details here",
      branch: "vs-build/abc",
      allowedPaths: ["web/src"],
      verify: ["npm", "test"],
    });
    expect(p.startsWith("Task: Add a button")).toBe(true);
    expect(p).toMatch(/never run `git push`/i);
    expect(p).toMatch(/do not commit/i);
    expect(p).toMatch(/remote/i);
    expect(p).toContain("web/src");
    expect(p).toContain("npm test");
  });

  it("git push is disabled for the CLI: every push URL is rewritten to an unusable scheme", async () => {
    const { runner, queued } = await runWith("codex", { scenario: "pushurl" });
    const b = await (await runner.start(queued.id)).done;
    expect(b.status, b.error).toBe("ready");
    expect(okTxt(b).trim()).toBe(`${PUSH_DISABLED_URL}https://example.invalid/fixture.git`);
  });

  it("preflight refuses (build stays queued, no worktree) when off, missing, or logged out", async () => {
    const cases: [EngineOpts, RegExp, RegExp][] = [
      [{ enabled: false }, /off/i, /Settings/],
      [{ binary: path.join(fx.root, "nope") }, /not installed/i, /install/i],
      [{ state: "logged-out" }, /not logged in/i, /`kiro-cli login`/],
    ];
    for (const [o, reason, remedy] of cases) {
      const { runner, queued } = await runWith("kiro", o);
      const err = await runner.start(queued.id).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PreflightError);
      expect((err as PreflightError).message).toMatch(reason);
      expect((err as PreflightError).remedy).toMatch(remedy);
      expect(store.get(queued.id)!.status).toBe("queued");
      expect(store.get(queued.id)!.worktreePath).toBeUndefined();
      runner.cancel(queued.id);
    }
  });

  it("a CLI error event, a non-zero exit, and a hang each fail the build", async () => {
    for (const [cli, o, msg] of [
      ["claude", { scenario: "error" }, /authentication_error/],
      ["codex", { scenario: "exit3" }, /exited with code 3/],
      ["gemini", { scenario: "hang", timeoutMs: 800 }, /timed out/],
    ] as const) {
      const { runner, queued } = await runWith(cli, o);
      const b = await (await runner.start(queued.id)).done;
      expect(b.status, cli).toBe("failed");
      expect(b.error).toMatch(msg);
    }
  }, 30_000);

  it("cancel mid-run kills the CLI and settles cancelled", async () => {
    const { runner, queued } = await runWith("kiro", { scenario: "hang" });
    const { done } = await runner.start(queued.id);
    await new Promise((r) => setTimeout(r, 400));
    runner.cancel(queued.id);
    const b = await done;
    expect(b.status).toBe("cancelled");
  }, 15_000);

  it("runner post-checks fail a build whose CLI added a remote, switched branch, or set an upstream", async () => {
    for (const [scenario, msg] of [
      ["remote", /remote/i],
      ["branch", /HEAD.*vs-build|branch/i],
      ["upstream", /upstream/i],
    ] as const) {
      const { runner, queued } = await runWith("kiro", { scenario });
      const b = await (await runner.start(queued.id)).done;
      expect(b.status, scenario).toBe("failed");
      expect(b.error, scenario).toMatch(msg);
    }
  }, 30_000);

  it("a CLI that committed on the build branch is folded into the runner's single commit", async () => {
    const { runner, queued } = await runWith("kiro", { scenario: "commit" });
    const b = await (await runner.start(queued.id)).done;
    expect(b.status, b.error).toBe("ready");
    const count = gitSync(b.worktreePath!, ["rev-list", "--count", `${b.baseSha}..HEAD`]);
    expect(count).toBe("1");
    expect(gitSync(b.worktreePath!, ["log", "-1", "--format=%an"])).toBe("Vault Studio");
  });
});
