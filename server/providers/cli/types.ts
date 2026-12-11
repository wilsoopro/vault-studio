/**
 * server/providers/cli/types.ts — the contract each agent-CLI adapter
 * (claude / antigravity / codex / kiro-cli) implements.
 *
 * An adapter is pure data + pure functions: the argv for a headless run in
 * chat or build mode, the CLI's own login / install hints, how to probe its
 * version and login state, and a STATEFUL mapper from that CLI's stream-json
 * events to one internal CliEvent shape. All process handling lives in
 * spawn.ts; the chat Provider (provider.ts) and the build engine (engine.ts)
 * consume CliEvents only, so a fourth or fifth CLI is one more adapter file.
 *
 * The app never handles a login for any of these CLIs: `loginHint` is the
 * CLI's OWN command for the user to run in their own terminal.
 */
import type { CliId } from "../../../shared/types.js";

export type CliEvent =
  | { kind: "init"; sessionId?: string; model?: string }
  | { kind: "text"; delta: string }
  | { kind: "tool_start"; id: string; name: string; args: Record<string, unknown> }
  | { kind: "tool_end"; id: string; output: string; isError: boolean }
  | { kind: "usage"; in: number; out: number; costUsd?: number }
  | { kind: "error"; message: string }
  | { kind: "result"; ok: boolean; finalText?: string };

/**
 * chat  = interactive conversation: the CLI's READ-ONLY / ask-first mode (in a
 *         headless run anything needing approval is refused by the CLI itself).
 * build = unattended CI build inside a worktree: the CLI may edit files there.
 */
export type CliMode = "chat" | "build";

export interface CliRunArgs {
  prompt: string;
  mode: CliMode;
  /** Omitted = the CLI's own configured default model. */
  model?: string;
  /**
   * Item 8: path of a temp MCP config to load (only for adapters with
   * `supportsMcpConfig`). Absent = no app-managed MCP servers for this run.
   */
  mcpConfigPath?: string;
  /**
   * Fix round F1 (C1/M5): the per-run agent profile to load (adapters with
   * `agentProfile`: kiro `--agent <name>`), written under the run's private HOME.
   */
  agentName?: string;
  /**
   * W1-B: the user opted in to "Use my own agents & plugins" for this CLI.
   * claude then omits --strict-mcp-config / --mcp-config so its own plugins
   * and MCP servers load; kiro's `agentName` is then the USER's agent (no
   * generated profile). Absent / false = today's argv, byte for byte.
   */
  ownConfig?: boolean;
  /**
   * kiro-cli 3.x: `agentName` is a generated profile in the rules format
   * (./kiro-agent.ts), so nothing is trusted by name. Absent / false = the
   * 2.28 argv, byte for byte.
   */
  rulesProfile?: boolean;
  /** Extra folders the CLI may read this run (claude: --add-dir), e.g. pasted chat images. */
  addDirs?: readonly string[];
}

export type AuthState = "ok" | "login-needed" | "unknown";

export interface AuthProbe {
  args: string[];
  /**
   * Interpret the probe. Its stdout often names the signed-in account, so it
   * is read here and then dropped — never stored, logged or returned.
   */
  interpret(r: { exitCode: number | null; stdout: string; stderr: string }): AuthState;
}

/** Maps one parsed stdout JSON object to zero or more events (holds per-run state). */
export type CliMapper = (obj: Record<string, unknown>) => CliEvent[];

/**
 * One model a CLI's listing yields (CliAdapter.modelProbe). Only `id` and
 * `label` are certain; the rest is kept when the CLI states it (kiro does).
 */
export interface CliModelRow {
  id: string;
  label: string;
  description?: string;
  /** Context window in tokens. */
  contextWindow?: number;
  /** Price relative to the plan's baseline, in credits (kiro: Auto is 1.0). */
  creditMultiplier?: number;
}

