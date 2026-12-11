/**
 * server/providers/cli/adapters.test.ts — each CLI adapter's argv (chat vs
 * build mode, exact headless flags from each CLI's docs / --help) and its
 * mapping of RECORDED stream events to the internal CliEvent shape. The kiro
 * recordings are REAL kiro-cli 2.28.0 output; claude/antigravity/codex recordings
 * follow their documented event schemas (fixture-proven only: those CLIs are
 * not installed on the build host).
 */
import { describe, it, expect } from "vitest";
import { CLI_ADAPTERS } from "./adapters.js";
import type { CliEvent } from "./types.js";
import { readRecording } from "./testing.js";
import type { CliId } from "../../../shared/types.js";

function mapAll(cli: CliId, file: string): CliEvent[] {
  const map = CLI_ADAPTERS[cli].createMapper();
  return readRecording(file).flatMap((o) => map(o));
}

const texts = (evs: CliEvent[]) => evs.filter((e) => e.kind === "text").map((e) => (e as { delta: string }).delta).join("");

describe("argv per mode", () => {
  it("claude: -p stream-json --verbose; build uses acceptEdits + strict MCP, chat never does", () => {
    const a = CLI_ADAPTERS.claude;
    const build = a.argv({ prompt: "Task: x", mode: "build" });
    expect(build.slice(0, 2)).toEqual(["-p", "Task: x"]);
    expect(build).toEqual(expect.arrayContaining(["--output-format", "stream-json", "--verbose", "--permission-mode", "acceptEdits", "--strict-mcp-config"]));
    const chat = a.argv({ prompt: "Task: x", mode: "chat", model: "m1" });
    expect(chat).not.toContain("acceptEdits");
    expect(chat).toEqual(expect.arrayContaining(["--model", "m1", "--permission-mode", "default"]));
    // Never the flags that bypass subscription login or permissions.
    for (const argv of [build, chat]) {
      expect(argv).not.toContain("--bare");
      expect(argv).not.toContain("--dangerously-skip-permissions");
      expect(argv).not.toContain("bypassPermissions");
    }
  });

  it("antigravity: -p --output-format stream-json; accept-edits only for builds; never the permission bypass", () => {
    const a = CLI_ADAPTERS.antigravity;
    expect(a.argv({ prompt: "Task: x", mode: "build" })).toEqual(["-p", "Task: x", "--output-format", "stream-json", "--mode", "accept-edits"]);
    expect(a.argv({ prompt: "Task: x", mode: "chat", model: "g" })).toEqual(["-p", "Task: x", "--output-format", "stream-json", "--model", "g"]);
    for (const mode of ["chat", "build"] as const) {
      const argv = a.argv({ prompt: "p", mode });
      expect(argv).not.toContain("--dangerously-skip-permissions");
      expect(argv).not.toContain("auto");
    }
    // The login probe is the zero-turn quota query, read for its exit code and wording only.
    expect(a.authProbe?.args).toEqual(["-p", "/quota", "--output-format", "json"]);
    expect(a.authProbe?.interpret({ exitCode: 0, stdout: '{"plan":"x"}', stderr: "" })).toBe("ok");
    expect(a.authProbe?.interpret({ exitCode: 1, stdout: "", stderr: "error: authentication required" })).toBe("login-needed");
    expect(a.authProbe?.interpret({ exitCode: 3, stdout: "", stderr: "AGY_ERROR: {}" })).toBe("unknown");
    expect(a.modelProbe?.parse("Fetching available models...\ngemini-4-argon-high\tGemini 4 Argon (High)\nbad line\n")).toEqual([
      { id: "gemini-4-argon-high", label: "Gemini 4 Argon (High)" },
    ]);
  });

  it("codex: exec --json; workspace-write for builds, read-only for chat; prompt after --", () => {
    const a = CLI_ADAPTERS.codex;
    expect(a.argv({ prompt: "Task: x", mode: "build" })).toEqual(["exec", "--json", "--sandbox", "workspace-write", "--skip-git-repo-check", "--", "Task: x"]);
    expect(a.argv({ prompt: "Task: x", mode: "chat" })).toEqual(["exec", "--json", "--sandbox", "read-only", "--skip-git-repo-check", "--", "Task: x"]);
  });

  it("kiro: lists its plan's models from `chat --list-models --format json`, with description, context and credit rate as data", () => {
    const a = CLI_ADAPTERS.kiro;
    expect(a.modelProbe?.args).toEqual(["chat", "--list-models", "--format", "json"]);
    const doc = JSON.stringify({
      models: [
        { model_name: "auto", description: "Chosen by task", model_id: "auto", context_window_tokens: 1000000, rate_multiplier: 1.0, rate_unit: "Credit" },
        { model_name: "fixture-large", model_id: "fixture-large", rate_multiplier: 2.25, rate_unit: "Credit" },
        { model_name: "no rate", model_id: "fixture-small" },
        { model_name: "other unit", model_id: "fixture-tokens", rate_multiplier: 3, rate_unit: "Token", description: "  two\n lines  " },
        { model_name: "bad numbers", model_id: "fixture-bad", rate_multiplier: 0, rate_unit: "Credit", context_window_tokens: -5 },
        { model_name: "dup", model_id: "auto" },
        { model_name: "bad id", model_id: "has space; rm -rf" },
        { model_name: "x".repeat(130), model_id: "too-long-label" },
        "not an object",
      ],
    });
    // The label is the name alone: the price is a number, never glued into the text.
    const want = [
      { id: "auto", label: "auto", description: "Chosen by task", contextWindow: 1000000, creditMultiplier: 1 },
      { id: "fixture-large", label: "fixture-large", creditMultiplier: 2.25 },
      { id: "fixture-small", label: "no rate" },
      { id: "fixture-tokens", label: "other unit", description: "two lines" },
      { id: "fixture-bad", label: "bad numbers" },
    ];
    expect(a.modelProbe?.parse(doc)).toEqual(want);
    // A banner line before and after the document does not break it.
    expect(a.modelProbe?.parse(`Checking for updates...\n${doc}\nDone\n`)).toEqual(want);
    for (const bad of ["", "not json", "{", '{"models":"nope"}', '{"other":[]}', "[1,2]"]) expect(a.modelProbe?.parse(bad)).toEqual([]);
  });

  it("kiro: chat --no-interactive --output-format stream-json with a trust list (2.28.0 flags)", () => {
    const a = CLI_ADAPTERS.kiro;
    expect(a.argv({ prompt: "Task: x", mode: "build" })).toEqual([
      "chat", "--no-interactive", "--output-format", "stream-json", "--trust-tools=fs_read,fs_write", "--", "Task: x",
    ]);
    expect(a.argv({ prompt: "Task: x", mode: "chat", model: "k" })).toEqual([
      "chat", "--no-interactive", "--output-format", "stream-json", "--trust-tools=fs_read", "--model", "k", "--", "Task: x",
    ]);
  });

  it("every adapter names the CLI's OWN login command and never a token flow", () => {
    expect(CLI_ADAPTERS.claude.loginHint).toMatch(/`claude`.*\/login/);
    expect(CLI_ADAPTERS.antigravity.loginHint).toMatch(/`agy`.*Sign in with Google/);
    expect(CLI_ADAPTERS.codex.loginHint).toMatch(/`codex login`/);
    expect(CLI_ADAPTERS.kiro.loginHint).toMatch(/`kiro-cli login`/);
    for (const a of Object.values(CLI_ADAPTERS)) expect(a.loginHint).not.toMatch(/token|api key|paste/i);
  });
});

