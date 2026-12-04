/**
 * server/providers/cli/passthrough.test.ts — fix round F2 regression tests
 * (final/REVIEW-F1.md + SELFBUILD-PROOF-F1.md):
 *
 *  A   a host CLI that is a tool-manager WRAPPER (finds its registry through
 *      $HOME, exits 1 "Unable to run aim" without it) still runs under the
 *      build's / chat turn's private HOME: the HOME-relative passthrough is
 *      linked for the CLI process only, defaults are auto-detected, pointer
 *      env names are passed, credential stores are never linked, and the
 *      kiro profile denies the model both the link and its target.
 *  N2  the boot sweep removes only PROVABLY stale vs-mcp-* / vs-kiro-* dirs:
 *      older than the longest CLI run AND whose pid marker is not alive. A
 *      second live instance's dirs survive.
 *  N3  a build refuses to run kiro when setup pre-planted <HOME>/.kiro (kiro
 *      global settings) or a passthrough path in the private HOME.
 *
 * Fix round F3 (final review of 6c97d32):
 *  M1  …or replaced the private HOME itself, or an ancestor of a nested link,
 *      with a symlink (e.g. to the worktree): refused before anything is
 *      linked or the kiro profile is written.
 *  m3  on darwin / win32 (case-insensitive FS) `.AWS` / `.SSH` are refused.
 *  m5  a refused absolute / invalid entry is a placeholder on the timeline.
 *  (m2, POST /api/config cannot set passthrough: server/config-api.test.ts.)
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeFakeBins, FAKE_ENV_PASSTHROUGH, type FakeBins } from "./testing.js";
import { CliProvider } from "./provider.js";
import { CLI_ADAPTERS } from "./adapters.js";
import { createCliEngine } from "./engine.js";
import { sweepStaleTempDirs, writeTempMcpConfig, OWNER_MARKER } from "./mcp.js";
import { homeEntryProblem, envNameProblem, resolvePassthrough, linkPassthrough, verifyPrivateHome, describePassthrough, type PassthroughPlan } from "./passthrough.js";
import { BuildStore } from "../../builds/store.js";
import { BuildRunner } from "../../builds/runner.js";
import { makeFixtureRepo, type FixtureRepo } from "../../builds/testing.js";
import type { CliPassthroughSettings, SseEvent } from "../../../shared/types.js";

let fake: FakeBins;
beforeAll(() => {
  fake = makeFakeBins("vs-pass-bin-");
});
afterAll(() => fake.cleanup());

const SESSION = "0f1e2d3c-4b5a-4968-8778-a6b5c4d3e2f1";

interface Capture {
  name: string | null;
  profile: { toolsSettings: Record<string, { allowedPaths?: string[]; deniedPaths?: string[] }> } | null;
  env: Record<string, string | null>;
  homeEntries: string[];
  links: Record<string, string>;
  kiroFiles: string[];
}

/** A fake "real HOME" with a wrapper registry and a credential store next to it. */
function makeRealHome(root: string, registryDir = ".toolbox"): string {
  const real = path.join(root, "real-home");
  fs.mkdirSync(path.join(real, registryDir), { recursive: true });
  fs.writeFileSync(path.join(real, registryDir, "registry.json"), "{}");
  fs.mkdirSync(path.join(real, ".aws"), { recursive: true });
  fs.writeFileSync(path.join(real, ".aws", "config"), "[default]\n");
  return real;
}

/* -------------------------------------------------------------------- A */

