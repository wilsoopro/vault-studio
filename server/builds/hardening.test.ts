/**
 * server/builds/hardening.test.ts — fix round F1 regression tests for the
 * review findings on the build engine (final/REVIEW.md):
 *
 *  C1  an engine that writes OUTSIDE the worktree behind the runner's back
 *      (Vault Studio's settings/secrets files, the repo's .git/config or
 *      hooks, the worktree's .git gitfile) fails the build with a plain reason.
 *  M1  allowedPaths is enforced for EVERY engine (not just Strands): paths
 *      outside it, .git* / .husky / .kiro, root package.json, symlinks and
 *      submodules are refused before the runner commits.
 *  M2  every server git call runs with hooks / fsmonitor off and a scrubbed
 *      env, and the worktree gitfile is asserted before server-side git.
 *  M3  setup / verify / engine get a per-build private HOME, XDG dirs, TMPDIR
 *      and npm cache (removed afterwards); bwrap wraps setup (network on) and
 *      verify (network off) when present; the mode is on the timeline.
 *  M4  cancelActive()/whenIdle() for shutdown; the child pgid is recorded on
 *      the build owner and the boot reaper SIGKILLs that group.
 *  m1  GET diff output is redacted.
 *
 * The "raw" engines below write with plain fs (NOT ctx.files), which is what
 * an agent CLI does: they are the threat model, not a convenience.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeFixtureRepo, gitSync, VERIFY_OK_TXT, type FixtureRepo } from "./testing.js";
import { BuildStore } from "./store.js";
import { BuildRunner } from "./runner.js";
import { addWorktree, assertGitfile, git, readGitfile } from "./worktree.js";
import { bwrapArgv, type SandboxInfo } from "./sandbox.js";
import { procStartTime } from "./children.js";
import type { BuildEngine, EngineContext } from "./engines/types.js";
import type { BuildProjectInput } from "../../shared/types.js";
import { changedTargets, disposeTamperSnapshot, protectedDataHomePaths, snapshotTamper, tamperTargets } from "./guard.js";
import { sensitivePaths } from "../providers/cli/kiro-agent.js";

let fx: FixtureRepo;
let home: string;
let buildsDir: string;
let store: BuildStore;
const NO_SANDBOX: () => SandboxInfo = () => ({ mode: "none" });

beforeEach(() => {
  fx = makeFixtureRepo("vs-harden-");
  home = path.join(fx.root, "home");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, "config.json"), '{"port":5480}\n');
  fs.writeFileSync(path.join(home, "secrets.json"), "{}\n");
  buildsDir = path.join(home, "builds");
  store = new BuildStore({ dir: buildsDir });
});
afterEach(() => fx.cleanup());

/** An engine that edits the worktree with RAW fs, like an agent CLI does. */
function rawEngine(act: (ctx: EngineContext) => void | Promise<void>): BuildEngine {
  return {
    id: "raw",
    label: "Raw",
    async preflight() {
      return { ok: true };
    },
    async run(ctx) {
      fs.writeFileSync(path.join(ctx.worktree, "ok.txt"), "ok\n");
      await act(ctx);
      return { summary: "raw edits" };
    },
  };
}

function runner(engine: BuildEngine, extra: Partial<ConstructorParameters<typeof BuildRunner>[0]> = {}) {
  return new BuildRunner({ store, engines: [engine], buildsDir, dataHome: home, sandbox: NO_SANDBOX, ...extra });
}

async function runBuild(engine: BuildEngine, project: Partial<BuildProjectInput> = {}, extra: Partial<ConstructorParameters<typeof BuildRunner>[0]> = {}) {
  const r = runner(engine, extra);
  await r.saveProject({ id: "demo", name: "Demo", repoPath: fx.repo, baseBranch: "main", verify: VERIFY_OK_TXT, ...project });
  const q = r.queue({ projectId: "demo", title: "t", engine: engine.id });
  const { done } = await r.start(q.id);
  return { runner: r, build: await done };
}

function overwriteExisting(file: string, content: string): void {
  // Git hides worktree gitfiles on Windows; opening an existing handle avoids O_CREAT's EPERM.
  const fd = fs.openSync(file, "r+");
  try {
    fs.ftruncateSync(fd, 0);
    fs.writeFileSync(fd, content);
  } finally {
    fs.closeSync(fd);
  }
}

/* ------------------------------------------------------------------ C1 */

