/**
 * server/providers/cli/provider.test.ts — an agent CLI as a CHAT provider,
 * driven against the fake CLIs. Proves the stream mapping (text deltas, the
 * CLI's own tool runs as EXTERNAL tool_call + tool_result, token usage when
 * reported), error / non-zero exit / timeout / abort handling, the flattened
 * prompt, and — through the real runChat orchestrator — that an external tool
 * call is shown read-only and NEVER executed by the app (even when its name
 * collides with one of the app's own tools), with no approval prompt.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeFakeBins, FAKE_ENV_PASSTHROUGH, type FakeBins } from "./testing.js";
import { CliProvider, chatPrompt, chatPromptFitting, resetCliModelCache, windowsArgLength, windowsCommandLineLength, WINDOWS_COMMAND_LINE_MAX } from "./provider.js";
import { CLI_ADAPTERS } from "./adapters.js";
import type { CliId, SseEvent } from "../../../shared/types.js";
import { runChat } from "../../sse.js";
import { createDefaultRegistry } from "../../tools/builtins/index.js";
import { Sandbox } from "../../tools/sandbox.js";
import { ApprovalEngine, YoloController } from "../../approval/engine.js";
import { BUILTIN_AGENTS } from "../../agents/loader.js";

let fake: FakeBins;
let root: string;
beforeAll(() => {
  fake = makeFakeBins();
});
afterAll(() => fake.cleanup());
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-cliprov-")));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function provider(cli: CliId, scenario?: string, extra: { timeoutMs?: number } = {}) {
  return new CliProvider(CLI_ADAPTERS[cli], {
    binary: () => fake.bin(cli),
    cwd: () => root,
    baseEnv: fake.env(scenario),
    envPassthrough: FAKE_ENV_PASSTHROUGH,
    ...extra,
  });
}

async function streamAll(p: CliProvider, content = "hi", signal?: AbortSignal): Promise<SseEvent[]> {
  const out: SseEvent[] = [];
  for await (const ev of p.stream({ messages: [{ role: "user", content }], model: "default", ...(signal ? { signal } : {}) })) out.push(ev);
  return out;
}

describe("CliProvider", () => {
  it("lists 'default' first, then Claude Code's model aliases (no process spawned)", async () => {
    const p = provider("claude");
    expect(p.name).toBe("cli:claude");
    const models = await p.listModels();
    expect(models[0]!.id).toBe("default");
    // Claude Code's own aliases, which it resolves to the newest model for the account.
    expect(models.map((m) => m.id)).toEqual(["default", "opus", "sonnet", "haiku", "fable"]);
    expect(models.find((m) => m.id === "fable")?.description).toMatch(/usage credits/);
  });

  it("lists kiro's real models after the default, and remembers them instead of asking the CLI again", async () => {
    resetCliModelCache();
    const make = (env: NodeJS.ProcessEnv) => new CliProvider(CLI_ADAPTERS.kiro, { binary: () => fake.bin("kiro"), cwd: () => root, baseEnv: env, envPassthrough: FAKE_ENV_PASSTHROUGH });
    // Signed out: the listing fails, only the default is offered, and nothing is remembered.
    expect((await make(fake.env(undefined, "logged-out")).listModels()).map((m) => m.id)).toEqual(["default"]);
    const first = await make(fake.env()).listModels();
    expect(first.map((m) => m.id)).toEqual(["default", "auto", "fixture-large"]);
    // kiro's description, context window and credit rate arrive as data; the label is the name alone.
    expect(first[2]).toEqual({ id: "fixture-large", label: "fixture-large", provider: "cli:kiro", description: "A large fixture model", contextWindow: 1000000, creditMultiplier: 2 });
    expect(first[0]).toMatchObject({ id: "default", isDefault: true });
    // The fake would now answer with a different list; a remembered list is served without a new run.
    const changed = { ...fake.env(), FAKE_CLI_PAYLOAD: "fixture-other" };
    expect((await make(changed).listModels()).map((m) => m.id)).toEqual(["default", "auto", "fixture-large"]);
    resetCliModelCache();
    expect((await make(changed).listModels()).map((m) => m.id)).toEqual(["default", "fixture-other"]);
    // A different account (another home folder) is asked for its own list, never served this one.
    const otherHome = { ...fake.env(), HOME: path.join(root, "someone-else"), USERPROFILE: path.join(root, "someone-else") };
    expect((await make(otherHome).listModels()).map((m) => m.id)).toEqual(["default", "auto", "fixture-large"]);
    resetCliModelCache();
  }, 60_000);

  it("says how a kiro list was read: live, then cached, and signed out with kiro's own sign-in hint", async () => {
    resetCliModelCache();
    const make = (env: NodeJS.ProcessEnv) => new CliProvider(CLI_ADAPTERS.kiro, { binary: () => fake.bin("kiro"), cwd: () => root, baseEnv: env, envPassthrough: FAKE_ENV_PASSTHROUGH });
    // Signed out: the listing fails and kiro's own login probe says why.
    const out = await make(fake.env(undefined, "logged-out")).listModelsDetailed();
    expect(out.status).toBe("signed-out");
    expect(out.detail).toBe("Kiro CLI is not signed in. Run `kiro-cli login` in your own terminal.");
    expect(out.command).toBe("kiro-cli login");
    expect(out.models.map((m) => m.id)).toEqual(["default"]);
    const live = await make(fake.env()).listModelsDetailed();
    expect(live.status).toBe("live");
    expect(live.detail).toBeUndefined();
    expect(live.fetchedAt).toBeGreaterThan(0);
    const again = await make(fake.env()).listModelsDetailed();
    expect(again.status).toBe("cached");
    expect(again.fetchedAt).toBe(live.fetchedAt);
    resetCliModelCache();
  }, 60_000);

  it("a missing program is said, never shown as a one-model list, and nothing is spawned", async () => {
    const missing = new CliProvider(CLI_ADAPTERS.kiro, { binary: () => path.join(root, "no-such-kiro"), cwd: () => root, baseEnv: fake.env(), envPassthrough: FAKE_ENV_PASSTHROUGH });
    const out = await missing.listModelsDetailed();
    expect(out.status).toBe("fallback");
    expect(out.detail).toMatch(/^Kiro CLI is not installed\. Install the Kiro CLI/);
    expect(out.models.map((m) => m.id)).toEqual(["default"]);
  });

  it("maps claude stream-json to text, external tool cards and usage", async () => {
    const evs = await streamAll(provider("claude"));
    const text = evs.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("");
    expect(text).toBe("Reading the README.\n\npong");
    expect(evs).toContainEqual({ type: "tool_call", id: "toolu_1", name: "Read", args: { file_path: "README.md" }, external: true });
    expect(evs).toContainEqual({ type: "tool_result", id: "toolu_1", result: "# fixture", isError: false });
    expect(evs).toContainEqual({ type: "token_usage", in: 120, out: 7, costUsd: 0.0012 });
    expect(evs.some((e) => e.type === "error")).toBe(false);
  });

  it("streams the REAL kiro sample replay", async () => {
    const evs = await streamAll(provider("kiro", "tool"));
    expect(evs.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("")).toBe("hello-fixture");
    expect(evs.some((e) => e.type === "tool_call" && e.external === true && e.name === "read")).toBe(true);
  });

  it("surfaces exactly one error for a CLI error event, a non-zero exit, and a timeout", async () => {
    for (const cli of ["claude", "antigravity", "codex", "kiro"] as const) {
      const errs = (await streamAll(provider(cli, "error"))).filter((e) => e.type === "error");
      expect(errs, cli).toHaveLength(1);
    }
    const exit3 = (await streamAll(provider("codex", "exit3"))).filter((e) => e.type === "error");
    expect(exit3).toHaveLength(1);
    expect((exit3[0] as { message: string }).message).toMatch(/exited with code 3/);
    const hung = (await streamAll(provider("antigravity", "hang", { timeoutMs: 600 }))).filter((e) => e.type === "error");
    expect(hung).toHaveLength(1);
    expect((hung[0] as { message: string }).message).toMatch(/timed out/);
  }, 30_000);

  it("ends quietly and promptly on abort (Stop button)", async () => {
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 300);
    const started = Date.now();
    const evs = await streamAll(provider("kiro", "hang"), "hi", ctl.signal);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(evs.some((e) => e.type === "error")).toBe(false);
  }, 15_000);

  it("reports a missing binary as an error with the install hint, never a throw", async () => {
    const p = new CliProvider(CLI_ADAPTERS.antigravity, { binary: () => path.join(root, "missing-antigravity"), cwd: () => root });
    const errs = (await streamAll(p)).filter((e) => e.type === "error");
    expect(errs).toHaveLength(1);
    expect((errs[0] as { message: string }).message).toMatch(/not installed|could not start/i);
  });
});

describe("chatPrompt", () => {
  it("passes a lone user message through and flattens history + system otherwise", () => {
    expect(chatPrompt(undefined, [{ role: "user", content: "hello" }])).toBe("hello");
    // A prompt can never start with "-" (it would read as a CLI flag).
    expect(chatPrompt(undefined, [{ role: "user", content: "--help me" }]).startsWith("-")).toBe(false);
    const p = chatPrompt("Be terse.", [
      { role: "user", content: "first" },
      { role: "assistant", content: "answer one" },
      { role: "user", content: "second" },
    ]);
    expect(p).toContain("Be terse.");
    expect(p.indexOf("first")).toBeLessThan(p.indexOf("answer one"));
    expect(p.indexOf("answer one")).toBeLessThan(p.indexOf("User: second"));
    expect(p.trimEnd().endsWith("Reply to the last User message.")).toBe(true);
  });

  it("drops the oldest turns to stay under the argv budget", () => {
    const big = "x".repeat(40_000);
    const msgs = [
      { role: "user" as const, content: `OLDEST ${big}` },
      { role: "assistant" as const, content: big },
      { role: "user" as const, content: big },
      { role: "user" as const, content: "LATEST" },
    ];
    const p = chatPrompt(undefined, msgs, 100_000);
    expect(p.length).toBeLessThanOrEqual(100_000);
    expect(p).toContain("LATEST");
    expect(p).not.toContain("OLDEST");
  });
});

/**
 * Windows starts a command line of at most 32,767 characters, its NUL
 * included; a longer one fails with spawn ENAMETOOLONG before the CLI runs.
 * Measured on Windows 11 with a 56-character kiro-cli.exe path on 2026-12-12:
 * the lines below marked "starts" started and the others were refused.
 */
