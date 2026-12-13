/**
 * server/providers/cli/own-config.test.ts — W1-B: the OPT-IN "Use my own
 * agents & plugins" (cliTools.<id>.useOwnConfig), run end to end against the
 * fake CLIs (the shared `kiro-agent` capture scenario records argv, HOME and
 * the agent file the CLI would load, for any of the four fakes):
 *
 *  - kiro chat ON: the user's agent (`--agent <name>` from the REAL HOME's
 *    ~/.kiro/agents), no generated vs-chat-* profile, the real HOME, the
 *    wrapper's pointer env still passed; OFF stays the confined private HOME.
 *  - claude chat ON: real HOME, no --strict-mcp-config, no app MCP file.
 *  - claude build ON: real HOME / XDG config (so ~/.claude plugins load),
 *    acceptEdits + no git push / remote kept, private TMPDIR kept.
 *  - kiro build ON: IGNORED — still the confined vs-build-* profile.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeFakeBins, FAKE_ENV_PASSTHROUGH, type FakeBins } from "./testing.js";
import { CliProvider } from "./provider.js";
import { CLI_ADAPTERS } from "./adapters.js";
import { createCliEngine } from "./engine.js";
import { BuildStore } from "../../builds/store.js";
import { BuildRunner } from "../../builds/runner.js";
import { makeFixtureRepo, type FixtureRepo } from "../../builds/testing.js";
import type { CliId, SseEvent } from "../../../shared/types.js";

interface Capture {
  argv: string[];
  name: string | null;
  file: string | null;
  profile: Record<string, unknown> | null;
  env: Record<string, string | null>;
}

const SESSION = "0f0e0d0c-0b0a-4908-8706-abcdefabcdef";
let fake: FakeBins;
beforeAll(() => {
  fake = makeFakeBins("vs-owncfg-bin-");
});
afterAll(() => fake.cleanup());

describe("W1-B own config: chat", () => {
  let root: string;
  let realHome: string;
  let ws: string;
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-owncfg-")));
    realHome = path.join(root, "home");
    ws = path.join(root, "ws");
    fs.mkdirSync(path.join(realHome, ".kiro", "agents"), { recursive: true });
    fs.mkdirSync(ws);
    fs.writeFileSync(path.join(realHome, ".kiro", "agents", "my-agent.json"), JSON.stringify({ name: "my-agent", tools: ["*"] }));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  function provider(cli: CliId, own: boolean, agent?: string) {
    return new CliProvider(CLI_ADAPTERS[cli], {
      binary: () => fake.bin(cli),
      cwd: () => ws,
      readRoots: () => [ws],
      dataHome: () => path.join(root, "vs-home"),
      baseEnv: { ...fake.env("kiro-agent"), HOME: realHome, SANDBOX_SESSION_ID: SESSION },
      envPassthrough: FAKE_ENV_PASSTHROUGH,
      ownConfig: () => own,
      agentName: () => agent,
      mcpServers: () => [{ id: "srv", transport: "stdio", command: "node", args: [], env: {}, headers: {} }],
    });
  }
  async function run(p: CliProvider): Promise<{ evs: SseEvent[]; cap: Capture }> {
    const evs: SseEvent[] = [];
    // An MCP tool is advertised, so a confined claude run WOULD get an --mcp-config file.
    for await (const ev of p.stream({ messages: [{ role: "user", content: "hi" }], model: "default", tools: [{ name: "mcp__srv__x", description: "", inputSchema: {} }] })) evs.push(ev);
    return { evs, cap: JSON.parse(fs.readFileSync(path.join(ws, "ok.txt"), "utf8")) as Capture };
  }

  it("kiro ON: --agent <the user's agent>, its real ~/.kiro file, the real HOME, no generated profile; pointer env kept", async () => {
    const { evs, cap } = await run(provider("kiro", true, "my-agent"));
    expect(evs.some((e) => e.type === "error"), JSON.stringify(evs)).toBe(false);
    expect(cap.argv).toEqual(["chat", "--no-interactive", "--output-format", "stream-json", "--agent", "my-agent", "--trust-tools=fs_read", "--", "hi"]);
    expect(cap.env.HOME).toBe(realHome);
    expect(cap.file).toBe(path.join(realHome, ".kiro", "agents", "my-agent.json"));
    expect(cap.profile).toEqual({ name: "my-agent", tools: ["*"] });
    expect(cap.env.SANDBOX_SESSION_ID).toBe(SESSION);
    // Nothing was generated into the user's real agents dir.
    expect(fs.readdirSync(path.join(realHome, ".kiro", "agents"))).toEqual(["my-agent.json"]);
  });

  it("kiro ON with no agent chosen: no --agent (kiro's own default agent)", async () => {
    const { cap } = await run(provider("kiro", true));
    expect(cap.argv).not.toContain("--agent");
    expect(cap.env.HOME).toBe(realHome);
  });

  it("kiro OFF: unchanged — a generated vs-chat-* profile under a private HOME, removed afterwards", async () => {
    const { cap } = await run(provider("kiro", false, "my-agent"));
    expect(cap.name).toMatch(/^vs-chat-[0-9a-f]+$/);
    expect(cap.env.HOME).not.toBe(realHome);
    expect(fs.existsSync(cap.env.HOME!)).toBe(false);
  });

  it("claude ON: real HOME, no --strict-mcp-config, no --mcp-config; OFF keeps both", async () => {
    const on = await run(provider("claude", true));
    expect(on.cap.env.HOME).toBe(realHome);
    expect(on.cap.argv).not.toContain("--strict-mcp-config");
    expect(on.cap.argv).not.toContain("--mcp-config");
    fs.rmSync(path.join(ws, "ok.txt"));
    const off = await run(provider("claude", false));
    expect(off.cap.argv).toEqual(expect.arrayContaining(["--strict-mcp-config", "--mcp-config"]));
  });
});

describe("W1-B own config: builds", () => {
  let fx: FixtureRepo;
  let home: string;
  let realHome: string;
  let store: BuildStore;
  let buildsDir: string;
  beforeEach(() => {
    fx = makeFixtureRepo("vs-owncfg-build-");
    home = path.join(fx.root, "home");
    realHome = path.join(fx.root, "realhome");
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(realHome, { recursive: true });
    buildsDir = path.join(home, "builds");
    store = new BuildStore({ dir: buildsDir });
  });
  afterEach(() => fx.cleanup());

  // `xdgConfig` is the user's own XDG_CONFIG_HOME for this run: a path, or
  // undefined for "not set". It is always set here explicitly, so the result
  // never depends on the machine running the tests (a CI runner has one set).
  async function build(cli: CliId, own: boolean, xdgConfig?: string) {
    const baseEnv: NodeJS.ProcessEnv = { ...fake.env("kiro-agent"), HOME: realHome };
    delete baseEnv["XDG_CONFIG_HOME"];
    if (xdgConfig !== undefined) baseEnv["XDG_CONFIG_HOME"] = xdgConfig;
    const engine = createCliEngine(CLI_ADAPTERS[cli], {
      binary: () => fake.bin(cli),
      enabled: () => true,
      baseEnv,
      envPassthrough: FAKE_ENV_PASSTHROUGH,
      ownConfig: () => own,
    });
    const runner = new BuildRunner({ store, engines: [engine], buildsDir, dataHome: home, sandbox: () => ({ mode: "none" }) });
    await runner.saveProject({ id: "demo", name: "Demo", repoPath: fx.repo, baseBranch: "main", verify: ["node", "-e", "process.exit(0)"], allowedPaths: ["."] });
    const q = runner.queue({ projectId: "demo", title: "t", engine: engine.id });
    const { done } = await runner.start(q.id);
    const b = await done;
    expect(b.status, b.error).toBe("ready");
    return { b, timeline: JSON.stringify(store.timeline(b.id)), cap: JSON.parse(fs.readFileSync(path.join(b.worktreePath!, "ok.txt"), "utf8")) as Capture };
  }

  it("claude ON: the real HOME and no strict MCP; acceptEdits + no git push / remote kept; private TMPDIR kept", async () => {
    const { cap, timeline } = await build("claude", true);
    expect(cap.env.HOME).toBe(realHome);
    expect(cap.env.XDG_CONFIG_HOME).toBeNull();
    expect(cap.env.TMPDIR).not.toBeNull();
    expect(cap.env.TMPDIR!.startsWith(realHome)).toBe(false);
    expect(cap.argv).not.toContain("--strict-mcp-config");
    expect(cap.argv).toEqual(expect.arrayContaining(["--permission-mode", "acceptEdits", "--disallowedTools", "Bash(git push:*)", "Bash(git remote:*)"]));
    expect(timeline).toMatch(/uses your own config/);
  });

  it("claude ON: the user's own XDG_CONFIG_HOME is passed through, not the build's private one", async () => {
    const own = path.join(realHome, "my-xdg-config");
    const { cap } = await build("claude", true, own);
    expect(cap.env.HOME).toBe(realHome);
    expect(cap.env.XDG_CONFIG_HOME).toBe(own);
  });

  it("claude OFF: a private XDG_CONFIG_HOME, never the user's own", async () => {
    const own = path.join(realHome, "my-xdg-config");
    const { cap } = await build("claude", false, own);
    expect(cap.env.XDG_CONFIG_HOME).not.toBeNull();
    expect(cap.env.XDG_CONFIG_HOME).not.toBe(own);
    expect(cap.env.XDG_CONFIG_HOME!.startsWith(realHome)).toBe(false);
  });

  it("claude OFF: unchanged — private HOME, --strict-mcp-config", async () => {
    const { cap } = await build("claude", false);
    expect(cap.env.HOME).not.toBe(realHome);
    expect(cap.argv).toContain("--strict-mcp-config");
  });

  it("kiro ON: ignored for builds — still a vs-build-* profile under the private HOME", async () => {
    const { cap, timeline } = await build("kiro", true);
    expect(cap.name).toMatch(/^vs-build-/);
    expect(cap.env.HOME).not.toBe(realHome);
    expect(timeline).toMatch(/applies to chat only/);
  });
});
