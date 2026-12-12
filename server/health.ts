/**
 * server/health.ts — the Health view's probes (wave 6, #18).
 *
 *   GET /api/health/probes   -> HealthReport (every configured probe, in order)
 *
 * The probe list is config (`health.probes`, shared/types.ts
 * HealthConfigSchema): a closed allowlist of five kinds — provider, mcp,
 * cli, vault, disk — with strict fields, at most 32. Fix3: every report also
 * ends with one built-in "Shell isolation" row (kind "shell", not
 * configurable), read from the cached bwrap detection.
 *
 * Security decisions:
 *  - READ-ONLY. Every probe reads state Vault Studio already has: the
 *    provider's model list (the same call as Settings → Test connection),
 *    the MCP manager's connection state (no connect is attempted), a CLI's
 *    install / login detection (its version check), the vault folder
 *    (stat + one bounded readdir), and statfs of a folder. Nothing is
 *    written, started or changed; a test walks the data home and the
 *    workspace before and after a run.
 *  - There is NO kind that runs a command, fetches a URL or dials a host,
 *    and the schema refuses any field it does not know (no `command`,
 *    `url`, `host`), so the list cannot be turned into a launcher.
 *  - A disk probe's `path` must resolve (realpath) inside a workspace root or
 *    be the data home, checked on save (400) and again on every probe
 *    (config.json can be hand-edited).
 *  - Time-boxed: each probe has its own timeout (default 5 s) and the whole
 *    run is the slowest probe, never their sum. Concurrent requests share one
 *    run, and a run newer than 2 s is served again, so the button cannot be
 *    used to hammer a provider.
 *  - Untrusted text: a probe's detail (a provider's error message, an MCP
 *    error) is redacted with the live secret list, folded to one line,
 *    stripped of control and bidi characters and capped at 300 characters.
 *  - Copy-fix: `fix.command` comes from FIXED templates in this file (or a
 *    CLI adapter's own login hint), never from a probe's output, and any
 *    user-config value placed in it is quoted for a POSIX shell. The browser
 *    copies it (web/src/lib/clipboard.ts); there is no server clipboard route
 *    and nothing here ever executes a fix.
 */
import fs from "node:fs";
import path from "node:path";
import type { Router } from "express";
import {
  CLI_IDS,
  type CliId,
  type CliStatus,
  type Config,
  type HealthProbe,
  type HealthProbeResult,
  type HealthReport,
  type HealthStatus,
  type McpServerPublic,
  type ProviderConfig,
  SHELL_UNCONFINED_NOTE,
} from "../shared/types.js";
import type { Provider } from "./providers/base.js";
import { isWithin, realpathOrUndefined } from "./fs-guard.js";
import { isIsoDate, todayInZone, vaultRootProblem } from "./notes.js";
import { redactString, secretList, type SecretSource } from "./redact.js";
import { SETTINGS_PATHS as SP } from "../shared/settings-paths.js";

/** Per-probe deadline. */
export const DEFAULT_PROBE_TIMEOUT_MS = 5000;
/** A finished run younger than this is served again instead of probing anew. */
const REUSE_MS = 2000;
const DETAIL_MAX = 300;
/** The vault probe reads at most this many directory entries. */
const MAX_DIR_ENTRIES = 5000;

export interface CreateHealthDeps {
  config: Config;
  dataHome: string;
  /** The provider config for `name` (unset = the default provider), or undefined when there is none. */
  providerConfig: (name: string | undefined) => { name: string; pc: ProviderConfig } | undefined;
  makeProvider: (name: string) => Provider;
  mcp: { list: () => McpServerPublic[] };
  cli: { status: (id: CliId) => Promise<CliStatus> };
  secrets: SecretSource;
  /**
   * Fix3 (review W2 NEW 1): the OS sandbox the shell tool runs under. When set,
   * every report ends with a built-in "Shell isolation" row (a warning when
   * bwrap is missing). It reads the cached detection only; nothing is run.
   */
  shellSandbox?: () => "bwrap" | "none";
  timeoutMs?: number;
  log?: (msg: string) => void;
}

/** Control and bidi characters a detail line may not carry. */
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g;