describe("Windows command line length", () => {
  const program = "C:\\Users\\example\\AppData\\Local\\Programs\\bin\\kiro-cli.exe";
  const line = (arg: string) => windowsCommandLineLength([program, "--version", "--", arg]);

  it("counts each argument the way libuv quotes it", () => {
    expect(program.length).toBe(56);
    expect(windowsArgLength("")).toBe(2);
    expect(windowsArgLength("plain")).toBe(5);
    expect(windowsArgLength("a b")).toBe(5);
    expect(windowsArgLength('say "hi"')).toBe(12);
    // A backslash run is escaped only when it ends at a quote or at the end.
    expect(windowsArgLength('a\\"b')).toBe(8);
    expect(windowsArgLength("C:\\my dir\\")).toBe(13);
    expect(windowsArgLength("a\\b c")).toBe(7);
  });

  it("matches the measured boundary", () => {
    expect(line("x".repeat(32_696))).toBe(32_767); // starts
    expect(line("x".repeat(32_697))).toBe(32_768); // refused
    expect(line(`${'"'.repeat(16_346)} `)).toBe(32_766); // starts
    expect(line(`${'"'.repeat(16_347)} `)).toBe(32_768); // refused
    expect(line(`${"x".repeat(32_689)} \\\\`)).toBe(32_767); // starts
    expect(line(`${"x".repeat(32_690)} \\\\`)).toBe(32_768); // refused
    expect(line(`${"x".repeat(31_692)} ${"\\".repeat(1000)}y`)).toBe(32_767); // starts
    expect(WINDOWS_COMMAND_LINE_MAX).toBe(32_767);
  });

  // A follow-up after a reply whose tool results were long: a knowledge search
  // and two file reads came to 58,669 characters in the chat that found this.
  const toolOutput = `{"hits":[${'{"path":"Projects/a/STATE.md","snippet":"say \\"hi\\""},'.repeat(1_100)}]}`;
  const history = [
    { role: "user" as const, content: "FIRST question" },
    { role: "assistant" as const, content: "Searching." },
    { role: "tool" as const, content: toolOutput },
    { role: "assistant" as const, content: "ANSWER one" },
    { role: "user" as const, content: "LATEST question" },
  ];

  it("cuts a quote-heavy history until the quoted prompt fits the room", () => {
    const room = 31_000;
    expect(windowsArgLength(chatPrompt("Be terse.", history))).toBeGreaterThan(room);
    const p = chatPromptFitting("Be terse.", history, room);
    expect(windowsArgLength(p)).toBeLessThanOrEqual(room);
    expect(p).toContain("Be terse.");
    expect(p).toContain("ANSWER one");
    expect(p).toContain("LATEST question");
    expect(p).not.toContain("FIRST question");
    expect(p.trimEnd().endsWith("Reply to the last User message.")).toBe(true);
  });

  it("leaves a prompt that already fits as it is", () => {
    const short = [{ role: "user" as const, content: "hello" }, { role: "assistant" as const, content: "hi" }, { role: "user" as const, content: "again" }];
    expect(chatPromptFitting(undefined, short, 31_000)).toBe(chatPrompt(undefined, short));
  });

  it.runIf(process.platform === "win32")("a CLI chat turn with that history starts on Windows instead of failing with ENAMETOOLONG", async () => {
    const events: SseEvent[] = [];
    for await (const ev of provider("kiro").stream({ system: "Be terse.", messages: history, model: "default" })) events.push(ev);
    expect(events.filter((e) => e.type === "error")).toEqual([]);
    expect(events.some((e) => e.type === "text")).toBe(true);
  });
});