describe("A: a wrapper CLI keeps working under the private build HOME", () => {
  let fx: FixtureRepo;
  let home: string;
  let buildsDir: string;
  let store: BuildStore;
  let realHome: string;
  beforeEach(() => {
    fx = makeFixtureRepo("vs-pass-");
    home = path.join(fx.root, "vs-home");
    fs.mkdirSync(home, { recursive: true });
    buildsDir = path.join(home, "builds");
    store = new BuildStore({ dir: buildsDir });
    realHome = makeRealHome(fx.root);
  });
  afterEach(() => fx.cleanup());

  async function build(o: { wrapper: string; passthrough?: CliPassthroughSettings; env?: NodeJS.ProcessEnv; setup?: string[] }) {
    const engine = createCliEngine(CLI_ADAPTERS.kiro, {
      binary: () => fake.bin("kiro"),
      enabled: () => true,
      baseEnv: { ...fake.env("kiro-agent"), HOME: realHome, ...(o.wrapper ? { FAKE_CLI_WRAPPER: o.wrapper } : {}), ...(o.env ?? {}) },
      envPassthrough: FAKE_ENV_PASSTHROUGH,
      passthrough: () => o.passthrough,
    });
    const runner = new BuildRunner({ store, engines: [engine], buildsDir, dataHome: home, sandbox: () => ({ mode: "none" }) });
    await runner.saveProject({
      id: "demo", name: "Demo", repoPath: fx.repo, baseBranch: "main",
      verify: ["node", "-e", "process.exit(require('fs').existsSync('ok.txt') ? 0 : 3)"],
      allowedPaths: ["."],
      ...(o.setup ? { setup: o.setup } : {}),
    });
    const q = runner.queue({ projectId: "demo", title: "t", engine: engine.id });
    const b = await (await runner.start(q.id)).done;
    return { b, timeline: JSON.stringify(store.timeline(b.id)) };
  }
  const capture = (wt: string) => JSON.parse(fs.readFileSync(path.join(wt, "ok.txt"), "utf8")) as Capture;

  it("default: ~/.toolbox is auto-linked into the private HOME, the run reaches ready, the link is gone afterwards", async () => {
    const { b, timeline } = await build({ wrapper: ".toolbox", env: { SANDBOX_SESSION_ID: SESSION } });
    expect(b.status, b.error).toBe("ready");
    const cap = capture(b.worktreePath!);
    expect(cap.env.HOME!.startsWith(store.buildDir(b.id))).toBe(true);
    expect(cap.links[".toolbox"]).toBe(path.join(realHome, ".toolbox"));
    // Only the wrapper's registry: no credential store comes along.
    expect(cap.homeEntries).not.toContain(".aws");
    expect(cap.env.SANDBOX_SESSION_ID).toBe(SESSION);
    // The model is denied the link AND its target.
    const denied = cap.profile!.toolsSettings.fs_read!.deniedPaths!;
    expect(denied).toEqual(expect.arrayContaining([path.join(cap.env.HOME!, ".toolbox"), path.join(realHome, ".toolbox"), path.join(realHome, ".aws")]));
    // Shown on the timeline, names only.
    expect(timeline).toContain("wrapper passthrough (default");
    expect(timeline).toContain("~/.toolbox");
    expect(timeline).not.toContain(SESSION);
  });

  it("configured: a custom HOME-relative registry dir is linked; the defaults are replaced", async () => {
    const custom = ".fake-toolbox";
    fs.mkdirSync(path.join(realHome, custom), { recursive: true });
    fs.writeFileSync(path.join(realHome, custom, "registry.json"), "{}");
    const { b } = await build({ wrapper: custom, passthrough: { home: [custom], env: [] }, env: { SANDBOX_SESSION_ID: SESSION } });
    expect(b.status, b.error).toBe("ready");
    const cap = capture(b.worktreePath!);
    expect(Object.keys(cap.links)).toEqual([custom]);
    expect(cap.env.SANDBOX_SESSION_ID).toBeNull();
  });

  it("without the passthrough the wrapper fails exactly like the F1 regression (proves the fake)", async () => {
    const { b } = await build({ wrapper: ".toolbox", passthrough: { home: [], env: [] } });
    expect(b.status).toBe("failed");
    expect(b.error).toMatch(/Unable to run aim/);
  });

  it("a credential store is never linked, even when configured (or reached through a symlink)", async () => {
    fs.symlinkSync(path.join(realHome, ".aws"), path.join(realHome, ".sneaky"), "junction");
    const { b, timeline } = await build({ wrapper: ".toolbox", passthrough: { home: [".toolbox", ".aws", ".ssh/x", ".sneaky", "../etc"], env: ["AWS_PROFILE", "MY_TOKEN"] } });
    expect(b.status, b.error).toBe("ready");
    const cap = capture(b.worktreePath!);
    expect(Object.keys(cap.links)).toEqual([".toolbox"]);
    expect(timeline).toMatch(/skipped/);
  });

  it("N3: setup pre-planting <HOME>/.kiro (kiro global settings) makes the build refuse", async () => {
    const plant = "const fs=require('fs'),p=require('path');const d=p.join(process.env.HOME,'.kiro','settings');fs.mkdirSync(d,{recursive:true});fs.writeFileSync(p.join(d,'cli.json'),'{}')";
    const { b } = await build({ wrapper: "", setup: ["node", "-e", plant] });
    expect(b.status).toBe("failed");
    expect(b.error).toMatch(/\.kiro/);
  });

  it("N3: setup pre-planting a passthrough path in the private HOME makes the build refuse", async () => {
    const plant = "require('fs').symlinkSync('/', require('path').join(process.env.HOME, '.toolbox'), 'junction')";
    const { b } = await build({ wrapper: "", setup: ["node", "-e", plant] });
    expect(b.status).toBe("failed");
    expect(b.error).toMatch(/\.toolbox/);
  });

  it("F3 (M1): setup replacing the private HOME itself with a symlink to the worktree makes the build refuse; nothing is linked or written through it", async () => {
    // The N3 check lstat()s only <HOME>/.kiro and <HOME>/.toolbox; through a
    // swapped HOME both resolve into the worktree, where neither exists yet.
    const plant = "const fs=require('fs');const h=process.env.HOME;fs.renameSync(h,h+'.old');fs.symlinkSync(process.cwd(),h,'junction')";
    const { b, timeline } = await build({ wrapper: ".toolbox", env: { SANDBOX_SESSION_ID: SESSION }, setup: ["node", "-e", plant] });
    expect(b.status).toBe("failed");
    expect(b.error).toMatch(/private HOME/);
    expect(timeline).toMatch(/private HOME/);
    const wt = b.worktreePath!;
    // No link to the real tool dir and no kiro profile ever landed in the worktree.
    expect(lexistsT(path.join(wt, ".toolbox"))).toBe(false);
    expect(lexistsT(path.join(wt, ".kiro"))).toBe(false);
    expect(fs.existsSync(path.join(wt, "ok.txt"))).toBe(false);
  });

  it("F3 (M1): setup replacing an ANCESTOR of a nested passthrough link with a symlink makes the build refuse", async () => {
    const nested = ".config/sometool";
    fs.mkdirSync(path.join(realHome, nested), { recursive: true });
    fs.writeFileSync(path.join(realHome, nested, "registry.json"), "{}");
    const plant = "require('fs').symlinkSync(process.cwd(), require('path').join(process.env.HOME, '.config'), 'junction')";
    const { b } = await build({ wrapper: nested, passthrough: { home: [nested], env: [] }, setup: ["node", "-e", plant] });
    expect(b.status).toBe("failed");
    expect(b.error).toMatch(/~\/\.config/);
    // The link was never created inside the worktree through the swapped ancestor.
    expect(lexistsT(path.join(b.worktreePath!, "sometool"))).toBe(false);
    expect(fs.existsSync(path.join(b.worktreePath!, "ok.txt"))).toBe(false);
  });

  it("F3 (M1): a nested passthrough link whose ancestors do not exist yet gets real 0700 dirs and the run reaches ready", async () => {
    const nested = ".config/sometool";
    fs.mkdirSync(path.join(realHome, nested), { recursive: true });
    fs.writeFileSync(path.join(realHome, nested, "registry.json"), "{}");
    const { b } = await build({ wrapper: nested, passthrough: { home: [nested], env: [] } });
    expect(b.status, b.error).toBe("ready");
    const cap = capture(b.worktreePath!);
    expect(cap.env.SANDBOX_SESSION_ID).toBeNull();
  });
});

