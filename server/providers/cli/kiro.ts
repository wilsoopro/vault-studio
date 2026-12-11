/**
 * server/providers/cli/kiro.ts — Kiro CLI (`kiro-cli`) adapter.
 *
 * Headless (verified against kiro-cli 2.28.0 `chat --help` and real captures,
 * see __fixtures__/kiro.*.ndjson): `kiro-cli chat --no-interactive
 * --output-format stream-json --trust-tools=<list> -- <prompt>`. stream-json is
 * the run's ACP events as JSON Lines: `runStarted`, `metadata` (context %,
 * credit metering — NOT token counts, so no token usage is reported),
 * `sessionUpdate` (agent_message_chunk / tool_call / tool_call_update),
 * `runError`, `runFinished` (status, finalText). An untrusted tool is refused
 * in a non-interactive run, so chat trusts only fs_read and builds trust
 * fs_read + fs_write (no shell). Fix round F1 (C1/M5): every run also loads a
 * per-run agent profile (`--agent <name>`, see ./kiro-agent.ts) that scopes
 * those tools to paths — the worktree for a build, the workspace roots for
 * chat — with Vault Studio's data home and the user's credential stores
 * denied. Login state: `kiro-cli whoami` exit code only
 * (its output names the account and is dropped). Models: `kiro-cli chat
 * --list-models --format json` (verified on kiro-cli 3.8.2, Windows,
 * 2026-12-05) lists the ids the signed-in plan may pass as `--model`.
 */
import path from "node:path";
import { args, isObj, outputText, str, TextJoiner, type CliAdapter, type CliEvent, type CliModelRow } from "./types.js";

/** Render a kiro rawOutput ({items:[{Text}|{Json}]}) as display text. */
function kiroOutput(raw: unknown): string {
  if (isObj(raw) && Array.isArray(raw.items)) {
    return raw.items
      .map((it) => (isObj(it) ? (typeof it.Text === "string" ? it.Text : JSON.stringify(it.Json ?? it)) : String(it)))
      .join("\n");
  }
  return outputText(raw);
}

/**
 * `kiro-cli chat --list-models --format json` prints one JSON document:
 * `{"models":[{"model_id","model_name","description","context_window_tokens",
 * "rate_multiplier","rate_unit",...}]}`. Kept per row: the id (what `--model`
 * takes), the name as the label, and, when kiro states them, its one-line
 * description, the context window and the price in credits (Auto is 1.0).
 * The price stays a number for the picker's badge, never part of the label.
 * A banner line around the JSON, a malformed document or an odd id yields no
 * rows.
 */
export function parseKiroModels(stdout: string): CliModelRow[] {
  const start = stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  let doc: unknown;
  try {
    doc = JSON.parse(stdout.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!isObj(doc) || !Array.isArray(doc.models)) return [];
  const out: CliModelRow[] = [];
  const seen = new Set<string>();
  for (const m of doc.models) {
    if (!isObj(m) || typeof m.model_id !== "string") continue;
    const id = m.model_id.trim();
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(id) || seen.has(id)) continue;
    const name = typeof m.model_name === "string" && m.model_name.trim() !== "" ? m.model_name.trim() : id;
    if (name.length > 120) continue;
    const row: CliModelRow = { id, label: name };
    // One line of kiro's own text; whitespace folded, length bounded for the picker row.
    const description = typeof m.description === "string" ? m.description.replace(/\s+/g, " ").trim() : "";
    if (description) row.description = description.length > 200 ? `${description.slice(0, 199)}…` : description;
    const ctx = m.context_window_tokens;
    if (typeof ctx === "number" && Number.isInteger(ctx) && ctx > 0) row.contextWindow = ctx;
    // The plan's relative price, only when kiro states it in credits.
    const rate = m.rate_multiplier;
    if (typeof rate === "number" && Number.isFinite(rate) && rate > 0 && m.rate_unit === "Credit") row.creditMultiplier = rate;
    seen.add(id);
    out.push(row);
  }
  return out;
}

