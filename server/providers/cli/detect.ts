/**
 * server/providers/cli/detect.ts — is an agent CLI installed, which version,
 * and is the user logged in?
 *
 * Read-only probes run with the same scrubbed env as a real run, from a
 * neutral cwd, each under a short timeout. The auth probe's OUTPUT is only
 * interpreted, never returned: `whoami` / `login status` print the signed-in
 * account. When the CLI is not logged in the status carries the CLI's own
 * login command (`loginHint`) for the user to run in their own terminal — the
 * app never offers or performs a login.
 */
import os from "node:os";
import type { CliStatus } from "../../../shared/types.js";
import { redactString } from "../../redact.js";
import { resolveBinary, runProbe } from "./spawn.js";
import type { CliAdapter } from "./types.js";

export interface DetectOptions {
  /** Settings override: an absolute path or a bare program name. */
  binaryPath?: string;
  baseEnv?: NodeJS.ProcessEnv;
  envPassthrough?: readonly string[];
  timeoutMs?: number;
  /**
   * Two accounts for one CLI (2026-11-01): applied after the scrubber, e.g.
   * the CLI's config-folder variable for a provider entry with a `configDir`,
   * so the login probe answers for THAT sign-in.
   */
  envOverlay?: Record<string, string>;
}

const DEFAULT_PROBE_TIMEOUT_MS = 15_000;

export async function detectCli(adapter: CliAdapter, opts: DetectOptions = {}): Promise<Omit<CliStatus, "engineEnabled" | "chatEnabled" | "useOwnConfig">> {
  const env = opts.baseEnv ?? process.env;
  const spec = opts.binaryPath ?? adapter.program;
  const base = {
    id: adapter.id,
    label: adapter.label,
    loginHint: adapter.loginHint,
    installHint: adapter.installHint,
    ...(opts.binaryPath ? { binaryPath: opts.binaryPath } : {}),
  };
  const resolved = resolveBinary(spec, env);
  if (!resolved) return { ...base, binary: spec, installed: false, auth: "unknown" };

  const probe = {
    cwd: os.tmpdir(),
    timeoutMs: opts.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS,
    baseEnv: env,
    ...(opts.envPassthrough ? { envPassthrough: opts.envPassthrough } : {}),
    ...(opts.envOverlay ? { envOverlay: opts.envOverlay } : {}),
  };
  const v = await runProbe({ ...probe, argv: [resolved, ...adapter.versionArgs] });
  if (v.exit.spawnError) return { ...base, binary: resolved, installed: false, auth: "unknown", error: v.exit.spawnError };
  const firstLine = v.stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  const version = firstLine ? redactString(firstLine).slice(0, 80) : undefined;

  let auth: CliStatus["auth"] = "unknown";
  if (adapter.authProbe) {
    const a = await runProbe({ ...probe, argv: [resolved, ...adapter.authProbe.args] });
    // A probe that timed out or could not start says nothing about the login.
    if (!a.exit.timedOut && !a.exit.spawnError) {
      auth = adapter.authProbe.interpret({ exitCode: a.exit.exitCode, stdout: a.stdout, stderr: a.exit.stderr });
    }
  }
  return { ...base, binary: resolved, installed: true, ...(version ? { version } : {}), auth };
}