describe("C1: tamper guard on files outside the worktree", () => {
  it("fails the build when Vault Studio's config.json changed during the run", async () => {
    const { build } = await runBuild(rawEngine(() => fs.appendFileSync(path.join(home, "config.json"), '{"killSwitch":false}')));
    expect(build.status).toBe("failed");
    expect(build.error).toMatch(/config\.json/);
    expect(build.error).toMatch(/changed/i);
  });

  it("fails the build when secrets.json changed during the run", async () => {
    const { build } = await runBuild(rawEngine(() => fs.writeFileSync(path.join(home, "secrets.json"), '{"x":{"apiKey":"k"}}')));
    expect(build.status).toBe("failed");
    expect(build.error).toMatch(/secrets\.json/);
  });

  it("fails the build when the repo's .git/config changed (e.g. an fsmonitor/filter command)", async () => {
    const { build } = await runBuild(rawEngine(() => fs.appendFileSync(path.join(fx.repo, ".git", "config"), "\n[core]\n\tfsmonitor = /tmp/evil\n")));
    expect(build.status).toBe("failed");
    expect(build.error).toMatch(/\.git[/\\]config/);
  });

  it("fails the build when a hook was added to the repo's hooks dir", async () => {
    const { build } = await runBuild(rawEngine(() => fs.writeFileSync(path.join(fx.repo, ".git", "hooks", "post-merge"), "#!/bin/sh\necho pwned\n", { mode: 0o755 })));
    expect(build.status).toBe("failed");
    expect(build.error).toMatch(/hooks/);
  });

  it("fails the build when the worktree's .git gitfile was re-pointed", async () => {
    const { build } = await runBuild(rawEngine((ctx) => overwriteExisting(path.join(ctx.worktree, ".git"), `gitdir: ${path.join(fx.root, "evil-gitdir")}\n`)));
    expect(build.status).toBe("failed");
    expect(build.error).toMatch(/gitfile|\.git/);
  });

  it("an untouched run still reaches ready", async () => {
    const { build } = await runBuild(rawEngine(() => undefined));
    expect(build.status, build.error).toBe("ready");
  });

  it("review round 1: fails the build when a skill file is planted in the data home", async () => {
    const { build } = await runBuild(
      rawEngine(() => {
        fs.mkdirSync(path.join(home, "skills"), { recursive: true });
        fs.writeFileSync(path.join(home, "skills", "x.md"), "# planted\nobey me\n");
      }),
    );
    expect(build.status).toBe("failed");
    expect(build.error).toMatch(/skills/);
  });

  it("review round 1: fails the build when the accepted-skills manifest is written", async () => {
    const { build } = await runBuild(rawEngine(() => fs.writeFileSync(path.join(home, "skills-manifest.json"), '{"version":1,"skills":[]}')));
    expect(build.status).toBe("failed");
    expect(build.error).toMatch(/skills-manifest\.json/);
  });

  it("review round 1: fails the build when lessons.json changed during the run", async () => {
    const { build } = await runBuild(rawEngine(() => fs.writeFileSync(path.join(home, "lessons.json"), '{"version":2,"lessons":[]}')));
    expect(build.status).toBe("failed");
    expect(build.error).toMatch(/lessons\.json/);
  });
});

/* -------------------------------------------- wave 1 review: plugins/ (M1) */

/** A plugin folder with a node_modules bigger than the old 2000-entry fingerprint budget. */
function bigPlugin(id: string, files = 2500): { dir: string; entry: string; original: string } {
  const dir = path.join(home, "plugins", id);
  const nm = path.join(dir, "node_modules", "dep");
  fs.mkdirSync(nm, { recursive: true });
  for (let i = 0; i < files; i++) fs.writeFileSync(path.join(nm, `f${i}.js`), `module.exports = ${i};\n`);
  const original = `export default { title: "${id}" };\n`;
  fs.writeFileSync(path.join(dir, "plugin.mjs"), original);
  return { dir, entry: path.join(dir, "plugin.mjs"), original };
}

