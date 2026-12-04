/**
 * server/providers/cli/antigravity.ts — Antigravity CLI (`agy`) adapter.
 *
 * Google's successor to the Gemini CLI: the same Google-account (subscription)
 * sign-in that the Gemini CLI stopped accepting for personal accounts on
 * 18 June 2026. Added 2026-11-01 so a Gemini subscription can still be used
 * from Studio.
 *
 * Headless: `agy -p <prompt> --output-format stream-json --mode <mode>`.
 * NDJSON events (documented at antigravity.google/docs/cli/headless):
 *   {"event":"init", "conversation_id", "init":{cwd, tools, permission_mode, model?}}
 *   {"event":"step_update", "step_update":{conversation_id, step_index, state:"ACTIVE"|"DONE",
 *        step_type:"user_input"|"agent_response"|"tool"|"checkpoint", text_delta?, tool_name?,
 *        tool_info?:{name, parameters, output, error?:{type,message}}, subagent_info?, usage?}}
 *   {"event":"result", "result":{conversation_id, status:"SUCCESS"|"ERROR"|…, response, error?,
 *        usage:{input_tokens, output_tokens, thinking_tokens, cache_read_tokens, total_tokens}}}
 * Exit codes: 0 ok, 1 bad flags / unknown agent, 2 print-mode usage error,
 * 3 fatal agent or model API error (an `AGY_ERROR: {...}` line on stderr).
 *
 * Modes: chat passes no `--mode`. agy 1.4.12's valid values are
 * accept-edits, auto and plan; "default" is unrecognised (it warns and
 * ignores it). With no mode the CLI uses request-review, so a headless run
 * refuses tools that need approval. Builds pass `--mode accept-edits`
 * (edits inside the worktree auto-approved, commands still ask and are
 * therefore refused). The permission-bypass flag is never passed.
 *
 * Login: the CLI's own Google sign-in, done once interactively by the user
 * (`agy`). The auth probe is the zero-turn `-p /quota` query, which the CLI
 * answers itself without starting an agent turn; its output names the account
 * and plan, so it is interpreted and dropped. agy keeps its config and cached
 * sign-in under ~/.gemini and documents no pointer variable for another HOME,
 * so a BUILD (private HOME) can only find the sign-in with "Use my own agents
 * & plugins" on (real HOME). NOT verified live yet: written from the official
 * headless documentation; the first real run on this host confirms it.
 */
import { args, isObj, num, str, TextJoiner, type CliAdapter, type CliEvent } from "./types.js";

/** `agy models` prints `id<TAB>label` rows, after a status line with no tab. */
export function parseAgyModels(stdout: string): { id: string; label: string }[] {
  const out: { id: string; label: string }[] = [];
  const seen = new Set<string>();
  for (const line of stdout.split(/\r?\n/)) {
    const tab = line.indexOf("\t");
    if (tab <= 0) continue;
    const id = line.slice(0, tab).trim();
    const label = line.slice(tab + 1).trim();
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(id) || label.length === 0 || label.length > 120 || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, label });
  }
  return out;
}

export const antigravityAdapter: CliAdapter = {
  id: "antigravity",
  label: "Antigravity CLI",
  program: "agy",
  engineId: "antigravity-cli",
  loginHint: "Run `agy` in your own terminal and choose Sign in with Google (your Gemini subscription).",
  installHint: "Install the Antigravity CLI from antigravity.google/docs/cli (the `agy` program), then sign in with your own Google account.",
  versionArgs: ["--version"],
  // No documented HOME pointer: a private-HOME run cannot see ~/.gemini (see header).
  loginEnv(): Record<string, string> {
    return {};
  },
  authProbe: {
    // Zero-turn: answered by the CLI itself, no model call, no quota spent.
    args: ["-p", "/quota", "--output-format", "json"],
    interpret({ exitCode, stdout, stderr }) {
      if (exitCode === 0) return "ok";
      if (/auth|sign.?in|log.?in|credential|not logged/i.test(stdout + stderr)) return "login-needed";
      return "unknown";
    },
  },
  modelProbe: { args: ["models"], parse: parseAgyModels },
  argv({ prompt, mode, model }) {
    const out = ["-p", prompt, "--output-format", "stream-json"];
    // Chat omits --mode: agy 1.4.12 has no "default", and omitting it is request-review.
    if (mode === "build") out.push("--mode", "accept-edits");
    if (model) out.push("--model", model);
    return out;
  },
  createMapper() {
    const text = new TextJoiner();
    const started = new Set<string>();
    let lastTextStep: number | undefined;
    let sawError = false;
    return (o): CliEvent[] => {
      switch (o.event) {
        case "init": {
          const init = isObj(o.init) ? o.init : undefined;
          const sessionId = str(o.conversation_id);
          const model = str(init?.model);
          return [{ kind: "init", ...(sessionId ? { sessionId } : {}), ...(model ? { model } : {}) }];
        }
        case "step_update": {
          const s = isObj(o.step_update) ? o.step_update : undefined;
          if (!s) return [];
          const idx = num(s.step_index);
          if (s.step_type === "agent_response") {
            const delta = str(s.text_delta);
            if (!delta) return [];
            // Fragments of one response step stream as deltas; a new response
            // step (after a tool ran) starts a new paragraph.
            const sameStep = idx !== undefined && idx === lastTextStep;
            lastTextStep = idx;
            return sameStep ? text.delta(delta) : text.paragraph(delta);
          }
          if (s.step_type === "tool") {
            if (idx === undefined) return [];
            const id = `step-${idx}`;
            const info = isObj(s.tool_info) ? s.tool_info : undefined;
            const sub = isObj(s.subagent_info) ? s.subagent_info : undefined;
            const name = str(s.tool_name) ?? str(info?.name) ?? (sub ? "subagent" : "tool");
            const out: CliEvent[] = [];
            if (!started.has(id)) {
              started.add(id);
              text.tool();
              out.push({ kind: "tool_start", id, name, args: args(info?.parameters ?? sub) });
            }
            if (s.state === "DONE") {
              const err = info && isObj(info.error) ? info.error : undefined;
              const errMsg = str(err?.message);
              out.push({ kind: "tool_end", id, output: str(info?.output) ?? errMsg ?? "", isError: err !== undefined });
            }
            return out;
          }
          // user_input / checkpoint / anything new: nothing to show.
          return [];
        }
        case "result": {
          const r = isObj(o.result) ? o.result : undefined;
          if (!r) return [];
          const out: CliEvent[] = [];
          const usage = isObj(r.usage) ? r.usage : undefined;
          const inTok = num(usage?.input_tokens) ?? 0;
          // Thinking tokens are billed as output: count them with the reply.
          const outTok = (num(usage?.output_tokens) ?? 0) + (num(usage?.thinking_tokens) ?? 0);
          if (inTok > 0 || outTok > 0) out.push({ kind: "usage", in: inTok, out: outTok });
          const ok = r.status === "SUCCESS";
          if (!ok && !sawError) {
            sawError = true;
            out.push({ kind: "error", message: str(r.error) ?? `Antigravity CLI ended with status ${str(r.status) ?? "unknown"}` });
          }
          const finalText = str(r.response)?.trimEnd();
          out.push({ kind: "result", ok, ...(ok && finalText !== undefined ? { finalText } : {}) });
          return out;
        }
        default:
          return [];
      }
    };
  },
};