/* W1-B: the opt-in "Use my own agents & plugins" argv, and OFF = today's argv exactly. */
describe("argv: own config (W1-B)", () => {
  const MCP = "/tmp/vs-mcp-x/mcp.json";

  it("OFF (absent or false) is byte-identical to the confined argv, for every CLI and mode", () => {
    const claude = CLI_ADAPTERS.claude;
    expect(claude.argv({ prompt: "p", mode: "build", mcpConfigPath: MCP })).toEqual([
      "-p", "p", "--output-format", "stream-json", "--verbose",
      "--permission-mode", "acceptEdits", "--disallowedTools", "Bash(git push:*)", "Bash(git remote:*)",
      "--strict-mcp-config", "--mcp-config", MCP,
    ]);
    expect(claude.argv({ prompt: "p", mode: "chat", model: "m" })).toEqual([
      "-p", "p", "--output-format", "stream-json", "--verbose", "--permission-mode", "default", "--strict-mcp-config", "--model", "m",
    ]);
    for (const a of Object.values(CLI_ADAPTERS)) {
      for (const mode of ["chat", "build"] as const) {
        const base = { prompt: "p", mode, model: "m", mcpConfigPath: MCP, agentName: "vs-chat-abc" };
        expect(a.argv({ ...base, ownConfig: false }), `${a.id} ${mode}`).toEqual(a.argv(base));
      }
    }
  });

  it("claude passes each addDirs folder as --add-dir (pasted chat images)", () => {
    const claude = CLI_ADAPTERS.claude;
    expect(claude.argv({ prompt: "p", mode: "chat", addDirs: ["/tmp/a"] })).toEqual([
      "-p", "p", "--output-format", "stream-json", "--verbose", "--permission-mode", "default", "--strict-mcp-config", "--add-dir", "/tmp/a",
    ]);
  });

  it("claude ON: no --strict-mcp-config and no app --mcp-config; build keeps acceptEdits + no git push / remote", () => {
    const a = CLI_ADAPTERS.claude;
    expect(a.argv({ prompt: "p", mode: "build", mcpConfigPath: MCP, ownConfig: true })).toEqual([
      "-p", "p", "--output-format", "stream-json", "--verbose",
      "--permission-mode", "acceptEdits", "--disallowedTools", "Bash(git push:*)", "Bash(git remote:*)",
    ]);
    expect(a.argv({ prompt: "p", mode: "chat", model: "m", mcpConfigPath: MCP, ownConfig: true })).toEqual([
      "-p", "p", "--output-format", "stream-json", "--verbose", "--permission-mode", "default", "--model", "m",
    ]);
  });

  it("antigravity / codex ON: argv unchanged (their own config comes from the real HOME, not a flag)", () => {
    for (const id of ["antigravity", "codex"] as const) {
      for (const mode of ["chat", "build"] as const) {
        expect(CLI_ADAPTERS[id].argv({ prompt: "p", mode, ownConfig: true })).toEqual(CLI_ADAPTERS[id].argv({ prompt: "p", mode }));
      }
    }
    expect(CLI_ADAPTERS.codex.argv({ prompt: "p", mode: "build", ownConfig: true })).toContain("workspace-write");
  });

  it("kiro ON (chat): --agent is the user's agent name, the trust list is unchanged", () => {
    expect(CLI_ADAPTERS.kiro.argv({ prompt: "p", mode: "chat", agentName: "gpu-coder", ownConfig: true })).toEqual([
      "chat", "--no-interactive", "--output-format", "stream-json", "--agent", "gpu-coder", "--trust-tools=fs_read", "--", "p",
    ]);
  });
});

