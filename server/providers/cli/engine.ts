/**
 * server/providers/cli/engine.ts — an agent CLI as a CI BUILD engine.
 *
 * The CLI runs headless INSIDE the build worktree in its edit mode (claude
 * acceptEdits, codex workspace-write, kiro trusted
 * fs_read+fs_write scoped by a per-run agent profile — fix round F1, C1) and
 * does its own planning + editing, under the build's private HOME (M3).
 * Everything that must be trustworthy stays with the runner (see
 * server/builds/runner.ts): it commits, re-runs verify, enforces allowedPaths
 * (M1), hashes the files outside the worktree that matter (C1), and its
 * post-engine git checks fail the build if
 * HEAD left the build branch, a remote or upstream appeared, or the base
 * checkout moved. On top of that the CLI's env disables `git push` outright
 * (spawn.ts), and the prompt states the same rules so a well-behaved CLI never
 * trips them.
 *
 * Preflight is a real readiness check — engine toggle on, binary resolvable,
 * not logged out — so a run is never burned on a missing install or an
 * expired login; the remedy for a logged-out CLI is the CLI's own login
 * command (the app never handles that login).
 */
import fs from "node:fs";
import path from "node:path";
import type { BuildEngine, EngineContext, EngineRunResult } from "../../builds/engines/types.js";
import type { EnginePreflight } from "../../../shared/types.js";
import { redactString, redactValue, secretList, type SecretSource } from "../../redact.js";
import { normaliseAllowedPrefix } from "../../builds/worktree.js";
import { detectCli } from "./detect.js";
import { spawnCli } from "./spawn.js";
import { MAX_PROMPT_CHARS } from "./provider.js";
import type { CliAdapter, CliEvent } from "./types.js";
import { claudeMcpConfig, LONGEST_CLI_RUN_MS, mcpSecretValues, writeTempMcpConfig, type ResolvedMcpServer, type TempMcpConfig } from "./mcp.js";
import { sensitivePaths, writeKiroAgent } from "./kiro-agent.js";
import { kiroProfileFormat, prepareKiroWindowsHome, type KiroHomeLinks } from "./kiro-home.js";
import { describePassthrough, pointerEnvOnly, preparePassthrough, verifyPrivateHome, type LinkedPassthrough } from "./passthrough.js";
import type { CliPassthroughSettings } from "../../../shared/types.js";
import { SETTINGS_PATHS as SP } from "../../../shared/settings-paths.js";

// F2 (N2): the boot sweep's age floor is this same number (mcp.ts).
const DEFAULT_BUILD_TIMEOUT_MS = LONGEST_CLI_RUN_MS;
/** Cap on one timeline line's payload so a chatty CLI cannot bloat the record. */
const TRACE_CAP = 2000;
const cap = (s: string, n = TRACE_CAP) => (s.length > n ? `${s.slice(0, n)} …[${s.length - n} more chars]` : s);