describe("runChat with an external CLI provider", () => {
  it("shows the CLI's tool calls read-only and never runs the app's own tool of the same name", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-cliprov-home-"));
    try {
      const registry = createDefaultRegistry();
      // antigravity's recorded tool is read_file: the SAME name as an app builtin.
      expect(registry.get("read_file")).toBeDefined();
      const engine = new ApprovalEngine({ auditLogPath: path.join(home, "audit.log"), yolo: new YoloController() });
      const coder = BUILTIN_AGENTS.find((a) => a.name === "coder")!;
      const events: SseEvent[] = [];
      for await (const ev of runChat({
        provider: provider("antigravity"),
        registry,
        engine,
        toolCtx: { sandbox: new Sandbox([root]), memoryDir: path.join(home, "memory"), todos: { items: [] } },
        agent: coder,
        model: "default",
        messages: [{ role: "user", content: "hi" }],
        approvalMode: "ask",
      })) events.push(ev);

      expect(events.some((e) => e.type === "approval_request")).toBe(false);
      const results = events.filter((e) => e.type === "tool_result");
      // Exactly the CLI's own result, once — the app's read_file never ran.
      expect(results).toEqual([{ type: "tool_result", id: "step-1", result: "# fixture", isError: false }]);
      const resolved = events.find((e) => e.type === "approval_resolved") as { decision: { reason?: string; auto: boolean } } | undefined;
      expect(resolved?.decision.auto).toBe(true);
      expect(resolved?.decision.reason).toMatch(/antigravity/i);
      expect(events[events.length - 1]).toEqual({ type: "done" });
      // One model turn only: the external call does not loop the orchestrator.
      expect(events.filter((e) => e.type === "token_usage")).toHaveLength(1);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
