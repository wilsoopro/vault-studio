/**
 * server/providers/cli/gemini.ts — Gemini CLI (`gemini`) adapter.
 *
 * Headless: `gemini -p <prompt> -o stream-json`. JSONL events: `init`,
 * `message` (role user|assistant, `delta: true` for streamed chunks),
 * `tool_use`, `tool_result`, `error`, and a final `result` with `stats`
 * (token counts) and `status`. Exit codes: 0 ok, 1 API error, 42 input error,
 * 53 turn limit. Chat uses the default approval mode (in headless mode tools
 * that need approval are refused); builds use auto_edit (edits auto-approved,
 * shell still refused). This adapter has no auth-status probe, so login state is
 * reported as "unknown"; a logged-out run fails and its error is surfaced.
 */
import { args, num, str, TextJoiner, type CliAdapter, type CliEvent } from "./types.js";
import { NODE_MANAGER_PASSTHROUGH } from "./passthrough.js";

export const geminiAdapter: CliAdapter = {
  id: "gemini",
  label: "Gemini CLI",
  program: "gemini",
  engineId: "gemini-cli",
  loginHint: "Run `gemini` in your own terminal and choose Sign in with Google.",
  installHint: "Install the Gemini CLI (npm package @google/gemini-cli), then sign in with your own Google account.",
  versionArgs: ["--version"],
  // Two accounts for one CLI: a provider entry's `configDir` is passed here
  // (Gemini CLI keeps its .gemini folder under this home).
  configDirEnv: "GEMINI_CLI_HOME",
  // Fix round F1 (M3): a build runs under a private HOME; GEMINI_CLI_HOME
  // points Gemini CLI back at the real home (it keeps ~/.gemini under it).
  // NOT verified live (gemini is not installed on the build host).
  loginEnv(base): Record<string, string> {
    const home = base.GEMINI_CLI_HOME ?? base.HOME;
    return home ? { GEMINI_CLI_HOME: home } : {};
  },
  // F2 (A): Node version-manager shims under a private HOME (fixture-tested only).
  wrapperPassthrough: NODE_MANAGER_PASSTHROUGH,
  argv({ prompt, mode, model }) {
    const out = ["-p", prompt, "-o", "stream-json", "--approval-mode", mode === "build" ? "auto_edit" : "default"];
    if (model) out.push("-m", model);
    return out;
  },
  createMapper() {
    const text = new TextJoiner();
    let sawError = false;
    return (o): CliEvent[] => {
      switch (o.type) {
        case "init":
          return [{ kind: "init", ...(str(o.session_id) ? { sessionId: str(o.session_id)! } : {}), ...(str(o.model) ? { model: str(o.model)! } : {}) }];
        case "message": {
          // The user's prompt is echoed back as a message: not assistant text.
          if (o.role !== "assistant" || typeof o.content !== "string") return [];
          return o.delta === true ? text.delta(o.content) : text.paragraph(o.content);
        }
        case "tool_use": {
          const id = str(o.tool_id);
          if (!id) return [];
          text.tool();
          return [{ kind: "tool_start", id, name: str(o.tool_name) ?? "tool", args: args(o.parameters) }];
        }
        case "tool_result": {
          const id = str(o.tool_id);
          if (!id) return [];
          const failed = o.status !== "success";
          const errMsg = o.error && typeof o.error === "object" ? str((o.error as Record<string, unknown>).message) : undefined;
          return [{ kind: "tool_end", id, output: str(o.output) ?? errMsg ?? "", isError: failed }];
        }
        case "error": {
          // Warnings are informational; only a real error fails the turn.
          if (o.severity === "warning") return [];
          sawError = true;
          return [{ kind: "error", message: str(o.message) ?? "Gemini CLI error" }];
        }
        case "result": {
          const out: CliEvent[] = [];
          const stats = o.stats && typeof o.stats === "object" ? (o.stats as Record<string, unknown>) : undefined;
          const inTok = num(stats?.input_tokens);
          const outTok = num(stats?.output_tokens);
          if ((inTok ?? 0) > 0 || (outTok ?? 0) > 0) out.push({ kind: "usage", in: inTok ?? 0, out: outTok ?? 0 });
          const ok = o.status === "success";
          if (!ok && !sawError) {
            const e = o.error && typeof o.error === "object" ? str((o.error as Record<string, unknown>).message) : undefined;
            out.push({ kind: "error", message: e ?? `Gemini CLI ended with status ${str(o.status) ?? "unknown"}` });
          }
          out.push({ kind: "result", ok });
          return out;
        }
        default:
          return [];
      }
    };
  },
};