export const kiroAdapter: CliAdapter = {
  id: "kiro",
  label: "Kiro CLI",
  program: "kiro-cli",
  engineId: "kiro-cli",
  loginHint: "Run `kiro-cli login` in your own terminal.",
  installHint: "Install the Kiro CLI from kiro.dev, then sign in with your own account.",
  versionArgs: ["--version"],
  // C1/M5: file tools are scoped by a per-run agent profile (kiro-agent.ts).
  agentProfile: true,
  // M3: kiro-cli keeps its login in $XDG_DATA_HOME/kiro-cli (Linux default
  // ~/.local/share). With a private HOME that default would move, so point it
  // back at the real one. Verified on kiro-cli 2.28.0: `whoami` exits 0 under
  // HOME=<temp> with XDG_DATA_HOME set this way. (macOS keeps it under
  // ~/Library/Application Support and is not covered by this pointer.)
  loginEnv(base): Record<string, string> {
    const real = base.XDG_DATA_HOME ?? (base.HOME ? path.join(base.HOME, ".local", "share") : undefined);
    return real ? { XDG_DATA_HOME: real } : {};
  },
  // F2 (A): verified live on kiro-cli 2.28.0 (2026-10-08). A tool-manager
  // install puts a `kiro-cli` shim on PATH that execs `aim sandbox`, and the
  // `aim` exec shim finds its registry through $HOME/.toolbox: without the
  // link the run exits 1 ("Unable to run aim"). SANDBOX_SESSION_ID (a UUID)
  // tells an aim started from INSIDE an existing sandbox session not to nest
  // a second one (which fails with EBUSY).
  wrapperPassthrough: { home: [".toolbox"], env: ["SANDBOX_SESSION_ID"] },
  modelProbe: { args: ["chat", "--list-models", "--format", "json"], parse: parseKiroModels },
  authProbe: {
    args: ["whoami"],
    interpret({ exitCode, stdout, stderr }) {
      if (exitCode === 0) return "ok";
      if (/not logged in|login/i.test(stdout + stderr) || exitCode === 1) return "login-needed";
      return "unknown";
    },
  },
  argv({ prompt, mode, model, agentName, rulesProfile }) {
    const out = ["chat", "--no-interactive", "--output-format", "stream-json"];
    // C1/M5: the per-run profile scopes fs_read / fs_write to paths (see
    // kiro-agent.ts); --trust-tools then only names which tools may run
    // unprompted — the profile's allowedPaths / deniedPaths still apply.
    // W1-B: with the user's own config opted in (chat only), agentName is
    // the USER's agent from ~/.kiro/agents instead, with its own scopes.
    if (agentName) out.push("--agent", agentName);
    // kiro-cli 3.x (rulesProfile, see kiro-agent.ts): the generated profile's
    // allow rules pre-approve exactly its paths, and nothing is trusted by
    // name. Naming fs_read here would pre-approve EVERY read on 3.8.2 (a file
    // outside the allow rules was read in a live check), so the list is empty.
    if (rulesProfile) out.push("--trust-tools=");
    else out.push(mode === "build" ? "--trust-tools=fs_read,fs_write" : "--trust-tools=fs_read");
    if (model) out.push("--model", model);
    out.push("--", prompt);
    return out;
  },
  createMapper() {
    const text = new TextJoiner();
    const started = new Set<string>();
    let sawError = false;
    return (o): CliEvent[] => {
      const data = isObj(o.data) ? o.data : undefined;
      switch (o.type) {
        case "sessionUpdate": {
          const u = data && isObj(data.update) ? data.update : undefined;
          if (!u) return [];
          if (u.sessionUpdate === "agent_message_chunk") {
            const c = isObj(u.content) ? u.content : undefined;
            return c && c.type === "text" && typeof c.text === "string" ? text.delta(c.text) : [];
          }
          if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") {
            const id = str(u.toolCallId);
            if (!id) return [];
            const out: CliEvent[] = [];
            if (!started.has(id)) {
              started.add(id);
              text.tool();
              const meta = isObj(u._meta) && isObj(u._meta.kiro) ? u._meta.kiro : undefined;
              out.push({ kind: "tool_start", id, name: str(meta?.toolName) ?? str(u.kind) ?? str(u.title) ?? "tool", args: args(u.rawInput) });
            }
            if (u.status === "completed" || u.status === "failed") {
              out.push({ kind: "tool_end", id, output: kiroOutput(u.rawOutput), isError: u.status === "failed" });
            }
            return out;
          }
          return [];
        }
        case "runError": {
          sawError = true;
          return [{ kind: "error", message: str(data?.message) ?? "Kiro CLI run error" }];
        }
        case "runFinished": {
          const ok = data?.status === "success";
          const out: CliEvent[] = [];
          if (!ok && !sawError) out.push({ kind: "error", message: `Kiro CLI run ended with status ${str(data?.status) ?? "unknown"}` });
          out.push({ kind: "result", ok, ...(ok && str(data?.finalText) !== undefined ? { finalText: str(data?.finalText)! } : {}) });
          return out;
        }
        default:
          return [];
      }
    };
  },
};
