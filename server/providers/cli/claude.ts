/**
 * server/providers/cli/claude.ts — Claude Code (`claude`) adapter.
 *
 * Headless: `claude -p <prompt> --output-format stream-json --verbose`. Events:
 * `system/init`, `assistant` (message.content blocks: text / tool_use), `user`
 * (tool_result blocks), and a final `result` carrying usage, cost and
 * `is_error`. Chat runs in the default permission mode, where anything that
 * would need a prompt is refused by Claude Code itself in -p mode (so chat is
 * effectively read-only); builds use acceptEdits inside the worktree, with
 * git push / remote changes disallowed and --strict-mcp-config so the user's
 * own MCP servers are not silently attached to an unattended run.
 *
 * MCP (item 8): when the app has servers to hand over, they come in a 0600
 * temp file via `--mcp-config` (see ./mcp.ts), always with
 * --strict-mcp-config so the user's other Claude MCP sources stay out.
 * W1-B: the one exception is the opt-in "Use my own agents & plugins"
 * (cliTools.claude.useOwnConfig), which drops both flags so the user's own
 * ~/.claude plugins and MCP servers load (a documented confinement trade-off).
 *
 * Login (Anthropic rule): the app spawns the user's UNMODIFIED, already
 * logged-in binary and never offers, collects or relays a claude.ai login or
 * token. `--bare` is never passed (it would ignore subscription OAuth).
 */
import path from "node:path";
import { args, isObj, num, outputText, str, TextJoiner, type CliAdapter, type CliEvent } from "./types.js";
import { NODE_MANAGER_PASSTHROUGH } from "./passthrough.js";

