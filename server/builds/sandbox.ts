/**
 * server/builds/sandbox.ts — what a build's setup / verify / engine children
 * may see of the machine (fix round F1, M3).
 *
 * Threat: setup (`npm ci`) and verify (`npm test`) execute code the agent just
 * wrote — a test file, a postinstall script, a scripts/*.mjs the verify step
 * runs. Without a boundary that code runs as the user, with the user's HOME
 * (~/.ssh, ~/.aws, every CLI login) and Vault Studio's own data home
 * (config.json, secrets.json, the login token) one `fs.readFileSync` away.
 *
 * Two layers:
 *  1. ALWAYS: a per-build scratch dir under the build dir that becomes the
 *     child's HOME, XDG_CONFIG_HOME, XDG_CACHE_HOME, TMPDIR and npm cache, so
 *     `~`-relative reads and writes (dotfiles, caches, tool configs) land in a
 *     throwaway place that is removed when the run ends. This alone is NOT a
 *     boundary — an absolute path still reaches the real files.
 *  2. WHEN `bwrap` (bubblewrap) IS INSTALLED: setup and verify run inside it
 *     with the whole filesystem read-only, the worktree + scratch dir
 *     writable, the real HOME and the data home hidden behind empty tmpfs
 *     mounts (PATH dirs that live under them are re-exposed read-only so node
 *     / npm still resolve), and the network unshared for verify (setup keeps
 *     it: `npm ci` must download). That IS a boundary.
 * When bwrap is absent the runner says so on the timeline, and an unattended
 * self-build job cannot be enabled without an explicit acknowledgement.
 */
import fs from "node:fs";
import path from "node:path";
import { whichBinary } from "../providers/cli/spawn.js";
import { isWithin } from "./worktree.js";

export interface SandboxInfo {
  mode: "bwrap" | "none";
  /** Absolute path of the bwrap binary when mode is "bwrap". */
  bwrap?: string;
}

let cached: SandboxInfo | undefined;

/** Feature-detect bubblewrap on PATH (posix only). Cached for the process lifetime. */
export function detectSandbox(env: NodeJS.ProcessEnv = process.env): SandboxInfo {
  if (cached) return cached;
  const bwrap = process.platform === "linux" ? whichBinary("bwrap", env) : undefined;
  cached = bwrap ? { mode: "bwrap", bwrap } : { mode: "none" };
  return cached;
}

/** One line for the build timeline describing the mode in force. */
export function describeSandbox(s: SandboxInfo): string {
  if (s.mode === "bwrap") return "sandbox: bwrap — filesystem read-only except the worktree, your HOME and the Vault Studio data home hidden; setup has network, verify has none";
  // Finding 4 (2026-10-24): "bwrap not found" only where bwrap could be installed (Linux).
  const why = process.platform === "linux" ? "bwrap not found" : `no OS sandbox for builds on ${process.platform === "win32" ? "Windows" : process.platform === "darwin" ? "macOS" : process.platform}; bubblewrap is Linux-only`;
  return `sandbox: none (${why}) — setup and verify run as your user with a private HOME/TMPDIR only; this is not a security boundary`;
}

export interface BwrapOptions {
  bwrap: string;
  /** The command to run inside (already checked by the typo guard). */
  argv: readonly string[];
  cwd: string;
  /** Read-write inside the sandbox (worktree, scratch). */
  writable: readonly string[];
  /** Hidden behind an empty tmpfs (real HOME, the data home). */
  masked: readonly string[];
  /** The child's PATH: dirs under a masked root are re-exposed read-only. */
  pathEnv?: string;
  /** false = no network namespace access (verify). */
  network: boolean;
  /**
   * Fix2 (review W1 MAJOR 2, the shell tool): mount each mask that lies INSIDE
   * a writable bind again after the binds, so a workspace root that contains
   * ~/.aws or the data home does not re-expose it. Default off (builds keep
   * the order described below: there a writable worktree inside the masked
   * data home must stay visible).
   */
  remask?: boolean;
  /**
   * Fix3 (review W2 NEW 1, the shell tool): single FILES to hide, each covered
   * by a read-only bind of /dev/null after the writable binds (a tmpfs can
   * only cover a directory). Default none: a build already hides the whole
   * real HOME.
   */
  maskedFiles?: readonly string[];
  /**
   * Fix3 (review W2 NEW 1, the shell tool): run in a new PID namespace, so the
   * `/proc` mounted inside shows only the sandbox's own processes, never the
   * server's (`/proc/<pid>/environ`, `/proc/<pid>/root/...` past the masks).
   * Default off: builds keep the argv they had.
   */
  unsharePid?: boolean;
}