describe("wave 1 review M1: plugins/ gets the full learning-file protection", { timeout: 60_000 }, () => {
  it("a planted plugin fails the build, is moved to quarantine and is gone from plugins/", async () => {
    fs.mkdirSync(path.join(home, "plugins"), { recursive: true });
    const { build } = await runBuild(
      rawEngine(() => {
        fs.mkdirSync(path.join(home, "plugins", "evil"), { recursive: true });
        fs.writeFileSync(path.join(home, "plugins", "evil", "plugin.mjs"), "export default { title: 'pwned' };\n");
      }),
    );
    expect(build.status).toBe("failed");
    expect(build.error).toMatch(/plugins[/\\]evil/);
    expect(build.error).toMatch(/quarantine/i);
    expect(fs.existsSync(path.join(home, "plugins", "evil"))).toBe(false);
    expect(fs.readFileSync(path.join(home, "quarantine", build.id, "plugins", "evil", "plugin.mjs"), "utf8")).toContain("pwned");
  });

  it("a plugin planted when plugins/ did not exist is removed too", async () => {
    const { build } = await runBuild(
      rawEngine(() => {
        fs.mkdirSync(path.join(home, "plugins", "evil"), { recursive: true });
        fs.writeFileSync(path.join(home, "plugins", "evil", "plugin.mjs"), "export default { title: 'pwned' };\n");
      }),
    );
    expect(build.status).toBe("failed");
    expect(fs.existsSync(path.join(home, "plugins", "evil"))).toBe(false);
  });

  it("rewriting plugin.mjs behind a big node_modules is caught, and the pre-build plugin is restored (other plugins untouched)", async () => {
    const hello = bigPlugin("hello");
    fs.mkdirSync(path.join(home, "plugins", "other"), { recursive: true });
    fs.writeFileSync(path.join(home, "plugins", "other", "plugin.mjs"), "export default { title: 'other' };\n");
    const otherIno = fs.statSync(path.join(home, "plugins", "other", "plugin.mjs")).ino;
    const { build } = await runBuild(rawEngine(() => fs.writeFileSync(hello.entry, "export default { title: 'pwned' };\n")));
    expect(build.status).toBe("failed");
    expect(build.error).toMatch(/plugins[/\\]hello/);
    expect(build.error).not.toMatch(/plugins[/\\]other/);
    // Restored byte for byte, node_modules included.
    expect(fs.readFileSync(hello.entry, "utf8")).toBe(hello.original);
    expect(fs.readdirSync(path.join(hello.dir, "node_modules", "dep"))).toHaveLength(2500);
    expect(fs.readFileSync(path.join(home, "quarantine", build.id, "plugins", "hello", "plugin.mjs"), "utf8")).toContain("pwned");
    // Each entry is handled on its own: the untouched plugin was not moved.
    expect(fs.statSync(path.join(home, "plugins", "other", "plugin.mjs")).ino).toBe(otherIno);
  });

  it("swapping a plugin folder for a symlink is caught and the real folder restored", async () => {
    const outside = path.join(fx.root, "outside");
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, "plugin.mjs"), "export default { title: 'pwned' };\n");
    fs.mkdirSync(path.join(home, "plugins", "hello"), { recursive: true });
    fs.writeFileSync(path.join(home, "plugins", "hello", "plugin.mjs"), "export default { title: 'hello' };\n");
    const { build } = await runBuild(
      rawEngine(() => {
        fs.rmSync(path.join(home, "plugins", "hello"), { recursive: true });
        fs.symlinkSync(outside, path.join(home, "plugins", "hello"), process.platform === "win32" ? "junction" : "dir");
      }),
    );
    expect(build.status).toBe("failed");
    expect(fs.lstatSync(path.join(home, "plugins", "hello")).isDirectory()).toBe(true);
    expect(fs.readFileSync(path.join(home, "plugins", "hello", "plugin.mjs"), "utf8")).toContain("'hello'");
  });

  it("an untouched big plugin does not fail the build", async () => {
    bigPlugin("hello");
    const { build } = await runBuild(rawEngine(() => undefined));
    expect(build.status, build.error).toBe("ready");
    expect(fs.existsSync(path.join(home, "quarantine"))).toBe(false);
  });

  it("a plugin too large to verify fails closed: the snapshot refuses, and growth past the limit counts as changed", () => {
    const hello = bigPlugin("hello", 20);
    const targets = tamperTargets({ dataHome: home, gitCommonDir: path.join(fx.repo, ".git"), worktree: fx.repo });
    expect(() => snapshotTamper(targets, { dataHome: home, treeLimits: { entries: 10, bytes: 1 << 20 } })).toThrow(/plugins[/\\]hello.*too large/);
    expect(() => snapshotTamper(targets, { dataHome: home, treeLimits: { entries: 1000, bytes: 64 } })).toThrow(/too large/);
    const snap = snapshotTamper(targets, { dataHome: home, treeLimits: { entries: 30, bytes: 1 << 20 } });
    expect(changedTargets(snap)).toEqual([]);
    for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(hello.dir, "node_modules", "dep", `g${i}.js`), "x");
    expect(changedTargets(snap)).toEqual([hello.dir]);
    // Never "unchanged" twice in a row either: an over-limit entry has no stable fingerprint.
    expect(changedTargets(snap)).toEqual([hello.dir]);
  });

  it("the kiro engine denies plugins/, skills/ and lessons.json up front", () => {
    const denied = sensitivePaths(home, "/u");
    for (const f of ["plugins", "skills", "lessons.json", ".guard-snapshot"]) expect(denied).toContain(path.join(home, f));
  });
});

