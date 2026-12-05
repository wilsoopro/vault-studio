/**
 * server/providers/cli/mcp-config.test.ts — phase 3 item 8: MCP servers
 * handed to an agent CLI.
 *
 * Claude Code takes `--mcp-config <file> --strict-mcp-config`. The engine and
 * the chat provider write a TEMP file (mode 0600, in a 0700 dir) holding the
 * resolved servers — the only place a clear secret value is ever written
 * outside the 0600 secrets store — and delete it when the run ends. The chat
 * provider passes only the servers whose tools the AGENT is allowed (i.e. the
 * tools runChat advertised), so the per-agent allow list holds for the CLI
 * too. Antigravity / Codex / Kiro use their own MCP config for now: no file, no
 * flag. Driven against the fake claude, which captures the file mid-run.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeFakeBins, FAKE_ENV_PASSTHROUGH, type FakeBins } from "./testing.js";
import { CliProvider } from "./provider.js";
import { CLI_ADAPTERS } from "./adapters.js";
import { createCliEngine } from "./engine.js";
import { claudeMcpConfig, type ResolvedMcpServer } from "./mcp.js";
import { BuildStore } from "../../builds/store.js";
import { BuildRunner } from "../../builds/runner.js";
import { makeFixtureRepo, VERIFY_OK_TXT, type FixtureRepo } from "../../builds/testing.js";
import type { CliId } from "../../../shared/types.js";

const SECRET = "mcp-cli-secret-4d21";
const servers: ResolvedMcpServer[] = [
  { id: "echo", transport: "stdio", command: "node", args: ["server.mjs"], env: { TOKEN: SECRET }, headers: {} },
  { id: "web", transport: "http", url: "https://example.invalid/mcp", args: [], env: {}, headers: { Authorization: `Bearer ${SECRET}` } },
];

let fake: FakeBins;
beforeAll(() => {
  fake = makeFakeBins("vs-climcp-bin-");
});
afterAll(() => fake.cleanup());

interface Capture {
  argv: string[];
  file: string | null;
  mode?: number;
  config?: { mcpServers: Record<string, Record<string, unknown>> };
}

describe("claudeMcpConfig", () => {
  it("maps stdio and http servers to Claude Code's mcpServers shape", () => {
    expect(claudeMcpConfig(servers)).toEqual({
      mcpServers: {
        echo: { command: "node", args: ["server.mjs"], env: { TOKEN: SECRET } },
        web: { type: "http", url: "https://example.invalid/mcp", headers: { Authorization: `Bearer ${SECRET}` } },
      },
    });
  });
});

describe("claude build engine with MCP servers", () => {
  let fx: FixtureRepo;
  let store: BuildStore;
  let buildsDir: string;
  beforeEach(() => {
    fx = makeFixtureRepo("vs-climcp-");
    buildsDir = path.join(fx.root, "home", "builds");
    store = new BuildStore({ dir: buildsDir });
  });
  afterEach(() => fx.cleanup());

  async function build(cli: CliId, mcp: ResolvedMcpServer[]) {
    const engine = createCliEngine(CLI_ADAPTERS[cli], {
      binary: () => fake.bin(cli),
      enabled: () => true,
      baseEnv: fake.env(cli === "claude" ? "mcp-config" : "write-argv"),
      envPassthrough: FAKE_ENV_PASSTHROUGH,
      mcpServers: () => mcp,
    });
    const runner = new BuildRunner({ store, engines: [engine], buildsDir });
    await runner.saveProject({ id: "demo", name: "Demo", repoPath: fx.repo, baseBranch: "main", verify: VERIFY_OK_TXT });
    const q = runner.queue({ projectId: "demo", title: "t", engine: engine.id });
    const b = await (await runner.start(q.id)).done;
    expect(b.status, b.error).toBe("ready");
    return { b, okTxt: fs.readFileSync(path.join(b.worktreePath!, "ok.txt"), "utf8") };
  }

  it("writes a 0600 temp --mcp-config with resolved values, adds --strict-mcp-config, deletes it afterwards", async () => {
    const { b, okTxt } = await build("claude", servers);
    const cap = JSON.parse(okTxt) as Capture;
    expect(cap.file).toBeTruthy();
    // NTFS has no POSIX mode bits: assert 0600 only where the platform reports them.
    if (process.platform !== "win32") expect(cap.mode).toBe(0o600);
    expect(cap.argv).toContain("--strict-mcp-config");
    expect(cap.config!.mcpServers.echo!.env).toEqual({ TOKEN: SECRET });
    // Gone once the run settled, and its private directory too.
    expect(fs.existsSync(cap.file!)).toBe(false);
    expect(fs.existsSync(path.dirname(cap.file!))).toBe(false);
    // The value never reaches the build record or timeline.
    expect(JSON.stringify(store.get(b.id))).not.toContain(SECRET);
    expect(JSON.stringify(store.timeline(b.id))).not.toContain(SECRET);
  });

  it("no servers: no --mcp-config (still --strict-mcp-config, as before)", async () => {
    const cap = JSON.parse((await build("claude", [])).okTxt) as Capture;
    expect(cap.file).toBeNull();
    expect(cap.argv).not.toContain("--mcp-config");
    expect(cap.argv).toContain("--strict-mcp-config");
  });

  it("antigravity uses its own MCP config: no file and no flag", async () => {
    const argv = JSON.parse((await build("antigravity", servers)).okTxt) as string[];
    expect(argv).not.toContain("--mcp-config");
  });
});

describe("claude chat provider with MCP servers", () => {
  let root: string;
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-climcp-chat-")));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  async function chat(tools: string[]): Promise<Capture> {
    const p = new CliProvider(CLI_ADAPTERS.claude, {
      binary: () => fake.bin("claude"),
      cwd: () => root,
      baseEnv: fake.env("mcp-config"),
      envPassthrough: FAKE_ENV_PASSTHROUGH,
      mcpServers: () => servers,
    });
    for await (const _ of p.stream({ messages: [{ role: "user", content: "hi" }], model: "default", tools: tools.map((name) => ({ name, description: "", inputSchema: {} })) })) {
      /* drain */
    }
    return JSON.parse(fs.readFileSync(path.join(root, "ok.txt"), "utf8")) as Capture;
  }

  it("passes only the servers whose tools the agent was offered, then deletes the file", async () => {
    const cap = await chat(["read_file", "mcp__echo__ping"]);
    expect(Object.keys(cap.config!.mcpServers)).toEqual(["echo"]);
    // NTFS has no POSIX mode bits: assert 0600 only where the platform reports them.
    if (process.platform !== "win32") expect(cap.mode).toBe(0o600);
    expect(cap.argv).toContain("--strict-mcp-config");
    expect(fs.existsSync(cap.file!)).toBe(false);
  });

  it("an agent offered no MCP tools gets no --mcp-config", async () => {
    const cap = await chat(["read_file"]);
    expect(cap.file).toBeNull();
    expect(cap.argv).not.toContain("--mcp-config");
  });
});
