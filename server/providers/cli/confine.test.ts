/**
 * server/providers/cli/confine.test.ts — fix round F1 regression tests for the
 * agent-CLI findings (final/REVIEW.md), against the fake CLIs:
 *
 *  C1  the kiro build engine runs with a per-run agent profile written under
 *      the build's PRIVATE HOME (never in the committed tree): fs_write only
 *      under the worktree's allowedPaths, fs_read only in the worktree, the
 *      data home's settings/secrets files denied, no MCP servers.
 *  M5  kiro CHAT runs with fs_read scoped to the workspace roots and the data
 *      home denied (same mechanism); every CLI event (text — even a secret
 *      split across chunks — tool args, tool results, final text) is redacted
 *      with the LIVE secret list.
 *  M3  the CLI engine child gets the private HOME / XDG / TMPDIR / npm cache,
 *      plus a pointer to its own login (kiro: XDG_DATA_HOME).
 *  M4  killTrackedChildren() stops a running CLI; stale vs-mcp-* / vs-kiro-*
 *      temp dirs owned by this user are swept at boot (F2: only provably
 *      stale ones — old AND a dead owner pid; see passthrough.test.ts N2).
 *  m6  claude chat ALWAYS gets --strict-mcp-config.
 *  m7  a CLI (or verify) that exits normally does not leave its process
 *      group's descendants running.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeFakeBins, FAKE_ENV_PASSTHROUGH, type FakeBins } from "./testing.js";
import { CliProvider, dataHomeDenied } from "./provider.js";
import { resetKiroFormatCache } from "./kiro-home.js";
import { CLI_ADAPTERS } from "./adapters.js";
import { createCliEngine } from "./engine.js";
import { spawnCli } from "./spawn.js";
import { OWNER_MARKER, sweepStaleTempDirs } from "./mcp.js";
import { killTrackedChildren } from "../../builds/children.js";
import { runArgv } from "../../builds/verify.js";
import { BuildStore } from "../../builds/store.js";
import { BuildRunner } from "../../builds/runner.js";
import { makeFixtureRepo, VERIFY_OK_TXT, type FixtureRepo } from "../../builds/testing.js";
import { realTmpdir } from "../../tmp-testing.js";
import type { CliId, SseEvent } from "../../../shared/types.js";

let fake: FakeBins;
beforeAll(() => {
  fake = makeFakeBins("vs-confine-bin-");
});
afterAll(() => fake.cleanup());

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

interface AgentCapture {
  argv: string[];
  name: string | null;
  file: string | null;
  profile: {
    tools: string[];
    allowedTools: string[];
    mcpServers: Record<string, unknown>;
    includeMcpJson: boolean;
    toolsSettings: Record<string, { allowedPaths?: string[]; deniedPaths?: string[] }>;
    permissions?: { rules: { capability: string; match: string[]; effect: string }[] };
  } | null;
  env: Record<string, string | null>;
  appData?: string[];
  storeLink?: string | null;
}

/** A newer kiro-cli release, which reads the rules profile format (./kiro-agent.ts). */
const KIRO_3 = { FAKE_CLI_VERSION: "kiro-cli 3.8.2" };
const fwdSlash = (x: string): string => x.replace(/\\/g, "/");

/* ------------------------------------------------------------- C1 + M3 */