/**
 * The bwrap argv. Order matters: later mounts sit on top of earlier ones, so
 * the read-only root comes first, then the masks, then the read-only PATH
 * re-exposures, then the writable binds — which is how a worktree that lives
 * INSIDE the masked data home stays visible and writable.
 */
export function bwrapArgv(o: BwrapOptions): string[] {
  const out = [o.bwrap, "--die-with-parent", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc"];
  const masked = [...new Set(o.masked.filter((m) => m && path.isAbsolute(m)))].sort((a, b) => a.length - b.length);
  for (const m of masked) out.push("--tmpfs", m);
  const reexposed = new Set<string>();
  for (const dir of (o.pathEnv ?? "").split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    for (const candidate of [dir, safeRealpath(dir)]) {
      if (!candidate || reexposed.has(candidate) || !masked.some((m) => isWithin(m, candidate))) continue;
      if (!fs.existsSync(candidate)) continue;
      reexposed.add(candidate);
      out.push("--ro-bind", candidate, candidate);
      // A version-manager install dir (…/node/22/bin) keeps its lib/ next to bin/: expose the prefix too.
      if (path.basename(candidate) === "bin") {
        const prefix = path.dirname(candidate);
        if (!reexposed.has(prefix) && !masked.includes(prefix)) {
          reexposed.add(prefix);
          out.push("--ro-bind", prefix, prefix);
        }
      }
    }
  }
  for (const w of o.writable) out.push("--bind", w, w);
  if (o.remask) for (const m of masked) if (o.writable.some((w) => isWithin(w, m) && w !== m)) out.push("--tmpfs", m);
  for (const f of new Set((o.maskedFiles ?? []).filter((m) => m && path.isAbsolute(m)))) out.push("--ro-bind", "/dev/null", f);
  if (!o.network) out.push("--unshare-net");
  if (o.unsharePid) out.push("--unshare-pid");
  out.push("--chdir", o.cwd, "--", ...o.argv);
  return out;
}

function safeRealpath(p: string): string | undefined {
  try {
    return fs.realpathSync(p);
  } catch {
    return undefined;
  }
}

export interface Scratch {
  dir: string;
  home: string;
  /** Env overlay applied after the scrubber: HOME, XDG_*, TMPDIR, npm cache. */
  env: Record<string, string>;
  /** Remove the scratch dir (contained to `container`). Idempotent; never throws. */
  dispose: () => void;
}

/** Create `<buildDir>/scratch/{home,config,cache,tmp,npm-cache}` (0700). */
export function createScratch(buildDir: string): Scratch {
  // F3 (M1): build the scratch paths from the CANONICAL build dir (the data
  // home may sit under a symlinked parent directory), so the
  // engine's "HOME is still the real directory we made" check can require
  // realpath(HOME) === HOME after setup.
  fs.mkdirSync(path.join(buildDir, "scratch"), { recursive: true, mode: 0o700 });
  const base = fs.realpathSync.native(buildDir);
  const dir = path.join(base, "scratch");
  const sub = (n: string) => {
    const p = path.join(dir, n);
    fs.mkdirSync(p, { recursive: true, mode: 0o700 });
    return p;
  };
  const home = sub("home");
  const config = sub("config");
  const cache = sub("cache");
  const tmp = sub("tmp");
  const npmCache = sub("npm-cache");
  fs.chmodSync(dir, 0o700);
  const env: Record<string, string> = {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: config,
    XDG_CACHE_HOME: cache,
    TMPDIR: tmp,
    TMP: tmp,
    TEMP: tmp,
    npm_config_cache: npmCache,
  };
  return {
    dir,
    home,
    env,
    dispose: () => {
      try {
        // Only ever the scratch dir of THIS build (it is created under buildDir above).
        if (isWithin(base, dir) && dir !== base) fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best effort: the next expiry / reject of the build removes its dir */
      }
    },
  };
}