/** lstat-exists: true for a dangling symlink too (F2, N3). */
function lexists(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

export interface CliEngineOptions {
  /** Settings override or undefined (= PATH lookup). Read on every preflight/run. */
  binary: () => string | undefined;
  /** The Settings > Providers engine toggle. Read on every preflight. */
  enabled: () => boolean;
  timeoutMs?: number;
  baseEnv?: NodeJS.ProcessEnv;
  envPassthrough?: readonly string[];
  /** Literal secrets scrubbed from everything the run traces; a function is read live (m1). */
  secrets?: SecretSource;
  /**
   * Item 8: the MCP servers (resolved) to hand to a CLI that takes an MCP
   * config file (claude). Read per run. Others ignore it (own MCP config).
   */
  mcpServers?: () => ResolvedMcpServer[];
  /**
   * Fix round F2 (A): the user's `cliTools.<id>.passthrough` (undefined = the
   * adapter's auto-detected defaults). Read per run.
   */
  passthrough?: () => CliPassthroughSettings | undefined;
  /**
   * W1-B: the opt-in "Use my own agents & plugins" (cliTools.<id>.useOwnConfig).
   * Read per run. On (claude / antigravity / codex): the CLI runs under the REAL
   * HOME / XDG config dirs so its own plugins, MCP servers and extensions
   * load, and claude drops --strict-mcp-config; the build's safety flags
   * (acceptEdits + no git push / remote, auto_edit, workspace-write) and every
   * runner check stay. Kiro builds IGNORE it and keep their confinement
   * profile: an unattended `--trust-tools=fs_read,fs_write` with no path scope
   * would write anywhere the user can.
   */
  ownConfig?: () => boolean;
}

export interface BuildPromptInput {
  title: string;
  description?: string;
  branch: string;
  allowedPaths: readonly string[];
  verify: readonly string[];
}

/** The task prompt handed to the CLI: the build request plus the non-negotiable rules. */
export function buildPrompt(i: BuildPromptInput): string {
  const scope = i.allowedPaths.length === 0 || i.allowedPaths.includes(".") ? "anywhere in this directory" : `only under: ${i.allowedPaths.join(", ")}`;
  const text = [
    `Task: ${i.title}`,
    i.description ? `\n${i.description}` : "",
    "",
    `You are an unattended build engine. Your current directory is a git worktree on branch ${i.branch}.`,
    "Rules (the server enforces them and fails the build if they are broken):",
    `- Edit files ${scope}. Never touch .git, credentials, secrets or anything outside this directory.`,
    "- Do not commit, amend, reset, rebase, merge, stash, or switch / create branches. The server commits your changes itself.",
    "- Never run `git push`, never add or change a git remote or upstream, never publish or deploy anything.",
    `- The server runs the project's verify command itself afterwards (\`${i.verify.join(" ")}\`); make it pass.`,
    "- When you are done, reply with a short summary of what you changed.",
  ].join("\n");
  return text.slice(0, MAX_PROMPT_CHARS);
}

export function createCliEngine(adapter: CliAdapter, opts: CliEngineOptions): BuildEngine {
  // m1: read per run (not copied at construction) so a key saved after boot is scrubbed too.
  const liveSecrets = (): string[] => secretList(opts.secrets);
  const env = () => opts.baseEnv ?? process.env;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_BUILD_TIMEOUT_MS;

  return {
    id: adapter.engineId,
    label: adapter.label,

    async preflight(): Promise<EnginePreflight> {
      if (!opts.enabled()) {
        return { ok: false, reason: `the ${adapter.label} engine is off`, remedy: `Turn it on in ${SP.agentClis}.` };
      }
      const s = await detectCli(adapter, {
        ...(opts.binary() ? { binaryPath: opts.binary()! } : {}),
        baseEnv: env(),
        ...(opts.envPassthrough ? { envPassthrough: opts.envPassthrough } : {}),
      });
      if (!s.installed) return { ok: false, reason: `${adapter.label} is not installed (looked for "${s.binary}")`, remedy: adapter.installHint };
      if (s.auth === "login-needed") return { ok: false, reason: `${adapter.label} is not logged in`, remedy: adapter.loginHint };
      // "unknown" (a CLI whose login check cannot tell) is allowed: a logged-out run fails fast and says why.
      return { ok: true, ...(s.auth === "unknown" ? { reason: "login state cannot be checked for this CLI" } : {}) };
    },

    async run(ctx: EngineContext): Promise<EngineRunResult> {
      // The CLI plans and edits in one go: we are building from the start.
      ctx.phase("building");
      const s = await detectCli(adapter, {
        ...(opts.binary() ? { binaryPath: opts.binary()! } : {}),
        baseEnv: env(),
        ...(opts.envPassthrough ? { envPassthrough: opts.envPassthrough } : {}),
      });
      if (!s.installed) throw new Error(`${adapter.label} is not installed`);
      const prompt = buildPrompt({
        title: ctx.build.title,
        ...(ctx.build.description ? { description: ctx.build.description } : {}),
        branch: ctx.build.branch,
        allowedPaths: ctx.project.allowedPaths,
        verify: ctx.project.verify,
      });
      ctx.trace("engine", `${adapter.label} ${s.version ?? ""} started in the worktree`.replace(/\s+/g, " ").trim());

      // W1-B: the user's own config (opt-in). Never for a profile-confined CLI
      // (kiro): its build keeps the generated profile (see CliEngineOptions).
      const ownRequested = opts.ownConfig?.() === true;
      const own = ownRequested && !adapter.agentProfile;
      if (ownRequested && adapter.agentProfile) {
        ctx.trace("engine", `${adapter.label}: "use my own agents & plugins" applies to chat only; this build stays confined by its own agent profile`);
      }

      // Item 8: a CLI that takes an MCP config file gets the servers enabled
      // for builds in a 0600 temp file, removed as soon as the run ends. Their
      // secret values join the redaction list for everything this run traces.
      // W1-B: not with the user's own config (the CLI loads its own servers).
      const mcp = adapter.supportsMcpConfig && !own ? (opts.mcpServers?.() ?? []) : [];
      const mcpValues = mcpSecretValues(mcp);
      // F2 (A): the wrapper's pointer env values (filled below) are not
      // credentials, but they are host-specific: keep them out of the record.
      const passValues: string[] = [];
      // M5: EVERY event is redacted with the live secret list (provider keys,
      // the login token, secret-ref values) plus this run's MCP values — not
      // only when MCP values exist — and the token-shape rules always apply.
      const runSecrets = (): string[] => [...liveSecrets(), ...mcpValues, ...passValues];
      const scrub = (t: string): string => redactString(t, { secrets: runSecrets() });

      // M3: the CLI runs under the build's private HOME / XDG / TMPDIR / npm
      // cache, plus the pointer to its OWN login under the real HOME.
      const overlay: Record<string, string> = { ...(ctx.scratch?.env ?? {}), ...(ctx.scratch ? (adapter.loginEnv?.(env()) ?? {}) : {}) };
      // W1-B: with the user's own config the CLI sees the REAL HOME and XDG
      // config / data / state dirs (where ~/.claude, ~/.gemini, ~/.codex and
      // their plugins live); the build's private TMPDIR / cache / npm cache stay.
      if (own) {
        for (const k of ["HOME", "USERPROFILE", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME"]) delete overlay[k];
      }
      // F3 (M1): setup also had the whole scratch dir writable, so it could
      // have moved the private HOME away and put a symlink (e.g. to the
      // worktree) in its place; then the .kiro check below, the passthrough
      // links and the profile would all land THROUGH that symlink. Require a
      // real, canonical HOME directory before looking inside it at all.
      if (ctx.scratch) {
        try {
          verifyPrivateHome(ctx.scratch.home);
        } catch (err) {
          throw new Error(`${adapter.label}: ${(err as Error).message}`);
        }
      }
      // F2 (N3): setup (`npm ci` install scripts = repo-controlled code) ran
      // under this same private HOME before us and could have planted kiro
      // GLOBAL settings in <HOME>/.kiro that the CLI would then load. Only
      // this engine writes there (the profile below), so anything already
      // present is refused rather than trusted.
      if (ctx.scratch && adapter.agentProfile && lexists(path.join(ctx.scratch.home, ".kiro"))) {
        throw new Error(`refusing to run ${adapter.label}: ~/.kiro already exists in the build's private HOME (created before the CLI started, e.g. by setup)`);
      }
      // F2 (A): a host wrapper around the CLI (a tool-manager shim) gets the
      // HOME-relative paths / pointer env it needs, for the CLI process only.
      // Linked AFTER setup (a pre-planted link path is refused) and removed
      // as soon as the CLI exits, so verify never sees it; the model is
      // denied every link and target below. See ./passthrough.ts.
      let pass: LinkedPassthrough | undefined;
      if (ctx.scratch && own) {
        // W1-B: real HOME, so no links; only the wrapper's pointer env.
        const pointers = pointerEnvOnly({
          configured: opts.passthrough?.(),
          ...(adapter.wrapperPassthrough ? { defaults: adapter.wrapperPassthrough } : {}),
          realHome: env().HOME,
          baseEnv: env(),
          ...(ctx.dataHome ? { dataHome: ctx.dataHome } : {}),
        });
        Object.assign(overlay, pointers);
        passValues.push(...Object.values(pointers).filter((v) => v.length >= 4));
        ctx.trace("engine", `${adapter.label} uses your own config (opt-in): your real HOME, plugins, MCP servers and extensions; the build's edit-mode safety flags and the runner's checks stay`);
      } else if (ctx.scratch) {
        const { plan, linked } = preparePassthrough({
          configured: opts.passthrough?.(),
          ...(adapter.wrapperPassthrough ? { defaults: adapter.wrapperPassthrough } : {}),
          realHome: env().HOME,
          baseEnv: env(),
          privateHome: ctx.scratch.home,
          ...(ctx.dataHome ? { dataHome: ctx.dataHome } : {}),
        });
        pass = linked;
        Object.assign(overlay, linked.env);
        passValues.push(...Object.values(linked.env).filter((v) => v.length >= 4));
        ctx.trace("engine", describePassthrough(plan));
      }
      // C1: a CLI whose file tools are path-scoped by a profile (kiro) gets a
      // per-run profile under that private HOME: writes only under the
      // project's allowedPaths inside the worktree, reads only inside the
      // worktree, and the data home's settings / secrets, the worktree's .git
      // and the user's credential stores denied outright. No private HOME =
      // no profile = refuse, rather than run with every file in reach.
      let agentName: string | undefined;
      let store: KiroHomeLinks | undefined;
      let rulesProfile = false;
      try {
        if (adapter.agentProfile) {
          if (!ctx.scratch) throw new Error(`${adapter.label} needs a private HOME for its confinement profile; refusing to run unconfined`);
          const wt = ctx.worktree;
          const write = ctx.project.allowedPaths.map((p) => {
            const prefix = normaliseAllowedPrefix(p);
            return prefix === "" ? wt : path.join(wt, prefix);
          });
          // Windows: kiro-cli's profile folders and sign-in store under the
          // private HOME (./kiro-home.ts). Setup ran under this HOME first, so
          // anything already sitting where the link belongs is refused.
          store = prepareKiroWindowsHome(ctx.scratch.home, env());
          const format = await kiroProfileFormat(s.binary, { baseEnv: env(), ...(opts.envPassthrough ? { envPassthrough: opts.envPassthrough } : {}) });
          rulesProfile = format === "rules";
          const denied = [
            ...sensitivePaths(ctx.dataHome, env().HOME),
            // F2 (A): the wrapper's links and their real targets are for the wrapper process, never the model.
            ...(pass ? [...pass.links, ...pass.targets] : []),
            ...store.links,
            ...store.targets,
            path.join(wt, ".git"),
            path.join(wt, ".kiro"),
            path.join(wt, ".husky"),
            path.join(wt, ".gitattributes"),
            path.join(wt, ".gitmodules"),
          ];
          const profile = writeKiroAgent(ctx.scratch.home, { mode: "build", read: [wt], write, denied }, format);
          agentName = profile.name;
          ctx.trace("engine", `${adapter.label} confined by agent profile ${profile.name}: writes only under ${ctx.project.allowedPaths.join(", ")} in the worktree, reads only the worktree`);
        }
      } catch (err) {
        pass?.dispose();
        store?.dispose();
        throw err;
      }

      const map = adapter.createMapper();
      const names = new Map<string, string>();
      let pending = "";
      let all = "";
      let finalText: string | undefined;
      let firstError: string | undefined;
      let textLines = 0;
      const flush = (): void => {
        if (pending.trim()) ctx.trace("engine", cap(scrub(pending.trim())));
        pending = "";
      };
      const onEvent = (e: CliEvent): void => {
        switch (e.kind) {
          case "text":
            pending += e.delta;
            all += e.delta;
            break;
          case "tool_start":
            flush();
            names.set(e.id, e.name);
            ctx.trace("tool", e.name, { args: cap(scrub(JSON.stringify(redactValue(e.args, { secrets: runSecrets() })))) });
            break;
          case "tool_end":
            ctx.trace("tool", `${names.get(e.id) ?? "tool"} ${e.isError ? "failed" : "done"}`, { output: cap(scrub(e.output)) });
            break;
          case "usage":
            ctx.trace("engine", "usage", { in: e.in, out: e.out, ...(e.costUsd !== undefined ? { costUsd: e.costUsd } : {}) });
            break;
          case "error":
            firstError ??= e.message;
            break;
          case "result":
            if (e.finalText) finalText = e.finalText;
            break;
          default:
            break;
        }
      };

      let tmp: TempMcpConfig | undefined;
      let exit: Awaited<ReturnType<typeof spawnCli>>;
      try {
        if (mcp.length > 0) {
          tmp = writeTempMcpConfig(claudeMcpConfig(mcp));
          ctx.trace("engine", `MCP servers passed to ${adapter.label}: ${mcp.map((m) => m.id).join(", ")}`);
        }
        exit = await spawnCli({
          argv: [s.binary, ...adapter.argv({ prompt, mode: "build", ...(tmp ? { mcpConfigPath: tmp.file } : {}), ...(agentName ? { agentName } : {}), ...(own ? { ownConfig: true } : {}), ...(rulesProfile ? { rulesProfile: true } : {}) })],
          cwd: ctx.worktree,
          timeoutMs,
          signal: ctx.signal,
          baseEnv: env(),
          ...(opts.envPassthrough ? { envPassthrough: opts.envPassthrough } : {}),
          envOverlay: overlay,
          secrets: runSecrets,
          // M4: the CLI's process group lands on build.owner for the boot reaper.
          ...(ctx.onChild ? { onSpawn: ctx.onChild } : {}),
          onLine: (l) => {
            if (l.kind === "json") map(l.value).forEach(onEvent);
            // Stray stdout text is kept (bounded) for diagnosis, not treated as the reply.
            else if (textLines++ < 20) ctx.trace("note", cap(scrub(l.text), 500));
          },
        });
      } finally {
        tmp?.dispose();
        // F2 (A): the wrapper links live exactly as long as the CLI process.
        pass?.dispose();
        // Windows: so does the link to kiro's sign-in store.
        store?.dispose();
      }
      flush();

      // Cancel / run budget: rethrow the runner's own reason so it settles correctly.
      if (exit.aborted || ctx.signal.aborted) {
        throw ctx.signal.reason instanceof Error ? ctx.signal.reason : new Error(`${adapter.label} run aborted`);
      }
      if (exit.timedOut) throw new Error(`${adapter.label} timed out after ${Math.round(timeoutMs / 1000)} s`);
      if (exit.spawnError) throw new Error(exit.spawnError);
      if (firstError) throw new Error(`${adapter.label} failed: ${scrub(firstError)}`);
      if (exit.exitCode !== 0) {
        const tail = exit.stderr.trim().split("\n").slice(-3).join(" ").slice(0, 400);
        throw new Error(`${adapter.label} exited with code ${exit.exitCode ?? exit.signal ?? "?"}${tail ? `: ${tail}` : ""}`);
      }
      const summary = scrub((finalText ?? all).trim()) || `${adapter.label} finished`;
      return { summary: cap(summary, 4000) };
    },
  };
}