describe("C1: kiro build engine is confined by a per-run agent profile", () => {
  let fx: FixtureRepo;
  let home: string;
  let buildsDir: string;
  let store: BuildStore;
  beforeEach(() => {
    fx = makeFixtureRepo("vs-confine-");
    home = path.join(fx.root, "home");
    fs.mkdirSync(home, { recursive: true });
    buildsDir = path.join(home, "builds");
    store = new BuildStore({ dir: buildsDir });
  });
  afterEach(() => fx.cleanup());

  async function build(cli: CliId, scenario: string, allowedPaths: string[] = ["."], extraEnv: NodeJS.ProcessEnv = {}) {
    const engine = createCliEngine(CLI_ADAPTERS[cli], {
      binary: () => fake.bin(cli),
      enabled: () => true,
      baseEnv: { ...fake.env(scenario), ...extraEnv },
      envPassthrough: FAKE_ENV_PASSTHROUGH,
    });
    const runner = new BuildRunner({ store, engines: [engine], buildsDir, dataHome: home, sandbox: () => ({ mode: "none" }) });
    await runner.saveProject({ id: "demo", name: "Demo", repoPath: fx.repo, baseBranch: "main", verify: ["node", "-e", "process.exit(0)"], allowedPaths });
    const q = runner.queue({ projectId: "demo", title: "t", engine: engine.id });
    const { done } = await runner.start(q.id);
    return done;
  }

  it("passes --agent <profile> whose fs_write/fs_read are scoped to the worktree and whose MCP is empty", async () => {
    const b = await build("kiro", "kiro-agent", ["ok.txt", "src"]);
    expect(b.status, b.error).toBe("ready");
    const wt = b.worktreePath!;
    const cap = JSON.parse(fs.readFileSync(path.join(wt, "ok.txt"), "utf8")) as AgentCapture;
    expect(cap.name).toMatch(/^vs-build-/);
    expect(cap.argv).toEqual(expect.arrayContaining(["--agent", cap.name!]));
    expect(cap.profile).not.toBeNull();
    const p = cap.profile!;
    expect(p.tools.sort()).toEqual(["fs_read", "fs_write"]);
    expect(p.mcpServers).toEqual({});
    expect(p.includeMcpJson).toBe(false);
    const w = p.toolsSettings.fs_write!;
    expect(w.allowedPaths!.length).toBeGreaterThan(0);
    // Compare separator-neutral: on Windows the worktree is `C:\\...` while the globs append `/`.
    const fwd = (x: string): string => x.replace(/\\/g, "/");
    const wtf = fwd(wt);
    for (const a of w.allowedPaths!) expect(fwd(a).startsWith(wtf + "/")).toBe(true);
    expect(w.allowedPaths!.map(fwd)).toEqual(expect.arrayContaining([`${wtf}/ok.txt`, `${wtf}/src/**`]));
    for (const a of p.toolsSettings.fs_read!.allowedPaths!) expect(fwd(a).startsWith(wtf)).toBe(true);
    // The data home's settings/secrets and the worktree's .git are denied outright.
    const denied = [...(w.deniedPaths ?? []), ...(p.toolsSettings.fs_read!.deniedPaths ?? [])];
    expect(denied.map(fwd)).toEqual(expect.arrayContaining([fwd(path.join(home, "config.json")), fwd(path.join(home, "secrets.json")), `${wtf}/.git`]));
    // The profile lives in the PRIVATE HOME (not the committed tree) and is gone afterwards.
    expect(cap.file!.startsWith(store.buildDir(b.id))).toBe(true);
    expect(cap.file!.startsWith(wt)).toBe(false);
    expect(fs.existsSync(cap.file!)).toBe(false);
    expect(fs.existsSync(path.join(wt, ".kiro"))).toBe(false);
  });

  it("kiro-cli 3.x: the build profile is written as permission rules and NO tool is trusted by name", async () => {
    resetKiroFormatCache();
    try {
      const b = await build("kiro", "kiro-agent", ["ok.txt", "src"], KIRO_3);
      expect(b.status, b.error).toBe("ready");
      const wt = b.worktreePath!;
      const wtf = fwdSlash(wt);
      const cap = JSON.parse(fs.readFileSync(path.join(wt, "ok.txt"), "utf8")) as AgentCapture;
      expect(cap.argv).toEqual(expect.arrayContaining(["--agent", cap.name!, "--trust-tools="]));
      expect(cap.argv.some((a) => /^--trust-tools=.+/.test(a))).toBe(false);
      const p = cap.profile!;
      expect(p.tools.sort()).toEqual(["read", "write"]);
      expect(p.toolsSettings).toBeUndefined();
      expect(p.mcpServers).toEqual({});
      expect(p.includeMcpJson).toBe(false);
      const rules = p.permissions!.rules;
      const pick = (capability: string, effect: string): string[] => rules.filter((r) => r.capability === capability && r.effect === effect).flatMap((r) => r.match.map(fwdSlash));
      // Every allow rule stays inside the worktree; none is relative to the working directory.
      for (const m of [...pick("fs_read", "allow"), ...pick("fs_write", "allow")]) expect(m === wtf || m.startsWith(wtf + "/")).toBe(true);
      expect(pick("fs_read", "allow")).toEqual(expect.arrayContaining([wtf, `${wtf}/**`]));
      expect(pick("fs_write", "allow")).toEqual(expect.arrayContaining([`${wtf}/ok.txt`, `${wtf}/src/**`]));
      expect(pick("fs_write", "allow")).not.toContain(`${wtf}/**`);
      // The data home's settings / secrets and the worktree's .git are denied for reads AND writes.
      for (const capability of ["fs_read", "fs_write"]) {
        expect(pick(capability, "deny")).toEqual(expect.arrayContaining([fwdSlash(path.join(home, "config.json")), fwdSlash(path.join(home, "secrets.json")), `${wtf}/.git`, `${wtf}/.kiro/**`]));
      }
      expect(fs.existsSync(cap.file!)).toBe(false);
    } finally {
      resetKiroFormatCache();
    }
  }, 30_000);

  it("M3: the CLI child runs under the build's private HOME / XDG / TMPDIR / npm cache, with kiro's login dir pointed at the real one", async () => {
    const realData = path.join(fx.root, "real-data");
    const b = await build("kiro", "kiro-agent", ["."], { XDG_DATA_HOME: realData });
    expect(b.status, b.error).toBe("ready");
    const cap = JSON.parse(fs.readFileSync(path.join(b.worktreePath!, "ok.txt"), "utf8")) as AgentCapture;
    for (const k of ["HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "TMPDIR", "npm_config_cache"]) {
      expect(cap.env[k]?.startsWith(store.buildDir(b.id)), `${k}=${cap.env[k]}`).toBe(true);
    }
    expect(cap.env.XDG_DATA_HOME).toBe(realData);
  });

  it("C1: a CLI that edits Vault Studio's config.json behind the runner's back fails the build", async () => {
    const cfg = path.join(home, "config.json");
    fs.writeFileSync(cfg, "{}\n");
    const b = await build("claude", "tamper", ["."], { FAKE_CLI_TARGET: cfg });
    expect(b.status).toBe("failed");
    expect(b.error).toMatch(/config\.json/);
  });

  it("M5: a secret in the CLI's text / tool args / tool output never reaches the timeline or summary", async () => {
    const SECRET = "live-secret-value-9f8e7d";
    const engine = createCliEngine(CLI_ADAPTERS.kiro, {
      binary: () => fake.bin("kiro"),
      enabled: () => true,
      baseEnv: { ...fake.env("secret-echo"), FAKE_CLI_PAYLOAD: SECRET },
      envPassthrough: FAKE_ENV_PASSTHROUGH,
      secrets: () => [SECRET],
    });
    const runner = new BuildRunner({ store, engines: [engine], buildsDir, dataHome: home, sandbox: () => ({ mode: "none" }) });
    await runner.saveProject({ id: "demo", name: "Demo", repoPath: fx.repo, baseBranch: "main", verify: VERIFY_OK_TXT });
    const q = runner.queue({ projectId: "demo", title: "t", engine: engine.id });
    const b = await (await runner.start(q.id)).done;
    // No ok.txt is written by this scenario, so the build fails — what matters is what was recorded.
    const all = JSON.stringify(store.get(b.id)) + JSON.stringify(store.timeline(b.id));
    expect(all).not.toContain(SECRET);
    expect(all).toContain("[redacted]");
  });
});

/* ------------------------------------------------------------------ M5 */

describe("M5: kiro chat is confined to the workspace roots and every event is redacted live", () => {
  let root: string;
  let dataHome: string;
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(realTmpdir(), "vs-confine-chat-")));
    dataHome = path.join(root, "vs-home");
    fs.mkdirSync(dataHome);
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  async function streamAll(p: CliProvider): Promise<SseEvent[]> {
    const out: SseEvent[] = [];
    for await (const ev of p.stream({ messages: [{ role: "user", content: "hi" }], model: "default" })) out.push(ev);
    return out;
  }

  it("runs with --agent: fs_read only, allowed = the workspace roots, the data home denied; private HOME removed after", async () => {
    const ws = path.join(root, "ws");
    fs.mkdirSync(ws);
    const p = new CliProvider(CLI_ADAPTERS.kiro, {
      binary: () => fake.bin("kiro"),
      cwd: () => ws,
      readRoots: () => [ws],
      dataHome: () => dataHome,
      baseEnv: fake.env("kiro-agent"),
      envPassthrough: FAKE_ENV_PASSTHROUGH,
    });
    await streamAll(p);
    const cap = JSON.parse(fs.readFileSync(path.join(ws, "ok.txt"), "utf8")) as AgentCapture;
    expect(cap.argv).toEqual(expect.arrayContaining(["--agent", cap.name!, "--trust-tools=fs_read"]));
    const prof = cap.profile!;
    expect(prof.tools).toEqual(["fs_read"]);
    expect(prof.toolsSettings.fs_write).toBeUndefined();
    expect(prof.toolsSettings.fs_read!.allowedPaths).toEqual([ws, `${ws}/**`]);
    expect(prof.toolsSettings.fs_read!.deniedPaths).toEqual(expect.arrayContaining([dataHome, `${dataHome}/**`]));
    expect(cap.env.HOME).not.toBe(os.homedir());
    expect(path.basename(path.dirname(cap.file!))).toBe("agents");
    expect(fs.existsSync(cap.env.HOME!)).toBe(false);
  });

  it("kiro-cli 3.x: chat runs on permission rules with NOTHING trusted by name (fs_read by name would open every file)", async () => {
    const ws = path.join(root, "ws");
    fs.mkdirSync(ws);
    // A stand-in for kiro's Windows sign-in store, with one file that must survive the run.
    const local = path.join(root, "local-appdata");
    fs.mkdirSync(path.join(local, "Kiro-Cli"), { recursive: true });
    fs.writeFileSync(path.join(local, "Kiro-Cli", "login.db"), "keep");
    resetKiroFormatCache();
    try {
      const p = new CliProvider(CLI_ADAPTERS.kiro, {
        binary: () => fake.bin("kiro"),
        cwd: () => ws,
        readRoots: () => [ws],
        dataHome: () => dataHome,
        baseEnv: { ...fake.env("kiro-agent"), ...KIRO_3, LOCALAPPDATA: local },
        envPassthrough: FAKE_ENV_PASSTHROUGH,
      });
      await streamAll(p);
      const cap = JSON.parse(fs.readFileSync(path.join(ws, "ok.txt"), "utf8")) as AgentCapture;
      expect(cap.argv).toEqual(expect.arrayContaining(["--agent", cap.name!, "--trust-tools="]));
      expect(cap.argv.some((a) => /^--trust-tools=.+/.test(a))).toBe(false);
      const prof = cap.profile!;
      expect(prof.tools).toEqual(["read"]);
      expect(prof.toolsSettings).toBeUndefined();
      const rules = prof.permissions!.rules;
      expect(rules.every((r) => r.capability === "fs_read")).toBe(true);
      const allow = rules.filter((r) => r.effect === "allow").flatMap((r) => r.match);
      const deny = rules.filter((r) => r.effect === "deny").flatMap((r) => r.match);
      // Exactly the workspace root (both slash spellings on Windows), and no working-directory rule.
      expect([...new Set(allow.map(fwdSlash))].sort()).toEqual([fwdSlash(ws), `${fwdSlash(ws)}/**`].sort());
      expect(deny.map(fwdSlash)).toEqual(expect.arrayContaining([fwdSlash(dataHome), `${fwdSlash(dataHome)}/**`]));
      if (process.platform === "win32") {
        // The private HOME held the profile folders and a link to the sign-in store; both spellings of the store are denied.
        expect(cap.appData).toEqual(["Roaming", "Local"]);
        const store = fs.realpathSync.native(path.join(local, "Kiro-Cli"));
        expect(fs.realpathSync.native(cap.storeLink!)).toBe(store);
        expect(deny.map(fwdSlash)).toEqual(expect.arrayContaining([`${fwdSlash(store)}/**`, `${fwdSlash(path.join(cap.env.HOME!, "AppData", "Local", "Kiro-Cli"))}/**`]));
      }
      // The private HOME is gone; the store it linked is untouched.
      expect(fs.existsSync(cap.env.HOME!)).toBe(false);
      expect(fs.readFileSync(path.join(local, "Kiro-Cli", "login.db"), "utf8")).toBe("keep");
    } finally {
      resetKiroFormatCache();
    }
  });

  it("a workspace folder INSIDE the data home stays readable on the rules format, with the data home's own files still denied", () => {
    const ws = path.join(dataHome, "workspace");
    fs.mkdirSync(ws);
    const narrow = dataHomeDenied(dataHome, [ws], "rules", "/u");
    expect(narrow).not.toContain(dataHome);
    expect(narrow).toEqual(expect.arrayContaining([path.join(dataHome, "config.json"), path.join(dataHome, "secrets.json"), path.join(dataHome, "token"), path.join("/u", ".ssh")]));
    // Whole-folder deny, as before: the old format, a root that IS or CONTAINS the data home, or no overlap at all.
    const outside = path.join(root, "elsewhere");
    fs.mkdirSync(outside);
    for (const [roots, format] of [[[ws], "legacy"], [[dataHome], "rules"], [[root], "rules"], [[ws, root], "rules"], [[outside], "rules"], [[], "rules"]] as const) {
      const d = dataHomeDenied(dataHome, roots, format, "/u");
      expect(d, `${format} ${roots.join(",")}`).toContain(dataHome);
      expect(d).toContain(path.join("/u", ".ssh"));
    }
    expect(dataHomeDenied(undefined, [ws], "rules", "/u")).toContain(path.join("/u", ".ssh"));
  });

  it("only the app's own workspace folder is opened up: every other store in the data home is denied by name, and any other inside root keeps the whole-home deny", () => {
    const ws = path.join(dataHome, "workspace");
    const chats = path.join(dataHome, "sessions");
    fs.mkdirSync(path.join(ws, "project"), { recursive: true });
    fs.mkdirSync(chats);
    fs.writeFileSync(path.join(dataHome, "something-new.log"), "x");
    for (const roots of [[ws], [path.join(ws, "project")]]) {
      const narrow = dataHomeDenied(dataHome, roots, "rules", "/u");
      expect(narrow).not.toContain(dataHome);
      expect(narrow.some((p) => p === ws || p.startsWith(ws + path.sep))).toBe(false);
      // What is in the folder now (known to the app or not), and stores the app has not created yet.
      expect(narrow).toEqual(expect.arrayContaining([chats, path.join(dataHome, "something-new.log"), path.join(dataHome, "briefs"), path.join(dataHome, "audit.log"), path.join(dataHome, "builds"), path.join(dataHome, "config.json")]));
    }
    // A root on the saved chats (alone or beside the workspace) is never opened up.
    for (const roots of [[chats], [ws, chats], [path.join(dataHome, "briefs")]]) {
      expect(dataHomeDenied(dataHome, roots, "rules", "/u"), roots.join(",")).toContain(dataHome);
    }
    // Nor is a "workspace" that is really a link to another store.
    fs.rmSync(ws, { recursive: true, force: true });
    fs.symlinkSync(chats, ws, "junction");
    expect(dataHomeDenied(dataHome, [ws], "rules", "/u")).toContain(dataHome);
    fs.unlinkSync(ws);
  });

  it("redacts text (even split across chunks), tool args, tool results with the LIVE secret list", async () => {
    const live: string[] = [];
    const SECRET = "chat-secret-abcdef123456";
    const p = new CliProvider(CLI_ADAPTERS.kiro, {
      binary: () => fake.bin("kiro"),
      cwd: () => root,
      baseEnv: { ...fake.env("secret-echo"), FAKE_CLI_PAYLOAD: SECRET },
      envPassthrough: FAKE_ENV_PASSTHROUGH,
      secrets: () => live,
    });
    live.push(SECRET); // set after construction: the provider must read it per turn
    const evs = await streamAll(p);
    const json = JSON.stringify(evs);
    expect(json).not.toContain(SECRET);
    expect(json).not.toContain(SECRET.slice(0, 12));
    const text = evs.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("");
    expect(text).toContain("the key is [redacted] and more text");
    expect(evs.some((e) => e.type === "tool_call" && JSON.stringify(e.args).includes("[redacted]"))).toBe(true);
    expect(evs.some((e) => e.type === "tool_result" && String(e.result).includes("[redacted]"))).toBe(true);
  });

  it("redacts token-shaped strings with no configured secret (pattern rules)", async () => {
    const TOKEN = "ghp_" + "A".repeat(36);
    const p = new CliProvider(CLI_ADAPTERS.kiro, {
      binary: () => fake.bin("kiro"),
      cwd: () => root,
      baseEnv: { ...fake.env("secret-echo"), FAKE_CLI_PAYLOAD: TOKEN },
      envPassthrough: FAKE_ENV_PASSTHROUGH,
    });
    expect(JSON.stringify(await streamAll(p))).not.toContain(TOKEN);
  });
});