/** One redacted, single-line, capped detail string (see the header). */
export function detailLine(text: string, secrets: SecretSource): string {
  const one = redactString(String(text), { secrets: secretList(secrets) }).replace(UNSAFE_CHARS, " ").replace(/\s+/g, " ").trim();
  return one.length > DETAIL_MAX ? `${one.slice(0, DETAIL_MAX - 1)}…` : one;
}

/** Quote one value for a POSIX shell, so a pasted fix can never run a second command. */
export function shellQuote(value: string): string {
  return /^[A-Za-z0-9_./:@%+=-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/** The first `backticked` span of an adapter's login hint (its own command), if any. */
function hintCommand(hint: string): string | undefined {
  const m = /`([^`]{1,200})`/.exec(hint);
  return m ? m[1] : undefined;
}

/**
 * Fix3 (review W2 NEW 1): the built-in "Shell isolation" row. A warning when
 * bwrap is missing (the shell tool's commands run unconfined, see
 * SHELL_UNCONFINED_NOTE); ok when it is installed.
 */
export function shellIsolationRow(mode: "bwrap" | "none"): HealthProbeResult {
  const base = { id: "shell-isolation", kind: "shell" as const, label: "Shell isolation", durationMs: 0 };
  if (mode === "bwrap") {
    return { ...base, status: "ok", detail: "bwrap: a shell command runs read-only outside your roots, credential folders and the data home hidden, in its own process namespace (network on)." };
  }
  return {
    ...base,
    status: "warning",
    // Plain words first; the technical reason (bwrap) is the fix explanation below.
    detail: "Commands are not boxed in. On Windows this is normal. Keep Ask before changes on.",
    fix: { explanation: `${SHELL_UNCONFINED_NOTE} Keep the approval mode on ask for the shell tool until then.` },
  };
}

class ProbeTimeout extends Error {}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new ProbeTimeout(`timed out after ${ms} ms`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

/** Why a disk probe path may not be read, or null. Used on save and on every probe. */
export function diskPathProblem(p: string | undefined, config: Pick<Config, "workspaceRoots">, dataHome: string): string | null {
  if (p === undefined) return null;
  const real = realpathOrUndefined(path.resolve(config.workspaceRoots[0] ?? ".", p));
  if (!real) return `the disk probe folder ${p} does not exist`;
  const home = realpathOrUndefined(dataHome) ?? path.resolve(dataHome);
  if (real === home) return null;
  const inside = config.workspaceRoots.some((r) => {
    const rr = realpathOrUndefined(path.resolve(r));
    return rr !== undefined && isWithin(real, rr);
  });
  return inside ? null : `the disk probe folder ${p} must be inside a workspace root or be the data home`;
}

/** Every disk probe's path problem in a config about to be saved, or null. */
export function healthConfigProblem(config: Pick<Config, "health" | "workspaceRoots">, dataHome: string): string | null {
  for (const p of config.health.probes) {
    if (p.kind !== "disk") continue;
    const problem = diskPathProblem(p.path, config, dataHome);
    if (problem) return `health.probes: ${problem}`;
  }
  return null;
}

/** One probe target after expansion (an mcp / cli probe with no target becomes one row per target). */
type Planned = { id: string; label: string; probe: HealthProbe; target?: string } | { id: string; label: string; empty: HealthProbeResult };

const KIND_LABEL: Record<HealthProbe["kind"], string> = { provider: "Provider", mcp: "MCP server", cli: "Agent CLI", vault: "Vault folder", disk: "Disk space" };

export function createHealth(deps: CreateHealthDeps) {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const log = deps.log ?? ((m: string) => console.warn(m));
  const line = (t: string) => detailLine(t, deps.secrets);
  let inflight: Promise<HealthReport> | undefined;
  let last: { at: number; key: string; report: HealthReport } | undefined;

  /** The CLIs this config uses: a `type: "cli"` provider, or an enabled CLI build engine. */
  function clisInUse(): CliId[] {
    const used = new Set<CliId>();
    for (const pc of Object.values(deps.config.providers)) if (pc.type === "cli" && pc.cli) used.add(pc.cli);
    for (const id of CLI_IDS) if (deps.config.cliTools[id]?.engineEnabled) used.add(id);
    return CLI_IDS.filter((id) => used.has(id));
  }

  function plan(): Planned[] {
    const out: Planned[] = [];
    const ids = new Set<string>();
    const uniq = (base: string): string => {
      let id = base;
      for (let n = 2; ids.has(id); n++) id = `${base}-${n}`;
      ids.add(id);
      return id;
    };
    for (const probe of deps.config.health.probes) {
      const label = probe.label;
      if (probe.kind === "mcp" && !probe.server) {
        const enabled = deps.mcp.list().filter((s) => s.enabled);
        if (enabled.length === 0) {
          const id = uniq(probe.id ?? "mcp");
          out.push({ id, label: label ?? "MCP servers", empty: { id, kind: "mcp", label: label ?? "MCP servers", status: "ok", detail: `No MCP server is enabled (${SP.apps}).`, durationMs: 0 } });
        }
        for (const s of enabled) out.push({ id: uniq(probe.id ? `${probe.id}-${s.id}` : `mcp-${s.id}`), label: label ? `${label}: ${s.name}` : `MCP: ${s.name}`, probe, target: s.id });
        continue;
      }
      if (probe.kind === "cli" && !probe.cli) {
        const used = clisInUse();
        if (used.length === 0) {
          const id = uniq(probe.id ?? "cli");
          out.push({ id, label: label ?? "Agent CLIs", empty: { id, kind: "cli", label: label ?? "Agent CLIs", status: "ok", detail: "No agent CLI is in use (no CLI provider and no CLI build engine).", durationMs: 0 } });
        }
        for (const c of used) out.push({ id: uniq(probe.id ? `${probe.id}-${c}` : `cli-${c}`), label: label ? `${label}: ${c}` : `CLI: ${c}`, probe, target: c });
        continue;
      }
      const target = probe.kind === "provider" ? probe.provider : probe.kind === "mcp" ? probe.server : probe.kind === "cli" ? probe.cli : undefined;
      const base = probe.id ?? (target ? `${probe.kind}-${target.toLowerCase().replace(/[^a-z0-9-]/g, "-")}` : probe.kind);
      out.push({ id: uniq(base), label: label ?? (target ? `${KIND_LABEL[probe.kind]}: ${target}` : KIND_LABEL[probe.kind]), probe, ...(target ? { target } : {}) });
    }
    return out;
  }

  async function providerProbe(name: string | undefined): Promise<Omit<HealthProbeResult, "id" | "label" | "durationMs">> {
    const found = deps.providerConfig(name);
    if (!found) {
      return { kind: "provider", status: "error", detail: name ? `No provider named "${line(name)}" is configured.` : "No provider is configured.", fix: { explanation: `Add or pick a provider in ${SP.ai}.` } };
    }
    const fix = providerFix(found.pc);
    try {
      const models = await withTimeout(Promise.resolve().then(() => deps.makeProvider(found.name).listModels()), timeoutMs);
      return { kind: "provider", status: "ok", detail: `${found.name} (${found.pc.type}) answers: ${models.length} model${models.length === 1 ? "" : "s"}.` };
    } catch (err) {
      return { kind: "provider", status: "error", detail: line(`${found.name} (${found.pc.type}): ${(err as Error).message}`), fix };
    }
  }

  /** The copy-fix for a failing provider: fixed templates only (see the header). */
  function providerFix(pc: ProviderConfig): HealthProbeResult["fix"] {
    switch (pc.type) {
      case "bedrock": {
        const profile = pc.profile ? ` --profile ${shellQuote(pc.profile)}` : "";
        return { command: `aws sts get-caller-identity${profile}`, explanation: "Check that the AWS credentials this provider uses are valid and not expired, then press Re-run." };
      }
      case "anthropic":
      case "openai-compatible":
        return { explanation: `Check the API key and the base URL in ${SP.ai}, then press Test connection.` };
      case "cli":
        return { explanation: "Sign the agent CLI in with its own login command (see the CLI row), then press Re-run." };
      default:
        return { explanation: `Check this provider in ${SP.ai}.` };
    }
  }

  function mcpProbe(serverId: string): Omit<HealthProbeResult, "id" | "label" | "durationMs"> {
    const s = deps.mcp.list().find((x) => x.id === serverId);
    if (!s) return { kind: "mcp", status: "error", detail: `No MCP server named "${line(serverId)}".`, fix: { explanation: `Add it in ${SP.apps}, or fix the probe's server id.` } };
    if (!s.enabled) return { kind: "mcp", status: "warning", detail: `${line(s.name)} is turned off.`, fix: { explanation: `Turn it on in ${SP.apps}.` } };
    if (s.missing.length > 0) return { kind: "mcp", status: "error", detail: `${line(s.name)} is missing ${line(s.missing.join(", "))}.`, fix: { explanation: `Fill in the missing fields in ${SP.apps}.` } };
    if (!s.status.connected) {
      return { kind: "mcp", status: "error", detail: line(`${s.name} is not connected${s.status.error ? `: ${s.status.error}` : "."}`), fix: { explanation: `Open ${SP.apps} and press Test on this server to see why.` } };
    }
    return { kind: "mcp", status: "ok", detail: `${line(s.name)} is connected (${s.status.tools.length} tool${s.status.tools.length === 1 ? "" : "s"}).` };
  }

  async function cliProbe(id: CliId): Promise<Omit<HealthProbeResult, "id" | "label" | "durationMs">> {
    try {
      const s = await withTimeout(deps.cli.status(id), timeoutMs);
      if (!s.installed) return { kind: "cli", status: "error", detail: line(`${s.label} is not installed (looked for ${s.binary}).`), fix: { explanation: s.installHint } };
      if (s.auth === "login-needed") {
        const cmd = hintCommand(s.loginHint);
        return { kind: "cli", status: "warning", detail: line(`${s.label} ${s.version ?? ""} needs a sign-in.`), fix: { ...(cmd ? { command: cmd } : {}), explanation: s.loginHint } };
      }
      return { kind: "cli", status: "ok", detail: line(`${s.label} ${s.version ?? ""} is installed${s.auth === "ok" ? " and signed in" : ""}.`) };
    } catch (err) {
      return { kind: "cli", status: "error", detail: line(`${id}: ${(err as Error).message}`) };
    }
  }

  async function vaultProbe(): Promise<Omit<HealthProbeResult, "id" | "label" | "durationMs">> {
    const v = deps.config.vault;
    if (!v) return { kind: "vault", status: "warning", detail: "No vault folder is set.", fix: { explanation: `Set the vault folder in ${SP.notes} (it must be inside a workspace root).` } };
    const problem = vaultRootProblem(v, deps.config.workspaceRoots);
    if (problem) return { kind: "vault", status: "error", detail: line(problem), fix: { explanation: `Pick a vault folder inside a workspace root in ${SP.notes}.` } };
    const root = realpathOrUndefined(path.resolve(v.root));
    if (!root) return { kind: "vault", status: "error", detail: line(`The vault folder ${v.root} does not exist.`) };
    const dailyDir = path.join(root, v.dailyDir ?? "");
    const realDaily = realpathOrUndefined(dailyDir);
    if (!realDaily || !isWithin(realDaily, root)) return { kind: "vault", status: "warning", detail: line(`The daily notes folder ${v.dailyDir ?? ""} is missing or leads out of the vault.`) };
    // One bounded, read-only listing: count the dated notes, look for today's.
    let notes = 0;
    let dir: fs.Dir | undefined;
    try {
      dir = await fs.promises.opendir(realDaily);
      let seen = 0;
      for await (const e of dir) {
        if (++seen > MAX_DIR_ENTRIES) break;
        if (e.isFile() && /\.md$/.test(e.name) && isIsoDate(e.name.slice(0, -3))) notes++;
      }
    } catch (err) {
      return { kind: "vault", status: "error", detail: line(`The vault folder cannot be read: ${(err as Error).message}`) };
    }
    const today = todayInZone(new Date(), deps.config.timezone);
    const hasToday = fs.existsSync(path.join(realDaily, `${today}.md`));
    return { kind: "vault", status: "ok", detail: `Readable: ${notes} daily note${notes === 1 ? "" : "s"}; ${hasToday ? `today's note (${today}) is there` : `no note for today (${today}) yet`}.` };
  }

  async function diskProbe(p: Extract<HealthProbe, { kind: "disk" }>): Promise<Omit<HealthProbeResult, "id" | "label" | "durationMs">> {
    const problem = diskPathProblem(p.path, deps.config, deps.dataHome);
    if (problem) return { kind: "disk", status: "error", detail: line(problem), fix: { explanation: "Point the disk probe at a folder inside a workspace root (Health → Edit probes)." } };
    const target = p.path ? path.resolve(deps.config.workspaceRoots[0] ?? ".", p.path) : deps.dataHome;
    const st = await withTimeout(fs.promises.statfs(target), timeoutMs);
    const total = st.blocks * st.bsize;
    const free = st.bavail * st.bsize;
    const pct = total > 0 ? (free / total) * 100 : 0;
    const gib = (n: number) => (n / 1024 ** 3).toFixed(1);
    const detail = `${pct.toFixed(1)}% free (${gib(free)} of ${gib(total)} GiB) on the disk holding ${p.path ? "this folder" : "the data home"}.`;
    const status: HealthStatus = pct < p.errorBelowPct ? "error" : pct < p.warnBelowPct ? "warning" : "ok";
    if (status === "ok") return { kind: "disk", status, detail };
    return {
      kind: "disk",
      status,
      detail,
      fix: { ...(process.platform === "win32" ? {} : { command: `du -sh ${shellQuote(target)}` }), explanation: "Free some space on this disk (old builds and logs are good candidates), then press Re-run." },
    };
  }

  async function runOne(item: Planned): Promise<HealthProbeResult> {
    if ("empty" in item) return item.empty;
    const t0 = Date.now();
    let body: Omit<HealthProbeResult, "id" | "label" | "durationMs">;
    try {
      const p = item.probe;
      body = await withTimeout(
        p.kind === "provider"
          ? providerProbe(p.provider)
          : p.kind === "mcp"
            ? Promise.resolve(mcpProbe(item.target ?? ""))
            : p.kind === "cli"
              ? cliProbe((item.target ?? "") as CliId)
              : p.kind === "vault"
                ? vaultProbe()
                : diskProbe(p),
        timeoutMs + 250,
      );
    } catch (err) {
      // A probe never throws past here: an unexpected failure is an error row.
      body = { kind: item.probe.kind, status: "error", detail: line((err as Error).message) };
    }
    return { id: item.id, label: item.label, durationMs: Date.now() - t0, ...body };
  }

  async function run(): Promise<HealthReport> {
    const t0 = Date.now();
    const probes = await Promise.all(plan().map(runOne));
    if (deps.shellSandbox) probes.push(shellIsolationRow(deps.shellSandbox()));
    const summary: Record<HealthStatus, number> = { ok: 0, warning: 0, error: 0 };
    for (const p of probes) summary[p.status]++;
    if (summary.error > 0) log(`[health] ${summary.error} probe(s) in error: ${probes.filter((p) => p.status === "error").map((p) => p.id).join(", ")}`);
    return { generatedAt: Date.now(), elapsedMs: Date.now() - t0, summary, probes };
  }

  /** What a reused run depends on (no secret: provider names and types only). */
  function fingerprint(): string {
    const c = deps.config;
    return JSON.stringify([c.health, c.vault ?? null, c.workspaceRoots, c.timezone ?? null, c.defaultProvider, Object.entries(c.providers).map(([n, p]) => [n, p.type, p.cli ?? ""]), c.cliTools]);
  }

  /** Coalesced: concurrent callers share one run; a run newer than REUSE_MS (same config) is reused. */
  function report(): Promise<HealthReport> {
    if (inflight) return inflight;
    const key = fingerprint();
    if (last && last.key === key && Date.now() - last.at < REUSE_MS) return Promise.resolve(last.report);
    inflight = run()
      .then((r) => {
        last = { at: Date.now(), key, report: r };
        return r;
      })
      .finally(() => {
        inflight = undefined;
      });
    return inflight;
  }

  function registerApiRoutes(api: Router): void {
    api.get("/health/probes", async (_req, res) => {
      try {
        res.json(await report());
      } catch (err) {
        res.status(500).json({ error: line((err as Error).message) });
      }
    });
  }

  return { report, registerApiRoutes };
}
