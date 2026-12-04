/**
 * server/builds/shims.ts — resolve a version-manager SHIM to the real tool
 * before a setup / verify command runs.
 *
 * Builds run setup and verify with a private, empty HOME (env.ts scrubEnv +
 * the scratch overlay). A shim such as mise's `~/.local/share/mise/shims/node`
 * (a symlink to the `mise` binary) reads its tool versions from the user's
 * HOME config; with none it finds no version and, on mise 2026.x, spins until
 * the verify timeout kills it (observed 2026-10-24: `node test.js` = 600 s
 * timeout on the dev desk, 0.03 s with the real binary). So: when the first
 * word of a command resolves (on the build's PATH) to a shim, ask the
 * version manager, with the REAL process environment, which file it would
 * run, and launch that file instead. Everything else is unchanged; a
 * command given as an absolute path is never touched.
 *
 * Only mise is recognised today (realpath basename `mise`, or a path through
 * a `/mise/shims/` directory). `mise which <tool>` is read-only and runs with
 * a short timeout; on any failure the command runs as written and the build
 * log says why.
 */
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { whichBinary } from "../providers/cli/spawn.js";

export interface ShimResolution {
  argv: readonly string[];
  /** One line for the build timeline (only when something was resolved or could not be). */
  note?: string;
}

const MISE_WHICH_TIMEOUT_MS = 10_000;

/** True when `resolved` is a mise shim (a symlink to the mise binary, or under a mise shims dir). */
export function isMiseShim(resolved: string): boolean {
  const norm = resolved.split(path.sep).join("/");
  if (/\/mise\/shims\//.test(norm)) return true;
  try {
    // Windows names it mise.exe / mise.cmd.
    return path.basename(fs.realpathSync(resolved)).replace(/\.(exe|cmd)$/i, "") === "mise";
  } catch {
    return false;
  }
}

export interface ResolveShimOptions {
  /** The environment the command will run in (scrubbed; its PATH decides what a bare name means). */
  runEnv: NodeJS.ProcessEnv;
  /** The environment the version manager needs to answer (the server's own, with the real HOME). */
  realEnv?: NodeJS.ProcessEnv;
  /** Test seam: what `mise which <tool>` prints (or throws). */
  miseWhich?: (shim: string, tool: string, env: NodeJS.ProcessEnv) => string | Promise<string>;
}

/** Async (review nit): the server's event loop is never blocked while mise answers. */
function defaultMiseWhich(shim: string, tool: string, env: NodeJS.ProcessEnv): Promise<string> {
  // The shim IS the mise binary (symlink), so run it as `mise which`.
  const mise = fs.realpathSync(shim);
  return new Promise((resolve, reject) => {
    execFile(mise, ["which", tool], { env, timeout: MISE_WHICH_TIMEOUT_MS, windowsHide: true }, (err, stdout) => {
      if (err) reject(err);
      else resolve(String(stdout));
    });
  });
}

export async function resolveToolShim(argv: readonly string[], opts: ResolveShimOptions): Promise<ShimResolution> {
  const tool = argv[0];
  if (!tool || tool.includes("/") || tool.includes("\\")) return { argv };
  const resolved = whichBinary(tool, opts.runEnv);
  if (!resolved || !isMiseShim(resolved)) return { argv };
  try {
    const real = (await (opts.miseWhich ?? defaultMiseWhich)(resolved, tool, opts.realEnv ?? process.env)).trim();
    if (!real || !path.isAbsolute(real) || !fs.statSync(real).isFile()) {
      return { argv, note: `"${tool}" is a mise shim and mise did not name a real file for it; running the shim as written (it may hang without your HOME config: set the full path in the project's verify command)` };
    }
    return { argv: [real, ...argv.slice(1)], note: `"${tool}" resolved through mise to ${real} (shims need your HOME config, which builds do not get)` };
  } catch (err) {
    return { argv, note: `"${tool}" is a mise shim; mise which failed (${(err as Error).message.split("\n")[0]}); running the shim as written` };
  }
}