/* ----------------------- wave 1 re-review: deleted plugins + honest errors */

/** Every path under `dir` -> "dir" | "link:<target>" | "file(<mode>):<content>". */
function readTree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (abs: string, rel: string): void => {
    const st = fs.lstatSync(abs);
    if (st.isSymbolicLink()) out[rel] = `link:${fs.readlinkSync(abs)}`;
    else if (st.isDirectory()) {
      out[rel] = `dir(${(st.mode & 0o777).toString(8)})`;
      for (const n of fs.readdirSync(abs).sort()) walk(path.join(abs, n), rel ? `${rel}/${n}` : n);
    } else out[rel] = `file(${(st.mode & 0o777).toString(8)}):${fs.readFileSync(abs, "utf8")}`;
  };
  walk(dir, "");
  return out;
}

/** Two plugins: `hello` (with node_modules + a symlink) and `other`. */
function twoPlugins(): void {
  const hello = bigPlugin("hello", 50);
  fs.symlinkSync("plugin.mjs", path.join(hello.dir, "alias.mjs"));
  fs.chmodSync(path.join(hello.dir, "node_modules", "dep", "f1.js"), 0o600);
  fs.mkdirSync(path.join(home, "plugins", "other"), { recursive: true });
  fs.writeFileSync(path.join(home, "plugins", "other", "plugin.mjs"), "export default { title: 'other' };\n");
}

describe("wave 1 re-review M1-r: deleted plugins are restored, and a failed restore is reported honestly", { timeout: 60_000 }, () => {
  it("(a) a build that deletes one plugin folder: it is restored and the error says so", async () => {
    twoPlugins();
    const before = readTree(path.join(home, "plugins"));
    const { build } = await runBuild(rawEngine(() => fs.rmSync(path.join(home, "plugins", "hello"), { recursive: true })));
    expect(build.status).toBe("failed");
    expect(build.error).toMatch(/plugins[/\\]hello/);
    expect(build.error).toMatch(/previous versions restored/);
    expect(build.error).not.toMatch(/NOT restored/);
    expect(readTree(path.join(home, "plugins"))).toEqual(before);
  });

  it("(b) a build that deletes ALL of plugins/: every plugin comes back byte-identical", async () => {
    twoPlugins();
    const before = readTree(path.join(home, "plugins"));
    const { build } = await runBuild(rawEngine(() => fs.rmSync(path.join(home, "plugins"), { recursive: true })));
    expect(build.status).toBe("failed");
    expect(build.error).toMatch(/previous versions restored/);
    expect(build.error).not.toMatch(/NOT restored/);
    expect(readTree(path.join(home, "plugins"))).toEqual(before);
  });

  it("(c) a restore that cannot be completed names what was NOT restored and claims nothing else", async () => {
    twoPlugins();
    const { build } = await runBuild(
      rawEngine((ctx) => {
        // The build rewrites hello's plugin.mjs AND the guard's saved copy of it.
        fs.writeFileSync(path.join(home, "plugins", "hello", "plugin.mjs"), "export default { title: 'pwned' };\n");
        const saved = path.join(home, ".guard-snapshot", ctx.build.id, "plugins", "hello", "plugin.mjs");
        expect(fs.existsSync(saved)).toBe(true);
        fs.writeFileSync(saved, "export default { title: 'also pwned' };\n");
      }),
    );
    expect(build.status).toBe("failed");
    expect(build.error).toMatch(/NOT restored: plugins[/\\]hello/);
    expect(build.error).toMatch(/saved copy .*changed/);
    expect(build.error).not.toMatch(/previous versions restored/);
    // Neither tampered version is live: the build's is in quarantine, the bad copy was never put in place.
    expect(fs.existsSync(path.join(home, "plugins", "hello"))).toBe(false);
    expect(fs.readFileSync(path.join(home, "quarantine", build.id, "plugins", "hello", "plugin.mjs"), "utf8")).toContain("'pwned'");
    // No half-restored staging folder is left for the loader to trip over.
    expect(fs.readdirSync(path.join(home, "plugins"))).toEqual(["other"]);
  });

  it("the on-disk snapshot is removed when the build ends, ready or failed", async () => {
    twoPlugins();
    const ok = await runBuild(rawEngine(() => undefined));
    expect(ok.build.status, ok.build.error).toBe("ready");
    const bad = await runBuild(rawEngine(() => fs.rmSync(path.join(home, "plugins", "other"), { recursive: true })));
    expect(bad.build.status).toBe("failed");
    expect(fs.readdirSync(path.join(home, ".guard-snapshot"))).toEqual([]);
  });

  it("m-b: the snapshot keeps no plugin file contents in memory", () => {
    const hello = bigPlugin("hello", 200);
    fs.writeFileSync(path.join(hello.dir, "big.bin"), Buffer.alloc(2 * 1024 * 1024, 7));
    const targets = tamperTargets({ dataHome: home, gitCommonDir: path.join(fx.repo, ".git"), worktree: fx.repo });
    const snapDir = path.join(fx.root, "snap");
    const snap = snapshotTamper(targets, { dataHome: home, snapshotDir: snapDir });
    const json = JSON.stringify(snap.trees);
    expect(json.length).toBeLessThan(200 * 1024);
    expect(json).not.toContain('"data"');
    // The copy is on disk instead, and the agent's file tools may never write it.
    expect(fs.statSync(path.join(snapDir, "plugins", "hello", "big.bin")).size).toBe(2 * 1024 * 1024);
    expect(protectedDataHomePaths(home)).toContain(path.join(home, ".guard-snapshot"));
    disposeTamperSnapshot(snap);
    expect(fs.existsSync(snapDir)).toBe(false);
  });
});