export const claudeAdapter: CliAdapter = {
  id: "claude",
  label: "Claude Code",
  program: "claude",
  engineId: "claude-code",
  loginHint: "Run `claude` in your own terminal, then type /login (or run `claude auth login`).",
  installHint: "Install Claude Code from its official installer or npm (@anthropic-ai/claude-code), then sign in with your own account.",
  versionArgs: ["--version"],
  // Claude Code has no "list models" command. Its own aliases are offered
  // instead of fixed version ids: Claude Code resolves each one to the newest
  // model the signed-in account can use, so the list never goes stale
  // (code.claude.com/docs/en/model-config, checked 2026-12-11). Each id is
  // passed as --model. Fable is flagged: on plans where it bills to usage
  // credits, a `-p` run (how chat runs it) bills them without asking.
  staticModels: [
    { id: "opus", label: "Opus", description: "The newest Opus your account can use" },
    { id: "sonnet", label: "Sonnet", description: "The newest Sonnet your account can use" },
    { id: "haiku", label: "Haiku", description: "The newest Haiku your account can use" },
    { id: "fable", label: "Fable", description: "May bill usage credits without asking, depending on your plan" },
  ],
  supportsMcpConfig: true,
  // Two accounts for one CLI: a provider entry's `configDir` is passed here.
  configDirEnv: "CLAUDE_CONFIG_DIR",
  // Fix round F1 (M3): a build runs under a private HOME; point Claude Code
  // back at its own config/login dir. NOT verified live (claude is not
  // installed on the build host); on macOS the login is in the Keychain.
  loginEnv(base): Record<string, string> {
    const dir = base.CLAUDE_CONFIG_DIR ?? (base.HOME ? path.join(base.HOME, ".claude") : undefined);
    return dir ? { CLAUDE_CONFIG_DIR: dir } : {};
  },
  // F2 (A): Node version-manager shims under a private HOME (fixture-tested only).
  wrapperPassthrough: NODE_MANAGER_PASSTHROUGH,
  authProbe: {
    args: ["auth", "status"],
    interpret({ exitCode, stdout, stderr }) {
      // `claude auth status` prints JSON; read only the login flag / method.
      try {
        const start = stdout.indexOf("{");
        const j: unknown = start >= 0 ? JSON.parse(stdout.slice(start)) : undefined;
        if (isObj(j)) {
          if (j.loggedIn === true) return "ok";
          if (j.loggedIn === false || j.authMethod === "none") return "login-needed";
          if (typeof j.authMethod === "string" && j.authMethod) return "ok";
        }
      } catch {
        // Not JSON: fall back to the exit code + wording.
      }
      if (exitCode !== 0 && /not (logged|signed) in|log ?in|sign ?in/i.test(stdout + stderr)) return "login-needed";
      return exitCode === 0 ? "ok" : "unknown";
    },
  },
  argv({ prompt, mode, model, mcpConfigPath, ownConfig, addDirs }) {
    const out = ["-p", prompt, "--output-format", "stream-json", "--verbose"];
    if (mode === "build") {
      out.push(
        "--permission-mode", "acceptEdits",
        "--disallowedTools", "Bash(git push:*)", "Bash(git remote:*)",
      );
      // W1-B: with the user's own config opted in, no strict MCP and no
      // app-managed config, so ~/.claude plugins and MCP servers load. The
      // safety flags above (acceptEdits, no git push / remote) stay.
      if (!ownConfig) {
        out.push("--strict-mcp-config");
        // Item 8: only the servers the user enabled for builds, from a 0600 temp file.
        if (mcpConfigPath) out.push("--mcp-config", mcpConfigPath);
      }
    } else {
      out.push("--permission-mode", "default");
      // Item 8: the agent's allowed servers REPLACE the user's own Claude MCP
      // sources for this run (--strict-mcp-config), so the per-agent allow
      // list holds. Fix round F1 (m6): --strict-mcp-config is passed even with
      // NO app servers — otherwise an agent allowed zero servers silently got
      // every MCP server in the user's own Claude config. Strict with no
      // --mcp-config is an empty server set (the same as a build's).
      // W1-B: unless the user opted in to their own config (see above).
      if (!ownConfig) {
        out.push("--strict-mcp-config");
        if (mcpConfigPath) out.push("--mcp-config", mcpConfigPath);
      }
    }
    if (model) out.push("--model", model);
    for (const dir of addDirs ?? []) out.push("--add-dir", dir);
    return out;
  },
  createMapper() {
    const text = new TextJoiner();
    return (o): CliEvent[] => {
      const out: CliEvent[] = [];
      switch (o.type) {
        case "system":
          if (o.subtype === "init") out.push({ kind: "init", ...(str(o.session_id) ? { sessionId: str(o.session_id)! } : {}), ...(str(o.model) ? { model: str(o.model)! } : {}) });
          break;
        case "assistant": {
          const content = isObj(o.message) && Array.isArray(o.message.content) ? o.message.content : [];
          let first = true;
          for (const block of content) {
            if (!isObj(block)) continue;
            if (block.type === "text" && typeof block.text === "string") {
              // Each assistant message is a new paragraph; blocks inside it are contiguous.
              out.push(...(first ? text.paragraph(block.text) : text.delta(block.text)));
              first = false;
            } else if (block.type === "tool_use" && typeof block.id === "string") {
              text.tool();
              out.push({ kind: "tool_start", id: block.id, name: str(block.name) ?? "tool", args: args(block.input) });
            }
          }
          break;
        }
        case "user": {
          const content = isObj(o.message) && Array.isArray(o.message.content) ? o.message.content : [];
          for (const block of content) {
            if (isObj(block) && block.type === "tool_result" && typeof block.tool_use_id === "string") {
              out.push({ kind: "tool_end", id: block.tool_use_id, output: outputText(block.content), isError: block.is_error === true });
            }
          }
          break;
        }
        case "result": {
          const u = isObj(o.usage) ? o.usage : undefined;
          const inTok = num(u?.input_tokens);
          const outTok = num(u?.output_tokens);
          const cost = num(o.total_cost_usd);
          if (inTok !== undefined || outTok !== undefined) out.push({ kind: "usage", in: inTok ?? 0, out: outTok ?? 0, ...(cost !== undefined ? { costUsd: cost } : {}) });
          const failed = o.is_error === true || (typeof o.subtype === "string" && o.subtype !== "success");
          if (failed) out.push({ kind: "error", message: str(o.result) || `Claude Code ended with ${str(o.subtype) ?? "an error"}` });
          out.push({ kind: "result", ok: !failed, ...(str(o.result) !== undefined && !failed ? { finalText: str(o.result)! } : {}) });
          break;
        }
        default:
          break;
      }
      return out;
    };
  },
};