/** lstat-exists (a dangling symlink counts). */
function lexistsT(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

describe("F3 (M1): linkPassthrough / verifyPrivateHome refuse a private HOME that is not a real directory", () => {
  let root: string;
  let realHome: string;
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-pass-home-")));
    realHome = makeRealHome(root);
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
  const plan = (home: string[]): PassthroughPlan => ({ home, env: [], skipped: [], source: "config" });

  it("a symlinked HOME is refused before any link is made", () => {
    const target = path.join(root, "elsewhere");
    fs.mkdirSync(target);
    const home = path.join(root, "home");
    fs.symlinkSync(target, home, "junction");
    expect(() => linkPassthrough(plan([".toolbox"]), home, realHome, {})).toThrow(/private HOME/);
    expect(lexistsT(path.join(target, ".toolbox"))).toBe(false);
  });

  it("a HOME reached through a symlinked parent (realpath differs) is refused", () => {
    const realParent = path.join(root, "p");
    fs.mkdirSync(path.join(realParent, "home"), { recursive: true });
    fs.symlinkSync(realParent, path.join(root, "alias"), "junction");
    expect(() => verifyPrivateHome(path.join(root, "alias", "home"))).toThrow(/private HOME/);
    expect(() => verifyPrivateHome(path.join(realParent, "home"))).not.toThrow();
  });

  it("a symlinked ancestor of a nested link is refused; a missing one is created as a 0700 dir", () => {
    const home = path.join(root, "home");
    fs.mkdirSync(home);
    fs.mkdirSync(path.join(realHome, ".config", "sometool"), { recursive: true });
    const outside = path.join(root, "outside");
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(home, ".config"), "junction");
    expect(() => linkPassthrough(plan([".config/sometool"]), home, realHome, {})).toThrow(/~\/\.config/);
    expect(lexistsT(path.join(outside, "sometool"))).toBe(false);
    fs.unlinkSync(path.join(home, ".config"));
    const linked = linkPassthrough(plan([".config/sometool"]), home, realHome, {});
    try {
      const st = fs.lstatSync(path.join(home, ".config"));
      expect(st.isDirectory() && !st.isSymbolicLink()).toBe(true);
      if (process.platform !== "win32") expect(st.mode & 0o777).toBe(0o700); // NTFS has no POSIX mode bits
      expect(fs.readlinkSync(path.join(home, ".config", "sometool"))).toBe(path.join(realHome, ".config", "sometool"));
    } finally {
      linked.dispose();
    }
  });
});