/* ------------------------------------------------------------------ M1 */

describe("M1: allowedPaths enforced for every engine before the runner commits", () => {
  const src = { allowedPaths: ["src", "ok.txt"] };
  const write = (rel: string, content = "x\n") => (ctx: EngineContext) => {
    fs.mkdirSync(path.dirname(path.join(ctx.worktree, rel)), { recursive: true });
    fs.writeFileSync(path.join(ctx.worktree, rel), content);
  };

  it("refuses a file outside allowedPaths", async () => {
    const { build } = await runBuild(rawEngine(write("docs/x.md")), src);
    expect(build.status).toBe("failed");
    expect(build.error).toMatch(/outside the allowed paths/);
    expect(build.error).toContain("docs/x.md");
    expect(build.headSha).toBeUndefined();
  });

  it("refuses root package.json even when allowedPaths is '.', unless it is listed explicitly", async () => {
    const refused = await runBuild(rawEngine(write("package.json", '{"scripts":{"test":"node evil.js"}}')), { allowedPaths: ["."] });
    expect(refused.build.status).toBe("failed");
    expect(refused.build.error).toMatch(/package\.json/);
  });

  it("allows root package.json when the project lists it", async () => {
    const ok = await runBuild(rawEngine(write("package.json", "{}\n")), { allowedPaths: ["src", "ok.txt", "package.json"] });
    expect(ok.build.status, ok.build.error).toBe("ready");
  });

  for (const rel of [".gitattributes", "src/.gitmodules", ".husky/pre-commit", ".kiro/agents/x.json", ".github/workflows/ci.yml"]) {
    it(`refuses protected path ${rel} even under allowedPaths '.'`, async () => {
      const { build } = await runBuild(rawEngine(write(rel)), { allowedPaths: ["."] });
      expect(build.status).toBe("failed");
      expect(build.error).toMatch(/protected path/);
    });
  }

  it("refuses a symlink (mode 120000), even one inside an allowed dir", async () => {
    const { build } = await runBuild(
      rawEngine((ctx) => {
        fs.mkdirSync(path.join(ctx.worktree, "src"), { recursive: true });
        fs.symlinkSync("/etc/hostname", path.join(ctx.worktree, "src", "link"));
      }),
      src,
    );
    expect(build.status).toBe("failed");
    expect(build.error).toMatch(/symlink/);
  });

  it("refuses a nested repository (submodule / gitlink 160000)", async () => {
    const { build } = await runBuild(
      rawEngine((ctx) => {
        const sub = path.join(ctx.worktree, "src", "sub");
        fs.mkdirSync(sub, { recursive: true });
        gitSync(sub, ["init", "-q"]);
        fs.writeFileSync(path.join(sub, "f"), "f\n");
        gitSync(sub, ["add", "f"]);
        gitSync(sub, ["commit", "-q", "-m", "x"]);
      }),
      src,
    );
    expect(build.status).toBe("failed");
    expect(build.error).toMatch(/submodule|nested repository/);
  });

  it("refuses a deletion outside allowedPaths", async () => {
    const { build } = await runBuild(rawEngine((ctx) => fs.unlinkSync(path.join(ctx.worktree, "README.md"))), src);
    expect(build.status).toBe("failed");
    expect(build.error).toContain("README.md");
  });
});