/* ------------------------------------------------------------------ m6 */

describe("m6: claude chat always runs with --strict-mcp-config", () => {
  it("even when the agent was offered no MCP tools", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(realTmpdir(), "vs-confine-m6-")));
    try {
      const p = new CliProvider(CLI_ADAPTERS.claude, {
        binary: () => fake.bin("claude"),
        cwd: () => root,
        baseEnv: fake.env("write-argv"),
        envPassthrough: FAKE_ENV_PASSTHROUGH,
      });
      for await (const _ of p.stream({ messages: [{ role: "user", content: "hi" }], model: "default" })) {
        /* drain */
      }
      const argv = JSON.parse(fs.readFileSync(path.join(root, "ok.txt"), "utf8")) as string[];
      expect(argv).toContain("--strict-mcp-config");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

/* ------------------------------------------------------------- m7 + M4 */

describe("m7 / M4: process groups never outlive a run", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(realTmpdir(), "vs-confine-pg-")));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("m7: spawnCli kills the group when the CLI exits normally (no orphaned grandchild)", async () => {
    const exit = await spawnCli({ argv: [fake.bin("kiro"), "chat"], cwd: dir, timeoutMs: 10_000, baseEnv: fake.env("orphan-grandchild"), envPassthrough: FAKE_ENV_PASSTHROUGH });
    expect(exit.exitCode).toBe(0);
    const pid = Number(fs.readFileSync(path.join(dir, "grandchild.pid"), "utf8"));
    await until(() => !alive(pid));
  });

  it("m7: runArgv (verify/setup) kills the group when the command exits normally", async () => {
    const pidFile = path.join(dir, "gc.pid");
    const r = await runArgv({
      argv: ["node", "-e", `const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});require('fs').writeFileSync(${JSON.stringify(pidFile)},String(c.pid));process.exit(0)`],
      cwd: dir,
      timeoutMs: 10_000,
    });
    expect(r.ok).toBe(true);
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    await until(() => !alive(pid));
  });

  it("M4: killTrackedChildren() stops a running CLI (shutdown path)", async () => {
    const started = Date.now();
    const run = spawnCli({ argv: [fake.bin("antigravity"), "-p", "hi"], cwd: dir, timeoutMs: 60_000, baseEnv: fake.env("hang"), envPassthrough: FAKE_ENV_PASSTHROUGH });
    await new Promise((r) => setTimeout(r, 300));
    expect(killTrackedChildren("SIGKILL")).toBeGreaterThan(0);
    const exit = await run;
    expect(exit.ok).toBe(false);
    expect(Date.now() - started).toBeLessThan(20_000);
  });

  it("M4: the boot sweep removes this user's stale vs-mcp-* / vs-kiro-* dirs and nothing else", () => {
    // F2 (N2): "stale" = older than the longest CLI run AND a dead owner pid.
    const old = new Date(Date.now() - 2 * 60 * 60_000);
    for (const n of ["vs-mcp-abc", "vs-kiro-def", "keep-me", "vs-other-1"]) {
      fs.mkdirSync(path.join(dir, n));
      fs.writeFileSync(path.join(dir, n, "mcp.json"), "{}");
      fs.writeFileSync(path.join(dir, n, OWNER_MARKER), JSON.stringify({ pid: 2_147_483_000 }));
      fs.utimesSync(path.join(dir, n, OWNER_MARKER), old, old);
      fs.utimesSync(path.join(dir, n), old, old);
    }
    fs.writeFileSync(path.join(dir, "vs-mcp-file"), "not a dir");
    const removed = sweepStaleTempDirs(dir);
    expect(removed.sort()).toEqual(["vs-kiro-def", "vs-mcp-abc"]);
    expect(fs.readdirSync(dir).sort()).toEqual(["keep-me", "vs-mcp-file", "vs-other-1"]);
  });
});