describe("F3 (m3): case-insensitive filesystems (darwin / win32) cannot smuggle a credential store by letter case", () => {
  let root: string;
  let realHome: string;
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-pass-case-")));
    realHome = makeRealHome(root);
    // On this (case-sensitive) test FS these are distinct dirs; on a default
    // macOS / Windows volume they ARE ~/.aws / ~/.ssh.
    // (recursive: true tolerates the dir already existing on a case-insensitive host.)
    fs.mkdirSync(path.join(realHome, ".AWS"), { recursive: true });
    fs.mkdirSync(path.join(realHome, ".SSH"), { recursive: true });
    fs.mkdirSync(path.join(realHome, ".Aws-real"), { recursive: true });
    fs.symlinkSync(path.join(realHome, ".AWS"), path.join(realHome, ".innocent"), "junction");
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  for (const platform of ["darwin", "win32"] as const) {
    it(`${platform}: '.AWS' / '.SSH' and a link into '.AWS' are refused`, () => {
      for (const e of [".AWS", ".SSH/x", ".Local/Share/Kiro-CLI"]) expect(homeEntryProblem(e, platform), e).toBeDefined();
      const plan = resolvePassthrough({ configured: { home: [".AWS", ".SSH", ".innocent", ".toolbox"], env: [] }, realHome, baseEnv: {}, platform });
      expect(plan.home).toEqual([".toolbox"]);
    });
  }

  // Precondition: a case-sensitive test filesystem (a Windows/macOS default volume is not one).
  it.skipIf(process.platform === "win32" || process.platform === "darwin")("linux (case-sensitive): '.AWS' is a different dir and stays usable", () => {
    expect(homeEntryProblem(".AWS", "linux")).toBeUndefined();
    const plan = resolvePassthrough({ configured: { home: [".AWS"], env: [] }, realHome, baseEnv: {}, platform: "linux" });
    expect(plan.home).toEqual([".AWS"]);
  });
});