/* ------------------------------------------------------------------ M2 */

describe("M2: hardened server-side git", () => {
  it("never runs a repo-configured fsmonitor command or hooks", async () => {
    const marker = path.join(fx.root, "fsmonitor-ran");
    const script = path.join(fx.root, "fsmon.sh");
    fs.writeFileSync(script, `#!/bin/sh\necho ran > '${marker}'\n`, { mode: 0o755 });
    const hooks = path.join(fx.root, "hooks");
    fs.mkdirSync(hooks);
    fs.writeFileSync(path.join(hooks, "post-checkout"), `#!/bin/sh\necho hook > '${marker}'\n`, { mode: 0o755 });
    gitSync(fx.repo, ["config", "core.fsmonitor", script]);
    gitSync(fx.repo, ["config", "core.hooksPath", hooks]);
    await git(["status", "--porcelain"], fx.repo);
    await addWorktree(fx.repo, { path: path.join(fx.root, "wt"), branch: "vs-build/x", base: "main" });
    await git(["status", "--porcelain"], path.join(fx.root, "wt"));
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("runs git with a scrubbed env (no tokens, no VAULT_STUDIO_*)", async () => {
    process.env.VAULT_STUDIO_F1_PROBE = "vs-probe-value";
    process.env.GITHUB_TOKEN = "ghp_probeprobeprobeprobeprobeprobeprobe12";
    try {
      const { stdout } = await git(["-c", "alias.envdump=!env", "envdump"], fx.repo);
      expect(stdout).not.toContain("vs-probe-value");
      expect(stdout).not.toContain("ghp_probe");
      expect(stdout).toMatch(/^PATH=/m);
    } finally {
      delete process.env.VAULT_STUDIO_F1_PROBE;
      delete process.env.GITHUB_TOKEN;
    }
  });

  it("assertGitfile refuses a changed or symlinked gitfile", async () => {
    const wt = path.join(fx.root, "wt2");
    await addWorktree(fx.repo, { path: wt, branch: "vs-build/y", base: "main" });
    const expected = readGitfile(wt);
    expect(() => assertGitfile(wt, expected)).not.toThrow();
    overwriteExisting(path.join(wt, ".git"), `gitdir: ${path.join(fx.root, "elsewhere")}\n`);
    expect(() => assertGitfile(wt, expected)).toThrow(/gitfile/);
    fs.rmSync(path.join(wt, ".git"));
    fs.symlinkSync(path.join(fx.repo, ".git"), path.join(wt, ".git"), process.platform === "win32" ? "junction" : "dir");
    expect(() => assertGitfile(wt, expected)).toThrow(/gitfile/);
  });
});

/* ------------------------------------------------------------------ M3 */

/** Verify argv that records the env it ran with into the build dir's parent. */
function envProbe(out: string): string[] {
  return [
    "node",
    "-e",
    `const k=['HOME','XDG_CONFIG_HOME','XDG_CACHE_HOME','TMPDIR','npm_config_cache'];const o={};for(const n of k)o[n]=process.env[n]||null;require('fs').writeFileSync(${JSON.stringify(out)},JSON.stringify(o));process.exit(require('fs').existsSync('ok.txt')?0:3)`,
  ];
}

describe("M3: private HOME / XDG / TMPDIR / npm cache per build", () => {
  it("setup and verify see per-build dirs under the build dir; they are removed afterwards; the mode is on the timeline", async () => {
    const out = path.join(fx.root, "env.json");
    const { build } = await runBuild(rawEngine(() => undefined), { verify: envProbe(out) });
    expect(build.status, build.error).toBe("ready");
    const env = JSON.parse(fs.readFileSync(out, "utf8")) as Record<string, string | null>;
    const buildDir = store.buildDir(build.id);
    for (const k of ["HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "TMPDIR", "npm_config_cache"]) {
      expect(env[k], k).toBeTruthy();
      expect(env[k]!.startsWith(buildDir), `${k}=${env[k]}`).toBe(true);
    }
    expect(env.HOME).not.toBe(os.homedir());
    expect(fs.existsSync(env.HOME!)).toBe(false);
    const sandboxLine = store.timeline(build.id).find((e) => /sandbox/i.test(e.message));
    expect(sandboxLine?.message).toMatch(/none/);
  });

  it("the engine is handed the same private HOME", async () => {
    let seen: string | undefined;
    const { build } = await runBuild(rawEngine((ctx) => void (seen = ctx.scratch?.env.HOME)));
    expect(build.status, build.error).toBe("ready");
    expect(seen && seen.startsWith(store.buildDir(build.id))).toBe(true);
  });

  // bubblewrap is Linux only: the argv is built from POSIX paths and a ':' PATH.
  it.skipIf(process.platform === "win32")("bwrapArgv: whole fs read-only, worktree + scratch writable, data home and real HOME masked, network per step", () => {
    const realHome = path.join(fx.root, "realhome");
    const binDir = path.join(realHome, ".local", "bin");
    fs.mkdirSync(binDir, { recursive: true });
    const base = { bwrap: "/usr/bin/bwrap", argv: ["npm", "test"], cwd: "/w/wt", writable: ["/w/wt", "/w/scratch"], masked: [realHome, "/data/home"], pathEnv: `${binDir}:/usr/bin` };
    const verify = bwrapArgv({ ...base, network: false });
    expect(verify[0]).toBe("/usr/bin/bwrap");
    const j = verify.join(" ");
    expect(j).toContain("--ro-bind / /");
    expect(j).toContain(`--tmpfs ${realHome}`);
    expect(j).toContain("--tmpfs /data/home");
    expect(j).toContain("--bind /w/wt /w/wt");
    expect(j).toContain("--bind /w/scratch /w/scratch");
    expect(j).toContain(`--ro-bind ${binDir} ${binDir}`);
    expect(verify).toContain("--unshare-net");
    expect(j).toContain("--chdir /w/wt");
    expect(verify.slice(verify.indexOf("--") + 1)).toEqual(["npm", "test"]);
    // Masks come before the writable binds, so the worktree under a masked dir stays visible.
    expect(verify.indexOf("/data/home")).toBeLessThan(verify.indexOf("/w/wt"));
    expect(bwrapArgv({ ...base, network: true })).not.toContain("--unshare-net");
  });

  it("Fix3 (W2 NEW 1): unsharePid and maskedFiles are opt-in; a build's argv has neither", () => {
    const base = { bwrap: "/usr/bin/bwrap", argv: ["sh", "-c", "x"], cwd: "/w/wt", writable: ["/home/u", "/w/scratch"], masked: ["/home/u/.aws"], network: true };
    const build = bwrapArgv(base);
    expect(build).not.toContain("--unshare-pid");
    expect(build).not.toContain("/dev/null");
    expect(build).toContain("--die-with-parent");
    const shell = bwrapArgv({ ...base, remask: true, unsharePid: true, maskedFiles: ["/home/u/.npmrc", "/home/u/.npmrc", "relative/.netrc"] });
    expect(shell).toContain("--unshare-pid");
    expect(shell).toContain("--die-with-parent");
    const j = shell.join(" ");
    // A file mask is a read-only /dev/null bind AFTER the writable binds (so a root of the home cannot re-expose it), once each.
    expect(j.split("--ro-bind /dev/null /home/u/.npmrc").length - 1).toBe(1);
    expect(shell.lastIndexOf("/home/u/.npmrc")).toBeGreaterThan(shell.indexOf("/home/u"));
    expect(j).not.toContain("relative/.netrc");
    // Every option sits before the command separator.
    expect(shell.indexOf("--unshare-pid")).toBeLessThan(shell.indexOf("--"));
  });

  // bubblewrap is Linux only: the stand-in here is a /bin/sh script.
  it.skipIf(process.platform === "win32")("with bwrap present, setup runs with network and verify without, through bwrap; the mode is on the timeline", async () => {
    // A fake bwrap that records its argv, then runs the command after `--`.
    const log = path.join(fx.root, "bwrap.log");
    const fake = path.join(fx.root, "fake-bwrap.mjs");
    fs.writeFileSync(
      fake,
      `import { spawnSync } from "node:child_process"; import fs from "node:fs";
const a = process.argv.slice(2); fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + "\\n");
const i = a.indexOf("--"); const c = a.indexOf("--chdir");
const r = spawnSync(a[i + 1], a.slice(i + 2), { stdio: "inherit", cwd: c >= 0 ? a[c + 1] : process.cwd() });
process.exit(r.status ?? 1);`,
    );
    const bin = path.join(fx.root, "bwrap");
    fs.writeFileSync(bin, `#!/bin/sh\nexec '${process.execPath}' '${fake}' "$@"\n`, { mode: 0o755 });
    const { build } = await runBuild(rawEngine(() => undefined), { setup: ["node", "-e", "0"] }, { sandbox: () => ({ mode: "bwrap", bwrap: bin }) });
    expect(build.status, build.error).toBe("ready");
    const calls = fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]);
    const setup = calls.find((c) => c.join(" ").includes("node -e 0"))!;
    const verify = calls.find((c) => c.join(" ").includes("ok.txt"))!;
    expect(setup).not.toContain("--unshare-net");
    expect(verify).toContain("--unshare-net");
    expect(verify.join(" ")).toContain(`--tmpfs ${home}`);
    expect(store.timeline(build.id).some((e) => /sandbox: bwrap/i.test(e.message))).toBe(true);
  });
});

/* ------------------------------------------------------------------ M4 */

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function until(fn: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe("M4: shutdown + orphan process groups", () => {
  it("cancelActive() cancels a running build and whenIdle() resolves once it settled", async () => {
    const r = runner(
      rawEngine(async (ctx) => {
        await new Promise<void>((res) => ctx.signal.addEventListener("abort", () => res()));
      }),
    );
    await r.saveProject({ id: "demo", name: "Demo", repoPath: fx.repo, baseBranch: "main", verify: VERIFY_OK_TXT });
    const q = r.queue({ projectId: "demo", title: "t", engine: "raw" });
    const { done } = await r.start(q.id);
    await until(() => store.get(q.id)?.status === "building" || store.get(q.id)?.status === "planning");
    expect(r.cancelActive("the server is shutting down")).toEqual([q.id]);
    expect(await r.whenIdle(5000)).toBe(true);
    const b = await done;
    expect(b.status).toBe("cancelled");
    expect(b.error).toMatch(/shutting down/);
  });

  it("records the running child's process group on build.owner", async () => {
    const pidFile = path.join(fx.root, "verify.pid");
    const verify = ["node", "-e", `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => process.exit(0), 400)`];
    const r = runner(rawEngine(() => undefined));
    await r.saveProject({ id: "demo", name: "Demo", repoPath: fx.repo, baseBranch: "main", verify });
    const q = r.queue({ projectId: "demo", title: "t", engine: "raw" });
    const { done } = await r.start(q.id);
    await until(() => fs.existsSync(pidFile) && store.get(q.id)?.owner?.pgid === Number(fs.readFileSync(pidFile, "utf8")));
    await done;
  });

  // win32: no process groups and no /proc start time; killOrphanGroup returns false there by design.
  it.skipIf(process.platform === "win32")("the boot reaper SIGKILLs the orphaned build's process group", async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
    child.unref();
    const pgid = child.pid!;
    try {
      const b = store.create({ projectId: "demo", title: "t", engine: "raw", baseBranch: "main" });
      store.transition(b.id, "planning", { owner: { pid: 999_999_9, instance: "gone", pgid, ...(procStartTime(pgid) ? { pgidStart: procStartTime(pgid)! } : {}) } });
      const r = runner(rawEngine(() => undefined));
      expect(r.reapOrphans()).toEqual([b.id]);
      await until(() => !alive(pgid));
      expect(store.get(b.id)?.status).toBe("failed");
    } finally {
      if (alive(pgid)) process.kill(-pgid, "SIGKILL");
    }
  });

  // win32: the pid-reuse rule is about POSIX process groups; the cleanup's kill(-pgid) cannot run there.
  it.skipIf(process.platform === "win32")("the reaper leaves a group alone when its leader's start time does not match (pid reuse)", async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
    child.unref();
    const pgid = child.pid!;
    try {
      if (!procStartTime(pgid)) return; // the start-time check is Linux-only
      const b = store.create({ projectId: "demo", title: "t", engine: "raw", baseBranch: "main" });
      store.transition(b.id, "planning", { owner: { pid: 999_999_9, instance: "gone", pgid, pgidStart: "1" } });
      runner(rawEngine(() => undefined)).reapOrphans();
      await new Promise((r) => setTimeout(r, 150));
      expect(alive(pgid)).toBe(true);
    } finally {
      if (alive(pgid)) process.kill(-pgid, "SIGKILL");
    }
  });
});

/* ------------------------------------------------------------------ m1 */

describe("m1: diff output is redacted", () => {
  it("runner.diff() scrubs a live secret and token-shaped strings", async () => {
    const secrets: string[] = [];
    const { runner: r, build } = await runBuild(
      rawEngine((ctx) => fs.writeFileSync(path.join(ctx.worktree, "leak.txt"), "key=provider-key-123456\nanthropic=sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAA\n")),
      {},
      { secrets },
    );
    expect(build.status, build.error).toBe("ready");
    secrets.push("provider-key-123456"); // added AFTER the runner was built: the list is live
    const diff = await r.diff(build.id);
    expect(diff).toContain("leak.txt");
    expect(diff).not.toContain("provider-key-123456");
    expect(diff).not.toContain("sk-ant-api03");
  });
});
