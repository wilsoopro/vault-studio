/**
 * server/providers/cli/codex.ts — OpenAI Codex CLI (`codex`) adapter.
 *
 * Headless: `codex exec --json -- <prompt>`. JSONL events: `thread.started`,
 * `turn.started`, `item.started` / `item.completed` (item types agent_message,
 * reasoning, command_execution, file_change, mcp_tool_call, web_search, …),
 * `turn.completed` (usage), `turn.failed` and `error`. Chat runs in the
 * read-only sandbox; builds in `workspace-write` (writes confined to the
 * worktree). `--skip-git-repo-check` lets chat run in a non-git workspace.
 * Login state comes from `codex login status` (exit code only; its text names
 * the account and is dropped).
 */
import path from "node:path";
import { isObj, num, outputText, str, TextJoiner, type CliAdapter, type CliEvent } from "./types.js";
import { NODE_MANAGER_PASSTHROUGH } from "./passthrough.js";

/** An item that represents a tool the CLI ran, as (name, args) — or undefined. */
function toolOf(item: Record<string, unknown>): { name: string; args: Record<string, unknown> } | undefined {
  switch (item.type) {
    case "command_execution":
      return { name: "shell", args: { command: str(item.command) ?? "" } };
    case "file_change":
      return { name: "apply_patch", args: { changes: Array.isArray(item.changes) ? item.changes : [] } };
    case "mcp_tool_call":
      return { name: `${str(item.server) ?? "mcp"}.${str(item.tool) ?? "tool"}`, args: isObj(item.arguments) ? item.arguments : {} };
    case "web_search":
      return { name: "web_search", args: { query: str(item.query) ?? "" } };
    default:
      return undefined;
  }
}

function toolOutput(item: Record<string, unknown>): { output: string; isError: boolean } {
  const failed = item.status === "failed" || (typeof item.exit_code === "number" && item.exit_code !== 0);
  if (item.type === "command_execution") return { output: str(item.aggregated_output) ?? "", isError: failed };
  if (item.type === "file_change") {
    const changes = Array.isArray(item.changes) ? item.changes : [];
    const lines = changes.map((c) => (isObj(c) ? `${str(c.kind) ?? "update"} ${str(c.path) ?? "?"}` : String(c)));
    return { output: lines.join("\n"), isError: failed };
  }
  const err = isObj(item.error) ? str(item.error.message) : undefined;
  return { output: err ?? outputText(item.result), isError: failed || err !== undefined };
}

export const codexAdapter: CliAdapter = {
  id: "codex",
  label: "Codex CLI",
  program: "codex",
  engineId: "codex-cli",
  loginHint: "Run `codex login` in your own terminal (Sign in with ChatGPT).",
  installHint: "Install the Codex CLI (npm package @openai/codex), then sign in with your own account.",
  versionArgs: ["--version"],
  // Two accounts for one CLI: a provider entry's `configDir` is passed here.
  configDirEnv: "CODEX_HOME",
  // Fix round F1 (M3): a build runs under a private HOME; point Codex back at
  // its own state dir. NOT verified live (codex is not installed on the build host).
  loginEnv(base): Record<string, string> {
    const dir = base.CODEX_HOME ?? (base.HOME ? path.join(base.HOME, ".codex") : undefined);
    return dir ? { CODEX_HOME: dir } : {};
  },
  // F2 (A): Node version-manager shims under a private HOME (fixture-tested only).
  wrapperPassthrough: NODE_MANAGER_PASSTHROUGH,
  authProbe: {
    args: ["login", "status"],
    interpret({ exitCode, stdout, stderr }) {
      if (exitCode === 0 && !/not logged in/i.test(stdout + stderr)) return "ok";
      if (/not logged in|login/i.test(stdout + stderr) || exitCode === 1) return "login-needed";
      return "unknown";
    },
  },
  argv({ prompt, mode, model }) {
    const out = ["exec", "--json", "--sandbox", mode === "build" ? "workspace-write" : "read-only", "--skip-git-repo-check"];
    if (model) out.push("-m", model);
    out.push("--", prompt);
    return out;
  },
  createMapper() {
    const text = new TextJoiner();
    const started = new Set<string>();
    let sawError = false;
    return (o): CliEvent[] => {
      switch (o.type) {
        case "thread.started":
          return [{ kind: "init", ...(str(o.thread_id) ? { sessionId: str(o.thread_id)! } : {}) }];
        case "item.started":
        case "item.completed": {
          if (!isObj(o.item)) return [];
          const item = o.item;
          const id = str(item.id) ?? "";
          if (item.type === "agent_message") return o.type === "item.completed" ? text.paragraph(str(item.text) ?? "") : [];
          const tool = toolOf(item);
          if (!tool || !id) return [];
          const out: CliEvent[] = [];
          // Some items (file_change) only ever arrive completed: synthesise the start.
          if (!started.has(id)) {
            started.add(id);
            text.tool();
            out.push({ kind: "tool_start", id, name: tool.name, args: tool.args });
          }
          if (o.type === "item.completed") out.push({ kind: "tool_end", id, ...toolOutput(item) });
          return out;
        }
        case "turn.completed": {
          const u = isObj(o.usage) ? o.usage : undefined;
          const inTok = num(u?.input_tokens);
          const outTok = num(u?.output_tokens);
          const out: CliEvent[] = [];
          if (inTok !== undefined || outTok !== undefined) out.push({ kind: "usage", in: inTok ?? 0, out: outTok ?? 0 });
          out.push({ kind: "result", ok: true });
          return out;
        }
        case "turn.failed": {
          const msg = isObj(o.error) ? str(o.error.message) : undefined;
          const out: CliEvent[] = [];
          if (!sawError) out.push({ kind: "error", message: msg ?? "Codex turn failed" });
          sawError = true;
          out.push({ kind: "result", ok: false });
          return out;
        }
        case "error": {
          if (sawError) return [];
          sawError = true;
          return [{ kind: "error", message: str(o.message) ?? "Codex CLI error" }];
        }
        default:
          return [];
      }
    };
  },
};