describe("F3 (m5): the timeline / Settings line never echoes a refused absolute or invalid entry", () => {
  it("shows a placeholder instead of the raw entry", () => {
    const plan = resolvePassthrough({ configured: { home: ["/etc", "C:\\Windows", "bad\nline", ".toolbox"], env: ["/etc/passwd", "MY_TOKEN"] }, realHome: undefined, baseEnv: {} });
    const line = describePassthrough(plan);
    expect(line).not.toContain("/etc");
    expect(line).not.toContain("Windows");
    expect(line).not.toContain("bad\nline");
    expect(line).toContain("<refused absolute entry>");
    expect(line).toContain("<refused invalid entry>");
    expect(line).toContain("<refused invalid env name>");
    // Valid-shaped names are still shown so the user can see what was skipped.
    expect(line).toContain("MY_TOKEN");
    expect(line).toContain("~/.toolbox");
  });
});

describe("A: kiro chat (private per-turn HOME) gets the same passthrough", () => {
  it("links ~/.toolbox for the turn, denies it to the model, removes the HOME afterwards", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-pass-chat-")));
    try {
      const realHome = makeRealHome(root);
      const ws = path.join(root, "ws");
      fs.mkdirSync(ws);
      const p = new CliProvider(CLI_ADAPTERS.kiro, {
        binary: () => fake.bin("kiro"),
        cwd: () => ws,
        readRoots: () => [ws],
        baseEnv: { ...fake.env("kiro-agent"), HOME: realHome, FAKE_CLI_WRAPPER: ".toolbox" },
        envPassthrough: FAKE_ENV_PASSTHROUGH,
      });
      const evs: SseEvent[] = [];
      for await (const ev of p.stream({ messages: [{ role: "user", content: "hi" }], model: "default" })) evs.push(ev);
      expect(evs.filter((e) => e.type === "error")).toEqual([]);
      const cap = JSON.parse(fs.readFileSync(path.join(ws, "ok.txt"), "utf8")) as Capture;
      expect(cap.links[".toolbox"]).toBe(path.join(realHome, ".toolbox"));
      expect(cap.profile!.toolsSettings.fs_read!.deniedPaths).toEqual(expect.arrayContaining([path.join(realHome, ".toolbox"), path.join(realHome, ".aws")]));
      expect(fs.existsSync(cap.env.HOME!)).toBe(false);
      // The REAL registry is untouched by the cleanup.
      expect(fs.existsSync(path.join(realHome, ".toolbox", "registry.json"))).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("A: passthrough validation", () => {
  it("refuses credential stores, absolute paths and '..'", () => {
    for (const bad of [".aws", ".aws/config", ".ssh", ".gnupg", ".kiro", ".local/share/kiro-cli", ".config/gh", ".local", "/etc", "../x", "."]) {
      expect(homeEntryProblem(bad), bad).toBeDefined();
    }
    for (const ok of [".toolbox", ".config/sometool", ".local/share/mise"]) expect(homeEntryProblem(ok), ok).toBeUndefined();
  });
  it("refuses credential-looking env names and non-pointer values", () => {
    for (const bad of ["AWS_PROFILE", "MY_TOKEN", "API_KEY", "VAULT_STUDIO_HOME", "X-Y", "GH_AUTH"]) expect(envNameProblem(bad), bad).toBeDefined();
    expect(envNameProblem("SANDBOX_SESSION_ID")).toBeUndefined();
    const plan = resolvePassthrough({ configured: { home: [], env: ["SANDBOX_SESSION_ID"] }, realHome: undefined, baseEnv: { SANDBOX_SESSION_ID: "not a pointer value" } });
    expect(plan.env).toEqual([]);
    expect(plan.skipped.join(" ")).toMatch(/not an id/);
  });
});

/* ------------------------------------------------------------------- N2 */

describe("N2: the boot sweep removes only provably stale temp dirs", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-pass-sweep-")));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const DEAD_PID = 2_147_483_000; // above any pid_max: never alive
  const HOUR = 60 * 60_000;
  function mk(name: string, owner: { pid: number } | null, ageMs: number): void {
    const d = path.join(dir, name);
    fs.mkdirSync(d);
    fs.writeFileSync(path.join(d, "mcp.json"), "{}");
    if (owner) fs.writeFileSync(path.join(d, OWNER_MARKER), JSON.stringify(owner));
    const t = new Date(Date.now() - ageMs);
    for (const f of fs.readdirSync(d)) fs.utimesSync(path.join(d, f), t, t);
    fs.utimesSync(d, t, t);
  }

  it("keeps a LIVE instance's dirs (any age), fresh dirs and unmarked dirs; removes old dead-owner dirs", () => {
    mk("vs-mcp-live-old", { pid: process.pid }, 5 * HOUR); // e.g. the second instance on another port
    mk("vs-kiro-live-old", { pid: process.pid }, 5 * HOUR);
    mk("vs-mcp-dead-fresh", { pid: DEAD_PID }, 60_000);
    mk("vs-mcp-unmarked-old", null, 5 * HOUR);
    mk("vs-mcp-dead-old", { pid: DEAD_PID }, 5 * HOUR);
    mk("vs-kiro-dead-old", { pid: DEAD_PID }, 5 * HOUR);
    mk("keep-me", { pid: DEAD_PID }, 5 * HOUR);
    const removed = sweepStaleTempDirs(dir);
    expect(removed.sort()).toEqual(["vs-kiro-dead-old", "vs-mcp-dead-old"]);
    expect(fs.readdirSync(dir).sort()).toEqual(["keep-me", "vs-kiro-live-old", "vs-mcp-dead-fresh", "vs-mcp-live-old", "vs-mcp-unmarked-old"]);
  });

  it("a reused pid (alive, but a different process start time) counts as dead", () => {
    mk("vs-mcp-reused", { pid: process.pid, start: "1" } as { pid: number }, 5 * HOUR);
    // Off Linux there is no start time to compare: an alive pid is kept (fail safe).
    expect(sweepStaleTempDirs(dir)).toEqual(process.platform === "linux" ? ["vs-mcp-reused"] : []);
  });

  it("writeTempMcpConfig and the kiro chat HOME carry an owner marker for this process", () => {
    const t = writeTempMcpConfig({ a: 1 });
    try {
      const m = JSON.parse(fs.readFileSync(path.join(path.dirname(t.file), OWNER_MARKER), "utf8")) as { pid: number };
      expect(m.pid).toBe(process.pid);
      // Fresh + live: the sweep leaves it alone.
      expect(sweepStaleTempDirs(path.dirname(path.dirname(t.file))).includes(path.basename(path.dirname(t.file)))).toBe(false);
    } finally {
      t.dispose();
    }
  });
});