describe("event mapping (recorded NDJSON)", () => {
  it("claude: text blocks, tool_use -> tool_result, result usage + cost", () => {
    const evs = mapAll("claude", "claude.text.ndjson");
    expect(texts(evs)).toBe("Reading the README.\n\npong");
    expect(evs).toContainEqual({ kind: "tool_start", id: "toolu_1", name: "Read", args: { file_path: "README.md" } });
    expect(evs).toContainEqual({ kind: "tool_end", id: "toolu_1", output: "# fixture", isError: false });
    expect(evs).toContainEqual({ kind: "usage", in: 120, out: 7, costUsd: 0.0012 });
    expect(evs[evs.length - 1]).toEqual({ kind: "result", ok: true, finalText: "pong" });
    const err = mapAll("claude", "claude.error.ndjson");
    expect(err).toContainEqual({ kind: "error", message: "API Error: 401 authentication_error" });
  });

  it("antigravity (documented schema): text deltas joined, tool step ACTIVE->DONE, result usage incl. thinking, ERROR result", () => {
    const evs = mapAll("antigravity", "antigravity.text.ndjson");
    expect(evs[0]).toEqual({ kind: "init", sessionId: "agy-fixture-1", model: "fixture-model" });
    expect(texts(evs)).toBe("pong");
    expect(evs).toContainEqual({ kind: "tool_start", id: "step-1", name: "read_file", args: { file_path: "README.md" } });
    expect(evs).toContainEqual({ kind: "tool_end", id: "step-1", output: "# fixture", isError: false });
    // One start per step, however many ACTIVE updates it sends.
    expect(evs.filter((e) => e.kind === "tool_start")).toHaveLength(1);
    // Per-step usage is not double counted: only the result's cumulative usage, thinking counted as output.
    expect(evs.filter((e) => e.kind === "usage")).toEqual([{ kind: "usage", in: 120, out: 10 }]);
    expect(evs[evs.length - 1]).toEqual({ kind: "result", ok: true, finalText: "pong" });
    const err = mapAll("antigravity", "antigravity.error.ndjson");
    expect(err.filter((e) => e.kind === "error")).toEqual([{ kind: "error", message: "Quota exceeded for this account" }]);
    expect(err[err.length - 1]).toEqual({ kind: "result", ok: false });
  });

  it("codex: command + file_change items as tools, agent_message text, turn usage, turn.failed", () => {
    const evs = mapAll("codex", "codex.text.ndjson");
    expect(texts(evs)).toBe("pong");
    expect(evs).toContainEqual({ kind: "tool_start", id: "item_1", name: "shell", args: { command: "cat README.md" } });
    expect(evs).toContainEqual({ kind: "tool_end", id: "item_1", output: "# fixture\n", isError: false });
    // A file_change arrives completed-only: start + end are both synthesised.
    expect(evs).toContainEqual({ kind: "tool_start", id: "item_2", name: "apply_patch", args: { changes: [{ path: "ok.txt", kind: "add" }] } });
    expect(evs).toContainEqual({ kind: "tool_end", id: "item_2", output: "add ok.txt", isError: false });
    expect(evs).toContainEqual({ kind: "usage", in: 120, out: 9 });
    expect(evs.some((e) => e.kind === "text" && e.delta.includes("Reading the repo"))).toBe(false); // reasoning is not reply text
    const err = mapAll("codex", "codex.error.ndjson");
    expect(err.filter((e) => e.kind === "error").length).toBeGreaterThanOrEqual(1);
    expect(err.some((e) => e.kind === "error" && e.message.includes("401"))).toBe(true);
  });

  it("kiro (REAL 2.28.0 samples): message chunks, tool_call + tool_call_update, runFinished, runError", () => {
    const pong = mapAll("kiro", "kiro.text.ndjson");
    expect(texts(pong)).toBe("pong");
    expect(pong[pong.length - 1]).toEqual({ kind: "result", ok: true, finalText: "pong" });
    // Kiro reports credits, not tokens: no token usage is invented.
    expect(pong.some((e) => e.kind === "usage")).toBe(false);

    const tool = mapAll("kiro", "kiro.tool.ndjson");
    expect(tool).toContainEqual({
      kind: "tool_start",
      id: "toolu_fixture_01",
      name: "read",
      args: { operations: [{ mode: "Line", path: "/tmp/work/hello.txt" }] },
    });
    expect(tool).toContainEqual({ kind: "tool_end", id: "toolu_fixture_01", output: "hello-fixture", isError: false });
    expect(texts(tool)).toBe("\n\nhello-fixture".trimStart());

    const err = mapAll("kiro", "kiro.error.ndjson");
    expect(err).toContainEqual(expect.objectContaining({ kind: "error" }));
    expect((err.find((e) => e.kind === "error") as { message: string }).message).toMatch(/not available/);
  });

  it("ignores unknown event types and malformed payloads without throwing", () => {
    for (const a of Object.values(CLI_ADAPTERS)) {
      const map = a.createMapper();
      expect(map({ type: "something_new", data: 1 })).toEqual([]);
      expect(map({ type: "assistant", message: null })).toBeInstanceOf(Array);
      expect(map({})).toEqual([]);
    }
  });
});