export interface CliAdapter {
  readonly id: CliId;
  readonly label: string;
  /** Program name looked up on PATH when no override is set. */
  readonly program: string;
  /** Build engine id (stable; stored on builds). */
  readonly engineId: string;
  readonly loginHint: string;
  readonly installHint: string;
  readonly versionArgs: string[];
  readonly authProbe?: AuthProbe;
  /**
   * Optional local command whose stdout lists models this CLI can be given
   * via `--model`. Absent = the picker shows only "its own default model"
   * and listModels does not spawn anything.
   */
  readonly modelProbe?: { args: readonly string[]; parse(stdout: string): CliModelRow[] };
  /**
   * Models offered in the picker when the CLI has no list command (claude).
   * Each id is passed as --model. Ignored when modelProbe is set.
   */
  readonly staticModels?: readonly { id: string; label: string; description?: string }[];
  /**
   * Item 8: the CLI accepts the app's MCP servers as a config FILE via argv
   * (claude: --mcp-config). Others use their own MCP config for now.
   */
  readonly supportsMcpConfig?: boolean;
  /**
   * Fix round F1 (C1/M5): the CLI's file tools are path-scoped by a per-run
   * agent profile (kiro). The engine / chat provider write it under the run's
   * private HOME and pass its name as `agentName`; without it the CLI's tools
   * would reach every file the user can.
   */
  readonly agentProfile?: boolean;
  /**
   * Fix round F1 (M3): when a run gets a PRIVATE HOME, the env vars that still
   * point the CLI at its own login state under the real one (kiro:
   * XDG_DATA_HOME). Only the CLI's own config/login location — never a value.
   */
  loginEnv?(base: NodeJS.ProcessEnv): Record<string, string>;
  /**
   * Fix round F2 (A): the default wrapper passthrough for this CLI when it
   * runs under a private HOME — HOME-relative tool-install dirs a wrapper on
   * PATH needs (linked only when they exist) and pointer env NAMES (passed
   * only when set). Never a credential store; see ./passthrough.ts.
   */
  readonly wrapperPassthrough?: { readonly home: readonly string[]; readonly env: readonly string[] };
  /**
   * 2026-11-01 (two accounts for one CLI): the env variable that names the
   * CLI's OWN config / sign-in folder (claude: CLAUDE_CONFIG_DIR, codex:
   * CODEX_HOME). A `type: "cli"` provider entry with
   * a `configDir` is run with this variable set to that folder, so a second
   * entry for the same CLI holds a second sign-in. Absent = the CLI has no
   * such variable and `configDir` is refused for it.
   */
  readonly configDirEnv?: string;
  /** Arguments after the program for a headless run. */
  argv(args: CliRunArgs): string[];
  createMapper(): CliMapper;
}

/* ------------------------------ helpers ------------------------------ */

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
export const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
export const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
export const args = (v: unknown): Record<string, unknown> => (isObj(v) ? v : {});

/** Render a tool output of unknown shape as display text. */
export function outputText(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v;
  if (Array.isArray(v)) {
    // Content-block arrays ({type:"text",text}) are joined; anything else is JSON.
    const parts = v.map((b) => (isObj(b) && typeof b.text === "string" ? b.text : typeof b === "string" ? b : JSON.stringify(b)));
    return parts.join("\n");
  }
  return JSON.stringify(v);
}

/**
 * Joins assistant text across separate messages: a new message (or text after
 * a tool ran) starts a new paragraph, so "Reading…" + tool + "Done" does not
 * render as "Reading…Done". Streaming deltas WITHIN one message are passed
 * through untouched.
 */
export class TextJoiner {
  private hadText = false;
  private breakNext = false;
  /** Text from a new message / after a tool. */
  paragraph(t: string): CliEvent[] {
    if (!t) return [];
    this.breakNext = this.hadText;
    return this.delta(t);
  }
  /** A streaming chunk of the current message. */
  delta(t: string): CliEvent[] {
    if (!t) return [];
    const out = this.breakNext && this.hadText ? `\n\n${t}` : t;
    this.breakNext = false;
    this.hadText = true;
    return [{ kind: "text", delta: out }];
  }
  /** A tool ran: the next text belongs to a new paragraph. */
  tool(): void {
    this.breakNext = true;
  }
}
